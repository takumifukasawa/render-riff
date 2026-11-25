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
| S05 | iPhone sender | in progress (code done; Wi-Fi check needs the phone) | opus | yes |
| S06 | Mac recording + playback + input adapter | done | sonnet | no |
| S07 | Mac debug view | done | sonnet | no |
| S08 | Live robustness measured on device | todo | sonnet | yes |
| S09 | E2E with fake sender | done | sonnet | no |

Parallel batches: {S01, S03} -> {S02, S04} -> {S05, S06, S07} -> {S08, S09}. Worktrees via Orca CLI.

## Decision log
- 2026-11-25: decomposition, models agreed; stage1 merged to main (89d3c20); stage2 branched from main.

## Progress log
- 2026-11-25: plan created; starting S01 + S03 in parallel.
- 2026-11-25: S01, S03, S02 done and merged. S02 verified depth + person mask on device with a human in frame. S04 running.
- 2026-11-26: S04, S06, S07 (+S67 integration), S09 done and merged; full check 15/15, e2e 16. Stray writes from implementers into the main tree were stashed (see learnings). S05 waits for the phone; then S08.

## Open questions
- (none)
