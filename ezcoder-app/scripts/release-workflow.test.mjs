import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);
const buildStep =
  workflow
    .split(/(?=^ {6}- )/m)
    .find((step) => /^ {6}- name: Build framework packages\r?$/m.test(step)) ?? "";

describe("release framework build", () => {
  it("builds all retained packages in dependency order", () => {
    const commands = buildStep.match(/^ {10}pnpm --filter .+$/gm)?.map((line) => line.trim());
    expect(commands).toEqual([
      "pnpm --filter @prestyj/ai build",
      "pnpm --filter @prestyj/agent build",
      "pnpm --filter @prestyj/core build",
      "pnpm --filter @prestyj/pixel build",
      "pnpm --filter @prestyj/protocol build",
      "pnpm --filter @prestyj/engine build",
      "pnpm --filter @prestyj/cli build",
    ]);
  });

  it("uses bash so intermediate failures stop Windows releases", () => {
    expect(buildStep).toMatch(/^ {8}shell: bash\s*$/m);
  });

  it("builds Pixel before the CLI in both clean-checkout CI jobs", () => {
    const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
    const steps = ci
      .split(/(?=^ {6}- )/m)
      .filter((step) => /^ {6}- name: Build framework packages\r?$/m.test(step));
    expect(steps).toHaveLength(2);
    for (const [index, step] of steps.entries()) {
      const commands = step.match(/^ {10}pnpm --filter .+$/gm)?.map((line) => line.trim());
      const expected = [
        "pnpm --filter @prestyj/ai build",
        "pnpm --filter @prestyj/agent build",
        "pnpm --filter @prestyj/core build",
        "pnpm --filter @prestyj/pixel build",
        "pnpm --filter @prestyj/protocol build",
        "pnpm --filter @prestyj/engine build",
        "pnpm --filter @prestyj/cli build",
      ];
      if (index === 0) expected.push("pnpm --filter @prestyj/boss build");
      expect(commands).toEqual(expected);
      expect(step).toMatch(/^ {8}shell: bash\s*$/m);
    }
  });
});

describe("release platform matrix", () => {
  it("ships Linux deb + rpm from the oldest supported Ubuntu, never AppImage", () => {
    expect(workflow).toMatch(
      /^ {10}- platform: ubuntu-22\.04\r?\n {12}args: "--bundles deb,rpm"\r?$/m,
    );
    expect(workflow).not.toMatch(/--bundles [^"\n]*appimage/i);
  });
});

const promotion = readFileSync(
  new URL("../../.github/workflows/promote-release.yml", import.meta.url),
  "utf8",
);

describe("desktop release split", () => {
  it("keeps the tag build draft-only and uses the same concurrency group as promotion", () => {
    expect(workflow).toMatch(/^  push:/m);
    expect(workflow).not.toMatch(/workflow_dispatch|desktop-release\.mjs promote|draft=false/);
    expect(workflow).toContain("desktop-release.mjs assemble");
    for (const definition of [workflow, promotion]) {
      expect(definition).toMatch(/^  group: desktop-release$/m);
      expect(definition).toMatch(/^  cancel-in-progress: false$/m);
    }
  });

  it("gates a manual dispatch on build evidence and both native verification legs", () => {
    expect(promotion).toMatch(/^  workflow_dispatch:/m);
    expect(promotion).not.toMatch(/^  (push|workflow_run):/m);
    for (const input of ["tag", "sha", "draft_id", "build_run_id"]) {
      expect(promotion).toMatch(
        new RegExp(
          `^      ${input}:\\n        description:.+\\n        required: true\\n        type: string$`,
          "m",
        ),
      );
    }
    expect(promotion).toContain("os: [macos-latest, windows-latest]");
    expect(promotion).toContain("needs: [verify, native]");
    expect(promotion).toContain("environment: desktop-promotion");
  });
});
