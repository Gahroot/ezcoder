import { parseArgs } from "node:util";
import { WORKBENCH_JOURNEY_EXAMPLE } from "@prestyj/engine/internal/workbench/evidence.js";
import {
  compactWorkbenchResult,
  runWorkbenchBatch,
} from "@prestyj/engine/internal/workbench/run.js";
import {
  inspectWorkbenchProject,
  readWorkbenchJSON,
  readWorkbenchFile,
} from "@prestyj/engine/internal/workbench/discovery.js";

const HELP = `EZ Coder Workbench — drive a running app through its real UI and its own actions.

  ezcoder workbench discover
  ezcoder workbench batch --url http://127.0.0.1:5173 [--file steps.json] [--artifacts DIR] [--compact] [--require-journey]

With no --file, batch takes JSON on stdin. Replace these example labels with your app’s:
  ${WORKBENCH_JOURNEY_EXAMPLE}
--require-journey exits nonzero unless proof is ui-journey, even if every step ran successfully.
UI: open, click, fill, press, select, assert (visible), inspect, snapshot, screenshot, diagnostics.
Name reusable UI actions in .ezcoder/workbench.json. Fixture and domain steps need --allow-direct;
those steps can never turn a batch into independent UI proof. See the Workbench guide in the EZ Coder repository.
Each batch uses a fresh browser context. Use the app’s actual listening origin, not an unverified discovery hint.
For Fleet, start the isolated dev app and run this CLI inside the same worker or job.
Loopback is local to the execution environment. Never use production credentials.

App actions (Protocol v2, no browser; the app must serve the adopted Workbench runtime and share
an ephemeral EZ_WORKBENCH_SANDBOX_KEY of 32+ characters with this shell):
  ezcoder workbench adopt [--framework next|express|fastify|hono|node] [--lang ts|js] [--dry-run]
  ezcoder workbench doctor --url http://127.0.0.1:3000
  ezcoder workbench actions --url http://127.0.0.1:3000
  ezcoder workbench session start dev --url http://127.0.0.1:3000 --login auth.login --input '{"email":"dev@example.test","password":"dev-password"}'
  ezcoder workbench session list
  ezcoder workbench session end dev
  ezcoder workbench call projects.create --url http://127.0.0.1:3000 --session dev --input '{"name":"Demo"}' --expect '/id exists'
  ezcoder workbench state projects.list --url http://127.0.0.1:3000 --session dev --expect '/items length== 1' --compact
  ezcoder workbench workflow run create-project --url http://127.0.0.1:3000 --session dev [--require-journey]
  ezcoder workbench catalog sync --url http://127.0.0.1:3000
  ezcoder workbench catalog check --url http://127.0.0.1:3000

--input takes JSON (or --file F). --expect '<json-pointer> <op> <json>' repeats; ops: ==, !=, exists,
contains, >, <, length==. state runs only query actions. Workflows live in
.ezcoder/workbench/workflows/<name>.json with steps { "call", "input", "save", "expect" },
{ "assert": "/var/ptr op json" } and { "browser": [batch steps] }; "\${var.path}" interpolates.
Calls prove "direct" (functional evidence through the app's own code), never ui-journey:
workflow --require-journey passes only when a browser part is itself a ui-journey.
Everything prints JSON on stdout and exits 1 on failure, refusal, failed expectation or drift.
Sessions (.ezcoder/workbench/sessions, 0600) and run records (.ezcoder/workbench/runs) stay local.`;

const V2_COMMANDS = [
  "actions",
  "call",
  "state",
  "session",
  "workflow",
  "catalog",
  "adopt",
  "doctor",
];

const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const fail = () => {
  process.exitCode = 1;
};

