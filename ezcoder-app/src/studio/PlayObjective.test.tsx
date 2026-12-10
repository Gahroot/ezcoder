// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./agent", () => ({ answerPlayApproval: vi.fn(), answerPlayRequest: vi.fn() }));

import {
  PlayObjectiveCard,
  dependsLabel,
  machineLabel,
  objectiveHistory,
  stageOf,
} from "./PlayObjective";
import type { PlayChannelState, PlayJob, PlayObjectiveView, PlayState } from "./agent";

afterEach(cleanup);

const job = (over: Partial<PlayJob>): PlayJob => ({
  jobId: "pj_a",
  objectiveId: "po_1",
  key: "a",
  project: "/work/app",
  title: "Fix the form",
  text: "",
  dependsOn: [],
  criteria: [],
  parallelSafe: false,
  state: "completed",
  attempts: 1,
  followUp: false,
  worktree: null,
  branch: null,
  sessionPath: null,
  sessionId: null,
  deniedClasses: [],
  evidence: null,
  error: null,
  createdAt: "x",
  updatedAt: "x",
  startedAt: null,
  endedAt: null,
  ...over,
});

const JOBS = [
  job({}),
  job({ jobId: "pj_b", key: "b", title: "Add the tests", dependsOn: ["a"], state: "running" }),
];

const OBJECTIVE = {
  objectiveId: "po_1",
  state: "running",
  paused: false,
  channelId: "obj",
  proposal: { title: "Ship the signup form" },
  jobs: JOBS,
  approvals: [],
  error: null,
} as unknown as PlayObjectiveView;

const CHANNEL = {
  id: "obj",
  name: "signup",
  objectiveId: "po_1",
  lead: { name: "Kapitan", critter: { body: "round", ears: "none", eyes: "big", tint: "sky" } },
  folders: ["/work/app"],
  about: {},
  coders: [],
  watch: { ci: false, pr: false },
  projectWatch: {},
  allowSteps: [],
  createdAt: "x",
  dir: "/d",
  status: "working",
  reading: [],
} as PlayChannelState;

const STATE: PlayState = {
  channels: [CHANNEL],
  requests: [],
  objectives: [OBJECTIVE],
  approvals: [
    {
      approvalId: "pa_1",
      kind: "risky",
      objectiveId: "po_1",
      channelId: "obj",
      sessionId: "s",
      askId: "k",
      project: "/work/app",
      riskClass: "push",
      action: { summary: "git push", detail: "" },
      why: "",
      consequence: "",
      blocksDelivery: true,
      actionHash: "h",
      state: "pending",
      createdAt: "x",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    },
  ],
  history: [
    {
      seq: 1,
      at: "2026-12-07T10:00:00Z",
      type: "objective.created",
      objectiveId: "po_1",
      summary: "Objective created",
      data: {},
    },
    {
      seq: 2,
      at: "2026-12-07T10:01:00Z",
      type: "job.state",
      objectiveId: "po_9",
      summary: "Another objective",
      data: {},
    },
    {
      seq: 3,
      at: "2026-12-07T10:02:00Z",
      type: "job.state",
      objectiveId: "po_1",
      summary: "Fix the form completed",
      data: {},
    },
  ],
};

describe("PlayObjectiveCard", () => {
  it("heads with title, state and stage; opens on jobs, approvals and history", () => {
    render(<PlayObjectiveCard state={STATE} channel={CHANNEL} />);
    expect(screen.getByText("Ship the signup form")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("Execute · 1 of 2 jobs done")).toBeTruthy();
    expect(screen.queryByText("Add the tests")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ship the signup form/ }));
    expect(screen.getByText("Add the tests")).toBeTruthy();
    expect(screen.getByText("app · after Fix the form")).toBeTruthy();
    expect(screen.getByText("git push")).toBeTruthy();
    expect(screen.getByText("Fix the form completed")).toBeTruthy();
    expect(screen.queryByText("Another objective")).toBeNull();
  });

  it("shows an archived channel as history, open", () => {
    render(
      <PlayObjectiveCard
        state={{ ...STATE, objectives: [] }}
        channel={{ ...CHANNEL, archived: true }}
      />,
    );
    expect(screen.getByText("Archived")).toBeTruthy();
    expect(screen.getByText(/kept as history\./)).toBeTruthy();
    expect(screen.getByText("Objective created")).toBeTruthy();
  });

  it("isn't there on a plain channel", () => {
    const { container } = render(
      <PlayObjectiveCard state={STATE} channel={{ ...CHANNEL, objectiveId: undefined }} />,
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("objective helpers", () => {
  it("words a stage", () => {
    expect(stageOf({ ...OBJECTIVE, state: "planning", jobs: [] })).toBe(
      "Plan: the captain is planning",
    );
    expect(stageOf({ ...OBJECTIVE, paused: true })).toBe("Paused · 1 of 2 jobs done");
    expect(stageOf({ ...OBJECTIVE, state: "completed" })).toContain("Verify");
  });

  it("names dependencies and keeps an objective's history, newest first", () => {
    expect(dependsLabel(JOBS[1]!, JOBS)).toBe("Fix the form");
    expect(dependsLabel(job({ dependsOn: ["zz"] }), JOBS)).toBe("zz");
    expect(objectiveHistory(STATE.history, "po_1").map((e) => e.seq)).toEqual([3, 1]);
  });
});

describe("machineLabel", () => {
  it("says where a job's coder runs on the Fleet, and nothing for this computer", () => {
    expect(machineLabel({ machine: "groot2", state: "running" })).toBe(" · on groot2");
    expect(machineLabel({ machine: "groot2", state: "completed" })).toBe(" · ran on groot2");
    expect(machineLabel({ machine: null, state: "running" })).toBe("");
    expect(machineLabel({ state: "queued" })).toBe("");
  });
});
