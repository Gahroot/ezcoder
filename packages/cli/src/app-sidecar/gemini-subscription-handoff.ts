import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { GeminiPreview, GeminiSource } from "@prestyj/protocol";
import { searchProjectFiles } from "./file-search.js";
import { GeminiRequestError, geminiDirectory } from "./gemini-subscription-sessions.js";
import { redactSessionData } from "./session-broadcast.js";

const ttl = 5 * 60_000;
const maxFiles = 5;
const fileLimit = 8 * 1024;
const unsafePath =
  /(?:^\.|^~|credentials?|secrets?|password|passwd|tokens?|oauth|private[-_]?key|^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|key|pfx|p12|jks|kdbx|crt|cer|sqlite\d*|db)$)/i;
const unsafeText =
  /-----BEGIN [^-]*(?:PRIVATE KEY|PGP PRIVATE)|\b(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|aws_secret_access_key)\s*["']?\s*[:=]|\b(?:AIza[\w-]{35}|gh[pousr]_[\w]{30,}|github_pat_[\w_]{30,}|sk-[\w-]{20,}|AKIA[A-Z0-9]{16})\b/i;

function safePath(file: string) {
  return (
    // eslint-disable-next-line no-control-regex -- Control bytes are not allowed in shared paths.
    !/[\\:\x00-\x1f]/.test(file) &&
    file
      .split("/")
      .every(
        (p) =>
          p &&
          !unsafePath.test(p) &&
          !/[. ]$/.test(p) &&
          !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(p),
      )
  );
}

async function readExcerpt(cwd: string, file: string) {
  try {
    if (!safePath(file)) throw new Error();
    const filename = path.join(cwd, ...file.split("/"));
    const real = await fs.realpath(filename);
    const stat = await fs.lstat(filename);
    if (filename !== real || !stat.isFile() || stat.nlink !== 1 || stat.size > fileLimit)
      throw new Error();
    const fh = await fs.open(
      filename,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const opened = await fh.stat();
      if (
        !opened.isFile() ||
        stat.dev !== opened.dev ||
        stat.ino !== opened.ino ||
        (await fs.realpath(filename)) !== filename
      )
        throw new Error();
      const bytes = Buffer.alloc(fileLimit + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await fh.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > fileLimit) throw new Error();
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, offset),
      );
      // eslint-disable-next-line no-control-regex -- Reject binary controls but allow tabs and line breaks.
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) || unsafeText.test(text)) throw new Error();
      return { path: file, text };
    } finally {
      await fh.close();
    }
  } catch {
    throw new GeminiRequestError(
      400,
      "Select small project text files; links, binaries and credentials cannot be shared.",
    );
  }
}

interface Origin {
  source: GeminiSource;
  checkout: string;
}

interface Review {
  origin: Origin;
  id: string;
  draft: GeminiPreview;
  expires: number;
}

export function createGeminiHandoffs(getSource: (id: string) => Origin | undefined) {
  const pending = new Map<string, Review>();
  const approved = new Map<string, Review>();
  const reading = new Set<string>();
  const same = (left: Origin | undefined, right: Origin) =>
    left?.checkout === right.checkout &&
    left.source.cwd === right.source.cwd &&
    left.source.sessionPath === right.source.sessionPath;
  const expired = () => new GeminiRequestError(409, "Review and confirm the Gemini handoff again.");
  function prune() {
    for (const list of [pending, approved]) {
      for (const [key, value] of list) if (value.expires <= Date.now()) list.delete(key);
      while (list.size >= 32) list.delete(list.keys().next().value!);
    }
  }
  const sourceFor = (id: string) => {
    const source = getSource(id);
    if (!source) throw expired();
    return source;
  };
  return {
    async files(id: string, query?: string) {
      const origin = sourceFor(id);
      const cwd = await geminiDirectory(origin.checkout);
      const files =
        query === undefined
          ? []
          : (await searchProjectFiles(cwd, query)).filter((file) => safePath(file.path));
      if ((await geminiDirectory(origin.checkout)) !== cwd || !same(getSource(id), origin))
        throw expired();
      return { cwd, files };
    },
    async preview(id: string, summary: unknown, selected: unknown) {
      if (
        typeof summary !== "string" ||
        !summary.trim() ||
        Buffer.byteLength(summary) > 16 * 1024 ||
        !Array.isArray(selected) ||
        selected.length > maxFiles ||
        !selected.every((f): f is string => typeof f === "string") ||
        new Set(selected).size !== selected.length
      )
        throw new GeminiRequestError(
          400,
          "Write a summary and select up to five small text files.",
        );
      if (reading.has(id)) throw expired();
      pending.delete(id);
      for (const [key, review] of approved) if (review.id === id) approved.delete(key);
      reading.add(id);
      try {
        const origin = sourceFor(id);
        const cwd = await geminiDirectory(origin.checkout);
        const files = await Promise.all(selected.map((file) => readExcerpt(cwd, file)));
        if ((await geminiDirectory(origin.checkout)) !== cwd || !same(getSource(id), origin))
          throw expired();
        const draft: GeminiPreview = { id: randomUUID(), cwd, summary, files };
        const payload = JSON.stringify(draft);
        // Do not stage raw bytes if the window would only see a redacted preview.
        if (JSON.stringify(redactSessionData(draft)) !== payload)
          throw new GeminiRequestError(400, "Remove credentials from the reviewed payload.");
        if (Buffer.byteLength(payload) > 120 * 1024)
          throw new GeminiRequestError(400, "The reviewed payload is too large.");
        prune();
        pending.set(id, { id, origin, draft, expires: Date.now() + ttl });
        return draft;
      } finally {
        reading.delete(id);
      }
    },
    async confirm(id: string, preview: unknown, cwd: unknown) {
      const value = pending.get(id);
      if (
        !value ||
        value.draft.id !== preview ||
        value.draft.cwd !== cwd ||
        value.expires <= Date.now()
      )
        throw expired();
      if (
        (await geminiDirectory(value.origin.checkout)) !== cwd ||
        pending.get(id) !== value ||
        value.expires <= Date.now() ||
        !same(getSource(id), value.origin)
      )
        throw expired();
      pending.delete(id);
      prune();
      const launch = randomUUID();
      approved.set(launch, { ...value, expires: Math.min(value.expires, Date.now() + 60_000) });
      return { launch, cwd: value.draft.cwd };
    },
    consume(launch: string, cwd: string) {
      const value = approved.get(launch);
      approved.delete(launch);
      if (
        !value ||
        value.draft.cwd !== cwd ||
        value.expires <= Date.now() ||
        !same(getSource(value.id), value.origin)
      )
        throw expired();
      return { source: value.origin.source, draft: value.draft };
    },
  };
}
