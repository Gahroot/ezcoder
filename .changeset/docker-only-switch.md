---
"@prestyj/cli": patch
"@prestyj/engine": patch
---

Fleet no longer sends agents to a machine set to Docker-only (it refuses them): Code, Goals and Play skip it and say why. `ezcoder node config --docker-only on|off` now turns that setting off again (before, only editing node.json could), and the app's machine list says when a machine is Docker-only and how to allow agents.
