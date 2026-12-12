// Desktop release state machine. No write command is reachable from the build
// workflow except draft creation and non-clobbering draft asset uploads.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
  statSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const repo = "Gahroot/ezcoder";
const root = `repos/${repo}`;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sha = /^[a-f0-9]{40}$/;
const id = /^[1-9]\d*$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const platforms = ["ubuntu-latest", "macos-latest", "windows-latest"];
const suffixes = {
  macOS: [".dmg", ".app.tar.gz"],
  Windows: [".msi", "-setup.exe"],
  Linux: [".deb", ".rpm"],
};
const bundleTypes = Object.values(suffixes).flat();
const updater = {
  "darwin-aarch64": ".app.tar.gz",
  "darwin-aarch64-app": ".app.tar.gz",
  "windows-x86_64": ".msi",
  "windows-x86_64-msi": ".msi",
  "windows-x86_64-nsis": "-setup.exe",
  "linux-x86_64": ".deb",
  "linux-x86_64-deb": ".deb",
  "linux-x86_64-rpm": ".rpm",
};
const spine = ["agent", "ai", "boss", "cli", "core", "engine", "pixel", "protocol"];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const text = (program, args) =>
  execFileSync(program, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
const gh = (...args) => text("gh", args);
const api = (path) => JSON.parse(gh("api", path));
const list = (path) => JSON.parse(gh("api", "--paginate", "--slurp", path));
const git = (...args) => text("git", args);
const sourceURL = (ctx) => `https://github.com/${repo}/tree/${ctx.sha}`;
const source = (ctx, path) => git("show", `${ctx.sha}:${path}`);
const jsonSource = (ctx, path) => JSON.parse(source(ctx, path));
const output = (key, value) =>
  writeFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`, { flag: "a" });
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function validateIdentity(tag, commit, releaseId) {
  requireThat(
    typeof tag === "string" && tag.startsWith("v") && stable.test(tag.slice(1)),
    "Expected a stable vX.Y.Z tag",
  );
  requireThat(
    typeof commit === "string" && sha.test(commit),
    "Expected an exact lowercase 40-character commit SHA",
  );
  requireThat(
    releaseId === undefined || (typeof releaseId === "string" && id.test(releaseId)),
    "Expected a numeric draft ID",
  );
  return {
    repo,
    tag,
    sha: commit,
    version: tag.slice(1),
    ...(releaseId === undefined ? {} : { releaseId }),
  };
}

function context(build, needId = true) {
  const e = process.env;
  requireThat(e.GITHUB_REPOSITORY === repo, "Not the canonical release repository");
  requireThat(
    build
      ? e.GITHUB_EVENT_NAME === "push" &&
          e.GITHUB_REF === `refs/tags/${e.RELEASE_TAG}` &&
          e.RELEASE_SHA === e.GITHUB_SHA
      : e.GITHUB_EVENT_NAME === "workflow_dispatch" && e.GITHUB_REF === "refs/heads/main",
    "Expected a tag push for build or a dispatch from main for promotion",
  );
  return validateIdentity(e.RELEASE_TAG, e.RELEASE_SHA, needId ? (e.RELEASE_ID ?? "") : undefined);
}

export function checkTagRefs(ctx, lines) {
  const refs = new Map(
    lines
      .trim()
      .split("\n")
      .map((line) => line.split("\t"))
      .map(([commit, ref]) => [ref, commit]),
  );
  const tag = `refs/tags/${ctx.tag}`;
  requireThat(
    refs.has(tag) && (refs.get(`${tag}^{}`) ?? refs.get(tag)) === ctx.sha,
    "Remote tag does not resolve to the exact SHA",
  );
}

function checkTag(ctx) {
  const tagRef = `refs/tags/${ctx.tag}`;
  const remote = git("ls-remote", "--exit-code", "origin", tagRef, `${tagRef}^{}`);
  checkTagRefs(ctx, remote);
  git("fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main");
  git("merge-base", "--is-ancestor", ctx.sha, "refs/remotes/origin/main");
  const object = git("rev-parse", tagRef);
  requireThat(
    remote.split("\n").includes(`${object}\t${tagRef}`) && git("cat-file", "-t", object) === "tag",
    "Expected the exact annotated remote tag",
  );
  const locks = git("cat-file", "-p", object)
    .split("\n")
    .filter((line) => line.startsWith("npm-lock: "));
  requireThat(
    locks.length === 1 && digest.test(locks[0].slice(10)),
    "Tag must contain one npm-lock: sha256 digest",
  );
  const conf = jsonSource(ctx, "ezcoder-app/src-tauri/tauri.conf.json");
  const cargo = source(ctx, "ezcoder-app/src-tauri/Cargo.toml").split(/^\[/m)[1];
  const lock = source(ctx, "ezcoder-app/src-tauri/Cargo.lock")
    .split(/^\[\[package\]\]$/m)
    .find((entry) => /^name = "ezcoder-app"$/m.test(entry));
  requireThat(
    [
      conf.version,
      jsonSource(ctx, "ezcoder-app/package.json").version,
      cargo?.match(/^version = "([^"]+)"$/m)?.[1],
      lock?.match(/^version = "([^"]+)"$/m)?.[1],
    ].every((version) => version === ctx.version),
    "Tag does not match all desktop version files",
  );
  return { key: conf.plugins.updater.pubkey, npmDigest: locks[0].slice(10) };
}

export function checkJobs(jobs, required) {
  for (const name of required) {
    const matches = jobs.filter((job) => job.name === name);
    requireThat(
      matches.length === 1 &&
        matches[0].status === "completed" &&
        matches[0].conclusion === "success",
      `Missing or unsuccessful job: ${name}`,
    );
  }
  requireThat(
    jobs.length === required.length,
    "Unexpected jobs; update the release gate for the workflow layout",
  );
}

function workflowId(workflow) {
  const result = api(`${root}/actions/workflows/${workflow}`);
  requireThat(
    result.path === `.github/workflows/${workflow}` && id.test(String(result.id)),
    "Unexpected workflow identity",
  );
  return result.id;
}

function runJobs(run) {
  return list(
    `${root}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
  ).flatMap((page) => page.jobs);
}

