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
import { Button, Tooltip } from '../kit';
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
    <Tooltip
      text={
        armed
          ? `${f.slotLabel}: click, then move a knob or fader to bind it${f.learning ? ' (learning; click to cancel)' : ''}`
          : `${f.slotLabel} -> ${f.param ?? 'unbound'} (${f.cc}). Press Learn to rebind.`
      }
    >
      <button
        type="button"
        data-testid={`deck-fader-${f.slot}`}
        data-param={f.param ?? ''}
        aria-pressed={f.learning}
        disabled={!armed}
        data-learning={f.learning || undefined}
        onClick={() =>
          getEngineClient().send({ type: 'midi.learn', slot: f.learning ? null : f.slot })
        }
        className="rr-fader"
      >
        <span className="flex w-full min-w-0 items-baseline gap-1.5">
          <span className="text-vj-panel-fg-muted shrink-0 font-mono" data-slot="fader-slot">
            {f.slot + 1}
          </span>
          <Tooltip text={f.param ?? 'unbound'}>
            <span
              className="text-vj-control-fg min-w-0 truncate font-semibold"
              data-testid={`deck-fader-label-${f.slot}`}
            >
              {f.label}
            </span>
          </Tooltip>
        </span>
        <span
          className="rr-fader-meter"
          role="meter"
          aria-label={`${f.slotLabel} level`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          {/* token-exempt: the fill width is the fader's value (data) */}
          <span className="rr-meter-fill" style={{ width: `${pct}%` }} />
        </span>
        <span className="text-vj-panel-fg-muted flex w-full min-w-0 justify-between gap-1 font-mono">
          <span className="truncate">{f.learning ? 'learning…' : f.cc}</span>
          <span className="shrink-0">{f.valueText}</span>
        </span>
      </button>
    </Tooltip>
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
      <Group title="MIDI faders" testId="deck-faders" className="rr-deck-main">
        <div className="mb-1.5 flex flex-wrap items-center gap-1">
          <div className="flex gap-1" role="group" aria-label="Fader bank">
            {DECK_BANKS.map((b, i) => (
              <Button
                key={b}
                size="lg"
                variant={bank === b ? 'primary' : 'default'}
                data-testid={`deck-bank-${b}`}
                aria-pressed={bank === b}
                tip={`Bank ${b}: slots ${i * 8 + 1}-${i * 8 + 8}`}
                onClick={() => setBank(b)}
              >
                Bank {b}
              </Button>
            ))}
          </div>
          <Button
            size="lg"
            variant={armed ? 'primary' : 'default'}
            data-testid="deck-learn"
            aria-pressed={armed}
            tip={
              armed
                ? 'Learn is on: click a fader, then move a knob or fader (click Learn to stop)'
                : 'Learn: rebind a fader to a knob or fader of the MIDI controller'
            }
            onClick={toggleLearn}
          >
            {armed ? 'Learn on' : 'Learn'}
          </Button>
        </div>
        <div className="rr-grid-faders">
          {faders.map((f) => (
            <Fader key={f.slot} f={f} armed={armed} />
          ))}
        </div>
      </Group>
      <div className="rr-deck-side">
        <Group title="Editor look" testId="deck-looks">
          <div className="flex flex-wrap gap-1">
            {deckLooks().map((l) => (
              <Button
                key={l.id}
                size="lg"
                variant={presetId === l.id ? 'primary' : 'default'}
                data-testid={`deck-look-${l.id}`}
                aria-pressed={presetId === l.id}
                tip={l.key ? `Editor look ${l.name} (${l.key})` : `Editor look ${l.name}`}
                onClick={() =>
                  void execCommand(
                    getWindowCommands(),
                    'look.preset',
                    l.index < 0 ? { id: l.id } : { index: l.index },
                  )
                }
              >
                {l.name}
              </Button>
            ))}
          </div>
        </Group>
        <Group title="Output" testId="deck-output">
          <Tooltip text={output.detail || output.text}>
            <div
              className="text-vj-panel-fg truncate"
              data-testid="deck-output-state"
              data-tone={output.tone}
            >
              {output.text.replace(/^Output: /, '')}
            </div>
          </Tooltip>
        </Group>
        <Group title="Later" testId="deck-reserved">
          <div className="rr-grid-reserved">
            {RESERVED_DECK_ITEMS.map((r) => (
              <Button
                key={r.id}
                size="lg"
                disabled
                aria-disabled="true"
                data-testid={`deck-reserved-${r.id}`}
                data-reserved="true"
                tip={r.title}
                className="rr-reserved"
              >
                {r.label}
              </Button>
            ))}
          </div>
        </Group>
      </div>
    </div>
  );
}
