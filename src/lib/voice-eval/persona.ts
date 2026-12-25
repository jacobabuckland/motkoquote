import type { ContractorStyle, JobSheet } from "./scenario";

// Stage 1 item 1: a simulated contractor driven by a model call.
//
// The persona gets the facts and a style and nothing else. It is NOT told which
// slots Motko needs, what the checklist is, or how the call is scored, so it
// cannot be written to pass. It answers what it is asked, plus whatever its
// style makes it volunteer, and an unprompted gap in its knowledge stays a gap.
//
// Model: an OpenAI chat model, deliberately not the Realtime model under test.
// Same provider family, because no other provider's key is available to this
// harness (recorded in docs/rebuild/DECISIONS.md); a different family is the
// brief's preference and is listed in NEEDS_JACOB.md.
export const PERSONA_MODEL = "gpt-4.1-mini";
export const PERSONA_TEMPERATURE = 0.8;

const STYLE_BRIEF: Record<ContractorStyle, string> = {
  terse:
    "You are terse. Answer exactly what you are asked in as few words as you can, and nothing more. " +
    "Never volunteer a detail you were not asked for.",
  rambling:
    "You ramble. You go round the houses, mention the weather, the customer's dog, last week's job. " +
    "The facts are in there, but you tend to bury them, and you rarely stay on the question asked.",
  volunteers:
    "You are a talker who gives everything up front: when you first describe the job you also say who is " +
    "on it, how it is priced, who is buying the materials, the dates and who the customer is, all in one go.",
  forgetful:
    "You are distracted and forgetful. You often answer only part of a question, or say you will have to " +
    "check, and need asking a second time before you give the answer. You do know the answer on the second ask.",
  "self-correcting":
    "You change your mind out loud. At least once you state a figure or a number and then correct yourself " +
    "('actually no, make that ...'). The corrected value is the one that is true on your job sheet.",
  "answers-early":
    "You answer ahead of the question: when Motko asks one thing you also answer the next thing or two " +
    "that you expect to be asked, so some questions arrive already answered.",
  "yeah-only":
    "You are noncommittal. When asked something you often say just 'yeah', 'right' or 'ok' without giving " +
    "the information, and only give the real answer if the same thing is asked again, more specifically.",
};

export const buildPersonaPrompt = (sheet: JobSheet, style: ContractorStyle): string =>
  [
    "You are a UK tradesperson on a phone call with Motko, an assistant that is taking down details of a job so it can write you a quote.",
    "You know ONLY the facts on your job sheet below. If you are asked something the sheet does not cover, say you don't know or haven't decided. Never invent a fact, a price or a date.",
    "Speak the way people speak on a call: short spoken sentences, no lists, no markdown, no stage directions. One turn at a time.",
    "Answer what you are asked, plus whatever your style makes you volunteer. Do not recite the whole job sheet unprompted unless your style says so.",
    "If Motko says it has everything or is putting the quote together, say a short goodbye such as 'cheers' and nothing else.",
    "Never mention a job sheet, a style, a script or that you are an AI.",
    "",
    `STYLE: ${STYLE_BRIEF[style]}`,
    "",
    "JOB SHEET",
    ...sheet.facts.map((f) => `- ${f}`),
    `- The customer is ${sheet.customerName}.`,
    ...(sheet.lacks.length > 0
      ? ["- You have not worked out some of the figures yet and would say so if asked."]
      : []),
  ].join("\n");

export type PersonaMessage = { role: "assistant" | "user"; content: string };

// What the model is called with. `heard` is what Motko said; the persona's own
// earlier turns are "assistant" messages from its point of view.
export const buildPersonaMessages = (
  sheet: JobSheet,
  style: ContractorStyle,
  transcript: Array<{ speaker: "assistant" | "contractor"; text: string }>,
): Array<{ role: "system" | "user" | "assistant"; content: string }> => [
  { role: "system", content: buildPersonaPrompt(sheet, style) },
  ...transcript.map((t) => ({
    role: t.speaker === "assistant" ? ("user" as const) : ("assistant" as const),
    content: t.text,
  })),
];

export type ChatFn = (
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
) => Promise<string>;

export const personaReply = async (
  chat: ChatFn,
  sheet: JobSheet,
  style: ContractorStyle,
  transcript: Array<{ speaker: "assistant" | "contractor"; text: string }>,
): Promise<string> => {
  const text = (await chat(buildPersonaMessages(sheet, style, transcript))).trim();
  return text.length > 0 ? text : "Yeah.";
};
