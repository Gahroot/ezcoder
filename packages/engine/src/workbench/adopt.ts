import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverWorkbenchProject } from "./project.js";

/** `adopt`: vendor the dependency-free Protocol v2 runtime, framework glue and an actions stub. */

export const ADOPT_FRAMEWORKS = ["next", "express", "fastify", "hono", "node"] as const;
export type AdoptFramework = (typeof ADOPT_FRAMEWORKS)[number];

const ASSETS = fileURLToPath(new URL("../../assets/workbench/", import.meta.url));
export const GITIGNORE_LINES = [".ezcoder/workbench/sessions/", ".ezcoder/workbench/runs/"];

const exists = (file: string) =>
  lstat(file).then(
    () => true,
    () => false,
  );

async function readPackage(dir: string): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await readFile(path.join(dir, "package.json"), "utf8");
    if (text.length > 256 * 1024) return;
    return JSON.parse(text.replace(/^\uFEFF/, "")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function dependencyFramework(pkg: Record<string, unknown> | undefined): AdoptFramework | undefined {
  const deps = {
    ...(pkg?.devDependencies as Record<string, unknown> | undefined),
    ...(pkg?.dependencies as Record<string, unknown> | undefined),
  };
  if (deps.next) return "next";
  if (deps.hono) return "hono";
  if (deps.fastify) return "fastify";
  if (deps.express || deps.connect) return "express";
}

export interface AdoptLayout {
  framework: AdoptFramework;
  root: string;
  runtime: string;
  actions: string;
  glue: string;
}

const posix = (value: string) => value.split(path.sep).join("/");
function relativeImport(fromFile: string, toFile: string, extension: string): string {
  const rel = posix(path.relative(path.dirname(fromFile), toFile)).replace(/\.ts$/, extension);
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export async function adoptLayout(root: string, framework: AdoptFramework): Promise<AdoptLayout> {
  const base = (await exists(path.join(root, "src"))) ? path.join(root, "src") : root;
  if (framework === "next") {
    const appDir = (await exists(path.join(root, "src", "app")))
      ? path.join(root, "src", "app")
      : (await exists(path.join(root, "app")))
        ? path.join(root, "app")
        : path.join(base, "app");
    const lib = path.join(base, "lib", "ez-workbench");
    return {
      framework,
      root,
      runtime: path.join(lib, "runtime.ts"),
      actions: path.join(lib, "actions.ts"),
      glue: path.join(appDir, ".well-known", "ez-workbench", "[[...path]]", "route.ts"),
    };
  }
  const dir = path.join(base, "ez-workbench");
  const glue = framework === "express" ? "node" : framework;
  return {
    framework,
    root,
    runtime: path.join(dir, "runtime.ts"),
    actions: path.join(dir, "actions.ts"),
    glue: path.join(dir, `${glue}.ts`),
  };
}

/** Vendored runtime files for any adopt layout under the discovered roots (used by doctor). */
export async function findAdoptedRuntime(cwd: string): Promise<string[]> {
  const project = await discoverWorkbenchProject(cwd);
  const roots = [...new Set([path.resolve(cwd), ...project.suggestions.map((s) => s.path)])];
  const found = new Set<string>();
  for (const root of roots)
    for (const framework of ["next", "node"] as const) {
      const layout = await adoptLayout(root, framework);
      for (const file of [layout.runtime, withExtension(layout.runtime, "js")])
        if (await exists(file)) found.add(file);
    }
  return [...found];
}

async function detect(
  cwd: string,
): Promise<{ root: string; framework?: AdoptFramework; seen: string[] }> {
  const project = await discoverWorkbenchProject(cwd);
  const roots = project.suggestions.map((s) => s.path);
  if (!roots.length) roots.push(path.resolve(cwd));
  for (const root of roots) {
    const framework = dependencyFramework(await readPackage(root));
    if (framework) return { root, framework, seen: project.frameworks };
  }
  // Discovery's `node` covers servers without a known dependency (plain node:http, tsx server.ts).
  if (project.frameworks.includes("node")) {
    const index = project.frameworks.indexOf("node");
    return {
      root: roots[Math.min(index, roots.length - 1)]!,
      framework: "node",
      seen: project.frameworks,
    };
  }
  return { root: roots[0]!, seen: project.frameworks };
}

const SESSION_HINTS: Record<AdoptFramework, (glue: string) => string[]> = {
  express: (glue) => [
    `Express/Passport/express-session: import { expressRequest, expressLogin } from "${glue}";`,
    "resolveSession: (_request, native) => expressRequest(native)?.user ?? null,",
    "A login action verifies credentials with the app's own function, then: await expressLogin(ctx.native, user);",
  ],
  node: (glue) => [
    `node:http: import { nodeNative } from "${glue}"; nodeNative(native)?.req is the IncomingMessage.`,
  ],
  fastify: (glue) => [
    `Fastify: import { fastifyNative } from "${glue}";`,
    "resolveSession: (_request, native) => fastifyNative(native)?.request.user ?? null,",
  ],
  hono: (glue) => [
    `Hono: import { honoContext } from "${glue}";`,
    'resolveSession: (_request, native) => honoContext(native)?.get("user") ?? null,',
  ],
  next: (helper) => [
    "Next.js: the app's own auth()/cookies() work here, e.g. resolveSession: async () => (await auth())?.user ?? null,",
    `Server actions end with redirect(): wrap them with runServerAction from "${helper}" so that counts as success.`,
  ],
};

function mountLine(framework: AdoptFramework, glue: string, cjs: boolean): string {
  const load = (names: string) =>
    cjs ? `const { ${names} } = require("${glue}");` : `import { ${names} } from "${glue}";`;
  switch (framework) {
    case "next":
      return "Next.js serves the route automatically; restart `next dev` if it was running.";
    case "express":
      return `Mount it in the Express/Connect app AFTER the session and auth middleware (express-session, passport) and BEFORE CSRF middleware and the 404 handler: \`${load("workbenchMiddleware")} app.use(workbenchMiddleware);\` If CSRF protection is global, skip /.well-known/ez-workbench in it (Workbench requests carry their own HMAC proof).`;
    case "node":
      return `Call it first in the node:http handler: \`${load("handleWorkbench")} if (await handleWorkbench(req, res)) return;\``;
    case "fastify":
      return `Register it after the session/auth plugins and outside CSRF protection: \`${load("workbenchRoutes, workbenchFastifyHandler")} for (const p of workbenchRoutes) app.all(p, workbenchFastifyHandler);\``;
    case "hono":
      return `Register it after the session/auth middleware and outside csrf(): \`${load("workbenchRoutes, workbenchHonoHandler")} for (const p of workbenchRoutes) app.all(p, workbenchHonoHandler);\``;
  }
}

export type AdoptLanguage = "ts" | "js";

async function detectLanguage(root: string, cwd: string, pkg: Record<string, unknown> | undefined) {
  const deps = {
    ...(pkg?.devDependencies as Record<string, unknown> | undefined),
    ...(pkg?.dependencies as Record<string, unknown> | undefined),
  };
  if (deps.typescript) return "ts";
  for (const dir of new Set([root, cwd]))
    if (await exists(path.join(dir, "tsconfig.json"))) return "ts";
  return "js";
}

/** One source of truth: JS files are the TS templates with types stripped by TypeScript. */
async function toJavaScript(source: string, file: string, cjs: boolean): Promise<string> {
  const ts = (await import("typescript")).default;
  const { outputText } = ts.transpileModule(source, {
    fileName: path.basename(file).replace(/\.js$/, ".ts"),
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: cjs ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext,
      removeComments: false,
    },
  });
  return `// Generated by ezcoder-workbench adopt from the TypeScript template (types stripped).\n${outputText}`;
}

/** Auth middleware/proxy files whose matchers would intercept Workbench requests. */
async function nextMiddlewareWarnings(root: string): Promise<string[]> {
  const warnings: string[] = [];
  for (const dir of [root, path.join(root, "src")])
    for (const stem of ["middleware", "proxy"])
      for (const ext of ["ts", "js", "mjs", "tsx"]) {
        const file = path.join(dir, `${stem}.${ext}`);
        const text = await readFile(file, "utf8").catch(() => undefined);
        if (text === undefined || text.includes("ez-workbench")) continue;
        warnings.push(
          `${path.relative(root, file)} may intercept Workbench requests (auth redirects, rewrites). Exclude /.well-known/ez-workbench from its matcher, e.g. matcher: ['/((?!api|_next/static|_next/image|\\\\.well-known/ez-workbench|.*\\\\.png$).*)'], or return NextResponse.next() for that path before auth runs.`,
        );
      }
  return warnings;
}

export interface AdoptResult {
  ok: boolean;
  dryRun: boolean;
  framework: AdoptFramework;
  language: AdoptLanguage;
  moduleFormat: "esm" | "cjs";
  root: string;
  files: Array<{ path: string; status: "created" | "exists" | "would-create" }>;
  gitignore: { path: string; added: string[] };
  warnings: string[];
  next: string[];
}

const withExtension = (file: string, language: AdoptLanguage) =>
  language === "js" ? file.replace(/\.ts$/, ".js") : file;

export async function adoptWorkbench(options: {
  cwd: string;
  framework?: AdoptFramework;
  /** Defaults to "ts" when the project has a tsconfig.json or a typescript dependency. */
  language?: AdoptLanguage;
  dryRun?: boolean;
}): Promise<AdoptResult> {
  const cwd = path.resolve(options.cwd);
  const detected = await detect(cwd);
  const framework = options.framework ?? detected.framework;
  if (!framework)
    throw new Error(
      `No server framework detected${detected.seen.length ? ` (found: ${detected.seen.join(", ")})` : ""}. ` +
        "Pass --framework next|express|fastify|hono|node for the app's server, or implement Workbench Protocol v2 in the app's own language (see the Workbench guide).",
    );
  const root = options.framework
    ? detected.framework === options.framework
      ? detected.root
      : cwd
    : detected.root;
  const pkg = await readPackage(root);
  const language = options.language ?? (await detectLanguage(root, cwd, pkg));
  const cjs = language === "js" && framework !== "next" && pkg?.type !== "module";
  const base = await adoptLayout(root, framework);
  const layout = {
    runtime: withExtension(base.runtime, language),
    actions: withExtension(base.actions, language),
    glue: withExtension(base.glue, language),
    helper:
      framework === "next"
        ? withExtension(path.join(path.dirname(base.actions), "next.ts"), language)
        : undefined,
  };
  const appName =
    (typeof pkg?.name === "string" && pkg.name.slice(0, 100)) || path.basename(root) || "app";
  const extension = framework === "next" ? "" : ".js";
  const template = (name: string) => readFile(path.join(ASSETS, name), "utf8");
  const sessionFile = framework === "next" ? layout.helper! : layout.glue;
  const hint = SESSION_HINTS[framework](relativeImport(layout.actions, sessionFile, extension))
    .map((line) => `// ${line}`)
    .join("\n  ");

  const sources: Array<[string, string]> = [
    [layout.runtime, await template("runtime.ts")],
    [
      layout.actions,
      (await template("actions.ts"))
        .replace(
          'from "./runtime.js"',
          `from "${relativeImport(layout.actions, layout.runtime, extension)}"`,
        )
        .replace('app: "my-app"', `app: ${JSON.stringify(appName)}`)
        .replace("// @ez-workbench:session-hint", hint),
    ],
    [
      layout.glue,
      (
        await template(
          framework === "next"
            ? "next-route.ts"
            : framework === "express"
              ? "node.ts"
              : `${framework}.ts`,
        )
      )
        .replace(
          /from "\.\/actions(?:\.js)?"/,
          `from "${relativeImport(layout.glue, layout.actions, extension)}"`,
        )
        .replace(
          /from "\.\/runtime\.js"/,
          `from "${relativeImport(layout.glue, layout.runtime, extension)}"`,
        ),
    ],
  ];
  if (layout.helper)
    sources.push([
      layout.helper,
      (await template("next.ts")).replace(
        'from "./runtime.js"',
        `from "${relativeImport(layout.helper, layout.runtime, extension)}"`,
      ),
    ]);

  const files: AdoptResult["files"] = [];
  for (const [file, source] of sources) {
    if (await exists(file)) {
      files.push({ path: file, status: "exists" });
      continue;
    }
    if (options.dryRun) {
      files.push({ path: file, status: "would-create" });
      continue;
    }
    const text = language === "js" ? await toJavaScript(source, file, cjs) : source;
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(file, text, { flag: "wx" });
      files.push({ path: file, status: "created" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      files.push({ path: file, status: "exists" });
    }
  }

  const ignoreFile = path.join(cwd, ".gitignore");
  const current = await readFile(ignoreFile, "utf8").catch(() => "");
  const lines = new Set(current.split(/\r?\n/).map((line) => line.trim()));
  const added = GITIGNORE_LINES.filter((line) => !lines.has(line) && !lines.has(`/${line}`));
  if (added.length && !options.dryRun) {
    const prefix = current && !current.endsWith("\n") ? "\n" : "";
    await writeFile(
      ignoreFile,
      `${current}${prefix}# EZ Workbench local state\n${added.join("\n")}\n`,
    );
  }

  const warnings = framework === "next" ? await nextMiddlewareWarnings(root) : [];
  const glueImport = relativeImport(path.join(root, "server.js"), layout.glue, ".js");
  const next = [
    `Open ${posix(path.relative(cwd, layout.actions))} and map each action to the app's EXISTING service functions and its own session resolution (see the header). If the logic lives inline in a route handler, first extract it unchanged into a service function that both the route and the action call. Delete stubs you do not need.`,
    mountLine(framework, glueImport, cjs),
    ...(framework === "next"
      ? [
          "Exclude /.well-known/ez-workbench from auth middleware/proxy matchers, and wrap server actions with runServerAction (redirect() is success).",
        ]
      : []),
    "Give the dev server and Workbench the same ephemeral key, never in production: export EZ_WORKBENCH_SANDBOX_KEY=$(openssl rand -hex 32)",
    "Then: ezcoder-workbench doctor --url <dev origin> && ezcoder-workbench catalog sync --url <dev origin>",
  ];
  return {
    ok: true,
    dryRun: options.dryRun === true,
    framework,
    language,
    moduleFormat: cjs ? "cjs" : "esm",
    root,
    files,
    gitignore: { path: ignoreFile, added },
    warnings,
    next,
  };
}
