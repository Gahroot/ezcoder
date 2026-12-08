// Nested Docker (docker.nestedDocker): policy, the exact docker commands the
// node issues for the per-job docker:dind sidecar, and teardown on every end.
// The job's own `docker run` goes through the real wrapper shell, so a fake
// `docker` on PATH records it instead of touching a real daemon.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JobRequest, NestedDockerMode } from "../protocol.js";
import {
  DEFAULT_DIND_IMAGE,
  nestedDockerMode,
  nestedDockerOwner,
  nestedDockerRefusal,
  sidecarCommands,
  validateDockerSpec,
} from "./docker.js";
import type { ExecOptions, ExecResult, NodeExec } from "./exec.js";
import { isRootlessSecurityOptions } from "./info.js";
import { JobManager } from "./jobs.js";
import { StateStore } from "./state.js";
import { tempDir, testConfig } from "./__fixtures__/server.js";

const it_ = process.platform === "win32" ? it.skip : it;

describe("nested Docker policy", () => {
  it("detects rootless Docker from docker info SecurityOptions", () => {
    expect(isRootlessSecurityOptions('["name=seccomp,profile=builtin","name=rootless"]')).toBe(
      true,
    );
    expect(isRootlessSecurityOptions('["name=seccomp,profile=builtin","name=cgroupns"]')).toBe(
      false,
    );
    expect(isRootlessSecurityOptions("")).toBe(false);
  });

  it("allows rootless by default, rootful only with the owner's opt-in, never when off", () => {
    expect(nestedDockerMode(true, undefined)).toBe("rootless");
    expect(nestedDockerMode(true, true)).toBe("rootless");
    expect(nestedDockerMode(true, false)).toBe("off");
    expect(nestedDockerMode(false, undefined)).toBe("off");
    expect(nestedDockerMode(false, true)).toBe("enabled");
    expect(nestedDockerMode(false, false)).toBe("off");
    expect(nestedDockerRefusal("rootless")).toBeUndefined();
    expect(nestedDockerRefusal("enabled")).toBeUndefined();
    expect(nestedDockerRefusal("off")).toMatch(/--nested-docker on/);
    expect(nestedDockerRefusal("off", false)).toMatch(/turned off/);
  });

  it("validates the spec: boolean, not with compose, no own network", () => {
    expect(validateDockerSpec({ image: "docker:27-cli", nestedDocker: true })).toBeUndefined();
    expect(validateDockerSpec({ image: "x", nestedDocker: "yes" as unknown as boolean })).toMatch(
      /true or false/,
    );
    expect(validateDockerSpec({ compose: "c.yml", service: "app", nestedDocker: true })).toMatch(
      /compose/,
    );
    expect(
      validateDockerSpec({ image: "x", nestedDocker: true, args: ["--network", "bridge"] }),
    ).toMatch(/network/);
  });

  it("starts the sidecar privileged on its own network, volume and TLS certs", () => {
    const cmds = sidecarCommands("j1", {
      image: DEFAULT_DIND_IMAGE,
      workspace: "/data/jobs/j1",
      owner: "own1",
      resources: { cpus: 2 },
    });
    const labels = ["--label", "ezcoder.fleet.dind=j1", "--label", "ezcoder.fleet.dind.owner=own1"];
    expect(cmds.slice(0, 3)).toEqual([
      ["network", "create", ...labels, "ezf-j1-net"],
      ["volume", "create", ...labels, "ezf-j1-dind-data"],
      ["volume", "create", ...labels, "ezf-j1-dind-certs"],
    ]);
    expect(cmds[3]).toEqual([
      "run",
      "-d",
      "--name",
      "ezf-j1-dind",
      ...labels,
      "--privileged",
      "--network",
      "ezf-j1-net",
      "--network-alias",
      "docker",
      "--hostname",
      "ezf-j1-dind",
      "-e",
      "DOCKER_TLS_CERTDIR=/certs",
      "-v",
      "ezf-j1-dind-certs:/certs",
      "-v",
      "ezf-j1-dind-data:/var/lib/docker",
      "-v",
      "/data/jobs/j1:/w",
      "--cpus",
      "2",
      "docker:27-dind",
    ]);
  });
});

