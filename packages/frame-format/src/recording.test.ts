import { describe, expect, it } from 'vitest';
import { ARKIT_CONVENTIONS, CLOCK_BASE, decodeFramePayload, encodeFramePayload } from './index';
import {
  CLIP_HEADER_BYTES,
  CLIP_INDEX_ENTRY_BYTES,
  CLIP_TRAILER_BYTES,
  ClipWriter,
  bytesSource,
  openClip,
} from './recording';

function payload(id: number, sessionId?: string): Uint8Array {
  return encodeFramePayload(
    {
      frameId: id,
      timestamps: { arkit: 100 + id / 30, sentAt: 1000 + id, clockBase: { ...CLOCK_BASE } },
      intrinsics: { fx: 1, fy: 1, cx: 1, cy: 1, referenceWidth: 2, referenceHeight: 2 },
      cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      conventions: { ...ARKIT_CONVENTIONS },
      trackingState: 'normal',
      ...(sessionId ? { sessionId } : {}),
    },
    [
      { name: 'rgb', format: 'jpeg', width: 2, height: 2, data: Uint8Array.from([0xff, 0xd8, id]) },
      { name: 'depth', format: 'f32', width: 2, height: 2, data: new Float32Array(4) },
    ],
  );
}

async function writeClip(n: number, finish = true): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const w = new ClipWriter({
    write: (b) => {
      chunks.push(b.slice());
      return Promise.resolve();
    },
  });
  for (let i = 0; i < n; i++) {
    await w.appendFrame(payload(i + 5), {
      frameId: i + 5,
      arkit: 100 + (i + 5) / 30,
      receivedAt: 5000 + i,
    });
  }
  if (finish) await w.finish();
  else await w.start();
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

describe('rrclip', () => {
  it('round trips frames and the index', async () => {
    const bytes = await writeClip(4);
    const r = await openClip(bytesSource(bytes));
    expect(r.recovered).toBe(false);
    expect(r.count).toBe(4);
    expect(r.entries.map((e) => e.frameId)).toEqual([5, 6, 7, 8]);
    expect(r.entries[2]!.receivedAt).toBe(5002);
    expect(r.entries[0]!.offset).toBe(CLIP_HEADER_BYTES);
    expect(r.durationSeconds).toBeCloseTo(3 / 30);
    const f = await r.readFrame(2);
    expect(f.payload).toEqual(payload(7));
    expect(decodeFramePayload(f.payload).meta.frameId).toBe(7);
    const ids: number[] = [];
    for await (const fr of r.frames(1)) ids.push(fr.entry.frameId);
    expect(ids).toEqual([6, 7, 8]);
    await expect(r.readFrame(4)).rejects.toThrow(RangeError);
  });

  it('stores messages verbatim (wire bytes)', async () => {
    const bytes = await writeClip(1);
    const p = payload(5);
    const msg = bytes.subarray(CLIP_HEADER_BYTES, CLIP_HEADER_BYTES + 8 + p.length);
    expect(new DataView(msg.buffer, msg.byteOffset).getUint32(0, true)).toBe(p.length);
    expect(msg[4]).toBe(1);
    expect(msg.subarray(8)).toEqual(p);
  });

  it('handles an empty clip', async () => {
    const r = await openClip(bytesSource(await writeClip(0)));
    expect(r.count).toBe(0);
    expect(r.recovered).toBe(false);
  });

  it('recovers a clip without footer by scanning', async () => {
    const full = await writeClip(3);
    const noFooter = full.subarray(
      0,
      full.length - 3 * CLIP_INDEX_ENTRY_BYTES - CLIP_TRAILER_BYTES,
    );
    const r = await openClip(bytesSource(noFooter));
    expect(r.recovered).toBe(true);
    expect(r.entries.map((e) => e.frameId)).toEqual([5, 6, 7]);
    expect((await r.readFrame(1)).payload).toEqual(payload(6));
  });

  it('ignores a partially written last message', async () => {
    const full = await writeClip(3);
    const noFooter = full.subarray(
      0,
      full.length - 3 * CLIP_INDEX_ENTRY_BYTES - CLIP_TRAILER_BYTES,
    );
    for (const cut of [1, 5, 40]) {
      const r = await openClip(bytesSource(noFooter.subarray(0, noFooter.length - cut)));
      expect(r.recovered).toBe(true);
      expect(r.entries.map((e) => e.frameId)).toEqual([5, 6]);
    }
  });

  it('falls back to a scan when the trailer is damaged', async () => {
    const full = writeClip(2);
    const bytes = (await full).slice();
    bytes[bytes.length - 20] = 0;
    const r = await openClip(bytesSource(bytes));
    expect(r.recovered).toBe(true);
    expect(r.count).toBe(2);
  });

  it('rejects non-clips', async () => {
    await expect(openClip(bytesSource(new Uint8Array(32)))).rejects.toThrow(/not an .rrclip/);
    await expect(openClip(bytesSource(new Uint8Array(4)))).rejects.toThrow();
  });

  it('carries sessionId in the frame meta and ignores it when absent', () => {
    expect(decodeFramePayload(payload(1, 'abc')).meta.sessionId).toBe('abc');
    expect('sessionId' in decodeFramePayload(payload(1)).meta).toBe(false);
  });
});
