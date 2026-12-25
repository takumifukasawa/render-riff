/** File system side of recording / playback (Node). The logic lives in recorder.ts / player.ts. */
import { mkdir, open as openFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { openClip, clipDurationSeconds, type ByteSource } from '@render-riff/frame-format';
import { RECORDING_FILE_RE, type RecordingInfo } from '../../shared/capture';
import type { OpenedClip } from './recorder';

export function clipFileName(nowMs: number): string {
  return `${new Date(nowMs).toISOString().replace(/[:.]/g, '-')}.rrclip`;
}

export async function createClipSink(dir: string, file: string): Promise<OpenedClip> {
  await mkdir(dir, { recursive: true });
  const fh = await openFile(join(dir, file), 'wx');
  return {
    write: async (bytes) => {
      let done = 0;
      while (done < bytes.length) {
        const { bytesWritten } = await fh.write(bytes, done, bytes.length - done);
        done += bytesWritten;
      }
    },
    close: () => fh.close(),
  };
}

export async function openClipFile(
  dir: string,
  file: string,
): Promise<ByteSource & { close(): Promise<void> }> {
  if (!RECORDING_FILE_RE.test(file)) throw new Error(`invalid recording file name: ${file}`);
  const fh = await openFile(join(dir, file), 'r');
  const { size } = await fh.stat();
  return {
    size,
    read: async (offset, length) => {
      const buf = new Uint8Array(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await fh.read(buf, done, length - done, offset + done);
        if (bytesRead === 0) throw new Error('unexpected end of file');
        done += bytesRead;
      }
      return buf;
    },
    close: () => fh.close(),
  };
}

/** What `listClips` read of a file, by name: used again while its size and mtime are the same. */
export type ClipListCache = Map<string, RecordingInfo>;
export const createClipListCache = (): ClipListCache => new Map();

export type ListClipsOptions = {
  cache?: ClipListCache;
  /** The file being written now, if any: left out (it has no footer yet, reading it is a full scan). */
  writing?: () => string | null;
  /** Test seam. */
  open?: typeof openClipFile;
};

/**
 * Clips in `dir`, newest first. Unreadable files are skipped. A clip without a footer (a crash) is
 * scanned frame by frame, so with `cache` a file is read once per size and mtime.
 */
export async function listClips(dir: string, o: ListClipsOptions = {}): Promise<RecordingInfo[]> {
  const open = o.open ?? openClipFile;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  for (const file of o.cache?.keys() ?? []) if (!names.includes(file)) o.cache!.delete(file);
  const out: RecordingInfo[] = [];
  for (const file of names) {
    if (!RECORDING_FILE_RE.test(file) || file === o.writing?.()) continue;
    try {
      const st = await stat(join(dir, file));
      const known = o.cache?.get(file);
      if (known && known.bytes === st.size && known.modifiedAt === st.mtimeMs) {
        out.push(known);
        continue;
      }
      const src = await open(dir, file);
      try {
        const clip = await openClip(src);
        const info: RecordingInfo = {
          file,
          bytes: src.size,
          frames: clip.count,
          durationMs: Math.round(clipDurationSeconds(clip) * 1000),
          modifiedAt: st.mtimeMs,
          recovered: clip.recovered,
        };
        out.push(info);
        o.cache?.set(file, info);
      } finally {
        await src.close();
      }
    } catch {
      // not a readable clip
    }
  }
  return out.sort((a, b) => b.modifiedAt - a.modifiedAt || b.file.localeCompare(a.file));
}
