import { inflateSync } from "node:zlib";

// Reads the visible text out of a RENDERED PDF, so an assertion is about what
// lands on the page rather than about the props that produced it.
//
// The documents embed their own fonts (Archivo, Hanken Grotesk), so glyphs are
// written as 2-byte glyph ids, not as characters. Each font carries a
// ToUnicode map; this reads those, follows each `/Fn size Tf` in the content
// streams, and turns the glyph ids back into text.

type Obj = { dict: string; stream: Buffer | null };

const parseObjects = (buffer: Buffer): Map<number, Obj> => {
  const raw = buffer.toString("latin1");
  const objects = new Map<number, Obj>();
  for (const match of raw.matchAll(/(\d+) 0 obj([\s\S]*?)endobj/g)) {
    const body = match[2] ?? "";
    const streamAt = body.indexOf("stream");
    const dict = streamAt === -1 ? body : body.slice(0, streamAt);
    let stream: Buffer | null = null;
    if (streamAt !== -1) {
      const data = body.slice(streamAt + "stream".length).replace(/^\r?\n/, "");
      const bytes = Buffer.from(data.replace(/\r?\nendstream\s*$/, ""), "latin1");
      try {
        stream = inflateSync(bytes);
      } catch {
        stream = bytes;
      }
    }
    objects.set(Number(match[1]), { dict, stream });
  }
  return objects;
};

const parseToUnicode = (cmap: string): Map<number, string> => {
  const map = new Map<number, string>();
  const text = (hex: string): string => {
    let out = "";
    for (let i = 0; i + 3 < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return out;
  };
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f\s]+)>/g)) {
      map.set(parseInt(pair[1] ?? "0", 16), text((pair[2] ?? "").replace(/\s+/g, "")));
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const from = parseInt(range[1] ?? "0", 16);
      const to = parseInt(range[2] ?? "0", 16);
      const start = parseInt(range[3] ?? "0", 16);
      for (let code = from; code <= to; code++) map.set(code, String.fromCharCode(start + code - from));
    }
  }
  return map;
};

export const renderedPdfText = (buffer: Buffer): string => {
  const objects = parseObjects(buffer);

  // Font resource name -> its ToUnicode map.
  const fonts = new Map<string, Map<number, string>>();
  for (const resource of buffer.toString("latin1").matchAll(/\/(F\d+)\s+(\d+) 0 R/g)) {
    const font = objects.get(Number(resource[2]));
    const ref = font?.dict.match(/\/ToUnicode\s+(\d+) 0 R/);
    const cmap = ref ? objects.get(Number(ref[1]))?.stream : null;
    if (cmap) fonts.set(resource[1] ?? "", parseToUnicode(cmap.toString("latin1")));
  }

  const words: string[] = [];
  for (const { stream } of objects.values()) {
    if (!stream) continue;
    const content = stream.toString("latin1");
    if (!/\bTf\b/.test(content)) continue;
    let current: Map<number, string> | undefined;
    for (const token of content.matchAll(/\/(F\d+)\s+[\d.]+\s+Tf|\[([^\]]*)\]\s*TJ|<([0-9A-Fa-f]+)>\s*Tj/g)) {
      if (token[1]) {
        current = fonts.get(token[1]);
        continue;
      }
      const hexes = token[2] !== undefined ? [...token[2].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1] ?? "") : [token[3] ?? ""];
      for (const hex of hexes) {
        for (let i = 0; i + 3 < hex.length; i += 4) {
          const code = parseInt(hex.slice(i, i + 4), 16);
          words.push(current?.get(code) ?? "");
        }
      }
    }
  }
  return words.join("");
};
