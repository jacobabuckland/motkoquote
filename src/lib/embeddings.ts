import type { AiUsageContext } from "@/lib/ai-usage/context";
import { recordAiUsage } from "@/lib/ai-usage/record";

const EMBEDDING_MODEL = "text-embedding-3-small";

export const embedText = async (text: string, usage?: AiUsageContext): Promise<number[]> => {
  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input: text }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI embeddings failed: ${response.status}`);
  }

  const data = (await response.json()) as {
    data: { embedding: number[] }[];
    usage?: { prompt_tokens?: number };
  };
  recordAiUsage({
    contractorId: usage?.contractorId ?? null,
    jobId: usage?.jobId,
    feature: "embedding",
    provider: "openai",
    model: EMBEDDING_MODEL,
    usage: { inputText: data.usage?.prompt_tokens },
  });
  const embedding = data.data[0]?.embedding;
  if (!embedding) throw new Error("No embedding returned");
  return embedding;
};
