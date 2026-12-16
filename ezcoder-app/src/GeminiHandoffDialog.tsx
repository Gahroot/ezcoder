import { useEffect, useState } from "react";
import type { GeminiPreview } from "@prestyj/protocol";
import { Modal } from "./Modal";
import { confirmGemini, geminiFiles, openGemini, previewGemini } from "./gemini-agent";
import { GEMINI_LABEL } from "./gemini-label";
import "./GeminiSubscription.css";

export const GEMINI_ACCESS_NOTICE =
  "Selected files limit only what is sent in the first prompt. Antigravity can access other files or tools as allowed by its own configuration.";

export function GeminiDraft({ draft }: { draft: GeminiPreview }): React.ReactElement {
  return (
    <>
      <h3>Summary</h3>
      <pre className="gemini-excerpt">{draft.summary}</pre>
      {draft.files.length > 0 && <h3>Selected files</h3>}
      {draft.files.map(({ path, text }) => (
        <details key={path} open>
          <summary>{path}</summary>
          <pre className="gemini-excerpt">{text}</pre>
        </details>
      ))}
    </>
  );
}

export function GeminiHandoffDialog({
  linked,
  onClose,
}: {
  linked: boolean;
  onClose: () => void;
}): React.ReactElement {
  const [summary, setSummary] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<Awaited<ReturnType<typeof geminiFiles>>>();
  const [draft, setDraft] = useState<GeminiPreview>();
  const [pending, setPending] = useState<"review" | "open">();
  const [error, setError] = useState("");
  const [searchError, setSearchError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (draft) return;
    let active = true;
    const timer = window.setTimeout(
      () => {
        void geminiFiles(linked ? query : undefined).then(
          (data) => {
            if (!active) return;
            setResult(data);
            setSearchError("");
          },
          (problem: unknown) => {
            if (!active) return;
            setResult(undefined);
            setSearchError(String(problem));
          },
        );
      },
      linked ? 180 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [draft, linked, query, retry]);

  async function review() {
    if (pending || !summary.trim()) return;
    setPending("review");
    setError("");
    try {
      setDraft(await previewGemini(summary, selected));
    } catch (problem) {
      setError(String(problem));
    } finally {
      setPending(undefined);
    }
  }

  async function launch() {
    if (pending) return;
    const cwd = draft?.cwd ?? result?.cwd;
    if (!cwd || (linked && !draft)) return;
    setPending("open");
    setError("");
    try {
      const confirmed = draft ? await confirmGemini(draft) : undefined;
      await openGemini(confirmed?.cwd ?? cwd, confirmed?.launch);
      onClose();
    } catch (problem) {
      setError(String(problem));
      if (linked) setDraft(undefined);
    } finally {
      setPending(undefined);
    }
  }

  const cwd = draft?.cwd ?? result?.cwd;
  return (
    <Modal
      title={linked ? "Continue with Gemini" : GEMINI_LABEL}
      onClose={() => !pending && onClose()}
      className="gemini-review"
    >
      <p>
        This opens a separate coding session with Antigravity. Your current conversation stays open.
      </p>
      <p>
        Working directory:{" "}
        {cwd ? <code>{cwd}</code> : searchError ? "Unavailable" : "Finding checkout…"}
      </p>
      <p>{GEMINI_ACCESS_NOTICE}</p>
      {linked &&
        (draft ? (
          <section aria-label="Reviewed first prompt">
            <p>
              This draft is sent to Google only when you select <strong>Send to Gemini</strong> in
              the new session.
            </p>
            <GeminiDraft draft={draft} />
          </section>
        ) : (
          <fieldset disabled={Boolean(pending)}>
            <label>
              Summary
              <textarea
                className="modal-input"
                rows={5}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                placeholder="Write what Gemini should know or do…"
              />
            </label>
            <label>
              Find files (optional)
              <input
                className="modal-input"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            {selected.length > 0 && (
              <ul aria-label="Selected files">
                {selected.map((file) => (
                  <li key={file}>
                    <button
                      type="button"
                      className="modal-btn"
                      onClick={() => setSelected((previous) => previous.filter((p) => p !== file))}
                    >
                      Remove {file}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="gemini-file-list" aria-label="File results">
              {result?.files.map(({ path }) => (
                <label key={path}>
                  <input
                    type="checkbox"
                    checked={selected.includes(path)}
                    disabled={selected.length >= 5 && !selected.includes(path)}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [...selected, path]
                          : selected.filter((p) => p !== path),
                      )
                    }
                  />
                  {path}
                </label>
              ))}
            </div>
            <small>{selected.length} of 5 files selected</small>
          </fieldset>
        ))}
      {searchError && !draft && (
        <p role="alert">
          {searchError}{" "}
          <button
            type="button"
            className="modal-btn"
            onClick={() => setRetry((value) => value + 1)}
          >
            Retry checkout
          </button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="modal-btn" disabled={Boolean(pending)} onClick={onClose}>
          Cancel
        </button>
        {draft && (
          <button
            type="button"
            className="modal-btn"
            disabled={Boolean(pending)}
            onClick={() => {
              setDraft(undefined);
              setError("");
            }}
          >
            Edit summary and files
          </button>
        )}
        {linked && !draft ? (
          <button
            type="button"
            className="modal-btn primary"
            disabled={Boolean(pending) || !summary.trim() || !result}
            onClick={() => void review()}
          >
            Review first prompt
          </button>
        ) : (
          <button
            type="button"
            className="modal-btn primary"
            disabled={Boolean(pending) || !cwd}
            onClick={() => void launch()}
          >
            Confirm and open session
          </button>
        )}
      </div>
    </Modal>
  );
}
