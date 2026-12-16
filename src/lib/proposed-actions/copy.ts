// DRAFT COPY for the two quote follow-ups. Not live: nothing sends until Jacob has
// approved these words (docs/rebuild/NEEDS_JACOB.md, item 3), and the send guard
// refuses every account but the test account regardless.
//
// Written in the trade's name, in plain UK English, and kept to what is true:
// no amount (a follow-up is not a price), no promise about availability, no
// pressure and no deadline Motko has invented. The customer can always just reply.
// The text message ends with the opt-out the quote's own channel already honours.

export type FollowUpCopyInput = {
  step: 1 | 2;
  channel: "sms" | "email";
  tradeName: string; // how the contractor signs: a name or a business name
  customerFirstName: string | null;
};

export type FollowUpCopy = { subject: string | null; body: string };

const greeting = (first: string | null): string => (first && first.trim() ? `Hi ${first.trim()}` : "Hello");

export const followUpCopy = ({ step, channel, tradeName, customerFirstName }: FollowUpCopyInput): FollowUpCopy => {
  const name = tradeName.trim();
  const hello = greeting(customerFirstName);
  const line =
    step === 1
      ? `Just checking that you got the quote I sent over. If you have any questions about it, reply here and I'll come back to you.`
      : `Following up on the quote I sent last week. If you'd like to go ahead, or you'd like anything changed, just let me know.`;

  if (channel === "sms") {
    return { subject: null, body: `${hello}, it's ${name}. ${line} Reply STOP to stop messages.` };
  }
  return {
    subject: step === 1 ? `Your quote from ${name}` : `Following up on your quote from ${name}`,
    body: `${hello},\n\n${line}\n\nThanks,\n${name}`,
  };
};
