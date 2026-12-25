// STAGE 2 HARD GUARD. Motko-initiated messages to a customer (quote follow-ups,
// deposit requests) are refused for every contractor except an explicit allowlist,
// and the allowlist is empty unless someone sets it. Today that someone is Jacob,
// and the only entry is the Burton Plumbing test account.
//
// Deny by default, and no wildcard: "*", an empty string and an unset variable all
// mean nobody. Turning this on for real accounts is a deliberate, reviewed change
// to the allowlist (BRIEF.md: "turning on ... any customer-messaging feature for a
// real account" is Jacob's decision), never a side effect of a deploy.
//
// This guards what MOTKO starts. A contractor sending their own quote from the app
// is unchanged and does not pass through here.

export const AUTOMATION_SEND_ALLOWLIST_ENV = "MOTKO_AUTOMATION_SEND_CONTRACTOR_IDS";

export class AutomationSendRefused extends Error {
  constructor(contractorId: string) {
    super(
      `Automatic customer messages are not enabled for contractor ${contractorId || "(none)"}. ` +
        `They are limited to the test account until that is changed.`,
    );
    this.name = "AutomationSendRefused";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const automationSendAllowlist = (
  env: Record<string, string | undefined> = process.env,
): string[] =>
  (env[AUTOMATION_SEND_ALLOWLIST_ENV] ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    // Only real contractor ids count. A typo or a "*" must never widen the list.
    .filter((id) => UUID.test(id));

export const automationSendsAllowedFor = (
  contractorId: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean => {
  const id = (contractorId ?? "").trim().toLowerCase();
  return id !== "" && automationSendAllowlist(env).includes(id);
};

export const assertAutomationMaySend = (
  contractorId: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): void => {
  if (!automationSendsAllowedFor(contractorId, env)) throw new AutomationSendRefused(contractorId ?? "");
};
