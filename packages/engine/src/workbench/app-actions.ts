import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { findAdoptedRuntime } from "./adopt.js";
import {
  CookieJar,
  WorkbenchCallError,
  callAppAction,
  fetchAppCatalog,
  stableJson,
  workbenchSandboxKey,
  type ActionInfo,
  type AppCatalog,
  type CallOutcome,
} from "./client.js";
import { readWorkbenchFile } from "./discovery.js";
import { evaluateExpectations, getPointer, interpolate, validateJsonSchema } from "./expect.js";
import type { ExpectationResult } from "./expect.js";
import {
  jarFromSession,
  loadSession,
  recordRun,
  saveSession,
  workflowPath,
  type StoredSession,
} from "./local.js";
import { discoverWorkbenchProject } from "./project.js";
import {
  parseWorkbenchCatalog,
  runWorkbenchBatch,
  workbenchOrigin,
  type WorkbenchCatalog,
} from "./run.js";

/** Workbench v2 operations shared by the CLI and the agent tool. Direct proof is never UI proof. */

type AppActionEntry = NonNullable<NonNullable<WorkbenchCatalog["appActions"]>[string]>;

async function readCatalogFile(cwd: string): Promise<{ file: string; catalog?: WorkbenchCatalog }> {
  const file = path.join(cwd, ".ezcoder", "workbench.json");
  const project = await discoverWorkbenchProject(cwd);
  if (!project.catalog) return { file };
  return { file, catalog: parseWorkbenchCatalog(await readWorkbenchFile(project.catalog)) };
}

function failureMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function nearest(name: string, actions: ActionInfo[]): string[] {
  const head = name.split(".")[0] ?? name;
  return actions
    .map((a) => a.name)
    .filter((n) => n.includes(head) || name.includes(n.split(".")[0] ?? n))
    .slice(0, 5);
}

// ── actions ────────────────────────────────────────────────────────────────

export async function listAppActions(options: { cwd: string; url?: string; signal?: AbortSignal }) {
  if (options.url) {
    const catalog = await fetchAppCatalog(options.url, { signal: options.signal });
    return {
      ok: true,
      source: "live" as const,
      app: catalog.app,
      hash: catalog.hash,
      actions: catalog.actions,
    };
  }
  const { catalog } = await readCatalogFile(options.cwd);
  if (!catalog?.appActions)
    throw new Error(
      "No --url and no saved appActions in .ezcoder/workbench.json. Pass the running dev origin with --url, or run catalog sync.",
    );
  return {
    ok: true,
    source: "catalog" as const,
    actions: Object.entries(catalog.appActions).map(([name, info]) => ({ name, ...info })),
  };
}

// ── call / state ───────────────────────────────────────────────────────────

export interface CallResult {
  ok: boolean;
  /** `direct` is functional evidence from the app's own action code, never UI-journey proof. */
  proof: "direct" | "failed";
  action: string;
  kind?: "query" | "command";
  status?: number;
  sent: boolean;
  output?: unknown;
  error?: CallOutcome["error"];
  expectations?: ExpectationResult[];
  events?: unknown[];
  diagnostics?: CallOutcome["diagnostics"];
  durationMs: number;
}

/**
 * What an agent needs from a call, at the fewest tokens. When the caller gave
 * expectations and they all passed, they are the proof: the action's output is
 * left out (ask again without expectations to read it). Failures keep everything.
 */
export function compactCallResult(result: CallResult, clip: (value: unknown) => unknown) {
  const checked = (result.expectations?.length ?? 0) > 0;
  const allPassed = checked && result.expectations!.every((e) => e.ok);
  return {
    ok: result.ok,
    proof: result.proof,
    action: result.action,
    ...(result.status !== undefined && !result.ok && { status: result.status }),
    ...(result.ok && allPassed
      ? { expectations: `${result.expectations!.length} passed` }
      : result.ok || result.output !== undefined
        ? { output: clip(result.output) }
        : {}),
    ...(result.error && { error: result.error }),
    ...(checked && !allPassed && { failedExpectations: result.expectations!.filter((e) => !e.ok) }),
    ...(!result.ok && result.diagnostics?.logs && { logs: result.diagnostics.logs.slice(-10) }),
    durationMs: result.durationMs,
  };
}

