/**
 * The iPhone remote method of the external API (F5-8, plan f5-iphone-control "MCP / API"):
 * `remote.get` answers the output's remote state (the same numbers as the Remote panel, F5-7): the
 * capture link, whether a phone has the remote open, the layout's problems, the last input and its
 * latency. Answered by the output window (renderer/src/api/output/remote.ts). Whether the
 * `render-riff/remote` plugin is on is `modules.list`.
 */
import type { CaptureState, LinkKind } from '../capture';
import type { ApiMethodSpec } from './protocol';

export type ApiRemoteLastInput = {
  /** Mac clock (ms since epoch) when the output ran it. */
  at: number;
  /** The touch time on the phone (device clock, ms since epoch). */
  t: number;
  /** What it did: the first written param (`+n` more), the pressed trigger or the action. */
  what: string;
};

export type RemoteGetResult = {
  /** The output has the remote wired (false: no capture hub / layout in this window). */
  available: boolean;
  /** The capture link (null: the output has no capture status yet: the iPhone module is off). */
  link: { state: CaptureState; kind: LinkKind | null } | null;
  /** A phone has the remote open (and the output holds the frame port). */
  open: boolean;
  /** The surface's rev (0 before the first one). */
  rev: number;
  inputs: number;
  /** Inputs dropped while closed / before the surface. */
  dropped: number;
  /** Inputs for an old rev. */
  stale: number;
  /** Inputs over the rate cap since the output started / since the remote was last opened. */
  limited: number;
  limitedOpen: number;
  /** Why controls of the layout are disabled, and why the newest remote.json was not used. */
  problems: string[];
  lastInput: ApiRemoteLastInput | null;
  /** Touch -> output ran it, ms, of the last input (null without the link's clock offset). */
  latencyMs: number | null;
};

const NUM = { type: 'number' } as const;

export const REMOTE_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'remote.get',
    target: 'output',
    summary:
      "The iPhone remote's state as the Remote panel shows it: the capture link (state, usb / wifi; input is taken from USB only), whether a phone has the remote open (it works only while Stage 3 is open), the surface rev, input counts (run / dropped / stale / over the rate cap), the layout's problems (remote.json), the last input and its touch -> output latency. The plugin's on / off is modules.list.",
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: [
        'available',
        'link',
        'open',
        'rev',
        'inputs',
        'dropped',
        'stale',
        'limited',
        'limitedOpen',
        'problems',
        'lastInput',
        'latencyMs',
      ],
      properties: {
        available: { type: 'boolean' },
        link: {
          type: ['object', 'null'],
          properties: {
            state: { enum: ['idle', 'connecting', 'connected', 'reconnecting'] },
            kind: { enum: ['usb', 'wifi', null] },
          },
        },
        open: { type: 'boolean' },
        rev: NUM,
        inputs: NUM,
        dropped: NUM,
        stale: NUM,
        limited: NUM,
        limitedOpen: NUM,
        problems: { type: 'array', items: { type: 'string' } },
        lastInput: {
          type: ['object', 'null'],
          properties: { at: NUM, t: NUM, what: { type: 'string' } },
        },
        latencyMs: { type: ['number', 'null'] },
      },
    },
  },
];
