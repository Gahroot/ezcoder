import { describe, expect, it, vi } from "vitest";
import { routeCliCommandInput, type CliSubcommandName } from "./command-routing.js";

function handlers(calls: string[]): Record<CliSubcommandName, () => void> {
  return {
    pixel: () => calls.push("pixel"),
    mcp: () => calls.push("mcp"),
    login: () => calls.push("login"),
    logout: () => calls.push("logout"),
    sessions: () => calls.push("sessions"),
    telegram: () => calls.push("telegram"),
    serve: () => calls.push("serve"),
    doctor: () => calls.push("doctor"),
    acp: () => calls.push("acp"),
    "agent-home-login": () => calls.push("agent-home-login"),
    "agent-home": () => calls.push("agent-home"),
    validate: () => calls.push("validate"),
    node: () => calls.push("node"),
    fleet: () => calls.push("fleet"),
    cloud: () => calls.push("cloud"),
    goals: () => calls.push("goals"),
    workbench: () => calls.push("workbench"),
  };
}

describe("routeCliCommandInput", () => {
  it("no longer dispatches Antigravity as a subcommand", () => {
    const calls: string[] = [];
    expect(
      routeCliCommandInput({
        argv: ["node", "ezcoder", "antigravity"],
        printHelp: vi.fn(),
        exit: vi.fn() as never,
        handlers: handlers(calls),
      }),
    ).toEqual({ kind: "main", subcommand: "antigravity" });
    expect(calls).toEqual([]);
  });

  it("prints top-level help before dispatching subcommands", () => {
    const argv = ["node", "ezcoder", "login", "--help"];
    const printHelp = vi.fn();
    const exit = vi.fn((code: number) => {
      throw new Error(`exit:${code}`);
    });

    expect(() => routeCliCommandInput({ argv, printHelp, exit, handlers: handlers([]) })).toThrow(
      "exit:0",
    );
    expect(printHelp).toHaveBeenCalledOnce();
  });

  it("lets fleet-style commands show their own usage for --help", () => {
    for (const sub of ["fleet", "node", "goals", "validate", "cloud", "workbench"] as const) {
      const argv = ["node", "ezcoder", sub, "run", "--help"];
      const calls: string[] = [];
      const printHelp = vi.fn();
      const exit = vi.fn((code: number) => {
        throw new Error(`exit:${code}`);
      });
      expect(routeCliCommandInput({ argv, printHelp, exit, handlers: handlers(calls) })).toEqual({
        kind: "handled",
        subcommand: sub,
      });
      expect(calls).toEqual([sub]);
      expect(argv).toEqual(["node", "ezcoder", "help"]);
      expect(printHelp).not.toHaveBeenCalled();
    }
  });

  it("dispatches subcommands and strips command tokens only for modes that parse their own flags", () => {
    const calls: string[] = [];
    const sessionsArgv = ["node", "ezcoder", "sessions", "--foo"];
    const loginArgv = ["node", "ezcoder", "login", "--foo"];

    expect(
      routeCliCommandInput({
        argv: sessionsArgv,
        printHelp: vi.fn(),
        exit: vi.fn() as never,
        handlers: handlers(calls),
      }),
    ).toEqual({ kind: "handled", subcommand: "sessions" });
    expect(sessionsArgv).toEqual(["node", "ezcoder", "--foo"]);

    expect(
      routeCliCommandInput({
        argv: loginArgv,
        printHelp: vi.fn(),
        exit: vi.fn() as never,
        handlers: handlers(calls),
      }),
    ).toEqual({ kind: "handled", subcommand: "login" });
    expect(loginArgv).toEqual(["node", "ezcoder", "login", "--foo"]);
    expect(calls).toEqual(["sessions", "login"]);
  });

  it("converts continue into a later TUI resume route without handling it as a subcommand", () => {
    const argv = ["node", "ezcoder", "continue", "--model", "x"];
    const calls: string[] = [];

    expect(
      routeCliCommandInput({
        argv,
        printHelp: vi.fn(),
        exit: vi.fn() as never,
        handlers: handlers(calls),
      }),
    ).toEqual({ kind: "continue" });
    expect(argv).toEqual(["node", "ezcoder", "--model", "x"]);
    expect(calls).toEqual([]);
  });
});
