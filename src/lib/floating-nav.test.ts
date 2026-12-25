import { describe, expect, it } from "vitest";
import { LISTEN_HREF, activeTab, showsMicButton, showsNavBar } from "./floating-nav";

describe("tab bar visibility", () => {
  it("lights the right tab on the three tab screens", () => {
    expect(activeTab("/dashboard")).toBe("motko");
    expect(activeTab("/jobs")).toBe("jobs");
    expect(activeTab("/jobs/archived")).toBe("jobs");
    expect(activeTab("/money")).toBe("money");
  });
  it("tolerates a trailing slash or query string", () => {
    expect(activeTab("/jobs/")).toBe("jobs");
    expect(activeTab("/money?x=1")).toBe("money");
    expect(activeTab("/dashboard?listen=1")).toBe("motko");
  });
  it("stays on Settings without lighting a tab", () => {
    expect(showsNavBar("/settings")).toBe(true);
    expect(activeTab("/settings")).toBeNull();
  });
  it("is absent where a screen owns its own action", () => {
    for (const p of [
      "/jobs/new",
      "/jobs/new/talk",
      "/jobs/3f2a/run",
      "/jobs/3f2a",
      "/costs/voice",
      "/setup",
      "/q/abc",
      "/c/abc",
      "/i/abc",
      "/login",
      "/signup",
      "/start",
      "/",
    ]) {
      expect(showsNavBar(p), p).toBe(false);
    }
  });
  it("puts the round mic in the bar on Jobs and Money only", () => {
    expect(showsMicButton("/jobs")).toBe(true);
    expect(showsMicButton("/money")).toBe(true);
    expect(showsMicButton("/dashboard")).toBe(false); // the composer has its own
    expect(showsMicButton("/settings")).toBe(false);
  });
  it("opens the assistant already listening", () => {
    expect(LISTEN_HREF).toBe("/dashboard?listen=1");
  });
});
