/**
 * UL1: the lab page. Section 1 compares every kit part in the current look and the target look
 * (`.lab-next`); section 2 is the NumberField prototype. The Look bar (UL1d) switches the next
 * column's face and sizes. Section 3 (UL2a) is the Inputs lab: several input methods per kind of
 * value side by side, bound to one value. Lab text on this page is for the person
 * comparing looks; it is not product copy. UL3a: a second page, "Guidelines" (#guidelines), holds
 * the heading-hierarchy options; the page and its option sit in the hash in front of the look.
 */
import { useEffect, useState, type MouseEvent } from 'react';
import { ComparePage } from './compare/ComparePage';
import { GuidelinesPage } from './guidelines/GuidelinesPage';
import { composeHash, routeFromHash, type Route } from './guidelines/route';
import { InputsLabPage } from './inputs/InputsLabPage';
import { LookBar, useLook } from './look/LookBar';
import { lookToHash } from './look/look';
import { NumberFieldPage } from './next/NumberFieldPage';

/** the page and heading option in the hash (UL3a); a typed or pasted hash switches the page */
function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(() => routeFromHash(window.location.hash));
  useEffect(() => {
    const onHash = () => setRoute(routeFromHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return [route, setRoute];
}

export function App() {
  const [look, setLook] = useLook();
  const [route, setRoute] = useRoute();
  const lookHash = lookToHash(look);
  useEffect(() => {
    const hash = composeHash(route, lookHash);
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }, [route, lookHash]);

  /** the URL hash holds the look (UL1d), so the section links scroll instead of replacing it */
  const jump = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const id = e.currentTarget.hash.slice(1);
    if (route.page !== 'lab') {
      setRoute({ ...route, page: 'lab' });
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView());
    } else document.getElementById(id)?.scrollIntoView();
  };
  const toGuidelines = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    setRoute({ ...route, page: 'guidelines' });
    document.documentElement.scrollTop = 0;
  };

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
          <a href="#guidelines" onClick={toGuidelines} aria-current={route.page === 'guidelines'}>
            Guidelines
          </a>
        </nav>
      </header>
      {route.page === 'guidelines' ? (
        <section id="guidelines" className="lab-section" aria-labelledby="lab-guidelines-h">
          <h2 id="lab-guidelines-h">Guidelines: heading hierarchy</h2>
          <GuidelinesPage
            opt={route.opt}
            onOpt={(opt) => setRoute({ ...route, opt })}
            lookKey={lookHash}
          />
        </section>
      ) : (
        <LabSections />
      )}
    </main>
  );
}

function LabSections() {
  return (
    <>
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
    </>
  );
}