describe("nested Docker jobs (fake docker)", () => {
  const binDir = tempDir("ezf-fake-docker-");
  const dockerLog = path.join(binDir, "docker.log");
  const oldPath = process.env.PATH;

  beforeAll(() => {
    // Records every host `docker` call the wrapper makes; the job's command decides the outcome.
    fs.writeFileSync(
      path.join(binDir, "docker"),
      `#!/bin/sh\necho "$*" >> '${dockerLog}'\ncase "$*" in *hang-forever*) exec sleep 30;; *fail-me*) exit 3;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    process.env.PATH = `${binDir}${path.delimiter}${oldPath}`;
  });
  afterAll(() => {
    process.env.PATH = oldPath;
  });

  function setup(
    opts: {
      mode?: NestedDockerMode;
      ready?: boolean;
      reply?: (args: string[]) => Partial<ExecResult> | undefined;
      /** Awaited before each docker call (to hold one back). */
      hold?: (args: string[]) => Promise<void> | undefined;
      dataDir?: string;
    } = {},
  ) {
    const dataDir = opts.dataDir ?? tempDir();
    const calls: string[][] = [];
    const exec: NodeExec = async (cmd: string, args: string[], _o?: ExecOptions) => {
      await opts.hold?.(args);
      calls.push([cmd, ...args]);
      const custom = opts.reply?.(args);
      if (custom) return { code: 0, stdout: "", stderr: "", ...custom };
      // Teardown lookups (`ps -aq` / `network ls -q` / `volume ls -q` filtered by job id).
      const idFilter = args.find((a) => a.startsWith("label=ezcoder.fleet.dind="));
      if (args.includes("-aq") || args.includes("-q")) {
        if (idFilter) return { code: 0, stdout: `res-${idFilter.split("=")[2]}\n`, stderr: "" };
      }
      if (args[0] === "exec" && args.includes("info")) {
        return opts.ready === false
          ? { code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" }
          : { code: 0, stdout: "27.5.1\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const jobs = new JobManager({
      config: testConfig(dataDir),
      state: new StateStore(dataDir),
      exec,
      slots: { acquire: () => true, release: () => {} },
      nestedDocker: async () => opts.mode ?? "rootless",
      prepare: async (_k, id) => {
        const root = path.join(dataDir, "jobs", id);
        fs.mkdirSync(root, { recursive: true });
        return { root, cwd: root, subdir: "" };
      },
      pollMs: 20,
      killGraceSeconds: 1,
      secondsPerMinute: 1,
      nestedReadyTimeoutMs: 200,
      nestedPollMs: 20,
    });
    return { jobs, calls, dataDir };
  }

  const req = (id: string, command = "docker build -t x . && docker run --rm x"): JobRequest => ({
    id,
    kind: "build",
    project: "you/repo",
    command,
    timeoutMinutes: 5,
    docker: { image: "docker:27-cli", nestedDocker: true },
  });

  async function done(jobs: JobManager, id: string) {
    for (let i = 0; i < 400; i++) {
      const s = jobs.get(id);
      if (s && ["passed", "failed", "error", "cancelled", "lost"].includes(s.state)) return s;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`job ${id} never finished: ${JSON.stringify(jobs.get(id))}`);
  }

  const joined = (calls: string[][]) => calls.map((c) => c.join(" "));
  /** Teardown: looked up by job id AND this node's owner label, then removed. */
  const teardown = (id: string, dataDir: string) => {
    const f = `--filter label=ezcoder.fleet.dind=${id} --filter label=ezcoder.fleet.dind.owner=${nestedDockerOwner("test-node", dataDir)}`;
    return [
      `docker ps -aq ${f}`,
      `docker rm -f -v res-${id}`,
      `docker network ls -q ${f}`,
      `docker network rm res-${id}`,
      `docker volume ls -q ${f}`,
      `docker volume rm -f res-${id}`,
    ];
  };
  const jobRun = (id: string) =>
    fs
      .readFileSync(dockerLog, "utf8")
      .split("\n")
      .find((l) => l.startsWith("run ") && l.includes(`--name ezf-${id} `));

  it("refuses when the node does not allow nested Docker", async () => {
    const { jobs, calls } = setup({ mode: "off" });
    const r = await jobs.submit(req("off1"));
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toMatch(/--nested-docker on/);
    expect(calls).toEqual([]);
  });

  it_("starts the sidecar, runs the job against it and tears it all down on success", async () => {
    const { jobs, calls, dataDir } = setup();
    await jobs.init();
    expect((await jobs.submit(req("ok1"))).status).toBe(201);
    const st = await done(jobs, "ok1");
    jobs.close();
    expect(st.state).toBe("passed");
    const all = joined(calls);
    const root = path.join(dataDir, "jobs", "ok1");
    const lb = `--label ezcoder.fleet.dind=ok1 --label ezcoder.fleet.dind.owner=${nestedDockerOwner("test-node", dataDir)}`;
    // Calls after the start-up sweep (3 listings).
    expect(all.slice(3, 8)).toEqual([
      `docker network create ${lb} ezf-ok1-net`,
      `docker volume create ${lb} ezf-ok1-dind-data`,
      `docker volume create ${lb} ezf-ok1-dind-certs`,
      `docker run -d --name ezf-ok1-dind ${lb} --privileged --network ezf-ok1-net --network-alias docker --hostname ezf-ok1-dind -e DOCKER_TLS_CERTDIR=/certs -v ezf-ok1-dind-certs:/certs -v ezf-ok1-dind-data:/var/lib/docker -v ${root}:/w docker:27-dind`,
      "docker exec ezf-ok1-dind docker info --format {{.ServerVersion}}",
    ]);
    // The job: unprivileged, on the sidecar's network, client certs read-only, DOCKER_HOST set.
    const run = jobRun("ok1")!;
    expect(run).toContain(
      "--network ezf-ok1-net -v ezf-ok1-dind-certs:/certs:ro -e DOCKER_HOST=tcp://docker:2376 -e DOCKER_TLS_VERIFY=1 -e DOCKER_CERT_PATH=/certs/client",
    );
    expect(run).not.toContain("--privileged");
    expect(run).not.toContain("docker.sock");
    expect(all).toEqual(expect.arrayContaining(teardown("ok1", dataDir)));
  });

  it_("tears down on failure", async () => {
    const { jobs, calls, dataDir } = setup();
    await jobs.init();
    await jobs.submit(req("bad1", "fail-me"));
    const st = await done(jobs, "bad1");
    jobs.close();
    expect(st).toMatchObject({ state: "failed", exitCode: 3 });
    expect(joined(calls)).toEqual(expect.arrayContaining(teardown("bad1", dataDir)));
  });

  it_("tears down on timeout", async () => {
    const { jobs, calls, dataDir } = setup();
    await jobs.init();
    await jobs.submit({ ...req("slow1", "hang-forever"), timeoutMinutes: 1 });
    const st = await done(jobs, "slow1");
    jobs.close();
    expect(st.state).toBe("failed");
    expect(st.summary).toMatch(/timed out/);
    expect(joined(calls)).toEqual(expect.arrayContaining(teardown("slow1", dataDir)));
  });

  it_("tears down on cancel", async () => {
    const { jobs, calls, dataDir } = setup();
    await jobs.init();
    await jobs.submit(req("cx1", "hang-forever"));
    for (let i = 0; i < 200 && jobs.get("cx1")?.state !== "running"; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await jobs.cancel("cx1");
    expect(joined(calls)).toEqual(expect.arrayContaining(teardown("cx1", dataDir)));
    const st = await done(jobs, "cx1");
    jobs.close();
    expect(st.state).toBe("cancelled");
  });

  it("fails clearly when the inner daemon never answers, and cleans up", async () => {
    const { jobs, calls, dataDir } = setup({ ready: false });
    await jobs.submit(req("nr1"));
    const st = await done(jobs, "nr1");
    expect(st.state).toBe("error");
    expect(st.summary).toMatch(/Docker daemon did not become ready within/);
    expect(joined(calls)).toContain("docker logs --tail 20 ezf-nr1-dind");
    expect(joined(calls)).toEqual(expect.arrayContaining(teardown("nr1", dataDir)));
  });

  it("fails clearly when the sidecar can't start, and cleans up", async () => {
    const { jobs, calls, dataDir } = setup({
      reply: (a) =>
        a[0] === "run" ? { code: 125, stderr: "Unable to find image docker:27-dind" } : undefined,
    });
    await jobs.submit(req("ns1"));
    const st = await done(jobs, "ns1");
    expect(st.state).toBe("error");
    expect(st.summary).toMatch(/could not start the job's Docker daemon.*docker:27-dind/);
    expect(joined(calls)).toEqual(expect.arrayContaining(teardown("ns1", dataDir)));
  });

  /** A purge that lands while the job is still preparing (the daemon is starting). */
  async function purgeWhilePreparing(opts: Parameters<typeof setup>[0], id: string) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // Hold the sidecar's `docker run` until the purge has happened.
    const s = setup({
      ...opts,
      hold: (a) => (a[0] === "run" && a.includes("--privileged") ? gate : undefined),
    });
    await s.jobs.submit(req(id));
    for (let i = 0; i < 200 && !s.calls.some((c) => c[1] === "volume" && c[2] === "create"); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(jobsState(s.jobs, id)).toBe("preparing");
    await s.jobs.purge(id);
    expect(s.jobs.get(id)).toBeUndefined();
    release();
    for (let i = 0; i < 200; i++) {
      if (s.calls.some((c) => c[1] === "volume" && c[2] === "rm")) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    return s;
  }
  const jobsState = (jobs: JobManager, id: string) => jobs.get(id)?.state;

  it("purge while the daemon starts: the sidecar, network and volumes are still removed", async () => {
    const { calls, dataDir } = await purgeWhilePreparing({}, "pp1");
    const all = joined(calls);
    expect(all).toEqual(expect.arrayContaining(teardown("pp1", dataDir)));
    // Never launched the job itself.
    expect(all.some((c) => c.includes("--name ezf-pp1 "))).toBe(false);
  });

  it("purge, then the daemon fails to start: still torn down", async () => {
    const { calls, dataDir } = await purgeWhilePreparing(
      { reply: (a) => (a[0] === "run" ? { code: 125, stderr: "boom" } : undefined) },
      "pf1",
    );
    expect(joined(calls)).toEqual(expect.arrayContaining(teardown("pf1", dataDir)));
  });

  it("after a restart: removes leftovers of lost, finished and unknown jobs with our owner label only", async () => {
    const dataDir = tempDir();
    const state = new StateStore(dataDir);
    const docker = { image: "docker:27-cli", nestedDocker: true };
    state.data.jobs.push(
      {
        status: { id: "gone1", kind: "build", project: "p", state: "running", logBytes: 0 },
        timeoutMinutes: 5,
        docker,
      },
      {
        status: {
          id: "old1",
          kind: "build",
          project: "p",
          state: "passed",
          logBytes: 0,
          finishedAt: new Date().toISOString(),
        },
        timeoutMinutes: 5,
        docker,
      },
    );
    state.save();
    const owner = `label=ezcoder.fleet.dind.owner=${nestedDockerOwner("test-node", dataDir)}`;
    const { jobs, calls } = setup({
      dataDir,
      reply: (a) => {
        if (a.includes("--format") && (a[0] === "ps" || a[1] === "ls")) {
          // Our owner label: old1 (finished) and purged1 (no record). Anything else: not ours.
          return a.includes(owner) ? { stdout: "old1\npurged1\n" } : { stdout: "someone-else\n" };
        }
        if (a[0] === "ps" && a.includes("label=ezcoder.fleet=gone1")) return { stdout: "" };
        return undefined;
      },
    });
    await jobs.init();
    jobs.close();
    expect(jobs.get("gone1")?.state).toBe("lost");
    const all = joined(calls);
    // Every listing is scoped to this node's owner label.
    expect(all.filter((c) => c.includes("--format")).every((c) => c.includes(owner))).toBe(true);
    expect(all).toEqual(
      expect.arrayContaining([
        ...teardown("gone1", dataDir),
        ...teardown("old1", dataDir),
        ...teardown("purged1", dataDir),
      ]),
    );
    expect(all.some((c) => c.includes("someone-else"))).toBe(false);
  });

  it("another node's leftovers (other owner value) are never touched", async () => {
    const dataDir = tempDir();
    const { jobs, calls } = setup({
      dataDir,
      // Only resources without our owner label exist on this Docker host.
      reply: (a) => (a.includes("--format") ? { stdout: "" } : undefined),
    });
    await jobs.init();
    jobs.close();
    const all = joined(calls);
    expect(all.some((c) => /\b(rm|rmi)\b/.test(c))).toBe(false);
  });
});
