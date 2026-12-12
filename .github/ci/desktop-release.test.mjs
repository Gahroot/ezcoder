import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assetLock,
  checkJobs,
  checkUpdater,
  npmDigest,
  validateIdentity,
} from "./desktop-release.mjs";

const executable = fileURLToPath(new URL("./desktop-release.mjs", import.meta.url));
const tag = "v1.2.3";
const version = "1.2.3";
const repo = "Gahroot/ezcoder";
const types = [".dmg", ".app.tar.gz", ".msi", "-setup.exe", ".deb", ".rpm"];
const binary = (type) =>
  type === ".rpm" ? "EZ-Coder-1.2.3-1.x86_64.rpm" : `EZ.Coder_1.2.3_x64${type}`;
const names = [
  "latest.json",
  ...types.map(binary),
  ...types.slice(1).map((type) => `${binary(type)}.sig`),
];
const sha256 = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const integrity = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "desktop-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("strict identities and complete matrix, not a green overall status alone", () => {
  for (const invalid of ["v1.2.3-rc.1", "v01.2.3", "main", "v1.2.3\n"]) {
    assert.throws(() => validateIdentity(invalid, "a".repeat(40), "42"), /stable/);
  }
  assert.throws(() => validateIdentity(tag, "abcd", "42"), /exact/);
  assert.throws(() => validateIdentity(tag, "a".repeat(40), "42/other"), /numeric/);
  assert.throws(
    () =>
      checkJobs(
        [{ name: "Linux", status: "completed", conclusion: "success" }],
        ["Linux", "Windows"],
      ),
    /Windows/,
  );
  assert.throws(
    () => checkJobs([{ name: "Windows", status: "completed", conclusion: "skipped" }], ["Windows"]),
    /Windows/,
  );
});

test("verifies actual Tauri-wrapped minisign bytes, not just matching signature text", (t) => {
  const dir = temp(t);
  const pub = join(dir, "public");
  const secret = join(dir, "secret");
  execFileSync("minisign", ["-G", "-W", "-p", pub, "-s", secret], { stdio: "ignore" });
  const key = readFileSync(pub).toString("base64");
  const signed = {};
  for (const type of types.slice(1)) {
    const name = binary(type);
    const path = join(dir, name);
    writeFileSync(path, `fixture binary ${type}`);
    execFileSync("minisign", ["-S", "-s", secret, "-m", path], { stdio: "ignore" });
    const signature = readFileSync(`${path}.minisig`).toString("base64");
    writeFileSync(`${path}.sig`, signature);
    signed[type] = {
      url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
      signature,
    };
  }
  const platforms = {
    "darwin-aarch64": signed[".app.tar.gz"],
    "darwin-aarch64-app": signed[".app.tar.gz"],
    "windows-x86_64": signed[".msi"],
    "windows-x86_64-msi": signed[".msi"],
    "windows-x86_64-nsis": signed["-setup.exe"],
    "linux-x86_64": signed[".deb"],
    "linux-x86_64-deb": signed[".deb"],
    "linux-x86_64-rpm": signed[".rpm"],
  };
  const manifest = join(dir, "latest.json");
  const check = () =>
    checkUpdater(
      { tag, version },
      names.map((name) => ({ name })),
      dir,
      key,
    );
  writeFileSync(manifest, JSON.stringify({ version, platforms }));
  check();
  writeFileSync(
    manifest,
    JSON.stringify({
      version,
      platforms: {
        ...platforms,
        "darwin-aarch64": { ...signed[".app.tar.gz"], url: "https://evil.example/file" },
      },
    }),
  );
  assert.throws(check, /URL or detached signature/);
  writeFileSync(manifest, JSON.stringify({ version, platforms }));
  writeFileSync(join(dir, binary(".rpm")), "tampered rpm with original matching manifest and .sig");
  assert.throws(check, /minisign/);
});

const jobs = (names) => ({
  jobs: names.map((name) => ({ name, status: "completed", conclusion: "success" })),
});

