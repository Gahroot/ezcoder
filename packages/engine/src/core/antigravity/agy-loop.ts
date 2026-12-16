// The Antigravity route: the unmodified `agy` harness runs the model loop over
// ACP, and EZ Coder's own tools reach it as the `ez` MCP server. One agy process
// per chat; each EZ Coder run sends one `session/prompt` (plus one per queued
// message), and agy's updates become our AgentEvents and transcript messages.
import type {
  AssistantMessage,
  ContentPart,
  Message,
  StopReason,
  ToolCall,
  ToolResult,
  Usage,
  UserMessage,
} from "@prestyj/ai";
import type { AgentEvent, AgentOptions, AgentTool } from "@prestyj/agent";
import { antigravityModelValue, log } from "@prestyj/core";
import type { GeminiAcpPermission } from "@prestyj/protocol";
import { Channel, splitPending } from "../claude-code/live-session.js";
import { renderTranscript } from "../claude-code/events.js";
import {
  createToolBridge,
  type ToolBridge,
  type ToolBridgeOptions,
} from "../claude-code/tool-bridge.js";
import {
  GeminiAcpError,
  connectGemini,
  type AgyPermissionRequest,
  type AgyUpdate,
} from "./acp-client.js";
import { saveAgyModels } from "./catalog.js";
import { serveAgyMcp, type AgyMcpEndpoint } from "./mcp-http.js";

/** EZ Coder tools agy already has natively; the bridge leaves them out so the model sees one of each. */
export const AGY_NATIVE_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "grep",
  "find",
  "ls",
  "web_fetch",
  "web_search",
  // These drive EZ Coder's bash background processes, which agy never starts.
  "task_output",
  "task_send",
  "task_stop",
]);

/** Session-file entry recording which agy session has seen our history. */
export const AGY_SESSION_KIND = "antigravity_session";

/** Largest history sent as text to a fresh agy session (~100k tokens). */
export const AGY_SEED_CHARS = 400_000;

const UNFINISHED_NOTE = "Antigravity ended the turn before this tool call finished.";
const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0 };

type ConnectGemini = typeof connectGemini;
type AgyClient = ReturnType<ConnectGemini>;

export interface AgyRunOptions {
  /** EZ Coder model id (`antigravity/<value>`); the default row keeps agy's own choice. */
  model: string;
  tools: readonly AgentTool[];
  resolveTool?: AgentOptions["resolveTool"];
  signal?: AbortSignal;
  maxToolResultChars?: number;
  transformToolResult?: AgentOptions["transformToolResult"];
  /** Most prompts this run sends (queued messages each take one). */
  maxTurns?: number;
  /** EZ Coder's system prompt: sent once, as context, at the start of a fresh agy session. */
  system: string;
  /** agy session to reopen with `session/load`. */
  resume?: string;
  getSteeringMessages?: AgentOptions["getSteeringMessages"];
  getFollowUpMessages?: AgentOptions["getFollowUpMessages"];
  /** Answer one agy permission request: true allows it once. */
  decidePermission: (
    request: AgyPermissionRequest,
    permission: GeminiAcpPermission,
    signal: AbortSignal,
  ) => Promise<boolean>;
  onSessionId?: (sessionId: string) => void;
}

export interface AgyLiveSessionOptions {
  cwd: string;
  /** Absolute path to agy; PATH lookup otherwise. */
  binary?: string;
  /** Where agy's model list is cached (tests). */
  agentDir?: string;
  /** Tests: replace the ACP client. */
  connect?: ConnectGemini;
  timeouts?: { request?: number; cancel?: number };
}

type Item =
  | { kind: "update"; update: AgyUpdate }
  | { kind: "bridge"; event: AgentEvent }
  | { kind: "done"; stopReason: string }
  | { kind: "error"; error: unknown };

/** agy's title for a call it routed to our `ez` MCP server (the bridge reports those itself). */
export function isEzToolTitle(title: string | undefined): boolean {
  if (!title) return false;
  return /^(?:mcp[_:]+)?ez(?:__|[/.:])\w|\(ez(?: MCP Server)?\)\s*$/i.test(title.trim());
}

