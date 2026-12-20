/** File system side of recording / playback (Node). The logic lives in recorder.ts / player.ts. */
import { mkdir, open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { openClip, clipDurationSeconds, type ByteSource } from '@render-riff/frame-format';
import { RECORDING_FILE_RE, type RecordingInfo } from '../../shared/capture';
import type { OpenedClip } from './recorder';

export function clipFileName(nowMs: number): string {
  return `${new Date(nowMs).toISOString().replace(/[:.]/g, '-')}.rrclip`;
}

export async function createClipSink(dir: string, file: string): Promise<OpenedClip> {
  await mkdir(dir, { recursive: true });
  const fh = await open(join(dir, file), 'wx');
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
  const fh = await open(join(dir, file), 'r');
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

/** Clips in `dir`, newest first. Unreadable files are skipped. */
export async function listClips(dir: string): Promise<RecordingInfo[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: RecordingInfo[] = [];
  for (const file of names) {
    if (!RECORDING_FILE_RE.test(file)) continue;
    try {
      const src = await openClipFile(dir, file);
      try {
        const clip = await openClip(src);
        const st = await stat(join(dir, file));
        out.push({
          file,
          bytes: src.size,
          frames: clip.count,
          durationMs: Math.round(clipDurationSeconds(clip) * 1000),
          modifiedAt: st.mtimeMs,
          recovered: clip.recovered,
        });
      } finally {
        await src.close();
      }
    } catch {
      // not a readable clip
    }
  }
  return out.sort((a, b) => b.modifiedAt - a.modifiedAt || b.file.localeCompare(a.file));
}
