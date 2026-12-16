import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationService } from "../validation/service.js";
import type { Exec } from "../validation/types.js";
import { FleetService } from "./service.js";

const sha = "a".repeat(40);
const exec: Exec = async (cmd, args) => {
  if (cmd !== "git") throw new Error(`Unexpected command: ${cmd}`);
  const results: Record<string, string> = {
    "rev-parse --verify HEAD^{commit}": sha,
    [`rev-parse --verify ${sha}^{commit}`]: sha,
    "remote get-url origin": "https://github.com/example/fixture.git",
    "rev-parse --abbrev-ref HEAD": "main",
    "status --porcelain": "",
    [`branch -r --contains ${sha}`]: "origin/main",
  };
  const stdout = results[args.join(" ")];
  if (stdout === undefined) throw new Error(`Unexpected git command: ${args.join(" ")}`);
  return { code: 0, stdout, stderr: "" };
};

let tmp: string;
let cwd: string;
let svc: FleetService;
let validation: ValidationService;

function writeDeploy(ungated = false) {
  fs.writeFileSync(
    path.join(cwd, ".ezcoder", "fleet.json"),
    JSON.stringify({
      jobs: { deploy: { kind: "deploy", command: "exit 0", ...(ungated ? { gate: false } : {}) } },
    }),
  );
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ezf-gate-"));
  cwd = path.join(tmp, "project");
  fs.mkdirSync(path.join(cwd, ".ezcoder"), { recursive: true });
  writeDeploy();
  validation = new ValidationService({ dir: path.join(tmp, "validation"), exec, backends: [] });
  vi.spyOn(ValidationService, "shared").mockReturnValue(validation);
  svc = new FleetService({
    dir: path.join(tmp, "fleet"),
    autoStart: false,
    exec,
    cloud: false,
    localEndpoints: false,
    fetch: async () => {
      throw new Error("Unexpected node request");
    },
  });
  await svc.registry.add({
    name: "box",
    url: "http://box.test:7377",
    token: "x".repeat(32),
    labels: ["deploy"],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("fleet deploy gate", () => {
  it("blocks an empty gate and queues only with the project's explicit opt-out", async () => {
    await expect(svc.run(cwd, "deploy")).rejects.toThrow(
      /deploy blocked: No required validation stages apply.*ezcoder validate status.*"gate": false/,
    );
    expect(await svc.list(cwd)).toEqual([]);

    writeDeploy(true);
    const gate = vi.spyOn(validation, "gate");
    const { job } = await svc.run(cwd, "deploy");
    expect(job).toMatchObject({ sha, state: "queued", ungated: true });
    expect(gate).not.toHaveBeenCalled();
  });

  it("still checks required stages at the exact deploy SHA", async () => {
    fs.writeFileSync(
      path.join(cwd, ".ezcoder", "validation.json"),
      JSON.stringify({ stages: [{ name: "test", command: "exit 0" }] }),
    );
    const gate = vi.spyOn(validation, "gate");
    await expect(svc.run(cwd, "deploy")).rejects.toThrow(
      /required validation hasn't passed at aaaaaaaa \(test: missing\)/,
    );
    expect(gate).toHaveBeenCalledWith(cwd, sha);
    expect(await svc.list(cwd)).toEqual([]);
  });
});
