import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { killProcessTree } from "../../utils/process.js";
import { findAgy } from "./executable.js";
import { acquireAgySlot, isQuotaMessage, markAgySuspended, suspensionMessage } from "./limits.js";

import type {
  GeminiAcpConfig,
  GeminiAcpErrorCode,
  GeminiAcpPermission,
  GeminiAcpUpdate,
  GeminiDiff,
} from "@prestyj/protocol";

export class GeminiAcpError extends Error {
  constructor(
    readonly code: GeminiAcpErrorCode,
    message: string,
  ) {
    super(message);
  }
}

class RpcError extends Error {
  constructor(
    readonly code: unknown,
    readonly detail = "",
  ) {
    super("Antigravity rejected the ACP request.");
  }
}

/** Extra tool detail, only reported to clients that ask for it (`detailed`). */
export interface AgyToolDetail {
  kind?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  /** Text content agy attached to the call. */
  output?: string;
}

/** What a permission request asks to do, for the safety rules (`detailed` only). */
export interface AgyPermissionRequest {
  kind?: string;
  title?: string;
  rawInput?: unknown;
  paths: string[];
}

export type AgyUpdate =
  | Exclude<GeminiAcpUpdate, { type: "tool" } | { type: "permission" }>
  | (Extract<GeminiAcpUpdate, { type: "tool" }> & { detail?: AgyToolDetail })
  | (Extract<GeminiAcpUpdate, { type: "permission" }> & { request?: AgyPermissionRequest });

