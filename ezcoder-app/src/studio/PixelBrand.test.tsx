// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PixelBrand, PX, pixelRuns, pixelWord } from "./PixelBrand";

afterEach(cleanup);

describe("pixelRuns", () => {
  it("merges each row's lit pixels into runs", () => {
    expect(pixelRuns(["#.##", "...#"])).toEqual([
      { x: 0, y: 0, w: 1 },
      { x: 2, y: 0, w: 2 },
      { x: 3, y: 1, w: 1 },
    ]);
  });
});

describe("pixelWord", () => {
  it("lays letters a pixel apart in five even rows", () => {
    expect(pixelWord("gi")).toEqual([".###.###", "#.....#.", "#.##..#.", "#..#..#.", ".###.###"]);
  });

  it.each(["EZ Coder", "EZ Chat", "EZ Goals", "EZ Motion"])("has every letter of %s", (name) => {
    const rows = pixelWord(name);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toHaveLength(rows[0]!.length);
    expect(rows.join("")).toMatch(/#/);
  });
});

describe("PixelBrand", () => {
  it("names the product for assistive tech and sizes the art to the word", () => {
    render(<PixelBrand name="EZ Chat" />);
    expect(screen.getByText("EZ Chat").className).toBe("sr-only");
    const art = document.querySelector<HTMLElement>(".pixel-brand-art");
    expect(art?.getAttribute("aria-hidden")).toBe("true");
    expect(art?.style.width).toBe(`${pixelWord("EZ Chat")[0]!.length * PX}px`);
    expect(art?.style.height).toBe(`${5 * PX}px`);
  });

  it("holds the widest of the names it may show, so what follows it never moves", () => {
    const names = ["EZ Coder", "EZ Chat", "EZ Motion"];
    render(<PixelBrand name="EZ Chat" reserve={names} />);
    const widest = Math.max(...names.map((n) => pixelWord(n)[0]!.length * PX));
    expect(document.querySelector<HTMLElement>(".pixel-brand")?.style.minWidth).toBe(`${widest}px`);
  });
});
