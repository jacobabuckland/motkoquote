"use client";

import { useRouter } from "next/navigation";
import {
  completeSowConversation,
  extractTalkFirstJob,
  reportTalkFirstCapture,
  saveSowDelta,
  startTalkFirstCapture,
  transcribeTalkFirstAudio,
} from "../../actions";
import { TalkFirstCapture, type TalkFirstAdapter } from "@/components/voice/talk-first-capture";

// VOICE-10 (spike). Reached by URL, not linked from anywhere: the server
// actions behind it refuse any account without contractors.voice_v2, so a
// contractor who types this address without the flag gets an error, not a
// recording screen that works.
export default function TalkFirstPage() {
  const router = useRouter();

  const adapter: TalkFirstAdapter = {
    start: startTalkFirstCapture,

    transcribe: async (audio) => {
      const form = new FormData();
      const extension = audio.type.includes("mp4") ? "mp4" : "webm";
      form.append("audio", audio, `talk-first.${extension}`);
      return transcribeTalkFirstAudio(form);
    },

    extract: extractTalkFirstJob,

    persistDelta: async ({ jobId, delta }) => saveSowDelta({ jobId, delta }),

    complete: async ({ jobId, transcript, unaskedRequired }) => {
      await completeSowConversation({
        jobId,
        transcript,
        // One contractor turn: nobody else spoke, which is the point.
        conversationTurns: [{ speaker: "contractor", text: transcript, at: new Date().toISOString() }],
        wrapReason: "user",
        questionsAsked: 0,
        responsesTotal: 0,
        requiredSlotsAsked: [],
        unaskedRequired,
        customerNameAsked: false,
      });
      router.push(`/jobs/${jobId}`);
    },

    report: (input) => {
      void reportTalkFirstCapture(input).catch(() => {});
    },
  };

  return <TalkFirstCapture adapter={adapter} />;
}
