// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type * as LayoutModule from "./layout";

vi.mock("./layout", async (importOriginal) => ({
  ...(await importOriginal<typeof LayoutModule>()),
  setLayout: vi.fn(async () => {}),
}));

import { setLayout } from "./layout";
import { LayoutSection } from "./LayoutSection";
import { EmbeddedModal } from "./modal-embed";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe("Settings → Layout (Classic)", () => {
  it("shows Classic chosen by default and switches to Studio", () => {
    render(
      <EmbeddedModal>
        <LayoutSection />
      </EmbeddedModal>,
    );
    const classic = screen.getByRole("radio", { name: "Classic (default)" });
    const studio = screen.getByRole("radio", { name: "Studio: sidebar layout by Ken" });
    expect(classic.getAttribute("aria-checked")).toBe("true");
    expect(studio.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(classic);
    expect(setLayout).not.toHaveBeenCalled();
    fireEvent.click(studio);
    expect(setLayout).toHaveBeenCalledWith("studio");
  });
});
