import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectFleetDefaults, loadFleetConfig } from "./project-config.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ezf-cfg-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
  fs.writeFileSync(path.join(tmp, rel), text);
};

describe("fleet project config", () => {
  it("uses the project's e2e wrapper instead of skipping its app startup", () => {
    write(
      "package.json",
      JSON.stringify({
        scripts: { "test:e2e": "node scripts/start-and-test.js" },
        devDependencies: { "@playwright/test": "1.50.1" },
      }),
    );
    write("playwright.config.ts", "");
    const { jobs, notes } = detectFleetDefaults(tmp);
    expect(jobs.e2e?.command).toBe("npm install && npm run test:e2e");
    expect(jobs.e2e?.kind).toBe("browser");
    expect(notes.join(" ")).toContain("runs npm run test:e2e");
  });

  it("detects build, e2e and dev from a node project", () => {
    write(
      "package.json",
      JSON.stringify({
        scripts: { build: "tsc" },
        devDependencies: { "@playwright/test": "^1.50.1" },
      }),
    );
    write("pnpm-lock.yaml", "");
    write("playwright.config.ts", "");
    write(
      ".devcontainer/devcontainer.json",
      '{ // comment\n "image": "mcr.microsoft.com/devcontainers/typescript-node", }',
    );
    const d = detectFleetDefaults(tmp);
    expect(d.jobs.build).toMatchObject({ kind: "build", docker: { image: "node:22" } });
    expect(d.jobs.build!.command).toContain("pnpm run build");
    expect(d.jobs.e2e).toMatchObject({
      kind: "browser",
      docker: { image: "mcr.microsoft.com/playwright:v1.50.1-noble" },
    });
    expect(d.jobs.e2e!.command).toContain("npx playwright test");
    expect(d.services.dev!.docker.image).toBe("mcr.microsoft.com/devcontainers/typescript-node");
    expect(d.services.llm).toMatchObject({ kind: "inference", resources: { gpus: 1 } });
    expect(d.services.browser!.ports[0]).toMatchObject({ name: "playwright", protocol: "ws" });
  });

  it("falls back to Cargo / Makefile builds and a language dev image", () => {
    write("Cargo.toml", "");
    const d = detectFleetDefaults(tmp);
    expect(d.jobs.build!.command).toBe("cargo build --release");
    expect(d.services.dev!.docker.image).toBe("rust:1");
    expect(loadFleetConfig(tmp)).toMatchObject({ source: "auto" });
  });

  it("merges the file over defaults and validates fields", () => {
    write("package.json", JSON.stringify({ scripts: { build: "tsc" } }));
    write(
      ".ezcoder/fleet.json",
      JSON.stringify({
        jobs: {
          build: { artifacts: ["out/**"] },
          deploy: {
            kind: "deploy",
            command: "./deploy.sh",
            secrets: ["DEPLOY_TOKEN"],
            gate: false,
          },
        },
        services: { api: { kind: "devenv", ports: [{ container: 8080, name: "http" }] } },
      }),
    );
    const c = loadFleetConfig(tmp);
    if ("error" in c) throw new Error(c.error);
    expect(c.jobs.build).toMatchObject({ kind: "build", artifacts: ["out/**"] });
    expect(c.jobs.deploy).toMatchObject({ kind: "deploy", gate: false, timeoutMinutes: 30 });
    expect(c.services.api).toMatchObject({
      kind: "devenv",
      needsSource: true,
      command: "sleep infinity",
    });

    for (const bad of [
      { jobs: { x: { command: "a", kind: "nope" } } },
      { jobs: { x: {} } },
      { jobs: { x: { command: "a", secrets: ["bad name"] } } },
      { jobs: { x: { command: "a", docker: {} } } },
      { services: { s: { docker: { image: "i" }, ports: [{ container: 0, name: "p" }] } } },
    ]) {
      write(".ezcoder/fleet.json", JSON.stringify(bad));
      expect(loadFleetConfig(tmp)).toHaveProperty("error");
    }
  });
});

describe("fleet.json nestedDocker", () => {
  it("parses docker.nestedDocker on jobs and refuses bad combinations", () => {
    write(
      ".ezcoder/fleet.json",
      JSON.stringify({
        jobs: {
          images: {
            command: "docker build .",
            docker: { image: "docker:27-cli", nestedDocker: true },
          },
        },
      }),
    );
    const cfg = loadFleetConfig(tmp);
    expect("error" in cfg ? cfg.error : cfg.jobs.images?.docker).toEqual({
      image: "docker:27-cli",
      nestedDocker: true,
    });
    for (const [bad, msg] of [
      [
        { jobs: { x: { command: "a", docker: { image: "i", nestedDocker: "yes" } } } },
        /true or false/,
      ],
      [
        {
          jobs: {
            x: { command: "a", docker: { compose: "c.yml", service: "s", nestedDocker: true } },
          },
        },
        /compose/,
      ],
      [
        {
          jobs: {
            x: {
              command: "a",
              docker: { image: "i", nestedDocker: true, args: ["--network=bridge"] },
            },
          },
        },
        /network/,
      ],
      [{ services: { s: { docker: { image: "i", nestedDocker: true } } } }, /jobs only/],
    ] as const) {
      write(".ezcoder/fleet.json", JSON.stringify(bad));
      const r = loadFleetConfig(tmp);
      expect("error" in r && r.error).toMatch(msg);
    }
  });
});

describe("fleet.json defaults (A8)", () => {
  it("parses defaults and rejects bad values", () => {
    write(".ezcoder/fleet.json", JSON.stringify({ defaults: { e2e: "fleet", build: "local" } }));
    const cfg = loadFleetConfig(tmp);
    expect("error" in cfg ? cfg.error : cfg.defaults).toEqual({ e2e: "fleet", build: "local" });
    write(".ezcoder/fleet.json", JSON.stringify({ defaults: { e2e: "cloud" } }));
    const bad = loadFleetConfig(tmp);
    expect("error" in bad && bad.error).toMatch(/defaults\.e2e must be "fleet" or "local"/);
    write(".ezcoder/fleet.json", JSON.stringify({ defaults: ["e2e"] }));
    expect("error" in loadFleetConfig(tmp)).toBe(true);
  });

  it("has no defaults when none are set", () => {
    write(".ezcoder/fleet.json", "{}");
    const cfg = loadFleetConfig(tmp);
    expect("error" in cfg ? cfg.error : cfg.defaults).toBeUndefined();
  });
});
