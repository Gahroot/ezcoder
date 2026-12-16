import type { AgentTool } from "@prestyj/agent";
import { z } from "zod";
import { inspectWorkbenchProject } from "../workbench/discovery.js";
import { compactWorkbenchResult, runWorkbenchBatch } from "../workbench/run.js";
import { WORKBENCH_JOURNEY_EXAMPLE, type WorkbenchEvidence } from "../workbench/evidence.js";
import { isPlanModeActive, planModeRestriction } from "../core/runtime-mode.js";

const params = z.object({
  action: z.enum([
    "discover",
    "batch",
    "actions",
    "call",
    "state",
    "workflow",
    "session",
    "catalog",
    "doctor",
    "adopt",
  ]),
  url: z
    .string()
    .optional()
    .describe(
      "Actual running dev origin on this agent’s machine; for Fleet, start the app inside this worker or job",
    ),
  batch: z
    .string()
    .max(262_144)
    .optional()
    .describe(`JSON example — replace labels with your app’s: ${WORKBENCH_JOURNEY_EXAMPLE}`),
  name: z
    .string()
    .max(200)
    .optional()
    .describe(
      "call/state: app action name; workflow: saved workflow name or file; session: session name",
    ),
  input: z.string().max(262_144).optional().describe("call/state/session start: input JSON"),
  session: z
    .string()
    .max(64)
    .optional()
    .describe("Saved Workbench session for call/state/workflow"),
  expect: z
    .array(z.string().max(500))
    .max(20)
    .optional()
    .describe("call/state: '<json-pointer> <op> <json>', ops == != exists contains > < length=="),
  workflow: z
    .string()
    .max(262_144)
    .optional()
    .describe('workflow: inline JSON {"steps":[{"call":...},{"assert":...},{"browser":[...]}]}'),
  op: z
    .enum(["start", "list", "end", "sync", "check"])
    .optional()
    .describe("session: start|list|end; catalog: sync|check"),
  login: z.string().max(100).optional().describe("session start: login action name"),
  framework: z.enum(["next", "express", "fastify", "hono", "node"]).optional(),
  dryRun: z.boolean().optional(),
});
type Args = z.infer<typeof params>;

const READ_ONLY = new Set(["discover", "state", "actions", "doctor"]);
const MAX_OUTPUT = 6000;

function clipJson(value: unknown, size = MAX_OUTPUT): unknown {
  const text = JSON.stringify(value);
  if (text === undefined || text.length <= size) return value;
  return `${text.slice(0, size)}… [truncated ${text.length - size} chars]`;
}

function parseInput(text: string | undefined): unknown {
  if (text === undefined) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('Workbench input must be JSON, e.g. {"name":"Demo"}.');
  }
}

const needUrl = (args: Args) => {
  if (!args.url) throw new Error(`Workbench ${args.action} needs url (the running dev origin).`);
  return args.url;
};

function directEvidence(
  origin: string,
  proof: "direct" | "failed",
  actions: string[],
  error?: string,
): WorkbenchEvidence {
  return {
    proof,
    origin: new URL(origin).origin,
    ...(error && { error: error.slice(0, 500) }),
    screenshots: [],
    actions: actions.slice(0, 8).map((a) => a.slice(0, 100)),
  };
}

const text = (value: unknown, evidence?: WorkbenchEvidence[]) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
  ...(evidence?.length && { details: { workbenchEvidence: evidence.slice(0, 8) } }),
});

