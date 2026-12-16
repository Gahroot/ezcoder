import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { nodeInfo } from "../fleet/__fixtures__/fake-node.js";
import { addMachine } from "../fleet/machines.js";
import { FleetService } from "../fleet/service.js";
import { writeBackendsFile } from "./backends.js";
import { ValidationService } from "./service.js";
import type { Exec } from "./types.js";

it.each([true, false])(
  "first pairing in an existing validation session (disable=%s)",
  async (disabled) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ez-first-pair-"));
    vi.spyOn(os, "homedir").mockReturnValue(tmp);
    try {
      const exec: Exec = async (_cmd, args) => ({
        code: 0,
        stderr: "",
        stdout: args[0] === "status" || args.includes("--show-prefix") ? "" : "a".repeat(40),
      });
      const dir = path.join(tmp, ".ezcoder", "validation");
      writeBackendsFile(dir, { cloud: false, ...(disabled && { fleetNodes: false }) });
      const session = new ValidationService({ dir, exec, autoStart: false });
      const leader = new ValidationService({ dir, exec, autoStart: false });
      expect(session.getBackends().map((b) => b.id)).toEqual(["local"]);
      fs.writeFileSync(
        path.join(tmp, ".ezcoder", "validation.json"),
        JSON.stringify({
          repo: "org/repo",
          stages: [{ name: "test", run: "remote", command: "test" }],
        }),
      );
      const info = nodeInfo("box");
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (String(url).endsWith("/v1/jobs")) return Response.json({ id: "submitted" });
        return Response.json(info);
      });
      await addMachine("ezfleet://box@box.test:7377#" + "a".repeat(32), {
        svc: new FleetService({ cloud: false, autoStart: false }),
      });
      const { jobs } = await session.enqueue(tmp);
      expect(jobs[0]?.run).toBe(disabled ? "local" : "remote");
      if (!disabled) {
        await leader.tick();
        expect(await leader.get(jobs[0]!.id)).toMatchObject({
          backend: "fleet",
          machine: "box",
          state: "waiting",
        });
      }
      expect((await session.workers()).some((w) => w.machine === "box")).toBe(!disabled);
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
