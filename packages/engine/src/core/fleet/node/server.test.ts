import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HelloResponse, JobStatus, NodeInfo } from "../protocol.js";
import { tokenMatches, type NodeServer } from "./server.js";
import { memorySecretStore } from "./secrets.js";
import { api, startTestServer, tempDir, waitFor } from "./__fixtures__/server.js";

const isWindows = process.platform === "win32";
let servers: NodeServer[] = [];

afterEach(async () => {
  for (const s of servers) await s.close();
  servers = [];
});

async function start(...args: Parameters<typeof startTestServer>) {
  const s = await startTestServer(...args);
  servers.push(s);
  return s;
}

const job = (id: string, command: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "custom",
  project: "you/repo",
  command,
  timeoutMinutes: 5,
  ...extra,
});

async function finished(call: ReturnType<typeof api>, id: string): Promise<JobStatus> {
  return waitFor(async () => {
    const s = (await (await call("GET", `/v1/jobs/${id}`)).json()) as JobStatus;
    return ["passed", "failed", "error", "cancelled", "lost"].includes(s.state) ? s : undefined;
  });
}

describe("tokenMatches", () => {
  it("accepts only the exact bearer token", () => {
    expect(tokenMatches("Bearer abc", "abc")).toBe(true);
    expect(tokenMatches("Bearer abd", "abc")).toBe(false);
    expect(tokenMatches("abc", "abc")).toBe(false);
    expect(tokenMatches(undefined, "abc")).toBe(false);
    expect(tokenMatches("Bearer ", "")).toBe(false);
  });
});

