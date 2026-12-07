import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LAUNCH_AGENT_LABEL,
  SYSTEMD_UNIT,
  WINDOWS_TASK,
  installLoginItem,
  launchAgentFile,
  systemdUnitFile,
  uninstallLoginItem,
  winArg,
  type LoginItemOptions,
  type LoginPlatform,
} from "./login-item.js";

// Never the real agent folders: a throwaway home, and commands recorded, not run.
let home: string;
let calls: string[][];
let taskXml: string | null;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ez-login-item-"));
  calls = [];
  taskXml = null;
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function opts(platform: LoginPlatform, status = 0, output = ""): LoginItemOptions {
  return {
    platform,
    home,
    playDir: path.join(home, ".ezcoder", "play"),
    command: ["/opt/node/bin/node", "/opt/ez coder/cli.js"],
    env: { USERDOMAIN: "PC", USERNAME: "ana" },
    uid: 501,
    run: (cmd, args) => {
      calls.push([cmd, ...args]);
      const xml = args[args.indexOf("/XML") + 1];
      if (cmd === "schtasks" && args.includes("/XML") && xml) {
        // The XML is UTF-16 LE with a BOM, as schtasks reads it.
        const raw = fs.readFileSync(xml);
        expect([raw[0], raw[1]]).toEqual([0xff, 0xfe]);
        taskXml = raw.subarray(2).toString("utf16le");
      }
      return { status, output };
    },
  };
}

describe("play-service login item", () => {
  it("macOS: writes the LaunchAgent and bootstraps it in the user's gui domain", () => {
    const out = installLoginItem(opts("darwin"));
    const file = launchAgentFile(home);
    expect(out).toMatchObject({ ok: true, platform: "darwin", file });
    expect(file).toBe(path.join(home, "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`));
    const plist = fs.readFileSync(file, "utf8");
    expect(plist).toContain(`<string>${LAUNCH_AGENT_LABEL}</string>`);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<false\/>/);
    expect(plist).toMatch(/<key>AbandonProcessGroup<\/key>\s*<true\/>/);
    for (const a of [
      "/opt/node/bin/node",
      "/opt/ez coder/cli.js",
      "play-service",
      "start",
      "--detach",
    ])
      expect(plist).toContain(`<string>${a}</string>`);
    expect(calls).toEqual([
      ["launchctl", "bootout", `gui/501/${LAUNCH_AGENT_LABEL}`],
      ["launchctl", "bootstrap", "gui/501", file],
    ]);
    calls = [];
    expect(uninstallLoginItem(opts("darwin"))).toMatchObject({ ok: true });
    expect(fs.existsSync(file)).toBe(false);
    expect(calls).toEqual([["launchctl", "bootout", `gui/501/${LAUNCH_AGENT_LABEL}`]]);
  });

  it("macOS: reports a failed bootstrap", () => {
    expect(installLoginItem(opts("darwin", 5, "Bootstrap failed"))).toMatchObject({
      ok: false,
      error: "Bootstrap failed",
    });
  });

  it("Linux: writes a systemd user unit (XDG_CONFIG_HOME honoured) and enables it", () => {
    const out = installLoginItem(opts("linux"));
    const file = systemdUnitFile(home);
    expect(file).toBe(path.join(home, ".config", "systemd", "user", SYSTEMD_UNIT));
    expect(out).toMatchObject({ ok: true, file });
    const unit = fs.readFileSync(file, "utf8");
    expect(unit).toContain(
      'ExecStart="/opt/node/bin/node" "/opt/ez coder/cli.js" "play-service" "start" "--detach"',
    );
    expect(unit).toContain("Type=oneshot");
    expect(unit).toContain("KillMode=process");
    expect(unit).toContain("WantedBy=default.target");
    expect(calls).toEqual([
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", SYSTEMD_UNIT],
    ]);
    calls = [];
    expect(uninstallLoginItem(opts("linux"))).toMatchObject({ ok: true });
    expect(fs.existsSync(file)).toBe(false);
    expect(calls[0]).toEqual(["systemctl", "--user", "disable", SYSTEMD_UNIT]);

    const xdg = path.join(home, "xdg");
    expect(systemdUnitFile(home, { XDG_CONFIG_HOME: xdg })).toBe(
      path.join(xdg, "systemd", "user", SYSTEMD_UNIT),
    );
    expect(systemdUnitFile(home, { XDG_CONFIG_HOME: "relative" })).toBe(file);
  });

  it("Windows: registers a logon task for this user from XML and leaves no file behind", () => {
    const o = opts("win32");
    const out = installLoginItem(o);
    expect(out).toMatchObject({ ok: true, platform: "win32", file: `task:${WINDOWS_TASK}` });
    expect(calls).toEqual([
      [
        "schtasks",
        "/Create",
        "/TN",
        WINDOWS_TASK,
        "/XML",
        path.join(o.playDir, "login-task.xml"),
        "/F",
      ],
    ]);
    expect(fs.existsSync(path.join(o.playDir, "login-task.xml"))).toBe(false);
    expect(taskXml).toContain("<LogonTrigger>");
    expect(taskXml).toContain("<UserId>PC\\ana</UserId>");
    expect(taskXml).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
    expect(taskXml).toContain("<Command>/opt/node/bin/node</Command>");
    expect(taskXml).toContain(
      "<Arguments>&quot;/opt/ez coder/cli.js&quot; play-service start --detach</Arguments>",
    );
    calls = [];
    expect(uninstallLoginItem(o)).toMatchObject({ ok: true });
    expect(calls).toEqual([["schtasks", "/Delete", "/TN", WINDOWS_TASK, "/F"]]);
    // Already gone counts as uninstalled.
    expect(
      uninstallLoginItem(opts("win32", 1, "ERROR: The system cannot find the file specified.")),
    ).toMatchObject({ ok: true });
    expect(uninstallLoginItem(opts("win32", 1, "Access is denied."))).toMatchObject({
      ok: false,
      error: "Access is denied.",
    });
  });

  it("quotes Windows arguments the way CommandLineToArgvW reads them", () => {
    expect(winArg("plain")).toBe("plain");
    expect(winArg("C:\\Program Files\\ez\\cli.js")).toBe('"C:\\Program Files\\ez\\cli.js"');
    expect(winArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(winArg("C:\\dir with space\\")).toBe('"C:\\dir with space\\\\"');
    expect(winArg("")).toBe('""');
  });
});
