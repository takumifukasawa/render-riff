/**
 * The Show layout's performance deck (U06, decision 0013 "Show"), under the stage in place of the
 * inspector strip: editor look buttons, the MIDI fader banks A / B (generated from the params MIDI
 * bindings, show/show-deck-model.ts) with Learn, the output state, and reserved (disabled,
 * labelled) places for the set list / Go, BPM / tap, audio level and elapsed time. The panics are
 * in the header (not repeated here); there are no developer readouts.
 *
 * Show sizes: every target >= 32 px, text >= 12 px, borders / bars >= 3:1 (styles/contrast.test.ts).
 * The deck is its own dock panel (opaque `--vj-panel`), never drawn over the image.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { outputChip } from '../header/header-model';
import { usePlacement } from '../header/use-placement';
import { getEngineClient, latestEvent, useEngineEvent } from '../host/engine-client';
import {
  DECK_BANKS,
  RESERVED_DECK_ITEMS,
  deckLooks,
  faderBank,
  type DeckBank,
  type FaderSpec,
} from './show-deck-model';

export type ShowDeckProps = {
  presetId: string;
  /** The Show layout is the active one (the deck stays mounted, kept alive, in Production). */
  active: boolean;
};

/** A Show-size button: >= 32 px high, 12 px text. */
function deckButton(on: boolean): string {
  const fill = on
    ? 'bg-vj-control-on text-white'
    : 'bg-vj-control-bg text-vj-control-fg hover:brightness-125';
  return `inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded border border-vj-control-border px-3 text-xs ${fill}`;
}

function Group(p: { title: string; children: ReactNode; testId: string; className?: string }) {
  return (
    <section className={`min-w-0 ${p.className ?? ''}`} data-testid={p.testId}>
      <h3 className="text-vj-panel-fg-muted mb-1 text-xs font-semibold">{p.title}</h3>
      {p.children}
    </section>
  );
}

