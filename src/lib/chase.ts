import Anthropic from "@anthropic-ai/sdk";
import { formatGBP } from "@/lib/format";
import type { AiUsageContext } from "@/lib/ai-usage/context";
import { recordAiUsage } from "@/lib/ai-usage/record";
import { usageFromAnthropic } from "@/lib/ai-usage/estimate";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

type ChaseCopyInput = {
  companyName: string;
  customerName: string;
  amount: number;
  daysOverdue: number;
  itemType?: "invoice" | "payment";
};

export const draftChaseMessage = async (
  input: ChaseCopyInput,
  usage?: AiUsageContext,
): Promise<string> => {
  const tone =
    input.daysOverdue >= 14 ? "firm" : input.daysOverdue >= 7 ? "direct but polite" : "friendly reminder";

  const itemType = input.itemType ?? "invoice";
  const itemLabel = itemType === "invoice" ? "invoice" : "payment";

  const fallback = `Your payment of ${formatGBP(input.amount)} to ${input.companyName} is now ${input.daysOverdue} days overdue. Please settle at your earliest convenience.`;

  try {
    const message = await client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 300,
      messages: [
        {
          role: "user",
          content: `Write a short payment chase email body (2-3 sentences, plain text, no subject line, no greeting, no sign-off) from ${input.companyName} to their customer ${input.customerName}. The ${itemLabel} for ${formatGBP(input.amount)} is ${input.daysOverdue} days overdue. Tone: ${tone}.`,
        },
      ],
    });

    recordAiUsage({
      contractorId: usage?.contractorId ?? null,
      jobId: usage?.jobId,
      feature: "chase_copy",
      provider: "anthropic",
      model: "claude-haiku-4-5",
      usage: usageFromAnthropic(message.usage),
    });

    const block = message.content[0];
    return block?.type === "text" ? block.text.trim() : fallback;
  } catch {
    return fallback;
  }
};
