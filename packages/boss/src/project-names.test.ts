import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "@prestyj/agent";
import { EzBoss, type EzBossOptions } from "./orchestrator.js";
import { nameSelectedProjects } from "./project-names.js";
import { createBossTools } from "./tools.js";
import type { Worker } from "./worker.js";

const projects = ["client-a", "client-b"].map((parent) => ({
  name: "api",
  cwd: path.resolve(parent, "api"),
}));

describe("linked worker routing", () => {
  it("dispatches same-basename projects to distinct workers by their saved names", async () => {
    const linked = nameSelectedProjects(projects, []);
    expect(linked.map((p) => p.name)).toEqual(["client-a/api", "client-b/api"]);
    const calls: string[] = [];
    const workers = new Map(
      linked.map(({ name, cwd }) => [
        name,
        {
          cwd,
          getStatus: () => "idle",
          prompt: vi.fn(() => calls.push(cwd)),
        } as unknown as Worker,
      ]),
    );
    const prompt = createBossTools({ workers, lastSummaries: new Map() }).find(
      (t) => t.name === "prompt_worker",
    )!;
    for (const { name } of linked)
      await prompt.execute({ project: name, message: "inspect" }, {} as ToolContext);
    expect(calls).toEqual(projects.map((p) => p.cwd));
  });

  it("rejects existing collisions before initializing workers; explicit save repairs them", async () => {
    const boss = new EzBoss({ projects } as EzBossOptions);
    await expect(boss.initialize()).rejects.toThrow(
      `Duplicate project name "api": ${projects[0]!.cwd} and ${projects[1]!.cwd}`,
    );
    expect(nameSelectedProjects(projects, projects)).toEqual(nameSelectedProjects(projects, []));
  });

  it("keeps existing aliases when adding another api", () => {
    expect(nameSelectedProjects(projects, [projects[0]!]).map((p) => p.name)).toEqual([
      "api",
      "client-b/api",
    ]);
    expect(
      nameSelectedProjects(projects, [{ ...projects[0]!, name: "billing" }]).map((p) => p.name),
    ).toEqual(["billing", "api"]);
  });
});
