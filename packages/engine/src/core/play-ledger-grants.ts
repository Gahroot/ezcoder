import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PlayGrant, PlayGrantError, PlayGrantKind } from "@prestyj/protocol";

/**
 * Operator grants for the Play service: canonical JSON, the HMAC that binds a
 * grant to the paired operator key, lifetimes, and the key file
 * (`~/.ezcoder/play/operators.json`, 0600). See ARCHITECTURE §2.
 */

/**
 * Canonical JSON: object keys sorted by default JS sort (UTF-16 code units),
 * members whose value is `undefined` dropped, arrays in order, no whitespace,
 * numbers and strings as `JSON.stringify` writes them.
 */
export function canonicalJson(value: unknown): string {
  if (value !== null && typeof value === "object") {
    const withJson = value as { toJSON?: () => unknown };
    if (typeof withJson.toJSON === "function") return canonicalJson(withJson.toJSON());
    if (Array.isArray(value)) {
      return `[${value.map((v) => (v === undefined || typeof v === "function" ? "null" : canonicalJson(v))).join(",")}]`;
    }
    const obj = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
    }
    return `{${parts.join(",")}}`;
  }
  if (value === undefined) return "null";
  return JSON.stringify(value) ?? "null";
}

/** Lowercase hex sha256 of `text`. */
export function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** sha256 of the canonical JSON of `value`. */
export function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

/** An approval's action hash: sha256 hex of `kind\nsessionId\ndetail`. */
export function playActionHash(kind: string, sessionId: string, detail: string): string {
  // Same encoding as play-approvals.ts: kind, session id and exact detail, newline-joined.
  return sha256Hex(`${kind}\n${sessionId}\n${detail}`);
}

const BASE32 = "0123456789abcdefghjkmnpqrstvwxyz";

/** A Play id: `<prefix>_` + 26 base32 chars (128 random bits). */
export function playId(prefix: "po" | "pj" | "pa" | "pg" | "pf"): string {
  const bytes = crypto.randomBytes(17);
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      out += BASE32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return `${prefix}_${out}`;
}

/** Longest lifetime (expiresAt − issuedAt) a grant of each kind may carry. */
export const GRANT_MAX_LIFETIME_MS: Record<PlayGrantKind, number> = {
  plan: 15 * 60_000,
  execute: 24 * 60 * 60_000,
  scope: 15 * 60_000,
  decision: 60 * 60_000,
  control: 15 * 60_000,
  verify: 15 * 60_000,
};

/** Clock skew tolerated on `issuedAt` being in the future. */
const MAX_SKEW_MS = 5 * 60_000;

const GRANT_KINDS = new Set<string>(Object.keys(GRANT_MAX_LIFETIME_MS));
const HEX_KEY = /^[0-9a-f]{64}$/;
const HEX_NONCE = /^[0-9a-f]{32}$/;
const HEX_MAC = /^[0-9a-f]{64}$/;

/** The grant without its mac: what the MAC covers. */
function unsigned(grant: PlayGrant): Omit<PlayGrant, "mac"> {
  const { mac: _mac, ...rest } = grant;
  return rest;
}

/** hex HMAC-SHA256(key, canonicalJSON(grant without mac)); `keyHex` = 64 hex chars. */
export function grantMac(grant: Omit<PlayGrant, "mac"> | PlayGrant, keyHex: string): string {
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) throw new Error("Play operator key must be 32 bytes (64 hex)");
  const body = "mac" in grant ? unsigned(grant) : grant;
  return crypto.createHmac("sha256", key).update(canonicalJson(body)).digest("hex");
}

/** True when `value` looks like a grant (types only; nothing verified). */
export function isGrantShape(value: unknown): value is PlayGrant {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const g = value as Record<string, unknown>;
  const op = g.operator as Record<string, unknown> | undefined;
  return (
    g.v === 1 &&
    typeof g.grantId === "string" &&
    /^pg_[0-9a-z]{1,64}$/.test(g.grantId) &&
    typeof g.kind === "string" &&
    GRANT_KINDS.has(g.kind) &&
    !!op &&
    typeof op === "object" &&
    typeof op.id === "string" &&
    (op.via === "voice" || op.via === "phone" || op.via === "desktop") &&
    !!g.subject &&
    typeof g.subject === "object" &&
    !Array.isArray(g.subject) &&
    typeof g.issuedAt === "string" &&
    typeof g.expiresAt === "string" &&
    typeof g.nonce === "string" &&
    HEX_NONCE.test(g.nonce) &&
    typeof g.mac === "string" &&
    HEX_MAC.test(g.mac)
  );
}

