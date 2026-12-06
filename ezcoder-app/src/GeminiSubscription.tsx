import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpIcon, SquareIcon } from "@phosphor-icons/react";
import type { GeminiAcpUpdate, GeminiState } from "@prestyj/protocol";
import { reportWindowSession, restoreTarget, retryWindowSession, waitForReady } from "./agent";
import {
  geminiActions,
  listenGeminiState,
  openGeminiSource,
  readGeminiState,
} from "./gemini-agent";
import { GeminiDraft } from "./GeminiHandoffDialog";
import { GEMINI_LABEL } from "./gemini-label";
import { Markdown } from "./Markdown";
import { TranscriptRow } from "./TranscriptRow";
import { autosizeComposer } from "./composer-autosize";
import { WorkingBeam } from "./WorkingBeam";

export function GeminiWindow({
  children,
  onReady,
}: {
  children: ReactNode;
  onReady?: () => void;
}): React.ReactElement | null {
  const [kind, setKind] = useState<"local" | "gemini">();
  useEffect(() => {
    let active = true;
    void restoreTarget().then((target) => {
      if (active) setKind(target?.target?.kind === "gemini-subscription" ? "gemini" : "local");
    });
    return () => {
      active = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (kind === "gemini") onReady?.();
  }, [kind, onReady]);
  if (!kind) return null;
  return kind === "gemini" ? <GeminiSubscription /> : <>{children}</>;
}

const visible = { visible: true };
const noEntrance = () => false;

function ToolRow({ tool }: { tool: Extract<GeminiAcpUpdate, { type: "tool" }> }) {
  return (
    <section className="gemini-tool" aria-label={tool.title ?? "Tool update"}>
      <strong>{tool.title ?? "Tool update"}</strong>
      {tool.status && <span> · {tool.status}</span>}
      {tool.diffs?.map(({ path, oldText, newText }, i) => (
        <details key={`${i}:${path}`} open>
          <summary>{path}</summary>
          {oldText !== undefined && (
            <>
              <h4>Before</h4>
              <pre className="gemini-excerpt gemini-before">{oldText}</pre>
            </>
          )}
          <h4>After</h4>
          <pre className="gemini-excerpt gemini-after">{newText}</pre>
        </details>
      ))}
    </section>
  );
}

export function GeminiSubscription(): React.ReactElement {
  const [state, setState] = useState<GeminiState>();
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [bootError, setBootError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const transcript = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    let received = 0;
    void (async () => {
      const off = await listenGeminiState((next) => {
        if (!active) return;
        received++;
        setBootError("");
        setState(next);
      });
      if (!active) return off();
      unsubscribe = off;
      await waitForReady();
      const before = received;
      const next = await readGeminiState();
      if (active && received === before) setState(next);
    })().catch((problem: unknown) => {
      if (active && !received) setBootError(String(problem));
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [attempt]);

  const ready = state?.status === "ready";
  const busy = Boolean(state?.busy);
  const cwd = state?.cwd;
  useEffect(() => {
    if (!cwd) return;
    void reportWindowSession({
      mode: "code",
      cwd,
      sessionPath: null,
      title: GEMINI_LABEL,
      status: busy ? "run" : "idle",
      open: true,
    });
  }, [busy, cwd]);
  useLayoutEffect(() => {
    if (follow.current && transcript.current)
      transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [state]);

  useLayoutEffect(() => {
    autosizeComposer(composerInput.current, transcript.current, follow.current);
  }, [input]);

  async function run(task: () => Promise<unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      await task();
    } catch (problem) {
      setError(String(problem));
    } finally {
      setPending(false);
      inFlight.current = false;
    }
  }

  function send() {
    const text = input.trim();
    if (!text || !ready || busy || state?.draft) return;
    follow.current = true;
    void run(async () => {
      await geminiActions.send(text);
      setInput((current) => (current.trim() === text ? "" : current));
    });
  }

  const auth = state?.status === "auth_required" || state?.status === "login_failed";
  return (
    <main className="app gemini-session">
      <header className="gemini-header" data-tauri-drag-region>
        <strong>{GEMINI_LABEL}</strong>
        {cwd && <code title={cwd}>{cwd}</code>}
        {state?.source && (
          <button
            type="button"
            className="modal-btn"
            onClick={() => {
              if (state.source) void run(() => openGeminiSource(state.source!));
            }}
          >
            Open source conversation
          </button>
        )}
      </header>
      <div className="transcript-frame gemini-content">
        <div
          ref={transcript}
          className="transcript gemini-scroll"
          aria-label="Gemini conversation"
          onScroll={(event) => {
            const el = event.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
          }}
        >
          {state?.transcript.map((entry, id) => {
            if (entry.type === "tool") return <ToolRow key={id} tool={entry} />;
            if (entry.type === "thought")
              return (
                <details className="gemini-tool" key={id}>
                  <summary>Thinking</summary>
                  <Markdown>{entry.text}</Markdown>
                </details>
              );
            return (
              <TranscriptRow
                key={id}
                item={{ kind: entry.type === "user" ? "user" : "assistant", id, text: entry.text }}
                view={visible}
                consumeEntrance={noEntrance}
              />
            );
          })}
          {(!state || state.status === "connecting") && !bootError && (
            <p role="status">
              {state?.signingIn ? "Waiting for Google sign-in…" : "Connecting to Antigravity…"}
            </p>
          )}
          {state?.message && <p role="status">{state.message}</p>}
          {state?.status === "unavailable" && (
            <p>
              Install Antigravity and ensure <code>agy</code> is on your PATH, then reconnect.
            </p>
          )}
          {state?.status === "incompatible" && (
            <p>Update Antigravity to a version that supports ACP, then reconnect.</p>
          )}
          {(auth || state?.signingIn) && (
            <div className="gemini-actions">
              {auth && (
                <button
                  className="modal-btn primary"
                  disabled={pending}
                  onClick={() => void run(geminiActions.signIn)}
                >
                  Sign in with Google
                </button>
              )}
              <button
                className="modal-btn"
                disabled={pending}
                onClick={() => void run(geminiActions.dismiss)}
              >
                Dismiss sign-in
              </button>
            </div>
          )}
          {state && !ready && state.status !== "connecting" && (
            <button
              className="modal-btn"
              disabled={pending}
              onClick={() => void run(geminiActions.reconnect)}
            >
              Reconnect
            </button>
          )}
          {bootError && (
            <p role="alert">
              {bootError}{" "}
              <button
                className="modal-btn"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    await retryWindowSession();
                    setBootError("");
                    setAttempt((n) => n + 1);
                  })
                }
              >
                Retry connection
              </button>
            </p>
          )}
          {state?.draft && (
            <section className="gemini-tool" aria-label="Reviewed first prompt">
              <h2>Reviewed first prompt</h2>
              <GeminiDraft draft={state.draft} />
              <button
                type="button"
                className="modal-btn primary"
                disabled={!ready || pending || busy}
                onClick={() => void run(geminiActions.sendDraft)}
              >
                Send to Gemini
              </button>
            </section>
          )}
          {state?.permission && (
            <section className="gemini-tool" role="group" aria-label="Gemini permission request">
              <h2>{state.permission.title}</h2>
              {state.permission.details && (
                <pre className="gemini-excerpt">{state.permission.details}</pre>
              )}
              <div className="gemini-actions">
                {state.permission.options
                  .filter(({ kind }) => kind === "allow_once")
                  .map(({ id, name }) => (
                    <button
                      className="modal-btn"
                      disabled={pending}
                      key={id}
                      onClick={() => {
                        if (state.permission)
                          void run(() => geminiActions.permission(state.permission!.id, id));
                      }}
                    >
                      {name}
                    </button>
                  ))}
                <button
                  className="modal-btn"
                  disabled={pending}
                  onClick={() => {
                    if (state.permission)
                      void run(() =>
                        geminiActions.permission(
                          state.permission!.id,
                          state.permission!.options.find(({ kind }) => kind === "reject_once")?.id,
                        ),
                      );
                  }}
                >
                  Deny
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
      <footer className="gemini-composer">
        {error && <p role="alert">{error}</p>}
        <form
          className="inputwrap"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <div className="inputrow">
            <div className="input-stack">
              <textarea
                ref={composerInput}
                className="input"
                aria-label="Message Gemini"
                placeholder="Message Gemini…"
                rows={1}
                value={input}
                disabled={!ready || !!state?.draft}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    send();
                  }
                  if (event.key === "Escape" && busy) void run(geminiActions.stop);
                }}
              />
            </div>
            <div className="inputactions-trailing">
              <WorkingBeam active={busy} size="sm" />
              {busy ? (
                <button
                  className="icon-circle icon-circle-primary"
                  type="button"
                  aria-label="Stop Gemini"
                  disabled={pending}
                  onClick={() => void run(geminiActions.stop)}
                >
                  <SquareIcon />
                </button>
              ) : (
                <button
                  className="icon-circle icon-circle-primary"
                  type="submit"
                  aria-label="Send message"
                  disabled={!ready || pending || !!state?.draft || !input.trim()}
                >
                  <ArrowUpIcon />
                </button>
              )}
            </div>
          </div>
        </form>
        <div className="gemini-actions">
          {state?.config.map(
            ({ id, name, currentValue, options }) =>
              options.length > 0 && (
                <label key={id}>
                  {name}{" "}
                  <select
                    value={currentValue}
                    disabled={!ready || busy || pending}
                    onChange={(event) => {
                      const value = event.target.value;
                      void run(() => geminiActions.configure(id, value));
                    }}
                  >
                    {options.map(({ name, value }) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              ),
          )}
        </div>
      </footer>
    </main>
  );
}