/** An `mcpServers` entry for `session/new` and `session/load`. */
export interface AgyMcpServer {
  type: "http";
  name: string;
  url: string;
  headers: { name: string; value: string }[];
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function configOptions(value: unknown): GeminiAcpConfig[] {
  return list(value).flatMap((entry) => {
    const { id, name, category, currentValue, type, options } = object(entry);
    if (
      type !== "select" ||
      (category !== "model" && category !== "thought_level") ||
      typeof id !== "string" ||
      typeof name !== "string" ||
      typeof currentValue !== "string"
    )
      return [];
    return [
      {
        id,
        name,
        category,
        currentValue,
        options: list(options).flatMap((option) => {
          const group = object(option);
          return (Array.isArray(group.options) ? group.options : [option]).flatMap((choice) => {
            const { value, name } = object(choice);
            return typeof value === "string" && typeof name === "string" ? [{ value, name }] : [];
          });
        }),
      },
    ];
  });
}

function toolText(value: unknown): string | undefined {
  const parts = list(value).flatMap((part) => {
    const entry = object(part);
    const body = text(object(entry.content).text);
    return entry.type === "content" && body ? [body] : [];
  });
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function diffs(value: unknown): GeminiDiff[] {
  return list(value).flatMap((part) => {
    const { type, path, oldText, newText } = object(part);
    return type === "diff" && typeof path === "string" && typeof newText === "string"
      ? [{ path, oldText: text(oldText), newText }]
      : [];
  });
}

function permissionDetails(value: unknown): string | undefined {
  const { kind, locations, rawInput, content } = object(value);
  const details = [
    text(kind),
    ...list(locations).map((location) => {
      const { path, line } = object(location);
      return typeof path === "string"
        ? `${path}${typeof line === "number" ? `:${line}` : ""}`
        : undefined;
    }),
    rawInput === undefined ? undefined : JSON.stringify(rawInput, null, 2),
    ...list(content).map((part) => {
      const entry = object(part);
      if (entry.type === "content") return text(object(entry.content).text);
      if (entry.type === "diff") {
        const name = text(entry.path) ?? "File change";
        return `${name}
Before:
${text(entry.oldText) ?? ""}
After:
${text(entry.newText) ?? ""}`;
      }
      return undefined;
    }),
  ]
    .filter(Boolean)
    .join("\n\n");
  const limit = 24_000;
  return details.length > limit
    ? `${details.slice(0, limit)}\n[Details truncated]`
    : details || undefined;
}

const incompatible = () =>
  new GeminiAcpError(
    "incompatible",
    "This Antigravity CLI does not support ACP v1. Check `agy acp --help` or update Antigravity CLI.",
  );
const authRequired = () =>
  new GeminiAcpError("auth_required", "Sign in with a personal Google account to use Antigravity.");
const closed = () =>
  new GeminiAcpError("closed", "Antigravity disconnected. Connect again to start a new session.");
const exited = (code: number | null, signal: NodeJS.Signals | null) =>
  new GeminiAcpError(
    "closed",
    `Antigravity exited unexpectedly (${signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`}). Connect again to start a new session.`,
  );

/** The error for a rejected request: suspension and quota first, else `fallback`. */
function rpcFailure(error: unknown, fallback: () => GeminiAcpError): GeminiAcpError {
  if (error instanceof GeminiAcpError) return error;
  if (error instanceof RpcError) {
    const suspended = suspensionMessage(error.detail);
    if (suspended) {
      markAgySuspended(suspended);
      return new GeminiAcpError("suspended", suspended);
    }
    if (isQuotaMessage(error.detail))
      return new GeminiAcpError(
        "quota",
        `Google reported a rate limit or spent quota for Antigravity: ${error.detail.slice(0, 300)}. EZ Coder does not retry this automatically.`,
      );
    if (error.code === -32000) return authRequired();
  }
  return fallback();
}

function recordWorker(pid: number, startedAt: number): () => void {
  // The desktop sweeper uses this ownership record if it cannot run teardown.
  const dir = join(homedir(), ".ezcoder", "bg", "ledger");
  const file = join(dir, `${process.pid}-antigravity-${randomUUID()}.json`);
  const temp = `${file}.tmp`;
  const forget = (path: string) => {
    try {
      rmSync(path, { force: true });
    } catch {
      // Best-effort; the desktop uses start time to reject recycled PIDs.
    }
  };
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(temp, JSON.stringify({ owner: process.pid, processes: [{ pid, startedAt }] }), {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temp, file);
  } catch {
    forget(temp);
  }
  return () => forget(file);
}

export function validSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,256}$/.test(value);
}

export function connectGemini({
  cwd,
  binary,
  trackWorker = false,
  detailed = false,
  onUpdate,
  timeouts,
}: {
  cwd: string;
  binary?: string;
  trackWorker?: boolean;
  /** Report tool kinds, raw input/output and permission requests in full. */
  detailed?: boolean;
  onUpdate: (update: AgyUpdate) => void;
  timeouts?: { request?: number; cancel?: number };
}) {
  if (binary !== undefined && (!isAbsolute(binary) || binary.includes("\0"))) {
    throw new GeminiAcpError("unavailable", "Choose an absolute path to the agy executable.");
  }
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_[A-Z_]+|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|XDG_DATA_HOME|DBUS_SESSION_BUS_ADDRESS|USER|LOGNAME|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|COMSPEC|PATHEXT)$/i.test(
        key,
      ),
    ),
  );
  const executable = binary ?? findAgy(env);
  if (!executable)
    throw new GeminiAcpError(
      "unavailable",
      "Could not find Antigravity CLI. Install it and add agy to PATH.",
    );
  const slot = acquireAgySlot();
  if (!slot.ok) throw new GeminiAcpError(slot.code, slot.message);
  const releaseSlot = slot.release;
  const startedAt = Date.now();
  const child = spawn(executable, ["acp"], {
    cwd,
    env,
    detached: process.platform !== "win32",
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const forgetWorker = trackWorker && child.pid ? recordWorker(child.pid, startedAt) : undefined;
  let sequence = 0;
  let stopped: GeminiAcpError | undefined;
  let sessionId: string | undefined;
  let loadingId: string | undefined;
  let starting = false;
  let configuring = false;
  let config: GeminiAcpConfig[] = [];
  let cancelled = false;
  let promptRequest: number | undefined;
  let prompting = false;
  let cancelTimer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const permissions = new Map<
    number,
    { rpcId: number | string; options: GeminiAcpPermission["options"] }
  >();

  function send(message: Record<string, unknown>): void {
    if (!stopped && child.stdin.writable)
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  function answerPermission(id: number, optionId?: string): boolean {
    const entry = permissions.get(id);
    if (
      !entry ||
      (optionId !== undefined && !entry.options.some((option) => option.id === optionId))
    )
      return false;
    permissions.delete(id);
    send({
      id: entry.rpcId,
      result: {
        outcome:
          optionId === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId },
      },
    });
    onUpdate({ type: "permission_closed", id });
    return true;
  }

  function clearPermissions(): void {
    for (const id of permissions.keys()) answerPermission(id);
  }

  function close(error?: GeminiAcpError): void {
    if (stopped) return;
    clearPermissions();
    stopped = error ?? closed();
    clearTimeout(cancelTimer);
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(stopped);
    }
    pending.clear();
    child.stdin.end();
    if (child.pid !== undefined) {
      if (child.exitCode === null && child.signalCode === null) killProcessTree(child.pid);
      else if (process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // The group may have exited with its leader.
        }
      }
    }
    forgetWorker?.();
    releaseSlot();
    onUpdate({ type: "disconnected", message: error?.message });
  }

  function request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (stopped) return Promise.reject(stopped);
    const id = ++sequence;
    if (method === "session/prompt") promptRequest = id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          close(
            new GeminiAcpError(
              "failed",
              "Antigravity did not respond in time. Connect again to start a new session.",
            ),
          ),
        timeouts?.request ?? timeoutMs,
      );
      timer.unref();
      pending.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
  }

  function receive(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = object(JSON.parse(line));
    } catch {
      return;
    }
    if (message.jsonrpc !== "2.0") return;
    const { id, method } = message;
    if (typeof method !== "string") {
      if (typeof id !== "number") return;
      const entry = pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(id);
      if (id === promptRequest) promptRequest = undefined;
      if (message.error) {
        const { code, message: detail } = object(message.error);
        entry.reject(new RpcError(code, text(detail) ?? ""));
      } else entry.resolve(object(message.result));
      return;
    }
    const params = object(message.params);
    const current = sessionId !== undefined && params.sessionId === sessionId;
    if (typeof id === "number" || typeof id === "string") {
      if (method !== "session/request_permission") {
        send({ id, error: { code: -32601, message: "Method not supported" } });
        return;
      }
      const options: GeminiAcpPermission["options"] = list(params.options).flatMap((entry) => {
        const { optionId, name, kind } = object(entry);
        if (
          typeof optionId !== "string" ||
          typeof name !== "string" ||
          (kind !== "allow_once" && kind !== "reject_once")
        )
          return [];
        return [{ id: optionId, name, kind }];
      });
      if (!current || promptRequest === undefined || cancelled || options.length === 0) {
        send({ id, result: { outcome: { outcome: "cancelled" } } });
        return;
      }
      const permissionId = ++sequence;
      permissions.set(permissionId, { rpcId: id, options });
      const toolCall = object(params.toolCall);
      onUpdate({
        type: "permission",
        permission: {
          id: permissionId,
          title: text(toolCall.title) ?? "Antigravity tool request",
          details: permissionDetails(params.toolCall),
          options,
        },
        ...(detailed
          ? {
              request: {
                kind: text(toolCall.kind),
                title: text(toolCall.title),
                rawInput: toolCall.rawInput,
                paths: list(toolCall.locations).flatMap((location) => {
                  const path = text(object(location).path);
                  return path ? [path] : [];
                }),
              },
            }
          : {}),
      });
      return;
    }
    if (method !== "session/update" || (!current && (!loadingId || params.sessionId !== loadingId)))
      return;
    const update = object(params.update);
    if (update.sessionUpdate === "config_option_update") {
      config = configOptions(update.configOptions);
      onUpdate({ type: "config", config });
    } else if (
      (promptRequest !== undefined || loadingId !== undefined) &&
      (update.sessionUpdate === "agent_message_chunk" ||
        update.sessionUpdate === "agent_thought_chunk" ||
        (loadingId !== undefined && update.sessionUpdate === "user_message_chunk"))
    ) {
      const content = object(update.content);
      if (content.type === "text" && typeof content.text === "string") {
        onUpdate({
          type:
            update.sessionUpdate === "user_message_chunk"
              ? "user"
              : update.sessionUpdate === "agent_message_chunk"
                ? "text"
                : "thought",
          text: content.text,
        });
      }
    } else if (
      (promptRequest !== undefined || loadingId !== undefined) &&
      (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
      typeof update.toolCallId === "string"
    ) {
      onUpdate({
        type: "tool",
        id: update.toolCallId,
        title: text(update.title),
        status: text(update.status),
        diffs: Array.isArray(update.content) ? diffs(update.content) : undefined,
        ...(detailed
          ? {
              detail: {
                kind: text(update.kind),
                rawInput: update.rawInput,
                rawOutput: update.rawOutput,
                output: toolText(update.content),
              },
            }
          : {}),
      });
    }
  }

  const decoder = new StringDecoder("utf8");
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    if (stopped) return;
    buffer += decoder.write(chunk);
    let end: number;
    while (!stopped && (end = buffer.indexOf("\n")) >= 0) {
      if (end > 4 * 1024 * 1024) break;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      receive(line);
    }
    if (buffer.length > 4 * 1024 * 1024) close(incompatible());
  });
  let initialized = false;
  child.once("error", () =>
    close(
      new GeminiAcpError(
        "unavailable",
        "Could not start Antigravity CLI. Check that agy is installed and executable on PATH.",
      ),
    ),
  );
  child.once("close", (code, signal) => close(initialized ? exited(code, signal) : incompatible()));
  child.stdin.on("error", () => close(initialized ? closed() : incompatible()));
  child.stdout.on("error", () => close(initialized ? closed() : incompatible()));
  const ready = request(
    "initialize",
    {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "ezcoder", title: "EZ Coder", version: "1.0.0" },
    },
    10_000,
  )
    .then((result) => {
      if (result.protocolVersion !== 1) throw incompatible();
      initialized = true;
      return {
        personalLogin: list(result.authMethods).some(
          (entry) => object(entry).id === "oauth-personal",
        ),
        canLoad: object(result.agentCapabilities).loadSession === true,
      };
    })
    .catch((error: unknown) => {
      const reason = error instanceof GeminiAcpError ? error : incompatible();
      close(reason);
      throw reason;
    });
  void ready.catch(() => {});

  return {
    async startSession({
      signIn = false,
      resume,
      mcpServers = [],
    }: { signIn?: boolean; resume?: string; mcpServers?: AgyMcpServer[] } = {}) {
      if (starting) throw new GeminiAcpError("failed", "Antigravity is already connecting.");
      starting = true;
      try {
        const { personalLogin, canLoad } = await ready;
        if (resume && (!validSessionId(resume) || !canLoad)) {
          throw new GeminiAcpError(
            "incompatible",
            "This Antigravity CLI cannot reopen the saved session.",
          );
        }
        if (signIn) {
          if (!personalLogin)
            throw new GeminiAcpError(
              "incompatible",
              "Personal Google sign-in is unavailable. Try signing in with `agy` in a terminal.",
            );
          try {
            await request("authenticate", { methodId: "oauth-personal" }, 5 * 60_000);
          } catch (error) {
            if (error instanceof GeminiAcpError) throw error;
            throw new GeminiAcpError(
              "login_failed",
              "Google sign-in did not complete. Try again or sign in with `agy` in a terminal.",
            );
          }
        }
        if (!sessionId) {
          let result;
          loadingId = resume;
          try {
            result = await request(
              resume ? "session/load" : "session/new",
              {
                cwd,
                mcpServers,
                ...(resume ? { sessionId: resume } : {}),
              },
              30_000,
            );
          } catch (error) {
            throw rpcFailure(
              error,
              () =>
                new GeminiAcpError(
                  "failed",
                  resume
                    ? "Antigravity could not reopen the saved session."
                    : "Antigravity could not open a session in this project.",
                ),
            );
          }
          const returned = result.sessionId ?? resume;
          if (!validSessionId(returned) || (resume && returned !== resume)) {
            close(incompatible());
            throw incompatible();
          }
          sessionId = returned;
          if (Array.isArray(result.configOptions)) config = configOptions(result.configOptions);
        }
        return config;
      } finally {
        loadingId = undefined;
        starting = false;
      }
    },
    get sessionId() {
      return sessionId;
    },
    async setConfig(id: string, value: string) {
      if (
        !sessionId ||
        prompting ||
        configuring ||
        !config.some(
          (option) => option.id === id && option.options.some((choice) => choice.value === value),
        )
      ) {
        throw new GeminiAcpError("failed", "This Antigravity setting is not available now.");
      }
      configuring = true;
      try {
        const result = await request(
          "session/set_config_option",
          { sessionId, configId: id, value },
          15_000,
        );
        config = configOptions(result.configOptions);
        return config;
      } finally {
        configuring = false;
      }
    },
    async prompt(input: string) {
      if (!sessionId || prompting || configuring)
        throw new GeminiAcpError("failed", "Antigravity is not ready for another turn.");
      prompting = true;
      cancelled = false;
      try {
        const result = await request(
          "session/prompt",
          { sessionId, prompt: [{ type: "text", text: input }] },
          30 * 60_000,
        );
        return { stopReason: cancelled ? "cancelled" : (text(result.stopReason) ?? "end_turn") };
      } catch (error) {
        throw rpcFailure(
          error,
          () => new GeminiAcpError("failed", "Antigravity could not complete the turn."),
        );
      } finally {
        clearTimeout(cancelTimer);
        clearPermissions();
        prompting = false;
      }
    },
    answerPermission,
    cancel() {
      if (!prompting || cancelled) return;
      cancelled = true;
      clearPermissions();
      send({ method: "session/cancel", params: { sessionId } });
      cancelTimer = setTimeout(
        () =>
          close(
            new GeminiAcpError(
              "closed",
              "Antigravity did not stop after cancellation. Connect again to start a new session.",
            ),
          ),
        timeouts?.cancel ?? 5000,
      );
      cancelTimer.unref();
    },
    close: () => close(),
  };
}
