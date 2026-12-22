// Browser mock of the Mac side, for `npm run dev` without a device. Echoes writes back as values.
import type { RemoteParamInfo, RemoteSurfaceMessage } from '@render-riff/frame-format';
import type { RemoteBridge, RemoteInbound } from './bridge';

const P = (id: string, label: string, over: Partial<RemoteParamInfo>): RemoteParamInfo => ({
  id,
  label,
  type: 'float',
  min: 0,
  max: 1,
  n: 0.5,
  held: false,
  ...over,
});

export const mockSurface: RemoteSurfaceMessage = {
  kind: 'remoteSurface',
  rev: 1,
  part: 0,
  parts: 1,
  pages: [
    {
      name: 'Lanes',
      controls: [
        { type: 'fader', params: ['vfx.pointcloud.throttle'] },
        { type: 'fader', params: ['grade.vignette.intensity'] },
        { type: 'xy', params: ['grade.vignette.intensity', 'grade.vignette.smoothness'] },
        { type: 'toggle', params: ['field.enabled'] },
        { type: 'toggle', params: ['field.mode'] },
        { type: 'button', params: ['particles.reset'] },
        { type: 'fader', params: ['nope'], disabled: 'unknown param nope' },
      ],
    },
    { name: 'Post', controls: [{ type: 'fader', params: ['post.bloom'] }] },
  ],
  params: [
    P('vfx.pointcloud.throttle', 'Throttle', { n: 0.3, held: true }),
    P('grade.vignette.intensity', 'Vignette', { max: 2 }),
    P('grade.vignette.smoothness', 'Smoothness', {}),
    P('field.enabled', 'Field', { type: 'bool', n: 1 }),
    P('field.mode', 'Mode', { type: 'enum', options: ['soft', 'hard', 'mix'], n: 0 }),
    P('particles.reset', 'Reset', { type: 'trigger', n: 0 }),
    P('post.bloom', 'Bloom', { min: 0, max: 100, n: 0.2 }),
  ],
  presets: ['Intro', 'Drop', 'Outro'],
};

export function createMockBridge(): RemoteBridge {
  const msgs = new Set<(m: RemoteInbound) => void>();
  const rxs = new Set<() => void>();
  const values: Record<string, { n: number; held: boolean }> = {};
  for (const p of mockSurface.params) values[p.id] = { n: p.n, held: p.held };
  const emit = (m: RemoteInbound) => {
    for (const l of msgs) l(m);
    for (const l of rxs) l();
  };
  // Heartbeat like the Mac's 1 s ping.
  let beat: ReturnType<typeof setInterval> | null = null;
  const start = () => (beat ??= setInterval(() => rxs.forEach((l) => l()), 1000));
  return {
    async send(msg) {
      if (msg.kind === 'remoteOpen') {
        if (msg.open)
          setTimeout(
            () =>
              emit({
                ...mockSurface,
                params: mockSurface.params.map((p) => ({ ...p, ...values[p.id] })),
              }),
            100,
          );
        return;
      }
      const changed = msg.writes.map((w) => {
        values[w.id] = { n: w.n, held: values[w.id]?.held ?? false };
        return { id: w.id, n: w.n, held: values[w.id]!.held };
      });
      console.info('[mock remote] input', msg);
      setTimeout(
        () => emit({ kind: 'remoteValues', rev: msg.rev, seq: msg.seq, values: changed }),
        60,
      );
    },
    async onMessage(l) {
      msgs.add(l);
      start();
      return () => void msgs.delete(l);
    },
    async onRx(l) {
      rxs.add(l);
      return () => void rxs.delete(l);
    },
  };
}
