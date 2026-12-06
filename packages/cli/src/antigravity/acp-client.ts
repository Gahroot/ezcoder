import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { killProcessTree } from "@prestyj/engine/internal/utils/process.js";
import { findAntigravity } from "./executable.js";

import type {
  AntigravityConfig,
  AntigravityErrorCode,
  AntigravityPermission,
  AntigravityUpdate,
} from "@prestyj/protocol";

export class AntigravityError extends Error {
  constructor(
    readonly code: AntigravityErrorCode,
    message: string,
  ) {
    super(message);
  }
}

class RpcError extends Error {
  constructor(readonly code: unknown) {
    super("Antigravity rejected the ACP request.");
  }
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

function configOptions(value: unknown): AntigravityConfig[] {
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
  new AntigravityError(
    "incompatible",
    "This Antigravity CLI does not support ACP v1. Check `agy acp --help` or update Antigravity CLI.",
  );
const authRequired = () =>
  new AntigravityError(
    "auth_required",
    "Sign in with a personal Google account to use Antigravity.",
  );
const closed = () =>
  new AntigravityError("closed", "Antigravity disconnected. Connect again to start a new session.");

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

export function connectAntigravity({
  cwd,
  binary,
  trackWorker = false,
  onUpdate,
}: {
  cwd: string;
  binary?: string;
  trackWorker?: boolean;
  onUpdate: (update: AntigravityUpdate) => void;
}) {
  if (binary !== undefined && (!isAbsolute(binary) || binary.includes("\0"))) {
    throw new AntigravityError("unavailable", "Choose an absolute path to the agy executable.");
  }
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "GG_APP_TOKEN"),
  );
  const executable = binary ?? findAntigravity(env);
  if (!executable)
    throw new AntigravityError(
      "unavailable",
      "Could not find Antigravity CLI. Install it and add agy to PATH, or choose the absolute executable path.",
    );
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
  let stopped: AntigravityError | undefined;
  let sessionId: string | undefined;
  let config: AntigravityConfig[] = [];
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
    { rpcId: number | string; options: AntigravityPermission["options"] }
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

  function close(error?: AntigravityError): void {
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
            new AntigravityError(
              "failed",
              "Antigravity did not respond in time. Connect again to start a new session.",
            ),
          ),
        timeoutMs,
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
      if (message.error) entry.reject(new RpcError(object(message.error).code));
      else entry.resolve(object(message.result));
      return;
    }
    const params = object(message.params);
    const current = sessionId !== undefined && params.sessionId === sessionId;
    if (typeof id === "number" || typeof id === "string") {
      if (method !== "session/request_permission") {
        send({ id, error: { code: -32601, message: "Method not supported" } });
        return;
      }
      const options: AntigravityPermission["options"] = list(params.options).flatMap((entry) => {
        const { optionId, name, kind } = object(entry);
        if (
          typeof optionId !== "string" ||
          typeof name !== "string" ||
          (kind !== "allow_once" &&
            kind !== "allow_always" &&
            kind !== "reject_once" &&
            kind !== "reject_always")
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
      onUpdate({
        type: "permission",
        permission: {
          id: permissionId,
          title: text(object(params.toolCall).title) ?? "Antigravity tool request",
          details: permissionDetails(params.toolCall),
          options,
        },
      });
      return;
    }
    if (method !== "session/update" || !current) return;
    const update = object(params.update);
    if (update.sessionUpdate === "config_option_update") {
      config = configOptions(update.configOptions);
      onUpdate({ type: "config", config });
    } else if (
      promptRequest !== undefined &&
      (update.sessionUpdate === "agent_message_chunk" ||
        update.sessionUpdate === "agent_thought_chunk")
    ) {
      const content = object(update.content);
      if (content.type === "text" && typeof content.text === "string") {
        onUpdate({
          type: update.sessionUpdate === "agent_message_chunk" ? "text" : "thought",
          text: content.text,
        });
      }
    } else if (
      promptRequest !== undefined &&
      (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
      typeof update.toolCallId === "string"
    ) {
      onUpdate({
        type: "tool",
        id: update.toolCallId,
        title: text(update.title),
        status: text(update.status),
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
      new AntigravityError(
        "unavailable",
        "Could not start Antigravity CLI. Install it and add agy to PATH, or choose the absolute executable path.",
      ),
    ),
  );
  child.once("close", () => close(initialized ? closed() : incompatible()));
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
      return list(result.authMethods).some((entry) => object(entry).id === "oauth-personal");
    })
    .catch((error: unknown) => {
      const reason = error instanceof AntigravityError ? error : incompatible();
      close(reason);
      throw reason;
    });
  void ready.catch(() => {});

  return {
    async startSession({ signIn = false }: { signIn?: boolean } = {}) {
      const personalLogin = await ready;
      if (signIn) {
        if (!personalLogin)
          throw new AntigravityError(
            "incompatible",
            "This Antigravity CLI did not offer personal Google sign-in. Try signing in with `agy` in a terminal.",
          );
        try {
          await request("authenticate", { methodId: "oauth-personal" }, 5 * 60_000);
        } catch (error) {
          if (error instanceof AntigravityError) throw error;
          throw new AntigravityError(
            "login_failed",
            "Google sign-in did not complete. Try again or sign in with `agy` in a terminal.",
          );
        }
      }
      if (!sessionId) {
        let result;
        try {
          result = await request("session/new", { cwd, mcpServers: [] }, 30_000);
        } catch (error) {
          if (error instanceof RpcError && error.code === -32000) throw authRequired();
          if (error instanceof AntigravityError) throw error;
          throw new AntigravityError(
            "failed",
            "Antigravity could not open a session in this project.",
          );
        }
        sessionId = text(result.sessionId);
        if (!sessionId) {
          close(incompatible());
          throw incompatible();
        }
        config = configOptions(result.configOptions);
      }
      return config;
    },
    async setConfig(id: string, value: string) {
      if (
        !sessionId ||
        prompting ||
        !config.some(
          (option) => option.id === id && option.options.some((choice) => choice.value === value),
        )
      ) {
        throw new AntigravityError("failed", "This Antigravity setting is not available now.");
      }
      const result = await request(
        "session/set_config_option",
        { sessionId, configId: id, value },
        15_000,
      );
      config = configOptions(result.configOptions);
      return config;
    },
    async prompt(input: string) {
      if (!sessionId || prompting)
        throw new AntigravityError("failed", "Antigravity is not ready for another turn.");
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
        if (error instanceof RpcError && error.code === -32000) throw authRequired();
        throw error;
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
            new AntigravityError(
              "closed",
              "Antigravity did not stop after cancellation. Connect again to start a new session.",
            ),
          ),
        5000,
      );
      cancelTimer.unref();
    },
    close: () => close(),
  };
}
