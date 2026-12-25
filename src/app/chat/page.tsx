import { redirectWithQuery } from "@/lib/redirect-with-query";

// Home is the assistant now. This URL stays so old links keep working, and it
// keeps whatever query string it was opened with.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await redirectWithQuery("/dashboard", searchParams);
}
