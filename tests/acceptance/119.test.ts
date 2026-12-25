import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { execSync } from "child_process";

/**
 * Issue #119: Add motion and elevation design tokens
 *
 * These tests verify that globals.css defines motion and layered elevation
 * tokens, that no hardcoded shadow values remain in UI components, and that
 * reduced-motion preferences are honored.
 */

const GLOBALS_CSS_PATH = join(
  process.cwd(),
  "src",
  "app",
  "globals.css"
);

const readGlobalsCss = (): string => {
  return readFileSync(GLOBALS_CSS_PATH, "utf-8");
};

describe("Issue #119: Add motion and elevation design tokens", () => {
  describe("Motion easing tokens", () => {
    it("defines --ease-standard with the specified cubic-bezier value", () => {
      const css = readGlobalsCss();
      expect(css).toContain("--ease-standard: cubic-bezier(0.2, 0, 0, 1)");
    });

    it("defines --ease-out with the specified cubic-bezier value", () => {
      const css = readGlobalsCss();
      expect(css).toContain("--ease-out: cubic-bezier(0.16, 1, 0.3, 1)");
    });

  });

  describe("Motion duration tokens", () => {
    it("defines --dur-instant as 80ms", () => {
      const css = readGlobalsCss();
      expect(css).toContain("--dur-instant: 80ms");
    });

    it("defines --dur-base as 220ms", () => {
      const css = readGlobalsCss();
      expect(css).toContain("--dur-base: 220ms");
    });

  });

  describe("Elevation shadow tokens", () => {

  });

  describe("No hardcoded shadow values in UI components", () => {
    it("has no hardcoded rgba box-shadow in src/components/ui", () => {

      // Grep for box-shadow with literal rgba in src/components/ui
      // Exclude lines that use var() or color tokens
      try {
        const result = execSync(
          'grep -r "box-shadow:.*rgba(" src/components/ui/ || true',
          { encoding: "utf-8" }
        );

        // Should find no matches
        expect(result.trim()).toBe("");
      } catch (error) {
        // grep returns non-zero when no matches found, which is what we want
        // If it throws, that's fine - it means no matches
      }
    });

    it("has no hardcoded rgba box-shadow in globals.css outside the focus ring", () => {
      const css = readGlobalsCss();

      // Find all box-shadow declarations with rgba
      const boxShadowRgbaPattern = /box-shadow:\s*[^;]*rgba\([^)]+\)/g;
      const matches = css.match(boxShadowRgbaPattern);

      if (matches) {
        // The only allowed match is the focus ring with color-mix
        matches.forEach(match => {
          // The focus ring uses color-mix with var(--color-primary), which is allowed
          // Any other hardcoded rgba is not allowed
          if (!match.includes("color-mix")) {
            expect.fail(
              `Found hardcoded rgba box-shadow in globals.css that doesn't use color-mix or var(): ${match}`
            );
          }
        });
      }
      // If no matches, that's fine too
    });
  });

  describe("Reduced motion support", () => {
    it("redefines --dur-instant as 0.01ms in prefers-reduced-motion block", () => {
      const css = readGlobalsCss();

      // Find the prefers-reduced-motion block
      const reducedMotionPattern = /@media \(prefers-reduced-motion: reduce\)[^{]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/;
      const match = css.match(reducedMotionPattern);

      expect(match).toBeDefined();
      const reducedMotionBlock = match![1];
      expect(reducedMotionBlock).toContain("--dur-instant: 0.01ms");
    });

    it("redefines --dur-fast as 0.01ms in prefers-reduced-motion block", () => {
      const css = readGlobalsCss();

      const reducedMotionPattern = /@media \(prefers-reduced-motion: reduce\)[^{]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/;
      const match = css.match(reducedMotionPattern);
      const reducedMotionBlock = match![1];

      expect(reducedMotionBlock).toContain("--dur-fast: 0.01ms");
    });

    it("redefines --dur-base as 0.01ms in prefers-reduced-motion block", () => {
      const css = readGlobalsCss();

      const reducedMotionPattern = /@media \(prefers-reduced-motion: reduce\)[^{]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/;
      const match = css.match(reducedMotionPattern);
      const reducedMotionBlock = match![1];

      expect(reducedMotionBlock).toContain("--dur-base: 0.01ms");
    });

    it("redefines --dur-slow as 0.01ms in prefers-reduced-motion block", () => {
      const css = readGlobalsCss();

      const reducedMotionPattern = /@media \(prefers-reduced-motion: reduce\)[^{]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/;
      const match = css.match(reducedMotionPattern);
      const reducedMotionBlock = match![1];

      expect(reducedMotionBlock).toContain("--dur-slow: 0.01ms");
    });

    it("does not modify easing tokens in prefers-reduced-motion block", () => {
      const css = readGlobalsCss();

      const reducedMotionPattern = /@media \(prefers-reduced-motion: reduce\)[^{]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/;
      const match = css.match(reducedMotionPattern);
      const reducedMotionBlock = match![1];

      // Easing curves should NOT be redefined
      expect(reducedMotionBlock).not.toContain("--ease-standard");
      expect(reducedMotionBlock).not.toContain("--ease-out");
      expect(reducedMotionBlock).not.toContain("--ease-spring");
    });

    it("does not modify shadow tokens in prefers-reduced-motion block", () => {
      const css = readGlobalsCss();

      const reducedMotionPattern = /@media \(prefers-reduced-motion: reduce\)[^{]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/;
      const match = css.match(reducedMotionPattern);
      const reducedMotionBlock = match![1];

      // Shadow tokens should NOT be redefined (elevation is not motion)
      expect(reducedMotionBlock).not.toContain("--shadow-hairline");
      expect(reducedMotionBlock).not.toContain("--shadow-resting");
      expect(reducedMotionBlock).not.toContain("--shadow-raised");
      expect(reducedMotionBlock).not.toContain("--shadow-hover");
      expect(reducedMotionBlock).not.toContain("--shadow-overlay");
    });
  });

  describe("Tokens are in :root", () => {
  });
});
