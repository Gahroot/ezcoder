import { useRef, useState } from "react";
import { XIcon } from "@phosphor-icons/react";
import { theme } from "./theme";
import { Modal } from "./Modal";
import type { ProjectTask } from "./agent";

/**
 * Task list modal. Mirrors the CLI's task pane: shows every project task with
 * its status, lets the user add tasks, edit a task's title/prompt, cycle its
 * status, run one task (fresh session, end-to-end) or run all pending tasks
 * sequentially, and delete tasks. The agent loop streams progress back into the
 * transcript — this modal just kicks things off and reflects the live status
 * updates pushed via the `tasks_list` SSE event.
 */
interface Props {
  tasks: readonly ProjectTask[];
  /** True while the agent is running (task or chat) — disables run actions. */
  running: boolean;
  /** True while the list is being (re)fetched from the sidecar. */
  loading?: boolean;
  /** True when the last fetch failed (sidecar not ready / errored). */
  error?: boolean;
  /** Retry a failed/empty load. */
  onRetry?: () => void;
  onAdd: (title: string, prompt: string, requestId: string) => Promise<void>;
  onUpdate: (
    id: string,
    patch: { status?: ProjectTask["status"]; title?: string; prompt?: string },
  ) => void;
  onRun: (id: string) => void;
  onRunAll: () => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

const STATUS_STYLE: Record<ProjectTask["status"], { label: string; color: string; glyph: string }> =
  {
    pending: { label: "pending", color: theme.textMuted, glyph: "\u25CB" },
    "in-progress": { label: "running", color: theme.warning, glyph: "\u23FA" },
    done: { label: "done", color: theme.success, glyph: "\u2713" },
  };

// Clicking a task's status cycles it through this order.
const STATUS_CYCLE: ProjectTask["status"][] = ["pending", "in-progress", "done"];

function nextStatus(status: ProjectTask["status"]): ProjectTask["status"] {
  const i = STATUS_CYCLE.indexOf(status);
  return STATUS_CYCLE[(i + 1) % STATUS_CYCLE.length];
}

export function TasksModal({
  tasks,
  running,
  loading = false,
  error = false,
  onRetry,
  onAdd,
  onUpdate,
  onRun,
  onRunAll,
  onDelete,
  onClose,
}: Props): React.ReactElement {
  const pending = tasks.filter((t) => t.status === "pending");
  const hasPending = pending.length > 0;
  const isEmpty = tasks.length === 0;

  const [answerId, setAnswerId] = useState<string | null>(null);
  const selected = tasks.find((task) => task.id === answerId);
  const [adding, setAdding] = useState(false);
  const [addTitle, setAddTitle] = useState("");
  const [addPrompt, setAddPrompt] = useState("");
  const [addPending, setAddPending] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const addRequest = useRef<{ id: string; title: string; prompt: string } | null>(null);
  const addInFlight = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editPrompt, setEditPrompt] = useState("");

  async function submitAdd(): Promise<void> {
    const title = addTitle.trim();
    if (!title || addInFlight.current) return;
    const prompt = addPrompt.trim() || title;
    const last = addRequest.current;
    const id = last?.title === title && last.prompt === prompt ? last.id : crypto.randomUUID();
    addRequest.current = { id, title, prompt };
    addInFlight.current = true;
    setAddPending(true);
    setAddError(null);
    try {
      await onAdd(title, prompt, id);
      addRequest.current = null;
      setAddTitle("");
      setAddPrompt("");
      setAdding(false);
    } catch (error) {
      setAddError(error instanceof Error ? error.message : String(error));
    } finally {
      addInFlight.current = false;
      setAddPending(false);
    }
  }

  function startEdit(task: ProjectTask): void {
    setEditingId(task.id);
    setEditTitle(task.title);
    setEditPrompt(task.prompt);
  }

  function submitEdit(): void {
    if (!editingId) return;
    const title = editTitle.trim();
    onUpdate(editingId, {
      ...(title ? { title } : {}),
      prompt: editPrompt.trim() || title || editPrompt,
    });
    setEditingId(null);
  }

  if (selected?.result) {
    return (
      <Modal title={selected.title} onClose={() => setAnswerId(null)}>
        <div style={{ whiteSpace: "pre-wrap", overflow: "auto" }}>
          {selected.result.answer || "No answer was produced."}
        </div>
        <button className="btn btn-sm btn-ghost" onClick={() => setAnswerId(null)}>
          Back to tasks
        </button>
      </Modal>
    );
  }

