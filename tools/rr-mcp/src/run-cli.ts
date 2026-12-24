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

async function main(cli: CliApp, argv: readonly string[]): Promise<number> {
  const { bin, identity, app } = cli;
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    process.stderr.write(`${bin}: ${parsed.message}\n\n${usageText(bin, identity)}\n`);
    return 2;
  }
  const b = createBridge({ identity, app, instance: parsed.instance });
  const { mode } = parsed;
  if (mode.kind === 'help') {
    process.stdout.write(`${usageText(bin, identity)}\n`);
    return 0;
  }
  if (mode.kind === 'instances') {
    const list = liveInstances(b);
    process.stdout.write(
      list.length > 0 ? `${describeInstances(list)}\n` : `${noInstanceMessage(identity)}\n`,
    );
    return list.length > 0 ? 0 : 1;
  }
  if (mode.kind === 'serve') {
    await serveMcp(app, bridgeConnection(b));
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
        : formatError(e.code, e.message, e.data, app.refusalHint)
      : formatError('internal', (e as Error).message, {});
    process.stderr.write(`${text}\n`);
    return 1;
  } finally {
    closeBridge(b);
  }
}

/** Run the command line and exit with its code (serving MCP: when stdin closes). */
export function runCli(cli: CliApp, argv: readonly string[] = process.argv.slice(2)): void {
  main(cli, argv).then(
    (code) => {
      if (code >= 0) process.exit(code);
    },
    (e) => {
      process.stderr.write(`${cli.bin}: ${(e as Error).stack ?? e}\n`);
      process.exit(1);
    },
  );
}