function successfulRun(run, expected) {
  requireThat(
    run &&
      Object.entries(expected).every(([key, value]) => run[key] === value) &&
      run.head_repository?.full_name === repo &&
      run.repository?.full_name === repo &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      id.test(String(run.run_attempt)),
    "Required workflow run is missing, mismatched, or unsuccessful",
  );
}

function checkCI(ctx) {
  const workflow_id = workflowId("ci.yml");
  const expected = { workflow_id, head_sha: ctx.sha, head_branch: "main", event: "push" };
  const runs = api(
    `${root}/actions/workflows/${workflow_id}/runs?head_sha=${ctx.sha}&branch=main&event=push&per_page=1`,
  );
  const run = runs.workflow_runs[0];
  successfulRun(run, expected);
  checkJobs(
    runJobs(run),
    platforms.flatMap((os) => [`${os} · node 24.x`, `app · ${os}`]),
  );
  return buildIdentity(String(run.id), String(run.run_attempt));
}

function releaseAssets(ctx) {
  return list(`${root}/releases/${ctx.releaseId}/assets?per_page=100`).flat();
}

function release(ctx, mustBeDraft = false) {
  const result = api(`${root}/releases/${ctx.releaseId}`);
  requireThat(
    String(result.id) === ctx.releaseId &&
      result.tag_name === ctx.tag &&
      result.target_commitish === ctx.sha &&
      result.prerelease === false &&
      typeof result.draft === "boolean" &&
      result.body?.includes(sourceURL(ctx)) &&
      (!mustBeDraft || result.draft),
    "Release ID is not the expected stable release",
  );
  return result;
}

