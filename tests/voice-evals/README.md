# Voice eval (text mode)

`npm run eval:voice` opens a **real** OpenAI Realtime session with the production
instructions and tools, but with **text output**, and plays a scripted contractor
against it. The production intake machine (`src/lib/voice/intake-machine.ts`,
VOICE-4) runs the call, so the controller's decisions are the ones under test.

```
npm run eval:voice -- --label baseline          # every scenario, once
npm run eval:voice -- --only bathroom-fixed-600 --runs 3
```

Needs `OPENAI_API_KEY`, or a network proxy that injects one (leave it unset). Each
run writes `harness/results/voice-eval/<label>-<timestamp>.json`; the `summary`
block is what to compare between runs. Cost is small (mini model, a handful of
text turns per scenario), but it is not free: do not put it in CI without a budget.

## What it measures

| Metric | Meaning |
|---|---|
| `requiredSlotCompletion` | Share of the required checklist slots answered on the final SoW. A slot the scenario has the contractor decline counts as answered. |
| `customerNameAskedRate` | Of runs where the name was not volunteered, how many had Motko actually say the name question aloud. |
| `spokenQuestionsMean` | Spoken assistant turns per call (silent tool-call responses are not counted, as in production). |
| `questionsForAnsweredSlots` | Spoken questions about a slot the SoW already held when asked. Heuristic: wording match, see `src/lib/voice-eval/score.ts`. |
| `capEndings` | Calls the machine ended on a question or time cap. |

## What it does NOT test

Text mode skips the audio path entirely, so it says **nothing** about:

- turn detection (`semantic_vad`), interruption, or being talked over;
- the half-duplex mic gate and the audio tail;
- latency, how long Motko takes to reply (VOICE-7 has its own measurement);
- how anything sounds, or whether a question reads naturally aloud;
- transcription errors (the contractor's words arrive exact).

A run that passes here can still fail on a phone. It is a regression net for the
conversation logic, not a replacement for a live call.

## The scripted contractor

A scenario is `opening` (the first thing said), then `replies`, each released once
when the assistant's last turn matches its `when` regex, then `fallback` for
anything else. That is deliberately dumb: it does not understand the question, it
only answers the ones it was written for. `volunteers` lists slots the contractor
gives unprompted (asking for them again is counted against the run), and
`declines` lists slots they refuse (a decline is an answer).

Scenarios use `Test Customer`, no real names, addresses or numbers.

## Variance

The model is not deterministic. One run per scenario is a smoke test; compare
`summary` across `--runs 3` or more before calling a difference real.

## Baseline (before VOICE-5)

`harness/results/voice-eval/baseline-voice-9.json`: one run per scenario, current
prompt and controller (VOICE-4 machine, behaviour unchanged). Re-scored once with
the final scorer (`--rescore`), no model calls. Treat as one sample, not a mean:
`unknown-helper` timed out with no spoken turn (a harness or session fault, kept in
the file rather than hidden), so re-run it before reading anything into its row.
