import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MemoryIcon } from "@phosphor-icons/react";
import { getResources, type ResourceSession, type ResourcesSnapshot } from "./agent";
import { FloatingSurface } from "./FloatingSurface";
import { useAnchoredPopover, useScrollEdges } from "./popover";

/** How often a visible window re-reads memory per session. */
export const RESOURCES_POLL_MS = 10_000;

/** "350 MB" under a gigabyte, "1.4 GB" above. */
export function formatMemory(gb: number): string {
  if (gb < 1) return `${Math.round(gb * 1024)} MB`;
  return `${gb.toFixed(1)} GB`;
}

const visible = (): boolean => document.visibilityState === "visible";

/**
 * Memory per session across every window, polled only while this window is
 * visible (hidden windows read again the moment they come back).
 */
export function useResources(enabled = true, pollMs = RESOURCES_POLL_MS): ResourcesSnapshot | null {
  const [snapshot, setSnapshot] = useState<ResourcesSnapshot | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const read = async (): Promise<void> => {
      if (!visible()) return;
      try {
        const res = await getResources();
        if (alive && Array.isArray(res?.sessions)) setSnapshot(res);
      } catch {
        // No sidecar yet (or the live preview): the chip stays hidden.
      }
    };
    const onVisibility = (): void => {
      if (visible()) void read();
    };
    void read();
    const id = window.setInterval(() => void read(), pollMs);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, pollMs]);

  return snapshot;
}

function topLine(session: ResourceSession): string {
  if (session.top.length === 0) return "No commands running";
  return session.top.map((p) => `${p.name} ${formatMemory(p.memoryGb)}`).join(" \u00b7 ");
}

/**
 * Header chip: this window's session memory (its agent commands, browser and
 * sub-agents). Clicking lists every open session, heaviest first.
 */
export function MemoryChip({
  snapshot: injected,
}: {
  /** Tests pass a fixed snapshot; the app polls. */
  snapshot?: ResourcesSnapshot | null;
}): React.ReactElement | null {
  const polled = useResources(injected === undefined);
  const snapshot = injected === undefined ? polled : injected;
  const [open, setOpen] = useState(false);
  const { anchorRef, popoverRef, style } = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>(
    open,
    () => setOpen(false),
    "below",
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const onScroll = useScrollEdges(scrollRef, open);
  const headingId = useId();
  const popoverId = useId();

  const current = snapshot?.available
    ? snapshot.sessions.find((s) => s.current && s.memoryGb !== null)
    : undefined;
  const shown = current !== undefined && snapshot !== null && snapshot !== undefined;
  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  if (!shown) return null;
  const { machine } = snapshot;
  const free = `${formatMemory(machine.availableGb)} free of ${formatMemory(machine.totalGb)}`;
  const title = machine.low
    ? `This window uses ${formatMemory(current.memoryGb ?? 0)}. Memory is low: ${free}.`
    : `This window uses ${formatMemory(current.memoryGb ?? 0)} \u00b7 click for every window`;

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`memory-chip${machine.low ? " is-low" : ""}`}
        title={title}
        aria-label={title}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        data-open={open || undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <MemoryIcon className="memory-chip-icon" size={12} weight="bold" aria-hidden="true" />
        {formatMemory(current.memoryGb ?? 0)}
      </button>
      {createPortal(
        <FloatingSurface>
          {open && (
            <div
              ref={popoverRef}
              id={popoverId}
              className="pop-panel memory-menu"
              data-side="below"
              role="dialog"
              aria-labelledby={headingId}
              style={style}
            >
              <header className="pop-head">
                <h2 id={headingId} className="pop-title">
                  Memory
                </h2>
                <span className={`pop-count${machine.low ? " memory-low" : ""}`}>{free}</span>
              </header>
              <div
                ref={scrollRef}
                className="pop-scroll pop-body"
                tabIndex={-1}
                data-pop-focus
                onScroll={onScroll}
              >
                <ul className="pop-list">
                  {snapshot.sessions.map((s, index) => (
                    <li
                      key={s.id}
                      className="pop-row pop-item"
                      style={{ "--i": index } as React.CSSProperties}
                      title={s.cwd}
                    >
                      <span className="pop-item-text">
                        <span className="pop-item-main">
                          {s.project}
                          {s.current && <span className="memory-this"> (this window)</span>}
                        </span>
                        <span className="pop-item-meta">{topLine(s)}</span>
                      </span>
                      <span className="memory-amount">{formatMemory(s.memoryGb ?? 0)}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <footer className="pop-foot">
                <span className="pop-note">
                  {machine.low && "Memory is low. "}
                  EZ Coder itself: {formatMemory(snapshot.daemon.memoryGb)}
                </span>
              </footer>
            </div>
          )}
        </FloatingSurface>,
        document.body,
      )}
    </>
  );
}
