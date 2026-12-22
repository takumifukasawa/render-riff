// CLI for the fake iPhone sender. Run via `node scripts/fake-sender.mjs [options]`.
import { FAKE_SENDER_DEFAULT_PORT, startFakeSender, type FakeSenderOptions } from './fake-sender';

const USAGE = `usage: node scripts/fake-sender.mjs [options]
  --port N          TCP port (default ${FAKE_SENDER_DEFAULT_PORT}; 0 = ephemeral)
  --host ADDR       listen address (default 0.0.0.0)
  --fps N           frames per second (default 30)
  --no-bonjour      do not advertise _renderriff._tcp
  --name NAME       Bonjour instance name
  --drop-after N    close each connection after N frames (simulate disconnects)
  --overlap N       resend the last N frames on a new connection (duplicate test)
  --clock-skew MS   device clock - Mac clock in ms (default 0)
  --rgb WxH         JPEG size (default 256x192)
  --depth WxH       depth / confidence / mask size (default 256x192)
  --no-mask         omit the personMask section
  --auto-start      stream without waiting for a start message
  --remote-open     open the remote screen (remoteOpen on every connection; logs the surfaces)
  --link usb|wifi   the link the status messages report (default wifi)
  --quiet           no per-connection logs`;

export function parseFakeSenderArgs(argv: string[]): FakeSenderOptions & { help?: boolean } {
  const o: FakeSenderOptions & { help?: boolean } = {};
  const num = (v: string | undefined, flag: string): number => {
    const n = Number(v);
    if (v === undefined || !Number.isFinite(n)) throw new Error(`${flag} needs a number`);
    return n;
  };
  const size = (v: string | undefined, flag: string): [number, number] => {
    const m = /^(\d+)x(\d+)$/.exec(v ?? '');
    if (!m) throw new Error(`${flag} needs WxH`);
    return [Number(m[1]), Number(m[2])];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => argv[++i];
    switch (a) {
      case '--port':
        o.port = num(next(), a);
        break;
      case '--host':
        o.host = next();
        break;
      case '--fps':
        o.fps = num(next(), a);
        break;
      case '--no-bonjour':
        o.bonjour = false;
        break;
      case '--name':
        o.name = next();
        break;
      case '--drop-after':
        o.dropAfter = num(next(), a);
        break;
      case '--overlap':
        o.overlap = num(next(), a);
        break;
      case '--clock-skew':
        o.clockSkewMs = num(next(), a);
        break;
      case '--rgb':
        [o.rgbWidth, o.rgbHeight] = size(next(), a);
        break;
      case '--depth':
        [o.depthWidth, o.depthHeight] = size(next(), a);
        break;
      case '--no-mask':
        o.personMask = false;
        break;
      case '--auto-start':
        o.autoStart = true;
        break;
      case '--remote-open':
        o.remoteOpen = true;
        break;
      case '--link': {
        const v = next();
        if (v !== 'usb' && v !== 'wifi') throw new Error(`${a} needs usb or wifi`);
        o.link = v;
        break;
      }
      case '--quiet':
        o.log = () => {};
        break;
      case '-h':
      case '--help':
        o.help = true;
        break;
      default:
        throw new Error(`unknown option ${a}\n${USAGE}`);
    }
  }
  return o;
}

export async function main(argv: string[]): Promise<void> {
  const opts = parseFakeSenderArgs(argv);
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const sender = await startFakeSender({ log: (l) => console.log(l), ...opts });
  const stats = setInterval(() => {
    console.log(`[fake-sender] lastFrameId=${sender.lastFrameId} framesSent=${sender.framesSent}`);
  }, 5000);
  const stop = () => {
    clearInterval(stats);
    void sender.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
