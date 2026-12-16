import { describe, expect, it } from "vitest";
import {
  AUTOMATION_SEND_ALLOWLIST_ENV,
  AutomationSendRefused,
  assertAutomationMaySend,
  automationSendAllowlist,
  automationSendsAllowedFor,
} from "./guard";

const TEST_ACCOUNT = "11111111-1111-4111-8111-111111111111";
const SOMEONE_ELSE = "22222222-2222-4222-8222-222222222222";
const env = (value?: string) => (value === undefined ? {} : { [AUTOMATION_SEND_ALLOWLIST_ENV]: value });

describe("the automation send guard", () => {
  it("refuses everyone when nothing is configured", () => {
    expect(automationSendsAllowedFor(TEST_ACCOUNT, env())).toBe(false);
    expect(() => assertAutomationMaySend(TEST_ACCOUNT, env())).toThrow(AutomationSendRefused);
  });

  it("allows the listed test account and refuses any other account", () => {
    const configured = env(TEST_ACCOUNT);
    expect(automationSendsAllowedFor(TEST_ACCOUNT, configured)).toBe(true);
    expect(automationSendsAllowedFor(SOMEONE_ELSE, configured)).toBe(false);
    expect(() => assertAutomationMaySend(SOMEONE_ELSE, configured)).toThrow(AutomationSendRefused);
    expect(() => assertAutomationMaySend(TEST_ACCOUNT, configured)).not.toThrow();
  });

  it("has no wildcard, and a typo or blank never widens the list", () => {
    for (const bad of ["*", "all", "true", "1", "", " ", ",", "not-a-uuid", `${TEST_ACCOUNT}x`]) {
      expect(automationSendsAllowedFor(SOMEONE_ELSE, env(bad))).toBe(false);
      expect(automationSendsAllowedFor(TEST_ACCOUNT, env(bad))).toBe(false);
    }
    expect(automationSendAllowlist(env("*, ,junk"))).toEqual([]);
  });

  it("refuses a missing or empty contractor id even if the list is non-empty", () => {
    const configured = env(TEST_ACCOUNT);
    for (const none of [null, undefined, "", "   "]) {
      expect(automationSendsAllowedFor(none, configured)).toBe(false);
    }
  });

  it("matches ids regardless of case and spacing, and a list can name several", () => {
    const configured = env(` ${TEST_ACCOUNT.toUpperCase()} , ${SOMEONE_ELSE} `);
    expect(automationSendsAllowedFor(TEST_ACCOUNT, configured)).toBe(true);
    expect(automationSendsAllowedFor(SOMEONE_ELSE, configured)).toBe(true);
    expect(automationSendsAllowedFor("33333333-3333-4333-8333-333333333333", configured)).toBe(false);
  });
});
