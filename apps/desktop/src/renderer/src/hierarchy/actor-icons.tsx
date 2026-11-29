/**
 * A401: the actor-type icon set (decision 0015 "Lights in the Scene view": hierarchy rows and the
 * inspector header show the type). Small inline SVGs keyed by the registry's icon ids, drawn in
 * `currentColor` with a 1.5 px stroke, so an icon has the contrast of the text beside it (panel
 * text tokens reach 4.5:1, styles/contrast.test.ts; decision 0013 asks 3:1 for non-text). An id
 * without a drawing (an extension's own) falls back to the generic box. Plain data + a function.
 */
import type { ReactNode } from 'react';

const ICONS: Readonly<Record<string, ReactNode>> = {
  empty: <path d="M3 3h3M10 3h3M3 13h3M10 13h3M3 3v3M3 10v3M13 3v3M13 10v3" />,
  mesh: (
    <>
      <path d="M8 2 13.5 5v6L8 14 2.5 11V5Z" />
      <path d="M2.5 5 8 8l5.5-3M8 8v6" />
    </>
  ),
  cube: (
    <>
      <path d="M8 2 13.5 5v6L8 14 2.5 11V5Z" />
      <path d="M2.5 5 8 8l5.5-3M8 8v6" />
    </>
  ),
  sdf: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M4.5 9.5c1.5 1 5.5 1 7 0" />
    </>
  ),
  light: (
    <>
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
    </>
  ),
  'light-directional': (
    <>
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
    </>
  ),
  'light-point': (
    <>
      <path d="M8 1.5a4 4 0 0 0-2.5 7.1V11h5V8.6A4 4 0 0 0 8 1.5Z" />
      <path d="M6 13h4M6.8 14.5h2.4" />
    </>
  ),
  'light-spot': (
    <>
      <path d="M6 2h4l1 4H5Z" />
      <path d="M5 6 2 14M11 6l3 8M2 14h12" />
    </>
  ),
  grid: <path d="M2 5h12M2 8h12M2 11h12M5 2v12M8 2v12M11 2v12" />,
  particles: (
    <>
      <circle cx="4" cy="5" r="1.2" />
      <circle cx="11" cy="3.5" r="1.2" />
      <circle cx="8" cy="8.5" r="1.2" />
      <circle cx="3.5" cy="12" r="1.2" />
      <circle cx="12" cy="11.5" r="1.2" />
    </>
  ),
  iphone: (
    <>
      <rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />
      <path d="M7 12.5h2" />
    </>
  ),
  camera: (
    <>
      <rect x="1.5" y="4.5" width="9" height="7" rx="1" />
      <path d="m10.5 7 4-2v6l-4-2" />
    </>
  ),
  // C401: a virtual camera (dashed body: it does not render by itself), the iPhone Camera, and
  // the Orbit / Follow components
  'virtual-camera': (
    <>
      <rect x="1.5" y="4.5" width="9" height="7" rx="1" strokeDasharray="2 1.5" />
      <path d="m10.5 7 4-2v6l-4-2" />
    </>
  ),
  'iphone-camera': (
    <>
      <rect x="1.5" y="3.5" width="8" height="9" rx="1.5" />
      <circle cx="5.5" cy="8" r="2" />
      <path d="m9.5 7 5-2v6l-5-2" />
    </>
  ),
  orbit: (
    <>
      <circle cx="8" cy="8" r="1.5" />
      <path d="M2 8a6 3 0 0 0 12 0 6 3 0 0 0-12 0" />
      <path d="m12.5 4.5 1.5 1.5-2 .5" />
    </>
  ),
  follow: (
    <>
      <circle cx="11.5" cy="8" r="2.5" />
      <path d="M1.5 8h5M4.5 5.5 7 8l-2.5 2.5" />
    </>
  ),
  // P401: Post Process Volume (a frame with a gradient band: the look of the whole picture)
  'post-process': (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M5 13 11 3M8.5 13 13 5.5" />
    </>
  ),
  missing: (
    <>
      <rect x="2" y="2" width="12" height="12" rx="1.5" strokeDasharray="2 2" />
      <path d="M6.3 6.2a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.6-.7 1.1M8 11.2v.3" />
    </>
  ),
};

const FALLBACK = <rect x="3" y="3" width="10" height="10" rx="1.5" />;

/** True when the set has a drawing for `id` (tests: every registered type has one). */
export const hasActorIcon = (id: string): boolean => id in ICONS;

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
      {ICONS[p.icon] ?? FALLBACK}
    </svg>
  );
}
