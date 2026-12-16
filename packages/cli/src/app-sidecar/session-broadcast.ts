import { environmentSecrets, redactValue } from "@prestyj/ai";

// A session's events to its windows. Secrets are blanked first, so everything downstream (the
// frames, and what `onEvent` keeps to answer later, such as the run in progress) sees only the
// blanked copy.

export interface BroadcastClient {
  readonly res: { write(chunk: string): unknown };
}

export function redactSessionData<T>(data: T, env = process.env): T {
  return redactValue(data, { secrets: environmentSecrets(env) });
}

export function createSessionBroadcast(opts: {
  clients: Iterable<BroadcastClient>;
  /** Every event, already redacted. */
  onEvent?: (type: string, data: unknown) => void;
  env?: Record<string, string | undefined>;
}): (type: string, data: unknown) => void {
  return (type, data) => {
    const safe = redactSessionData({ type, data }, opts.env);
    opts.onEvent?.(safe.type, safe.data);
    const frame = `data: ${JSON.stringify(safe)}\n\n`;
    for (const c of opts.clients) c.res.write(frame);
  };
}
