import { describe, expect, it } from "vitest";
import { activeTab, showsMicButton, showsNavBar } from "./floating-nav";

describe("floating nav visibility", () => {
  it("shows on the four tabs and lights the right one", () => {
    expect(activeTab("/dashboard")).toBe("home");
    expect(activeTab("/jobs")).toBe("jobs");
    expect(activeTab("/jobs/archived")).toBe("jobs");
    expect(activeTab("/money")).toBe("money");
    expect(activeTab("/settings")).toBe("settings");
  });
  it("tolerates a trailing slash or query string", () => {
    expect(activeTab("/jobs/")).toBe("jobs");
    expect(activeTab("/money?x=1")).toBe("money");
  });
  it("stays on chat and the voice hub without lighting a tab", () => {
    expect(showsNavBar("/chat")).toBe(true);
    expect(showsNavBar("/motko")).toBe(true);
    expect(activeTab("/chat")).toBeNull();
  });
  it("is absent where a screen owns its own action", () => {
    for (const p of [
      "/jobs/new",
      "/jobs/new/talk",
      "/jobs/3f2a/run",
      "/jobs/3f2a",
      "/q/abc",
      "/c/abc",
      "/i/abc",
      "/login",
      "/setup",
      "/",
    ]) {
      expect(showsNavBar(p), p).toBe(false);
    }
  });
  it("floats the mic on Home and Jobs only", () => {
    expect(showsMicButton("/dashboard")).toBe(true);
    expect(showsMicButton("/jobs")).toBe(true);
    expect(showsMicButton("/money")).toBe(false);
    expect(showsMicButton("/settings")).toBe(false);
    expect(showsMicButton("/motko")).toBe(false);
  });
});
