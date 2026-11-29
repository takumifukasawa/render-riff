/**
 * A401: the actor-type icon set (decision 0015 "Lights in the Scene view": hierarchy rows and the
 * inspector header show the type). Inline SVGs drawn from the shared data of actor-icon-shapes.ts
 * (G401: the Scene view's icon overlay draws the same data on its canvas), keyed by the registry's
 * icon ids, in `currentColor` with a 1.5 px stroke, so an icon has the contrast of the text beside
 * it (panel text tokens reach 4.5:1, styles/contrast.test.ts; decision 0013 asks 3:1 for
 * non-text). An id without a drawing (an extension's own) falls back to the generic box.
 */
import { actorIconShapes, type IconShape } from './actor-icon-shapes';

export { hasActorIcon } from './actor-icon-shapes';

function Shape({ s }: { s: IconShape }) {
  if ('path' in s) return <path d={s.path} />;
  if ('circle' in s) return <circle cx={s.circle[0]} cy={s.circle[1]} r={s.circle[2]} />;
  const [x, y, width, height, rx] = s.rect;
  return (
    <rect
      x={x}
      y={y}
      width={width}
      height={height}
      rx={rx}
      strokeDasharray={s.dash ? s.dash.join(' ') : undefined}
    />
  );
}

export function ActorIcon(p: { icon: string; testId?: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      data-icon={p.icon}
      data-testid={p.testId}
      className={`shrink-0 ${p.className ?? ''}`}
    >
      {actorIconShapes(p.icon).map((s, i) => (
        <Shape key={i} s={s} />
      ))}
    </svg>
  );
}
