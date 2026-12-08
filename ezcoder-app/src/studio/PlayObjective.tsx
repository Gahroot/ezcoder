import { useState } from "react";
import type { PlayChannelState, PlayEvent, PlayJob, PlayObjectiveView, PlayState } from "./agent";
import { folderName } from "./PlayDialogs";
import { expiryLabel, riskLabel } from "./PlayRequestsTray";
import { SolarIcon } from "./SolarIcon";

const words = (s: string): string => {
  const w = s.replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** Where an objective is in its life: plan, authorize, execute, verify, and how far its jobs got. */
export function stageOf(objective: PlayObjectiveView): string {
  const done = objective.jobs.filter((j) => j.state === "completed").length;
  const total = objective.jobs.length;
  const jobs = total > 0 ? ` · ${done} of ${total} job${total === 1 ? "" : "s"} done` : "";
  if (objective.paused) return `Paused${jobs}`;
  switch (objective.state) {
    case "planning":
      return "Plan: the captain is planning";
    case "awaiting_approval":
      return "Authorize: the plan waits for approval";
    case "authorized":
      return `Execute: starting${jobs}`;
    case "running":
    case "blocked":
      return `Execute${jobs}`;
    case "completed":
      return `Verify: waiting for review${jobs}`;
    case "verified":
      return `Verified${jobs}`;
    default:
      return `Ended${jobs}`;
  }
}

/** " · on groot2" while a job's coder runs on a Fleet machine, " · ran on groot2" after. */
export function machineLabel(job: Pick<PlayJob, "machine" | "state">): string {
  if (!job.machine) return "";
  return job.state === "running" || job.state === "blocked"
    ? ` · on ${job.machine}`
    : ` · ran on ${job.machine}`;
}

/** A job's prerequisites, by title where the plan has them. */
export function dependsLabel(job: PlayJob, jobs: readonly PlayJob[]): string {
  return job.dependsOn.map((key) => jobs.find((j) => j.key === key)?.title ?? key).join(", ");
}

/** The objective's events, newest first. */
export function objectiveHistory(
  history: readonly PlayEvent[] | undefined,
  objectiveId: string,
  max = 40,
): PlayEvent[] {
  return (history ?? [])
    .filter((e) => e.objectiveId === objectiveId)
    .sort((a, b) => b.seq - a.seq)
    .slice(0, max);
}

function when(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * An objective channel's card, above the input: its title, state and stage; open,
 * its jobs (with what each waits on), the approvals outstanding and what happened.
 * An archived channel shows the same record, as history.
 */
export function PlayObjectiveCard({
  state,
  channel,
}: {
  readonly state: PlayState | null;
  readonly channel: PlayChannelState;
}): React.ReactElement | null {
  const archived = channel.archived === true;
  // An archived channel is history: it opens on its record.
  const [open, setOpen] = useState(archived);
  const id = channel.objectiveId;
  if (!id) return null;
  const objective = state?.objectives?.find((o) => o.objectiveId === id) ?? null;
  const approvals = (state?.approvals ?? []).filter(
    (a) => a.objectiveId === id && a.state === "pending",
  );
  const history = objectiveHistory(state?.history, id);
  const title = objective?.proposal.title ?? `#${channel.name}`;
  const stateWord = archived ? "Archived" : objective ? words(objective.state) : "Unknown";
  return (
    <section
      className="play-tray play-obj"
      aria-label="Objective"
      data-archived={archived || undefined}
      data-state={objective?.state}
    >
      <button
        type="button"
        className="play-tray-h"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="play-obj-mark" aria-hidden="true" />
        <span className="play-tray-ttl trunc" title={title}>
          {title}
        </span>
        <span className="play-obj-state">{stateWord}</span>
        <span className="play-tray-cnt trunc">
          {objective ? stageOf(objective) : archived ? "Kept as history" : "Not loaded here"}
        </span>
        <SolarIcon name="chev" className="play-tray-chev" />
      </button>
      {open && (
        <div className="play-tray-b play-obj-b">
          {archived && (
            <p className="play-obj-note">This objective ended. Its channel is kept as history.</p>
          )}
          {objective?.error && (
            <p className="play-tray-error" role="alert">
              {objective.error}
            </p>
          )}
          {objective && objective.jobs.length > 0 && (
            <>
              <h4 className="play-obj-h">Jobs</h4>
              <ul className="play-obj-list">
                {objective.jobs.map((job) => {
                  const after = dependsLabel(job, objective.jobs);
                  return (
                    <li key={job.jobId} className="play-obj-job" data-state={job.state}>
                      <span className="play-obj-jstate">{words(job.state)}</span>
                      <span className="play-obj-jt">
                        <b className="trunc" title={job.text}>
                          {job.title}
                          {job.followUp ? " (follow-up)" : ""}
                        </b>
                        <span className="trunc">
                          {folderName(job.project)}
                          {machineLabel(job)}
                          {after ? ` · after ${after}` : ""}
                          {job.error ? ` · ${job.error}` : ""}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {objective && objective.jobs.length === 0 && !archived && (
            <p className="play-obj-note">No jobs yet: the plan comes first.</p>
          )}
          {approvals.length > 0 && (
            <>
              <h4 className="play-obj-h">Waiting on you</h4>
              <ul className="play-obj-list">
                {approvals.map((a) => (
                  <li key={a.approvalId} className="play-obj-job">
                    <span className="play-obj-jstate">{riskLabel(a)}</span>
                    <span className="play-obj-jt">
                      <b className="trunc">{a.action.summary}</b>
                      <span className="trunc">
                        {folderName(a.project)} · {expiryLabel(a.expiresAt)} · answer in Needs you
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h4 className="play-obj-h">History</h4>
          {history.length === 0 ? (
            <p className="play-obj-note">Nothing recorded here yet.</p>
          ) : (
            <ol className="play-obj-list play-obj-hist">
              {history.map((e) => (
                <li key={e.seq}>
                  <time dateTime={e.at}>{when(e.at)}</time>
                  <span className="trunc" title={e.summary}>
                    {e.summary}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
