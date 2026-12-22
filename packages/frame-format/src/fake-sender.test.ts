// F5-9a: the fake iPhone sender speaks the remote-control kinds 9-12 (tools/fake-sender.ts).
// A raw TCP client plays the Mac: it reads what the fake sends and answers with surface / values.
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMessageReader,
  decodeMessage,
  encodeControlMessage,
  pushMessageReader,
  type Message,
} from './index';
import { startFakeSender, type FakeSender } from '../tools/fake-sender';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function sender(opts: Parameters<typeof startFakeSender>[0] = {}): Promise<FakeSender> {
  const s = await startFakeSender({ host: '127.0.0.1', port: 0, bonjour: false, ...opts });
  cleanups.push(() => s.close());
  return s;
}

type Mac = { sock: net.Socket; got: Message[] };

async function mac(port: number): Promise<Mac> {
  const sock = net.connect(port, '127.0.0.1');
  const got: Message[] = [];
  const reader = createMessageReader();
  sock.on('data', (chunk: Buffer) => {
    for (const raw of pushMessageReader(reader, chunk)) got.push(decodeMessage(raw));
  });
  await new Promise<void>((r) => sock.once('connect', () => r()));
  cleanups.push(() => void sock.destroy());
  return { sock, got };
}

const remoteOf = (m: Mac) => m.got.filter((x) => x.kind.startsWith('remote'));

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('fake sender remote (F5-9a)', () => {
  it('announces an open remote on every connection, and setOpen goes to every connection', async () => {
    const s = await sender({ remoteOpen: true });
    const a = await mac(s.port);
    await until(() => remoteOf(a).length === 1);
    expect(remoteOf(a)).toEqual([{ kind: 'remoteOpen', open: true }]);
    s.remote.setOpen(false);
    await until(() => remoteOf(a).length === 2);
    expect(remoteOf(a)[1]).toEqual({ kind: 'remoteOpen', open: false });
    // closed: a new connection hears nothing about the remote
    const b = await mac(s.port);
    await new Promise((r) => setTimeout(r, 100));
    expect(remoteOf(b)).toEqual([]);
    expect(s.remote.open).toBe(false);
  });

  it('records surfaces and values, inputs carry the surface rev and a rising seq, waitAck', async () => {
    const s = await sender();
    const m = await mac(s.port);
    await until(() => s.connections === 1);
    expect(s.remote.rev).toBeNull();
    m.sock.write(
      encodeControlMessage({
        kind: 'remoteSurface',
        rev: 3,
        part: 0,
        parts: 1,
        pages: [{ name: 'MIDI', controls: [{ type: 'fader', params: ['a.b'] }] }],
        params: [{ id: 'a.b', label: 'B', type: 'float', min: 0, max: 1, n: 0.5, held: false }],
        presets: [],
      }),
    );
    await until(() => s.remote.surfaces.length === 1);
    expect(s.remote.rev).toBe(3);

    const first = s.remote.input({ writes: [{ id: 'a.b', n: 0.25 }] });
    const second = s.remote.input({ press: ['x.reset'], action: { op: 'timeline.play' } });
    expect([first.seq, second.seq]).toEqual([1, 2]);
    await until(() => remoteOf(m).length === 2);
    expect(remoteOf(m)).toEqual([
      {
        kind: 'remoteInput',
        rev: 3,
        seq: 1,
        t: first.t,
        writes: [{ id: 'a.b', n: 0.25 }],
        press: [],
      },
      {
        kind: 'remoteInput',
        rev: 3,
        seq: 2,
        t: second.t,
        writes: [],
        press: ['x.reset'],
        action: { op: 'timeline.play' },
      },
    ]);

    const ack = s.remote.waitAck(2);
    m.sock.write(encodeControlMessage({ kind: 'remoteValues', rev: 3, seq: 1, values: [] }));
    m.sock.write(
      encodeControlMessage({
        kind: 'remoteValues',
        rev: 3,
        seq: 2,
        values: [{ id: 'a.b', n: 0.25, held: false }],
      }),
    );
    const got = await ack;
    expect(got.message.seq).toBe(2);
    expect(got.at).toBeGreaterThanOrEqual(second.sentAt);
    expect(s.remote.values.map((v) => v.message.seq)).toEqual([1, 2]);
    // an ack already received resolves at once
    expect((await s.remote.waitAck(1)).message.seq).toBe(1);
    await expect(s.remote.waitAck(9, 50)).rejects.toThrow(/seq >= 9/);
  });

  it('reports the configured link in its status', async () => {
    const s = await sender({ link: 'usb' });
    const m = await mac(s.port);
    await until(() => m.got.some((x) => x.kind === 'status'), 3000);
    const st = m.got.find((x) => x.kind === 'status');
    expect(st && st.kind === 'status' && st.status.link).toBe('usb');
  });
});
