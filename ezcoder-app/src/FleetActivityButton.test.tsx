// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFleetActivity, getFleetLog, type FleetActivity } from "./agent";
import { FleetActivityButton } from "./FleetActivityButton";

vi.mock("./agent", () => ({
  getFleetActivity: vi.fn(),
  getFleetLog: vi.fn(),
}));

const logMock = vi.mocked(getFleetLog);
const activityMock = vi.mocked(getFleetActivity);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ACTIVITY: FleetActivity = {
  jobs: [
    {
      id: "fj1",
      name: "e2e",
      kind: "test",
      state: "running",
      node: "gpu-box",
      updatedAt: "2026-11-27T10:00:00.000Z",
    },
    {
      id: "fj2",
      name: "build",
      kind: "build",
      state: "queued",
      updatedAt: "2026-11-27T10:00:00.000Z",
    },
    {
      id: "fj3",
      name: "recent test",
      kind: "test",
      state: "passed",
      node: "gpu-box",
      updatedAt: "2026-11-27T09:55:00.000Z",
    },
  ],
  services: [
    {
      id: "s1",
      name: "ollama",
      kind: "inference",
      state: "running",
      node: "gpu-box",
      summary: "HTTP endpoint is ready.",
      endpoints: [],
    },
    { id: "s2", name: "gone", kind: "browser", state: "stopped", node: "gpu-box", endpoints: [] },
  ],
};

describe("FleetActivityButton", () => {
  it("is hidden without live work or recent completions", () => {
    render(<FleetActivityButton activity={{ jobs: [], services: [] }} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lists recent completions without including them in the live count", () => {
    render(<FleetActivityButton activity={ACTIVITY} />);
    fireEvent.click(screen.getByRole("button", { name: "3 on other machines" }));
    const dialog = screen.getByRole("dialog", { name: "On other machines" });
    expect(dialog.textContent).toContain("3 live \u00b7 1 recent");
    expect(dialog.textContent).toContain("Running on gpu-box");
    expect(dialog.textContent).toContain("Waiting for a machine");
    expect(dialog.textContent).toContain("Passed on gpu-box");
    expect(dialog.textContent).toContain("HTTP endpoint is ready.");
    expect(dialog.textContent).not.toContain("gone");
  });

  it("keeps the last job and its log accessible when it finishes", async () => {
    const job = ACTIVITY.jobs[0]!;
    const { rerender } = render(<FleetActivityButton activity={{ jobs: [job], services: [] }} />);
    fireEvent.click(screen.getByRole("button", { name: "1 on other machines" }));

    rerender(
      <FleetActivityButton
        activity={{
          jobs: [
            {
              ...job,
              state: "failed",
              summary: "Missing confirmation",
              evidence: "Evidence saved to /fixture/e2e.",
            },
          ],
          services: [],
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "Recent fleet results" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "On other machines" }).textContent).toContain(
      "0 live \u00b7 1 recent",
    );
    expect(screen.getByText("Failed on gpu-box")).toBeTruthy();
    expect(screen.getByText("Missing confirmation")).toBeTruthy();
    expect(screen.getByText("Evidence saved to /fixture/e2e.")).toBeTruthy();
    logMock.mockResolvedValueOnce("test failed");
    fireEvent.click(screen.getByRole("button", { name: "View log of e2e" }));
    expect((await screen.findByLabelText("Log")).textContent).toBe("test failed");
    expect(logMock).toHaveBeenLastCalledWith("job", job.id, 200);

    // The backend ages the job out, but an already open log stays visible.
    rerender(<FleetActivityButton activity={{ jobs: [], services: [] }} />);
    expect(screen.queryByRole("button", { name: "Recent fleet results" })).toBeNull();
    expect(screen.getByLabelText("Log").textContent).toBe("test failed");
  });

  it("opens the last lines of a job's or service's log", async () => {
    logMock.mockResolvedValueOnce("line 1\nline 2").mockResolvedValueOnce("svc up");
    render(<FleetActivityButton activity={ACTIVITY} />);
    fireEvent.click(screen.getByRole("button", { name: "3 on other machines" }));
    fireEvent.click(screen.getByRole("button", { name: "View log of e2e" }));
    expect((await screen.findByLabelText("Log")).textContent).toBe("line 1\nline 2");
    expect(logMock).toHaveBeenCalledWith("job", "fj1", 200);
    fireEvent.click(screen.getAllByRole("button", { name: "Close" }).slice(-1)[0]!);
    fireEvent.click(screen.getByRole("button", { name: "3 on other machines" }));
    fireEvent.click(screen.getByRole("button", { name: "View log of ollama" }));
    expect((await screen.findByLabelText("Log")).textContent).toBe("svc up");
    expect(logMock).toHaveBeenLastCalledWith("service", "s1", 200);
  });

  it("polls the project's fleet activity when none is given", async () => {
    activityMock.mockResolvedValue(ACTIVITY);
    render(<FleetActivityButton />);
    expect(await screen.findByRole("button", { name: "3 on other machines" })).toBeTruthy();
  });
});
