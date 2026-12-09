---
"@prestyj/engine": patch
"@prestyj/cli": patch
---

Fleet: `ezcoder node config --compose on|off` lets a machine's owner allow docker compose jobs without re-running `node init`; a running node picks it up at once. The scheduler now sends compose jobs only to machines that allow them, and says how to turn it on when none do.
