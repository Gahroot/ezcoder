---
"@prestyj/engine": minor
"@prestyj/cli": minor
---

Fleet jobs can now use Docker themselves. Add `"nestedDocker": true` to a job's `docker` block in `.ezcoder/fleet.json` (for example with the `docker:27-cli` image) and `docker build`, `docker compose up` and Testcontainers work inside the job. The machine gives each such job its own private Docker daemon and removes it when the job ends, fails, times out or is cancelled, or after a restart; the job never gets the machine's own Docker. Machines with rootless Docker allow it by default; on rootful Docker the owner turns it on with `ezcoder node config --nested-docker on`. `ezcoder fleet nodes`, `ezcoder node doctor` and the Machines panel show which machines allow it, and these jobs only go to those machines (older machines are asked to update).
