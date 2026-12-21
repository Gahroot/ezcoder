import { useMemo } from "react";

// Only for vendored SVG and escaped KaTeX output, never raw message text.
export function useTrustedMarkup(html: string) {
  return useMemo(() => {
    if (!html.includes(' style="')) return { dangerouslySetInnerHTML: { __html: html } };
    // Tauri blocks parsed style attributes, including SVG widths. Apply them through CSSOM instead.
    const markup = html.replace(/ style="/g, ' data-ez-style="');
    return {
      dangerouslySetInnerHTML: { __html: markup },
      ref(root: Element | null) {
        if (!root) return;
        for (const el of root.querySelectorAll<HTMLElement | SVGElement | MathMLElement>(
          "[data-ez-style]",
        )) {
          if (el.style) el.style.cssText = el.getAttribute("data-ez-style")!;
          el.removeAttribute("data-ez-style");
        }
      },
    };
  }, [html]);
}
