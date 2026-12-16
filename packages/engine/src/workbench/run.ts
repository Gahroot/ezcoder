import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { locate } from "../tools/browser-api.js";
import type { WorkbenchEvidence } from "./evidence.js";
import { BrowserManager } from "../tools/browser-session.js";

const short = z.string().min(1).max(500);
const value = z.string().max(16_384);
const target = z
  .strictObject({
    role: short.optional(),
    name: short.optional(),
    label: short.optional(),
    text: short.optional(),
    testid: short.optional(),
    exact: z.boolean().optional(),
  })
  .refine(
    (t) =>
      [t.role, t.label, t.text, t.testid].filter(Boolean).length === 1 && (!t.name || !!t.role),
    "Use one target: role/name, label, text, or testid.",
  );
const open = z.strictObject({ op: z.literal("open"), path: short });
const click = z.strictObject({ op: z.literal("click"), target });
const fill = z.strictObject({ op: z.literal("fill"), target, value });
const press = z.strictObject({ op: z.literal("press"), target, key: short });
const select = z.strictObject({ op: z.literal("select"), target, value });
const assertVisible = z.strictObject({ op: z.literal("assert"), target });
const inspect = z.strictObject({
  op: z.literal("inspect"),
  target,
  read: z.enum(["text", "value", "checked"]),
});
const snapshot = z.strictObject({ op: z.literal("snapshot") });
const diagnostics = z.strictObject({ op: z.literal("diagnostics") });
const screenshot = z.strictObject({ op: z.literal("screenshot") });
const named = z.strictObject({ op: z.literal("action"), name: short, value: value.optional() });
const fixture = z.strictObject({ op: z.literal("fixture"), name: short });
const domain = z.strictObject({ op: z.literal("domain"), name: short, data: z.json().optional() });
const step = z.discriminatedUnion("op", [
  open,
  click,
  fill,
  press,
  select,
  assertVisible,
  inspect,
  snapshot,
  diagnostics,
  screenshot,
  named,
  fixture,
  domain,
]);
const uiRecipe = z.discriminatedUnion("op", [
  open,
  click,
  fill.omit({ value: true }),
  press,
  select.omit({ value: true }),
  assertVisible,
  inspect,
]);
/** Live app actions saved by `catalog sync` (catalog version 2). */
export const appActionSchema = z.strictObject({
  kind: z.enum(["query", "command"]),
  description: z.string().max(2000),
  input: z.record(z.string(), z.json()),
  output: z.record(z.string(), z.json()).optional(),
  auth: z.enum(["session", "none"]),
  tags: z.array(short).max(32).optional(),
});
const catalogSchema = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)]),
  appActions: z.partialRecord(short, appActionSchema).optional(),
  actions: z.partialRecord(short, uiRecipe).optional(),
  fixtures: z.partialRecord(short, z.partialRecord(short, value)).optional(),
  domain: z
    .partialRecord(
      short,
      z.strictObject({ method: z.enum(["GET", "POST", "PATCH", "PUT"]), path: short }),
    )
    .optional(),
});
const batchSchema = z.strictObject({ steps: z.array(step).min(1).max(40) });
type Step = z.infer<typeof step>;
export type WorkbenchCatalog = z.infer<typeof catalogSchema>;
export const parseWorkbenchCatalog = (input: unknown): WorkbenchCatalog =>
  catalogSchema.parse(input);

type ResultStep = {
  op: Step["op"];
  evidence: "ui" | "direct" | "observation";
  ok: boolean;
  result?: unknown;
  error?: string;
};

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
const ACTION_MS = 5_000;
const inOrigin = (value: string, origin: string) => {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
};
const clip = (value: string, size = 2500) =>
  value.length <= size ? value : `${value.slice(0, size)}… [truncated]`;

