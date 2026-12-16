import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationService } from "@prestyj/engine/internal/core/validation/service.js";
import { runValidate } from "./validate.js";

let cwd: string;
const originalExitCode = process.exitCode;
const sha = "a".repeat(40);

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ezv-cli-"));
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  process.exitCode = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = originalExitCode;
  fs.rmSync(cwd, { recursive: true, force: true });
});

describe("ezcoder validate gate", () => {
  it.each(["nothing detected", "empty config", "optional stages only"])(
    "exits nonzero without waiting when %s",
    async (scenario) => {
      if (scenario !== "nothing detected") {
        fs.mkdirSync(path.join(cwd, ".ezcoder"));
        fs.writeFileSync(
          path.join(cwd, ".ezcoder", "validation.json"),
          JSON.stringify({
            stages:
              scenario === "empty config"
                ? []
                : [{ name: "test", command: "exit 0", required: false }],
          }),
        );
      }
      const svc = new ValidationService({
        dir: path.join(cwd, "state"),
        backends: [],
        exec: async () => ({ code: 0, stdout: sha, stderr: "" }),
      });
      const start = vi.spyOn(svc, "start");
      vi.spyOn(ValidationService, "shared").mockReturnValue(svc);
      const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

      await runValidate(["gate", "--wait"]);
      expect(process.exitCode).toBe(1);
      expect(out.mock.calls.flat().join("")).toContain("NOT READY at aaaaaaaa");
      expect(out.mock.calls.flat().join("")).toContain("No required validation stages apply");
      expect(out.mock.calls.flat().join("")).toContain("ezcoder validate status");
      expect(start).not.toHaveBeenCalled();
    },
  );
});
