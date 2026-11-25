import { describe, expect, it } from 'vitest';
import type { CompileRequest, CompileResponse } from '../../shared/compiler-protocol';
import { createCompilerClient } from './compiler-client';

function resp(req: CompileRequest): CompileResponse {
  return {
    ...req,
    result: null,
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
  };
}

describe('compiler client', () => {
  it('drops the stale response when the older compile finishes last', async () => {
    const releases: Array<() => void> = [];
    const api = {
      compiler: {
        compile: (req: CompileRequest) =>
          new Promise<CompileResponse>((res) => releases.push(() => res(resp(req)))),
      },
    };
    const client = createCompilerClient(api);
    const p1 = client.compile('s', 'f', 'a');
    const p2 = client.compile('s', 'f', 'b');
    releases[1]!();
    releases[0]!();
    expect((await p2)?.revision).toBe(2);
    expect(await p1).toBeNull();
  });
});
