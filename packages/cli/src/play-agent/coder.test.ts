import { describe, expect, it } from "vitest";
import { CODER_RISKY_STEPS, coderPromptTail, objectiveJobTail } from "./coder.js";
import { CODE_FORMATTING } from "./formatting.js";

describe("Play coder", () => {
  it("names its project, channel and captain, and the risky-step rule", () => {
    const tail = coderPromptTail("/work/site", { name: "web" }, "Kapitan");
    expect(tail).toContain("coder for site (/work/site)");
    expect(tail).toContain("#web");
    expect(tail).toContain("Kapitan, the channel's captain, started this session for one job");
    expect(tail).toContain("It goes to Kapitan, not to the user");
    for (const step of CODER_RISKY_STEPS) expect(tail).toContain(step);
    // A job asking for a risky step still stops for the user (regression: a coder installed chalk unasked).
    expect(tail).toContain("even when the job asks for them");
    // Allowed steps run without asking, so the coder shouldn't ask first itself.
    expect(tail).toContain("may already allow some for this job or channel");
    expect(tail).toContain("Never present a risky step as done unless it ran");
  });

  it("knows it's a fresh session and checks before claiming", () => {
    const tail = coderPromptTail("/work/site", { name: "web" }, "Kapitan");
    expect(tail).toContain("you remember nothing from earlier jobs");
    expect(tail).toContain("Check before you say something is done");
    expect(tail).toContain("## Formatting");
    expect(tail).toContain("draw a ```chart block");
    expect(tail).toContain("A ```mermaid block");
    expect(tail).toContain("you are @site");
  });
});

describe("objectiveJobTail", () => {
  it("keeps the coder in its worktree and asks for visual evidence via report_evidence", () => {
    const tail = objectiveJobTail("/wt/ez-1", "/work/site");
    expect(tail).toContain("work only in its git worktree /wt/ez-1");
    expect(tail).toContain("Never change /work/site's main checkout");
    expect(tail).toContain("When your change has a visible result");
    expect(tail).toContain("screenshot with the browser tool");
    expect(tail).toContain("test-run report");
    expect(tail).toContain("report_evidence");
    expect(tail).toContain("criterionId");
    expect(tail).toContain("preview URL");
  });
});

describe("CODE_FORMATTING", () => {
  it("tells an app Code session its html and chart blocks draw, without Play's @name faces", () => {
    expect(CODE_FORMATTING).toContain("## Formatting");
    expect(CODE_FORMATTING).toContain("A ```html block shows as a static page");
    expect(CODE_FORMATTING).toContain("```chart");
    expect(CODE_FORMATTING).not.toContain("@name");
  });
});