export function workbenchOrigin(input: string): string {
  const url = new URL(input);
  if (
    !(["http:", "https:"].includes(url.protocol) && LOOPBACK.has(url.hostname)) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Workbench needs a loopback development origin on the machine running it (for example http://127.0.0.1:5173). For Fleet, run it in the same worker or isolated job environment as the app. Put paths in open steps.",
    );
  }
  return url.origin;
}

function at(origin: string, pathname: string): URL {
  const url = new URL(pathname, origin);
  if (!pathname.startsWith("/") || pathname.startsWith("//") || !inOrigin(url.href, origin)) {
    throw new Error("Workbench paths must stay on the selected origin.");
  }
  return url;
}

function entry<T>(values: Record<string, T> | undefined, name: string): T | undefined {
  return values && Object.hasOwn(values, name) ? values[name] : undefined;
}

function compile(input: unknown, catalog: WorkbenchCatalog, origin: string, allowDirect: boolean) {
  return batchSchema
    .parse(input)
    .steps.map((instruction): { label: Step["op"]; step: Exclude<Step, { op: "action" }> } => {
      let resolved = instruction;
      if (instruction.op === "action") {
        const action = entry(catalog.actions, instruction.name);
        if (!action) throw new Error(`Unknown UI action: ${instruction.name}`);
        if (action.op === "fill" || action.op === "select") {
          if (instruction.value === undefined)
            throw new Error(`Action ${instruction.name} needs a value.`);
          resolved = { ...action, value: instruction.value };
        } else {
          if (instruction.value !== undefined)
            throw new Error(`Action ${instruction.name} does not take a value.`);
          resolved = action;
        }
      }
      if (resolved.op === "action") throw new Error("Nested Workbench actions are not supported.");
      if (resolved.op === "open") at(origin, resolved.path);
      if (resolved.op === "domain" || resolved.op === "fixture") {
        if (!allowDirect)
          throw new Error(
            "Direct actions need --allow-direct; use an isolated synthetic environment, never a production tunnel.",
          );
        if (resolved.op === "domain") {
          const recipe = entry(catalog.domain, resolved.name);
          if (!recipe) throw new Error(`Unknown domain action: ${resolved.name}`);
          if (recipe.method === "GET" && resolved.data !== undefined)
            throw new Error("GET actions do not take a body.");
          at(origin, recipe.path);
        } else if (!entry(catalog.fixtures, resolved.name))
          throw new Error(`Unknown fixture: ${resolved.name}`);
      }
      return { label: instruction.op, step: resolved };
    });
}

/** No guessed production endpoints: the app must attest this specific synthetic runtime. */
async function requireSandbox(origin: string, signal?: AbortSignal): Promise<void> {
  if (process.env.NODE_ENV === "production")
    throw new Error("Direct domain actions are disabled in production.");
  const key = process.env.EZ_WORKBENCH_SANDBOX_KEY;
  if (!key || key.length < 32)
    throw new Error(
      "Domain actions need an ephemeral EZ_WORKBENCH_SANDBOX_KEY and a sandbox-only attestation endpoint.",
    );
  const nonce = randomBytes(24).toString("hex");
  const url = new URL("/.well-known/ez-workbench", origin);
  url.searchParams.set("challenge", nonce);
  const response = await fetch(url, {
    redirect: "error",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(ACTION_MS)])
      : AbortSignal.timeout(ACTION_MS),
  });
  await response.body?.cancel();
  const proof = response.headers.get("x-ez-workbench-sandbox");
  const expected = createHmac("sha256", key).update(`ez-workbench:v1:${nonce}`).digest();
  if (
    !response.ok ||
    !proof ||
    !/^[0-9a-f]{64}$/.test(proof) ||
    !timingSafeEqual(Buffer.from(proof, "hex"), expected)
  ) {
    throw new Error(
      "Domain actions refused: the selected server did not attest an isolated sandbox.",
    );
  }
}

