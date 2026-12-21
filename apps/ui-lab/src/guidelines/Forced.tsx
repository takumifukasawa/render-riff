/**
 * GL1: pins a hover or focus look on the parts inside it, through vernia-ui's own
 * `data-force` hook (its CSS draws `[data-force~='hover']` like :hover and
 * `[data-force~='focus-visible']` like the keyboard focus ring). The number field and the vector
 * field take it on their outer `.vn-num` / `.vn-num-vector` (vernia-ui 0.3.5).
 */
import { useEffect, useRef, type ReactNode } from 'react';

const TARGETS =
  'input, button, [role="spinbutton"], [role="switch"], [role="checkbox"], .vn-num, .vn-num-vector';

export function Forced({
  state,
  children,
}: {
  state: 'hover' | 'focus-visible';
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = ref.current?.querySelectorAll<HTMLElement>(TARGETS) ?? [];
    els.forEach((el) => el.setAttribute('data-force', state));
  }, [state]);
  return (
    <div ref={ref} className="gl-forced">
      {children}
    </div>
  );
}
