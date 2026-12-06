import { copyFile, writeFile } from "node:fs/promises";
import path from "node:path";

export async function fakeGeminiAcp(cwd: string, scenario = "pro"): Promise<string> {
  // Node runs the fixture named "acp" with the client's exact argv, including on Windows.
  await copyFile(
    new URL("../subscription/__fixtures__/fake-agy.cjs", import.meta.url),
    path.join(cwd, "acp"),
  );
  await writeFile(path.join(cwd, "scenario"), scenario);
  return process.execPath;
}
