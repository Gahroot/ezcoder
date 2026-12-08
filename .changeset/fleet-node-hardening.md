---
"@prestyj/cli": patch
"@prestyj/engine": patch
---

Fleet machines can run remote agents and hosted goals again: a machine installed from npm looked for a file that no longer ships and every remote agent failed to start. Fleet machines also no longer update themselves in the background (only `ezcoder fleet update` updates them, after their work finishes), and the desktop app reports its real version to your machines instead of 0.0.0, so update notices show again.
