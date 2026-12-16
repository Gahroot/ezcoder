import { describe, expect, it } from "vitest";
import { trayModeTarget } from "./tray-mode-target";

describe("trayModeTarget", () => {
  it("routes every tray mode item to a Classic workspace mode and entry view", () => {
    expect(trayModeTarget("new-chat")).toEqual({ mode: "chat", entryView: "chats" });
    expect(trayModeTarget("new-code")).toEqual({ mode: "code", entryView: "projects" });
    expect(trayModeTarget("new-motion")).toEqual({ mode: "motion", entryView: "motion" });
    expect(trayModeTarget("play")).toEqual({ mode: "code", entryView: "projects" });
    expect(trayModeTarget("new-goal")).toEqual({ mode: "code", entryView: "projects" });
  });
});