/** Drop acknowledgements, not observations or failures. Keep indexes into the original batch. */
export function compactWorkbenchResult(result: Awaited<ReturnType<typeof runWorkbenchBatch>>) {
  return {
    ok: result.ok,
    proof: result.proof,
    ...(result.failureEvidence ? { failureEvidence: result.failureEvidence } : {}),
    steps: result.steps.length,
    observations: result.steps.flatMap(({ ok, evidence, op, result: value, error }, index) =>
      !ok || value !== undefined || evidence === "direct"
        ? [{ step: index + 1, op, evidence, ...(ok ? { result: value } : { error }) }]
        : [],
    ),
  };
}

export async function runWorkbenchBatch(options: {
  url: string;
  input: unknown;
  catalog?: WorkbenchCatalog;
  allowDirect?: boolean;
  signal?: AbortSignal;
  /** An existing artifact directory; a distinct child is allocated for each run. */
  artifactRoot?: string;
}) {
  const origin = workbenchOrigin(options.url);
  const catalog = options.catalog ?? { version: 1 };
  const batch = compile(options.input, catalog, origin, options.allowDirect === true);
  if (batch.some(({ step }) => step.op === "domain")) await requireSandbox(origin, options.signal);
  let unexpectedDialog: string | undefined;
  const manager = new BrowserManager({
    async handleDialog(dialog) {
      unexpectedDialog = dialog.type();
      await dialog.dismiss();
    },
    installChromium: async () => {
      throw new Error("Install Chromium with the project's Playwright before running Workbench.");
    },
    async configureContext(context) {
      await context.route("**/*", async (route) => {
        if (inOrigin(route.request().url(), origin)) await route.continue();
        else await route.abort("blockedbyclient");
      });
      await context.routeWebSocket("**/*", (route) => {
        const url = new URL(route.url());
        url.protocol = url.protocol === "wss:" ? "https:" : "http:";
        if (url.origin === origin) route.connectToServer();
        else void route.close();
      });
    },
  });
  const stop = () => {
    void manager.shutdown();
  };
  options.signal?.addEventListener("abort", stop, { once: true });
  const steps: ResultStep[] = [];
  let artifacts: string | undefined;
  const diagnostics = () =>
    manager
      .newSince({ console: 0, network: 0, events: 0 })
      .problems.slice(-16)
      .map((line) => clip(line, 300));
  const capture = async (
    page: Awaited<ReturnType<typeof manager.page>>,
    name: string,
    timeout: number,
  ) => {
    const root = await realpath(options.artifactRoot ?? os.tmpdir());
    artifacts ??= await mkdtemp(path.join(root, "ez-workbench-"));
    const file = path.join(artifacts, name);
    await page.screenshot({ path: file, timeout });
    return { path: file };
  };
  let failureEvidence:
    { screenshot?: { path: string }; screenshotError?: string; diagnostics?: string[] } | undefined;
  let page: Awaited<ReturnType<typeof manager.page>> | undefined;
  let assertions = 0;
  let verifiedAfterLastChange = false;
  let interacted = false;
  let direct = false;
  try {
    for (const [index, { label, step: s }] of batch.entries()) {
      const evidence =
        s.op === "domain" || s.op === "fixture"
          ? "direct"
          : ["open", "click", "fill", "press", "select", "assert"].includes(s.op)
            ? "ui"
            : "observation";
      try {
        options.signal?.throwIfAborted();
        page = await manager.page();
        options.signal?.throwIfAborted();
        if (s.op !== "open" && !inOrigin(page.url(), origin)) {
          throw new Error("Open a page on the selected project origin before using this step.");
        }
        let result: unknown;
        const loc = "target" in s ? locate(page, s.target) : undefined;
        const opt = { timeout: ACTION_MS };
        if (["open", "click", "fill", "press", "select"].includes(s.op))
          verifiedAfterLastChange = false;
        switch (s.op) {
          case "open": {
            const response = await page.goto(at(origin, s.path).href, {
              ...opt,
              waitUntil: "domcontentloaded",
            });
            if (response && response.status() >= 400)
              throw new Error(`Page returned HTTP ${response.status()}.`);
            result = { path: new URL(page.url()).pathname };
            break;
          }
          case "click":
            await loc!.click(opt);
            interacted = true;
            break;
          case "fill":
            await loc!.fill(s.value, opt);
            interacted = true;
            break;
          case "press":
            await loc!.press(s.key, opt);
            interacted = true;
            break;
          case "select":
            await loc!.selectOption(s.value, opt);
            interacted = true;
            break;
          case "assert":
            await loc!.waitFor({ ...opt, state: "visible" });
            assertions++;
            verifiedAfterLastChange = interacted;
            break;
          case "inspect": {
            await loc!.waitFor({ ...opt, state: "visible" });
            result =
              s.read === "checked"
                ? await loc!.isChecked(opt)
                : clip(s.read === "text" ? await loc!.innerText(opt) : await loc!.inputValue(opt));
            break;
          }
          case "snapshot":
            result = clip(await page.ariaSnapshot({ mode: "ai", timeout: ACTION_MS }), 6000);
            break;
          case "diagnostics":
            result = diagnostics();
            break;
          case "screenshot":
            result = await capture(page, `${index + 1}.png`, ACTION_MS);
            break;
          case "fixture": {
            direct = true;
            const storage = entry(catalog.fixtures, s.name)!;
            await page.evaluate((fields) => {
              for (const [key, value] of fields)
                if (typeof value === "string") localStorage.setItem(key, value);
            }, Object.entries(storage));
            result = { keys: Object.keys(storage), reloadNeeded: true };
            break;
          }
          case "domain": {
            direct = true;
            const recipe = entry(catalog.domain, s.name)!;
            const response = await page.request.fetch(at(origin, recipe.path).href, {
              method: recipe.method,
              ...(s.data === undefined ? {} : { data: s.data }),
              maxRedirects: 0,
              timeout: ACTION_MS,
            });
            try {
              result = { status: response.status() };
              if (!response.ok())
                throw new Error(`Domain action returned HTTP ${response.status()}.`);
            } finally {
              await response.dispose();
            }
            break;
          }
        }
        options.signal?.throwIfAborted();
        if (unexpectedDialog)
          throw new Error(
            `Unexpected browser ${unexpectedDialog} dialog was dismissed. Use the independent browser tool for dialog journeys.`,
          );
        if (!inOrigin(page.url(), origin))
          throw new Error("A navigation left the selected project origin.");
        steps.push({ op: label, evidence, ok: true, ...(result === undefined ? {} : { result }) });
      } catch (err) {
        steps.push({
          op: label,
          evidence,
          ok: false,
          error: clip(String(err).split("\n")[0] ?? "Step failed", 500),
        });
        // Keep fail-fast semantics: only collect requested read-only evidence,
        // never run later actions or replace the original failed step.
        if (!options.signal?.aborted && page && inOrigin(page.url(), origin)) {
          const remaining = batch.slice(index + 1);
          if (remaining.some(({ step }) => step.op === "diagnostics")) {
            failureEvidence = { diagnostics: diagnostics() };
          }
          if (remaining.some(({ step }) => step.op === "screenshot")) {
            failureEvidence ??= {};
            try {
              failureEvidence.screenshot = await capture(page, `failure-${index + 1}.png`, 1500);
            } catch {
              failureEvidence.screenshotError = "Could not capture the failed page.";
            }
          }
        }
        break;
      }
    }
  } finally {
    options.signal?.removeEventListener("abort", stop);
    await manager.shutdown();
  }
  const ok = steps.length === batch.length && steps.every((s) => s.ok);
  const proof: WorkbenchEvidence["proof"] = !ok
    ? "failed"
    : direct
      ? "direct-assisted"
      : verifiedAfterLastChange
        ? "ui-journey"
        : assertions
          ? "ui-assertion"
          : "observation";
  return { ok, proof, steps, ...(failureEvidence ? { failureEvidence } : {}) };
}