function parseJsonOption(text: string, flag: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${flag} must be JSON, e.g. --input '{"name":"Demo"}'.`);
  }
}

async function readInput(values: { input?: string; file?: string }): Promise<unknown> {
  if (values.input !== undefined && values.file !== undefined)
    throw new Error("Use --input or --file, not both.");
  if (values.input !== undefined) return parseJsonOption(values.input, "--input");
  if (values.file !== undefined) return readWorkbenchFile(values.file);
  return {};
}

function requireUrl(url: string | undefined, usage: string): string {
  if (!url) throw new Error(`Missing --url (the running dev origin). Usage: ${usage}`);
  return url;
}

const callOptions = {
  url: { type: "string" },
  input: { type: "string" },
  file: { type: "string" },
  session: { type: "string" },
  expect: { type: "string", multiple: true },
  compact: { type: "boolean" },
} as const;

async function runV2(command: string, options: string[]): Promise<void> {
  const app = await import("@prestyj/engine/internal/workbench/app-actions.js");
  const cwd = process.cwd();
  const signal = AbortSignal.timeout(120_000);
  switch (command) {
    case "actions": {
      const { values, positionals } = parseArgs({
        args: options,
        options: { url: { type: "string" } },
      });
      if (positionals.length) throw new Error("Usage: actions [--url ORIGIN]");
      print(await app.listAppActions({ cwd, url: values.url, signal }));
      return;
    }
    case "call":
    case "state": {
      const { values, positionals } = parseArgs({
        args: options,
        options: callOptions,
        allowPositionals: true,
      });
      const usage = `${command} <action> --url ORIGIN [--input JSON | --file F] [--session S] [--expect '<ptr> <op> <json>']... [--compact]`;
      if (positionals.length !== 1) throw new Error(`Usage: ${usage}`);
      const result = await app.callWorkbenchAction({
        cwd,
        url: requireUrl(values.url, usage),
        name: positionals[0]!,
        input: await readInput(values),
        session: values.session,
        expect: values.expect,
        queryOnly: command === "state",
        signal,
      });
      print(values.compact ? app.compactCallResult(result, (v) => v) : result);
      if (!result.ok) fail();
      return;
    }
    case "session": {
      const [sub, ...rest] = options;
      if (sub === "list" && !rest.length) {
        const { listSessions } = await import("@prestyj/engine/internal/workbench/local.js");
        print({ ok: true, sessions: await listSessions(cwd) });
        return;
      }
      if (sub === "end" && rest.length === 1) {
        const { endSession } = await import("@prestyj/engine/internal/workbench/local.js");
        const ended = await endSession(cwd, rest[0]!);
        print({ ok: ended, session: rest[0], ended });
        if (!ended) fail();
        return;
      }
      if (sub === "start") {
        const { values, positionals } = parseArgs({
          args: rest,
          options: {
            url: { type: "string" },
            login: { type: "string" },
            input: { type: "string" },
            file: { type: "string" },
            "token-from": { type: "string" },
          },
          allowPositionals: true,
        });
        const usage =
          "session start <name> --url ORIGIN --login ACTION [--input JSON | --file F] [--token-from /ptr]";
        if (positionals.length !== 1 || !values.login) throw new Error(`Usage: ${usage}`);
        const result = await app.startWorkbenchSession({
          cwd,
          name: positionals[0]!,
          url: requireUrl(values.url, usage),
          login: values.login,
          input: await readInput(values),
          tokenFrom: values["token-from"],
          signal,
        });
        print(result);
        if (!result.ok) fail();
        return;
      }
      throw new Error(
        "Usage: session start <name> --url ORIGIN --login ACTION | session list | session end <name>",
      );
    }
    case "workflow": {
      const [sub, ...rest] = options;
      const { values, positionals } = parseArgs({
        args: rest,
        options: {
          url: { type: "string" },
          session: { type: "string" },
          vars: { type: "string" },
          artifacts: { type: "string" },
          "require-journey": { type: "boolean" },
          compact: { type: "boolean" },
        },
        allowPositionals: true,
      });
      const usage =
        "workflow run <name|file.json> --url ORIGIN [--session S] [--vars JSON] [--require-journey] [--compact]";
      if (sub !== "run" || positionals.length !== 1) throw new Error(`Usage: ${usage}`);
      const vars = values.vars === undefined ? undefined : parseJsonOption(values.vars, "--vars");
      if (vars !== undefined && (typeof vars !== "object" || vars === null || Array.isArray(vars)))
        throw new Error("--vars must be a JSON object.");
      const result = await app.runWorkbenchWorkflow({
        cwd,
        url: requireUrl(values.url, usage),
        workflow: positionals[0]!,
        session: values.session,
        vars: vars as Record<string, unknown> | undefined,
        artifactRoot: values.artifacts,
        signal,
      });
      print(values.compact ? app.compactWorkflowResult(result, (v) => v) : result);
      if (!result.ok) fail();
      else if (values["require-journey"] && !result.summary.journey) {
        fail();
        process.stderr.write(
          `Expected real UI journey proof; got ${result.summary.proofs.join(", ")}. Direct calls never count as a UI journey.\n`,
        );
      }
      return;
    }
    case "catalog": {
      const [sub, ...rest] = options;
      const { values, positionals } = parseArgs({
        args: rest,
        options: { url: { type: "string" } },
      });
      const usage = "catalog sync|check --url ORIGIN";
      if ((sub !== "sync" && sub !== "check") || positionals.length)
        throw new Error(`Usage: ${usage}`);
      const url = requireUrl(values.url, usage);
      const result =
        sub === "sync"
          ? await app.syncWorkbenchCatalog({ cwd, url, signal })
          : await app.checkWorkbenchCatalog({ cwd, url, signal });
      print(result);
      if (!result.ok) fail();
      return;
    }
    case "adopt": {
      const { ADOPT_FRAMEWORKS, adoptWorkbench } =
        await import("@prestyj/engine/internal/workbench/adopt.js");
      const { values, positionals } = parseArgs({
        args: options,
        options: {
          framework: { type: "string" },
          lang: { type: "string" },
          "dry-run": { type: "boolean" },
        },
      });
      const framework = values.framework;
      if (
        positionals.length ||
        (framework !== undefined && !(ADOPT_FRAMEWORKS as readonly string[]).includes(framework)) ||
        (values.lang !== undefined && values.lang !== "ts" && values.lang !== "js")
      )
        throw new Error(
          `Usage: adopt [--framework ${ADOPT_FRAMEWORKS.join("|")}] [--lang ts|js] [--dry-run]`,
        );
      print(
        await adoptWorkbench({
          cwd,
          framework: framework as (typeof ADOPT_FRAMEWORKS)[number] | undefined,
          language: values.lang as "ts" | "js" | undefined,
          dryRun: values["dry-run"],
        }),
      );
      return;
    }
    case "doctor": {
      const { values, positionals } = parseArgs({
        args: options,
        options: { url: { type: "string" } },
      });
      if (positionals.length) throw new Error("Usage: doctor [--url ORIGIN]");
      const result = await app.workbenchDoctor({ cwd, url: values.url, signal });
      print(result);
      if (!result.ok) fail();
      return;
    }
  }
}

export async function runWorkbench(args = process.argv.slice(2)): Promise<void> {
  const [command, ...options] = args;
  if (
    !command ||
    ["help", "-h", "--help"].includes(command) ||
    (["batch", "discover"].includes(command) &&
      options.length === 1 &&
      ["-h", "--help"].includes(options[0]!)) ||
    (V2_COMMANDS.includes(command) && options.some((option) => ["-h", "--help"].includes(option)))
  ) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  if (V2_COMMANDS.includes(command)) return runV2(command, options);
  const { values } = parseArgs({
    args: options,
    options: {
      url: { type: "string" },
      file: { type: "string" },
      compact: { type: "boolean" },
      artifacts: { type: "string" },
      "allow-direct": { type: "boolean" },
      "require-journey": { type: "boolean" },
    },
  });
  const { info, catalog } = await inspectWorkbenchProject(process.cwd());
  if (command === "discover" && !options.length) {
    process.stdout.write(`${JSON.stringify(info)}\n`);
    return;
  }
  if (command !== "batch" || !values.url) {
    throw new Error("Use ezcoder workbench discover or ezcoder workbench batch --url ORIGIN.");
  }
  if (values.file === undefined && process.stdin.isTTY)
    throw new Error("Pipe batch JSON or use --file.");
  const input =
    values.file === undefined
      ? await readWorkbenchJSON(process.stdin)
      : await readWorkbenchFile(values.file);
  const result = await runWorkbenchBatch({
    url: values.url,
    input,
    catalog,
    allowDirect: values["allow-direct"],
    artifactRoot: values.artifacts,
    signal: AbortSignal.timeout(75_000),
  });
  process.stdout.write(
    `${JSON.stringify(values.compact ? compactWorkbenchResult(result) : result)}\n`,
  );
  if (!result.ok || (values["require-journey"] && result.proof !== "ui-journey")) {
    process.exitCode = 1;
    if (result.ok) process.stderr.write(`Expected real UI journey proof; got ${result.proof}.\n`);
  }
}