export function createWorkbenchTool(
  cwd: string,
  planModeRef?: { current: boolean },
): AgentTool<typeof params> {
  return {
    name: "workbench",
    description:
      "Work on a running local dev web app. discover: framework, dev origin hints and named actions. batch: real UI open/click/fill/press/select/assert/inspect/snapshot/screenshot/diagnostics steps in a fresh browser (proves ui-journey when a visible assert follows the last change). App actions (no browser, needs the adopted Protocol v2 runtime and EZ_WORKBENCH_SANDBOX_KEY): actions lists them; call/state run one (state = read-only queries) with expect assertions; session start|list|end keeps a login cookie; workflow runs saved/inline call/assert/browser steps; catalog sync|check; doctor; adopt vendors the runtime. Calls prove `direct` (functional), never ui-journey. Use browser or EZ EYES for independent verification when needed.",
    parameters: params,
    executionMode: "sequential",
    timeoutMs: 120_000,
    async execute(args, context) {
      const readOnly =
        READ_ONLY.has(args.action) ||
        (args.action === "catalog" && args.op === "check") ||
        (args.action === "session" && args.op === "list");
      if (!readOnly && isPlanModeActive(planModeRef))
        return planModeRestriction(`workbench ${args.action}${args.op ? ` ${args.op}` : ""}`);
      if (args.action === "discover" || args.action === "batch") {
        const { catalog, info } = await inspectWorkbenchProject(cwd);
        if (args.action === "discover") return JSON.stringify(info);
        if (!args.url || !args.batch) throw new Error("Workbench batch needs url and batch JSON.");
        const signal = AbortSignal.any([context.signal, AbortSignal.timeout(75_000)]);
        const result = await runWorkbenchBatch({
          url: args.url,
          input: JSON.parse(args.batch) as unknown,
          catalog,
          signal,
        });
        const failure = result.steps.find((step) => !step.ok);
        const screenshots = result.steps.flatMap((step) => {
          if (!step.ok || step.op !== "screenshot") return [];
          return [(step.result as { path: string }).path];
        });
        if (result.failureEvidence?.screenshot)
          screenshots.unshift(result.failureEvidence.screenshot.path);
        const evidence: WorkbenchEvidence = {
          proof: result.proof,
          origin: new URL(args.url).origin,
          ...(failure?.error && { error: failure.error }),
          screenshots: screenshots.slice(0, 4),
        };
        return {
          content: [{ type: "text", text: JSON.stringify(compactWorkbenchResult(result)) }],
          details: { workbenchEvidence: [evidence] },
        };
      }

      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(110_000)]);
      const app = await import("../workbench/app-actions.js");
      switch (args.action) {
        case "actions": {
          const result = await app.listAppActions({ cwd, url: args.url, signal });
          return text({
            ...result,
            actions: result.actions.map((a) => ({
              name: a.name,
              kind: a.kind,
              auth: a.auth,
              description: a.description,
              input: a.input,
            })),
          });
        }
        case "call":
        case "state": {
          if (!args.name) throw new Error(`Workbench ${args.action} needs name (the app action).`);
          const url = needUrl(args);
          const result = await app.callWorkbenchAction({
            cwd,
            url,
            name: args.name,
            input: parseInput(args.input),
            session: args.session,
            expect: args.expect,
            queryOnly: args.action === "state",
            signal,
          });
          const compact = app.compactCallResult(result, (v) => clipJson(v));
          return text(compact, [
            directEvidence(url, result.proof, [result.action], result.error?.message),
          ]);
        }
        case "session": {
          const local = await import("../workbench/local.js");
          if (args.op === "list")
            return text({ ok: true, sessions: await local.listSessions(cwd) });
          if (!args.name) throw new Error("Workbench session needs name.");
          if (args.op === "end") {
            const ended = await local.endSession(cwd, args.name);
            return text({ ok: ended, session: args.name, ended });
          }
          if (args.op !== "start" || !args.login)
            throw new Error("Workbench session needs op start (with login), list or end.");
          const url = needUrl(args);
          const result = await app.startWorkbenchSession({
            cwd,
            name: args.name,
            url,
            login: args.login,
            input: parseInput(args.input),
            signal,
          });
          return text(result, [
            directEvidence(
              url,
              result.ok ? "direct" : "failed",
              [args.login],
              "error" in result ? result.error?.message : undefined,
            ),
          ]);
        }
        case "workflow": {
          const url = needUrl(args);
          const workflow = args.workflow ? (parseInput(args.workflow) as never) : args.name;
          if (!workflow) throw new Error("Workbench workflow needs name or inline workflow JSON.");
          const result = await app.runWorkbenchWorkflow({
            cwd,
            url,
            workflow,
            session: args.session,
            signal,
          });
          const evidence: WorkbenchEvidence[] = result.parts.map((part) => {
            const steps = result.steps.filter((s) => part.steps.includes(s.step));
            const failed = steps.find((s) => !s.ok);
            const error = failed
              ? typeof failed.error === "string"
                ? failed.error
                : failed.error?.message
              : undefined;
            if (part.part === "direct")
              return directEvidence(
                url,
                part.proof === "direct" ? "direct" : "failed",
                steps.flatMap((s) => (s.type === "call" ? [s.action] : [])),
                error,
              );
            return {
              proof: part.proof as WorkbenchEvidence["proof"],
              origin: new URL(url).origin,
              ...(error && { error: error.slice(0, 500) }),
              screenshots: [],
            };
          });
          return text(
            app.compactWorkflowResult(result, (v) => clipJson(v, 1500)),
            evidence,
          );
        }
        case "catalog": {
          const url = needUrl(args);
          if (args.op === "sync") return text(await app.syncWorkbenchCatalog({ cwd, url, signal }));
          if (args.op === "check")
            return text(await app.checkWorkbenchCatalog({ cwd, url, signal }));
          throw new Error("Workbench catalog needs op sync or check.");
        }
        case "doctor":
          return text(await app.workbenchDoctor({ cwd, url: args.url, signal }));
        case "adopt": {
          const { adoptWorkbench } = await import("../workbench/adopt.js");
          return text(
            await adoptWorkbench({ cwd, framework: args.framework, dryRun: args.dryRun }),
          );
        }
      }
    },
  };
}
