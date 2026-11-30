import { retryWindowSession, waitForReady } from "./agent";
import { toast } from "./toast";

/** Distinguish readiness failures from reads that fail after the agent is ready. */
export class AgentStartError extends Error {}

export async function waitForPickerAgent(): Promise<void> {
  try {
    await waitForReady();
  } catch (error) {
    throw new AgentStartError(error instanceof Error ? error.message : String(error));
  }
}

/** The transcript and pickers must wait for Rust to clear the failed start before reloading. */
export async function retryAgentStart(reload: () => void): Promise<void> {
  try {
    await retryWindowSession();
  } catch (error) {
    toast(
      `Couldn't restart the agent: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
  } finally {
    reload();
  }
}
