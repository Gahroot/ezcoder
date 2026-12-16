import { useCallback, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { getState, type SidecarEvent } from "./agent";
import type { Item } from "./App";
import { readChatError } from "./chat-error";
import { filledReply, type LiveTextStore } from "./live-text";

/**
 * Nolan Grout (mentor agent) client state + event handling, extracted from App.tsx.
 *
 * Nolan runs as a second, read-only agent alongside the EZ Coder build session, so
 * his activity is fully independent: his own running flag, token count, and
 * thinking timer (mirroring the build session's so his activity bar reads the
 * same), plus his own streaming bubble in the shared transcript. All of it is
 * driven by the `nolan_*` family of SSE events, which `handleNolanEvent` consumes.
 *
 * The hook owns no transcript array of its own — it appends/updates Nolan bubbles
 * through the App's `setItems` (so Nolan's messages interleave with the build
 * transcript) and mints ids with the App's shared `nextId` (so ids stay globally
 * unique). Only the `Item` type is imported, type-only, so there's no runtime
 * import cycle with App.
 */
export interface NolanMentor {
  /** True while Nolan is mid-run (drives his activity bar's visibility). */
  nolanRunning: boolean;
  /** Accumulated output tokens for Nolan's current run. */
  nolanTokens: number;
  /** Timestamp (ms) Nolan's run began, or null when idle. */
  nolanRunStartTs: number | null;
  /** True while Nolan is actively emitting reasoning/thinking. */
  nolanIsThinking: boolean;
  /** Timestamp (ms) Nolan's current thinking span began, or null. */
  nolanThinkingStartTs: number | null;
  /** Completed thinking time (ms) from earlier spans in this run. */
  nolanThinkingAccumMs: number;
  /**
   * Handle one `nolan_*` SSE event. Returns true when the event belonged to Nolan
   * and was consumed, so the caller can early-return; false for anything else.
   */
  handleNolanEvent: (e: SidecarEvent) => boolean;
}

export function useNolanMentor(opts: {
  setItems: Dispatch<SetStateAction<Item[]>>;
  nextId: () => number;
  /** Where Nolan's streaming reply grows until it ends (live-text.ts). */
  liveText: LiveTextStore;
}): NolanMentor {
  const { setItems, nextId, liveText } = opts;

  const [nolanRunning, setNolanRunning] = useState(false);
  // Nolan's own activity metrics, mirroring the build session's so Nolan's activity
  // bar shows the SAME elapsed/tokens/thinking readout (just tinted to Nolan).
  const [nolanTokens, setNolanTokens] = useState(0);
  const [nolanRunStartTs, setNolanRunStartTs] = useState<number | null>(null);
  const [nolanIsThinking, setNolanIsThinking] = useState(false);
  const [nolanThinkingStartTs, setNolanThinkingStartTs] = useState<number | null>(null);
  const [nolanThinkingAccumMs, setNolanThinkingAccumMs] = useState(0);
  const nolanTokensRef = useRef(0);
  const nolanThinkingStartRef = useRef<number | null>(null);
  const nolanThinkingAccumRef = useRef(0);
  // Id of the active Nolan streaming bubble (null when Nolan isn't streaming).
  const nolanStreamingIdRef = useRef<number | null>(null);

  // Nolan's streaming bubble, kept independent of EZ Coder's path. The first
  // delta adds the bubble to `items`; later deltas grow it in the live-text
  // store, which re-renders only his row instead of the whole App per token.
  const appendNolan = useCallback(
    (text: string) => {
      const current = nolanStreamingIdRef.current;
      if (current === null) {
        const id = nextId();
        nolanStreamingIdRef.current = id;
        liveText.begin(id, text);
        setItems((prev) => [...prev, { kind: "nolan", id, text }]);
      } else {
        liveText.append(current, text);
      }
    },
    [liveText, setItems, nextId],
  );

  // Where Nolan's reply stands, in the sidecar's count and in this window's text.
  // They part when the window missed some of it (joined mid-reply, or its
  // stream dropped); the sidecar's copy fills the gap.
  const nolanReplyEndRef = useRef(0);
  const nolanReplyLenRef = useRef(0);
  const fillNolanGap = useCallback(
    (id: number, appAt: number, offset: number, chunk: string) => {
      void getState().then(
        (st) => {
          const sofar = typeof st.nolanStreamingReply === "string" ? st.nolanStreamingReply : "";
          const fill = (text: string): string | null =>
            filledReply(text, appAt, sofar, offset, chunk);
          let filled = false;
          const live = liveText.update(id, (text) => {
            const next = fill(text);
            filled = next !== null;
            return next ?? text;
          });
          if (!live) {
            setItems((prev) =>
              prev.map((it) =>
                it.kind === "nolan" && it.id === id
                  ? { ...it, text: fill(it.text) ?? it.text }
                  : it,
              ),
            );
          } else if (filled && nolanStreamingIdRef.current === id) {
            nolanReplyLenRef.current += offset - appAt;
          }
        },
        () => undefined,
      );
    },
    [liveText, setItems],
  );

  // Ends the CURRENT Nolan streaming bubble (also called mid-turn on tool calls to
  // break the bubble so post-tool text starts a fresh paragraph), writing its
  // final text into `items` once.
  const endNolanStreaming = useCallback(() => {
    const current = nolanStreamingIdRef.current;
    nolanStreamingIdRef.current = null;
    if (current === null) return;
    const final = liveText.get(current);
    if (final !== undefined) {
      setItems((prev) =>
        prev.map((it) => (it.kind === "nolan" && it.id === current ? { ...it, text: final } : it)),
      );
    }
    liveText.release(current);
  }, [liveText, setItems]);

  // Close Nolan's open thinking span (if any), folding its duration into the
  // accumulator. Mirrors the build's finalizeThinking. Called when text or a
  // tool begins, or the run ends, so the thinking timer doesn't over-count.
  const finalizeNolanThinking = useCallback(() => {
    if (nolanThinkingStartRef.current !== null) {
      nolanThinkingAccumRef.current += Date.now() - nolanThinkingStartRef.current;
      nolanThinkingStartRef.current = null;
      setNolanThinkingAccumMs(nolanThinkingAccumRef.current);
      setNolanThinkingStartTs(null);
    }
    setNolanIsThinking(false);
  }, []);

  const handleNolanEvent = useCallback(
    (e: SidecarEvent): boolean => {
      const d = e.data as Record<string, unknown>;
      switch (e.type) {
        // ── Nolan Grout (mentor agent) ──────────────────────────────
        // Separate event family so Nolan's reply renders in its own magenta
        // bubble and never touches EZ Coder's streaming bubble / tool feed.
        // Opening or reconnecting to a session: Nolan's state is that session's.
        // Not consumed: the rest of the app reads `ready` too.
        case "ready":
          if (d.nolanRunning === true) {
            setNolanRunning(true);
            setNolanRunStartTs((start) => start ?? Date.now());
          } else {
            setNolanRunning(false);
            endNolanStreaming();
            finalizeNolanThinking();
            setNolanRunStartTs(null);
          }
          return false;
        case "nolan_run_start":
          setNolanRunning(true);
          endNolanStreaming();
          // Reset Nolan's activity metrics for this run (mirrors the build run_start).
          nolanTokensRef.current = 0;
          nolanThinkingStartRef.current = null;
          nolanThinkingAccumRef.current = 0;
          setNolanTokens(0);
          setNolanRunStartTs(Date.now());
          setNolanIsThinking(false);
          setNolanThinkingStartTs(null);
          setNolanThinkingAccumMs(0);
          return true;
        case "nolan_text_delta":
          // First visible output ends any thinking span (mirrors finalizeThinking).
          finalizeNolanThinking();
          {
            const chunk = String(d.text ?? "");
            const offset = typeof d.offset === "number" ? d.offset : null;
            if (nolanStreamingIdRef.current === null) {
              nolanReplyEndRef.current = 0;
              nolanReplyLenRef.current = 0;
            }
            const appAt = nolanReplyLenRef.current;
            const missed = offset !== null && chunk !== "" && offset > nolanReplyEndRef.current;
            appendNolan(chunk);
            nolanReplyLenRef.current += chunk.length;
            if (offset !== null) nolanReplyEndRef.current = offset + chunk.length;
            const bubble = nolanStreamingIdRef.current;
            if (missed && bubble !== null) fillNolanGap(bubble, appAt, offset, chunk);
          }
          return true;
        case "nolan_thinking_delta":
          if (nolanThinkingStartRef.current === null) {
            const now = Date.now();
            nolanThinkingStartRef.current = now;
            setNolanThinkingStartTs(now);
            setNolanIsThinking(true);
          }
          return true;
        // A tool runs mid-turn: end Nolan's current bubble so text streamed AFTER
        // the tool starts a fresh paragraph instead of gluing onto the pre-tool
        // text ("...work.Local tools..."). Mirrors the build session's
        // tool_call_start / server_tool_call handling. Covers both client tools
        // (read/grep/steroids) and Anthropic's native server web_search.
        case "nolan_tool_call_start":
        case "nolan_server_tool_call":
          // Close any open thinking span (mirrors the build's finalizeThinking on
          // tool_call_start) so the timer doesn't keep counting while a tool runs.
          finalizeNolanThinking();
          endNolanStreaming();
          return true;
        case "nolan_turn_end": {
          const usage = d.usage as { outputTokens?: number } | undefined;
          if (usage && typeof usage.outputTokens === "number") {
            nolanTokensRef.current += usage.outputTokens;
            setNolanTokens(nolanTokensRef.current);
          }
          return true;
        }
        case "nolan_run_end":
          setNolanRunning(false);
          endNolanStreaming();
          // Close any open thinking span so the final readout is accurate.
          finalizeNolanThinking();
          setNolanRunStartTs(null);
          return true;
        case "nolan_error": {
          setNolanRunning(false);
          endNolanStreaming();
          setNolanIsThinking(false);
          setNolanRunStartTs(null);
          setItems((prev) => [
            ...prev,
            { kind: "error", id: nextId(), ...readChatError(d, "nolan_error") },
          ]);
          return true;
        }
        // nolan_tool_call_update / nolan_tool_call_end carry Nolan's read-only tool
        // activity; the activity bar (nolanRunning) is the indicator, so they need
        // no transcript row. (nolan_tool_call_start IS handled above to break the
        // streaming bubble around mid-turn tool calls.) Consume them so the
        // caller doesn't fall through to the build-event switch.
        case "nolan_tool_call_update":
        case "nolan_tool_call_end":
          return true;
        default:
          return false;
      }
    },
    [appendNolan, endNolanStreaming, finalizeNolanThinking, fillNolanGap, setItems, nextId],
  );

  return {
    nolanRunning,
    nolanTokens,
    nolanRunStartTs,
    nolanIsThinking,
    nolanThinkingStartTs,
    nolanThinkingAccumMs,
    handleNolanEvent,
  };
}