  return (
    <Modal
      title="Tasks"
      onClose={() => {
        if (!addInFlight.current) onClose();
      }}
    >
      {isEmpty && loading ? (
        <div className="tasks-empty" style={{ color: theme.textMuted }}>
          Loading tasks…
        </div>
      ) : isEmpty && error ? (
        <div className="tasks-empty" style={{ color: theme.textMuted }}>
          Couldn’t load tasks (the agent may still be starting).
          {onRetry && (
            <>
              {" "}
              <button className="btn btn-sm btn-ghost" onClick={onRetry}>
                Retry
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          {isEmpty ? (
            <div className="tasks-empty" style={{ color: theme.textMuted }}>
              No tasks yet. Add one below, then run them here.
            </div>
          ) : (
            <div className="tasks-list">
              {tasks.map((task) => {
                const status = STATUS_STYLE[task.status];
                const isDone = task.status === "done";
                if (editingId === task.id) {
                  return (
                    <div className="tasks-edit" key={task.id}>
                      <input
                        className="tasks-input"
                        value={editTitle}
                        placeholder="Task title"
                        autoFocus
                        onChange={(e) => setEditTitle(e.target.value)}
                      />
                      <textarea
                        className="tasks-textarea"
                        value={editPrompt}
                        placeholder="Prompt sent to the agent (defaults to the title)"
                        rows={3}
                        onChange={(e) => setEditPrompt(e.target.value)}
                      />
                      <div className="tasks-edit-actions">
                        <button className="btn btn-sm btn-primary" onClick={submitEdit}>
                          Save
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setEditingId(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  );
                }
                return (
                  <div className="tasks-item" key={task.id}>
                    <button
                      className="tasks-dot"
                      style={{ color: status.color, cursor: "pointer" }}
                      title={`Status: ${status.label} — click to cycle`}
                      onClick={() => onUpdate(task.id, { status: nextStatus(task.status) })}
                    >
                      {status.glyph}
                    </button>
                    <span
                      className="tasks-title"
                      style={{ color: isDone ? theme.textMuted : theme.text }}
                      title={task.prompt}
                    >
                      {task.title}
                    </span>
                    <span className="tasks-status" style={{ color: status.color }}>
                      {task.result?.outcome ?? status.label}
                    </span>
                    {task.result?.answer && (
                      <button className="btn btn-sm btn-ghost" onClick={() => setAnswerId(task.id)}>
                        View answer
                      </button>
                    )}
                    <button
                      className="btn btn-sm btn-ghost tasks-edit-one"
                      title="Edit title / prompt"
                      onClick={() => startEdit(task)}
                    >
                      Edit
                    </button>
                    {!isDone && (
                      <button
                        className="btn btn-sm btn-ghost tasks-run-one"
                        disabled={running}
                        title="Run this task in a fresh session"
                        onClick={() => onRun(task.id)}
                      >
                        Run
                      </button>
                    )}
                    <button
                      className="tasks-delete"
                      style={{ color: theme.textDim }}
                      title="Delete task"
                      onClick={() => onDelete(task.id)}
                    >
                      <XIcon size={12} weight="bold" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {adding ? (
        <div className="tasks-edit tasks-add">
          <input
            className="tasks-input"
            value={addTitle}
            disabled={addPending}
            placeholder="Task title"
            autoFocus
            onChange={(e) => setAddTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submitAdd();
            }}
          />
          <textarea
            className="tasks-textarea"
            value={addPrompt}
            disabled={addPending}
            placeholder="Prompt sent to the agent (defaults to the title)"
            rows={3}
            onChange={(e) => setAddPrompt(e.target.value)}
          />
          {addError !== null && (
            <div className="modal-error" role="alert">
              Couldn't confirm the task was added: {addError} Your draft is still here.
            </div>
          )}
          <div className="tasks-edit-actions">
            <button
              className="btn btn-sm btn-primary"
              disabled={!addTitle.trim() || addPending}
              onClick={() => void submitAdd()}
            >
              {addPending ? "Adding…" : addError !== null ? "Retry add" : "Add task"}
            </button>
            <button
              className="btn btn-sm btn-ghost"
              disabled={addPending}
              onClick={() => setAdding(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="tasks-actions">
          <button className="btn btn-sm btn-ghost" onClick={() => setAdding(true)}>
            + Add task
          </button>
          <button
            className="btn btn-sm btn-primary"
            disabled={running || !hasPending}
            title={
              hasPending
                ? "Run all pending tasks, one fresh session each"
                : "No pending tasks to run"
            }
            onClick={onRunAll}
          >
            {`Run all (${pending.length})`}
          </button>
        </div>
      )}
    </Modal>
  );
}
