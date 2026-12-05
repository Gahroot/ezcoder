import { useLayoutEffect, useRef } from "react";
import { useHoldToQuit } from "../useHoldToQuit";
import { quitApp, runningAgentCount } from "./agent";
import { asciiStyle } from "./ascii-metrics";
import { createHeat, paintHeat } from "./ascii-heat";
import { isHomeBackgroundEnabled } from "./home-background";
import { studioMotionAllowed } from "./studio-ticker";
import { dissolveIntro, type DissolveIntro } from "./vendor/ascii-rest/dissolve";

const WORD = "EZ";
const COLS = 30;
const ROWS = 9;
/** Character width in px. */
const CW = 6;
export const BAR_WIDTH = 22;
const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** Pure: the bar at `p` in eighth blocks, as [filled, empty], `width` cells together. */
export function holdBar(p: number, width: number): [string, string] {
  const eighths = Math.round(clamp01(p) * width * 8);
  const full = Math.floor(eighths / 8);
  const part = EIGHTHS[eighths % 8] ?? "";
  const filled = "█".repeat(full) + part;
  return [filled, "░".repeat(width - full - (part ? 1 : 0))];
}

/** Pure: the first moment of `intro` showing the settled frame, so the logo is whole exactly at 100%. */
export function formedAt(intro: DissolveIntro, steps = 400): number {
  const settled = intro.frame(intro.end);
  const span = intro.end - intro.start;
  for (let i = 0; i <= steps; i++) {
    const t = intro.start + (span * i) / steps;
    if (intro.frame(t) === settled) return t;
  }
  return intro.end;
}

let clip: { intro: DissolveIntro; formed: number; settled: string } | null = null;
function logoClip(): NonNullable<typeof clip> {
  if (!clip) {
    const intro = dissolveIntro({ words: [WORD], cols: COLS, rows: ROWS });
    clip = { intro, formed: formedAt(intro), settled: intro.frame(intro.end) };
  }
  return clip;
}

export function HoldToQuit(): React.ReactElement {
  const { shown, progress, status, caption } = useHoldToQuit({ quitApp, runningAgentCount });
  const artRef = useRef<HTMLPreElement>(null);
  const warmth = useRef(createHeat());
  const lastPaint = useRef(0);
  useLayoutEffect(() => {
    if (!shown) {
      lastPaint.current = 0;
      return;
    }
    const art = artRef.current;
    if (!art) return;
    const { intro, formed, settled } = logoClip();
    if (studioMotionAllowed() && isHomeBackgroundEnabled()) {
      const now = performance.now();
      if (!lastPaint.current) warmth.current = createHeat();
      paintHeat(
        art,
        intro.frame(intro.start + progress * (formed - intro.start)),
        warmth.current,
        lastPaint.current ? (now - lastPaint.current) / 1000 : 0,
      );
      lastPaint.current = now;
    } else {
      art.textContent = settled;
      art.style.opacity = String(progress);
    }
  }, [shown, progress]);

  const [filled, empty] = holdBar(progress, BAR_WIDTH);
  return (
    <>
      <div className="sr-only" role="status">
        {status}
      </div>
      {shown && (
        <div className="hold-quit" aria-hidden="true">
          <pre ref={artRef} className="ascii hold-quit-logo" style={asciiStyle(CW)} />
          <div className="hold-quit-bar" style={asciiStyle(CW)}>
            <span className="hold-quit-done">{filled}</span>
            <span>{empty}</span>
          </div>
          <p className="hold-quit-caption">{caption}</p>
        </div>
      )}
    </>
  );
}
