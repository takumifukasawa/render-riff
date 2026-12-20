/**
 * Usage map (UI07): which renderer area uses which kit part, and where code still draws its own
 * control or style outside the kit. The data is `virtual:usage-map`, computed from the sources by
 * scripts/usage-map.mjs when the page is built / loaded; nothing here is written by hand.
 */
import usage from 'virtual:usage-map';
import { Section } from '../kit';

/** Parts that are components (capitalised); hooks / helpers are not columns. */
const COMPONENTS = usage.parts.filter((p) => /^[A-Z][a-z]/.test(p) && !p.startsWith('TYPE_'));

export function UsageMap() {
  const used = COMPONENTS.filter((c) => usage.panels.some((p) => (p.parts[c] ?? 0) > 0));
  const unused = COMPONENTS.filter((c) => !used.includes(c));
  const outside = usage.panels.filter((p) => p.own.length > 0);
  const total = outside.reduce((n, p) => n + p.own.length, 0);
  const exempt = usage.panels.flatMap((p) => p.exempt);
  return (
    <div className="rr-stack" data-testid="usage-map">
      <p className="rr-note">
        Computed from the source (scripts/usage-map.mjs). A number is how many times the panel
        folder references the kit part (JSX uses / calls). <b>own</b> = hand-made controls outside
        the kit; <b>style=</b> and <b>utility</b> = inline styles and Tailwind utility classes the
        panel still sets itself.
      </p>
      <div className="rr-gallery-scroll">
        <table className="rr-gallery-table" data-testid="usage-table">
          <thead>
            <tr>
              <th scope="col">Panel</th>
              <th scope="col">files</th>
              {used.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
              <th scope="col">own</th>
              <th scope="col">style=</th>
              <th scope="col">utility</th>
            </tr>
          </thead>
          <tbody>
            {usage.panels.map((p) => (
              <tr key={p.id} data-panel={p.id}>
                <th scope="row">{p.id}</th>
                <td>{p.files}</td>
                {used.map((c) => (
                  <td key={c} data-used={(p.parts[c] ?? 0) > 0 || undefined}>
                    {p.parts[c] ?? ''}
                  </td>
                ))}
                <td data-own={p.own.length > 0 || undefined}>{p.own.length || ''}</td>
                <td>{p.style.inline || ''}</td>
                <td>{p.style.utilities || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Section title={`Outside the kit: ${total} hand-made controls`}>
        <p className="rr-note">
          Kept at zero by scripts/check-handmade-controls.mjs (UI10): a hand-made control fails the
          check. Only a control that cannot be a kit part carries a `handmade-exempt: reason` marker
          and is listed below and in decision 0017.
        </p>
        <ul className="rr-gallery-list" data-testid="usage-outside" data-count={total}>
          {outside.flatMap((p) =>
            p.own.map((o) => (
              <li key={`${o.file}:${o.line}:${o.kind}`}>
                <code>{`${o.file}:${o.line}`}</code> {o.kind}
              </li>
            )),
          )}
          {total === 0 && <li data-none>None</li>}
        </ul>
        <ul className="rr-gallery-list" data-testid="usage-exempt" data-count={exempt.length}>
          {exempt.map((o) => (
            <li key={`${o.file}:${o.line}:${o.kind}`}>
              <code>{`${o.file}:${o.line}`}</code> {o.kind} (exempt: {o.reason})
            </li>
          ))}
        </ul>
      </Section>
      <Section title={`Kit parts no panel uses (${unused.length})`} defaultOpen={false}>
        <p data-testid="usage-unused">{unused.join(', ') || 'none'}</p>
      </Section>
    </div>
  );
}
