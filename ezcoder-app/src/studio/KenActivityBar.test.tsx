// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NolanActivityBar } from "./NolanActivityBar";
import { theme } from "./theme";

const baseProps = {
  runStartTs: null,
  tokens: 1234,
};

describe("NolanActivityBar", () => {
  it("leads with the working ring and shimmers in Nolan's existing color", () => {
    const { container } = render(<NolanActivityBar {...baseProps} />);
    const well = container.querySelector<HTMLElement>(".g");
    expect(well?.dataset.status).toBe("run");
    expect(well?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    const label = screen.getByText("Nolan is thinking…");
    expect(label.classList.contains("shimmer-text")).toBe(true);
    expect(label.style.getPropertyValue("--shimmer-base")).toBe(theme.nolan);
  });

  it("matches the main bar's running row, with Stop left to the composer's send key", () => {
    const { container } = render(<NolanActivityBar {...baseProps} />);
    expect(container.querySelector(".task-activity > .statusrow.running")).toBeTruthy();
    expect(screen.getByTitle("Output tokens").textContent).toBe("1,234 tok");
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
  });
});
