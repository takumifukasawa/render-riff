/**
 * M4X (plan f4-m4-materials.md T9): the images of the materials (`textures/`) in the player. All are read
 * before the start screen: one that is not there is the page's failure text, not a scene without it. The
 * output side then reads them from memory (`TextureFilesApi`; again after a device loss). They never change.
 */
import { TEXTURES_DIR } from '@render-riff/scene';
import type { TextureFilesApi } from '../../desktop/src/shared/texture-files';
import { fetchFolderBytes, type FetchLike, type PlayerManifest } from './export-folder';

/** Name in `textures/` -> its bytes. */
export type FolderImages = ReadonlyMap<string, Uint8Array<ArrayBuffer>>;

export async function loadFolderImages(
  base: string,
  m: Pick<PlayerManifest, 'files'>,
  f: FetchLike,
): Promise<FolderImages> {
  const paths = m.files.filter((x) => x.kind === 'texture').map((x) => x.path);
  return new Map(
    await Promise.all(
      paths.map(
        async (path) =>
          [path.slice(TEXTURES_DIR.length + 1), await fetchFolderBytes(base, path, f)] as const,
      ),
    ),
  );
}

export function folderTextures(images: FolderImages): TextureFilesApi {
  const about = (data: Uint8Array) => ({ bytes: data.byteLength, mtimeMs: 0 });
  return {
    files: async () => ({
      seq: 1,
      files: [...images].map(([file, data]) => ({ file, ...about(data) })),
      truncated: false,
    }),
    onSnapshot: () => () => {},
    importFiles: async () => {
      throw new Error('the web player cannot import files');
    },
    read: async (file) => {
      const data = images.get(file);
      if (!data) throw new Error(`${TEXTURES_DIR}/${file} is not in the export`);
      return { ...about(data), data };
    },
  };
}
