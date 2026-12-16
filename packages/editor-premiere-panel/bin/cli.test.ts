import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/installer.js", () => ({
  installCepPanel: vi.fn(() => ({ installedTo: "mock-cep", copiedFiles: 1 })),
  installUxpPlugin: vi.fn(() => ({ installedTo: "mock-uxp", copiedFiles: 1 })),
  enableDebugMode: vi.fn(() => ({ perVersion: {}, notes: [] })),
}));

afterEach(() => vi.restoreAllMocks());

describe("Premiere panel CLI launch instructions", () => {
  it.each([["--help"], ["install"], ["install", "--cep"]].map((args) => ({ args })))(
    "prints interactive instructions for $args",
    async ({ args }) => {
      vi.resetModules();
      vi.spyOn(process, "argv", "get").mockReturnValue(["node", "cli.js", ...args]);
      const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

      await import("./cli.js");

      const text = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      expect(text).toMatch(/run:? `?ezeditor`?(?:\n| in a terminal)/i);
      expect(text).toMatch(/type your editing request in the (?:ezeditor )?session/i);
      expect(text).not.toMatch(/ezeditor\s+(?:--host|--prompt|")/);
    },
  );
});
