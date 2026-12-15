/**
 * What a draft quote is called on the dashboard.
 *
 * A name captured by voice lives in `sow_json.customer_name`. The `customers`
 * row it would otherwise come from is only written when the contractor saves or
 * sends from the quote editor -- drafting never creates it (see
 * persist-job-customer.ts, whose callers are the send and save paths). So a call
 * that asked for the name, heard it, and recorded it still showed "Untitled
 * quote" on the dashboard until the contractor opened the quote and pressed
 * Save.
 *
 * The other two places a draft's name is shown already fall back this way:
 * quote/page.tsx and jobs/[id]/page.tsx both read `customer?.name ??
 * sow?.customer_name`. The dashboard row was the odd one out. This is the same
 * precedence, kept in one place.
 *
 * A READ-SIDE FALLBACK, deliberately, rather than creating the customers row at
 * draft time. That would be a write on a path that has never made one, ahead of
 * a send path whose upsert is written to be idempotent against exactly this
 * ("a re-send piles up duplicate customer rows against one job"). Reversible
 * either way; this is the smaller step.
 *
 * `sow` is `unknown` because that is what the dashboard query types
 * `sow_json` as: it is a jsonb column and the shape is not guaranteed.
 */
export function draftQuoteName(
  customerName: string | null | undefined,
  sow: unknown,
): string | null {
  const fromRow = customerName?.trim();
  if (fromRow) return fromRow;

  if (typeof sow === "object" && sow !== null) {
    const captured = (sow as { customer_name?: unknown }).customer_name;
    if (typeof captured === "string" && captured.trim()) return captured.trim();
  }
  return null;
}
