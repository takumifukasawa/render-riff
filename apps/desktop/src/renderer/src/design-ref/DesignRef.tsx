/**
 * The design reference page (UI07, decision 0017 addendum): one dev page to check the screen
 * designs and each part's design against the definition, so the UI does not drift.
 *   tokens  every `--vj-*` token with its live value and contrast
 *   parts   every kit part with its behaviour, and the variant matrix (size x tone x density)
 *   states  every kit part x every state, forced (hover / focus-visible by `data-force`)
 *   screens every editor panel / screen: the REAL component fed with fixture data
 *   stability the layout stability blocks (UI08): a part / screen x text x state, measured by the e2e
 *   usage   which panel uses which kit part, and what still draws its own control (computed)
 * Reached with `?kit=1[#section]` in a dev / e2e build (`RENDER_RIFF_KIT_GALLERY=1 npm run dev`);
 * the section is the URL hash. Navigation is the kit's Tabs; styling is tokens only.
 */
import { useState } from 'react';
import { Tabs } from '../kit';
import { PartsGallery } from '../kit/Gallery';
import { GalleryStates } from '../kit/GalleryStates';
import { TokenSheet } from '../kit/TokenSheet';
import { Screens } from './Screens';
import { Stability } from './Stability';
import { UsageMap } from './UsageMap';

export const SECTIONS = [
  { id: 'tokens', label: 'Tokens' },
  { id: 'parts', label: 'Parts' },
  { id: 'states', label: 'States' },
  { id: 'screens', label: 'Screens' },
  { id: 'stability', label: 'Stability' },
  { id: 'usage', label: 'Usage map' },
] as const;
export type SectionId = (typeof SECTIONS)[number]['id'];

/** The section named by a URL hash (`#screens`); the first one for anything else. */
export function sectionFromHash(hash: string): SectionId {
  const id = hash.replace(/^#/, '');
  return SECTIONS.find((s) => s.id === id)?.id ?? SECTIONS[0].id;
}

function show(id: SectionId) {
  switch (id) {
    case 'tokens':
      return <TokenSheet />;
    case 'parts':
      return <PartsGallery />;
    case 'states':
      return <GalleryStates />;
    case 'screens':
      return <Screens />;
    case 'stability':
      return <Stability />;
    case 'usage':
      return <UsageMap />;
  }
}

export function DesignRef() {
  const [section, setSection] = useState<SectionId>(() => sectionFromHash(location.hash));
  return (
    <main className="rr-gallery" data-testid="kit-gallery" data-section={section}>
      <h1>Design reference</h1>
      <Tabs
        aria-label="Design reference sections"
        testId="design-ref-tabs"
        tabs={SECTIONS.map((s) => ({ id: s.id, label: s.label, testId: `design-ref-tab-${s.id}` }))}
        value={section}
        onChange={(id) => {
          const next = sectionFromHash(id);
          setSection(next);
          history.replaceState(null, '', `#${next}`);
        }}
        renderPanel={(id) => <div className="rr-gallery-panel">{show(sectionFromHash(id))}</div>}
      />
    </main>
  );
}
