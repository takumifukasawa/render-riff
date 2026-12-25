/**
 * EDITOR window (M4R): the Inspector while a post pass file is selected: the file and what is wrong
 * with it, with a button that opens its text. A valid pass has no values here: they are live params
 * (`post.<id>.*`: MIDI, timeline, scripts) and the text of the file.
 */
import { useEffect, useState } from 'react';
import type { PostGetResult } from '../../../shared/api/methods-post';
import { onEngineLink } from '../host/editor-boot';
import { getEngineClient } from '../host/engine-client';
import type { DocCallReply } from '../host/protocol';
import type { EngineClient } from '../host/transport';
import { Note, Readout, Row } from '../inspector/controls';
import { OpenDocButton } from '../scripts/OpenDocButton';
import { postFilePath } from '../selection/post-file-selection';
import { StartOutputButton } from '../ui/StartOutputButton';
import '../material-editor/material-editor.css';

export type PostFileState =
  | { status: 'loading' }
  | { status: 'unlinked' }
  | { status: 'error'; message: string }
  | { status: 'ready'; file: Pick<PostGetResult, 'status' | 'problems' | 'running'> };

/** Follow post pass `id` of the output window: read now, on every new link and on every change. */
export function followPostFile(
  client: Pick<EngineClient, 'request' | 'on'>,
  onLink: (cb: (up: boolean) => void) => () => void,
  id: string,
  set: (s: PostFileState) => void,
): () => void {
  let asked = 0;
  let linked = false;
  const read = async () => {
    const n = ++asked;
    const say = (s: PostFileState) => {
      if (n === asked) set(s);
    };
    try {
      const params = { name: id };
      const reply = await client.request('doc.call', { api: 'post', method: 'get', params });
      const r = reply as DocCallReply<PostGetResult>;
      say(
        r.ok ? { status: 'ready', file: r.result } : { status: 'error', message: r.error.message },
      );
    } catch (e) {
      say({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };
  set({ status: 'unlinked' });
  const offs = [
    onLink((up) => {
      linked = up;
      asked++; // an answer of the last link is not this file's any more
      set({ status: up ? 'loading' : 'unlinked' });
      if (up) void read();
    }),
    client.on('doc.changed', (e) => {
      if (linked && e.api === 'post' && e.name === id) void read();
    }),
  ];
  return () => {
    asked++;
    for (const off of offs) off();
  };
}

export function PostFileInspector({ id }: { id: string }) {
  const [state, setState] = useState<PostFileState>({ status: 'loading' });
  useEffect(() => followPostFile(getEngineClient(), onEngineLink, id, setState), [id]);
  return <PostFileView id={id} state={state} />;
}

export function PostFileView({ id, state }: { id: string; state: PostFileState }) {
  const path = postFilePath(id);
  if (state.status === 'unlinked')
    return (
      <div className="rr-material-empty" data-testid="post-file-unlinked">
        <Readout>Output not running</Readout>
        <Readout muted>Post passes run in the output window. Start it to check this file.</Readout>
        <StartOutputButton />
      </div>
    );
  if (state.status === 'loading')
    return (
      <div className="rr-material-empty" data-testid="post-file-loading">
        <Readout muted>Loading…</Readout>
      </div>
    );
  const file = state.status === 'ready' ? state.file : null;
  const problems = state.status === 'error' ? [state.message] : state.file.problems;
  return (
    <div className="rr-material-empty" data-testid="post-file">
      <Row label="File" rowKey="post-file">
        <Readout truncate testId="post-file-name">{`${id}.post.json`}</Readout>
      </Row>
      <Row label="Pass" rowKey="post-file-state">
        <Readout muted={!file?.running} testId="post-file-state">
          {file?.running ? 'Running' : 'Not running'}
        </Readout>
      </Row>
      {problems.length > 0 && (
        <Note tone="error" testId="post-file-problems">
          {file?.status === 'bad' && 'The file is not valid. Fix its text to run the pass.'}
          {problems.map((t) => (
            <span key={t} className="rr-material-problem">
              {t}
            </span>
          ))}
        </Note>
      )}
      <OpenDocButton file={path} />
    </div>
  );
}
