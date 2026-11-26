# Stage 2: iPhone capture and transfer to the Mac

- Started: 2026-11-25
- Status: in progress
- Related: docs/spec/lidar-livecoding.md (段階2の合意 / 進め方 / 完了条件), docs/decisions/0004, 0005

## Goal
iPhone 16 Pro streams RGB + depth + confidence + person mask + pose to the Mac over USB (usbmux) and Wi-Fi with one protocol; the Mac records and loops clips through the same path as live input.

## Tasks (dependency order)

| # | Task | Status | Model | Device |
|---|---|---|---|---|
| S01 | iOS scaffold | done | sonnet | build only |
| S02 | Device spike: depth + person mask | done | sonnet | yes |
| S03 | frame-format v1 (TS + Swift) | done | opus | no |
| S04 | Mac receiver (TCP, Bonjour, usbmux, reconnect) + fake sender | done | opus | no |
| S05 | iPhone sender | done |
| S06 | Mac recording + playback + input adapter | done | sonnet | no |
| S07 | Mac debug view | done | sonnet | no |
| S08 | Live robustness measured on device | done | sonnet | yes |
| S09 | E2E with fake sender | done |
| S10 | Port behaviours from the user's Codex work | done |
| S11 | iPhone on-device preview | done (device check pending) |
| S12 | USB default / Wi-Fi opt-in (0006) | done (device check pending) |
| review | Final review (4 perspectives, 40 findings, 0 high) | done |
| G1-G4 | Review fixes (Mac capture / renderer / iOS / scripts+READMEs) | in progress | sonnet | no |

Parallel batches: {S01, S03} -> {S02, S04} -> {S05, S06, S07} -> {S08, S09}. Worktrees via Orca CLI.

## Decision log
- 2026-11-25: decomposition, models agreed; stage1 merged to main (89d3c20); stage2 branched from main.

## Progress log
- 2026-11-25: plan created; starting S01 + S03 in parallel.
- 2026-11-25: S01, S03, S02 done and merged. S02 verified depth + person mask on device with a human in frame. S04 running.
- 2026-11-26: S04, S06, S07 (+S67 integration), S09 done and merged; full check 15/15, e2e 16. Stray writes from implementers into the main tree were stashed (see learnings). S05 waits for the phone; then S08.
- 2026-11-26: S05, S08, S11, S12 done (S11/S12 device check pending). Decision 0006: USB default, Wi-Fi opt-in. Final review 40 findings (0 high) -> fixes G1-G4 in parallel.

## Open questions
- Device checks pending (next phone session, about 15 min): (1) usbmux reaches the loopback-only listener (S12) — if not, the default link is dead; fallback per apps/ios/README (bind ::1 / requiredInterfaceType .loopback); (2) S11 preview orientation/alignment/touch/send fps; (3) S08 Bonjour refresh after relaunch with Wi-Fi switch on; (4) G3 lifecycle fixes (accept policy, stop on client loss, interruption, background).
- Wi-Fi hardening (0006) deferred until Wi-Fi is needed on stage.
