// A page that does not exist, or one that is not yours to see. Both read the
// same on purpose: it says nothing about whether someone else's job is there.
// Customers land here from /q, /c and /i links too, so it points nowhere inside
// the app.
export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-4 px-5 pb-6 pt-page-safe">
      <h1 className="display text-3xl">We can&apos;t find that</h1>
      <p className="text-lg text-ink-2">
        The link may be wrong or out of date. Check it, or ask the person who sent it to you to
        send it again.
      </p>
    </main>
  );
}
