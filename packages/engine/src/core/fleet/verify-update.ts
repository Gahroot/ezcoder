import { setTimeout as delay } from "node:timers/promises";
import type { UpdateResponse } from "./protocol.js";

export async function verifyUpdate(
  name: string,
  result: UpdateResponse,
  info: () => Promise<{ version: string }>,
  wait = () => delay(1500),
  deadline = Date.now() + 90_000,
): Promise<void> {
  const { from, to, restarting } = result;
  if (!restarting && from !== to) {
    throw new Error(`${name}: installed ${to}; restart ezcoder node serve to run it.`);
  }
  let last: string;
  do {
    const live = await info().catch(() => undefined);
    if (live?.version === to) return;
    last = live?.version ?? "unreachable";
    if (!restarting || Date.now() >= deadline) break;
    await wait();
  } while (Date.now() < deadline);
  throw new Error(
    `${name}: could not confirm version ${to} (last check: ${last}); check the node service.`,
  );
}
