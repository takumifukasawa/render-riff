// CA5 (decision 0037 §2.2-2.5, §8): the Audio row end to end. A tiny wav written into the
// project's audio/ folder (generated here, not a committed fixture) is listed by main, decoded by
// the editor over rr-audio:, drawn as a waveform in the pinned Audio row; dragging the row moves
// `audio.offset` (one undo step, snapped to a frame); Mute reaches the output (`timeline.state`
// `audio.muted`; in background mode the state says `silent`); Remove audio / `+ Track` > Audio
// round-trip the file. The audio clock itself (AnalyserNode probe) and the frame budget are CA8.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Entity } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { TimelineAsset } from '@render-riff/timeline';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState, TimelineGetResult } from '../src/shared/api/methods-timeline';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { testEntity } from '../../../packages/scene/src/test-builders';

const NAME = 'ca5audio';
const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const WAV = 'audio/e2e-tone.wav';

const director: Entity = testEntity({
  id: 'ca5-director',
  name: 'Director',
  components: [
    {
      id: 'dir',
      type: 'timelineDirector',
      data: { timeline: NAME, playOnAwake: false, wrap: 'hold' },
    },
  ],
});

/** A 2 s mono 16-bit 8 kHz sine as a wav file. */
function toneWav(): Buffer {
  const rate = 8000;
  const n = rate * 2;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++)
    buf.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * 0.8 * 32767),
      44 + i * 2,
    );
  return buf;
}

test('timeline audio row: waveform drawn from the project wav, offset drag, Mute, Remove audio and + Track > Audio', async () => {
  test.setTimeout(240_000);
  const { app, client } = await launchApiApp();
  const { editor, sketchRoot } = app.hook;
  try {
    mkdirSync(join(sketchRoot, 'audio'), { recursive: true });
    writeFileSync(join(sketchRoot, WAV), toneWav());
    const asset: TimelineAsset = { ...createTimelineAsset(240 * TPF), audio: { file: WAV } };
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'timelines', `${NAME}.timeline.json`),
      serializeTimelineFile(asset),
    );
    await expect
      .poll(
        async () =>
          (await client.result<{ files: Array<{ file: string }> }>('project.listAudio')).files.map(
            (f) => f.file,
          ),
        { timeout: 30_000 },
      )
      .toContain(WAV);
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [director] }],
      label: 'CA5 scene',
    });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).director !== null)
      .toBe(true);
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });

    const file = async (): Promise<TimelineAsset> => {
      const g = await client.result<TimelineGetResult>('timeline.get', { name: NAME });
      if (g.status !== 'ok') throw new Error(`timeline ${NAME}: ${g.status}`);
      return g.timeline as TimelineAsset;
    };
    const label = editor.getByTestId('timeline-audio-label');
    await expect(label).toBeVisible({ timeout: 30_000 });
    await expect(editor.getByTestId('timeline-audio-name')).toHaveText('e2e-tone.wav');
    // the row is 3 track rows tall (a fixed height, 24 px a row)
    const pinned = await editor.getByTestId('timeline-pinned-label-pinned:audio').boundingBox();
    expect(pinned!.height).toBeGreaterThanOrEqual(3 * 24 - 1);

    // the waveform: after the decode, the canvas holds pixels of another colour than its background
    const drawn = () =>
      editor.getByTestId('timeline-audio-canvas').evaluate((cv: HTMLCanvasElement) => {
        const ctx = cv.getContext('2d')!;
        const y = Math.floor(cv.height / 2);
        const row = ctx.getImageData(0, y, cv.width, 1).data;
        const px = (i: number) => `${row[i * 4]},${row[i * 4 + 1]},${row[i * 4 + 2]}`;
        const bg = px(cv.width - 1);
        let n = 0;
        for (let i = 0; i < cv.width; i++) if (px(i) !== bg) n++;
        return n;
      });
    await expect.poll(drawn, { timeout: 30_000 }).toBeGreaterThan(40);

    // the output says it is silent in background mode, the row shows it (information, not red)
    await expect(editor.getByTestId('timeline-audio-status')).toContainText('Silent', {
      timeout: 30_000,
    });
    await expect(label).toHaveAttribute('data-tone', 'info');

    // offset drag: one undo step, whole display frames
    const lane = editor.getByTestId('timeline-audio-lane');
    const box = (await lane.boundingBox())!;
    const y = box.y + box.height / 2;
    await editor.mouse.move(box.x + 100, y);
    await editor.mouse.down();
    await editor.mouse.move(box.x + 140, y, { steps: 5 });
    await editor.mouse.move(box.x + 180, y, { steps: 5 });
    await editor.mouse.up();
    await expect
      .poll(async () => (await file()).audio?.offset ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const moved = (await file()).audio!.offset!;
    expect(moved % TPF).toBe(0);
    // the row is selected by the press: its detail section shows the offset
    await expect(editor.getByTestId('timeline-detail')).toHaveAttribute('data-kind', 'audio');
    await expect(editor.getByTestId('timeline-audio-offset-seconds')).toContainText('s');
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await file()).audio?.offset ?? 0, { timeout: 30_000 }).toBe(0);

    // Mute reaches the output
    const mute = editor.getByTestId('timeline-audio-mute');
    await mute.click();
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).audio?.muted, {
        timeout: 30_000,
      })
      .toBe(true);
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await mute.click();
    await expect
      .poll(
        async () => (await client.result<ApiTimelineState>('timeline.state')).audio?.muted ?? false,
        {
          timeout: 30_000,
        },
      )
      .toBe(false);

    // a command edit is one undo step and shows in the Detail volume text
    await client.result('commands.run', { id: 'timeline.setAudioVolume', args: { volume: 0.5 } });
    await expect.poll(async () => (await file()).audio?.volume, { timeout: 30_000 }).toBe(0.5);
    await expect(editor.getByTestId('timeline-audio-volume-text')).toHaveText('50 %');

    // Remove audio from the context menu; + Track > Audio > the file puts it back
    await label.click({ button: 'right' });
    await editor.getByTestId('timeline-audio-menu-remove').click();
    await expect.poll(async () => (await file()).audio, { timeout: 30_000 }).toBeUndefined();
    await expect(label).toHaveCount(0);
    await editor.getByTestId('timeline-add-track').click();
    await editor.getByTestId('timeline-add-track-picker-item-audio').click();
    await expect(editor.getByTestId('timeline-audio-picker')).toBeVisible();
    await editor.getByTestId('timeline-audio-picker-item-file:audio/e2e-tone.wav').click();
    await expect.poll(async () => (await file()).audio?.file, { timeout: 30_000 }).toBe(WAV);
    await expect(label).toBeVisible();
    // the picker offers no second audio
    await editor.getByTestId('timeline-add-track').click();
    await expect(editor.getByTestId('timeline-add-track-picker-item-audio')).toHaveAttribute(
      'data-tip',
      'Already has audio',
    );
  } finally {
    await app.close();
  }
});