/** A ToolCall id providers accept on replay. */
function callId(agyId: string): string {
  return `agy_${agyId.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 64);
}

function userText(message: Message): string {
  const content = message.content;
  if (typeof content === "string") return content;
  return (content as UserMessage["content"] & unknown[])
    .map((part) => {
      const p = part as { type: string; text?: string; mediaType?: string };
      if (p.type === "text") return p.text ?? "";
      return `[${p.type} attachment (${p.mediaType ?? "unknown"}) not sent: Antigravity takes text only]`;
    })
    .join("\n");
}

function stopReasonOf(reason: string): StopReason {
  if (reason === "max_tokens" || reason === "max_turn_requests") return "max_tokens";
  if (reason === "refusal") return "refusal";
  return "end_turn";
}

function stringify(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return undefined;
  }
}

/**
 * Builds our transcript from agy's stream: one assistant message per step (its
 * text, thinking and tool calls), then one tool message with those calls'
 * results, so a later run on any other route replays well-formed history.
 */
export class AgyTranscript {
  private parts: ContentPart[] = [];
  private calls: string[] = [];
  private readonly results = new Map<string, ToolResult>();
  /** agy tool ids to our call ids; null for calls the bridge reports. */
  private readonly agyIds = new Map<string, string | null>();
  private startedAt = Date.now();
  private firstEventAt: number | undefined;
  turns = 0;

  constructor(
    private readonly messages: Message[],
    private readonly takeResult: (id: string) => ToolResult | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  private seen(): void {
    this.firstEventAt ??= this.now();
  }

  /** Tool calls all answered: their step is complete, so the next output starts a new one. */
  private stepDone(): boolean {
    return this.calls.length > 0 && this.calls.every((id) => this.results.has(id));
  }

  private append(type: "text" | "thinking", text: string): AgentEvent[] {
    const events = this.stepDone() ? this.flush("tool_use") : [];
    this.seen();
    const last = this.parts.at(-1);
    if (last && last.type === type) last.text += text;
    else this.parts.push({ type, text });
    events.push({ type: type === "text" ? "text_delta" : "thinking_delta", text });
    return events;
  }

  private startCall(id: string, name: string, args: Record<string, unknown>): AgentEvent[] {
    const events = this.stepDone() ? this.flush("tool_use") : [];
    this.seen();
    const call: ToolCall = { type: "tool_call", id, name, args };
    this.parts.push(call);
    this.calls.push(id);
    return events;
  }

  /** One agy session update during a prompt. */
  update(update: AgyUpdate): AgentEvent[] {
    if (update.type === "text") return this.append("text", update.text);
    if (update.type === "thought") return this.append("thinking", update.text);
    if (update.type !== "tool") return [];
    const known = this.agyIds.get(update.id);
    if (known === null) return [];
    const detail = update.detail;
    const events: AgentEvent[] = [];
    let id = known;
    if (id === undefined) {
      if (isEzToolTitle(update.title)) {
        this.agyIds.set(update.id, null);
        return [];
      }
      id = callId(update.id);
      this.agyIds.set(update.id, id);
      const input =
        detail?.rawInput && typeof detail.rawInput === "object" && !Array.isArray(detail.rawInput)
          ? (detail.rawInput as Record<string, unknown>)
          : {};
      const name = `agy_${(detail?.kind ?? "tool").replace(/[^a-z0-9_]/gi, "_")}`;
      const args = { ...(update.title ? { title: update.title } : {}), ...input };
      events.push(...this.startCall(id, name, args), {
        type: "tool_call_start",
        toolCallId: id,
        name,
        args,
      });
    }
    if (this.results.has(id)) return events;
    if (update.status === "completed" || update.status === "failed") {
      const diffNote = update.diffs?.length
        ? update.diffs
            .map((d) => `${d.oldText === undefined ? "Created" : "Edited"} ${d.path}`)
            .join("\n")
        : undefined;
      const content =
        detail?.output ?? stringify(detail?.rawOutput) ?? diffNote ?? update.title ?? update.status;
      const isError = update.status === "failed";
      this.results.set(id, { type: "tool_result", toolCallId: id, content, isError });
      events.push({
        type: "tool_call_end",
        toolCallId: id,
        result: content,
        isError,
        durationMs: 0,
      });
    } else if (update.status || update.title) {
      events.push({
        type: "tool_call_update",
        toolCallId: id,
        update: { status: update.status, title: update.title },
      });
    }
    return events;
  }

  /** A tool event from the `ez` bridge. */
  bridge(event: AgentEvent): AgentEvent[] {
    if (event.type === "tool_call_start") {
      return [...this.startCall(event.toolCallId, event.name, event.args), event];
    }
    if (event.type === "tool_call_end") {
      this.results.set(
        event.toolCallId,
        this.takeResult(event.toolCallId) ?? {
          type: "tool_result",
          toolCallId: event.toolCallId,
          content: event.result,
          isError: event.isError,
        },
      );
    }
    return [event];
  }

  /** Close the current step: assistant message, then its tool results. */
  flush(stopReason: StopReason): AgentEvent[] {
    if (this.parts.length === 0) return [];
    const assistant: AssistantMessage = { role: "assistant", content: this.parts };
    this.messages.push(assistant);
    const events: AgentEvent[] = [];
    const completedAt = this.now();
    this.turns++;
    events.push({
      type: "turn_end",
      turn: this.turns,
      stopReason: this.calls.length > 0 && stopReason !== "error" ? "tool_use" : stopReason,
      usage: { ...ZERO_USAGE },
      timing: {
        startedAt: this.startedAt,
        completedAt,
        providerDurationMs: completedAt - this.startedAt,
        ...(this.firstEventAt !== undefined
          ? { firstProviderEventAt: this.firstEventAt, ttftMs: this.firstEventAt - this.startedAt }
          : {}),
      },
    });
    if (this.calls.length > 0) {
      this.messages.push({
        role: "tool",
        content: this.calls.map(
          (id) =>
            this.results.get(id) ?? {
              type: "tool_result",
              toolCallId: id,
              content: UNFINISHED_NOTE,
              isError: true,
            },
        ),
      });
      events.push({ type: "checkpoint", turn: this.turns });
    }
    this.parts = [];
    this.calls = [];
    this.startedAt = completedAt;
    this.firstEventAt = undefined;
    return events;
  }
}

/**
 * One agy process kept for a chat across runs. Closed (and the next run starts
 * a fresh process with `session/load`) when it exits, fails or the chat's
 * settings change. Nothing here retries: a failure ends the run.
 */
export class AgyLiveSession {
  private client: AgyClient | undefined;
  private endpoint: AgyMcpEndpoint | undefined;
  private bridge: ToolBridge | undefined;
  private sink: Channel<Item> | undefined;
  private closedReason: string | undefined;
  private running = false;
  private seeded = false;

  constructor(private readonly options: AgyLiveSessionOptions) {}

  get alive(): boolean {
    return this.client !== undefined && this.closedReason === undefined;
  }

  get busy(): boolean {
    return this.running;
  }

  get closed(): boolean {
    return this.closedReason !== undefined;
  }

  get sessionId(): string | undefined {
    return this.client?.sessionId;
  }

  close(reason = "closed"): void {
    if (this.closedReason !== undefined) return;
    this.closedReason = reason;
    this.endpoint?.close();
    this.client?.close();
    if (this.client) log("INFO", "antigravity", "process closed", { reason });
  }

  private async start(options: AgyRunOptions, bridgeOptions: ToolBridgeOptions): Promise<void> {
    try {
      await this.open(options, bridgeOptions);
    } catch (error) {
      // A half-started process can't serve a run; the next run starts over.
      this.close("start failed");
      throw error;
    }
  }

  private async open(options: AgyRunOptions, bridgeOptions: ToolBridgeOptions): Promise<void> {
    const connect = this.options.connect ?? connectGemini;
    this.bridge = createToolBridge(bridgeOptions);
    this.endpoint = await serveAgyMcp(this.bridge);
    this.client = connect({
      cwd: this.options.cwd,
      binary: this.options.binary,
      trackWorker: true,
      detailed: true,
      timeouts: this.options.timeouts,
      onUpdate: (update) => {
        if (update.type === "disconnected") {
          // Idle exits too: the next run starts a fresh process.
          this.close(update.message ?? "agy exited");
        }
        this.sink?.push({ kind: "update", update });
      },
    });
    const servers = [this.endpoint.server];
    let config;
    if (options.resume) {
      try {
        config = await this.client.startSession({ resume: options.resume, mcpServers: servers });
        this.seeded = true;
      } catch (error) {
        // A session agy can no longer reopen is seeded from our history instead.
        if (!(error instanceof GeminiAcpError) || !["failed", "incompatible"].includes(error.code))
          throw error;
        if (!this.alive) throw error;
        log("INFO", "antigravity", "session/load failed; starting a fresh session", {
          code: error.code,
        });
      }
    }
    config ??= await this.client.startSession({ mcpServers: servers });
    void saveAgyModels(config, { dir: this.options.agentDir }).catch(() => {});
    log("INFO", "antigravity", "process started", { resumed: String(this.seeded) });
  }

  private async applyModel(model: string): Promise<void> {
    const value = antigravityModelValue(model);
    if (value === undefined || !this.client) return;
    // startSession returns the cached config; asking again is free.
    const config = await this.client.startSession();
    const option = config.find((entry) => entry.category === "model");
    if (!option || option.currentValue === value) return;
    if (!option.options.some((choice) => choice.value === value))
      throw new GeminiAcpError(
        "failed",
        `agy no longer offers the model "${value}". Pick another Antigravity model.`,
      );
    await this.client.setConfig(option.id, value);
  }

  /** The first prompt: queued user messages, after our context on a fresh session. */
  private firstPrompt(messages: readonly Message[], system: string): string {
    const { prior, pending } = splitPending(messages);
    const sections: string[] = [];
    if (!this.seeded) {
      this.seeded = true;
      if (system.trim())
        sections.push(
          `<ez_context>\nEZ Coder's instructions for this project. Tool names here are EZ Coder's: use your own equivalent tools, or the \`ez\` MCP server's tools when you have no equivalent.\n\n${system}\n</ez_context>`,
        );
      const history = prior.filter((m) => m.role !== "system");
      if (history.length > 0)
        sections.push(`<ez_history>\n${renderTranscript(history, AGY_SEED_CHARS)}\n</ez_history>`);
    }
    const text = pending.map(userText).join("\n\n");
    sections.push(text || "Continue.");
    return sections.join("\n\n");
  }

  async *run(messages: Message[], options: AgyRunOptions): AsyncGenerator<AgentEvent, void> {
    if (this.closedReason !== undefined) throw new Error("This Antigravity process is closed.");
    if (this.running) throw new Error("An Antigravity run is already in progress.");
    this.running = true;
    const channel = new Channel<Item>();
    this.sink = channel;
    const abort = new AbortController();
    const onAbort = () => {
      abort.abort();
      this.client?.cancel();
    };
    if (options.signal?.aborted) abort.abort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    const bridgeOptions: ToolBridgeOptions = {
      tools: options.tools.filter((tool) => !AGY_NATIVE_TOOLS.has(tool.name)),
      resolveTool: options.resolveTool
        ? (name) => (AGY_NATIVE_TOOLS.has(name) ? undefined : options.resolveTool?.(name))
        : undefined,
      signal: options.signal,
      maxToolResultChars: options.maxToolResultChars,
      transformToolResult: options.transformToolResult,
      onEvent: (event) => channel.push({ kind: "bridge", event }),
    };
    const transcript = new AgyTranscript(messages, (id) => this.bridge?.takeResult(id));
    try {
      if (abort.signal.aborted) return;
      if (!this.client) await this.start(options, bridgeOptions);
      else this.bridge!.update(bridgeOptions);
      const sessionId = this.client!.sessionId;
      if (sessionId) options.onSessionId?.(sessionId);
      await this.applyModel(options.model);
      // session/load replays agy's history as updates; ours already holds it.
      channel.takeRest();

      let input: string | undefined = this.firstPrompt(messages, options.system);
      let prompts = 0;
      while (input !== undefined && !abort.signal.aborted) {
        prompts++;
        yield* this.prompt(input, channel, transcript, options, abort.signal);
        input = undefined;
        if (abort.signal.aborted) break;
        if (options.maxTurns !== undefined && prompts >= options.maxTurns) {
          yield { type: "max_turns", totalTurns: transcript.turns, maxTurns: options.maxTurns };
          break;
        }
        const steering = (await options.getSteeringMessages?.()) ?? [];
        const followUps =
          steering.length > 0 ? [] : ((await options.getFollowUpMessages?.()) ?? []);
        const next = [...steering, ...followUps];
        if (next.length === 0) break;
        for (const message of next) {
          messages.push(message);
          yield {
            type: steering.length > 0 ? "steering_message" : "follow_up_message",
            content: message.content,
          };
        }
        input = next.map(userText).join("\n\n");
      }
      if (!abort.signal.aborted)
        yield { type: "agent_done", totalTurns: transcript.turns, totalUsage: { ...ZERO_USAGE } };
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      transcript.flush(abort.signal.aborted ? "end_turn" : "error");
      this.sink = undefined;
      this.running = false;
    }
  }

  private async *prompt(
    input: string,
    channel: Channel<Item>,
    transcript: AgyTranscript,
    options: AgyRunOptions,
    aborted: AbortSignal,
  ): AsyncGenerator<AgentEvent, void> {
    const client = this.client!;
    void client.prompt(input).then(
      (result) => channel.push({ kind: "done", stopReason: result.stopReason }),
      (error: unknown) => channel.push({ kind: "error", error }),
    );
    for await (const item of channel) {
      if (item.kind === "done") {
        if (!aborted.aborted) yield* transcript.flush(stopReasonOf(item.stopReason));
        return;
      }
      if (item.kind === "error") {
        if (aborted.aborted) return;
        yield* transcript.flush("error");
        throw item.error instanceof Error ? item.error : new Error(String(item.error));
      }
      if (item.kind === "bridge") {
        if (!aborted.aborted) yield* transcript.bridge(item.event);
        continue;
      }
      const update = item.update;
      if (update.type === "permission") {
        const { permission } = update;
        const request = update.request ?? { title: permission.title, paths: [] };
        void options
          .decidePermission(request, permission, aborted)
          .catch(() => false)
          .then((allow) => {
            const option = permission.options.find(
              (choice) => choice.kind === (allow ? "allow_once" : "reject_once"),
            );
            client.answerPermission(permission.id, option?.id);
          });
        continue;
      }
      if (!aborted.aborted) yield* transcript.update(update);
    }
  }
}
