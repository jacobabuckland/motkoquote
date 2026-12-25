"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Mic } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { ListeningSheet } from "@/components/voice/listening-sheet";
import { visibleMessages } from "@/lib/chat-freshness";
import { needsYouActionLabel } from "@/lib/needs-you-action";
import { useKeyboardOpen } from "@/lib/use-keyboard-open";
import { tap } from "@/lib/haptics";
import type { AttentionItem } from "@/lib/pa/needs-attention";
import type { ChatMessageView } from "@/lib/pa/service";
import type { AssumptionSlot, Card, ConfirmCard } from "@/lib/pa/types";
import {
  confirmAssumption,
  confirmPendingAction,
  proposeSendQuoteFromCard,
  reloadChat,
  sendChatMessage,
  transcribeChatAudio,
} from "./actions";
import { ConfirmCardView, liveQuoteCardId, QuoteCardView, QuoteSummaryLine } from "./chat-cards";

const NEEDS_YOU_LABEL = "Needs you";

const SUGGESTIONS = [
  { label: "Quote a job", href: "/jobs/new" },
  { label: "Add a cost", href: "/costs/voice" },
  { label: "Who owes me money?", ask: "Who owes me money?" },
  { label: "Change my rates", href: "/setup" },
] as const;

// The clock is read in one named place, outside render.
const clock = (): number => Date.now();

