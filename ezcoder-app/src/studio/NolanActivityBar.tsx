import { useEffect, useState } from "react";
import { theme } from "./theme";
import { ActivityMeta } from "./ActivityBar";
import { StatusGlyph } from "./StatusGlyph";
import { ShimmerText } from "./ShimmerText";
import { useMotionLevel } from "./window-motion";

interface Props {
  /** Timestamp (ms) Nolan's run began, or null when not running. */
  runStartTs: number | null;
  /** Accumulated output tokens for Nolan's current run. */
  tokens: number;
}

/**
 * Nolan Grout's activity bar: the EZ Coder ActivityBar's running row exactly (the
 * glyph well, label and elapsed/token wells), with the glyph and label in
 * Nolan's colour and reading "Nolan is thinking…".
 */
export function NolanActivityBar({ runStartTs, tokens }: Props): React.ReactElement {
  const [now, setNow] = useState(() => Date.now());
  const motion = useMotionLevel();

  // Same clock as ActivityBar: ticks in a visible window, catches up when shown.
  useEffect(() => {
    if (motion === "off") return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [motion]);

  const elapsed = runStartTs ? Math.max(0, now - runStartTs) : 0;

  return (
    <div className="task-activity" data-phase="working">
      <div className="statusrow running nolan-statusrow">
        <div className="activity-summary">
          <span className="statusrow-left" role="status" aria-live="polite" aria-atomic="true">
            <StatusGlyph status="run" />
            <span className="activity-label-reveal" title="Nolan is thinking…">
              <ShimmerText base={theme.nolan} bright={theme.text}>
                {"Nolan is thinking…"}
              </ShimmerText>
            </span>
          </span>
          <ActivityMeta elapsedMs={elapsed} tokens={tokens} />
        </div>
      </div>
    </div>
  );
}
