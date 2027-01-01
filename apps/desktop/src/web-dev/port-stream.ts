/**
 * Messages of a main-side MessagePort on their way to a page, as one HTTP response: capture frames
 * are too large for the dev socket's JSON. A record: u32 header length, u32 payload length (LE),
 * the message as JSON (codec.ts) without its `payload`, the payload's bytes.
 */
import { decodeIpc, encodeIpc } from './codec';

const NO_PAYLOAD = 0xffffffff;
const LENGTHS = 8;

export function encodePortMessage(m: Record<string, unknown>): Uint8Array {
  const { payload, ...rest } = m;
  if (payload !== undefined && !(payload instanceof ArrayBuffer))
    throw new Error('a port message payload is an ArrayBuffer');
  const head = new TextEncoder().encode(JSON.stringify(encodeIpc(rest)));
  const out = new Uint8Array(LENGTHS + head.length + (payload?.byteLength ?? 0));
  const view = new DataView(out.buffer);
  view.setUint32(0, head.length, true);
  view.setUint32(4, payload ? payload.byteLength : NO_PAYLOAD, true);
  out.set(head, LENGTHS);
  if (payload) out.set(new Uint8Array(payload), LENGTHS + head.length);
  return out;
}

/** Feeds the response's chunks (cut anywhere); calls `onMessage` for each whole record. */
export function createPortReader(
  onMessage: (m: Record<string, unknown>) => void,
): (chunk: Uint8Array) => void {
  let chunks: Uint8Array[] = [];
  let size = 0;
  let need = LENGTHS;
  const join = (): Uint8Array => {
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
    return all;
  };
  return (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
    if (size < need) return; // joined once per record, not once per chunk
    let rest = join();
    for (;;) {
      need = LENGTHS;
      if (rest.length < need) break;
      const view = new DataView(rest.buffer, rest.byteOffset);
      const head = view.getUint32(0, true);
      const body = view.getUint32(4, true);
      const bytes = body === NO_PAYLOAD ? 0 : body;
      need = LENGTHS + head + bytes;
      if (rest.length < need) break;
      const json = new TextDecoder().decode(rest.subarray(LENGTHS, LENGTHS + head));
      const m = decodeIpc(JSON.parse(json)) as Record<string, unknown>;
      if (body !== NO_PAYLOAD) m['payload'] = rest.slice(LENGTHS + head, need).buffer;
      rest = rest.subarray(need);
      onMessage(m);
    }
    chunks = rest.length > 0 ? [rest] : [];
    size = rest.length;
  };
}
