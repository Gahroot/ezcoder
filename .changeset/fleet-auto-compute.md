---
"@prestyj/cli": minor
---

Fleet runs compute on its own. Nodes stop taking new work while they are short of memory or overloaded, and say why. This computer's local test stages hold back the same way. Finished jobs teach the scheduler how long each kind of work takes and how much memory it uses, so the longest work starts first and memory-hungry work goes to a machine with room. When this computer already runs 8 helper agents, the next one starts on a free paired machine instead of failing. New `ezcoder fleet report` shows what ran where, waits, machine failures and plain advice on adding capacity. New `ezcoder node config --auto-slots / --reserve-memory-gb / --max-load`.
