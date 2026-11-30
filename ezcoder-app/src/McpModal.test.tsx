// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { listMcpServers, listProjects, type McpServerRow } from "./agent";
import { addMcpServer } from "./agent";
import { ask } from "@tauri-apps/plugin-dialog";
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
import { McpModal } from "./McpModal";

vi.mock("./agent", () => ({
  openUrl: vi.fn(),
  addMcpServer: vi.fn(),
  listMcpServers: vi.fn(),
  listProjects: vi.fn(),
  loginMcpServer: vi.fn(),
  removeMcpServer: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));
vi.mock("./toast", () => ({ toast: vi.fn() }));

const listMcpServersMock = vi.mocked(listMcpServers);
const listProjectsMock = vi.mocked(listProjects);

const SERVER: McpServerRow = {
  name: "github",
  scope: "global",
  ok: true,
  toolCount: 12,
  kind: "http",
  summary: "https://example.test/mcp",
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("McpModal", () => {
  it("requires a project and confirmation for pasted project scope", async () => {
    listProjectsMock.mockResolvedValue([]);
    listMcpServersMock.mockResolvedValue([]);
    vi.mocked(addMcpServer).mockResolvedValue({
      ok: true,
      name: "docs",
      connected: true,
      toolCount: 1,
    });
    vi.mocked(ask).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<McpModal onClose={vi.fn()} />);
    const line = "claude mcp add --scope project docs -- docs-server";
    fireEvent.change(screen.getByPlaceholderText(/claude mcp add/), { target: { value: line } });
    expect(screen.getByRole("button", { name: "Project" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add" });
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/Type a project path/), {
      target: { value: "/work/app" },
    });
    fireEvent.click(add);
    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining("/work/app/.ezcoder/mcp.json"),
      expect.anything(),
    );
    await waitFor(() => expect(add.disabled).toBe(false));
    expect(addMcpServer).not.toHaveBeenCalled();
    fireEvent.click(add);
    await waitFor(() => expect(addMcpServer).toHaveBeenCalledWith(line, "project", "/work/app"));
  });

  it("says the list couldn't be fetched instead of 'No MCP's configured', and retries", async () => {
    listProjectsMock.mockResolvedValue([]);
    // Mount lists twice (initial + scope effect); both fail.
    listMcpServersMock.mockRejectedValue(new Error("daemon down"));

    render(<McpModal onClose={vi.fn()} />);

    expect(await screen.findByText("Couldn't reach the agent to list servers.")).toBeTruthy();
    expect(screen.queryByText(/No MCP.s configured/)).toBeNull();

    listMcpServersMock.mockResolvedValue([SERVER]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("github")).toBeTruthy();
    expect(screen.queryByText("Couldn't reach the agent to list servers.")).toBeNull();
  });
});
