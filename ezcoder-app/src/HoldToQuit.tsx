import { quitApp, runningAgentCount } from "./agent";
import { useHoldToQuit } from "./useHoldToQuit";
import "./HoldToQuit.css";

export function HoldToQuit(): React.ReactElement {
  const { shown, progress, status, caption } = useHoldToQuit({ quitApp, runningAgentCount });
  return (
    <>
      <div className="sr-only" role="status">
        {status}
      </div>
      {shown && (
        <div className="classic-hold-quit" aria-hidden="true">
          <div>EZ Coder</div>
          <progress max={1} value={progress} />
          <span>{caption}</span>
        </div>
      )}
    </>
  );
}
