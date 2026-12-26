/**
 * PB01 (decision 0016 Q121): the one place that maps a Project panel asset type to its label,
 * colour (the icon and the thin strip under it, UE5's asset colour bar; tokens in
 * styles/vj-tokens.css, >= 3:1 on the panel backgrounds: styles/contrast.test.ts) and icon.
 * Content thumbnails are later (type icons only now).
 */
import type { AssetType } from './project-model';

export type IconType = AssetType | 'folder';

export type AssetTypeInfo = { id: AssetType; label: string; color: string };

const color = (t: IconType) => `var(--vj-asset-${t})`;

/** In the type filter's order. */
export const ASSET_TYPES: readonly AssetTypeInfo[] = [
  { id: 'shader', label: 'Shader', color: color('shader') },
  { id: 'sdf', label: 'SDF map', color: color('sdf') },
  { id: 'scene', label: 'Scene', color: color('scene') },
  { id: 'recording', label: 'Recording', color: color('recording') },
  { id: 'lut', label: 'LUT', color: color('lut') },
  { id: 'image', label: 'Image', color: color('image') },
  { id: 'texture', label: 'Texture', color: color('texture') },
  { id: 'audio', label: 'Audio', color: color('audio') },
  { id: 'other', label: 'Other', color: color('other') },
];

const BY_ID = new Map(ASSET_TYPES.map((t) => [t.id, t]));

export function assetTypeInfo(t: AssetType): AssetTypeInfo {
  return BY_ID.get(t)!;
}

export const FOLDER_COLOR = color('folder');

/** 16x16 stroke paths (currentColor). */
const PATHS: Record<IconType, string> = {
  folder: 'M1.5 4.5v8h13v-7H7.5L6 3.5H2.5z',
  // </>
  shader: 'M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3.5 7 12.5',
  // a sphere with its equator
  sdf: 'M8 2a6 6 0 1 0 0 12A6 6 0 1 0 8 2zM2 8c1.5 1.6 10.5 1.6 12 0',
  // a clapperboard
  scene: 'M2 6.5h12v7H2zM2 6.5 3 3l11-1 .5 3M5.5 3l1.5 3.5M9.5 2.5l1.5 3.8',
  // a film frame with a record dot
  recording: 'M2 3.5h12v9H2zM8 6a2 2 0 1 0 0 4 2 2 0 1 0 0-4zM4 3.5v9M12 3.5v9',
  // a 3x3 grid (a lookup cube face)
  lut: 'M2.5 2.5h11v11h-11zM6.2 2.5v11M9.8 2.5v11M2.5 6.2h11M2.5 9.8h11',
  // a picture with a hill
  image: 'M2 3h12v10H2zM2 11.5l4-4 3 3 2-2 3 3M10.5 6.2a.9.9 0 1 0 .01 0',
  // a checkered square
  texture: 'M2.5 2.5h11v11h-11zM8 2.5v11M2.5 8h11M8 5.2h5.5M10.8 2.5V8M2.5 10.8H8M5.2 8v5.5',
  // a speaker with a sound wave
  audio: 'M2 6v4h2.5L8 13V3L4.5 6zM10.5 5.5a3.5 3.5 0 0 1 0 5M12.3 3.7a6 6 0 0 1 0 8.6',
  // a page with a folded corner
  other: 'M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3',
};

export function AssetIcon({ type, size = 16 }: { type: IconType; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={type}
      style={{ color: type === 'folder' ? FOLDER_COLOR : color(type), flex: 'none' }}
    >
      <path d={PATHS[type]} />
    </svg>
  );
}
