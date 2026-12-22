import { useState } from "react";
import type { PlayAutoApprove as AutoApprove } from "./agent";
import { APPROVALS } from "./PlayApprovalToggles";
import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { ModalDismissButton } from "./modal-embed";
import { FormActions, Pill, SetNote } from "./settings-ui";
import { folderName } from "./PlayDialogs";

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What a project's switch never lets through, in the words the dialog and the tab use. */
export const ALWAYS_ASKS: readonly string[] = [
  "Payments and purchases",
  "Logins, API keys and other credentials",
  "Deleting data: files outside the project (temp files aside), git reset --hard, dropping tables, deleting repos or releases",
  "A step you already said no to in that job",
];

/**
 * One switch per project: on, its coders take every step the Ask list covers,
 * and skip plan review, without asking. Turning one on needs the dialog's
 * explicit yes; turning it off is one press.
 */
export function PlayAutoApproveList({
  channelName,
  folders,
  autoApprove,
  disabled = false,
  onChange,
}: {
  readonly channelName: string;
  readonly folders: readonly string[];
  readonly autoApprove: Readonly<Record<string, AutoApprove>>;
  readonly disabled?: boolean;
  readonly onChange: (folder: string, on: boolean) => Promise<void>;
}): React.ReactElement {
  const [asking, setAsking] = useState<string | null>(null);
  if (folders.length === 0) {
    return <p className="play-pane-note">Add a project to choose how its coder asks.</p>;
  }
  return (
    <div role="group" aria-label={`Auto-approve in #${channelName}`}>
      <ul className="pp-list" aria-label="Auto-approve by project">
        {folders.map((folder) => {
          const name = folderName(folder);
          const on = Boolean(autoApprove[folder]);
          return (
            <li key={folder} className="pp-row" data-auto={on ? "" : undefined}>
              <div className="pp-main">
                <span className="pp-lead">
                  <Icon name={on ? "check" : "folder"} />
                  <span className="pp-text">
                    <b className="trunc" title={folder}>
                      {name}
                    </b>
                    <span className="trunc">
                      {on
                        ? "Goes ahead without asking, except the steps below"
                        : "Asks as set below"}
                    </span>
                  </span>
                </span>
                <span className="pw-keys">
                  <button
                    type="button"
                    className="key pw-key"
                    role="switch"
                    aria-checked={on}
                    aria-label={`Auto-approve ${name}`}
                    title={
                      on
                        ? `Turn off: ${name}'s coder asks again as the Ask list says`
                        : `Let ${name}'s coder go ahead without asking`
                    }
                    disabled={disabled}
                    onClick={() =>
                      on ? void onChange(folder, false).catch(() => {}) : setAsking(folder)
                    }
                  >
                    Auto
                    <span className="key-switch" aria-hidden="true" />
                  </button>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {asking && (
        <PlayAutoApproveModal
          project={asking}
          channelName={channelName}
          onConfirm={() => onChange(asking, true)}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}

/** The informed yes: what goes ahead, what always asks, and how to undo it. */
export function PlayAutoApproveModal({
  project,
  channelName,
  onConfirm,
  onClose,
}: {
  readonly project: string;
  readonly channelName: string;
  readonly onConfirm: () => Promise<void>;
  readonly onClose: () => void;
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = folderName(project);
  const confirm = (): void => {
    setBusy(true);
    setError(null);
    onConfirm()
      .then(onClose)
      .catch((e: unknown) => {
        setError(reason(e));
        setBusy(false);
      });
  };
  return (
    <Modal title={`Auto-approve ${name}?`} onClose={onClose}>
      <div className="pa-consent">
        <SetNote>
          {name}&rsquo;s coder in #{channelName} will go ahead without asking you, in this job and
          every later one, until you turn it off:
        </SetNote>
        <ul aria-label="Goes ahead without asking">
          {APPROVALS.map((a) => (
            <li key={a.kind}>
              <b>{a.label}</b> ({a.detail})
            </li>
          ))}
          <li>
            <b>Plan review</b> (its plans go ahead without you reading them)
          </li>
        </ul>
        <SetNote>Still asks you, even when on:</SetNote>
        <ul aria-label="Always asks">
          {ALWAYS_ASKS.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
        <SetNote>
          EZ Coder&rsquo;s own safety checks still apply. Requests already waiting for you keep
          waiting. Other projects don&rsquo;t change, and turning it off brings back your Ask
          choices as they are now.
        </SetNote>
      </div>
      {error && <SetNote tone="bad">{error}</SetNote>}
      <FormActions>
        <ModalDismissButton onClick={onClose}>Cancel</ModalDismissButton>
        <Pill primary disabled={busy} onClick={confirm}>
          {busy ? "Saving…" : `Auto-approve ${name}`}
        </Pill>
      </FormActions>
    </Modal>
  );
}