function fixture(t) {
  const dir = temp(t);
  const script = (path, content, options) => writeFileSync(join(dir, path), content, options);
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Release Test");
  git("config", "user.email", "release-test@example.invalid");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "ezcoder-app/src-tauri"), { recursive: true });
  mkdirSync(join(dir, "evidence"));
  script("ezcoder-app/package.json", JSON.stringify({ version }));
  script(
    "ezcoder-app/src-tauri/tauri.conf.json",
    JSON.stringify({ version, plugins: { updater: { pubkey: "unused by final metadata gate" } } }),
  );
  script(
    "ezcoder-app/src-tauri/Cargo.toml",
    `[package]\nname = "ezcoder-app"\nversion = "${version}"\n`,
  );
  script(
    "ezcoder-app/src-tauri/Cargo.lock",
    `[[package]]\nname = "ezcoder-app"\nversion = "${version}"\n`,
  );
  const npm = ["agent", "ai", "boss", "cli", "core", "engine", "pixel", "protocol"].map((pkg) => {
    const name = `@prestyj/${pkg}`;
    mkdirSync(join(dir, "packages", pkg), { recursive: true });
    script(`packages/${pkg}/package.json`, JSON.stringify({ name, version }));
    return { name, version, integrity: integrity(`tarball for ${name}`) };
  });
  git("add", ".");
  git("commit", "-qm", "release fixture");
  const sha = git("rev-parse", "HEAD");
  git("remote", "add", "origin", dir);
  git("update-ref", "refs/remotes/origin/main", sha);
  git("tag", "-a", tag, "-m", `npm-lock: ${npmDigest(npm)}`);
  const ctx = validateIdentity(tag, sha, "42");
  const assets = names.map((name, i) => ({
    name,
    id: i + 100,
    state: "uploaded",
    size: Buffer.byteLength(name),
    digest: sha256(name),
  }));
  const run = {
    head_sha: sha,
    event: "push",
    status: "completed",
    conclusion: "success",
    run_attempt: 2,
    repository: { full_name: repo },
    head_repository: { full_name: repo },
  };
  const state = {
    release: {
      id: 42,
      tag_name: tag,
      target_commitish: sha,
      prerelease: false,
      draft: true,
      body: `https://github.com/${repo}/tree/${sha}`,
    },
    assets,
    ci: { ...run, id: 7, workflow_id: 2, head_branch: "main" },
    ciJobs: jobs(
      ["ubuntu-latest", "macos-latest", "windows-latest"].flatMap((os) => [
        `${os} · node 24.x`,
        `app · ${os}`,
      ]),
    ),
    build: {
      ...run,
      id: 8,
      workflow_id: 3,
      head_branch: tag,
      path: ".github/workflows/release.yml",
    },
    buildJobs: jobs([
      "Prepare draft",
      "Build · macos-latest",
      "Build · windows-latest",
      "Build · ubuntu-22.04",
      "Lock verified draft",
    ]),
    artifact: {
      id: 9,
      digest: sha256("artifact"),
      expired: false,
      name: "desktop-evidence-42-attempt-2",
    },
    npm,
  };
  script(
    "evidence/desktop-evidence.json",
    JSON.stringify({
      schema: 1,
      ...ctx,
      build: { run: "8", attempt: "2" },
      ci: { run: "7", attempt: "2" },
      assets: assetLock(assets, version),
      npm: npmDigest(npm),
    }),
  );
  script(
    "gh",
    `#!/usr/bin/env node
    const fs = require('node:fs');
    const state = JSON.parse(fs.readFileSync('state.json'));
    const a = process.argv.slice(2);
    const path = a.find((arg) => arg.startsWith('repos/'))?.replace('repos/Gahroot/ezcoder/', '');
    let result;
    if (a[a.indexOf('-X') + 1] === 'POST' && a.includes('-X')) {
      if (path !== 'releases' || !a.includes('draft=true') || !a.includes('prerelease=false') || a.some((arg) => arg.startsWith('make_latest='))) process.exit(2);
      if (!a.some((arg) => arg.startsWith('body=') && arg.includes(state.release.body))) process.exit(2);
      fs.appendFileSync('writes', 'DRAFT\\n');
      result = state.release;
    } else if (path?.startsWith('releases?')) result = [[]];
    else if (a.includes('-X')) {
      if (path !== 'releases/42' || a[a.indexOf('-X') + 1] !== 'PATCH' || !a.includes('draft=false') || !a.includes('make_latest=true')) process.exit(2);
      fs.appendFileSync('writes', 'PATCH\\n');
      state.release.draft = false;
      fs.writeFileSync('state.json', JSON.stringify(state));
      result = state.release;
    } else if (path === 'releases/42' || path === 'releases/latest') result = state.release;
    else if (path?.startsWith('releases/42/assets?')) result = [state.assets];
    else if (path === 'actions/workflows/ci.yml') result = { id: 2, path: '.github/workflows/ci.yml' };
    else if (path === 'actions/workflows/release.yml') result = { id: 3, path: '.github/workflows/release.yml' };
    else if (path?.startsWith('actions/workflows/2/runs?')) result = { workflow_runs: [state.ci] };
    else if (path?.startsWith('actions/runs/7/attempts/2/jobs?')) result = [state.ciJobs];
    else if (path === 'actions/runs/8') result = state.build;
    else if (path?.startsWith('actions/runs/8/attempts/2/jobs?')) result = [state.buildJobs];
    else if (path?.startsWith('actions/runs/8/artifacts?')) result = [{ artifacts: [state.artifact] }];
    else throw new Error('Unexpected gh command: ' + a.join(' '));
    console.log(JSON.stringify(result));
  `,
    { mode: 0o755 },
  );
  script(
    "mock-fetch.mjs",
    `import { readFileSync } from 'node:fs';
    const state = JSON.parse(readFileSync('state.json'));
    globalThis.fetch = async (url) => {
      if (url.startsWith('https://registry.npmjs.org/')) {
        for (const item of state.npm) {
          const path = item.name + '/-/' + item.name.split('/')[1] + '-' + item.version + '.tgz';
          if (url.endsWith(path)) return new Response(state.badTarball ? 'tampered' : 'tarball for ' + item.name);
          if (url.endsWith(encodeURIComponent(item.name) + '/' + item.version) ||
              (!state.latestMoved && url.endsWith(encodeURIComponent(item.name) + '/latest')))
            return Response.json({ ...item, dist: { integrity: item.integrity, tarball: 'https://registry.npmjs.org/' + path } });
        }
      }
      if (url === 'https://github.com/Gahroot/ezcoder/releases/download/v1.2.3/latest.json' || url === 'https://github.com/Gahroot/ezcoder/releases/latest/download/latest.json') return new Response('latest.json');
      if (url.startsWith('https://github.com/Gahroot/ezcoder/releases/download/v1.2.3/')) {
        const name = url.split('/').at(-1);
        if (state.assets.some((asset) => asset.name === name)) return new Response(name);
      }
      throw new Error('Unexpected fetch: ' + url);
    };
  `,
  );
  const runGate = (env = {}, command = "promote", ...args) =>
    spawnSync(process.execPath, ["--import", "./mock-fetch.mjs", executable, command, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: repo,
        GITHUB_OUTPUT: join(dir, "outputs"),
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF: "refs/heads/main",
        RELEASE_TAG: tag,
        RELEASE_SHA: sha,
        RELEASE_ID: "42",
        BUILD_RUN_ID: "8",
        EVIDENCE_ID: "9",
        EVIDENCE_DIGEST: sha256("artifact"),
        ...env,
      },
    });
  return {
    state,
    runGate,
    writePackFiles: () => {
      mkdirSync(join(dir, "packed"));
      for (const { name, version } of npm)
        script(
          `packed/${name.replace("@prestyj/", "prestyj-")}-${version}.tgz`,
          `tarball for ${name}`,
        );
    },
    save: () => script("state.json", JSON.stringify(state)),
    writes: () => {
      try {
        return readFileSync(join(dir, "writes"), "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return "";
        throw error;
      }
    },
  };
}