/** True when `raw` is a well-formed grant whose MAC verifies under `keyHex` (nothing else checked). */
export function grantMacValid(raw: unknown, keyHex: string): raw is PlayGrant {
  if (!isGrantShape(raw)) return false;
  const a = Buffer.from(grantMac(raw, keyHex), "hex");
  const b = Buffer.from(raw.mac, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export type GrantCheck =
  { ok: true; grant: PlayGrant } | { ok: false; error: PlayGrantError; detail: string };

/**
 * Everything about a grant that doesn't need the ledger: shape, MAC, kind,
 * lifetime and expiry. Replay and subject binding are the ledger's.
 */
export function checkGrant(
  raw: unknown,
  keyHex: string,
  kind: PlayGrantKind,
  now: Date,
): GrantCheck {
  if (!isGrantShape(raw)) return { ok: false, error: "bad_mac", detail: "malformed grant" };
  const grant = raw;
  if (!grantMacValid(grant, keyHex))
    return { ok: false, error: "bad_mac", detail: "MAC does not verify" };
  if (grant.kind !== kind) {
    return { ok: false, error: "mismatch", detail: `expected a ${kind} grant, got ${grant.kind}` };
  }
  const issued = Date.parse(grant.issuedAt);
  const expires = Date.parse(grant.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued) {
    return { ok: false, error: "expired", detail: "invalid issuedAt/expiresAt" };
  }
  if (expires - issued > GRANT_MAX_LIFETIME_MS[kind]) {
    return { ok: false, error: "expired", detail: `lifetime exceeds the ${kind} maximum` };
  }
  if (issued > now.getTime() + MAX_SKEW_MS) {
    return { ok: false, error: "expired", detail: "issued in the future" };
  }
  if (expires <= now.getTime()) return { ok: false, error: "expired", detail: "grant expired" };
  return { ok: true, grant };
}

/** Mint a grant (the desktop app's answers inside Play, and tests). */
export function mintGrant(
  keyHex: string,
  input: {
    kind: PlayGrantKind;
    subject: Record<string, unknown>;
    operator?: PlayGrant["operator"];
    now?: Date;
    ttlMs?: number;
  },
): PlayGrant {
  const now = input.now ?? new Date();
  const ttl = Math.min(input.ttlMs ?? 5 * 60_000, GRANT_MAX_LIFETIME_MS[input.kind]);
  const body: Omit<PlayGrant, "mac"> = {
    v: 1,
    grantId: playId("pg"),
    kind: input.kind,
    operator: input.operator ?? { id: "desktop", via: "desktop" },
    subject: input.subject,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttl).toISOString(),
    nonce: crypto.randomBytes(16).toString("hex"),
  };
  return { ...body, mac: grantMac(body, keyHex) };
}

// ── operators.json ─────────────────────────────────────────────────────────

export interface PlayOperatorsFile {
  schemaVersion: 1;
  key: string;
  pairedAt: string;
  rotatedAt?: string;
}

export function playOperatorsFile(playDir: string): string {
  return path.join(playDir, "operators.json");
}

/** The paired operator key (64 hex), or null when nobody has paired. */
export function readOperatorKey(playDir: string): string | null {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(playOperatorsFile(playDir), "utf8"),
    ) as PlayOperatorsFile;
    return typeof parsed.key === "string" && HEX_KEY.test(parsed.key) ? parsed.key : null;
  } catch {
    return null;
  }
}

/** Write `data` to `file` atomically (temp + fsync + rename) with `mode`. */
export function writeFileAtomicSync(file: string, data: string, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, "w", mode);
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Pair the operator: make a fresh 32-byte key and store it (0600). Returns
 * null when a key already exists and `rotate` isn't set (the key is shown once).
 */
export function pairOperator(playDir: string, rotate: boolean, now = new Date()): string | null {
  const existing = readOperatorKey(playDir);
  if (existing && !rotate) return null;
  const key = crypto.randomBytes(32).toString("hex");
  const file: PlayOperatorsFile = {
    schemaVersion: 1,
    key,
    pairedAt: now.toISOString(),
    ...(existing ? { rotatedAt: now.toISOString() } : {}),
  };
  writeFileAtomicSync(playOperatorsFile(playDir), `${JSON.stringify(file, null, 2)}\n`);
  return key;
}
