import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acquirePlayLease,
  playLeaseFile,
  processStartedAt,
  readPlayLease,
} from "./play-ledger-lease.js";

describe("Play lease", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ez-play-lease-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is held by one owner at a time and released by its owner", () => {
    const a = acquirePlayLease(dir);
    expect(a.held).toBe(true);
    const b = acquirePlayLease(dir);
    expect(b).toMatchObject({ held: false, holder: { pid: process.pid } });
    if (!a.held) throw new Error("unreachable");
    expect(a.stillHeld()).toBe(true);
    a.release();
    expect(fs.existsSync(playLeaseFile(dir))).toBe(false);
    const c = acquirePlayLease(dir);
    expect(c.held).toBe(true);
    if (c.held) c.release();
  });

  it("takes over a lock whose pid is dead", () => {
    const dead = {
      pid: 2 ** 22 + 12345,
      startedAt: processStartedAt(),
      hostname: os.hostname(),
      acquiredAt: "x",
    };
    fs.writeFileSync(playLeaseFile(dir), JSON.stringify(dead));
    const lease = acquirePlayLease(dir);
    expect(lease.held).toBe(true);
    expect(readPlayLease(playLeaseFile(dir))?.pid).toBe(process.pid);
  });

  it("takes over a lock whose pid was reused (start time differs)", () => {
    const reused = {
      pid: process.pid,
      startedAt: "2001-01-01T00:00:00.000Z",
      hostname: os.hostname(),
      acquiredAt: "x",
    };
    fs.writeFileSync(playLeaseFile(dir), JSON.stringify(reused));
    expect(acquirePlayLease(dir).held).toBe(true);
  });

  it("does not take over a live holder, and doesn't let a stale handle release a new lock", () => {
    const first = acquirePlayLease(dir);
    if (!first.held) throw new Error("expected the lease");
    fs.rmSync(playLeaseFile(dir));
    const second = acquirePlayLease(dir);
    expect(second.held).toBe(true);
    first.release();
    expect(fs.existsSync(playLeaseFile(dir))).toBe(true);
    expect(first.stillHeld()).toBe(false);
  });
});
