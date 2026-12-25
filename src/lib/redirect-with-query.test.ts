import { describe, expect, it } from "vitest";
import { withQuery } from "./redirect-with-query";

describe("withQuery", () => {
  it("keeps every parameter, including repeats", () => {
    expect(withQuery("/dashboard", { a: "1", b: ["x", "y"] })).toBe("/dashboard?a=1&b=x&b=y");
  });
  it("adds nothing when there are no parameters", () => {
    expect(withQuery("/dashboard", {})).toBe("/dashboard");
    expect(withQuery("/dashboard", { a: undefined })).toBe("/dashboard");
  });
});
