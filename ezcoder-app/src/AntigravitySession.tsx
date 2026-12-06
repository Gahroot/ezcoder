import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AntigravityConfig,
  AntigravityEvent,
  AntigravityPermission,
  AntigravityRequest,
  AntigravityResponse,
} from "@prestyj/protocol";
import "./AntigravitySession.css";

type Phase = "setup" | "auth" | "ready";
type Turn = {
  id: string;
  prompt: string;
  reply: string;
  thought: string;
  tools: { id: string; title?: string; status?: string }[];
  stopReason?: string;
};

interface Props {
  Modal: ComponentType<{
    title: string;
    children: ReactNode;
    onClose: () => void;
    className: string;
  }>;
  request: (
    body: AntigravityRequest,
    listener?: (event: AntigravityEvent) => void,
  ) => Promise<AntigravityResponse>;
  onClose: () => void;
}

export function AntigravitySession({ Modal, request, onClose }: Props): React.ReactElement {
  const [cwd, setCwd] = useState("");
  const [binary, setBinary] = useState("");
  const [phase, setPhase] = useState<Phase>("setup");
  const [busy, setBusy] = useState<"connect" | "sign_in" | "config" | "prompt" | null>(null);
  const [stopping, setStopping] = useState(false);
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState("");
  const [config, setConfig] = useState<AntigravityConfig[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [permissions, setPermissions] = useState<AntigravityPermission[]>([]);
  const connection = useRef<string | null>(null);
  const activeTurn = useRef<string | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  function updateTurn(id: string | undefined, update: (turn: Turn) => Turn): void {
    if (id) setTurns((previous) => previous.map((turn) => (turn.id === id ? update(turn) : turn)));
  }

  function onEvent({ connectionId, turnId, update }: AntigravityEvent): void {
    if (connection.current !== connectionId) return;
    switch (update.type) {
      case "text":
        updateTurn(turnId, (turn) => ({ ...turn, reply: turn.reply + update.text }));
        break;
      case "thought":
        updateTurn(turnId, (turn) => ({ ...turn, thought: turn.thought + update.text }));
        break;
      case "tool":
        updateTurn(turnId, (turn) => {
          const previous = turn.tools.find((tool) => tool.id === update.id);
          const tool = {
            id: update.id,
            title: update.title ?? previous?.title,
            status: update.status ?? previous?.status,
          };
          return {
            ...turn,
            tools: previous
              ? turn.tools.map((item) => (item.id === tool.id ? tool : item))
              : [...turn.tools, tool],
          };
        });
        break;
      case "config":
        setConfig(update.config);
        break;
      case "permission":
        if (turnId && activeTurn.current === turnId)
          setPermissions((previous) => [...previous, update.permission]);
        break;
      case "permission_closed":
        setPermissions((previous) => previous.filter((item) => item.id !== update.id));
        break;
      case "disconnected":
        resetConnection(update.message);
        break;
    }
  }

  function resetConnection(message?: string): void {
    const id = connection.current;
    connection.current = null;
    activeTurn.current = null;
    setPermissions([]);
    setBusy(null);
    setStopping(false);
    setPhase("setup");
    if (message) setMessage(message);
    if (id) void request({ connectionId: id, action: "disconnect" }).catch(() => {});
  }

  useEffect(() => {
    return () => {
      const connectionId = connection.current;
      connection.current = null;
      if (connectionId) void request({ connectionId, action: "disconnect" }).catch(() => {});
    };
  }, [request]);

  useEffect(() => {
    const el = transcript.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  async function browse(directory: boolean): Promise<void> {
    try {
      const picked = await open({
        directory,
        multiple: false,
        title: directory ? "Choose an Antigravity project" : "Choose the agy executable",
      });
      if (typeof picked === "string") (directory ? setCwd : setBinary)(picked);
    } catch {
      setMessage(
        directory ? "Could not open the project picker." : "Could not open the executable picker.",
      );
    }
  }

  function apply(response: AntigravityResponse, nextPhase?: Phase, turnId?: string): void {
    if (!response.ok) {
      setMessage(response.message);
      if (response.code === "auth_required") setPhase("auth");
      if (response.code === "closed") resetConnection();
      return;
    }
    if (response.config) setConfig(response.config);
    if (nextPhase) setPhase(nextPhase);
    if (response.stopReason)
      updateTurn(turnId, (turn) => ({ ...turn, stopReason: response.stopReason }));
  }

  async function connect(): Promise<void> {
    if (!cwd || busy) return;
    const previous = connection.current;
    const connectionId = crypto.randomUUID();
    connection.current = connectionId;
    setBusy("connect");
    setMessage("");
    try {
      if (previous) await request({ connectionId: previous, action: "disconnect" });
      if (connection.current !== connectionId) return;
      setTurns([]);
      setPermissions([]);
      let starting = true;
      let earlyDisconnect: { message?: string } | undefined;
      const response = await request(
        {
          connectionId,
          action: "connect",
          cwd,
          binary: binary || undefined,
        },
        (event) => {
          if (starting && event.update.type === "disconnected") earlyDisconnect = event.update;
          else onEvent(event);
        },
      );
      starting = false;
      if (connection.current === connectionId) {
        if (earlyDisconnect && (response.ok || response.code === "auth_required")) {
          resetConnection(
            earlyDisconnect.message ?? "Antigravity disconnected. Try connecting again.",
          );
          return;
        }
        apply(response, "ready");
        if (
          !response.ok &&
          response.code !== "auth_required" &&
          connection.current === connectionId
        )
          resetConnection();
      } else await request({ connectionId, action: "disconnect" });
    } catch {
      if (connection.current === connectionId) {
        resetConnection(
          "Could not connect Antigravity to this project. Check the folder and try again.",
        );
      }
    } finally {
      if (connection.current === connectionId) setBusy(null);
    }
  }

  async function run(
    body: AntigravityRequest & { action: "sign_in" | "config" | "prompt" },
  ): Promise<void> {
    setBusy(body.action);
    setMessage("");
    try {
      const response = await request(body);
      if (connection.current === body.connectionId)
        apply(
          response,
          body.action === "sign_in" ? "ready" : undefined,
          body.action === "prompt" ? body.turnId : undefined,
        );
    } catch {
      if (connection.current === body.connectionId)
        resetConnection("Could not reach Antigravity. Connect again to start a new session.");
    } finally {
      if (connection.current === body.connectionId) {
        if (body.action === "prompt") {
          activeTurn.current = null;
          setPermissions([]);
        }
        setBusy(null);
        setStopping(false);
      }
    }
  }

  async function sendControl(body: AntigravityRequest): Promise<void> {
    try {
      const response = await request(body);
      if (connection.current !== body.connectionId || response.ok) return;
      apply(response);
    } catch {
      if (connection.current === body.connectionId)
        resetConnection("Could not reach Antigravity. Connect again to start a new session.");
    }
    if (connection.current === body.connectionId && body.action === "cancel") setStopping(false);
  }

  function sendPrompt(event: FormEvent): void {
    event.preventDefault();
    const text = draft.trim();
    const connectionId = connection.current;
    if (!text || !connectionId || busy || activeTurn.current || phase !== "ready") return;
    const turnId = crypto.randomUUID();
    activeTurn.current = turnId;
    setDraft("");
    stickToBottom.current = true;
    setTurns((previous) => [
      ...previous,
      { id: turnId, prompt: text, reply: "", thought: "", tools: [] },
    ]);
    void run({ connectionId, action: "prompt", turnId, text });
  }

  return (
    <Modal title="Google Antigravity" onClose={onClose} className="antigravity-session">
      <p className="modal-hint">
        Google runs this agent in the selected project and applies Antigravity’s permissions. Models
        depend on your Google account. EZ Coder does not use an API key or fall back to another
        provider.
      </p>
      {phase === "setup" && (
        <>
          <div className="modal-row">
            <button className="modal-btn" disabled={!!busy} onClick={() => void browse(true)}>
              Choose project folder
            </button>
            <span className="antigravity-path">{cwd || "No folder selected"}</span>
          </div>
          <div className="modal-row">
            <button className="modal-btn" disabled={!!busy} onClick={() => void browse(false)}>
              Choose agy executable
            </button>
            <span className="antigravity-path">{binary || "Use agy from PATH"}</span>
            {binary && (
              <button className="modal-btn" disabled={!!busy} onClick={() => setBinary("")}>
                Use PATH
              </button>
            )}
          </div>
          <button
            className="modal-btn primary"
            disabled={!cwd || !!busy}
            onClick={() => void connect()}
          >
            {busy ? "Connecting…" : "Connect"}
          </button>
        </>
      )}
      {phase === "auth" && (
        <button
          className="modal-btn primary"
          disabled={!!busy}
          onClick={() => {
            const connectionId = connection.current;
            if (connectionId) void run({ connectionId, action: "sign_in" });
          }}
        >
          {busy ? "Waiting for Google sign-in…" : "Sign in with a personal Google account"}
        </button>
      )}
      {phase === "ready" && (
        <>
          <p className="modal-hint antigravity-path">Project: {cwd}</p>
          {config.map((option) => (
            <label className="modal-row" key={option.id}>
              {option.name}
              <select
                className="modal-input"
                disabled={!!busy}
                value={option.currentValue}
                onChange={(event) => {
                  const connectionId = connection.current;
                  if (connectionId)
                    void run({
                      connectionId,
                      action: "config",
                      id: option.id,
                      value: event.target.value,
                    });
                }}
              >
                {option.options.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </>
      )}
      {turns.length > 0 && (
        <div
          className="antigravity-transcript"
          role="log"
          aria-label="Antigravity transcript"
          ref={transcript}
          onScroll={(event) => {
            const el = event.currentTarget;
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {turns.map((turn) => (
            <section key={turn.id}>
              <p>
                <strong>You:</strong> {turn.prompt}
              </p>
              {turn.thought && (
                <details>
                  <summary>Thinking</summary>
                  <p>{turn.thought}</p>
                </details>
              )}
              {turn.tools.length > 0 && (
                <ul aria-label="Tool activity">
                  {turn.tools.map((tool) => (
                    <li key={tool.id}>
                      {tool.title ?? "Antigravity tool"}
                      {tool.status ? ` — ${tool.status.replace(/_/g, " ")}` : ""}
                    </li>
                  ))}
                </ul>
              )}
              {turn.reply && <p>{turn.reply}</p>}
              {turn.stopReason && turn.stopReason !== "end_turn" && (
                <p className="modal-hint">Turn ended: {turn.stopReason.replace(/_/g, " ")}</p>
              )}
            </section>
          ))}
        </div>
      )}
      {permissions.map((permission) => (
        <fieldset key={permission.id}>
          <legend>Permission requested: {permission.title}</legend>
          {permission.details && (
            <pre className="antigravity-permission-details">{permission.details}</pre>
          )}
          <div className="modal-row">
            {permission.options.map((option) => (
              <button
                className="modal-btn"
                key={option.id}
                disabled={stopping}
                onClick={() => {
                  const connectionId = connection.current;
                  if (connectionId)
                    void sendControl({
                      connectionId,
                      action: "permission",
                      id: permission.id,
                      optionId: option.id,
                    });
                }}
              >
                {option.name}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      {phase === "ready" && (
        <form onSubmit={sendPrompt}>
          <textarea
            className="modal-input"
            aria-label="Prompt"
            placeholder="Ask Antigravity…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="modal-actions">
            {busy === "prompt" ? (
              <button
                className="modal-btn"
                type="button"
                disabled={stopping}
                onClick={() => {
                  const connectionId = connection.current;
                  const turnId = activeTurn.current;
                  if (!connectionId || !turnId) return;
                  setStopping(true);
                  void sendControl({ connectionId, action: "cancel", turnId });
                }}
              >
                {stopping ? "Stopping…" : "Stop"}
              </button>
            ) : (
              <button
                className="modal-btn primary"
                disabled={!!busy || !draft.trim()}
                type="submit"
              >
                Send
              </button>
            )}
          </div>
        </form>
      )}
      {message && (
        <p className="modal-hint" role="alert">
          {message}
        </p>
      )}
    </Modal>
  );
}
