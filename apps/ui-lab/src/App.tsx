/**
 * UL1: the lab page. It compares every kit part in the current look and the target look
 * (`.lab-next`); the next column draws its number and colour fields with vernia-ui. The Look bar
 * (UL1d) switches the next column's face and sizes. Generic inputs and their variants live in
 * vernia-ui and its own playground (decision 0038 §5); this page keeps only render-riff's
 * comparison. Lab text on this page is for the person comparing looks; it is not product copy.
 */
import { ComparePage } from './compare/ComparePage';
import { LookBar, useLook } from './look/LookBar';

export function App() {
  const [look, setLook] = useLook();
  return (
    <main className="lab-page">
      <LookBar look={look} onChange={setLook} />
      <header className="lab-header">
        <h1>render-riff UI lab</h1>
      </header>
      <section id="compare" className="lab-section" aria-labelledby="lab-compare-h">
        <h2 id="lab-compare-h">Current vs next</h2>
        <ComparePage />
      </section>
    </main>
  );
}
