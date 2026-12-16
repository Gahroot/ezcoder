#!/usr/bin/env node
// Real smoke test for nested Docker on a Fleet node (docker.nestedDocker).
//
//   pnpm build   # engine + cli
//   node packages/cli/bench/fleet-nested-docker-smoke.mjs --node <name> [--timeout-min 15]
//
// Uses the paired node from this machine's fleet registry (~/.ezcoder/fleet).
// Queues one job straight on that node: it gets its own Docker daemon, writes
// a tiny Dockerfile, runs `docker build` and `docker run` of the result, and
// checks the output. Prints PASS or FAIL (exit 0 / 1). It never touches the
// node's own Docker beyond what the node itself does for the job.
import { randomBytes } from "node:crypto";
import { FleetClient } from "@prestyj/engine/internal/core/fleet/client.js";
import { NodeRegistry } from "@prestyj/engine/internal/core/fleet/registry.js";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const nodeName = arg("--node");
const timeoutMinutes = Number(arg("--timeout-min", "15"));
if (!nodeName) {
  console.error("usage: fleet-nested-docker-smoke.mjs --node <name> [--timeout-min 15]");
  process.exit(2);
}

const MARK = `nested-docker-ok-${randomBytes(4).toString("hex")}`;
const command = [
  "set -e",
  'echo "DOCKER_HOST=$DOCKER_HOST"',
  "docker version",
  "mkdir -p ctx",
  `printf 'FROM alpine:3\\nRUN echo ${MARK} > /mark\\nCMD ["cat", "/mark"]\\n' > ctx/Dockerfile`,
  "docker build -t ezf-smoke:latest ctx",
  "docker run --rm ezf-smoke:latest",
].join("\n");

function fail(msg) {
  console.log(`FAIL: ${msg}`);
  process.exit(1);
}

const node = await new NodeRegistry().get(nodeName);
if (!node) fail(`no paired node "${nodeName}" (see \`ezcoder fleet nodes\`)`);
const client = FleetClient.forNode(node, { timeoutMs: 30_000 });

const info = await client.info().catch((e) => fail(`can't reach ${nodeName}: ${e.message}`));
if (!info.features?.includes("nested-docker")) {
  fail(`${nodeName} runs EZ Coder ${info.version} without nested Docker: update it first`);
}
console.log(
  `${nodeName}: EZ Coder ${info.version}, docker ${info.docker}, nestedDocker ${info.nestedDocker}`,
);
if (info.nestedDocker === "off") {
  fail(
    `${nodeName} does not allow nested Docker: run \`ezcoder node config --nested-docker on\` there`,
  );
}

const id = `smoke-nested-${Date.now().toString(36)}`;
await client
  .submitJob({
    id,
    kind: "custom",
    project: "ezcoder/nested-docker-smoke",
    command,
    timeoutMinutes,
    docker: { image: "docker:27-cli", nestedDocker: true },
  })
  .catch((e) => fail(`job refused: ${e.message}`));
console.log(`queued job ${id} on ${nodeName}`);

const deadline = Date.now() + (timeoutMinutes + 2) * 60_000;
let offset = 0;
let output = "";
let status;
for (;;) {
  status = await client.job(id);
  const chunk = await client.jobLog(id, offset).catch(() => ({ text: "" }));
  if (chunk.text) {
    process.stdout.write(chunk.text);
    output += chunk.text;
    offset += Buffer.byteLength(chunk.text);
  }
  if (["passed", "failed", "error", "cancelled", "lost"].includes(status.state)) break;
  if (Date.now() > deadline) {
    await client.cancelJob(id).catch(() => {});
    fail(`job ${id} did not finish in time (state ${status.state})`);
  }
  await new Promise((r) => setTimeout(r, 2000));
}

if (status.state !== "passed") {
  fail(`job ${id} ${status.state}${status.summary ? `: ${status.summary}` : ""}`);
}
if (!output.includes("DOCKER_HOST=tcp://docker:2376"))
  fail("the job did not get its own DOCKER_HOST");
if (!output.split("\n").some((l) => l.trim() === MARK)) {
  fail("docker run of the freshly built image did not print the expected line");
}
console.log(`PASS: ${nodeName} built and ran an image inside job ${id} with its own Docker daemon`);