describe.skipIf(isWindows)("node server", () => {
  it("serves hello without auth and rejects everything else without the token", async () => {
    const dir = tempDir();
    const s = await start(dir);
    const hello = (await (await fetch(s.url + "/v1/hello")).json()) as HelloResponse;
    expect(hello).toMatchObject({ ezcoderNode: true, protocol: 2, name: "test-node" });
    expect((await fetch(s.url + "/v1/info")).status).toBe(401);
    expect((await api(s, "wrong")("GET", "/v1/jobs")).status).toBe(401);
    expect((await api(s)("GET", "/v1/nope")).status).toBe(404);
  });

  it("advertises nested Docker and picks up `node config --nested-docker` live", async () => {
    const dir = tempDir();
    const s = await start(
      dir,
      {},
      { dockerAvailable: async () => true, dockerRootless: async () => false },
    );
    const call = api(s);
    const hello = (await (await fetch(s.url + "/v1/hello")).json()) as HelloResponse;
    expect(hello.features).toContain("nested-docker");
    expect(hello.features).toContain("auth-lease");
    let info = (await (await call("GET", "/v1/info")).json()) as NodeInfo;
    expect(info.features).toContain("auth-lease");
    expect(info.nestedDocker).toBe("off"); // rootful Docker, no opt-in
    const refused = await call(
      "POST",
      "/v1/jobs",
      job("nd1", "docker build .", { docker: { image: "docker:27-cli", nestedDocker: true } }),
    );
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toMatch(/--nested-docker on/);
    const { writeNodeConfig } = await import("./config.js");
    writeNodeConfig({ ...s.context.config, nestedDocker: true });
    info = (await (await call("GET", "/v1/info")).json()) as NodeInfo;
    expect(info.nestedDocker).toBe("enabled");
  });

  it("reports live resources on /v1/info", async () => {
    const s = await start(tempDir(), { labels: ["render"] });
    const info = (await (await api(s)("GET", "/v1/info")).json()) as NodeInfo;
    expect(info.cpus).toBeGreaterThan(0);
    expect(info.memoryGb).toBeGreaterThan(0);
    expect(info.labels).toEqual(["render"]);
    // `ezcoder node config --compose on` while serving: picked up without a restart.
    const { writeNodeConfig } = await import("./config.js");
    writeNodeConfig({ ...s.context.config, labels: ["render", "compose"] });
    await new Promise((r) => setTimeout(r, 1100));
    const after = (await (await api(s)("GET", "/v1/info")).json()) as NodeInfo;
    expect(after.labels).toEqual(["render", "compose"]);
    expect(info.slots).toBe(2);
    expect(info.slotsUsed).toBe(0);
    expect(info.docker).toBe(false);
    expect(info.modelAuth).toBe(false);
    expect(Array.isArray(info.jobs)).toBe(true);
  });

  it("stores shared credentials in the node's own auth file", async () => {
    const dir = tempDir();
    const s = await start(dir);
    const call = api(s);
    const res = await call("POST", "/v1/auth", {
      credentials: { openai: { accessToken: "k", refreshToken: "", expiresAt: 1 } },
    });
    expect(res.status).toBe(200);
    const stored = JSON.parse(fs.readFileSync(path.join(dir, "auth.json"), "utf8"));
    expect(stored.openai.accessToken).toBe("k");
    expect((await call("POST", "/v1/auth", { credentials: [] })).status).toBe(400);
    // Prototype keys are never stored (regression).
    const proto = await call(
      "POST",
      "/v1/auth",
      JSON.parse('{"credentials":{"__proto__":{"accessToken":"x"},"constructor":{"a":1}}}'),
    );
    expect(((await proto.json()) as { providers: string[] }).providers).toEqual([]);
    const info = (await (await call("GET", "/v1/info")).json()) as NodeInfo;
    expect(info.modelAuth).toBe(true);
  });

  it("never takes an agy login from a controller and offers Antigravity only with agy installed", async () => {
    const dir = tempDir();
    const s = await start(dir);
    const call = api(s);
    const saved = process.env.PATH;
    const bin = tempDir();
    try {
      process.env.PATH = bin;
      const shared = await call("POST", "/v1/auth", {
        credentials: { antigravity: { via: "agy" } },
      });
      expect(((await shared.json()) as { providers: string[] }).providers).toEqual([]);
      expect(fs.existsSync(path.join(dir, "auth.json"))).toBe(false);

      // Signed in on the node itself, but agy isn't on PATH: not offered.
      fs.writeFileSync(
        path.join(dir, "auth.json"),
        JSON.stringify({ antigravity: { via: "agy" } }),
      );
      let info = (await (await call("GET", "/v1/info")).json()) as NodeInfo;
      expect(info.modelProviders).toEqual([]);
      fs.symlinkSync(process.execPath, path.join(bin, "agy"));
      info = (await (await call("GET", "/v1/info")).json()) as NodeInfo;
      expect(info.modelProviders).toEqual(["antigravity"]);
    } finally {
      process.env.PATH = saved;
    }
  });

  it("lets a lease replace an earlier lease, never the node's own login, and drops refresh tokens", async () => {
    const dir = tempDir();
    const s = await start(dir);
    const call = api(s);
    const read = () => JSON.parse(fs.readFileSync(path.join(dir, "auth.json"), "utf8"));
    const lease = (accessToken: string) => ({
      accessToken,
      refreshToken: "must-not-be-stored",
      expiresAt: Date.now() + 60_000,
      leased: true,
      leasedFrom: "studio",
    });
    expect(
      (await call("POST", "/v1/auth", { credentials: { anthropic: lease("a1") } })).status,
    ).toBe(200);
    expect(read().anthropic).toMatchObject({ accessToken: "a1", refreshToken: "", leased: true });
    // A newer lease replaces ours without force.
    expect(
      (await call("POST", "/v1/auth", { credentials: { anthropic: lease("a2") } })).status,
    ).toBe(200);
    expect(read().anthropic.accessToken).toBe("a2");
    expect(JSON.stringify(read())).not.toContain("must-not-be-stored");
    let info = (await (await call("GET", "/v1/info")).json()) as NodeInfo;
    expect(info.modelProviders).toContain("anthropic");
    expect(info.leasedProviders).toEqual(["anthropic"]);

    // The node's own (non-leased) login is still protected (R8).
    const own = { accessToken: "own", refreshToken: "own-refresh", expiresAt: Date.now() + 60_000 };
    expect((await call("POST", "/v1/auth", { credentials: { openai: own } })).status).toBe(200);
    const clash = await call("POST", "/v1/auth", { credentials: { openai: lease("o1") } });
    expect(clash.status).toBe(409);
    expect(read().openai.accessToken).toBe("own");
    // Renewal with keepOwn skips the node's own login and renews the lease.
    const renew = await call("POST", "/v1/auth", {
      credentials: { openai: lease("o1"), anthropic: lease("a3") },
      keepOwn: true,
    });
    expect(((await renew.json()) as { providers: string[] }).providers).toEqual(["anthropic"]);
    expect(read().openai.accessToken).toBe("own");
    expect(read().anthropic.accessToken).toBe("a3");
    info = (await (await call("GET", "/v1/info")).json()) as NodeInfo;
    expect(info.leasedProviders).toEqual(["anthropic"]);
  });

  it("rejects bodies over the limit", async () => {
    const s = await start(tempDir());
    const res = await fetch(s.url + "/v1/jobs", {
      method: "POST",
      headers: {
        authorization: "Bearer secret-token-123",
        "content-length": String(65 * 1024 ** 2),
      },
      body: "x",
      duplex: "half",
    } as RequestInit).catch(() => undefined);
    // Either a 413 or the server cutting the connection is acceptable.
    if (res) expect(res.status).toBe(413);
  });

  it("runs a host job: log offset, artifacts list and download", async () => {
    const s = await start(tempDir());
    const call = api(s);
    const cmd = "echo hello; echo world; mkdir -p out/sub && printf data > out/sub/a.txt";
    const res = await call("POST", "/v1/jobs", job("j1", cmd, { artifacts: ["out/**"] }));
    expect(res.status).toBe(201);
    // idempotent re-post
    expect((await call("POST", "/v1/jobs", job("j1", cmd))).status).toBe(200);
    const st = await finished(call, "j1");
    expect(st.state).toBe("passed");
    expect(st.exitCode).toBe(0);
    expect(st.artifacts).toEqual([{ path: "out/sub/a.txt", bytes: 4 }]);

    const full = await call("GET", "/v1/jobs/j1/log");
    const text = await full.text();
    expect(text).toContain("hello\nworld\n");
    const size = Number(full.headers.get("x-log-size"));
    expect(size).toBe(Buffer.byteLength(text));
    const tail = await call("GET", `/v1/jobs/j1/log?offset=${text.indexOf("world")}`);
    expect(await tail.text()).toBe("world\n");

    const list = await call("GET", "/v1/jobs/j1/artifacts");
    expect(await list.json()).toEqual([{ path: "out/sub/a.txt", bytes: 4 }]);
    const file = await call("GET", "/v1/jobs/j1/artifacts/out/sub/a.txt");
    expect(await file.text()).toBe("data");
    expect((await call("GET", "/v1/jobs/j1/artifacts/../state.json")).status).toBe(404);

    const purged = await call("DELETE", "/v1/jobs/j1?purge=1");
    expect(purged.status).toBe(200);
    expect((await call("GET", "/v1/jobs/j1")).status).toBe(404);
  });

  it("never collects artifacts through a symlinked folder", async () => {
    const s = await start(tempDir());
    const call = api(s);
    const outside = tempDir("ezf-outside-");
    fs.writeFileSync(path.join(outside, "host-secret.txt"), "secret");
    const cmd = `ln -s ${outside} link; mkdir -p out && printf ok > out/a.txt`;
    const res = await call(
      "POST",
      "/v1/jobs",
      job("jlink", cmd, { artifacts: ["link/host-secret.txt", "link/**", "out/**"] }),
    );
    expect(res.status).toBe(201);
    const st = await finished(call, "jlink");
    expect(st.state).toBe("passed");
    expect((st.artifacts ?? []).map((a) => a.path)).toEqual(["out/a.txt"]);
  });

  it("reports failures, timeouts and cancellation", async () => {
    const s = await start(tempDir(), { slots: 4 }, { jobSecondsPerMinute: 1 });
    const call = api(s);
    await call("POST", "/v1/jobs", job("fail", "exit 3"));
    await call("POST", "/v1/jobs", job("slow", "sleep 30", { timeoutMinutes: 1 }));
    await call("POST", "/v1/jobs", job("cancel-me", "sleep 30", { timeoutMinutes: 100 }));
    expect(await finished(call, "fail")).toMatchObject({ state: "failed", exitCode: 3 });

    const timedOut = await finished(call, "slow");
    expect(timedOut.state).toBe("failed");
    expect(timedOut.summary).toContain("timed out");

    await waitFor(async () => {
      const st = (await (await call("GET", "/v1/jobs/cancel-me")).json()) as JobStatus;
      return st.state === "running";
    });
    expect((await call("DELETE", "/v1/jobs/cancel-me")).status).toBe(200);
    expect((await finished(call, "cancel-me")).state).toBe("cancelled");
  });

  it("returns 429 when all slots are busy and frees the slot afterwards", async () => {
    const s = await start(tempDir(), { slots: 1 });
    const call = api(s);
    expect((await call("POST", "/v1/jobs", job("a", "sleep 30"))).status).toBe(201);
    const busy = await call("POST", "/v1/jobs", job("b", "true"));
    expect(busy.status).toBe(429);
    await call("DELETE", "/v1/jobs/a");
    await finished(call, "a");
    expect((await call("POST", "/v1/jobs", job("b", "true"))).status).toBe(201);
    expect((await finished(call, "b")).state).toBe("passed");
  });

  it("validates job requests", async () => {
    const s = await start(tempDir());
    const call = api(s);
    expect((await call("POST", "/v1/jobs", job("../x", "true"))).status).toBe(400);
    expect((await call("POST", "/v1/jobs", job("x", ""))).status).toBe(400);
    expect(
      (await call("POST", "/v1/jobs", job("x", "true", { artifacts: ["../../etc/*"] }))).status,
    ).toBe(400);
    expect(
      (
        await call(
          "POST",
          "/v1/jobs",
          job("x", "true", { docker: { image: "node:22", args: ["--privileged"] } }),
        )
      ).status,
    ).toBe(400);
    // docker unavailable on this node (injected)
    expect(
      (await call("POST", "/v1/jobs", job("x", "true", { docker: { image: "node:22" } }))).status,
    ).toBe(409);
  });

  it("gives secrets only on nodes labelled deploy", async () => {
    const plain = await start(tempDir());
    const denied = await api(plain)(
      "POST",
      "/v1/jobs",
      job("d1", "true", { secrets: ["DEPLOY_TOKEN"] }),
    );
    expect(denied.status).toBe(403);

    const dir = tempDir();
    const store = memorySecretStore();
    const deploy = await start(dir, { labels: ["deploy"] }, { secretStore: store });
    // Names are tracked on disk, values only in the keychain (X8).
    await deploy.jobs.secrets.set("DEPLOY_TOKEN", "s3cr3t");
    const call = api(deploy);
    const missing = await call(
      "POST",
      "/v1/jobs",
      job("d0", "true", { kind: "deploy", secrets: ["OTHER"] }),
    );
    expect(missing.status).toBe(400);
    // A test or custom job can't ask for the deploy secrets, even on a deploy node.
    const notDeploy = await call(
      "POST",
      "/v1/jobs",
      job("d3", "true", { secrets: ["DEPLOY_TOKEN"] }),
    );
    expect(notDeploy.status).toBe(403);
    // Compose files can grant themselves anything, so the node owner opts in with a label.
    const compose = await call(
      "POST",
      "/v1/jobs",
      job("c1", "true", { docker: { compose: "compose.yml", service: "app" } }),
    );
    expect(compose.status).toBe(403);
    expect(((await compose.json()) as { error: string }).error).toMatch(/compose/);
    await call(
      "POST",
      "/v1/jobs",
      job("d2", 'test "$DEPLOY_TOKEN" = s3cr3t && echo ok', {
        kind: "deploy",
        secrets: ["DEPLOY_TOKEN"],
      }),
    );
    const st = await finished(call, "d2");
    expect(st.state).toBe("passed");
    expect(fs.existsSync(path.join(dir, "secrets.json"))).toBe(false);
    expect(store.values.get("DEPLOY_TOKEN")).toBe("s3cr3t");
  });

  it("re-adopts a running job after a restart and marks unrecoverable ones lost", async () => {
    const dir = tempDir();
    const first = await startTestServer(dir);
    await api(first)("POST", "/v1/jobs", job("long", "sleep 1; echo done"));
    await waitFor(async () => first.jobs.get("long")?.state === "running");
    await first.close();

    // A job whose runner vanished without an exit file.
    const state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
    state.jobs.push({
      status: { id: "gone", kind: "build", project: "you/repo", state: "running", logBytes: 0 },
      timeoutMinutes: 5,
      wrapperPid: 999_999_999,
    });
    fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));

    const second = await start(dir);
    const call = api(second);
    expect(second.jobs.get("gone")?.state).toBe("lost");
    const st = await finished(call, "long");
    expect(st.state).toBe("passed");
    expect(await (await call("GET", "/v1/jobs/long/log")).text()).toContain("done");
  });
});

describe("defaultCliEntry (the CLI a node starts agents with)", () => {
  it("never names a file that doesn't exist: the engine has no cli.js since the split", async () => {
    const fsMod = await import("node:fs");
    const { defaultCliEntry } = await import("./server.js");
    const { fileURLToPath } = await import("node:url");
    const self = fileURLToPath(import.meta.url);
    // Started by `ezcoder node serve`: argv[1] is the CLI.
    const entry = defaultCliEntry(self);
    expect(fsMod.existsSync(entry)).toBe(true);
    expect(() => defaultCliEntry("/nope/cli.js")).toThrow(/ezcoder node serve/);
  });
});
