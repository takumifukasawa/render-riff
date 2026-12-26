/** M4T, tests only: a `textures/` folder in memory, and a decoder and GPU that only count. */
import type { TextureFilesApi, TextureSnapshot } from '../../../../shared/texture-files';
import type { TextureStoreDeps } from '../texture-store';

/** Texts stand for images: `64x32`; `broken` is none. */
export function textureKit(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  const time = new Map<string, number>();
  const gpu = { device: { id: 1 } as unknown as GPUDevice | null };
  const reads: string[] = [];
  const live = new Set<string>();
  const unreadable = new Set<string>();
  let clock = 0;
  let seq = 0;
  let told: (s: TextureSnapshot) => void = () => {};
  const stamp = (file: string) => ({
    bytes: disk.get(file)!.length,
    mtimeMs: time.get(file) ?? 0,
  });
  const snapshot = (): TextureSnapshot => ({
    seq: ++seq,
    files: [...disk.keys()].sort().map((file) => ({ file, ...stamp(file) })),
    truncated: false,
  });
  const api: TextureFilesApi = {
    files: async () => snapshot(),
    importFiles: () => Promise.reject(new Error('not in this kit')),
    onSnapshot: (cb) => {
      told = cb;
      return () => (told = () => {});
    },
    read: async (file) => {
      reads.push(file);
      if (unreadable.has(file))
        throw new Error("Error invoking remote method 'textures:read': Error: too large");
      return { ...stamp(file), data: new TextEncoder().encode(disk.get(file)!) };
    },
  };
  const images: Required<Pick<TextureStoreDeps, 'decode' | 'upload'>> = {
    decode: async (data) => {
      const m = /^(\d+)x(\d+)/.exec(new TextDecoder().decode(data));
      if (!m) throw new Error('no image');
      const source = { close: () => {} } as ImageBitmap;
      return { source, width: Number(m[1]), height: Number(m[2]), shrunkFrom: null };
    },
    upload: async (_device, _image, _space, label) => {
      const name = `${label} #${live.size}`;
      live.add(name);
      return { createView: () => ({}), destroy: () => live.delete(name) } as unknown as GPUTexture;
    },
  };
  return {
    ...{ disk, gpu, reads, live, unreadable, api, images },
    now: () => clock,
    advance: (ms: number) => void (clock += ms),
    /** Write (null: delete) a file and tell. */
    put: (file: string, text: string | null) => {
      if (text === null) disk.delete(file);
      else disk.set(file, text);
      time.set(file, (time.get(file) ?? 0) + 1);
      told(snapshot());
    },
  };
}
