import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectPrivateEntry } from "../test-support/private-file.js";
import {
  canonicalJson,
  checkGrant,
  grantMac,
  mintGrant,
  pairOperator,
  playActionHash,
  playId,
  playOperatorsFile,
  readOperatorKey,
} from "./play-ledger-grants.js";

const KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const NOW = new Date("2026-12-07T10:00:00.000Z");

describe("canonical JSON", () => {
  it("sorts keys by UTF-16 order, drops undefined, keeps arrays in order, no whitespace", () => {
    expect(
      canonicalJson({ b: 1, a: [3, 1, { z: true, y: null }], c: undefined, B: "x", é: 2 }),
    ).toBe('{"B":"x","a":[3,1,{"y":null,"z":true}],"b":1,"é":2}');
    expect(canonicalJson([undefined, "a\n"])).toBe('[null,"a\\n"]');
    expect(canonicalJson({ n: 1.5, s: "\u2028" })).toBe(
      `{"n":1.5,"s":${JSON.stringify("\u2028")}}`,
    );
  });

  it("computes the MAC over the grant without mac, with the raw 32-byte key", () => {
    const body = {
      v: 1 as const,
      grantId: "pg_abc",
      kind: "plan" as const,
      operator: { id: "dev1", via: "phone" as const },
      subject: { proposalRevision: "0123456789abcdef", idempotencyKey: "dave:x:y" },
      issuedAt: "2026-12-07T10:00:00.000Z",
      expiresAt: "2026-12-07T10:05:00.000Z",
      nonce: "0".repeat(32),
    };
    const text =
      '{"expiresAt":"2026-12-07T10:05:00.000Z","grantId":"pg_abc","issuedAt":"2026-12-07T10:00:00.000Z","kind":"plan",' +
      '"nonce":"00000000000000000000000000000000","operator":{"id":"dev1","via":"phone"},' +
      '"subject":{"idempotencyKey":"dave:x:y","proposalRevision":"0123456789abcdef"},"v":1}';
    const want = crypto.createHmac("sha256", Buffer.from(KEY, "hex")).update(text).digest("hex");
    expect(grantMac(body, KEY)).toBe(want);
    expect(grantMac({ ...body, mac: "ff".repeat(32) }, KEY)).toBe(want);
  });

  it("hashes actions and makes Play ids", () => {
    expect(playActionHash("risky", "s1", "git push")).toMatch(/^[0-9a-f]{64}$/);
    expect(playActionHash("risky", "s1", "git push")).not.toBe(
      playActionHash("risky", "s2", "git push"),
    );
    expect(playId("po")).toMatch(/^po_[0-9a-z]{26}$/);
    expect(playId("po")).not.toBe(playId("po"));
  });
});

describe("checkGrant", () => {
  const grant = () =>
    mintGrant(KEY, {
      kind: "control",
      subject: { objectiveId: "po_x", action: "cancel" },
      now: NOW,
    });

  it("accepts a fresh, well-signed grant of the expected kind", () => {
    expect(checkGrant(grant(), KEY, "control", NOW)).toMatchObject({ ok: true });
  });

  it("rejects a tampered subject, wrong key or malformed grant as bad_mac", () => {
    const g = grant();
    expect(
      checkGrant({ ...g, subject: { ...g.subject, action: "pause" } }, KEY, "control", NOW),
    ).toMatchObject({ error: "bad_mac" });
    expect(checkGrant(g, "ab".repeat(32), "control", NOW)).toMatchObject({ error: "bad_mac" });
    expect(checkGrant({ ...g, nonce: "short" }, KEY, "control", NOW)).toMatchObject({
      error: "bad_mac",
    });
    expect(checkGrant(null, KEY, "control", NOW)).toMatchObject({ error: "bad_mac" });
  });

  it("rejects the wrong kind as mismatch", () => {
    expect(checkGrant(grant(), KEY, "verify", NOW)).toMatchObject({ error: "mismatch" });
  });

  it("rejects expired, over-long and future grants", () => {
    expect(
      checkGrant(grant(), KEY, "control", new Date(NOW.getTime() + 10 * 60_000)),
    ).toMatchObject({ error: "expired" });
    const long = mintGrant(KEY, { kind: "control", subject: {}, now: NOW, ttlMs: 60 * 60_000 });
    expect(Date.parse(long.expiresAt) - Date.parse(long.issuedAt)).toBe(15 * 60_000);
    const body = { ...long, expiresAt: new Date(NOW.getTime() + 60 * 60_000).toISOString() };
    const forged = { ...body, mac: grantMac(body, KEY) };
    expect(checkGrant(forged, KEY, "control", NOW)).toMatchObject({ error: "expired" });
    const future = mintGrant(KEY, {
      kind: "control",
      subject: {},
      now: new Date(NOW.getTime() + 60 * 60_000),
    });
    expect(checkGrant(future, KEY, "control", NOW)).toMatchObject({ error: "expired" });
  });
});

describe("operator pairing", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ez-play-ops-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("pairs once, refuses a second pairing, rotates on request", () => {
    expect(readOperatorKey(dir)).toBeNull();
    const key = pairOperator(dir, false);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(readOperatorKey(dir)).toBe(key);
    expect(pairOperator(dir, false)).toBeNull();
    const rotated = pairOperator(dir, true);
    expect(rotated).not.toBe(key);
    expect(readOperatorKey(dir)).toBe(rotated);
    expectPrivateEntry(playOperatorsFile(dir), expect);
  });
});
