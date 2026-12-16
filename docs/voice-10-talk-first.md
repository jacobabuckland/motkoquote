# VOICE-10 — talk-first capture (spike)

Status: prototype built, **not yet run live**. The comparison below is the plan
and the instrumentation, not results. No numbers here are measured.

## What it is

No spoken assistant. The contractor taps **Start talking**, says the whole job,
taps **Done**. The audio is transcribed, one extraction pass fills the SoW, and
every *required* slot still empty becomes a tap-to-answer card:
customer name, pricing (Day rate / Fixed price / Work it out), crew (Just me /
More people), materials supply (Me / Customer / Split), material prices, working
dates. "Draft the quote" goes through the same `completeSowConversation` the
spoken flow uses.

- Screen: `/jobs/new/talk` (a URL, deliberately not linked from anywhere).
- Gate: `contractors.voice_v2` (VOICE-0). The server actions refuse any account
  without it, so typing the URL on another account gets an error.
- Code: `src/components/voice/talk-first-capture.tsx`,
  `src/lib/voice/talk-first/{gaps,extract}.ts`, actions at the end of
  `src/app/jobs/actions.ts`.

## To try it on Burton Plumbing

1. Turn the flag on for that account only:
   `update contractors set voice_v2 = true where id = '<burton plumbing id>';`
2. Open `/jobs/new/talk` while signed in as that account.
3. Needs `OPENAI_API_KEY` (transcription) and `ANTHROPIC_API_KEY` (extraction) in
   the deployed environment, which the live voice flow and drafting already use.

## What it records (for the comparison)

One event per take, `talk_first_captured`, beside the existing
`voice_session_started` (`variant: "v2-talk"`) and `voice_session_completed`:

| Property | Meaning |
|---|---|
| `record_ms` | how long they talked |
| `gaps_after_extraction` | cards open after the one extraction pass (6 = nothing said) |
| `taps` | cards answered by tap |
| `gaps_left` | cards still open when they drafted |
| `ms_to_draft` | first tap on Start to the Draft tap |

Slot completion for the spoken flow comes from `voice_session_completed`
(`required_slots_asked` / `unasked_required`).

## The comparison still to run

Against VOICE-5 on the VOICE-9 scenarios rewritten as monologues, measuring
**time to a sendable quote**, **taps needed** and **slot completion**. Neither
VOICE-5 nor the VOICE-9 harness exists yet, so this cannot be run today. Until
then the only valid comparison is by hand on Burton Plumbing: do the same job
once in each flow and read the events above.

## Known limits of the prototype

- **Not verified with real audio.** Transcription and extraction are covered by
  tests with fakes; the OpenAI and Anthropic calls were not exercised end to end
  from this environment, and iOS Safari (records `audio/mp4`) has not been tried.
- Takes are capped at 2½ minutes so the upload fits the 1 MB server-action body.
- Extraction is one pass with no follow-up, so a slot it files wrongly is only
  caught if the contractor reads "What I caught".
- "Day rate" assumes a day rate is saved in settings; a first job with none is
  not handled differently here.
- Nothing is spoken or asked aloud. `CLAUDE.md` says required pricing slots must
  be *asked out loud*; this variant asks them on screen. The spike carries that
  tension and does not resolve it.

## Decision for Jacob

Whether this replaces the conversational flow (VOICE-5) or sits beside it. That
is reserved for you in the brief and is not blocked by anything here.
