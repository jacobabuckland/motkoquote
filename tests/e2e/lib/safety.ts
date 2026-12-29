/**
 * Journeys that SEND (a quote, a chase, a contract) may only run where nothing
 * can reach a real customer or take real money. Refuse otherwise.
 *
 * Allowed: Stripe unset or a test-mode key (sk_test_), Resend unset or an
 * explicit no-op key ("noop" / re_noop...), Twilio unset, and a base URL that
 * is local or a motko-test deployment. Anything else throws.
 */
export const assertSafeToSend = (env: NodeJS.ProcessEnv, base: string): void => {
  const problems: string[] = [];
  const host = new URL(base).hostname;
  if (!(host === "localhost" || host === "127.0.0.1" || /motko-test|-git-.*vercel\.app$/.test(host))) {
    problems.push(`base URL ${host} is not local or a test deployment`);
  }
  const stripe = env.STRIPE_SECRET_KEY;
  if (stripe && !stripe.startsWith("sk_test_")) problems.push("STRIPE_SECRET_KEY is not a test-mode key (sk_test_...)");
  const resend = env.RESEND_API_KEY;
  if (resend && !/^(noop|re_noop)/.test(resend)) problems.push("RESEND_API_KEY is set to something other than a no-op key");
  if (env.TWILIO_AUTH_TOKEN && env.TWILIO_TEST_MODE !== "1") problems.push("TWILIO_AUTH_TOKEN is set without TWILIO_TEST_MODE=1");
  if (problems.length) throw new Error(`Refusing to run send journeys: ${problems.join("; ")}.`);
};
