import type http from "node:http";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { AntigravityEvent, AntigravityResponse } from "@prestyj/protocol";
import { AntigravityError, connectAntigravity } from "../antigravity/acp-client.js";
import { json, readBody } from "./http.js";

type Stream = {
  response: http.ServerResponse;
  client?: ReturnType<typeof connectAntigravity>;
  busy: boolean;
  turnId?: string;
  pendingCancels: Set<string>;
};

const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(value);
const closed = () =>
  new AntigravityError("closed", "Antigravity disconnected. Connect again to start a new session.");

export function createAntigravityRoutes() {
  const streams = new Map<string, Stream>();
  let disposed = false;

  function emit(stream: Stream, event: AntigravityEvent): void {
    if (!stream.response.destroyed && !stream.response.writableEnded)
      stream.response.write(`data: ${JSON.stringify({ type: "antigravity", data: event })}\n\n`);
  }

  function attach(id: string | null, res: http.ServerResponse): void {
    if (!validId(id) || disposed || streams.has(id)) {
      json(res, 409, { error: "Cannot open this Antigravity event stream." });
      return;
    }
    const stream: Stream = { response: res, busy: false, pendingCancels: new Set() };
    streams.set(id, stream);
    res.once("close", () => {
      if (streams.get(id) === stream) streams.delete(id);
      stream.client?.close();
    });
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.write(": connected\n\n");
  }

  async function dispatch(body: Record<string, unknown>): Promise<AntigravityResponse> {
    const { action, connectionId: id } = body;
    if (disposed || !validId(id)) throw closed();
    const stream = streams.get(id);
    if (action === "disconnect") {
      stream?.client?.close();
      stream?.response.end();
      return { ok: true };
    }
    if (!stream || stream.response.destroyed || stream.response.writableEnded) throw closed();
    if (action === "cancel" && stream.client && validId(body.turnId)) {
      if (stream.turnId === body.turnId) stream.client.cancel();
      else {
        // Stop and Send use independent requests and can arrive out of order.
        const oldest = stream.pendingCancels.values().next().value;
        if (stream.pendingCancels.size >= 32 && oldest) stream.pendingCancels.delete(oldest);
        stream.pendingCancels.add(body.turnId);
      }
      return { ok: true };
    }
    if (action === "permission" && stream.client) {
      if (
        typeof body.id !== "number" ||
        typeof body.optionId !== "string" ||
        !stream.client.answerPermission(body.id, body.optionId)
      )
        throw new AntigravityError(
          "failed",
          "This Antigravity permission request is no longer available.",
        );
      return { ok: true };
    }
    if (stream.busy)
      throw new AntigravityError("failed", "Antigravity is already working on a request.");
    stream.busy = true;
    try {
      if (action === "connect") {
        if (stream.client)
          throw new AntigravityError("failed", "Disconnect the current Antigravity session first.");
        const { cwd, binary } = body;
        if (binary !== undefined && typeof binary !== "string")
          throw new AntigravityError(
            "unavailable",
            "Choose an absolute path to the agy executable.",
          );
        if (
          typeof cwd !== "string" ||
          !isAbsolute(cwd) ||
          !(await stat(cwd).catch(() => null))?.isDirectory()
        )
          throw new AntigravityError(
            "failed",
            "Choose an existing project folder to use Antigravity.",
          );
        if (
          streams.get(id) !== stream ||
          stream.response.destroyed ||
          stream.response.writableEnded
        )
          throw closed();
        stream.client = connectAntigravity({
          cwd,
          binary,
          trackWorker: true,
          onUpdate: (update) => emit(stream, { connectionId: id, turnId: stream.turnId, update }),
        });
      }
      const { client } = stream;
      if (!client) throw closed();
      if (action === "connect" || action === "sign_in") {
        return { ok: true, config: await client.startSession({ signIn: action === "sign_in" }) };
      }
      if (action === "config" && typeof body.id === "string" && typeof body.value === "string") {
        return { ok: true, config: await client.setConfig(body.id, body.value) };
      }
      if (
        action === "prompt" &&
        validId(body.turnId) &&
        typeof body.text === "string" &&
        body.text.trim()
      ) {
        if (stream.pendingCancels.delete(body.turnId)) return { ok: true, stopReason: "cancelled" };
        stream.turnId = body.turnId;
        return { ok: true, ...(await client.prompt(body.text)) };
      }
      throw new AntigravityError("failed", "Invalid Antigravity request.");
    } finally {
      stream.turnId = undefined;
      stream.busy = false;
    }
  }

  async function request(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const raw = await readBody(req, res);
      if (raw === null) return;
      const body: unknown = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new SyntaxError();
      const result = await dispatch(body as Record<string, unknown>);
      if (!res.destroyed) json(res, 200, result);
    } catch (error) {
      const result: AntigravityResponse =
        error instanceof AntigravityError
          ? { ok: false, code: error.code, message: error.message }
          : {
              ok: false,
              code: "failed",
              message:
                error instanceof SyntaxError
                  ? "Invalid Antigravity request."
                  : "Antigravity could not complete the request.",
            };
      if (!res.destroyed) json(res, 200, result);
    }
  }

  return {
    handle(
      req: http.IncomingMessage,
      res: http.ServerResponse,
      url: string,
      method: string,
    ): boolean {
      if (url === "/antigravity" && method === "POST") {
        void request(req, res);
        return true;
      }
      if (method === "GET" && url.startsWith("/antigravity/events?")) {
        attach(new URL(url, "http://localhost").searchParams.get("connectionId"), res);
        return true;
      }
      return false;
    },
    dispose() {
      disposed = true;
      for (const stream of streams.values()) {
        stream.client?.close();
        stream.response.end();
      }
      streams.clear();
    },
  };
}