async function draft(ctx) {
  checkTag(ctx);
  checkCI(ctx);
  const existing = list(`${root}/releases?per_page=100`)
    .flat()
    .filter((entry) => entry.tag_name === ctx.tag);
  requireThat(existing.length <= 1, "Multiple releases claim this tag");
  let notes = "Download the installer for your platform from the assets below.";
  if (!existing.length) {
    try {
      notes = text("node", [".github/ci/release-notes.mjs", ctx.tag]);
    } catch {
      console.warn("No in-app release notes; using installer guidance");
    }
  }
  const found =
    existing[0] ??
    JSON.parse(
      gh(
        "api",
        "-X",
        "POST",
        `${root}/releases`,
        "-f",
        `tag_name=${ctx.tag}`,
        "-f",
        `target_commitish=${ctx.sha}`,
        "-f",
        `name=ezcoder ${ctx.tag}`,
        "-f",
        `body=${notes}\n\nCorresponding source: ${sourceURL(ctx)}`,
        "-F",
        "draft=true",
        "-F",
        "prerelease=false",
      ),
    );
  const picked = { ...ctx, releaseId: String(found.id) };
  validateIdentity(picked.tag, picked.sha, picked.releaseId);
  release(picked, true);
  requireThat(
    releaseAssets(picked).length === 0,
    "Draft already has assets; refusing to overwrite",
  );
  output("draft_id", picked.releaseId);
}

function stage(version, os, paths, dir) {
  requireThat(
    stable.test(version) &&
      version === process.env.TAURI_VERSION &&
      Object.hasOwn(suffixes, os) &&
      Array.isArray(paths),
    "Invalid staging inputs",
  );
  mkdirSync(dir);
  for (const suffix of suffixes[os].flatMap((entry) =>
    entry === ".dmg" ? [entry] : [entry, `${entry}.sig`],
  )) {
    const matches = paths.filter((path) => path.endsWith(suffix));
    requireThat(matches.length === 1, `Expected one Tauri artifact ending in ${suffix}`);
    let name = basename(matches[0]).replaceAll(" ", ".");
    if (suffix.startsWith(".app.tar.gz")) name = `EZ.Coder_${version}_aarch64${suffix}`;
    requireThat(
      safeAsset(name) && versionedAsset(name, version, suffix),
      `Unexpected Tauri artifact name: ${name}`,
    );
    copyFileSync(matches[0], join(dir, name));
  }
}

const safeAsset = (name) => /^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(name);

// RPM filenames use hyphen-delimited versions; Tauri's other bundles use underscores.
const versionedAsset = (name, version, suffix) =>
  suffix.startsWith(".rpm") ? name.includes(`-${version}-`) : name.includes(`_${version}_`);

export function layout(names, version) {
  const binaries = {};
  for (const suffix of bundleTypes) {
    const matches = names.filter(
      (name) => safeAsset(name) && versionedAsset(name, version, suffix) && name.endsWith(suffix),
    );
    requireThat(matches.length === 1, `Expected one versioned ${suffix} asset`);
    binaries[suffix] = matches[0];
  }
  const expected = [
    "latest.json",
    ...Object.values(binaries),
    ...Object.entries(binaries)
      .filter(([type]) => type !== ".dmg")
      .map(([, name]) => `${name}.sig`),
  ];
  requireThat(
    equal([...names].sort(), expected.sort()),
    "Unexpected, duplicate, or missing release assets",
  );
  return binaries;
}

