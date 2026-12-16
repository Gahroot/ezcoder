import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);
const buildStep =
  workflow
    .split(/(?=^ {6}- )/m)
    .find((step) => /^ {6}- name: Build framework packages\r?$/m.test(step)) ?? "";

describe("release framework build", () => {
  it("builds all retained packages in dependency order", () => {
    const commands = buildStep.match(/^ {10}pnpm --filter .+$/gm)?.map((line) => line.trim());
    expect(commands).toEqual([
      "pnpm --filter @prestyj/ai build",
      "pnpm --filter @prestyj/agent build",
      "pnpm --filter @prestyj/core build",
      "pnpm --filter @prestyj/pixel build",
      "pnpm --filter @prestyj/protocol build",
      "pnpm --filter @prestyj/engine build",
      "pnpm --filter @prestyj/cli build",
    ]);
  });

  it("uses bash so intermediate failures stop Windows releases", () => {
    expect(buildStep).toMatch(/^ {8}shell: bash\s*$/m);
  });

  it("builds Pixel before the CLI in both clean-checkout CI jobs", () => {
    const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
    const steps = ci
      .split(/(?=^ {6}- )/m)
      .filter((step) => /^ {6}- name: Build framework packages\r?$/m.test(step));
    expect(steps).toHaveLength(2);
    for (const [index, step] of steps.entries()) {
      const commands = step.match(/^ {10}pnpm --filter .+$/gm)?.map((line) => line.trim());
      const expected = [
        "pnpm --filter @prestyj/ai build",
        "pnpm --filter @prestyj/agent build",
        "pnpm --filter @prestyj/core build",
        "pnpm --filter @prestyj/pixel build",
        "pnpm --filter @prestyj/protocol build",
        "pnpm --filter @prestyj/engine build",
        "pnpm --filter @prestyj/cli build",
      ];
      if (index === 0) expected.push("pnpm --filter @prestyj/boss build");
      expect(commands).toEqual(expected);
      expect(step).toMatch(/^ {8}shell: bash\s*$/m);
    }
  });
});

describe("release platform matrix", () => {
  it("ships Linux deb + rpm from the oldest supported Ubuntu, never AppImage", () => {
    expect(workflow).toMatch(
      /^ {10}- platform: ubuntu-22\.04\r?\n {12}args: "--bundles deb,rpm"\r?$/m,
    );
    expect(workflow).not.toMatch(/--bundles [^"\n]*appimage/i);
  });
});

describe("release macOS signing", () => {
  const step = (name) =>
    workflow.split(/(?=^ {6}- )/m).find((s) => s.includes(`- name: ${name}\n`)) ?? "";
  const appleSecrets = [
    "APPLE_CERTIFICATE",
    "APPLE_CERTIFICATE_PASSWORD",
    "APPLE_SIGNING_IDENTITY",
    "KEYCHAIN_PASSWORD",
    "APPLE_ID",
    "APPLE_PASSWORD",
    "APPLE_TEAM_ID",
  ];

  it("stops the release before building when any Apple signing secret is missing", () => {
    const check = step("Require macOS signing secrets");
    const createRelease = workflow.slice(
      workflow.indexOf("  create-release:"),
      workflow.indexOf("\n  release:"),
    );
    expect(createRelease).toContain(check);
    for (const name of appleSecrets) {
      expect(check).toContain(`${name}: \${{ secrets.${name} }}`);
    }
    expect(check).toMatch(/Missing macOS signing secrets/);
    expect(check).toMatch(/exit 1/);
  });

  it("never falls back to an ad-hoc signature", () => {
    expect(workflow).not.toMatch(/APPLE_SIGNING_IDENTITY=-/);
    expect(workflow).not.toMatch(/HAS_APPLE_CERT/);
    for (const name of [
      "Import Apple Developer certificate (macOS)",
      "Sign nested bundle binaries (macOS)",
    ]) {
      expect(step(name)).toMatch(/^ {8}if: runner\.os == 'macOS'\r?$/m);
    }
  });

  it("checks the built app passes Gatekeeper before the draft can publish", () => {
    const verify = step("Verify Developer ID signature and notarization (macOS)");
    expect(verify).toContain('grep -qx "TeamIdentifier=$APPLE_TEAM_ID"');
    expect(verify).toContain('xcrun stapler validate "$app"');
    expect(verify).toContain("spctl --assess --type execute");
    expect(workflow.indexOf("uses: tauri-apps/tauri-action")).toBeLessThan(
      workflow.indexOf("- name: Verify Developer ID signature and notarization (macOS)"),
    );
    expect(workflow).toMatch(/publish:\r?\n {4}needs: \[create-release, release\]/);
  });

  it("notarizes and staples the downloadable DMG, not just the app inside it", () => {
    const name = "Notarize and staple the DMG, then replace it on the draft (macOS)";
    const dmg = step(name);
    expect(dmg).toContain("if: runner.os == 'macOS'");
    expect(dmg).toContain('xcrun notarytool submit "$dmg"');
    expect(dmg).toContain('xcrun stapler staple "$dmg"');
    expect(dmg).toContain("spctl --assess --type open --context context:primary-signature");
    expect(dmg).toContain("releases/$RELEASE_ID/assets?name=$asset_name");
    expect(workflow.indexOf("uses: tauri-apps/tauri-action")).toBeLessThan(
      workflow.indexOf(`- name: ${name}`),
    );
  });
});
