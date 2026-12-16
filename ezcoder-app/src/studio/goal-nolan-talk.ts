// EZ Goals used to end a message with one spoken line, `[nolan:face] line`, for
// the goal farm's dialogue box. The farm is gone and the prompt no longer asks
// for it, but older goal chats still hold such lines: the chat hides them.

/** Nolan's ten faces, each for a kind of moment. */
export const NOLAN_FACES = [
  "neutral",
  "happy",
  "excited",
  "thinking",
  "focused",
  "surprised",
  "worried",
  "sad",
  "proud",
  "wink",
] as const;
export type NolanFace = (typeof NOLAN_FACES)[number];

/** The most characters a spoken line keeps once cleaned. */
export const NOLAN_LINE_MAX = 140;

const FACE_SET: ReadonlySet<string> = new Set(NOLAN_FACES);

// `[nolan:face] line` on its own line, at the end of a message (the prompt asks
// for the last line). Tolerant of backticks and stray spacing, and of a face
// EZ Goals made up (it falls back to neutral).
const NOLAN_LINE = /(?:^|\n)[ \t]*`?\[nolan:([a-z]+)\]`?[ \t]*([^\n]*)[ \t]*$/i;
// A stray marker anywhere else (live runs: one opened a message with it):
// never shown in the chat, its words kept.
const STRAY_MARKER = /(^|\n)[ \t]*`?\[nolan:[a-z]+\]`?[ \t]*/gi;
// The fallback when no line ends the message: one that opens it (live run:
// EZ Goals led its final summary with the line, so Nolan said nothing).
const OPENING_NOLAN_LINE = /^[ \t]*`?\[nolan:([a-z]+)\]`?[ \t]*([^\n]*)/i;

/**
 * Nolan's spoken line at the end of a EZ Goals message, if it has one, and the
 * message without it. The line is cleaned for the box: Markdown marks
 * dropped, whitespace collapsed, and clipped at a word to NOLAN_LINE_MAX.
 */
export function splitNolanLine(text: string): {
  readonly body: string;
  readonly line: { readonly face: NolanFace; readonly text: string } | null;
} {
  const match = NOLAN_LINE.exec(text.trimEnd());
  if (!match) {
    // An opening line is spoken too, but it reads as the message's first
    // sentence, so the chat keeps its words (only the marker goes).
    const opening = OPENING_NOLAN_LINE.exec(text.trimStart());
    return {
      body: text.replace(STRAY_MARKER, "$1"),
      line: opening ? spokenLine(opening[1], opening[2]) : null,
    };
  }
  const body = text.trimEnd().slice(0, match.index).trimEnd().replace(STRAY_MARKER, "$1");
  return { body, line: spokenLine(match[1], match[2]) };
}

function spokenLine(
  faceName: string | undefined,
  words: string | undefined,
): { readonly face: NolanFace; readonly text: string } | null {
  const name = (faceName ?? "").toLowerCase();
  const face: NolanFace = FACE_SET.has(name) ? (name as NolanFace) : "neutral";
  const said = cleanLine(words ?? "");
  return said ? { face, text: said } : null;
}

/** The message as the chat shows it: Nolan's spoken line taken out. */
export function stripNolanLine(text: string): string {
  return splitNolanLine(text).body;
}

/**
 * While a message streams, the start of a `[nolan:` marker can arrive before
 * the rest; hide a trailing partial marker so it never flashes in the chat.
 */
export function hidePartialNolanLine(text: string): string {
  const cut = /(?:^|\n)[ \t]*`?\[(?:n(?:o(?:l(?:a(?:n(?::[a-z]*)?)?)?)?)?)?$/i.exec(text);
  return cut ? text.slice(0, cut.index) : stripNolanLine(text);
}

/** Markdown marks dropped and whitespace collapsed, for the box. */
function plainText(raw: string): string {
  return raw
    .replace(/`+/g, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanLine(raw: string): string {
  return clipAtWord(plainText(raw), NOLAN_LINE_MAX);
}

function clipAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}
