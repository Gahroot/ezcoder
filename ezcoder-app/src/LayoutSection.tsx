import { useState } from "react";
import { LAYOUT_OPTIONS, readLayout, setLayout, type Layout } from "./layout";
import { SettingsSection } from "./settings-section";
import { theme } from "./theme";

/**
 * Settings → Layout: Classic (our UI, the default) or Studio (Ken's sidebar
 * layout). Switching saves the choice and reloads every open window into it.
 */
export function LayoutSection(): React.ReactElement {
  const [layout] = useState<Layout>(() => readLayout());
  const [busy, setBusy] = useState(false);
  function choose(next: Layout): void {
    if (next === layout || busy) return;
    setBusy(true);
    void setLayout(next);
  }
  return (
    <SettingsSection
      title="Layout"
      description="How the app is laid out. Switching reloads every open window."
    >
      <div className="modal-row" role="radiogroup" aria-label="Layout">
        {LAYOUT_OPTIONS.map(([id, name]) => (
          <button
            key={id}
            className="modal-btn"
            type="button"
            role="radio"
            aria-checked={id === layout}
            disabled={busy}
            style={id === layout ? undefined : { color: theme.textMuted }}
            onClick={() => choose(id)}
          >
            {name}
          </button>
        ))}
      </div>
    </SettingsSection>
  );
}
