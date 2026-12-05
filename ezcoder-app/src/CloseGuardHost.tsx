import { useEffect, useState } from "react";
import { ackCloseGuard, answerCloseGuard, onCloseGuard, type CloseGuardPrompt } from "./agent";
import { Modal } from "./Modal";

/** Native close and menu-quit prompts for Classic, with a native fallback when it can't ack. */
export function CloseGuardHost(): React.ReactElement | null {
  const [prompt, setPrompt] = useState<CloseGuardPrompt | null>(null);

  useEffect(() => {
    let alive = true;
    const listening = onCloseGuard((next) => {
      if (!alive) return;
      void ackCloseGuard(next.id).then((show) => {
        if (alive && show) setPrompt(next);
      });
    }).catch(() => undefined); // Unacknowledged prompts fall back to a native dialog.
    return () => {
      alive = false;
      void listening.then((unlisten) => unlisten?.());
    };
  }, []);

  if (!prompt) return null;
  const quit = prompt.kind === "quit";
  const message = !quit
    ? "This window's agent is still working. Closing it stops the agent."
    : prompt.count === 1
      ? "An agent is still working. Quitting stops it."
      : `${prompt.count} agents are still working. Quitting stops them.`;
  const answer = (confirm: boolean): void => {
    setPrompt(null);
    void answerCloseGuard(prompt.id, confirm);
  };
  return (
    <Modal
      title={quit ? "Quit EZ Coder?" : "Close this window?"}
      onClose={() => answer(false)}
      animateDismiss={false}
    >
      <p>{message}</p>
      {prompt.titles.length > 0 && (
        <ul aria-label="Still working">
          {prompt.titles.slice(0, 4).map((title, i) => (
            <li key={i}>{title}</li>
          ))}
          {prompt.titles.length > 4 && <li>and {prompt.titles.length - 4} more</li>}
        </ul>
      )}
      <div className="modal-actions">
        <button
          type="button"
          className="modal-btn"
          data-modal-initial-focus
          onClick={() => answer(false)}
        >
          Cancel
        </button>
        <button type="button" className="modal-btn primary" onClick={() => answer(true)}>
          {quit ? "Quit" : "Close window"}
        </button>
      </div>
    </Modal>
  );
}
