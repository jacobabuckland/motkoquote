// Kept in its own module because a CLIENT page imports it. It used to live in
// quote.ts, which pulls in the server-only drafting call and now the AI usage
// recorder, and a client bundle must not reach either.

// A guest quote has no row and therefore no id to derive a reference from.
// Generated client-side and carried on the artefact so the same reference
// appears on screen and on the PDF.
export const generateGuestReference = (): string => {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let out = "";
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) out += alphabet[byte % alphabet.length];
    return out;
  }
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
};
