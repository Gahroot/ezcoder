import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * `ezcoder play-service install | uninstall`: run `play-service start --detach`
 * at login, so the service is reachable from the phone without opening the
 * desktop app.
 *
 * - macOS: LaunchAgent `~/Library/LaunchAgents/dev.ezcoder.play-service.plist`
 *   (RunAtLoad, KeepAlive=false, AbandonProcessGroup).
 * - Linux: systemd user unit `~/.config/systemd/user/ezcoder-play-service.service`
 *   (`$XDG_CONFIG_HOME` honoured; oneshot, KillMode=process, WantedBy=default.target).
 * - Windows: scheduled task "EZ Coder Play service" with a logon trigger for this
 *   user (schtasks /XML; no run-time limit).
 *
 * Decision: the login item only *launches* the service (`start --detach`
 * exits once it's healthy, or at once when one already runs); nothing
 * supervises or restarts it. So `play-service stop` is honoured, and
 * uninstalling never stops a running service (or its jobs).
 * Only the user's own agent folders are written.
 */

export const LAUNCH_AGENT_LABEL = "dev.ezcoder.play-service";
export const SYSTEMD_UNIT = "ezcoder-play-service.service";
export const WINDOWS_TASK = "EZ Coder Play service";

export type LoginPlatform = "darwin" | "linux" | "win32";

export interface LoginItemOptions {
  platform: LoginPlatform;
  home: string;
  /** argv that runs ezcoder: [node, ...execArgv, script]. */
  command: string[];
  env?: NodeJS.ProcessEnv;
  /** macOS: the user's uid (launchctl domain gui/<uid>). */
  uid?: number;
  /** Run a command (tests inject one); default spawnSync. */
  run?: (cmd: string, args: string[]) => { status: number | null; output: string };
  /** Where the play dir is (Windows writes its task XML there briefly). */
  playDir: string;
}

export interface LoginItemResult {
  ok: boolean;
  platform: LoginPlatform;
  /** The file written (or removed). */
  file: string;
  /** Commands run, with their exit codes. */
  commands: { argv: string[]; status: number | null }[];
  error?: string;
}

const xml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

/** systemd ExecStart quoting: each argument double-quoted, `\`, `"`, `%`, `$` escaped. */
const unitArg = (s: string) =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

/** Windows command-line quoting for one argument (CommandLineToArgvW rules). */
export function winArg(s: string): string {
  if (s && !/[\s"]/.test(s)) return s;
  let out = '"';
  let slashes = 0;
  for (const ch of s) {
    if (ch === "\\") {
      slashes++;
      continue;
    }
    if (ch === '"') {
      out += "\\".repeat(slashes * 2 + 1) + '"';
    } else {
      out += "\\".repeat(slashes) + ch;
    }
    slashes = 0;
  }
  return `${out}${"\\".repeat(slashes * 2)}"`;
}

export function launchAgentFile(home: string): string {
  return path.join(home, "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);
}

export function systemdUnitFile(home: string, env: NodeJS.ProcessEnv = {}): string {
  const config =
    env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : path.join(home, ".config");
  return path.join(config, "systemd", "user", SYSTEMD_UNIT);
}

export function launchAgentPlist(argv: string[], home: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(home)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
</dict>
</plist>
`;
}

export function systemdUnit(argv: string[], home: string): string {
  return `[Unit]
Description=EZ Coder Play service (launch at login)

[Service]
Type=oneshot
ExecStart=${argv.map(unitArg).join(" ")}
WorkingDirectory=${home}
# Launch only: the service detaches; stopping or removing this unit never kills it.
KillMode=process
RemainAfterExit=no

[Install]
WantedBy=default.target
`;
}

export function windowsTaskXml(argv: string[], user: string, home: string): string {
  const [exe = "", ...args] = argv;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts the EZ Coder Play service at login.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xml(user)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Hidden>false</Hidden>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(exe)}</Command>
      <Arguments>${xml(args.map(winArg).join(" "))}</Arguments>
      <WorkingDirectory>${xml(home)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

function defaultRun(cmd: string, args: string[]): { status: number | null; output: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  return { status: r.error ? -1 : r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

function writeFileAtomic(file: string, content: string | Buffer, mode = 0o644): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}

/** The argv the login item runs. */
export function loginArgv(command: string[]): string[] {
  return [...command, "play-service", "start", "--detach"];
}

export function installLoginItem(opts: LoginItemOptions): LoginItemResult {
  const run = opts.run ?? defaultRun;
  const env = opts.env ?? process.env;
  const argv = loginArgv(opts.command);
  const commands: LoginItemResult["commands"] = [];
  const exec = (cmd: string, args: string[]) => {
    const r = run(cmd, args);
    commands.push({ argv: [cmd, ...args], status: r.status });
    return r;
  };
  if (opts.platform === "darwin") {
    const file = launchAgentFile(opts.home);
    writeFileAtomic(file, launchAgentPlist(argv, opts.home));
    const domain = `gui/${opts.uid ?? process.getuid?.() ?? 0}`;
    // Reinstall: drop the loaded copy first (fails harmlessly when absent).
    exec("launchctl", ["bootout", `${domain}/${LAUNCH_AGENT_LABEL}`]);
    const r = exec("launchctl", ["bootstrap", domain, file]);
    return r.status === 0
      ? { ok: true, platform: "darwin", file, commands }
      : { ok: false, platform: "darwin", file, commands, error: r.output || "launchctl failed" };
  }
  if (opts.platform === "linux") {
    const file = systemdUnitFile(opts.home, env);
    writeFileAtomic(file, systemdUnit(argv, opts.home));
    exec("systemctl", ["--user", "daemon-reload"]);
    const r = exec("systemctl", ["--user", "enable", SYSTEMD_UNIT]);
    return r.status === 0
      ? { ok: true, platform: "linux", file, commands }
      : {
          ok: false,
          platform: "linux",
          file,
          commands,
          error: r.output || "systemctl --user enable failed (is a systemd user session running?)",
        };
  }
  const user =
    env.USERDOMAIN && env.USERNAME ? `${env.USERDOMAIN}\\${env.USERNAME}` : (env.USERNAME ?? "");
  const file = path.join(opts.playDir, "login-task.xml");
  // schtasks reads UTF-16 LE with a BOM.
  writeFileAtomic(
    file,
    Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(windowsTaskXml(argv, user, opts.home), "utf16le"),
    ]),
    0o600,
  );
  try {
    const r = exec("schtasks", ["/Create", "/TN", WINDOWS_TASK, "/XML", file, "/F"]);
    return r.status === 0
      ? { ok: true, platform: "win32", file: `task:${WINDOWS_TASK}`, commands }
      : {
          ok: false,
          platform: "win32",
          file: `task:${WINDOWS_TASK}`,
          commands,
          error: r.output || "schtasks /Create failed",
        };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

export function uninstallLoginItem(opts: LoginItemOptions): LoginItemResult {
  const run = opts.run ?? defaultRun;
  const env = opts.env ?? process.env;
  const commands: LoginItemResult["commands"] = [];
  const exec = (cmd: string, args: string[]) => {
    const r = run(cmd, args);
    commands.push({ argv: [cmd, ...args], status: r.status });
    return r;
  };
  if (opts.platform === "darwin") {
    const file = launchAgentFile(opts.home);
    const domain = `gui/${opts.uid ?? process.getuid?.() ?? 0}`;
    // The service detached from the job (AbandonProcessGroup): bootout doesn't stop it.
    exec("launchctl", ["bootout", `${domain}/${LAUNCH_AGENT_LABEL}`]);
    fs.rmSync(file, { force: true });
    return { ok: true, platform: "darwin", file, commands };
  }
  if (opts.platform === "linux") {
    const file = systemdUnitFile(opts.home, env);
    exec("systemctl", ["--user", "disable", SYSTEMD_UNIT]);
    fs.rmSync(file, { force: true });
    exec("systemctl", ["--user", "daemon-reload"]);
    return { ok: true, platform: "linux", file, commands };
  }
  const r = exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK, "/F"]);
  // Already absent counts as uninstalled.
  const absent = /cannot find|does not exist/i.test(r.output);
  return r.status === 0 || absent
    ? { ok: true, platform: "win32", file: `task:${WINDOWS_TASK}`, commands }
    : {
        ok: false,
        platform: "win32",
        file: `task:${WINDOWS_TASK}`,
        commands,
        error: r.output || "schtasks /Delete failed",
      };
}
