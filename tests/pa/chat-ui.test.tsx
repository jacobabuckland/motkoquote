/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ChatMessageView } from "@/lib/pa/service";
import type { ConfirmCard, QuoteCard } from "@/lib/pa/types";

const actions = vi.hoisted(() => ({
  sendChatMessage: vi.fn(),
  proposeSendQuoteFromCard: vi.fn(),
  confirmPendingAction: vi.fn(),
  confirmAssumption: vi.fn(),
  reloadChat: vi.fn(),
  transcribeChatAudio: vi.fn(),
}));

// The listening sheet is tested on its own. Here it only needs to hand back what
// it heard, so the test can check where that text goes.
const sheet = vi.hoisted(() => ({ onText: null as null | ((text: string) => void) }));
vi.mock("@/components/voice/listening-sheet", () => ({
  ListeningSheet: ({ open, onText }: { open: boolean; onText: (text: string) => void }) => {
    sheet.onText = onText;
    return open ? <div role="dialog" aria-label="Listening sheet" /> : null;
  },
}));
vi.mock("@/app/chat/actions", () => actions);

const { ChatClient } = await import("@/app/chat/chat-client");

const THREAD = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";

const quoteCard = (overrides: Partial<QuoteCard> = {}): QuoteCard => ({
  type: "quote",
  jobId: JOB,
  quoteId: "33333333-3333-4333-8333-333333333333",
  customerName: "Dave Carter",
  title: "rewire",
  status: "Draft",
  lines: [{ description: "Kitchen rewire, labour", quantity: 3, unit: "day", amount: 900 }],
  moreLines: 0,
  subtotal: 900,
  vat: 0,
  total: 900,
  vatRegistered: false,
  assumptions: [
    { slot: "pricing_mode", label: "Pricing", value: "Worked out from your rates", confirmed: true },
    { slot: "crew", label: "Crew", value: "Just you", confirmed: false },
    { slot: "materials_supply", label: "Materials", value: null, confirmed: false },
  ],
  blockers: ["Confirm the crew, materials before it can go."],
  canSend: false,
  recipient: "Dave Carter, dave@example.com",
  ...overrides,
});

const assistant = (cards: ChatMessageView["cards"], content = "Here's the draft."): ChatMessageView => ({
  id: "m1",
  role: "assistant",
  content,
  cards,
  createdAt: new Date().toISOString(),
});

const renderChat = (messages: ChatMessageView[], attention = [] as Parameters<typeof ChatClient>[0]["attention"]) =>
  render(<ChatClient initialThreadId={THREAD} initialMessages={messages} attention={attention} />);

beforeEach(() => {
  Object.values(actions).forEach((mock) => mock.mockReset());
});
afterEach(cleanup);

