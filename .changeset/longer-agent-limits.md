---
"@prestyj/cli": patch
"@prestyj/engine": patch
---

Helper agents, goal workers and Play jobs can now work for up to 6 hours instead of stopping after 10 to 60 minutes. A helper that stops making progress for 20 minutes while no tool of its own is running is stopped and says so, so a stuck agent still doesn't sit for hours. Ad hoc Fleet jobs default to 6 hours too (still adjustable up to 24).
