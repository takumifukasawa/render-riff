/**
 * UL1: the lab page. Section 1 compares every kit part in the current look and the target look
 * (`.lab-next`); section 2 is the NumberField prototype. The Look bar (UL1d) switches the next
 * column's face and sizes. Section 3 (UL2a) is the Inputs lab: several input methods per kind of
 * value side by side, bound to one value. Lab text on this page is for the person
 * comparing looks; it is not product copy.
 */
import type { MouseEvent } from 'react';
import { ComparePage } from './compare/ComparePage';
import { InputsLabPage } from './inputs/InputsLabPage';
import { LookBar, useLook } from './look/LookBar';
import { NumberFieldPage } from './next/NumberFieldPage';

/** the URL hash holds the look (UL1d), so the section links scroll instead of replacing it */
function jump(e: MouseEvent<HTMLAnchorElement>) {
  e.preventDefault();
  document.getElementById(e.currentTarget.hash.slice(1))?.scrollIntoView();
}

export function App() {
  const [look, setLook] = useLook();
  return (
    <main className="lab-page">
      <LookBar look={look} onChange={setLook} />
      <header className="lab-header">
        <h1>render-riff UI lab</h1>
        <nav>
          <a href="#compare" onClick={jump}>
            Current vs next
          </a>
          <a href="#number" onClick={jump}>
            NumberField prototype
          </a>
          <a href="#inputs" onClick={jump}>
            Inputs lab
          </a>
        </nav>
      </header>
      <section id="compare" className="lab-section" aria-labelledby="lab-compare-h">
        <h2 id="lab-compare-h">Current vs next</h2>
        <ComparePage />
      </section>
      <section id="number" className="lab-section" aria-labelledby="lab-number-h">
        <h2 id="lab-number-h">NumberField prototype</h2>
        <div className="lab-proto-wrap">
          <NumberFieldPage />
          <ul className="lab-notes">
            <li>Hover: ◂ ▸ at both ends step the value.</li>
            <li>
              Drag sideways; move up to go faster, down to go slower (continuously, ×0.01 to ×100);
              the ticks and the gauge at the right end show the speed.
            </li>
            <li>
              Ranged fields: press away from the value line to jump there; on the line to nudge.
            </li>
            <li>Click without moving: type a number or an expression in x (ƒ), Enter / Esc.</li>
            <li>Magnet button: snap On / Off (ticks on bars). Q while dragging = snap for now.</li>
            <li>Shortcuts only: Shift ×10, Alt ×0.1, ↑ ↓ when focused, Esc cancels a drag.</li>
          </ul>
        </div>
      </section>
      <section id="inputs" className="lab-section" aria-labelledby="lab-inputs-h">
        <h2 id="lab-inputs-h">Inputs lab</h2>
        <InputsLabPage />
      </section>
    </main>
  );
}
