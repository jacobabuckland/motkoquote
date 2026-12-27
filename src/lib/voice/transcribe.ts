import { actionableError } from "@/lib/actionable-error";
import { TRANSCRIPTION_LANGUAGE, TRANSCRIPTION_MODEL } from "@/lib/models";
import type { AiUsageContext } from "@/lib/ai-usage/context";
import { recordAiUsage } from "@/lib/ai-usage/record";
import { usageFromOpenAi } from "@/lib/ai-usage/estimate";

// The shared half of every "turn this recording into text" server action. The
// callers decide WHO may do it (talk-first capture needs the voice_v2 flag; the
// assistant's dictation needs only a signed-in contractor); this decides what a
// valid recording is and what comes back.

// ~24 kbps opus puts a 150 s take near 450 KB, inside the 1 MB server-action
// body limit. Anything larger is refused rather than silently truncated.
export const MAX_AUDIO_BYTES = 900_000;

export const transcribeAudioForm = async (
  formData: FormData,
  fallbackName: string,
  usage?: AiUsageContext,
): Promise<{ text: string }> => {
  const audio = formData.get("audio");
  if (!(audio instanceof Blob) || audio.size === 0) throw new Error("No audio received");
  if (audio.size > MAX_AUDIO_BYTES) {
    throw actionableError("That recording is too long. Keep it under two and a half minutes.");
  }

  const body = new FormData();
  body.append("file", audio, audio instanceof File && audio.name ? audio.name : fallbackName);
  body.append("model", TRANSCRIPTION_MODEL);
  body.append("language", TRANSCRIPTION_LANGUAGE);
  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body,
  });
  if (!response.ok) throw new Error(`Transcription failed (${response.status})`);
  const json = (await response.json()) as {
    text?: string;
    usage?: Parameters<typeof usageFromOpenAi>[0];
  };
  recordAiUsage({
    contractorId: usage?.contractorId ?? null,
    jobId: usage?.jobId,
    feature: "transcription",
    provider: "openai",
    model: TRANSCRIPTION_MODEL,
    usage: usageFromOpenAi(json.usage),
  });
  return { text: (json.text ?? "").trim() };
};
