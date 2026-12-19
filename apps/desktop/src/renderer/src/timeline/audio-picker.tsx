/**
 * The audio file picker (decision 0037 §2.2): `+ Track` › Audio and the Audio row's "Replace
 * audio…" open it over `project.listAudio` (the editor's `audio/` snapshot) with a search field.
 * A file picked is handed back as its project path (`audio/<...>`).
 */
import { useMemo } from 'react';
import { TreePicker, type TreeNode } from '../kit';
import type { AudioSnapshot } from '../../../shared/audio-files';

/** The picker's nodes: one leaf per file (path as the label, so a sub-folder shows). */
export function audioPickerNodes(snap: AudioSnapshot | null, current?: string): TreeNode[] {
  if (!snap)
    return [{ id: 'audio:status', label: 'Reading audio/…', disabled: true, unsearched: true }];
  if (snap.files.length === 0)
    return [
      {
        id: 'audio:status',
        label: 'No audio files: drop one into the Project panel (audio/)',
        disabled: true,
        unsearched: true,
      },
    ];
  return snap.files.map((f) => ({
    id: `file:${f.file}`,
    label: f.file.replace(/^audio\//, ''),
    rawId: f.file,
    ...(f.file === current ? { tip: 'The current audio' } : {}),
  }));
}

type Rect = { left: number; top: number; width: number; height: number };

export type AudioFilePickerProps = {
  anchor: Rect;
  snap: AudioSnapshot | null;
  current?: string;
  ignoreRef?: { readonly current: Element | null };
  onPick: (file: string) => void;
  onClose: (refocus: boolean) => void;
};

export function AudioFilePicker({
  anchor,
  snap,
  current,
  ignoreRef,
  onPick,
  onClose,
}: AudioFilePickerProps) {
  const nodes = useMemo(() => audioPickerNodes(snap, current), [snap, current]);
  return (
    <TreePicker
      nodes={nodes}
      anchor={anchor}
      {...(ignoreRef ? { ignoreRef } : {})}
      aria-label="Choose an audio file"
      searchLabel="Search audio files"
      preferredId={current ? `file:${current}` : null}
      testId="timeline-audio-picker"
      onPick={(id) => id.startsWith('file:') && onPick(id.slice(5))}
      onClose={onClose}
    />
  );
}