/** A workflow result at agent size: passing steps by name only, failing steps in full. */
export function compactWorkflowResult(
  result: Awaited<ReturnType<typeof runWorkbenchWorkflow>>,
  clip: (value: unknown) => unknown,
) {
  return {
    ok: result.ok,
    workflow: result.workflow,
    summary: result.summary,
    parts: result.parts,
    steps: result.steps.map((s) =>
      s.ok
        ? {
            step: s.step,
            type: s.type,
            ok: true,
            ...(s.type === "call" && { action: s.action }),
            ...(s.type === "browser" && { proof: s.proof }),
          }
        : { ...s, ...("output" in s && { output: clip(s.output) }) },
    ),
  };
}

async function sessionJar(cwd: string, name: string | undefined) {
  if (!name) return { jar: new CookieJar() };
  const stored = await loadSession(cwd, name);
  return { jar: jarFromSession(stored), stored };
}

/** One action call with client-side validation and expectations; no browser is launched. */
async function invoke(options: {
  url: string;
  catalog: AppCatalog;
  name: string;
  input: unknown;
  jar: CookieJar;
  expect: string[];
  queryOnly?: boolean;
  signal?: AbortSignal;
}): Promise<CallResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const action = options.catalog.actions.find((a) => a.name === options.name);
  if (!action) {
    const near = nearest(options.name, options.catalog.actions);
    return {
      ok: false,
      proof: "failed",
      action: options.name,
      sent: false,
      error: {
        code: "not_found",
        message: `Unknown action ${options.name}.${near.length ? ` Did you mean: ${near.join(", ")}?` : ""} List them with: ezcoder-workbench actions --url ${options.url}`,
      },
      durationMs: elapsed(),
    };
  }
  if (options.queryOnly && action.kind !== "query")
    return {
      ok: false,
      proof: "failed",
      action: action.name,
      kind: action.kind,
      sent: false,
      error: {
        code: "forbidden",
        message: `state only runs query actions; ${action.name} is a command. Use call outside plan mode.`,
      },
      durationMs: elapsed(),
    };
  const issues = validateJsonSchema(action.input, options.input);
  if (issues.length)
    return {
      ok: false,
      proof: "failed",
      action: action.name,
      kind: action.kind,
      sent: false,
      error: {
        code: "validation",
        message: `Input does not match ${action.name}'s schema (checked before sending).`,
        issues: issues.slice(0, 20),
      },
      durationMs: elapsed(),
    };
  const outcome = await callAppAction(options.url, action.name, options.input, {
    jar: options.jar,
    signal: options.signal,
  });
  const expectations = outcome.ok
    ? evaluateExpectations(outcome.output, options.expect)
    : undefined;
  const ok = outcome.ok && (expectations ?? []).every((e) => e.ok);
  return {
    ok,
    proof: ok ? "direct" : "failed",
    action: action.name,
    kind: action.kind,
    status: outcome.status,
    sent: true,
    ...(outcome.ok && { output: outcome.output }),
    ...(outcome.error && { error: outcome.error }),
    ...(expectations?.length && { expectations }),
    ...(outcome.events && { events: outcome.events }),
    ...(outcome.diagnostics && { diagnostics: outcome.diagnostics }),
    durationMs: outcome.durationMs,
  };
}

export async function callWorkbenchAction(options: {
  cwd: string;
  url: string;
  name: string;
  input?: unknown;
  session?: string;
  expect?: string[];
  /** `state`: refuse anything but `kind: "query"`. */
  queryOnly?: boolean;
  signal?: AbortSignal;
}): Promise<CallResult> {
  const origin = workbenchOrigin(options.url);
  const expect = options.expect ?? [];
  evaluateExpectations(undefined, expect); // Reject malformed expectations before any request.
  const { jar, stored } = await sessionJar(options.cwd, options.session);
  const catalog = await fetchAppCatalog(origin, { signal: options.signal });
  const before = stableJson(jar);
  const result = await invoke({
    ...options,
    url: origin,
    catalog,
    input: options.input,
    jar,
    expect,
  });
  if (options.session && stableJson(jar) !== before)
    await saveSession(options.cwd, options.session, {
      origin,
      jar,
      ...(stored?.login && { login: stored.login }),
      ...(stored && { createdAt: stored.createdAt }),
    });
  await recordRun(options.cwd, {
    type: options.queryOnly ? "state" : "call",
    name: result.action,
    origin,
    ok: result.ok,
    proof: result.proof,
    durationMs: result.durationMs,
    ...(options.session && { session: options.session }),
    ...(result.error && { error: result.error.code }),
  });
  return result;
}

