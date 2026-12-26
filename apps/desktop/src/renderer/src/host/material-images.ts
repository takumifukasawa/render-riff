/**
 * M4T: the images of the materials (material-files.ts): what each material in use wants from the
 * texture store (texture-store.ts), and the set it is drawn with. A slot whose image is on its way or
 * cannot be read keeps the one it had. An image that arrives moves `revision` (the meshes are packed
 * again), not `fileRevision`: the editor is told only what is wrong with one (`imageProblems`).
 * Also which GLSL files need the textured variant because a material gives them a built-in texture
 * (material-variant.ts). Plain functions.
 */
import {
  MATERIAL_TEXTURE_SLOTS,
  materialTextureUses,
  TEXTURES_DIR,
  type MaterialFile,
  type MaterialTextureUse,
} from '@render-riff/scene';
import {
  isDrawnSlot,
  TEXTURE_SLOT_COUNT,
  textureSetOf,
  type MaterialTextureSet,
  type TextureImage,
} from '../stage3/scene/material-textures';
import { rebuildFileSlot } from './file-slots';
import type { MaterialEntry, Materials } from './material-files';
import { materialRequestId, materialRequestOf } from './material-variant';
import { holdTextures, syncTextures, textureKey, textureStatus } from './texture-store';

/** The images of one material (`MaterialEntry.images`). */
export type EntryImages = {
  uses: readonly MaterialTextureUse[];
  /** By slot: the store's key of the image that is drawn. */
  drawn: (string | null)[];
  set: MaterialTextureSet | null;
};

export const createEntryImages = (): EntryImages => ({
  uses: [],
  drawn: new Array<string | null>(TEXTURE_SLOT_COUNT).fill(null),
  set: null,
});

/** The materials whose images count: those in use and those still drawn. */
const inUse = (self: Materials): MaterialEntry[] =>
  [...new Set([...self.referenced, ...self.leaving])].flatMap((id) => self.entries.get(id) ?? []);

const usesOf = (e: MaterialEntry): MaterialTextureUse[] =>
  materialTextureUses(e.live?.textures, e.now.declaration);

/** Follow the materials in use and the images that came. After every `now` is up to date. */
export function refreshMaterialImages(self: Materials): void {
  const { textures } = self;
  if (!textures) return;
  self.texturesSeen = textures.revision;
  const used = inUse(self);
  for (const e of self.entries.values()) e.images.uses = [];
  for (const e of used) e.images.uses = usesOf(e);
  syncTextures(
    textures,
    used.flatMap((e) => e.images.uses),
  );
  for (const e of self.entries.values()) {
    const { images } = e;
    const slots = new Array<TextureImage | null>(TEXTURE_SLOT_COUNT).fill(null);
    const drawn = new Array<string | null>(TEXTURE_SLOT_COUNT).fill(null);
    for (const u of images.uses) {
      const before = images.drawn[u.slot] ?? null;
      for (const key of [textureKey(u), before]) {
        const image = key === null ? null : (textures.entries.get(key)?.image ?? null);
        if (!image) continue;
        slots[u.slot] = image;
        drawn[u.slot] = key;
        break;
      }
    }
    images.drawn = drawn;
    const set = textureSetOf(slots);
    if (set?.key === images.set?.key) continue;
    images.set = set;
    e.now = withImages(e.now, set);
    e.liveSet.drawn = null;
    self.revision++;
  }
  holdTextures(
    textures,
    used.flatMap((e) => e.images.drawn.filter((k) => k !== null)),
  );
}

/** `now` drawn with `set`. */
export function withImages(
  now: MaterialEntry['now'],
  set: MaterialTextureSet | null,
): MaterialEntry['now'] {
  const { shader, values, declaration } = now;
  return { shader, values, declaration, ...(set ? { textures: set } : {}) };
}

/** What is wrong with the images of `e`; `over`: also those over the limit (told once for all). */
export function imageProblems(self: Materials, e: MaterialEntry, over = false): string[] {
  const { textures } = self;
  if (!textures) return [];
  return e.images.uses.flatMap((u) => {
    const s = textureStatus(textures, u);
    if (s.problem !== null) return [`textures.${u.name}: ${s.problem}`];
    return over && s.over ? [`textures.${u.name}: ${u.file} is not loaded: too many textures`] : [];
  });
}

/** M4X: the images of the materials in use that are not there or cannot be read (an export stops). */
export function unreadableImages(
  self: Materials,
): { material: string; file: string; message: string }[] {
  const { textures } = self;
  if (!textures) return [];
  return [...self.referenced].flatMap((id) =>
    (self.entries.get(id)?.images.uses ?? []).flatMap((u) => {
      const e = textures.entries.get(textureKey(u));
      if (e?.state !== 'missing' && e?.state !== 'failed') return [];
      const message = e.state === 'missing' ? 'file not found in the project' : (e.problem ?? '');
      return [{ material: id, file: `${TEXTURES_DIR}/${u.file}`, message }];
    }),
  );
}

/**
 * The files `e` still waits for: `all`, or those of slots that show nothing yet. Also of a material
 * the scene names since a moment ago, which nobody asked the store for.
 */
export function pendingImages(self: Materials, e: MaterialEntry, all = true): string[] {
  const { textures } = self;
  if (!textures) return [];
  return usesOf(e)
    .filter((u) => textureStatus(textures, u).loading && (all || !e.images.drawn[u.slot]))
    .map((u) => u.file);
}

const givesBuiltin = (f: MaterialFile): boolean =>
  MATERIAL_TEXTURE_SLOTS.some((slot) => f.textures?.[slot] !== undefined);

/** `f` names an image for a slot the built-in look draws (`normal` is not yet: M4N). */
export const givesDrawnImage = (f: MaterialFile | null): boolean =>
  MATERIAL_TEXTURE_SLOTS.some((slot, i) => f?.textures?.[slot] !== undefined && isDrawnSlot(i));

/** The GLSL files a material in use gives a built-in texture: compiled as the textured variant. */
export function followVariants(self: Materials): void {
  self.textured.clear();
  for (const e of inUse(self))
    for (const f of [e.file, e.live])
      if (f?.shader !== undefined && givesBuiltin(f)) self.textured.add(f.shader);
  for (const file of self.slots.referenced) {
    const p = self.params.get(file);
    if (!p || p.variant === null || p.variant === wantsTextured(self, file, p.text)) continue;
    // busy: at the next frame
    if (!rebuildFileSlot(self.slots, file)) self.dirty = true;
  }
}

const wantsTextured = (self: Materials, file: string, code: string): boolean =>
  materialRequestOf(materialRequestId(file, code, self.textured.has(file)))!.textures;

/** A compile request of a variant its file is not compiled with any more: no part of an export. */
export function isOldVariant(self: Materials, fragmentId: string): boolean {
  const r = materialRequestOf(fragmentId);
  const variant = r && self.params.get(r.file)?.variant;
  return r !== null && variant != null && variant !== r.textures;
}
