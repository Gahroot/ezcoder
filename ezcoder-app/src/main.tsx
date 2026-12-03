// Boot switch: pick the window's UI before importing either one, so only that
// UI's global CSS loads. Classic (classic-main.tsx) is the default; Studio
// (src/studio, Ken's sidebar layout) is opt-in from Settings → Layout.
import { bootLayout, installLayoutReload, prepareStudioBoot } from "./layout";

const layout = bootLayout(window.location.search);
if (new URLSearchParams(window.location.search).get("whatsnew") !== "1") {
  installLayoutReload(layout);
}
if (layout === "studio") {
  prepareStudioBoot();
  void import("./studio/main");
} else {
  void import("./classic-main");
}
