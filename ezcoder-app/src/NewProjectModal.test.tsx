// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createProject, selectProject } from "./agent";
import { NewProjectModal } from "./NewProjectModal";

vi.mock("./agent", () => ({ createProject: vi.fn(), selectProject: vi.fn() }));
afterEach(cleanup);

it("retries opening the exact created path without recreating the folder or losing the name", async () => {
  const cwd = "/actual/location/my-project";
  vi.mocked(createProject).mockResolvedValue(cwd);
  vi.mocked(selectProject)
    .mockRejectedValueOnce("Agent start failed")
    .mockRejectedValueOnce("Still unavailable")
    .mockResolvedValueOnce();
  const onCreated = vi.fn();
  render(<NewProjectModal projectsRoot="/configured" onClose={vi.fn()} onCreated={onCreated} />);
  const name = screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(name, { target: { value: "My Project!" } });
  fireEvent.click(screen.getByRole("button", { name: "Create" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Agent start failed");
  expect(screen.getByText(cwd)).toBeTruthy();
  expect(onCreated).not.toHaveBeenCalled();
  expect(name.value).toBe("My Project!");
  fireEvent.click(screen.getByRole("button", { name: "Retry open" }));
  expect(await screen.findByText(/Still unavailable/)).toBeTruthy();
  expect(name.value).toBe("My Project!");
  fireEvent.click(screen.getByRole("button", { name: "Retry open" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledExactlyOnceWith(cwd));

  expect(createProject).toHaveBeenCalledExactlyOnceWith("my-project");
  expect(vi.mocked(selectProject).mock.calls).toEqual([[cwd], [cwd], [cwd]]);
});
