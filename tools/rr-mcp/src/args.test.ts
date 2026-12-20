import { describe, expect, it } from 'vitest';
import { parseArgs } from './args';

describe('parseArgs', () => {
  it('no arguments: serve over stdio', () => {
    expect(parseArgs([])).toEqual({ ok: true, mode: { kind: 'serve' }, instance: undefined });
  });

  it('--call <method> [json]', () => {
    expect(parseArgs(['--call', 'rr.status'])).toEqual({
      ok: true,
      mode: { kind: 'call', method: 'rr.status', params: undefined },
      instance: undefined,
    });
    expect(parseArgs(['--call', 'capture', '{"target":"game"}'])).toEqual({
      ok: true,
      mode: { kind: 'call', method: 'capture', params: { target: 'game' } },
      instance: undefined,
    });
  });

  it('--instance in any position, both spellings', () => {
    expect(parseArgs(['--instance', '123', '--call', 'rr.status'])).toMatchObject({
      ok: true,
      instance: '123',
    });
    expect(parseArgs(['--call', 'rr.status', '--instance=/work/tree'])).toMatchObject({
      ok: true,
      instance: '/work/tree',
    });
    expect(parseArgs(['--instance', '5'])).toMatchObject({ ok: true, mode: { kind: 'serve' } });
  });

  it('--instances lists, --help helps', () => {
    expect(parseArgs(['--instances'])).toMatchObject({ ok: true, mode: { kind: 'instances' } });
    expect(parseArgs(['--help'])).toMatchObject({ ok: true, mode: { kind: 'help' } });
  });

  it('refuses bad input with a message', () => {
    expect(parseArgs(['--call'])).toMatchObject({ ok: false });
    expect(parseArgs(['--call', 'x', '{bad'])).toMatchObject({
      ok: false,
      message: expect.stringContaining('JSON'),
    });
    expect(parseArgs(['--call', 'x', '{}', 'extra'])).toMatchObject({ ok: false });
    expect(parseArgs(['--instance'])).toMatchObject({ ok: false });
    expect(parseArgs(['--nope'])).toMatchObject({ ok: false });
  });
});
