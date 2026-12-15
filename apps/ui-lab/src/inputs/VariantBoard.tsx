/**
 * UL2a: one kind's board in the Inputs lab: the variant cards side by side, all bound to one
 * shared value, and an Inspector-like panel with each variant in a real row.
 */
import { useState } from 'react';
import { FieldRow, Section } from '../kit';
import type { AnyInputKind, InputKind } from './input-kinds';

/** Wraps a typed kind for INPUT_KINDS (keeps T inside, so the list can mix value types). */
export function defineKind<T>(kind: InputKind<T>): AnyInputKind {
  return { id: kind.id, title: kind.title, render: () => <VariantBoard kind={kind} /> };
}

export function VariantBoard<T>({ kind }: { kind: InputKind<T> }) {
  const [value, setValue] = useState<T>(kind.initial);
  return (
    <>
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
            <v.Component label={`${kind.label} ${v.id}`} value={value} onChange={setValue} />
            <p className="lab-variant-note">{v.note}</p>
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
                />
              </FieldRow>
            ))}
          </Section>
        </div>
        <code className="lab-readout">{kind.readout(value)}</code>
      </div>
    </>
  );
}
