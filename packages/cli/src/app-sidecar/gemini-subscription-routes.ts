import type http from "node:http";
import { json, readBody } from "./http.js";
import {
  GeminiRequestError,
  type GeminiSubscriptionSession,
} from "./gemini-subscription-sessions.js";

export function geminiResponseError(res: http.ServerResponse, error: unknown) {
  json(res, error instanceof GeminiRequestError ? error.status : 500, {
    error:
      error instanceof GeminiRequestError ? error.message : "Gemini subscription request failed.",
  });
}

export async function geminiBody(req: http.IncomingMessage, res: http.ServerResponse) {
  const raw = await readBody(req, res, 256 * 1024);
  if (raw === null) return null;
  try {
    const body: unknown = raw ? JSON.parse(raw) : {};
    if (body && typeof body === "object" && !Array.isArray(body))
      return body as Record<string, unknown>;
  } catch {
    /* invalid input */
  }
  throw new GeminiRequestError(400, "Invalid request body.");
}

export async function handleGeminiRoutes(
  session: GeminiSubscriptionSession,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
) {
  try {
    if (method === "GET" && url.split("?")[0] === "/events") return session.events(res);
    if (method === "GET" && url === "/state") return json(res, 200, session.publicState());
    if (method !== "POST")
      return json(res, 404, { error: "Not available in Gemini subscription sessions." });
    const body = await geminiBody(req, res);
    if (!body) return;
    switch (url) {
      case "/prompt":
        session.prompt(
          typeof body.text === "string" ? body.text : undefined,
          body.sendDraft === true,
          typeof body.promptId === "string" && /^[0-9]{1,20}$/.test(body.promptId)
            ? body.promptId
            : undefined,
        );
        break;
      case "/cancel":
        session.cancel();
        break;
      case "/gemini/sign-in":
        void session.connect(true);
        break;
      case "/gemini/reconnect":
        void session.connect();
        break;
      case "/gemini/dismiss":
        session.dismiss();
        break;
      case "/gemini/config":
        if (typeof body.id !== "string" || typeof body.value !== "string")
          throw new GeminiRequestError(400, "Choose an option.");
        await session.configure(body.id, body.value);
        break;
      case "/gemini/permission":
        if (
          typeof body.id !== "number" ||
          (body.option !== undefined && typeof body.option !== "string")
        )
          throw new GeminiRequestError(400, "Invalid permission answer.");
        session.permission(body.id, body.option);
        break;
      default:
        return json(res, 404, { error: "Not available in Gemini subscription sessions." });
    }
    json(res, 200, { ok: true });
  } catch (error) {
    geminiResponseError(res, error);
  }
}
