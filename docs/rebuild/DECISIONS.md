# Rebuild decisions

## 16 Dec: v2 uses two responses per contractor turn
Brief: "exactly one response per contractor turn". The next ask depends on what the
turn just said, and only the model can extract that, so a turn is an extraction
response (tool-only, `tool_choice: required`) then ONE spoken response (speech-only,
`tool_choice: none`) carrying the ask. One spoken response per turn, two sends.

## 16 Dec: v2 ends the call, not the model
`wrap_up` and `finish_job` are acknowledged and ignored in v2. The policy runs out of
asks, reads the job back once, and finishes after the contractor's last word.
Reversible: yes.

## 16 Dec: the optional ask carries the agreed-cost slot
`agreed_costs` is a REQUIRED slot in the schema today, but the brief calls the
deposit optional. v2 asks it inside the single-attempt final ask with the deadline and
the "site address now or later" part, so it is asked but never chased.

## 16 Dec: site address stays optional, now-or-later (Jacob, 15 Dec)
Supersedes the call side of #707 for v2 only; contact details are still not asked.

## 16 Dec: dropped v1 prompt paragraphs (VOICE-6)
| v1 paragraph | Where it went | Covered by scenario |
|---|---|---|
| `checklistCaptureLine` (which five slots, what to ask) | controller: `ask-policy.ts` | all |
| `accessLine` (ask access only where it matters) | dropped: v2 never asks access | none; add if access matters |
| `readBackLine` (infer and read back) | controller: one read-back at the end | volunteers-every-slot |
| `declineLine` | shortened in the recording rules | declines-dates |
| `customerLine` (name, address, contact before finish) | controller (name); address optional ask | name-in-first-sentence |
| discretionary question budget (`MAX_SOW_TURNS`) | removed: the policy has fixed groups | thats-it-early |
| wrap-up / "that's it" rules | controller | thats-it-early |
| `correctionLine`, `taxonomyLine`, `reductionLine`, `properNounLine`, `peopleLine`, `firstRunLine` | kept, shortened | mid-call-correction, goodwill-discount, unknown-helper, first-job-no-day-rate |
