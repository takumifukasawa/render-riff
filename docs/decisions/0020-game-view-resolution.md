# 0020: Game view resolution / aspect menu and scale (preview only)

- Date: 2026-12-05
- Status: adopted (user)

## Context
The user wants the Game view tab sized like Unity's Game view. Today the tab shows the output's frame letterboxed at the iPhone aspect (`object-fit: contain`, GameViewPanel.tsx).

## Decision
- **Aspect / resolution menu** in the Game view tab's toolbar: Free Aspect (render at the tab's pixel size), fixed aspects (16:9, 9:16, 4:3 ...), fixed resolutions (e.g. 1920x1080), and **the iPhone camera aspect kept as one entry** (today's behaviour, the default).
- **Scale slider** (Unity's "Scale 1x..."): zoom the shown picture to inspect detail, with panning when it overflows.
- **Preview only**: the choice changes only what the Game view tab renders and shows. The real output (output window, projector) keeps rendering at its own size.
- The choice is saved with the editor layout / preferences, not in the scene document.

## Rejected
- Apply the Game view resolution to the real output too (Unity-like): a change in the editor could alter the live output by mistake during a performance.
- Scale slider only, or menu only: the user asked for both (as in Unity).

## Addendum (user, 2026-12-05): how the preview renders
- The Game view tab is a copy of the output's canvas (host/game-tab-output.ts). When the chosen size has the output's aspect (the default iPhone entry), keep that copy: no extra cost.
- Otherwise, while the tab is visible, the engine renders the Main Camera a second time into an off-screen surface at the chosen size (like the Scene view tab's surface, stage3/view). The output frame-budget rows (A6 / A11) are measured with the default entry and keep their thresholds.
- Rejected: crop the output's frame (no Free Aspect, no wider aspects than the output).