// ── sessions ───────────────────────────────────────────────────────────────

export async function startWorkbenchSession(options: {
  cwd: string;
  name: string;
  url: string;
  login: string;
  input?: unknown;
  /** JSON pointer into the login output holding a bearer token for `Authorization`. */
  tokenFrom?: string;
  signal?: AbortSignal;
}) {
  const origin = workbenchOrigin(options.url);
  const jar = new CookieJar();
  const catalog = await fetchAppCatalog(origin, { signal: options.signal });
  const result = await invoke({
    url: origin,
    catalog,
    name: options.login,
    input: options.input,
    jar,
    expect: [],
    signal: options.signal,
  });
  if (result.ok && options.tokenFrom) {
    const token = getPointer(result.output, options.tokenFrom);
    if (typeof token !== "string" || !token)
      return {
        ...result,
        ok: false,
        proof: "failed" as const,
        error: {
          code: "validation",
          message: `No token at ${options.tokenFrom} in the login output.`,
        },
      };
    jar.authorization = `Bearer ${token}`;
  }
  if (result.ok && !jar.size && !jar.authorization)
    return {
      ...result,
      ok: false,
      proof: "failed" as const,
      output: undefined,
      error: {
        code: "unauthorized",
        message: `${options.login} set no cookie. Forward the app's login cookie with ctx.setCookie(...) or use --token-from <json-pointer>.`,
      },
    };
  if (!result.ok) return { ...result, output: undefined };
  const file = await saveSession(options.cwd, options.name, { origin, login: options.login, jar });
  await recordRun(options.cwd, {
    type: "session",
    name: options.login,
    origin,
    ok: true,
    proof: "direct",
    session: options.name,
    durationMs: result.durationMs,
  });
  // Never echo cookie or token values.
  return {
    ok: true,
    proof: "direct" as const,
    session: options.name,
    file,
    origin,
    login: options.login,
    cookies: Object.keys(jar.cookies),
    authorization: !!jar.authorization,
    durationMs: result.durationMs,
  };
}

// ── workflows ──────────────────────────────────────────────────────────────

const varName = z.string().regex(/^[\w-]{1,64}$/);
const workflowStep = z.union([
  z.strictObject({
    call: z.string().min(1).max(100),
    input: z.json().optional(),
    save: varName.optional(),
    expect: z.array(z.string().max(500)).max(20).optional(),
  }),
  z.strictObject({
    assert: z.union([z.string().max(500), z.array(z.string().max(500)).min(1).max(20)]),
  }),
  z.strictObject({ browser: z.array(z.json()).min(1).max(40) }),
]);
const workflowSchema = z.strictObject({
  name: z.string().max(100).optional(),
  description: z.string().max(2000).optional(),
  steps: z.array(workflowStep).min(1).max(100),
});
export type WorkbenchWorkflow = z.infer<typeof workflowSchema>;

type StepResult =
  | ({ step: number; type: "call" } & Omit<CallResult, "events">)
  | {
      step: number;
      type: "assert";
      ok: boolean;
      expectations?: ExpectationResult[];
      error?: string;
    }
  | {
      step: number;
      type: "browser";
      ok: boolean;
      proof: string;
      result?: unknown;
      error?: string;
    };

export interface WorkflowPart {
  part: "direct" | "browser";
  steps: number[];
  /** Direct parts are `direct` or `failed`; browser parts carry the batch's own proof. */
  proof: string;
}

