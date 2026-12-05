import { useEffect, useState } from "react";

export const HOLD_MS = 1500;
export const DRAIN_MS = 750;
const REPEAT_GAP_MS = 250;

export function nextProgress(p: number, holding: boolean, dtMs: number): number {
  const dt = Math.max(0, dtMs);
  return Math.min(1, Math.max(0, p + (holding ? dt / HOLD_MS : -dt / DRAIN_MS)));
}

const quitChord = (e: KeyboardEvent): boolean =>
  e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "q";

interface QuitBridge {
  quitApp: () => Promise<void>;
  runningAgentCount: () => Promise<number>;
}

/** Both layouts use the same gesture; the animation is never evidence that Q is down. */
export function useHoldToQuit({ quitApp, runningAgentCount }: QuitBridge) {
  const [shown, setShown] = useState(false);
  const [holding, setHolding] = useState(false);
  const [count, setCount] = useState(0);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");

  useEffect(() => {
    let started: number | null = null;
    let lastRepeat: number | null = null;
    let lastFrame = 0;
    let value = 0;
    let quitting = false;
    let raf = 0;
    let attempt = 0;
    let alive = true;

    const release = (): void => {
      if (started === null) return;
      started = null;
      setHolding(false);
      setStatus("Quit cancelled");
    };
    const expired = (now: number): boolean =>
      started !== null &&
      (lastRepeat === null
        ? now - started > HOLD_MS + REPEAT_GAP_MS
        : now - lastRepeat > REPEAT_GAP_MS);

    function step(now: number): void {
      raf = 0;
      if (expired(now)) release();
      value =
        started === null
          ? nextProgress(value, false, Math.min(50, now - lastFrame))
          : Math.min(0.99, Math.max(0, (now - started) / HOLD_MS));
      lastFrame = now;
      setProgress(value);
      if (value === 0 && started === null) setShown(false);
      else raf = requestAnimationFrame(step);
    }

    const onKeyDown = (e: KeyboardEvent): void => {
      if (!quitChord(e)) {
        if (!e.metaKey || e.shiftKey || e.altKey || e.ctrlKey) release();
        return;
      }
      e.preventDefault();
      if (quitting) return;
      // Use the input's timestamp, not the later time at which a busy page handles it.
      const now = e.timeStamp;
      if (e.repeat) {
        if (expired(now)) release();
        if (started === null) return; // A repeat cannot start/restart a cancelled hold.
        lastRepeat = now;
        // WebKit can drop Q keyup while ⌘ stays down. Only a new repeat at or
        // beyond the deadline proves the chord was held for the whole interval.
        if (now - started < HOLD_MS) return;
        quitting = true;
        started = null;
        cancelAnimationFrame(raf);
        raf = 0;
        setProgress(1);
        void quitApp().catch(() => {
          if (!alive) return;
          quitting = false;
          value = 0;
          setHolding(false);
          setShown(false);
          setStatus("Could not quit. Try again or use the app menu.");
        });
        return;
      }
      started = now;
      lastRepeat = null;
      lastFrame = now;
      value = 0;
      setProgress(0);
      setHolding(true);
      setShown(true);
      setCount(0);
      setStatus("Keep holding ⌘Q to quit EZ Coder");
      const current = ++attempt;
      void runningAgentCount().then((n) => {
        if (alive && attempt === current) setCount(n);
      });
      if (!raf) raf = requestAnimationFrame(step);
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key === "Meta" || e.key.toLowerCase() === "q") release();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") release();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [quitApp, runningAgentCount]);

  const caption = !holding
    ? "Staying open"
    : count <= 0
      ? "Keep holding to quit"
      : `Keep holding to quit · ${count === 1 ? "1 agent" : `${count} agents`} still working`;
  return { shown, progress, status, caption };
}
