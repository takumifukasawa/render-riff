/**
 * The iPhone remote methods of the external API (F5-8, plan f5-iphone-control "MCP / API"):
 * `remote.get` answers the output's remote state (the same numbers as the Remote panel, F5-7): the
 * capture link, whether a phone has the remote open, the layout's problems, its preset names, the
 * last input and its latency. F5-R1: `remote.preset` recalls a `remote.json` preset from the Mac.
 * Answered by the output window (renderer/src/api/output/remote.ts). Whether the
 * `render-riff/remote` plugin is on is `modules.list`.
 *
 * `REMOTE_JSON_FORMAT` is the file format as the AI reads it (both summaries; the rr-mcp tool
 * descriptions come from them). The parser is shared/remote/layout.ts.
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
  /** F5-R1: Mac -> phone messages the port did not take. */
  unsent: number;
  /** Why controls of the layout are disabled, and why the newest remote.json was not used. */
  problems: string[];
  /** F5-R1: the preset names of remote.json (`remote.preset` recalls one). */
  presets: string[];
  lastInput: ApiRemoteLastInput | null;
  /** Touch -> output ran it, ms, of the last input (null without the link's clock offset). */
  latencyMs: number | null;
};

/** F5-R1: `remote.preset` (the Mac recalls a remote.json preset). */
export type RemotePresetResult = {
  name: string;
  /** Params written (live, like the HUD). */
  written: string[];
  /** Values of the preset that were not written, and why (`panic.mode` / `play.standalone` too, 0021 G). */
  warnings: string[];
};

const NUM = { type: 'number' } as const;
const STRINGS = { type: 'array', items: { type: 'string' } } as const;

/** F5-R1 (review spec-4): `<project>/remote.json`, for the AI that edits it (shared/remote/layout.ts). */
export const REMOTE_JSON_FORMAT =
  ' remote.json (project folder, optional; watched, a change applies at once): {"kind": "render-riff.remote", "version": 1, "pages": [{"name": "Lanes", "controls": [...]}], "presets": [{"name": "calm", "values": {"<param id>": <number | boolean | string>}}]}. Controls bind global param ids (params.list, bindable: true only): {"type": "fader", "param"} (a scalar), {"type": "xy", "x", "y"} (two scalars), {"type": "toggle", "param"} (bool or enum: each tap goes to the next value), {"type": "button", "param"} (a bool trigger: fires once per tap); each may have "label". At most 16 pages, 64 controls per page, 64 presets. Without the file one page "MIDI" is built from the MIDI default slots (the file is not written). Play / Stop / Restart (play.toggle, play.stop, scene.restart) and the timeline transport are always on the phone, not in the file. A file that does not parse keeps the last good layout and its errors are in problems; a control whose param is unknown / not midi: true / of the wrong type is disabled and listed in problems. Presets hold values of params of the layout (others are skipped): save one by writing it into the file.';

export const REMOTE_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'remote.get',
    target: 'output',
    traits: { access: 'read' },
    summary:
      "The iPhone remote's state as the Remote panel shows it: the capture link (state, usb / wifi; input is taken from USB only), whether a phone has the remote open (it works only while Stage 3 is open), the surface rev, input counts (run / dropped / stale / over the rate cap / Mac -> phone messages not sent), the layout's problems (remote.json; also while the remote is closed), its preset names, the last input and its touch -> output latency. The plugin's on / off is modules.list." +
      REMOTE_JSON_FORMAT,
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
        'unsent',
        'problems',
        'presets',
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
        unsent: NUM,
        problems: STRINGS,
        presets: STRINGS,
        lastInput: {
          type: ['object', 'null'],
          properties: { at: NUM, t: NUM, what: { type: 'string' } },
        },
        latencyMs: { type: ['number', 'null'] },
      },
    },
  },
  {
    name: 'remote.preset',
    target: 'output',
    // writes whatever params the preset names
    traits: { access: 'write', undo: 'none', effects: ['live'], dynamic: true },
    summary:
      "Recall a preset of the project's remote.json from the Mac (the same as the iPhone's preset buttons and the Remote panel's Presets): writes the preset's values of the layout's enabled fader / xy / toggle params as live writes (like the HUD and params.set: a param a timeline track holds keeps the track's value; the write lands in base). Values of params not in the layout, buttons and wrong types are skipped and listed in warnings. panic.mode and play.standalone change the live output and are not written from the API (decision 0021 G): they are listed in warnings and the other values are written; a preset with nothing else to write is refused with disabled + data.reason (the phone and the Remote panel write them). An unknown name fails with 'invalid' and lists the names (remote.get presets). Works whether or not a phone is connected." +
      REMOTE_JSON_FORMAT,
    params: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' } },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['name', 'written', 'warnings'],
      properties: { name: { type: 'string' }, written: STRINGS, warnings: STRINGS },
    },
  },
];
