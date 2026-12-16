/**
 * UL2a: one kind's board in the Inputs lab: the variant cards side by side, all bound to one
 * shared value, and an Inspector-like panel with each variant in a real row.
 * UL2a5: a state switch (normal / disabled / invalid) applies to every card and row, and a static
 * panel shows each variant in all three states side by side.
 */
import { useState } from 'react';
import { FIELD_STATES, stateProps, type FieldState } from '@render-riff/riff-ui';
import { FieldRow, Section, Tabs } from '../kit';
import type { AnyInputKind, InputKind } from './input-kinds';

const STATE_TABS = FIELD_STATES.map((s) => ({ id: s, label: s[0]!.toUpperCase() + s.slice(1) }));

/** Wraps a typed kind for INPUT_KINDS (keeps T inside, so the list can mix value types). */
export function defineKind<T>(kind: InputKind<T>): AnyInputKind {
  return { id: kind.id, title: kind.title, render: () => <VariantBoard kind={kind} /> };
}

export function VariantBoard<T>({ kind }: { kind: InputKind<T> }) {
  const [value, setValue] = useState<T>(kind.initial);
  const [state, setState] = useState<FieldState>('normal');
  const sp = stateProps(state);
  return (
    <>
      <div className="lab-next lab-state-switch" data-testid={`lab-state-switch-${kind.id}`}>
        <Tabs
          tabs={STATE_TABS}
          value={state}
          onChange={(id) => setState(id as FieldState)}
          aria-label={`${kind.title} state`}
          variant="strip"
        />
      </div>
      <div className="lab-variants">
        {kind.variants.map((v) => (
          <div
            key={v.id}
            className="lab-next lab-panel lab-variant"
            data-variant={v.id}
            data-testid={`lab-variant-${kind.id}-${v.id}`}
          >
            <div className="lab-variant-head">
              <strong>{v.id}</strong>
              <span>{v.name}</span>
            </div>
            <v.Component
              label={`${kind.label} ${v.id}`}
              value={value}
              onChange={setValue}
              {...sp}
            />
            <p className="lab-variant-note">{v.note}</p>
          </div>
        ))}
        {kind.extras?.map((x) => (
          <div
            key={x.id}
            className="lab-next lab-panel lab-variant"
            data-extra={x.id}
            data-testid={`lab-extra-${kind.id}-${x.id}`}
          >
            <div className="lab-variant-head">
              <span>{x.name}</span>
            </div>
            <x.Component {...sp} />
            <p className="lab-variant-note">{x.note}</p>
          </div>
        ))}
      </div>
      <div className="lab-variants-foot">
        <div className="lab-next lab-panel lab-variant-rows" data-testid={`lab-rows-${kind.id}`}>
          <Section title="Inspector">
            {kind.variants.map((v) => (
              <FieldRow key={v.id} label={`${kind.label} ${v.id}`}>
                <v.Component
                  label={`${kind.label} ${v.id} (row)`}
                  inRow
                  value={value}
                  onChange={setValue}
                  {...sp}
                />
              </FieldRow>
            ))}
          </Section>
        </div>
        <div
          className="lab-next lab-panel lab-variant-states"
          data-testid={`lab-states-${kind.id}`}
        >
          <Section title="States">
            {kind.variants.map((v) => (
              <FieldRow key={v.id} label={`${kind.label} ${v.id}`}>
                <div className="lab-state-trio">
                  {FIELD_STATES.map((s) => (
                    <div key={s} className="lab-state-cell" data-state={s}>
                      <v.Component
                        label={`${kind.label} ${v.id} (${s})`}
                        inRow
                        value={value}
                        onChange={setValue}
                        {...stateProps(s)}
                      />
                    </div>
                  ))}
                </div>
              </FieldRow>
            ))}
          </Section>
        </div>
        <code className="lab-readout" title={kind.readout(value)}>
          {kind.readout(value)}
        </code>
      </div>
    </>
  );
}
