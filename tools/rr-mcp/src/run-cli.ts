/** The command line of an app's bridge (decision 0021 E; S1b): `runCli` with the app's data. */
import type { ApiAppIdentity } from '../../../apps/desktop/src/main/api/identity';
import { parseArgs, usageText } from './args';
import { bridgeCall, bridgeConnection, closeBridge, createBridge, liveInstances } from './bridge';
import { describeInstances, noInstanceMessage } from './instance';
import type { McpApp } from './mcp-app';
import { isRpcError } from './rpc-error';
import { serveMcp } from './server';
import { formatError } from './tools';

export type CliApp = {
  /** The command's name in its messages. */
  readonly bin: string;
  readonly identity: ApiAppIdentity;
  readonly app: McpApp;
};

/** How a run ends: what it prints and its exit code. */
type CliEnd = { readonly code: number; readonly out?: string; readonly err?: string };

/** One run; null = serving MCP, the process lives until stdin closes. */
async function main(cli: CliApp, argv: readonly string[]): Promise<CliEnd | null> {
  const { bin, identity, app } = cli;
  const parsed = parseArgs(argv);
  if (!parsed.ok)
    return { code: 2, err: `${bin}: ${parsed.message}\n\n${usageText(bin, identity)}` };
  const b = createBridge({ identity, app, instance: parsed.instance });
  const { mode } = parsed;
  if (mode.kind === 'help') return { code: 0, out: usageText(bin, identity) };
  if (mode.kind === 'instances') {
    const list = liveInstances(b);
    return list.length > 0
      ? { code: 0, out: describeInstances(list) }
      : { code: 1, out: noInstanceMessage(identity) };
  }
  if (mode.kind === 'serve') {
    await serveMcp(app, bridgeConnection(b));
    return null;
  }
  try {
    const result = await bridgeCall(b, mode.method, mode.params);
    return { code: 0, out: JSON.stringify(result ?? null, null, 2) };
  } catch (e) {
    const err = isRpcError(e)
      ? e.code === 'noInstance'
        ? e.message
        : formatError(e.code, e.message, e.data, app.refusalHint)
      : formatError('internal', (e as Error).message, {});
    return { code: 1, err };
  } finally {
    closeBridge(b);
  }
}

/**
 * Write a line and wait until the system has all of it: a write to a pipe is asynchronous on
 * macOS, and `process.exit` drops what is still queued. Resolves to the error of a failed write,
 * or null; a reader that closed the pipe early (`| head`) is not an error.
 */
function writeLine(stream: NodeJS.WriteStream, text: string): Promise<Error | null> {
  return new Promise((resolve) => {
    // the stream also emits the failure; without a listener that ends the process with a stack
    stream.on('error', () => {});
    stream.write(`${text}\n`, (e?: NodeJS.ErrnoException | null) => {
      // Windows says EOF for a closed pipe
      resolve(!e || e.code === 'EPIPE' || e.code === 'EOF' ? null : e);
    });
  });
}

async function finish(bin: string, end: CliEnd): Promise<never> {
  let { code } = end;
  if (end.err !== undefined) await writeLine(process.stderr, end.err);
  if (end.out !== undefined) {
    const failed = await writeLine(process.stdout, end.out);
    if (failed) {
      await writeLine(process.stderr, `${bin}: cannot write the output: ${failed.message}`);
      code = 1;
    }
  }
  process.exit(code);
}

/** Run the command line and exit with its code (serving MCP: when stdin closes). */
export function runCli(cli: CliApp, argv: readonly string[] = process.argv.slice(2)): void {
  void main(cli, argv)
    .catch((e): CliEnd => ({ code: 1, err: `${cli.bin}: ${(e as Error).stack ?? e}` }))
    .then((end) => (end ? finish(cli.bin, end) : undefined));
}
