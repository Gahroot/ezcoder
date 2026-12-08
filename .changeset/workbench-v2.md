---
"@prestyj/cli": minor
"@prestyj/engine": minor
---

Workbench can now call an app's own actions without a browser: `ezcoder-workbench adopt` adds a small dependency-free runtime to the app, then `actions`, `call`, `state`, `session`, `workflow`, `catalog sync|check` and `doctor` run and check them in milliseconds. These direct calls count as functional evidence, never as a UI journey.
