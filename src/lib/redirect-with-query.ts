import { redirect } from "next/navigation";

type Params = Record<string, string | string[] | undefined>;

// Where a retired URL goes, with every query parameter it arrived with. Used by
// /chat and /motko, which became Home: an old bookmark or in-app link keeps its
// parameters instead of silently dropping them.
export const withQuery = (to: string, params: Params): string => {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) qs.append(key, v);
  }
  const text = qs.toString();
  return text ? `${to}?${text}` : to;
};

export const redirectWithQuery = async (to: string, searchParams: Promise<Params>): Promise<never> =>
  redirect(withQuery(to, await searchParams));
