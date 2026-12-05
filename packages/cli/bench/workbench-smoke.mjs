// Run after building the workspace engine and CLI. Uses their existing Playwright cache only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, inflateSync } from "node:zlib";

const cli = fileURLToPath(new URL("../dist/workbench-cli.js", import.meta.url));
const engine = createRequire(new URL("../../engine/package.json", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = `<!doctype html><meta charset="utf-8"><title>Workbench smoke</title>
<button type="button">Save</button><p role="status">Not saved</p>
<script>
  const status = document.querySelector("p");
  if (localStorage.getItem("smoke-saved") === "yes") status.textContent = "Saved after reopen";
  document.querySelector("button").onclick = () => {
    localStorage.setItem("smoke-saved", "yes");
    status.textContent = "Saved";
  };
</script>`;

function browserCache() {
  const configured = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (configured === "0") return configured; // Existing package-local cache.
  if (configured) return resolve(process.env.INIT_CWD || process.cwd(), configured);
  const cache =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches")
      : process.platform === "win32"
        ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
        : process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return resolve(cache, "ms-playwright");
}

function assertPng(png) {
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG signature");
  assert.equal(png.readUInt32BE(8), 13, "IHDR length");
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, "PNG dimensions");
  const data = [];
  let ended = false;
  for (let offset = 8; offset < png.length;) {
    const end = offset + 12 + png.readUInt32BE(offset);
    assert(end <= png.length, "Truncated PNG chunk");
    const chunk = png.subarray(offset + 4, end - 4);
    assert.equal(crc32(chunk), png.readUInt32BE(end - 4), "PNG chunk checksum");
    const type = chunk.toString("ascii", 0, 4);
    if (type === "IDAT") data.push(chunk.subarray(4));
    if (type === "IEND") {
      assert.equal(chunk.length, 4, "IEND length");
      assert.equal(end, png.length, "IEND must be the last chunk");
      ended = true;
    }
    offset = end;
  }
  assert(ended && data.length > 0, "Incomplete PNG");
  assert(inflateSync(Buffer.concat(data), { maxOutputLength: 16 * 1024 * 1024 }).length > 0);
}

async function main() {
  const engineDist = new URL("../../engine/dist/workbench/run.js", import.meta.url);
  await Promise.all([access(cli), access(engineDist)]).catch(() => {
    throw new Error(
      "Build the current @prestyj/engine and @prestyj/cli before running this smoke.",
    );
  });
  let playwright;
  try {
    playwright = engine.resolve("playwright");
  } catch {
    throw new Error("Workbench smoke needs the engine's existing Playwright and cached Chromium.");
  }

  const cwd = await mkdtemp(join(root, ".workbench-smoke-"));
  try {
    const [home, tmp, artifacts] = ["home", "tmp", "artifacts"].map((dir) => join(cwd, dir));
    await Promise.all([home, tmp, artifacts].map((dir) => mkdir(dir)));
    const env = {
      PATH: process.env.PATH,
      ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      APPDATA: home,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      XDG_CACHE_HOME: home,
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      PLAYWRIGHT_BROWSERS_PATH: browserCache(),
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
      // Don't write Playwright's validation marker into the real cache.
      PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS: "1",
    };
    const run = (args, input) =>
      new Promise((done, fail) => {
        const child = execFile(
          process.execPath,
          args,
          { cwd, env, timeout: 25_000 },
          (err, stdout, stderr) => {
            if (err && typeof err.code !== "number")
              fail(new Error(`Child did not exit normally: ${err.message}`));
            else done({ code: err?.code ?? 0, stdout, stderr });
          },
        );
        child.stdin.on("error", (err) => {
          if (err.code !== "EPIPE") fail(err);
        });
        child.stdin.end(input);
      });

    // Unlike the Workbench launcher, this exact headless launch cannot fall back to system Chrome.
    const preflight = await run([
      "-e",
      `require(process.argv[1]).chromium.launch({ headless: true, timeout: 10_000 })
        .then(async (browser) => { console.log(browser.version()); await browser.close(); })
        .catch((err) => { console.error(err.message.split("\\n")[0]); process.exitCode = 1; });`,
      playwright,
    ]);
    if (preflight.code !== 0) {
      throw new Error(
        `Cached Chromium required (no installs/downloads): ${preflight.stderr.trim()}`,
      );
    }
    console.log(`Chromium ${preflight.stdout.trim()} (cache only)`);

    const help = await run([cli, "batch", "--help"]);
    assert.equal(help.code, 0, help.stderr);
    assert.match(help.stdout, /workbench batch --url/);
    assert.match(help.stdout, /--require-journey/);
    console.log("PASS batch --help (exit 0)");

    let afterFailureRequests = 0;
    await using server = createServer((req, res) => {
      if (req.url === "/after-failure") afterFailureRequests++;
      res.writeHead(req.url === "/" ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
      res.end(req.url === "/" ? fixture : "");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}`;
    const batch = async (steps, options, exitCode) => {
      const result = await run(
        [cli, "batch", "--url", url, "--artifacts", artifacts, ...options],
        JSON.stringify({ steps }),
      );
      assert.equal(result.code, exitCode, `Unexpected exit:\n${result.stdout}${result.stderr}`);
      return { result: JSON.parse(result.stdout), stderr: result.stderr };
    };
    const open = { op: "open", path: "/" };
    const click = { op: "click", target: { role: "button", name: "Save", exact: true } };
    const visible = (text) => ({ op: "assert", target: { text, exact: true } });
    const journey = [open, click, visible("Saved"), open, visible("Saved after reopen")];
    const { result: saved } = await batch(journey, ["--require-journey"], 0);
    assert.equal(saved.ok, true);
    assert.equal(saved.proof, "ui-journey");
    assert.deepEqual(
      saved.steps.map(({ op, ok, evidence }) => ({ op, ok, evidence })),
      journey.map(({ op }) => ({ op, ok: true, evidence: "ui" })),
    );
    console.log("PASS ui-journey: Save was visible before and after reopen (exit 0)");

    const { result: failed } = await batch(
      [
        open,
        click,
        visible("Wrong assertion"),
        { op: "open", path: "/after-failure" },
        { op: "screenshot" },
      ],
      ["--compact"],
      1,
    );
    assert.equal(failed.ok, false);
    assert.equal(failed.proof, "failed");
    assert.equal(failed.steps, 3, "Batch did not stop at the failed assertion");
    assert.equal(afterFailureRequests, 0, "Later navigation ran after failure");
    const step = failed.observations.at(-1);
    assert.equal(step.step, 3);
    assert.equal(step.op, "assert");
    assert.match(step.error, /waitFor: Timeout/);
    assert(failed.failureEvidence?.screenshot?.path, "Missing failure screenshot");
    const pngPath = await realpath(failed.failureEvidence.screenshot.path);
    assert(
      pngPath.startsWith(`${await realpath(artifacts)}${sep}`),
      "Screenshot escaped artifact root",
    );
    const png = await readFile(pngPath);
    assertPng(png);
    console.log(
      `PASS wrong assertion: fail-fast at step 3 with valid ${png.length}-byte PNG (exit 1)`,
    );

    const { result: observed, stderr } = await batch(
      [open, { op: "inspect", target: { role: "status" }, read: "text" }],
      ["--compact", "--require-journey"],
      1,
    );
    assert.equal(observed.ok, true);
    assert.equal(observed.proof, "observation");
    assert.deepEqual(observed.observations.at(-1), {
      step: 2,
      op: "inspect",
      evidence: "observation",
      result: "Not saved",
    });
    assert.match(stderr, /Expected real UI journey proof; got observation\./);
    console.log(
      "PASS observation succeeded in a fresh context but did not satisfy --require-journey (exit 1)",
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (err) {
  console.error(`Workbench smoke failed: ${err.message}`);
  process.exitCode = 1;
}
