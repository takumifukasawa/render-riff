/**
 * UL2a: the Inputs lab. Per kind of value, a row of variant cards (A / B / C), each a working
 * prototype bound to one shared value of that kind, so moving one moves the others and the feel
 * can be compared; under them an Inspector-like panel shows each variant in a real row (the Look
 * bar's control height, 18-24 px). Everything sits in `.lab-next`, so the Look bar applies.
 * Kinds are data (inputs/kinds.tsx); the board (VariantBoard.tsx) is generic over the value type.
 */
import type { ReactNode } from 'react';
import type { AnyInputKind } from './input-kinds';
import { INPUT_KINDS } from './kinds';

export function InputsLabPage({ kinds = INPUT_KINDS }: { kinds?: readonly AnyInputKind[] }) {
  return (
    <div className="lab-inputs">
      {kinds.map((k) => (
        <section key={k.id} className="lab-kind" aria-label={k.title} data-kind={k.id}>
          <h3>{k.title}</h3>
          {k.render() as ReactNode}
        </section>
      ))}
    </div>
  );
}