describe("the chat screen", () => {
  it("shows the needs-you strip with each item linking to its job", () => {
    renderChat([], [
      { jobId: JOB, customer: "Dave Carter", title: "rewire", situation: "draft_quote", why: "Draft quote waiting for you to check and send", total: 900 },
    ]);
    const strip = screen.getByRole("region", { name: "Needs you" });
    const link = within(strip).getByRole("link", { name: /Finish and send the quote/ });
    expect(link).toHaveAttribute("href", `/jobs/${JOB}`);
    expect(within(strip).getByText("Dave Carter")).toBeInTheDocument();
  });

  it("has no strip when nothing needs the contractor", () => {
    renderChat([]);
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  });

  it("has a composer with a working mic, and Send takes its place once there is text", () => {
    renderChat([]);
    const box = screen.getByRole("textbox", { name: "Message Motko" });
    expect(box).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Speak to motko" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    fireEvent.change(box, { target: { value: "hello" } });
    expect(screen.queryByRole("button", { name: "Speak to motko" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("opens the listening sheet from the mic", () => {
    renderChat([]);
    fireEvent.click(screen.getByRole("button", { name: "Speak to motko" }));
    expect(screen.getByRole("dialog", { name: "Listening sheet" })).toBeInTheDocument();
  });

  it("puts dictated text in the composer to be checked and NEVER sends it", () => {
    renderChat([]);
    fireEvent.click(screen.getByRole("button", { name: "Speak to motko" }));
    act(() => sheet.onText?.("quote Dave four hundred pounds"));
    expect(screen.getByRole("textbox", { name: "Message Motko" })).toHaveValue(
      "quote Dave four hundred pounds",
    );
    expect(actions.sendChatMessage).not.toHaveBeenCalled();
  });

  it("opens straight into listening when the tab bar's mic sent you here", () => {
    render(<ChatClient initialThreadId={THREAD} initialMessages={[]} attention={[]} autoListen />);
    expect(screen.getByRole("dialog", { name: "Listening sheet" })).toBeInTheDocument();
  });

  it("sends a typed message and shows the reply and its card", async () => {
    actions.sendChatMessage.mockResolvedValue({
      ok: true,
      threadId: THREAD,
      messages: [
        { id: "u1", role: "user", content: "quote Dave", cards: [], createdAt: "" },
        assistant([quoteCard()]),
      ],
    });
    renderChat([]);
    fireEvent.change(screen.getByRole("textbox", { name: "Message Motko" }), {
      target: { value: "quote Dave" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByTestId("quote-card")).toBeInTheDocument();
    expect(actions.sendChatMessage).toHaveBeenCalledWith({ threadId: THREAD, text: "quote Dave" });
    expect(screen.getByText("Here's the draft.")).toBeInTheDocument();
    expect(screen.getByText("quote Dave")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message Motko" })).toHaveValue("");
  });
});

describe("the quote card", () => {
  it("shows the total from the card, and all three assumptions", () => {
    renderChat([assistant([quoteCard()])]);
    expect(screen.getByTestId("quote-card-total")).toHaveTextContent("£900.00");
    const group = screen.getByRole("group", { name: "What this quote assumes" });
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    expect(within(group).getByRole("button", { name: /Crew: Just you\. Tap to confirm/ })).toBeEnabled();
    expect(within(group).getByRole("button", { name: /Pricing: .*Confirmed/ })).toBeDisabled();
  });

  it("keeps Send disabled while anything is unconfirmed, and lists why", () => {
    renderChat([assistant([quoteCard()])]);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByText(/Confirm the crew, materials/)).toBeInTheDocument();
  });

  it("confirms an assumption on tap and updates the card", async () => {
    const confirmed = quoteCard({
      assumptions: quoteCard().assumptions.map((a) => (a.slot === "crew" ? { ...a, confirmed: true } : a)),
    });
    actions.confirmAssumption.mockResolvedValue({ ok: true, card: confirmed });
    renderChat([assistant([quoteCard()])]);
    fireEvent.click(screen.getByRole("button", { name: /Crew: Just you\. Tap to confirm/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Crew: Just you\. Confirmed/ })).toBeDisabled(),
    );
    expect(actions.confirmAssumption).toHaveBeenCalledWith({
      jobId: JOB,
      slot: "crew",
      expectedValue: "Just you",
    });
  });

  it("a slot that was never stated asks rather than confirms: it prefills the composer", () => {
    renderChat([assistant([quoteCard()])]);
    fireEvent.click(screen.getByRole("button", { name: /Materials: not set/ }));
    expect(actions.confirmAssumption).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Message Motko" })).toHaveValue(
      "For materials: I'm supplying them / the customer is supplying them.",
    );
  });

  it("Send on a ready card proposes; it does not send. The confirm card is what sends.", async () => {
    const ready = quoteCard({
      assumptions: quoteCard().assumptions.map((a) => ({ ...a, value: a.value ?? "You supply the materials", confirmed: true })),
      blockers: [],
      canSend: true,
    });
    const confirm: ConfirmCard = {
      type: "confirm",
      pendingActionId: "44444444-4444-4444-8444-444444444444",
      threadId: THREAD,
      action: "send_quote",
      title: "Send the quote to Dave Carter?",
      summary: "£900.00, to dave@example.com.",
      expiresAt: "2026-11-22T10:10:00.000Z",
      confirmLabel: "Yes, send it",
      state: "pending",
    };
    actions.proposeSendQuoteFromCard.mockResolvedValue({
      ok: true,
      messages: [{ id: "m2", role: "assistant", content: "Check the details, then confirm.", cards: [confirm], createdAt: "" }],
    });
    actions.confirmPendingAction.mockResolvedValue({
      ok: true,
      messages: [{ id: "m3", role: "assistant", content: "Sent to Dave Carter.", cards: [], createdAt: "", link: `/jobs/${JOB}` }],
    });
    actions.reloadChat.mockResolvedValue({
      ok: true,
      messages: [{ id: "m3", role: "assistant", content: "Sent to Dave Carter.", cards: [], createdAt: "" }],
    });

    renderChat([assistant([ready])]);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const card = await screen.findByTestId("confirm-card");
    expect(actions.proposeSendQuoteFromCard).toHaveBeenCalledWith({ threadId: THREAD, jobId: JOB });
    expect(actions.confirmPendingAction).not.toHaveBeenCalled();

    expect(within(card).getByText("Send the quote to Dave Carter?")).toBeInTheDocument();
    expect(within(card).getByText("£900.00, to dave@example.com.")).toBeInTheDocument();

    fireEvent.click(within(card).getByRole("button", { name: "Yes, send it" }));
    expect(await screen.findByText("Sent to Dave Carter.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View the job" })).toHaveAttribute("href", `/jobs/${JOB}`);
  });

  it("a sent quote offers no Send button", () => {
    renderChat([assistant([quoteCard({ status: "Sent", canSend: false, blockers: ["This quote has already gone out."] })])]);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  const confirmCardWith = (overrides: Partial<ConfirmCard> = {}): ConfirmCard => ({
    type: "confirm",
    pendingActionId: "44444444-4444-4444-8444-444444444444",
    threadId: THREAD,
    action: "send_quote",
    title: "Send the quote to Dave Carter?",
    summary: "£900.00, to dave@example.com.",
    expiresAt: "2026-11-22T10:10:00.000Z",
    confirmLabel: "Yes, send it",
    state: "pending",
    ...overrides,
  });

  it("a refused card says it was not sent, in the words it was refused with, and offers no button", () => {
    renderChat([
      assistant([
        confirmCardWith({
          state: "refused",
          outcomeMessage: "Not sent: the quote or who it's going to changed after you were asked.",
        }),
      ]),
    ]);
    expect(screen.getByText(/Not sent: the quote or who it's going to changed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Yes, send it" })).toBeNull();
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("a card whose outcome was never recorded says it can't tell, not Done", () => {
    renderChat([assistant([confirmCardWith({ state: "unknown" })])]);
    expect(screen.getByText(/can't tell whether that went through/)).toBeInTheDocument();
    expect(screen.queryByText("Done")).toBeNull();
    expect(screen.queryByRole("button", { name: "Yes, send it" })).toBeNull();
  });

  it("a refused tap shows the error and re-reads the thread, so the spent card can't be tapped again or marked done", async () => {
    actions.confirmPendingAction.mockResolvedValue({
      ok: false,
      error: "Not sent: the quote or who it's going to changed after you were asked.",
    });
    actions.reloadChat.mockResolvedValue({
      ok: true,
      messages: [
        assistant([
          confirmCardWith({ state: "refused", outcomeMessage: "Not sent: the quote or who it's going to changed after you were asked." }),
        ]),
      ],
    });
    renderChat([assistant([confirmCardWith()])]);
    fireEvent.click(screen.getByRole("button", { name: "Yes, send it" }));

    await waitFor(() => expect(actions.reloadChat).toHaveBeenCalledWith({ threadId: THREAD }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Yes, send it" })).toBeNull());
    expect(screen.queryByText("Done")).toBeNull();
    expect(screen.getAllByText(/Not sent: the quote or who it's going to changed/).length).toBeGreaterThan(0);
  });

  it("an expired confirm card has no button left to press", () => {
    const expired: ConfirmCard = {
      type: "confirm",
      pendingActionId: "44444444-4444-4444-8444-444444444444",
      threadId: THREAD,
      action: "send_quote",
      title: "Send the quote?",
      summary: "£900.00",
      expiresAt: "",
      confirmLabel: "Yes, send it",
      state: "expired",
    };
    renderChat([assistant([expired])]);
    expect(screen.queryByRole("button", { name: "Yes, send it" })).toBeNull();
    expect(screen.getByText(/Expired/)).toBeInTheDocument();
  });
});

describe("a server action that rejects never strands the screen", () => {
  it("a failed send puts the words back, shows a calm error and leaves the composer usable", async () => {
    actions.sendChatMessage.mockRejectedValue(new Error("network"));
    renderChat([]);
    const box = screen.getByRole("textbox", { name: "Message Motko" });
    fireEvent.change(box, { target: { value: "quote Dave" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing has been sent");
    expect(box).toHaveValue("quote Dave");
    expect(screen.queryByText("Thinking…")).toBeNull();
    fireEvent.change(box, { target: { value: "quote Dave again" } });
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("a failed assumption tap shows the error and the chips work again", async () => {
    actions.confirmAssumption.mockRejectedValueOnce(new Error("network"));
    renderChat([assistant([quoteCard()])]);
    fireEvent.click(screen.getByRole("button", { name: /Crew: Just you\. Tap to confirm/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing has been sent");
    expect(screen.getByRole("button", { name: /Crew: Just you\. Tap to confirm/ })).toBeEnabled();
  });

  it("a failed Send tap and a failed confirm tap each show the error", async () => {
    const ready = quoteCard({
      assumptions: quoteCard().assumptions.map((a) => ({ ...a, value: a.value ?? "x", confirmed: true })),
      blockers: [],
      canSend: true,
    });
    actions.proposeSendQuoteFromCard.mockRejectedValueOnce(new Error("network"));
    renderChat([assistant([ready])]);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing has been sent");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    cleanup();

    const confirm: ConfirmCard = {
      type: "confirm", pendingActionId: "44444444-4444-4444-8444-444444444444", threadId: THREAD,
      action: "send_quote", title: "Send the quote?", summary: "£900.00", expiresAt: "", confirmLabel: "Yes, send it", state: "pending",
    };
    actions.confirmPendingAction.mockRejectedValueOnce(new Error("network"));
    renderChat([assistant([confirm])]);
    fireEvent.click(screen.getByRole("button", { name: "Yes, send it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing has been sent");
    await waitFor(() => expect(screen.getByRole("button", { name: "Yes, send it" })).toBeEnabled());
  });

  it("when the value moved, the refused tap refreshes the card and says so", async () => {
    const moved = quoteCard({
      assumptions: quoteCard().assumptions.map((a) => (a.slot === "crew" ? { ...a, value: "2 people" } : a)),
    });
    actions.confirmAssumption.mockResolvedValue({ ok: false, error: "That changed since you last looked. Check it again.", card: moved });
    renderChat([assistant([quoteCard()])]);
    fireEvent.click(screen.getByRole("button", { name: /Crew: Just you\. Tap to confirm/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That changed");
    expect(screen.getByRole("button", { name: /Crew: 2 people\. Tap to confirm/ })).toBeEnabled();
  });
});

describe("the stale-conversation view", () => {
  it("opens fresh when the last message is over four hours old, and offers the earlier conversation", () => {
    const old = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();
    renderChat([{ ...assistant([]), id: "old", content: "An old reply", createdAt: old }]);
    expect(screen.queryByText("An old reply")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show earlier conversation" }));
    expect(screen.getByText("An old reply")).toBeInTheDocument();
  });

  it("keeps a confirm card that is still waiting for an answer, however old", () => {
    const old = new Date(Date.now() - 9 * 60 * 60 * 1000).toISOString();
    const pending: ConfirmCard = {
      type: "confirm",
      pendingActionId: "55555555-5555-4555-8555-555555555555",
      threadId: THREAD,
      action: "send_quote",
      title: "Send the quote to Dave Carter",
      summary: "£900.00",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      confirmLabel: "Send quote",
      state: "pending",
    };
    renderChat([{ ...assistant([pending]), createdAt: old }]);
    expect(screen.getByRole("button", { name: "Send quote" })).toBeEnabled();
  });

  it("offers the four suggestions on a fresh view", () => {
    renderChat([]);
    const list = screen.getByRole("list", { name: "Suggestions" });
    expect(within(list).getByRole("link", { name: "Quote a job" })).toHaveAttribute("href", "/jobs/new");
    expect(within(list).getByRole("link", { name: "Add a cost" })).toHaveAttribute("href", "/costs/voice");
    expect(within(list).getByRole("link", { name: "Change my rates" })).toHaveAttribute("href", "/setup");
    expect(within(list).getByRole("button", { name: "Who owes me money?" })).toBeEnabled();
  });

  it("says so calmly when the assistant is unavailable, and everything else still renders", () => {
    render(
      <ChatClient
        initialThreadId={null}
        initialMessages={[]}
        attention={[]}
        assistantUnavailable
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/isn't available right now/);
    expect(screen.getByRole("textbox", { name: "Message Motko" })).toBeInTheDocument();
  });
});
