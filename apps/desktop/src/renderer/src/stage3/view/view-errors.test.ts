import { expect, it } from 'vitest';
import type { GraphPassError } from '@render-riff/render-graph';
import { createViewErrors, GPU_ERROR_SHOWN_MS, viewErrorLine } from './view-errors';

const pass: GraphPassError = {
  pass: 'm2-cube',
  phase: 'prepare',
  message: 'boom',
  count: 1,
  disabled: false,
};

it('each error is shown until its cause is over; a lost device comes first', () => {
  const e = createViewErrors();
  expect(viewErrorLine(e, [], 0)).toBeNull();
  e.capture = 'bad conventions';
  e.gpu = { message: 'GPU error: x', at: 100 };
  e.device = 'GPU device lost';
  expect(viewErrorLine(e, [pass], 100)).toBe('GPU device lost');
  e.device = null;
  expect(viewErrorLine(e, [pass], 100)).toBe('pass m2-cube prepare failed: boom');
  expect(viewErrorLine(e, [], 100)).toBe('GPU error: x');
  expect(viewErrorLine(e, [], 100 + GPU_ERROR_SHOWN_MS)).toBe('bad conventions');
  e.capture = null;
  expect(viewErrorLine(e, [], 100 + GPU_ERROR_SHOWN_MS)).toBeNull();
});
