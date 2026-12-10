// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetChoices } from "./remembered-toggle";

vi.mock("./studio-ticker", () => ({
  subscribeTick: () => () => {},
  studioMotionAllowed: () => false,
}));
const api = vi.hoisted(() => ({ answerPlayRequest: vi.fn(), answerPlayApproval: vi.fn() }));
vi.mock("./agent", () => api);

import {
  PlayRequestsTray,
  approvalsFor,
  expiryLabel,
  quickAnswers,
  requestsFor,
} from "./PlayRequestsTray";
import type { PlayApprovalRequest, PlayState } from "./agent";

const STATE: PlayState = {
  channels: [
    {
      id: "web",
      name: "web",
      lead: { name: "Kapitan", critter: { body: "round", ears: "none", eyes: "big", tint: "sky" } },
      folders: ["/work/app"],
      about: {},
      coders: [
        {
          project: "/work/app",
          sessionPath: "/s/s1.jsonl",
          title: "Ship it",
          status: "asking",
          queued: 0,
        },
      ],
      watch: { ci: true, pr: true },
      projectWatch: {},
      allowSteps: [],
      createdAt: "x",
      dir: "/home/.ezcoder/play/channels/web",
      status: "asking",
      reading: [],
    },
  ],
  requests: [
    {
      sessionId: "s1",
      channelId: "web",
      project: "/work/app",
      sessionPath: "/s/s1.jsonl",
      askId: "a1",
      questions: [{ id: "push", question: "Push to main?", kind: "confirm", detail: "3 commits" }],
    },
    {
      sessionId: "s2",
      channelId: "web",
      project: null,
      sessionPath: "/s/lead.jsonl",
      askId: "a2",
      questions: [{ id: "why", question: "What should it say?", kind: "text" }],
    },
  ],
};

const CODER = { channelId: "web", project: "/work/app", sessionPath: "/s/s1.jsonl" };
const CAPTAIN = { channelId: "web", project: null };

beforeEach(() => {
  forgetChoices();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  api.answerPlayRequest.mockReset();
  api.answerPlayApproval.mockReset();
});
afterEach(cleanup);