export function assetLock(assets, version) {
  layout(
    assets.map((asset) => asset.name),
    version,
  );
  const out = assets.map(({ id: assetId, name, size, state, digest: hash }) => {
    requireThat(
      Number.isSafeInteger(assetId) &&
        id.test(String(assetId)) &&
        state === "uploaded" &&
        Number.isSafeInteger(size) &&
        size > 0 &&
        digest.test(hash),
      `Asset ${name} has incomplete GitHub metadata`,
    );
    return { id: assetId, name, size, digest: hash };
  });
  requireThat(new Set(out.map((asset) => asset.id)).size === out.length, "Duplicate asset IDs");
  return out.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

async function hashStream(stream, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest(encoding);
}

async function checkBytes(path, locked) {
  requireThat(
    statSync(path).size === locked.size &&
      `sha256:${await hashStream(createReadStream(path), "sha256", "hex")}` === locked.digest,
    `Asset bytes do not match lock: ${locked.name}`,
  );
}

const assetURL = (ctx, name) => `https://github.com/${repo}/releases/download/${ctx.tag}/${name}`;
const signatureText = (dir, name) => readFileSync(join(dir, `${name}.sig`), "utf8");

function makeManifest(ctx, binaries, dir, notes) {
  return {
    version: ctx.version,
    pub_date: new Date().toISOString(),
    notes,
    platforms: Object.fromEntries(
      Object.entries(updater).map(([key, suffix]) => {
        const name = binaries[suffix];
        return [key, { url: assetURL(ctx, name), signature: signatureText(dir, name) }];
      }),
    ),
  };
}

function unwrapMinisign(wrapped) {
  requireThat(
    typeof wrapped === "string" && wrapped.trim().length <= 8192,
    "Invalid Tauri minisign envelope",
  );
  const bytes = Buffer.from(wrapped.trim(), "base64");
  requireThat(
    bytes.length && bytes.toString("base64") === wrapped.trim(),
    "Invalid Tauri minisign base64",
  );
  return bytes;
}

export function verifyMinisign(dir, name, wrapped, key) {
  const keyPath = join(dir, "minisign.pub");
  const signaturePath = join(dir, "minisign.sig");
  writeFileSync(keyPath, unwrapMinisign(key));
  writeFileSync(signaturePath, unwrapMinisign(wrapped));
  try {
    execFileSync("minisign", [
      "-V",
      "-q",
      "-p",
      keyPath,
      "-x",
      signaturePath,
      "-m",
      join(dir, name),
    ]);
  } finally {
    rmSync(keyPath);
    rmSync(signaturePath);
  }
}

export function checkUpdater(ctx, assets, dir, key) {
  const binaries = layout(
    assets.map((asset) => asset.name),
    ctx.version,
  );
  const manifest = read(join(dir, "latest.json"));
  const expected = makeManifest(ctx, binaries, dir, "");
  requireThat(
    manifest.version === ctx.version &&
      manifest.platforms &&
      equal(Object.keys(manifest.platforms).sort(), Object.keys(updater).sort()),
    "Unexpected updater version or platforms",
  );
  for (const [platform, entry] of Object.entries(expected.platforms)) {
    requireThat(
      manifest.platforms[platform]?.url === entry.url &&
        manifest.platforms[platform]?.signature === entry.signature,
      `Unexpected updater URL or detached signature for ${platform}`,
    );
  }
  for (const [suffix, name] of Object.entries(binaries)) {
    if (suffix !== ".dmg") verifyMinisign(dir, name, signatureText(dir, name), key);
  }
}

function downloadAssets(assets, dir) {
  mkdirSync(dir);
  return (async () => {
    for (const asset of assets) {
      const path = join(dir, asset.name);
      const fd = createWriteStream(path, { flags: "wx" });
      // gh handles GitHub's authenticated asset API/redirect without putting tokens in URLs.
      const child = spawn(
        "gh",
        ["api", `${root}/releases/assets/${asset.id}`, "-H", "Accept: application/octet-stream"],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const finished = new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) =>
          code === 0 ? resolve() : reject(new Error(`Asset download failed: ${asset.name}`)),
        );
      });
      await Promise.all([pipeline(child.stdout, fd), finished]);
      await checkBytes(path, asset);
    }
  })();
}

async function registryFetch(path) {
  const response = await fetch(`https://registry.npmjs.org/${path}`, {
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
    headers: { "cache-control": "no-cache" },
  });
  requireThat(response.ok && response.body, `npm registry returned ${response.status} for ${path}`);
  return response;
}

