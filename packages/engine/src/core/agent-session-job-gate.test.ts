import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Message } from "@prestyj/ai";
import type { AgentSession } from "./agent-session.js";
import { useFakeHome } from "../test-support/fake-home.js";
import { removeWhenReleased } from "./lsp/test-support.js";

interface Notifications {
  enqueue(kind: string, id: string, text: string, options?: { terminal?: boolean }): boolean;
  drain(): { kind: string }[];
}
interface Internals {
  notifications: Notifications;
  getHookFollowUpMessages(): Promise<Message[] | null>;
}
let cwd: string;
let restoreHome: () => void;
let session: AgentSession;
let internal: Internals;

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "ez-session-job-gate-"));
  restoreHome = useFakeHome(cwd);
  await fs.mkdir(path.join(cwd, ".ezcoder"));
  await fs.writeFile(
    path.join(cwd, ".ezcoder", "settings.json"),
    JSON.stringify({ idealReviewEnabled: false }),
  );
  const { AgentSession: Session } = await import("./agent-session.js");
  session = new Session({
    provider: "anthropic",
    model: "claude-test",
    cwd,
    transient: true,
    projectCustomization: false,
    loadExtensions: false,
    systemPrompt: "test",
    allowedTools: ["read"],
  });
  await session.initialize();
  internal = session as unknown as Internals;
});
afterEach(async () => {
  await session?.dispose();
  restoreHome?.();
  await removeWhenReleased(cwd);
});

const JOB_GATE = "[job results ready — collect them and finish the chain]";

function texts(messages: Message[] | null): string[] {
  return (messages ?? []).map((m) =>
    typeof m.content === "string" ? m.content : JSON.stringify(m.content),
  );
}

describe("pending fleet/validation job results gate", () => {
  it("keeps a run from ending with unread fleet job results", async () => {
    internal.notifications.enqueue("fleet", "job-1", "job finished: 3 tests passed", {
      terminal: true,
    });
    const followUp = await internal.getHookFollowUpMessages();
    expect(texts(followUp)).toContain(JOB_GATE);
    expect(followUp?.[0]?.provenance).toMatchObject({
      kind: "completion_gate",
      visibility: "hidden",
    });
    // The forced turn's steering drain delivers the results, so the gate closes.
    internal.notifications.drain();
    expect(await internal.getHookFollowUpMessages()).toBeNull();
  });

  it("fires for unread validation results too", async () => {
    internal.notifications.enqueue("validation", "job-2", "validation failed", {
      terminal: true,
    });
    expect(texts(await internal.getHookFollowUpMessages())).toContain(JOB_GATE);
  });

  it("ignores other notification kinds and a clean queue", async () => {
    internal.notifications.enqueue("goal", "goal-1", "goal reached", { terminal: true });
    internal.notifications.enqueue("preview", "live", "preview updated");
    expect(await internal.getHookFollowUpMessages()).toBeNull();
    expect(await internal.getHookFollowUpMessages()).toBeNull();
  });

  it("goes silent after two injections so a stuck gate cannot loop", async () => {
    internal.notifications.enqueue("fleet", "job-3", "job finished", { terminal: true });
    expect(texts(await internal.getHookFollowUpMessages())).toContain(JOB_GATE);
    expect(texts(await internal.getHookFollowUpMessages())).toContain(JOB_GATE);
    expect(await internal.getHookFollowUpMessages()).toBeNull();
  });
});