describe("PlayRequestsTray", () => {
  it("approves a coder's risky step through its session's question", async () => {
    api.answerPlayRequest.mockResolvedValue(undefined);
    render(<PlayRequestsTray state={STATE} place={CODER} onView={vi.fn()} />);
    expect(screen.getByText("Push to main?")).toBeTruthy();
    // Who asks: the coder's project; the detail is its tooltip.
    expect(screen.getByText("app")).toBeTruthy();
    expect(screen.getByTitle("3 commits")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(api.answerPlayRequest).toHaveBeenCalledWith("s1", "a1", { push: "Yes" }),
    );
  });

  it("rejects, and every to-do's question opens it, with no View key", () => {
    api.answerPlayRequest.mockResolvedValue(undefined);
    const onView = vi.fn();
    const { unmount } = render(<PlayRequestsTray state={STATE} place={CODER} onView={onView} />);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(api.answerPlayRequest).toHaveBeenCalledWith("s1", "a1", { push: "No" });
    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^View app's question/ }));
    expect(onView).toHaveBeenCalledWith(STATE.requests[0]);
    unmount();
    render(<PlayRequestsTray state={STATE} place={CAPTAIN} onView={onView} />);
    fireEvent.click(screen.getByRole("button", { name: /^View Kapitan's question/ }));
    expect(onView).toHaveBeenLastCalledWith(STATE.requests[1]);
  });

  it("says when an answer didn't land", async () => {
    api.answerPlayRequest.mockRejectedValue(new Error("no question is awaiting an answer"));
    render(<PlayRequestsTray state={STATE} place={CODER} onView={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect((await screen.findByRole("alert")).textContent).toContain("no question");
  });

  it("shows a coder its own questions, and the captain its whole channel's", () => {
    const { rerender } = render(<PlayRequestsTray state={STATE} place={CODER} onView={vi.fn()} />);
    expect(screen.getByText("Push to main?")).toBeTruthy();
    expect(screen.queryByText("What should it say?")).toBeNull();
    expect(screen.getByText("1 request")).toBeTruthy();
    rerender(<PlayRequestsTray state={STATE} place={CAPTAIN} onView={vi.fn()} />);
    expect(screen.getByText("What should it say?")).toBeTruthy();
    expect(screen.getByText("Push to main?")).toBeTruthy();
    expect(screen.getByText("2 requests")).toBeTruthy();
    // An earlier job's session in the same project shows none of the live job's.
    rerender(
      <PlayRequestsTray
        state={STATE}
        place={{ ...CODER, sessionPath: "/s/old.jsonl" }}
        onView={vi.fn()}
      />,
    );
    expect(screen.queryByRole("region", { name: "Requests" })).toBeNull();
    rerender(
      <PlayRequestsTray
        state={STATE}
        place={{ channelId: "web", project: "/work/other" }}
        onView={vi.fn()}
      />,
    );
    expect(screen.queryByRole("region", { name: "Requests" })).toBeNull();
    rerender(<PlayRequestsTray state={STATE} place={null} onView={vi.fn()} />);
    expect(screen.queryByRole("region", { name: "Requests" })).toBeNull();
  });

  it("folds away, and isn't there with nothing to ask", () => {
    const { rerender } = render(<PlayRequestsTray state={STATE} place={CODER} onView={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Needs you/ }));
    expect(screen.queryByText("Push to main?")).toBeNull();
    rerender(
      <PlayRequestsTray state={{ ...STATE, requests: [] }} place={CODER} onView={vi.fn()} />,
    );
    expect(screen.queryByRole("region", { name: "Requests" })).toBeNull();
  });

  it("picks a place's to-dos", () => {
    expect(requestsFor(STATE.requests, CAPTAIN)).toHaveLength(2);
    expect(requestsFor(STATE.requests, CODER)).toEqual([STATE.requests[0]]);
    expect(requestsFor(STATE.requests, { channelId: "ops", project: null })).toEqual([]);
    expect(requestsFor(STATE.requests, null)).toEqual([]);
  });

  it("offers a short choice's options as buttons, the recommended one last", () => {
    expect(
      quickAnswers({
        id: "q",
        question: "Which?",
        kind: "choice",
        options: [
          { label: "A", recommended: true },
          { label: "B", value: "b" },
        ],
      }),
    ).toEqual([
      { label: "B", value: "b", primary: false },
      { label: "A", value: "A", primary: true },
    ]);
    expect(quickAnswers({ id: "q", question: "x", kind: "text" })).toBeNull();
    // A coder's risky step: Reject, This job, Allow once (recommended, where Approve sits).
    expect(
      quickAnswers({
        id: "approve",
        question: "Allow the app coder: git push?",
        kind: "choice",
        options: [
          { label: "Reject", value: "reject" },
          { label: "This job", value: "job" },
          { label: "Allow once", value: "once", recommended: true },
        ],
      })?.map((a) => a.value),
    ).toEqual(["reject", "job", "once"]);
  });
});

const APPROVAL: PlayApprovalRequest = {
  approvalId: "pa_1",
  kind: "risky",
  objectiveId: "po_1",
  jobId: "pj_1",
  channelId: "web",
  sessionId: "s9",
  askId: "k9",
  project: "/work/app",
  riskClass: "push",
  action: { summary: "git push origin fix", detail: "2 commits" },
  why: "Open the pull request",
  consequence: "The branch is public",
  blocksDelivery: true,
  actionHash: "h",
  state: "pending",
  createdAt: "2026-12-07T10:00:00Z",
  expiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
};
const SCOPE: PlayApprovalRequest = {
  ...APPROVAL,
  approvalId: "pa_2",
  kind: "scope",
  riskClass: undefined,
  action: { summary: "Add a project", detail: "" },
  addProjects: ["/work/api"],
};

describe("PlayRequestsTray: objective approvals", () => {
  const withApprovals = (approvals: PlayApprovalRequest[]): PlayState => ({
    ...STATE,
    requests: [],
    approvals,
  });

  it("shows what, why, consequence, risk class and expiry", () => {
    render(<PlayRequestsTray state={withApprovals([APPROVAL])} place={CAPTAIN} onView={vi.fn()} />);
    expect(screen.getByText("git push origin fix")).toBeTruthy();
    expect(screen.getByText("Push")).toBeTruthy();
    expect(screen.getByText(/expires in 3h/)).toBeTruthy();
    expect(screen.getByText("Why: Open the pull request")).toBeTruthy();
    expect(screen.getByText("Consequence: The branch is public")).toBeTruthy();
    expect(screen.getByText("1 request")).toBeTruthy();
  });

  it("asks again before approving a risky class, and denies at once", async () => {
    api.answerPlayApproval.mockResolvedValue(undefined);
    render(<PlayRequestsTray state={withApprovals([APPROVAL])} place={CAPTAIN} onView={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(api.answerPlayApproval).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("push step");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, approve" }));
    await waitFor(() => expect(api.answerPlayApproval).toHaveBeenCalledWith("pa_1", "approve"));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Yes, approve" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(api.answerPlayApproval).toHaveBeenLastCalledWith("pa_1", "deny");
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("approves a scope request in one click, and says when it didn't land", async () => {
    api.answerPlayApproval.mockRejectedValue(new Error("not_pending"));
    render(<PlayRequestsTray state={withApprovals([SCOPE])} place={CAPTAIN} onView={vi.fn()} />);
    expect(screen.getByText("Add a project (api)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(api.answerPlayApproval).toHaveBeenCalledWith("pa_2", "approve");
    expect((await screen.findByRole("alert")).textContent).toContain("not_pending");
  });

  it("picks a place's approvals", () => {
    expect(approvalsFor([APPROVAL], CAPTAIN)).toEqual([APPROVAL]);
    expect(approvalsFor([APPROVAL], CODER)).toEqual([APPROVAL]);
    expect(approvalsFor([APPROVAL], { channelId: "web", project: "/work/other" })).toEqual([]);
    expect(approvalsFor([APPROVAL], { channelId: "ops", project: null })).toEqual([]);
    expect(approvalsFor([{ ...APPROVAL, state: "approved" }], CAPTAIN)).toEqual([]);
    expect(approvalsFor([APPROVAL], null)).toEqual([]);
  });

  it("words an expiry", () => {
    const now = Date.parse("2026-12-07T10:00:00Z");
    expect(expiryLabel("2026-12-07T10:05:00Z", now)).toBe("expires in 5m");
    expect(expiryLabel("2026-12-07T13:00:00Z", now)).toBe("expires in 3h");
    expect(expiryLabel("2026-12-10T10:00:00Z", now)).toBe("expires in 3d");
    expect(expiryLabel("2026-12-07T09:00:00Z", now)).toBe("expired");
  });
});