export function npmRecord(name, version, manifest) {
  const tarball = `${name}/-/${name.split("/")[1]}-${version}.tgz`;
  requireThat(
    manifest.name === name &&
      manifest.version === version &&
      stable.test(version) &&
      manifest.dist?.tarball === `https://registry.npmjs.org/${tarball}` &&
      /^sha512-[A-Za-z0-9+/]{86}==$/.test(manifest.dist.integrity),
    `Invalid npm identity or dist.integrity for ${name}@${version}`,
  );
  return { name, version, integrity: manifest.dist.integrity };
}

async function npmIdentity(ctx, resolve) {
  return Promise.all(
    spine.map(async (pkg) => {
      const { name, version, private: isPrivate } = jsonSource(ctx, `packages/${pkg}/package.json`);
      requireThat(
        name === `@prestyj/${pkg}` && !isPrivate && stable.test(version),
        `Unexpected stable source package ${pkg}`,
      );
      return resolve(pkg, name, version);
    }),
  );
}

export function npmDigest(records) {
  return `sha256:${createHash("sha256").update(JSON.stringify(records)).digest("hex")}`;
}

async function localNpmDigest(dir) {
  requireThat(dir, "Provide a directory containing the verified npm tarballs");
  const records = await npmIdentity(
    { sha: git("rev-parse", "HEAD") },
    async (pkg, name, version) => {
      const integrity = await hashStream(
        createReadStream(join(dir, `prestyj-${pkg}-${version}.tgz`)),
        "sha512",
        "base64",
      );
      return { name, version, integrity: `sha512-${integrity}` };
    },
  );
  console.log(`npm-lock: ${npmDigest(records)}`);
}

async function npmLock(ctx, expectedDigest, requireLatest = true) {
  const records = await npmIdentity(ctx, async (pkg, name, version) => {
    const selector = requireLatest ? "latest" : version;
    const manifest = await (await registryFetch(`${encodeURIComponent(name)}/${selector}`)).json();
    const record = npmRecord(name, version, manifest);
    const response = await registryFetch(`${name}/-/${pkg}-${version}.tgz`);
    requireThat(
      `sha512-${await hashStream(Readable.fromWeb(response.body), "sha512", "base64")}` ===
        record.integrity,
      `npm tarball integrity mismatch for ${name}@${version}`,
    );
    return record;
  });
  requireThat(
    npmDigest(records) === expectedDigest,
    "Stable npm bytes differ from the tagged tarball lock",
  );
}

function buildIdentity(run, attempt) {
  requireThat(id.test(run) && id.test(attempt), "Invalid workflow run/attempt");
  return { run, attempt };
}

function artifactName(ctx, attempt) {
  return `desktop-evidence-${ctx.releaseId}-attempt-${attempt}`;
}

async function assemble(ctx, dir) {
  const { key, npmDigest: expectedNpm } = checkTag(ctx);
  const ci = checkCI(ctx);
  const draft = release(ctx, true);
  requireThat(releaseAssets(ctx).length === 0, "Draft already has assets; refusing to overwrite");
  const files = readdirSync(dir);
  const binaries = layout([...files, "latest.json"], ctx.version);
  writeFileSync(
    join(dir, "latest.json"),
    JSON.stringify(makeManifest(ctx, binaries, dir, draft.body), null, 2),
    { flag: "wx" },
  );
  checkUpdater(
    ctx,
    [...files, "latest.json"].map((name) => ({ name })),
    dir,
    key,
  );
  for (const name of [...files, "latest.json"]) {
    release(ctx, true);
    const path = join(dir, name);
    const response = await fetch(
      `https://uploads.github.com/${root}/releases/${ctx.releaseId}/assets?name=${encodeURIComponent(name)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${process.env.GH_TOKEN}`,
          "content-type": "application/octet-stream",
          "content-length": String(statSync(path).size),
        },
        body: Readable.toWeb(createReadStream(path)),
        duplex: "half",
        redirect: "error",
        signal: AbortSignal.timeout(300_000),
      },
    );
    requireThat(
      response.status === 201,
      `Failed to upload draft asset ${name}: HTTP ${response.status}`,
    );
    await response.body?.cancel();
  }
  release(ctx, true);
  const assets = assetLock(releaseAssets(ctx), ctx.version);
  for (const asset of assets) await checkBytes(join(dir, asset.name), asset);
  await downloadAssets(assets, "draft-readback");
  checkUpdater(ctx, assets, "draft-readback", key);
  const build = buildIdentity(process.env.GITHUB_RUN_ID, process.env.GITHUB_RUN_ATTEMPT);
  writeFileSync(
    "desktop-evidence.json",
    JSON.stringify({ schema: 1, ...ctx, build, ci, assets, npm: expectedNpm }, null, 2),
    { flag: "wx" },
  );
  output("evidence_name", artifactName(ctx, build.attempt));
  writeFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `Draft ID: \`${ctx.releaseId}\`; tag: \`${ctx.tag}\`; SHA: \`${ctx.sha}\`; build run: \`${build.run}\`.\n`,
    { flag: "a" },
  );
}

