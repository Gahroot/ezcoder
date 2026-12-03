// Which desktop UI a window runs: our Classic UI (the default) or Ken's Studio
// sidebar layout (src/studio). Read once at boot, before either UI is imported,
// so only one UI's global CSS ever loads in a window (see main.tsx).
import { emit, listen } from "@tauri-apps/api/event";

export type Layout = "classic" | "studio";

/** Saved on this computer; every window reads the same value. */
export const LAYOUT_KEY = "ez.layout";
/** Sent to every window when the layout changes, so all of them reload. */
export const LAYOUT_EVENT = "ez-layout-changed";

export const LAYOUT_OPTIONS: readonly (readonly [Layout, string])[] = [
  ["classic", "Classic (default)"],
  ["studio", "Studio: sidebar layout by Ken"],
];

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

function localStore(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The saved layout; anything unknown (or no storage) is Classic. */
export function readLayout(storage: ReadStore | null = localStore()): Layout {
  try {
    return storage?.getItem(LAYOUT_KEY) === "studio" ? "studio" : "classic";
  } catch {
    return "classic";
  }
}

/**
 * The UI this window boots. The `?whatsnew=1` notes window always shows our
 * own release notes, whatever the layout.
 */
export function bootLayout(search: string, storage: ReadStore | null = localStore()): Layout {
  if (new URLSearchParams(search).get("whatsnew") === "1") return "classic";
  return readLayout(storage);
}

// The layout this window booted with; a change reloads only when it differs.
let current: Layout = "classic";

export interface LayoutDeps {
  storage?: WriteStore | null;
  broadcast?: (layout: Layout) => Promise<void>;
  reload?: () => void;
}

/** Save the layout and reload every open window into it. */
export async function setLayout(next: Layout, deps: LayoutDeps = {}): Promise<void> {
  const storage = deps.storage === undefined ? localStore() : deps.storage;
  try {
    storage?.setItem(LAYOUT_KEY, next);
  } catch {
    /* storage off: nothing to switch to on the next start either */
  }
  const broadcast = deps.broadcast ?? ((layout: Layout) => emit(LAYOUT_EVENT, layout));
  // Other windows reload when they hear it; this one reloads either way.
  await broadcast(next).catch(() => {});
  (deps.reload ?? (() => window.location.reload()))();
}

/**
 * Reload this window when another one switches the layout: the Tauri event,
 * plus the `storage` event as a fallback where the webviews share storage.
 */
export function installLayoutReload(
  booted: Layout,
  reload: () => void = () => window.location.reload(),
): () => void {
  current = booted;
  const onChange = (value: unknown): void => {
    const next: Layout = value === "studio" ? "studio" : "classic";
    if (next !== current) {
      current = next;
      reload();
    }
  };
  const onStorage = (e: StorageEvent): void => {
    if (e.key === LAYOUT_KEY) onChange(e.newValue);
  };
  window.addEventListener("storage", onStorage);
  let unlisten: (() => void) | null = null;
  let stopped = false;
  try {
    void listen<Layout>(LAYOUT_EVENT, (e) => onChange(e.payload))
      .then((fn) => {
        if (stopped) fn();
        else unlisten = fn;
      })
      .catch(() => {});
  } catch {
    /* not in Tauri (tests, a plain browser): the storage event still works */
  }
  return () => {
    stopped = true;
    window.removeEventListener("storage", onStorage);
    unlisten?.();
  };
}

/**
 * Studio's launch splash needs `#boot` and `html[data-booting]` (index.html
 * styles both) before its entry runs. Classic never has them.
 */
export function prepareStudioBoot(doc: Document = document): void {
  const html = doc.documentElement;
  html.classList.add("layout-studio");
  html.setAttribute("data-booting", "");
  if (!doc.getElementById("boot")) {
    const boot = doc.createElement("div");
    boot.id = "boot";
    boot.setAttribute("data-tauri-drag-region", "");
    doc.body.appendChild(boot);
  }
}
