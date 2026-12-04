import type http from "node:http";
import { log } from "@prestyj/core";
import type { FeatureMapActRequest, FeatureMapFixResponse } from "@prestyj/protocol";
import type { FeatureMapHandle } from "./feature-map-watch.js";
import { json, readBody } from "./http.js";

const ACT_BODY_BYTES = 4 * 1024;
const ID_MAX = 600;

function actRequest(raw: string): FeatureMapActRequest | null {
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const ok = (v: unknown): v is string =>
      typeof v === "string" && v.length > 0 && v.length <= ID_MAX;
    return ok(o.featureId) && ok(o.actionId)
      ? { featureId: o.featureId, actionId: o.actionId }
      : null;
  } catch {
    return null;
  }
}

/** What `POST /feature-map/fix` needs from the window: kept narrow so tests pass fakes. */
export interface FeatureMapFixDeps {
  /** The project folder the fix's edits come back into. */
  cwd(): string;
  /** The window's provider, so the node picked is signed in to it. */
  provider(): string | undefined;
  /** A paired node that can take one more agent now, or undefined (`defaultOverflowMachine`). */
  pickNode(cwd: string, provider: string | undefined): Promise<string | undefined>;
  /** Start a background agent on `machine` (the window's `session.spawnSubAgent`). */
  spawn(
    label: string,
    task: string,
    options: { machine: string; cwd: string },
  ): Promise<{ agent_id: string }>;
  /** Why the window can't take a fix now (Fix all is running), or null. */
  busy(): Promise<string | null>;
}

const LOCAL: FeatureMapFixResponse = { ran: "local" };

/** Run the action's fix on a free fleet node; `local` (having started nothing) otherwise. */
async function fixOnFleet(
  featureMap: FeatureMapHandle,
  fix: FeatureMapFixDeps,
  body: FeatureMapActRequest,
): Promise<{ status: number; body: unknown }> {
  const busy = await fix.busy();
  if (busy) return { status: 409, body: { error: busy } };
  const snapshot = await featureMap.snapshot();
  const action = snapshot.features
    .find((f) => f.id === body.featureId)
    ?.actions.find((a) => a.id === body.actionId);
  if (!action) return { status: 404, body: { error: "That fix is no longer on the map" } };
  const cwd = fix.cwd();
  try {
    const node = await fix.pickNode(cwd, fix.provider());
    if (!node) return { status: 200, body: LOCAL };
    const agent = await fix.spawn(`Fix: ${action.subject}`, action.ask, { machine: node, cwd });
    await featureMap.act(body.featureId, body.actionId);
    const ran: FeatureMapFixResponse = { ran: "fleet", node, agentId: agent.agent_id };
    return { status: 200, body: ran };
  } catch (error) {
    log("WARN", "feature-map", "fleet fix didn't start; running it here", {
      action: body.actionId,
      error: String(error),
    });
    return { status: 200, body: LOCAL };
  }
}

/**
 * The Feature map: `GET /feature-map` is the window's current map, `POST /feature-map/act` notes
 * that one of its actions was sent to the agent, `POST /feature-map/fix` runs an action's fix on a
 * free fleet node (or answers `local` for the window's agent to take it). Code windows only
 * (`featureMap` null elsewhere).
 */
export function handleFeatureMapRoutes(
  featureMap: FeatureMapHandle | null,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
  fix: FeatureMapFixDeps | null = null,
): boolean {
  if (url !== "/feature-map" && url !== "/feature-map/act" && url !== "/feature-map/fix") {
    return false;
  }
  if (!featureMap) {
    json(res, 404, { error: "The feature map is only in code windows" });
    return true;
  }
  if (method === "GET" && url === "/feature-map") {
    featureMap
      .snapshot()
      .then((snapshot) => {
        if (!res.destroyed) json(res, 200, snapshot);
      })
      .catch((error: unknown) => {
        log("WARN", "feature-map", "snapshot failed", { error: String(error) });
        if (!res.destroyed) json(res, 500, { error: "Could not check this project's map" });
      });
    return true;
  }
  if (method === "POST" && url === "/feature-map/act") {
    void (async () => {
      const raw = await readBody(req, res, ACT_BODY_BYTES);
      if (raw === null) return;
      const body = actRequest(raw);
      if (!body) {
        json(res, 400, { error: "featureId and actionId are required" });
        return;
      }
      json(res, 200, { ok: await featureMap.act(body.featureId, body.actionId) });
    })().catch((error: unknown) => {
      log("WARN", "feature-map", "act failed", { error: String(error) });
      if (!res.destroyed) json(res, 500, { error: "Could not note the action" });
    });
    return true;
  }
  if (method === "POST" && url === "/feature-map/fix") {
    void (async () => {
      const raw = await readBody(req, res, ACT_BODY_BYTES);
      if (raw === null) return;
      const body = actRequest(raw);
      if (!body) {
        json(res, 400, { error: "featureId and actionId are required" });
        return;
      }
      if (!fix) {
        json(res, 200, LOCAL);
        return;
      }
      const out = await fixOnFleet(featureMap, fix, body);
      if (!res.destroyed) json(res, out.status, out.body);
    })().catch((error: unknown) => {
      log("WARN", "feature-map", "fix failed", { error: String(error) });
      if (!res.destroyed) json(res, 500, { error: "Could not start the fix" });
    });
    return true;
  }
  json(res, 405, { error: "method not allowed" });
  return true;
}
