import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type http from "node:http";
import type { GeminiAcpUpdate, GeminiPreview, GeminiSource, GeminiState } from "@prestyj/protocol";
import {
  connectGemini,
  GeminiAcpError,
  validSessionId,
} from "@prestyj/engine/internal/core/antigravity/acp-client.js";
import { createSessionBroadcast, redactSessionData } from "./session-broadcast.js";

export class GeminiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ApprovedGeminiHandoff {
  source: GeminiSource;
  draft: GeminiPreview;
}

interface RecordV1 {
  version: 1;
  cwd: string;
  sessionId: string;
  source?: GeminiSource;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isRecord(value: RecordV1): boolean {
  return (
    value?.version === 1 &&
    typeof value.cwd === "string" &&
    validSessionId(value.sessionId) &&
    (value.source === undefined ||
      (value.source !== null &&
        typeof value.source.cwd === "string" &&
        typeof value.source.sessionPath === "string"))
  );
}

export async function geminiDirectory(cwd: string): Promise<string> {
  try {
    if (path.isAbsolute(cwd)) {
      const real = await fs.realpath(cwd);
      if ((await fs.stat(real)).isDirectory()) return real;
    }
  } catch {
    /* unavailable directory */
  }
  throw new GeminiRequestError(409, "The Gemini working directory is unavailable.");
}

export function createGeminiSessions(
  directory: string,
  consumeLaunch: (ref: string, cwd: string) => ApprovedGeminiHandoff,
) {
  const sessions = new Map<string, GeminiSubscriptionSession>();
  const claimed = new Set<string>();

  async function open(requestedCwd: string, rawTarget: unknown) {
    if (!rawTarget || typeof rawTarget !== "object")
      throw new GeminiRequestError(400, "Invalid session target.");
    const { kind, launch, record, ...extra } = rawTarget as Record<string, unknown>;
    if (
      kind !== "gemini-subscription" ||
      Object.keys(extra).length ||
      (launch !== undefined && (typeof launch !== "string" || record !== undefined)) ||
      (record !== undefined && (typeof record !== "string" || !uuid.test(record)))
    ) {
      throw new GeminiRequestError(400, "Invalid Gemini session target.");
    }
    const cwd = await geminiDirectory(requestedCwd);
    let saved: RecordV1 | undefined;
    const recordId = typeof record === "string" ? record : randomUUID();
    const filename = path.join(directory, `${recordId}.json`);
    if (typeof record === "string") {
      try {
        saved = JSON.parse(await fs.readFile(filename, "utf8")) as RecordV1;
        if (!isRecord(saved)) throw new Error();
      } catch {
        throw new GeminiRequestError(404, "The saved Gemini session could not be read.");
      }
      if (saved.cwd !== cwd || requestedCwd !== cwd) {
        throw new GeminiRequestError(409, "Reopen Gemini in its approved working directory.");
      }
    }
    if (claimed.has(recordId))
      throw new GeminiRequestError(409, "This Gemini session is already open.");
    const approved =
      typeof launch === "string"
        ? consumeLaunch(launch, cwd === requestedCwd ? cwd : "")
        : undefined;
    const id = randomUUID();
    claimed.add(recordId);
    const session = createSubscriptionSession({
      cwd,
      saved,
      approved,
      recordId,
      persist: async (metadata) => {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        const temporary = path.join(directory, `.${randomUUID()}.tmp`);
        const handle = await fs.open(temporary, "wx", 0o600);
        try {
          try {
            await handle.writeFile(JSON.stringify(metadata));
            await handle.sync();
          } finally {
            await handle.close();
          }
          // Publish a complete file atomically, without replacing any existing record.
          await fs.link(temporary, filename);
        } finally {
          await fs.unlink(temporary).catch(() => {});
        }
      },
      release: () => claimed.delete(recordId),
    });
    sessions.set(id, session);
    void session.connect();
    return { sessionId: id, cwd, sessionPath: null };
  }

  return {
    open,
    get: (id: string) => sessions.get(id),
    close(id: string) {
      const session = sessions.get(id);
      if (!session) return false;
      sessions.delete(id);
      session.dispose();
      return true;
    },
    closeAll() {
      for (const s of sessions.values()) s.dispose();
      sessions.clear();
    },
  };
}

function createSubscriptionSession({
  cwd,
  saved,
  approved,
  persist,
  recordId,
  release,
}: {
  cwd: string;
  saved?: RecordV1;
  approved?: ApprovedGeminiHandoff;
  persist: (record: RecordV1) => Promise<void>;
  recordId: string;
  release: () => void;
}) {
  let resume = saved?.sessionId;
  let disposed = false;
  let connecting = false;
  let signInDismissed = false;
  let client: ReturnType<typeof connectGemini> | undefined;
  const state: GeminiState = {
    cwd,
    source: approved?.source ?? saved?.source,
    draft: approved?.draft,
    record: saved ? recordId : undefined,
    config: [],
    status: "connecting",
    busy: false,
    transcript: [],
  };
  const clients = new Set<{ res: http.ServerResponse }>();
  const broadcast = createSessionBroadcast({ clients });
  const emit = () => {
    if (!disposed) broadcast("gemini_state", state);
  };
  type Transcript = { entries: GeminiState["transcript"]; sizes: number[]; bytes: number };
  const newTranscript = (): Transcript => ({ entries: [], sizes: [], bytes: 0 });
  let live = newTranscript();
  state.transcript = live.entries;
  let replay: Transcript | undefined;
  const permissions = new Map<number, NonNullable<GeminiState["permission"]>>();
  function append(target: Transcript, entry: GeminiState["transcript"][number]) {
    const { entries, sizes } = target;
    const toolId = entry.type === "tool" ? entry.id : undefined;
    const toolIndex = toolId
      ? entries.findIndex((old) => old.type === "tool" && old.id === toolId)
      : -1;
    const oldTool = entries[toolIndex];
    if (entry.type === "tool" && oldTool?.type === "tool") {
      entry = {
        ...entry,
        title: entry.title ?? oldTool.title,
        status: entry.status ?? oldTool.status,
        diffs: entry.diffs ?? oldTool.diffs,
      };
    }
    const size = Buffer.byteLength(JSON.stringify(entry));
    if (size > 512 * 1024) return;
    const previous = entries.at(-1);
    if (toolIndex !== -1) {
      target.bytes -= sizes[toolIndex];
      entries[toolIndex] = entry;
      sizes[toolIndex] = size;
    } else if (
      (entry.type === "text" ||
        entry.type === "thought" ||
        (entry.type === "user" && target === replay)) &&
      previous?.type === entry.type &&
      (sizes.at(-1) ?? 0) + size < 64 * 1024
    ) {
      previous.text += entry.text;
      sizes[sizes.length - 1] += size;
    } else {
      entries.push(entry);
      sizes.push(size);
    }
    target.bytes += size;
    while (target.bytes > 1024 * 1024 || entries.length > 600) {
      entries.shift();
      target.bytes -= sizes.shift() ?? 0;
    }
  }
  function update(event: GeminiAcpUpdate) {
    if (disposed) return;
    switch (event.type) {
      case "config":
        state.config = event.config;
        break;
      case "disconnected":
        client = undefined;
        if (!connecting) {
          state.status = "closed";
          state.message = event.message;
        }
        break;
      case "permission":
        permissions.set(event.permission.id, event.permission);
        state.permission = permissions.values().next().value;
        break;
      case "permission_closed":
        permissions.delete(event.id);
        state.permission = permissions.values().next().value;
        break;
      default:
        append(replay ?? live, event);
        if (replay) return;
    }
    emit();
  }
  function fail(error: unknown) {
    state.status = error instanceof GeminiAcpError ? error.code : "failed";
    state.message =
      error instanceof GeminiAcpError
        ? error.message
        : "Gemini could not save or open this session. Try reconnecting.";
  }

  return {
    publicState: () => redactSessionData(state),
    events(res: http.ServerResponse) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const entry = { res };
      clients.add(entry);
      res.on("close", () => clients.delete(entry));
      createSessionBroadcast({ clients: [entry] })("gemini_state", state);
    },
    async connect(signIn = false) {
      if (disposed || connecting || state.busy || state.status === "ready") return;
      connecting = true;
      signInDismissed = false;
      state.signingIn = signIn || undefined;
      state.status = "connecting";
      state.message = undefined;
      emit();
      try {
        if ((await geminiDirectory(cwd)) !== cwd || disposed) throw new Error();
        if (signInDismissed) return;
        const acp = (client ??= connectGemini({ cwd, trackWorker: true, onUpdate: update }));
        replay = resume && !acp.sessionId ? newTranscript() : undefined;
        const config = await acp.startSession({ signIn, resume });
        state.signingIn = undefined;
        if (signInDismissed || disposed) return;
        if (!resume && acp.sessionId) {
          await persist({ version: 1, cwd, sessionId: acp.sessionId, source: state.source });
          resume = acp.sessionId;
          state.record = recordId;
        }
        if (!disposed && client === acp) {
          if (replay) {
            live = replay;
            state.transcript = live.entries;
          }
          state.config = config;
          state.status = "ready";
        } else if (!disposed) {
          fail(new GeminiAcpError("closed", "Antigravity disconnected. Try reconnecting."));
        }
      } catch (error) {
        if (signInDismissed || disposed) return;
        fail(error);
        if (
          !(error instanceof GeminiAcpError) ||
          (error.code !== "auth_required" && error.code !== "login_failed")
        )
          client?.close();
      } finally {
        replay = undefined;
        connecting = false;
        state.signingIn = undefined;
        emit();
      }
    },
    prompt(text: string | undefined, sendDraft: boolean, promptId?: string) {
      if (!client || state.status !== "ready" || state.busy)
        throw new GeminiRequestError(409, "Gemini is not ready to send.");
      const draft = state.draft;
      if (sendDraft !== Boolean(draft))
        throw new GeminiRequestError(409, "Send the reviewed draft explicitly.");
      const input = draft
        ? `${draft.summary}${draft.files.length ? `\n\nSelected files (path and text):\n${JSON.stringify(draft.files)}` : ""}`
        : text;
      if (!input?.trim() || Buffer.byteLength(input) > 128 * 1024)
        throw new GeminiRequestError(400, "Enter a message within the size limit.");
      state.busy = true;
      state.promptId = promptId;
      state.draft = undefined;
      state.message = undefined;
      append(live, { type: "user", text: input });
      emit();
      const acp = client;
      void (async () => {
        try {
          await acp.prompt(input);
        } catch (error) {
          if (!client || (error instanceof GeminiAcpError && error.code === "auth_required"))
            fail(error);
          else state.message = "Antigravity could not complete the turn.";
        } finally {
          state.busy = false;
          emit();
        }
      })();
    },
    async configure(id: string, value: string) {
      if (!client || state.status !== "ready" || state.busy)
        throw new GeminiRequestError(409, "Gemini is not ready to change options.");
      state.busy = true;
      emit();
      try {
        state.config = await client.setConfig(id, value);
      } catch {
        throw new GeminiRequestError(409, "Antigravity did not accept that option.");
      } finally {
        state.busy = false;
        emit();
      }
    },
    permission(id: number, option?: string) {
      if (!client?.answerPermission(id, option))
        throw new GeminiRequestError(409, "That permission request is no longer available.");
    },
    cancel() {
      client?.cancel();
    },
    dismiss() {
      if (!state.signingIn && state.status !== "auth_required" && state.status !== "login_failed")
        return;
      signInDismissed = true;
      state.signingIn = undefined;
      client?.close();
      state.status = "closed";
      state.message = "Google sign-in dismissed. Reconnect when ready.";
      emit();
    },
    dispose() {
      disposed = true;
      client?.close();
      for (const { res } of clients) res.end();
      clients.clear();
      release();
    },
  };
}

export type GeminiSubscriptionSession = ReturnType<typeof createSubscriptionSession>;
