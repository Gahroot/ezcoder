import { expect, it, vi } from "vitest";
import { verifyUpdate } from "./verify-update.js";

const r = { from: "1", to: "2", restarting: true };
it("waits past a stale reply and a disconnected service before confirming", async () => {
  const info = vi
    .fn()
    .mockResolvedValueOnce({ version: "1" })
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue({ version: "2" });
  await verifyUpdate("pc", r, info, async () => {});
  expect(info).toHaveBeenCalledTimes(3);
});
it("does not report a manual restart or an old version as success", async () => {
  const old = async () => ({ version: "1" });
  await expect(verifyUpdate("pc", { ...r, restarting: false }, old)).rejects.toThrow(
    /restart ezcoder node serve/,
  );
  await expect(verifyUpdate("pc", r, old, undefined, 0)).rejects.toThrow(/could not confirm/);
});
