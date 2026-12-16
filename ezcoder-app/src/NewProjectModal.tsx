import { useState } from "react";
import { theme } from "./theme";
import { Modal } from "./Modal";
import { ModalDismissButton } from "./modal-embed";
import { createProject, selectProject } from "./agent";

interface Props {
  /** Where new projects are created — shown so the user knows the destination. */
  projectsRoot: string;
  onClose: () => void;
  /** Called after the project is created + this window re-pointed at it. */
  onCreated: (cwd: string) => void;
}

/** Normalize freeform input toward a valid folder name (lowercase, dashes). */
function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function NewProjectModal({ projectsRoot, onClose, onCreated }: Props): React.ReactElement {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [createdPath, setCreatedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const slug = slugify(name);
  const canOpen = !busy && (createdPath !== null || slug.length > 0);

  async function open(): Promise<void> {
    if (!canOpen) return;
    setBusy(true);
    setError(null);
    try {
      // Folder creation has already committed once it returns a path. Retrying
      // the agent open must never recalculate that path or recreate the folder.
      const cwd = createdPath ?? (await createProject(slug));
      setCreatedPath(cwd);
      await selectProject(cwd);
      onCreated(cwd);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New project"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <input
        className="modal-input"
        style={{ color: theme.text, background: theme.inputBackground }}
        value={name}
        disabled={busy || createdPath !== null}
        placeholder="my-project"
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void open();
        }}
      />
      <div className="modal-hint" style={{ color: theme.textDim }}>
        {createdPath ? "Created " : "Creates "}
        <span style={{ color: theme.textMuted }}>
          {createdPath ?? `${projectsRoot}/${slug || "\u2026"}`}
        </span>
      </div>
      {error && (
        <div className="modal-error" role="alert" style={{ color: theme.error }}>
          {createdPath ? `The folder was created, but the agent couldn’t open it: ${error}` : error}
        </div>
      )}
      <div className="modal-actions">
        <ModalDismissButton onClick={onClose} disabled={busy}>
          {createdPath ? "Close" : "Cancel"}
        </ModalDismissButton>
        <button className="modal-btn primary" disabled={!canOpen} onClick={() => void open()}>
          {createdPath ? (busy ? "Opening…" : "Retry open") : busy ? "Creating…" : "Create"}
        </button>
      </div>
    </Modal>
  );
}
