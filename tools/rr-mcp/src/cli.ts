#!/usr/bin/env -S npx tsx
/**
 * rr-mcp: the MCP stdio bridge to a running Render Riff app (F7, decision 0021 E / F), and
 * `--call <method> [json]` for shells. It never launches Electron: with no app running it says so.
 */
import { parseArgs, USAGE } from './args';
import { bridgeCall, closeBridge, createBridge, liveInstances } from './bridge';
import { isRpcError } from './client';
import { describeInstances, NO_INSTANCE_MESSAGE } from './instance';
import { serveMcp } from './server';
import { formatError } from './tools';

async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    process.stderr.write(`rr-mcp: ${parsed.message}\n\n${USAGE}\n`);
    return 2;
  }
  const b = createBridge({ instance: parsed.instance });
  const { mode } = parsed;
  if (mode.kind === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (mode.kind === 'instances') {
    const list = liveInstances(b);
    process.stdout.write(
      list.length > 0 ? `${describeInstances(list)}\n` : `${NO_INSTANCE_MESSAGE}\n`,
    );
    return list.length > 0 ? 0 : 1;
  }
  if (mode.kind === 'serve') {
    await serveMcp(b);
    return -1; // keep serving until stdin closes
  }
  try {
    const result = await bridgeCall(b, mode.method, mode.params);
    process.stdout.write(`${JSON.stringify(result ?? null, null, 2)}\n`);
    return 0;
  } catch (e) {
    const text = isRpcError(e)
      ? e.code === 'noInstance'
        ? e.message
        : formatError(e.code, e.message, e.data)
      : formatError('internal', (e as Error).message, {});
    process.stderr.write(`${text}\n`);
    return 1;
  } finally {
    closeBridge(b);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (e) => {
    process.stderr.write(`rr-mcp: ${(e as Error).stack ?? e}\n`);
    process.exit(1);
  },
);
