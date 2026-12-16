// Remote agents and Goal workers talk to nodes directly (not via FleetClient),
// so this checks those calls against a REAL protocol-2 node server: a probe
// without the S3 headers was refused (426) and showed up as "unreachable".
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { certFingerprint, generateSelfSignedCert } from "./node/config.js";
import { startTestServer, tempDir } from "./node/__fixtures__/server.js";
import type { NodeServer } from "./node/server.js";
import { PROTOCOL_HEADER, type NodeInfo } from "./protocol.js";
import {
  agentNodeOnlyFull,
  agentNodeProblem,
  nodeFetch,
  pickAutoNode,
  nodeHeaders,
  probeNode,
  readFleetNodes,
  type FleetNodeEntry,
} from "./remote-agent-nodes.js";

describe("remote agent node calls against a real node", () => {
  let server: NodeServer;
  let node: FleetNodeEntry;

  beforeAll(async () => {
    server = await startTestServer(tempDir());
    node = { name: "test-node", url: server.url, token: "secret-token-123" };
  });
  afterAll(async () => {
    await server?.close();
  });

  it("sends the protocol headers, so a protocol-2 node answers the probe", async () => {
    expect(nodeHeaders(node)[PROTOCOL_HEADER]).toBe("2");
    const info = await probeNode(node);
    expect(info?.name).toBe("test-node");
    expect(agentNodeProblem({ node, info })).not.toBe("unreachable");
  });

  it("a probe without the headers is refused (what the bug looked like)", async () => {
    const res = await fetch(`${server.url}/v1/info`, {
      headers: { authorization: "Bearer secret-token-123" },
    });
    expect(res.status).toBe(426);
  });
});

describe("readFleetNodes", () => {
  it("keeps the TLS fingerprint of https nodes", async () => {
    const dir = tempDir();
    const file = path.join(dir, "nodes.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        nodes: [
          {
            name: "a",
            url: "https://a:7377",
            token: "t",
            labels: [],
            fingerprint: "ab".repeat(32),
          },
        ],
      }),
    );
    expect((await readFleetNodes(file))[0]?.fingerprint).toBe("ab".repeat(32));
  });
});

const hasOpenssl = spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;

describe.skipIf(!hasOpenssl)("TLS nodes (needs openssl)", () => {
  let server: https.Server;
  let url = "";
  let pin = "";
  beforeAll(async () => {
    const a = await generateSelfSignedCert(tempDir("ezf-ra-tls-"), "127.0.0.1");
    const cert = fs.readFileSync(a.cert, "utf8");
    pin = certFingerprint(cert);
    server = https.createServer({ cert, key: fs.readFileSync(a.key, "utf8") }, (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ name: "box", slots: 2, slotsUsed: 0, modelAuth: true, load: 0 }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => {
    await new Promise<void>((r) => server?.close(() => r()));
  });

  it("reaches a self-signed node through its pinned certificate", async () => {
    const info = await probeNode({ name: "box", url, token: "t", fingerprint: pin });
    expect(info?.name).toBe("box");
  });

  it("refuses a node whose certificate doesn't match the pin", async () => {
    const wrong = { name: "box", url, token: "t", fingerprint: "00".repeat(32) };
    await expect(nodeFetch(wrong)(`${url}/v1/info`)).rejects.toBeTruthy();
    expect(await probeNode(wrong)).toBeUndefined();
  });
});

describe("provider check before an agent starts", () => {
  const node: FleetNodeEntry = { name: "groot-pc", url: "http://x", token: "t" };
  const info = (modelProviders?: string[]) =>
    ({ slots: 4, slotsUsed: 0, load: 0, modelAuth: true, modelProviders }) as unknown as NodeInfo;

  it("refuses a node that isn't signed in to the agent's provider, naming the fix", () => {
    const problem = agentNodeProblem({ node, info: info(["glm", "openai"]) }, "anthropic");
    expect(problem).toMatch(/not signed in to anthropic there \(it has glm, openai\)/);
    expect(problem).toMatch(/ezcoder login.*groot-pc/);
  });

  it("refuses a Docker-only node (it refuses agents), naming the switch, and doesn't wait for it", () => {
    const dockerOnly = { ...info(["anthropic"]), dockerOnly: true } as NodeInfo;
    expect(agentNodeProblem({ node, info: dockerOnly }, "anthropic")).toMatch(
      /Docker-only.*ezcoder node config --docker-only off/,
    );
    const full = { ...dockerOnly, slotsUsed: 4 } as NodeInfo;
    expect(agentNodeOnlyFull({ node, info: full }, "anthropic")).toBe(false);
  });

  it("allows the node when it has the provider, or when it doesn't report logins (older node)", () => {
    expect(agentNodeProblem({ node, info: info(["anthropic"]) }, "anthropic")).toBeUndefined();
    expect(agentNodeProblem({ node, info: info(undefined) }, "anthropic")).toBeUndefined();
    expect(agentNodeProblem({ node, info: info(["glm"]) })).toBeUndefined();
  });

  it("places Antigravity only on a node that reports agy installed and signed in", () => {
    expect(agentNodeProblem({ node, info: info(["antigravity"]) }, "antigravity")).toBeUndefined();
    expect(agentNodeProblem({ node, info: info(["anthropic"]) }, "antigravity")).toMatch(
      /agy isn't installed and signed in on groot-pc \(Fleet never shares an agy login\)/,
    );
    // An older node can't say, so it isn't trusted with agy work.
    expect(agentNodeProblem({ node, info: info(undefined) }, "antigravity")).toMatch(
      /ezcoder node update/,
    );
    const full = { ...info(["anthropic"]), slotsUsed: 4 } as NodeInfo;
    expect(agentNodeOnlyFull({ node, info: full }, "antigravity")).toBe(false);
  });

  it("auto skips nodes without the provider and doesn't wait for them", () => {
    const other: FleetNodeEntry = { name: "box", url: "http://y", token: "t" };
    const probed = [
      { node, info: info(["glm"]) },
      { node: other, info: info(["anthropic"]) },
    ];
    expect(pickAutoNode(probed, "anthropic")?.node.name).toBe("box");
    const full = { node, info: { ...info(["glm"]), slotsUsed: 4 } };
    expect(agentNodeOnlyFull(full, "anthropic")).toBe(false);
    expect(agentNodeOnlyFull(full, "glm")).toBe(true);
  });

  it("a real node reports its logins", async () => {
    const server = await startTestServer(tempDir());
    try {
      const got = await probeNode({ name: "n", url: server.url, token: "secret-token-123" });
      expect(got?.modelProviders).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
