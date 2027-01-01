import { expect, it } from 'vitest';
import { createPortReader, encodePortMessage } from './port-stream';

it('gives the messages back however the response is cut', () => {
  const messages = [
    { type: 'frame', frameId: 7, clockOffsetMs: null, payload: new Uint8Array([1, 2, 3]).buffer },
    { type: 'control', message: { state: 'streaming' } },
    { type: 'frame', frameId: 8, source: undefined, payload: new ArrayBuffer(0) },
  ];
  const all = Uint8Array.from(messages.flatMap((m) => [...encodePortMessage(m)]));
  for (const cut of [1, 5, 9, all.length]) {
    const got: unknown[] = [];
    const read = createPortReader((m) => got.push(m));
    for (let i = 0; i < all.length; i += cut) read(all.slice(i, i + cut));
    expect(got).toStrictEqual(messages);
  }
});
