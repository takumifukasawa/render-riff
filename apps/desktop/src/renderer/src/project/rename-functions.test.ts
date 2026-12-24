import { expect, it, vi } from 'vitest';
import { moveRenamedFunctions } from './rename-functions';

it('F4R: only a function with a new id is moved; a failure is said and the next one goes on', async () => {
  const f = (was: string, id: string) => ({ was, id, label: id, from: `x/${was}`, to: `x/${id}` });
  const request = vi.fn(async (from: string) => {
    if (from === 'material.a') throw new Error('gone');
  });
  const failed = vi.fn();
  await moveRenamedFunctions(
    [f('material.a', 'material.b'), f('post.grade', 'post.grade'), f('post.a', 'post.b')],
    request,
    failed,
  );
  expect(request.mock.calls).toEqual([
    ['material.a', 'material.b'],
    ['post.a', 'post.b'],
  ]);
  expect(failed.mock.calls).toEqual([
    ['material.b: the engine could not move its applied code (Error: gone)'],
  ]);
});