export async function loadWorkbenchWorkflow(cwd: string, nameOrFile: string) {
  const file = workflowPath(cwd, nameOrFile);
  try {
    return { file, workflow: workflowSchema.parse(await readWorkbenchFile(file)) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(
        `No workflow at ${file}. Save one under .ezcoder/workbench/workflows/<name>.json.`,
        { cause: error },
      );
    throw error;
  }
}

export async function runWorkbenchWorkflow(options: {
  cwd: string;
  url: string;
  workflow: string | WorkbenchWorkflow;
  session?: string;
  vars?: Record<string, unknown>;
  signal?: AbortSignal;
  /** Browser artifact root (screenshots). */
  artifactRoot?: string;
  /** Test seam for the browser part. */
  runBatch?: typeof runWorkbenchBatch;
}) {
  const started = performance.now();
  const origin = workbenchOrigin(options.url);
  const { file, workflow } =
    typeof options.workflow === "string"
      ? await loadWorkbenchWorkflow(options.cwd, options.workflow)
      : { file: undefined, workflow: workflowSchema.parse(options.workflow) };
  for (const step of workflow.steps) {
    if ("expect" in step && step.expect) evaluateExpectations(undefined, step.expect);
    if ("assert" in step) evaluateExpectations(undefined, [step.assert].flat());
  }
  const hasCalls = workflow.steps.some((s) => "call" in s);
  const hasBrowser = workflow.steps.some((s) => "browser" in s);
  const { jar, stored } = await sessionJar(options.cwd, options.session);
  const before = stableJson(jar);
  const catalog = hasCalls ? await fetchAppCatalog(origin, { signal: options.signal }) : undefined;
  const uiCatalog = hasBrowser ? (await readCatalogFile(options.cwd)).catalog : undefined;
  const vars: Record<string, unknown> = { ...options.vars };
  const steps: StepResult[] = [];
  for (const [index, step] of workflow.steps.entries()) {
    const number = index + 1;
    options.signal?.throwIfAborted();
    let result: StepResult;
    try {
      if ("call" in step) {
        const { events: _events, ...call } = await invoke({
          url: origin,
          catalog: catalog!,
          name: step.call,
          // Like `call` without --input: an omitted input is {}.
          input: interpolate(step.input ?? {}, vars),
          jar,
          expect: step.expect ?? [],
          signal: options.signal,
        });
        if (call.ok && step.save) vars[step.save] = call.output;
        result = { step: number, type: "call", ...call };
      } else if ("assert" in step) {
        const expectations = evaluateExpectations(vars, [step.assert].flat());
        result = {
          step: number,
          type: "assert",
          ok: expectations.every((e) => e.ok),
          expectations,
        };
      } else {
        const batch = await (options.runBatch ?? runWorkbenchBatch)({
          url: origin,
          input: { steps: interpolate(step.browser, vars) },
          catalog: uiCatalog,
          signal: options.signal,
          artifactRoot: options.artifactRoot,
        });
        const failed = batch.steps.find((s) => !s.ok);
        result = {
          step: number,
          type: "browser",
          ok: batch.ok,
          proof: batch.proof,
          result: {
            steps: batch.steps.length,
            ...(batch.failureEvidence && { failureEvidence: batch.failureEvidence }),
          },
          ...(failed?.error && { error: failed.error }),
        };
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      result =
        "browser" in step
          ? {
              step: number,
              type: "browser",
              ok: false,
              proof: "failed",
              error: failureMessage(error),
            }
          : "assert" in step
            ? { step: number, type: "assert", ok: false, error: failureMessage(error) }
            : {
                step: number,
                type: "call",
                ok: false,
                proof: "failed",
                action: step.call,
                sent: false,
                error: {
                  code: error instanceof WorkbenchCallError ? error.code : "validation",
                  message: failureMessage(error),
                },
                durationMs: 0,
              };
    }
    steps.push(result);
    if (!result.ok) break; // Fail fast: later steps depend on earlier state.
  }
  if (options.session && stableJson(jar) !== before)
    await saveSession(options.cwd, options.session, {
      origin,
      jar,
      ...(stored?.login && { login: stored.login }),
      ...(stored && { createdAt: stored.createdAt }),
    });

  const ok = steps.length === workflow.steps.length && steps.every((s) => s.ok);
  const parts: WorkflowPart[] = [];
  const directSteps = steps.filter((s) => s.type !== "browser");
  if (directSteps.length)
    parts.push({
      part: "direct",
      steps: directSteps.map((s) => s.step),
      proof: directSteps.every((s) => s.ok) ? "direct" : "failed",
    });
  for (const s of steps)
    if (s.type === "browser") parts.push({ part: "browser", steps: [s.step], proof: s.proof });
  // Only a browser part that is itself `ui-journey` is journey evidence; direct parts never are.
  const journey = ok && parts.some((p) => p.part === "browser" && p.proof === "ui-journey");
  const summary = {
    ok,
    steps: workflow.steps.length,
    ran: steps.length,
    calls: steps.filter((s) => s.type === "call").length,
    assertions: steps.filter((s) => s.type === "assert").length,
    browserParts: steps.filter((s) => s.type === "browser").length,
    proofs: [...new Set(parts.map((p) => p.proof))],
    journey,
    durationMs: Math.round(performance.now() - started),
  };
  const name = workflow.name ?? (file ? path.basename(file, ".json") : "inline");
  await recordRun(options.cwd, {
    type: "workflow",
    name,
    origin,
    ok,
    proofs: summary.proofs,
    journey,
    durationMs: summary.durationMs,
    ...(options.session && { session: options.session }),
  });
  return { ok, workflow: name, steps, parts, summary };
}

// ── catalog sync / check ───────────────────────────────────────────────────

export interface CatalogDrift {
  drift: boolean;
  added: string[];
  removed: string[];
  changed: Array<{ name: string; fields: string[] }>;
}

function entryOf(action: ActionInfo): AppActionEntry {
  const { name: _name, ...rest } = action;
  return rest as AppActionEntry;
}

export function diffAppActions(
  saved: WorkbenchCatalog["appActions"] | undefined,
  live: ActionInfo[],
): CatalogDrift {
  const old = saved ?? {};
  const now = new Map<string, AppActionEntry>(live.map((a) => [a.name, entryOf(a)]));
  const added = [...now.keys()].filter((name) => !Object.hasOwn(old, name)).sort();
  const removed = Object.keys(old)
    .filter((name) => !now.has(name))
    .sort();
  const changed: CatalogDrift["changed"] = [];
  for (const [name, entry] of now) {
    const before = Object.hasOwn(old, name) ? old[name] : undefined;
    if (!before) continue;
    const fields = (["kind", "auth", "input", "output", "description", "tags"] as const).filter(
      (field) => stableJson(before[field]) !== stableJson(entry[field]),
    );
    if (fields.length) changed.push({ name, fields });
  }
  changed.sort((a, b) => a.name.localeCompare(b.name));
  return { drift: !!(added.length || removed.length || changed.length), added, removed, changed };
}

export async function checkWorkbenchCatalog(options: {
  cwd: string;
  url: string;
  signal?: AbortSignal;
}) {
  const live = await fetchAppCatalog(options.url, { signal: options.signal });
  const { file, catalog } = await readCatalogFile(options.cwd);
  const drift = diffAppActions(catalog?.appActions, live.actions);
  return {
    ok: !drift.drift,
    file,
    app: live.app,
    hash: live.hash,
    synced: !!catalog?.appActions,
    ...drift,
  };
}

/** Writes live actions under `appActions` (catalog version 2), keeping UI actions/fixtures/domain. */
export async function syncWorkbenchCatalog(options: {
  cwd: string;
  url: string;
  signal?: AbortSignal;
}) {
  const live = await fetchAppCatalog(options.url, { signal: options.signal });
  const { file, catalog } = await readCatalogFile(options.cwd);
  const drift = diffAppActions(catalog?.appActions, live.actions);
  const appActions = Object.fromEntries(
    [...live.actions].sort((a, b) => a.name.localeCompare(b.name)).map((a) => [a.name, entryOf(a)]),
  );
  const next = parseWorkbenchCatalog({ ...catalog, version: 2, appActions });
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`);
  return { ok: true, file, app: live.app, hash: live.hash, actions: live.actions.length, ...drift };
}

// ── doctor ─────────────────────────────────────────────────────────────────

interface DoctorCheck {
  check: string;
  status: "pass" | "fail" | "skip";
  detail: string;
  fix?: string;
}

export async function workbenchDoctor(options: {
  cwd: string;
  url?: string;
  signal?: AbortSignal;
}) {
  const checks: DoctorCheck[] = [];
  const runtimes = await findAdoptedRuntime(options.cwd);
  let keyOk = true;
  try {
    workbenchSandboxKey();
    checks.push({
      check: "key",
      status: "pass",
      detail: "EZ_WORKBENCH_SANDBOX_KEY is set (32+ characters) and NODE_ENV is not production.",
    });
  } catch (error) {
    keyOk = false;
    checks.push({
      check: "key",
      status: "fail",
      detail: failureMessage(error),
      fix: "export EZ_WORKBENCH_SANDBOX_KEY=$(openssl rand -hex 32) in this shell AND in the dev server's environment (never in production), then restart the dev server.",
    });
  }
  let live: AppCatalog | undefined;
  if (!options.url) {
    checks.push({
      check: "reachable",
      status: "skip",
      detail: "No --url: pass the running dev origin to check the app.",
    });
  } else if (keyOk) {
    try {
      live = await fetchAppCatalog(options.url, { signal: options.signal });
      checks.push({
        check: "reachable",
        status: "pass",
        detail: `${workbenchOrigin(options.url)} answered.`,
      });
      checks.push({
        check: "attestation",
        status: "pass",
        detail: `Protocol v2 sandbox attested by ${live.app} with ${live.actions.length} actions.`,
      });
    } catch (error) {
      const code = error instanceof WorkbenchCallError ? error.code : "unreachable";
      if (code === "unreachable") {
        checks.push({
          check: "reachable",
          status: "fail",
          detail: failureMessage(error),
          fix: "Start the dev server and pass the origin it prints (loopback only), e.g. --url http://127.0.0.1:3000.",
        });
      } else {
        checks.push({
          check: "reachable",
          status: "pass",
          detail: `${workbenchOrigin(options.url)} answered.`,
        });
        checks.push({
          check: "attestation",
          status: "fail",
          detail: failureMessage(error),
          fix: runtimes.length
            ? "Mount the adopted glue in the server, give the dev server the same EZ_WORKBENCH_SANDBOX_KEY, and make sure NODE_ENV is not production."
            : "Run ezcoder-workbench adopt (or implement Protocol v2), mount the glue, and restart the dev server with the same key.",
        });
      }
    }
  }
  checks.unshift(
    runtimes.length
      ? {
          check: "adapter",
          status: "pass",
          detail: `Runtime found: ${runtimes.map((r) => path.relative(options.cwd, r)).join(", ")}`,
        }
      : live
        ? {
            check: "adapter",
            status: "pass",
            detail: "No vendored runtime found, but the app serves Protocol v2 itself.",
          }
        : {
            check: "adapter",
            status: "fail",
            detail: "No Workbench runtime found in this project.",
            fix: "Run ezcoder-workbench adopt, then map the actions to the app's existing service functions.",
          },
  );
  if (live) {
    const { catalog } = await readCatalogFile(options.cwd).catch(() => ({ catalog: undefined }));
    const drift = diffAppActions(catalog?.appActions, live.actions);
    checks.push(
      !catalog?.appActions
        ? {
            check: "catalog",
            status: "pass",
            detail: "Live catalog OK; no saved appActions yet.",
            fix: `Optional: ezcoder-workbench catalog sync --url ${options.url}`,
          }
        : drift.drift
          ? {
              check: "catalog",
              status: "fail",
              detail: `Drift: +${drift.added.length} -${drift.removed.length} ~${drift.changed.length} (${[...drift.added, ...drift.removed, ...drift.changed.map((c) => c.name)].slice(0, 8).join(", ")}).`,
              fix: `Review, then ezcoder-workbench catalog sync --url ${options.url}`,
            }
          : {
              check: "catalog",
              status: "pass",
              detail: "Saved appActions match the live catalog.",
            },
    );
  } else if (options.url) {
    checks.push({ check: "catalog", status: "skip", detail: "Needs a reachable, attested app." });
  }
  return { ok: checks.every((c) => c.status !== "fail"), checks };
}

export type { StoredSession };
