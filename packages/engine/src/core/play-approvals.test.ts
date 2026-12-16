import { describe, expect, it } from "vitest";
import { createMemoryApprovalBroker, playActionHash, type PlayRiskyAsk } from "./play-approvals.js";

const ask = (over: Partial<PlayRiskyAsk> = {}): PlayRiskyAsk => ({
  objectiveId: "po_1",
  jobId: "pj_1",
  channelId: "ch",
  sessionId: "s1",
  project: "/repo",
  riskClass: "push",
  summary: "git push",
  detail: "git push origin play/x",
  why: "share the branch",
  consequence: "remote changes",
  blocksDelivery: false,
  ...over,
});

const flush = () => new Promise((r) => setImmediate(r));

describe("memory approval broker", () => {
  it("raises a pending request with a 24 h expiry and the action hash", () => {
    const broker = createMemoryApprovalBroker({ now: () => new Date("2026-12-07T00:00:00Z") });
    void broker.requestRisky(ask());
    const [req] = broker.list("pending");
    expect(req?.approvalId).toMatch(/^pa_[a-z2-7]{26}$/);
    expect(req?.expiresAt).toBe("2026-12-08T00:00:00.000Z");
    expect(req?.actionHash).toBe(playActionHash("risky", "s1", "git push origin play/x"));
    expect(req?.actionHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("approves once; a second answer is not_pending", async () => {
    const broker = createMemoryApprovalBroker();
    const outcome = broker.requestRisky(ask());
    const id = broker.list("pending")[0]!.approvalId;
    expect(broker.answer(id, "approve", "desktop").ok).toBe(true);
    expect(await outcome).toBe("approved");
    expect(broker.answer(id, "deny", "phone")).toEqual({ ok: false, error: "not_pending" });
    expect(broker.answer("pa_nope", "deny", "phone")).toEqual({ ok: false, error: "unknown" });
  });

  it("remembers a denial per job and class, and denies later asks at once", async () => {
    const denied: string[] = [];
    const broker = createMemoryApprovalBroker({
      onDenied: (job, cls) => denied.push(`${job}:${cls}`),
    });
    const first = broker.requestRisky(ask());
    broker.answer(broker.list("pending")[0]!.approvalId, "deny", "phone");
    expect(await first).toBe("denied");
    expect(denied).toEqual(["pj_1:push"]);
    // Same class, different command: no new request.
    expect(await broker.requestRisky(ask({ detail: "git push --force" }))).toBe("denied");
    expect(broker.list("pending")).toHaveLength(0);
    // Another class in the same job, or the same class in another job, still asks.
    void broker.requestRisky(ask({ riskClass: "merge" }));
    void broker.requestRisky(ask({ jobId: "pj_2" }));
    expect(broker.list("pending")).toHaveLength(2);
    expect(broker.deniedClasses("pj_1")).toEqual(["push"]);
  });

  it("expiry is a denial", async () => {
    const broker = createMemoryApprovalBroker({ ttlMs: 5 });
    expect(await broker.requestRisky(ask())).toBe("expired");
    expect(broker.list("expired")).toHaveLength(1);
    expect(broker.deniedClasses("pj_1")).toEqual(["push"]);
  });

  it("cancels on abort and on cancelJob, without a denial", async () => {
    const broker = createMemoryApprovalBroker();
    const controller = new AbortController();
    const a = broker.requestRisky(ask(), controller.signal);
    controller.abort();
    expect(await a).toBe("cancelled");
    const b = broker.requestRisky(ask({ riskClass: "merge" }));
    await flush();
    expect(broker.cancelJob("pj_1")).toBe(1);
    expect(await b).toBe("cancelled");
    expect(broker.deniedClasses("pj_1")).toEqual([]);
  });
});