function buildEvidence(ctx) {
  const runId = process.env.BUILD_RUN_ID;
  requireThat(id.test(runId), "Expected a numeric build run ID");
  const workflow_id = workflowId("release.yml");
  const run = api(`${root}/actions/runs/${runId}`);
  successfulRun(run, { workflow_id, head_sha: ctx.sha, head_branch: ctx.tag, event: "push" });
  requireThat(
    String(run.id) === runId && run.path === ".github/workflows/release.yml",
    "Unexpected build run provenance",
  );
  checkJobs(runJobs(run), [
    "Prepare draft",
    ...["macos-latest", "windows-latest", "ubuntu-22.04"].map((os) => `Build · ${os}`),
    "Lock verified draft",
  ]);
  const build = buildIdentity(runId, String(run.run_attempt));
  const artifacts = list(`${root}/actions/runs/${runId}/artifacts?per_page=100`)
    .flatMap((page) => page.artifacts)
    .filter((artifact) => artifact.name === artifactName(ctx, build.attempt));
  requireThat(
    artifacts.length === 1,
    "Missing or ambiguous evidence for this exact draft and build attempt",
  );
  const artifact = artifacts[0];
  requireThat(
    artifact.expired === false && id.test(String(artifact.id)) && digest.test(artifact.digest),
    "Evidence artifact is expired or has no ID/digest",
  );
  return { build, artifactId: String(artifact.id), artifactDigest: artifact.digest };
}

export function checkEvidence(ctx, report, build, ci, assets, npm) {
  requireThat(
    equal(report, { schema: 1, ...ctx, build, ci, assets, npm }),
    "Evidence does not match the exact build, draft, asset lock, or npm integrity lock",
  );
}