test("promotes an exact draft once and only verifies on replay", (t) => {
  const f = fixture(t);
  f.save();
  for (let i = 0; i < 2; i++) {
    const result = f.runGate();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Verified public release v1.2.3/);
    f.state.release.draft = false;
    f.state.latestMoved = true;
    f.save();
  }
  assert.equal(f.writes(), "PATCH\n");
});

test("fails closed on wrong dispatch, input mismatch, moved assets, npm tamper, missing platform and wrong build", (t) => {
  const f = fixture(t);
  f.save();
  const reject = (pattern, env) => {
    const result = f.runGate(env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
    assert.equal(f.writes(), "");
  };
  reject(/exact draft and build attempt/, { RELEASE_ID: "41" });
  reject(/does not resolve/, { RELEASE_SHA: "a".repeat(40) });
  reject(/dispatch/, { GITHUB_REF: "refs/heads/other" });
  reject(/changed during promotion/, { EVIDENCE_ID: "10" });
  f.state.assets[0].digest = sha256("modified");
  f.save();
  reject(/asset lock/);
  f.state.assets[0].digest = sha256(names[0]);
  f.state.badTarball = true;
  f.save();
  reject(/npm tarball integrity mismatch/);
  f.state.badTarball = false;
  f.state.ciJobs.jobs.at(-1).conclusion = "skipped";
  f.save();
  reject(/Missing or unsuccessful job: app · windows-latest/);
  f.state.ciJobs.jobs.at(-1).conclusion = "success";
  f.state.build.head_branch = "main";
  f.save();
  reject(/mismatched/);
});

test("locks the locally smoke-tested tarballs and creates only a private draft before npm exists", (t) => {
  const f = fixture(t);
  f.state.assets = [];
  f.state.badTarball = true;
  f.save();
  f.writePackFiles();
  const lock = f.runGate({}, "npm-lock", "packed");
  assert.equal(lock.status, 0, lock.stderr);
  assert.equal(lock.stdout.trim(), `npm-lock: ${npmDigest(f.state.npm)}`);
  const buildEnv = {
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: `refs/tags/${tag}`,
    GITHUB_SHA: f.state.ci.head_sha,
  };
  const denied = f.runGate(buildEnv, "promote");
  assert.notEqual(denied.status, 0);
  assert.equal(f.writes(), "");
  const draft = f.runGate(buildEnv, "draft");
  assert.equal(draft.status, 0, draft.stderr);
  assert.equal(f.writes(), "DRAFT\n");
});
