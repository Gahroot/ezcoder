// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const motion = vi.hoisted(() => ({ allowed: true }));
vi.mock("./studio-ticker", () => ({ studioMotionAllowed: () => motion.allowed }));

import { NolanPowerBanner, noticeTimeline } from "./NolanPowerBanner";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  motion.allowed = true;
});

describe("NolanPowerBanner", () => {
  it("says it in ASCII lettering, with no card or mark around it", () => {
    motion.allowed = false;
    const { container } = render(<NolanPowerBanner mode="on" onDone={() => undefined} />);
    const words = container.querySelector("pre.ascii.nolan-power-words");
    expect(words?.textContent).toMatch(/[░▒▓█]/);
    expect(container.querySelector(".nolan-power-banner, canvas")).toBeNull();
  });

  it("goes by itself once the words have crumbled away", () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    render(<NolanPowerBanner mode="off" onDone={onDone} />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(onDone).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("holds the words on screen between gathering in and crumbling out", () => {
    const { start, rest, end } = noticeTimeline("NOLAN IS OFF");
    expect(start).toBeLessThan(rest);
    expect(rest).toBeLessThan(end);
  });
});