function Fader({ f, armed }: { f: FaderSpec; armed: boolean }) {
  const pct = Math.round(f.value * 100);
  return (
    <button
      type="button"
      data-testid={`deck-fader-${f.slot}`}
      data-param={f.param ?? ''}
      aria-pressed={f.learning}
      disabled={!armed}
      title={
        armed
          ? `${f.slotLabel}: click, then move a knob or fader to bind it${f.learning ? ' (learning; click to cancel)' : ''}`
          : `${f.slotLabel} -> ${f.param ?? 'unbound'} (${f.cc}). Press Learn to rebind.`
      }
      onClick={() =>
        getEngineClient().send({ type: 'midi.learn', slot: f.learning ? null : f.slot })
      }
      className={`flex min-h-8 min-w-0 flex-col gap-1 rounded border px-2 py-1.5 text-left text-xs ${
        f.learning
          ? 'border-amber-400 bg-vj-control-bg'
          : 'border-vj-control-border bg-vj-control-bg'
      } ${armed ? 'cursor-pointer hover:brightness-125' : 'cursor-default'}`}
    >
      <span className="flex w-full min-w-0 items-baseline gap-1.5">
        <span className="text-vj-panel-fg-muted shrink-0 font-mono" data-slot="fader-slot">
          {f.slot + 1}
        </span>
        <span
          className="text-vj-control-fg min-w-0 truncate font-semibold"
          data-testid={`deck-fader-label-${f.slot}`}
          title={f.param ?? 'unbound'}
        >
          {f.label}
        </span>
      </span>
      <span
        className="border-vj-control-border relative h-3 w-full overflow-hidden rounded-sm border"
        role="meter"
        aria-label={`${f.slotLabel} level`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span className="bg-vj-meter absolute inset-y-0 left-0" style={{ width: `${pct}%` }} />
      </span>
      <span className="text-vj-panel-fg-muted flex w-full min-w-0 justify-between gap-1 font-mono">
        <span className="truncate">{f.learning ? 'learning…' : f.cc}</span>
        <span className="shrink-0">{f.valueText}</span>
      </span>
    </button>
  );
}

export function ShowDeck({ presetId, active }: ShowDeckProps) {
  const midi = useEngineEvent('midi.state');
  const hud = useEngineEvent('hud.tick')?.engine;
  const placement = usePlacement();
  const [bank, setBank] = useState<DeckBank>('A');
  const [armed, setArmed] = useState(false);
  const faders = faderBank(bank, midi);
  const output = outputChip(placement, hud ? hud.fps : null);
  // V02: leaving Show disarms Learn and cancels the slot it was learning, so the next MIDI CC does
  // not rebind a fader while the user is in Production (adjusting state on the prop change)
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (!active) setArmed(false);
  }
  const armedRef = useRef(armed);
  useEffect(() => {
    if (active) armedRef.current = armed;
  });
  useEffect(() => {
    if (active || !armedRef.current) return;
    armedRef.current = false;
    if (latestEvent('midi.state')?.learning != null)
      getEngineClient().send({ type: 'midi.learn', slot: null });
  }, [active]);
  const toggleLearn = () => {
    if (armed && midi?.learning != null) getEngineClient().send({ type: 'midi.learn', slot: null });
    setArmed(!armed);
  };
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg flex min-h-full flex-wrap content-start gap-x-4 gap-y-2 p-2 text-xs"
      data-slot="show-deck"
      data-testid="show-deck"
    >
      <Group title="MIDI faders" testId="deck-faders" className="flex-[3_1_34rem]">
        <div className="mb-1.5 flex flex-wrap items-center gap-1">
          <div className="flex gap-1" role="group" aria-label="Fader bank">
            {DECK_BANKS.map((b, i) => (
              <button
                key={b}
                type="button"
                data-testid={`deck-bank-${b}`}
                aria-pressed={bank === b}
                title={`Bank ${b}: slots ${i * 8 + 1}-${i * 8 + 8}`}
                className={deckButton(bank === b)}
                onClick={() => setBank(b)}
              >
                Bank {b}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="deck-learn"
            aria-pressed={armed}
            title={
              armed
                ? 'Learn is on: click a fader, then move a knob or fader (click Learn to stop)'
                : 'Learn: rebind a fader to a knob or fader of the MIDI controller'
            }
            className={deckButton(armed)}
            onClick={toggleLearn}
          >
            {armed ? 'Learn on' : 'Learn'}
          </button>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-1">
          {faders.map((f) => (
            <Fader key={f.slot} f={f} armed={armed} />
          ))}
        </div>
      </Group>
      <div className="flex min-w-0 flex-[1_1_17rem] flex-col gap-2">
        <Group title="Editor look" testId="deck-looks">
          <div className="flex flex-wrap gap-1">
            {deckLooks().map((l) => (
              <button
                key={l.id}
                type="button"
                data-testid={`deck-look-${l.id}`}
                aria-pressed={presetId === l.id}
                title={l.key ? `Editor look ${l.name} (${l.key})` : `Editor look ${l.name}`}
                className={deckButton(presetId === l.id)}
                onClick={() =>
                  void execCommand(
                    getWindowCommands(),
                    'look.preset',
                    l.index < 0 ? { id: l.id } : { index: l.index },
                  )
                }
              >
                {l.name}
              </button>
            ))}
          </div>
        </Group>
        <Group title="Output" testId="deck-output">
          <div
            className="text-vj-panel-fg truncate"
            data-testid="deck-output-state"
            data-tone={output.tone}
            title={output.detail}
          >
            {output.text.replace(/^Output: /, '')}
          </div>
        </Group>
        <Group title="Later" testId="deck-reserved">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1">
            {RESERVED_DECK_ITEMS.map((r) => (
              <button
                key={r.id}
                type="button"
                disabled
                aria-disabled="true"
                data-testid={`deck-reserved-${r.id}`}
                data-reserved="true"
                title={r.title}
                className="border-vj-control-border text-vj-panel-fg-muted min-h-8 min-w-0 cursor-not-allowed truncate rounded border border-dashed px-2 text-xs"
              >
                {r.label}
              </button>
            ))}
          </div>
        </Group>
      </div>
    </div>
  );
}