async function gate(ctx, mode, dir) {
  const { key, npmDigest: expectedNpm } = checkTag(ctx);
  if (mode === "resolve") {
    release(ctx);
    checkCI(ctx);
    const evidence = buildEvidence(ctx);
    output("artifact_id", evidence.artifactId);
    output("artifact_digest", evidence.artifactDigest);
    return;
  }
  const evidence = buildEvidence(ctx);
  requireThat(
    evidence.artifactId === process.env.EVIDENCE_ID &&
      evidence.artifactDigest === process.env.EVIDENCE_DIGEST,
    "Build attempt/evidence changed during promotion",
  );
  const report = read("evidence/desktop-evidence.json");
  const ci = checkCI(ctx);
  if (mode === "macOS" || mode === "Windows") {
    // The native runners have no draft access/write token. Verify the exact
    // downloaded bytes staged by the verification job against build evidence.
    const assets = assetLock(
      report.assets.map((asset) => ({ ...asset, state: "uploaded" })),
      ctx.version,
    );
    checkEvidence(ctx, report, evidence.build, ci, assets, expectedNpm);
    const binaries = layout(
      assets.map((asset) => asset.name),
      ctx.version,
    );
    for (const suffix of suffixes[mode]) {
      await checkBytes(
        join(dir, binaries[suffix]),
        assets.find((asset) => asset.name === binaries[suffix]),
      );
    }
    return;
  }
  const result = release(ctx);
  const assets = assetLock(releaseAssets(ctx), ctx.version);
  checkEvidence(ctx, report, evidence.build, ci, assets, expectedNpm);
  // A public replay verifies the same immutable npm versions even if latest moved on.
  await npmLock(ctx, expectedNpm, result.draft);
  if (mode === "verify") {
    await downloadAssets(assets, dir);
    checkUpdater(ctx, assets, dir, key);
  } else {
    requireThat(equal(checkCI(ctx), ci), "CI attempt changed during promotion");
    requireThat(checkTag(ctx).npmDigest === expectedNpm, "Tag lock changed during promotion");
    const current = release(ctx);
    requireThat(
      equal(assetLock(releaseAssets(ctx), ctx.version), assets),
      "Asset lock changed before promotion",
    );
    // Only this command may publish. Never rewrite a public release on replay.
    requireThat(
      current.draft === result.draft,
      "Release state changed during promotion; rerun to verify",
    );
    if (current.draft)
      gh(
        "api",
        "-X",
        "PATCH",
        `${root}/releases/${ctx.releaseId}`,
        "-F",
        "draft=false",
        "-f",
        "make_latest=true",
      );
    await verifyPublic(ctx, assets, current.draft);
  }
}

async function verifyPublic(ctx, assets, justPromoted) {
  const manifest = assets.find(({ name }) => name === "latest.json");
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      requireThat(
        !release(ctx).draft && equal(assetLock(releaseAssets(ctx), ctx.version), assets),
        "Public release state/lock mismatch",
      );
      const urls = [assetURL(ctx, "latest.json")];
      const latest = api(`${root}/releases/latest`);
      if (String(latest.id) === ctx.releaseId)
        urls.push(`https://github.com/${repo}/releases/latest/download/latest.json`);
      else requireThat(!justPromoted, "Newly promoted release is not latest");
      for (const url of urls) {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(30_000),
          headers: { "cache-control": "no-cache" },
        });
        requireThat(
          response.ok &&
            response.body &&
            `sha256:${await hashStream(Readable.fromWeb(response.body), "sha256", "hex")}` ===
              manifest.digest,
          `Public updater bytes do not match lock: ${url}`,
        );
      }
      for (const asset of assets.filter((entry) => entry !== manifest)) {
        const response = await fetch(assetURL(ctx, asset.name), {
          signal: AbortSignal.timeout(300_000),
        });
        requireThat(
          response.ok &&
            response.body &&
            `sha256:${await hashStream(Readable.fromWeb(response.body), "sha256", "hex")}` ===
              asset.digest,
          `Public asset bytes do not match lock: ${asset.name}`,
        );
      }
      console.log(`Verified public release ${ctx.tag} (ID ${ctx.releaseId})`);
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      console.warn(`Public release verification: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, arg] = process.argv.slice(2);
  try {
    switch (command) {
      case "npm-lock":
        await localNpmDigest(arg);
        break;
      case "npm-verify": {
        const ctx = validateIdentity(arg, git("rev-parse", "HEAD"));
        await npmLock(ctx, checkTag(ctx).npmDigest, false);
        console.log(`Verified registry tarballs for ${ctx.tag}`);
        break;
      }
      case "draft":
        await draft(context(true, false));
        break;
      case "stage":
        stage(
          process.env.RELEASE_TAG.slice(1),
          process.env.RUNNER_OS,
          JSON.parse(process.env.TAURI_ARTIFACTS),
          arg,
        );
        break;
      case "assemble":
        await assemble(context(true), arg);
        break;
      case "resolve":
      case "verify":
      case "macOS":
      case "Windows":
      case "promote":
        await gate(context(false), command, arg);
        break;
      default:
        throw new Error("Unknown release command");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
