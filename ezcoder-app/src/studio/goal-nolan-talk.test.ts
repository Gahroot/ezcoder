import { describe, expect, it } from "vitest";
import {
  NOLAN_LINE_MAX,
  hidePartialNolanLine,
  splitNolanLine,
  stripNolanLine,
} from "./goal-nolan-talk";

describe("splitNolanLine", () => {
  it("takes Nolan's spoken line off the end of a message, with its face", () => {
    const text =
      "## Results\n\n| Page | Before | After |\n|---|---|---|\n| Home | 1.4s | 0.9s |\n\n[nolan:proud] 0.9 seconds on mobile. We beat the target.";
    const { body, line: said } = splitNolanLine(text);
    expect(said).toEqual({ face: "proud", text: "0.9 seconds on mobile. We beat the target." });
    expect(body).toBe(
      "## Results\n\n| Page | Before | After |\n|---|---|---|\n| Home | 1.4s | 0.9s |",
    );
  });

  it("falls back to the neutral face for one it doesn't know, and cleans Markdown out", () => {
    expect(
      splitNolanLine("Done.\n`[nolan:Smug]` Shipped **all** of [it](https://x.y).").line,
    ).toEqual({
      face: "neutral",
      text: "Shipped all of it.",
    });
  });

  it("clips a long line at a word", () => {
    const said = splitNolanLine(`[nolan:happy] ${"word ".repeat(60)}`).line;
    expect(said?.text.length).toBeLessThanOrEqual(NOLAN_LINE_MAX);
    expect(said?.text.endsWith("…")).toBe(true);
  });

  it("leaves a message without a line alone", () => {
    expect(splitNolanLine("Just text.")).toEqual({ body: "Just text.", line: null });
  });

  it("never shows a stray marker elsewhere in the chat, keeping its words", () => {
    // Live run: a message opened with a marker as well as ending with one.
    expect(
      splitNolanLine(
        "[nolan:worried] Deploy is blocked.\n\nDetails.\n\n[nolan:worried] Waiting on you.",
      ),
    ).toEqual({
      body: "Deploy is blocked.\n\nDetails.",
      line: { face: "worried", text: "Waiting on you." },
    });
    expect(splitNolanLine("[nolan:happy] early\n\nThen the real answer.").body).toBe(
      "early\n\nThen the real answer.",
    );
  });

  it("speaks a line that opens the message when none ends it", () => {
    // Live run: EZ Goals led its final summary with the line, and the farm's
    // box stayed silent for the turn.
    const text =
      "[nolan:happy] All three reports are written. Each is over 1,000 words.\n\nAll three are in reports/:\n\n- **solar.md**\n- **wind.md**";
    expect(splitNolanLine(text)).toEqual({
      body: "All three reports are written. Each is over 1,000 words.\n\nAll three are in reports/:\n\n- **solar.md**\n- **wind.md**",
      line: { face: "happy", text: "All three reports are written. Each is over 1,000 words." },
    });
  });
});

describe("chat display", () => {
  it("never shows the marker, finished or half-streamed", () => {
    expect(stripNolanLine("All set.\n[nolan:happy] Done!")).toBe("All set.");
    expect(hidePartialNolanLine("All set.\n[nol")).toBe("All set.");
    expect(hidePartialNolanLine("All set.\n[nolan:hap")).toBe("All set.");
    expect(hidePartialNolanLine("All set.\n[nolan:happy] Do")).toBe("All set.");
    expect(hidePartialNolanLine("A list: [kept]")).toBe("A list: [kept]");
  });
});