export const ChatClient = ({
  initialThreadId,
  initialMessages,
  attention,
  nowMs,
  firstRun = false,
  assistantUnavailable = false,
  autoListen = false,
}: {
  initialThreadId: string | null;
  initialMessages: ChatMessageView[];
  attention: AttentionItem[];
  /** The server's render time, so a stale-conversation check cannot disagree with it. */
  nowMs?: number;
  /** A brand new trade: the first thing offered is their first quote. */
  firstRun?: boolean;
  /** The conversation could not be loaded. Everything else on Home still works. */
  assistantUnavailable?: boolean;
  /** Open the listening sheet straight away (?listen=1 from the tab bar's mic). */
  autoListen?: boolean;
}) => {
  const [threadId, setThreadId] = useState<string | null>(initialThreadId);
  const [messages, setMessages] = useState<ChatMessageView[]>(initialMessages);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [listening, setListening] = useState(autoListen);
  const [showEarlier, setShowEarlier] = useState(false);
  const keyboardOpen = useKeyboardOpen();

  // Scroll only when a NEW message arrives. The first render keeps the top of
  // the screen (the money block) where it is.
  const seenCount = useRef(initialMessages.length);
  useEffect(() => {
    if (messages.length > seenCount.current) {
      endRef.current?.scrollIntoView?.({ block: "end" });
    }
    seenCount.current = messages.length;
  }, [messages]);

  const ask = useCallback((prefill: string) => {
    setText(prefill);
    inputRef.current?.focus();
  }, []);

  // The LAST card for each quote, in thread order, is the live one. Every
  // earlier card for the same quote is history and renders as a summary line.
  const liveCardAt = new Map<string, string>();
  messages.forEach((message) =>
    message.cards.forEach((card, index) => {
      if (card.type === "quote") liveCardAt.set(card.jobId, `${message.id}:${index}`);
    }),
  );

  const append = (more: ChatMessageView[]) => setMessages((current) => [...current, ...more]);

  const CALM_ERROR = "That didn't go through. Nothing has been sent. Try again in a moment.";

  // Every server call goes through here: busy is always released, and a
  // rejected action becomes a visible message rather than a stuck screen.
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch {
      setError(CALM_ERROR);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => sendText(text);

  const sendText = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || busy) return;
    setText("");
    const optimistic: ChatMessageView = {
      id: `local-${clock()}`,
      role: "user",
      content: trimmed,
      cards: [],
      createdAt: new Date().toISOString(),
    };
    append([optimistic]);
    await run(async () => {
      try {
        const result = await sendChatMessage({ threadId, text: trimmed });
        if (result.ok) {
          if (result.threadId) setThreadId(result.threadId);
          // Replace the optimistic bubble with the stored pair.
          setMessages((current) => [
            ...current.filter((message) => message.id !== optimistic.id),
            ...result.messages,
          ]);
        } else {
          setError(result.error);
          setMessages((current) => current.filter((message) => message.id !== optimistic.id));
          setText(trimmed);
        }
      } catch (error) {
        setMessages((current) => current.filter((message) => message.id !== optimistic.id));
        setText(trimmed);
        throw error;
      }
    });
  };

  const refreshThread = async (
    id: string,
    links: Map<string, string | undefined> = new Map(),
  ) => {
    const fresh = await reloadChat({ threadId: id });
    if (fresh.ok) {
      setMessages(fresh.messages.map((m) => (links.has(m.id) ? { ...m, link: links.get(m.id) } : m)));
    }
  };

  const patchQuoteCards = (card: Card | null | undefined) => {
    if (!card || card.type !== "quote") return;
    setMessages((current) =>
      current.map((message) => ({
        ...message,
        cards: message.cards.map((existing) =>
          existing.type === "quote" && existing.jobId === card.jobId ? card : existing,
        ),
      })),
    );
  };

  const onConfirmSlot = (jobId: string, slot: AssumptionSlot, expectedValue: string) =>
    run(async () => {
      const result = await confirmAssumption({ jobId, slot, expectedValue });
      patchQuoteCards(result.card);
      if (!result.ok) setError(result.error);
    });

  const onSend = (jobId: string) =>
    run(async () => {
      if (!threadId) return;
      const result = await proposeSendQuoteFromCard({ threadId, jobId });
      if (result.ok) append(result.messages);
      else setError(result.error);
    });

  const onConfirm = async (card: ConfirmCard) => {
    setError(null);
    try {
      const result = await confirmPendingAction({
        threadId: card.threadId,
        pendingId: card.pendingActionId,
      });
      if (!result.ok) {
        setError(result.error);
        // A refused or interrupted confirm has been SPENT on the server. Re-read
        // the thread so the card shows what really happened rather than staying
        // tappable, or being marked done by a later tap.
        try {
          await refreshThread(card.threadId);
        } catch {
          // The error above already says it didn't go through.
        }
        return;
      }
      append(result.messages);
      // Mark spent locally, then re-read so quote cards drop their Send button.
      setMessages((current) =>
        current.map((message) => ({
          ...message,
          cards: message.cards.map((existing) =>
            existing.type === "confirm" && existing.pendingActionId === card.pendingActionId
              ? { ...existing, state: "done" as const }
              : existing,
          ),
        })),
      );
      // Links aren't stored with a message; keep the one this confirm returned.
      await refreshThread(
        card.threadId,
        new Map(result.messages.filter((m) => m.link).map((m) => [m.id, m.link])),
      );
    } catch {
      setError(CALM_ERROR);
    }
  };

  const [mountedAt] = useState(clock);
  const renderNow = nowMs ?? mountedAt;
  const { visible, hiddenCount } = visibleMessages(messages, renderNow, showEarlier);
  const [top, ...rest] = attention;
  const hasText = text.trim().length > 0;

  return (
    <div className="flex flex-1 flex-col">
      {firstRun ? (
        <section
          aria-label={NEEDS_YOU_LABEL}
          className="mt-6 flex flex-col gap-3 rounded-xl bg-hivis p-6 text-ink"
        >
          <h2 className="display text-3xl">Send your first quote</h2>
          <p className="text-lg">
            Talk through a job and motko turns it into a priced quote you can send in minutes.
          </p>
          <Link href="/jobs/new" className={buttonClass("primary", "mt-1 w-full")}>
            New quote
          </Link>
        </section>
      ) : (
        top && (
          <section aria-label={NEEDS_YOU_LABEL} className="mt-6 flex flex-col gap-3">
            <h2 className="text-xl font-bold text-ink">{NEEDS_YOU_LABEL}</h2>
            <div className="flex flex-col gap-3 rounded-xl bg-hivis p-6 text-ink">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-2xl font-bold leading-tight">{top.customer ?? "Customer"}</p>
                <p className="text-lg">{top.title}</p>
                {top.total !== null && (
                  <Money amount={top.total} size="total" className="mt-2" />
                )}
              </div>
              <p className="text-lg font-semibold">{top.why}</p>
              <Link
                href={`/jobs/${top.jobId}`}
                className={buttonClass("primary", "mt-1 w-full")}
                onClick={() => tap()}
              >
                {needsYouActionLabel(top.situation)}
                <span className="sr-only">
                  {" "}
                  for {top.customer ?? "customer"}: {top.title}
                </span>
              </Link>
            </div>
            {rest.slice(0, 2).length > 0 && (
              <ul className="flex flex-col">
                {rest.slice(0, 2).map((item) => (
                  <li key={item.jobId} className="border-b border-line last:border-b-0">
                    <Link
                      href={`/jobs/${item.jobId}`}
                      className="flex min-h-16 items-center justify-between gap-3 py-3"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-lg font-bold text-ink">
                          {item.customer ?? "Customer"}: {item.title}
                        </span>
                        <span className="truncate text-base text-ink-2">{item.why}</span>
                      </span>
                      {item.total !== null && <Money amount={item.total} />}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <Link
              href="/jobs?filter=needs-you"
              className="inline-flex min-h-12 items-center self-start text-base font-semibold text-green underline underline-offset-4"
            >
              See all ({attention.length})
            </Link>
          </section>
        )
      )}

      <div className="mt-8 flex flex-1 flex-col gap-5 pb-6" aria-live="polite">
        {assistantUnavailable && (
          <p role="status" className="rounded-xl bg-surface p-5 text-base text-ink-2">
            The assistant isn&apos;t available right now. Your money and jobs are all here, and you
            can still start a quote yourself.
          </p>
        )}

        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setShowEarlier(true)}
            className="inline-flex min-h-12 items-center self-start text-base font-semibold text-green underline underline-offset-4"
          >
            Show earlier conversation
          </button>
        )}

        {visible.length === 0 && !assistantUnavailable && (
          <div className="flex flex-col gap-3">
            <p className="text-lg text-ink-2">
              Tell me about a job and I&apos;ll draft the quote. Try &ldquo;quote Dave, 3 days
              rewiring the kitchen&rdquo;.
            </p>
            <ul className="flex flex-col" aria-label="Suggestions">
              {SUGGESTIONS.map((suggestion) => (
                <li key={suggestion.label} className="border-b border-line last:border-b-0">
                  {"href" in suggestion ? (
                    <Link
                      href={suggestion.href}
                      className="flex min-h-14 items-center text-lg font-semibold text-ink"
                    >
                      {suggestion.label}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        tap();
                        setText(suggestion.ask);
                        void sendText(suggestion.ask);
                      }}
                      className="flex min-h-14 w-full items-center text-left text-lg font-semibold text-ink"
                    >
                      {suggestion.label}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {visible.map((message) => (
          <div
            key={message.id}
            className={`flex flex-col gap-3 ${message.role === "user" ? "items-end" : "items-start"}`}
          >
            {message.content && (
              <p
                className={`whitespace-pre-wrap ${
                  message.role === "user"
                    ? "max-w-[85%] rounded-xl bg-ink px-5 py-3 text-base text-white"
                    : "text-lg leading-[1.45] text-ink"
                }`}
              >
                {message.content}
              </p>
            )}
            {message.link && (
              <Link
                href={message.link}
                className="inline-flex min-h-12 items-center text-base font-semibold text-green underline underline-offset-4"
              >
                View the job
              </Link>
            )}
            {message.cards.map((card, index) =>
              card.type === "quote" && liveCardAt.get(card.jobId) !== `${message.id}:${index}` ? (
                <div key={index} className="w-full">
                  <QuoteSummaryLine card={card} />
                </div>
              ) : card.type === "quote" ? (
                <div key={index} id={liveQuoteCardId(card.jobId)} className="w-full">
                  <QuoteCardView
                    card={card}
                    busy={busy}
                    onConfirmSlot={onConfirmSlot}
                    onSend={onSend}
                    onAsk={ask}
                  />
                </div>
              ) : (
                <div key={index} className="w-full">
                  <ConfirmCardView card={card} busy={busy} onConfirm={onConfirm} />
                </div>
              ),
            )}
          </div>
        ))}
        {busy && <p className="text-base text-ink-2">Thinking…</p>}
        <div ref={endRef} />
      </div>

      <form
        className={`sticky z-30 -mx-5 flex flex-col gap-2 bg-canvas px-5 pb-3 pt-3 shadow-composer ${
          keyboardOpen ? "bottom-0" : "bottom-[calc(5rem+env(safe-area-inset-bottom))]"
        }`}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {error && (
          <p role="alert" className="text-base text-red-ink">
            {error}
          </p>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void submit();
              }
            }}
            aria-label="Message Motko"
            placeholder="Message motko"
            rows={1}
            maxLength={2000}
            className="min-h-14 flex-1 resize-none rounded-control border-2 border-line-control bg-canvas px-4 py-3.5 text-base text-ink"
          />
          {hasText ? (
            <button
              type="submit"
              aria-label="Send message"
              disabled={busy}
              className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-green text-white transition-colors duration-150 active:bg-green-press disabled:bg-muted-fill disabled:text-muted-ink"
            >
              <ArrowUp aria-hidden className="h-6 w-6" strokeWidth={2.5} />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Speak to motko"
              onClick={() => {
                tap();
                setListening(true);
              }}
              className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-hivis text-ink transition-transform duration-150 active:scale-95"
            >
              <Mic aria-hidden className="h-7 w-7" strokeWidth={2.25} />
            </button>
          )}
        </div>
      </form>

      <ListeningSheet
        open={listening}
        onClose={() => setListening(false)}
        onText={(heard) => {
          // Into the composer, to be checked. Never sent from here.
          setText((current) => (current.trim() ? `${current.trim()} ${heard}` : heard));
          inputRef.current?.focus();
        }}
        transcribe={transcribeChatAudio}
      />
    </div>
  );
};
