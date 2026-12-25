/**
 * The in-app folder browser (UI04, decision 0017): Open / New Project choose their folder here,
 * not in an OS dialog. A kit Dialog with a path field you can type into, quick places, the folders
 * of the current folder (a project, marked by its project.json, is badged; hidden folders off by
 * default), New Folder (New Project only), and the keyboard model of folder-picker-model.ts.
 * Main lists the folders (main/folder-browse.ts, role-checked); this component never reads the disk.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FolderListing, FolderPlace } from '../../../shared/folder-browse';
import type { FolderPickKind } from '../../../shared/project-switch';
import {
  Button,
  Checkbox,
  Dialog,
  ListBox,
  ListRow,
  TextField,
  TYPE_AHEAD_EMPTY,
  type TypeAhead,
} from '../kit';
import {
  cleanTypedPath,
  folderCountText,
  folderLabel,
  folderListKey,
  joinFolder as joinPath,
  looksAbsolute,
} from './folder-picker-model';
import './folder-picker.css';

export type FolderPickerProps = {
  kind: FolderPickKind;
  start: string;
  places: readonly FolderPlace[];
  /** Main's check of the picked folder (exists / empty); a refusal is shown here, the browser stays. */
  confirm: (path: string) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>;
  onDone: (path: string | null) => void;
};

const PICKER_TEXT: Record<
  FolderPickKind,
  { title: string; choose: (here: string) => string; hint: string }
> = {
  new: {
    title: 'New Project',
    choose: (here) => `Create project in "${here}"`,
    hint: 'Go to where the project should live. Make a new folder for it (New Folder), or pick an empty one.',
  },
  open: {
    title: 'Open Project',
    choose: (here) => `Open "${here}"`,
    hint: 'Go to the project folder and open it. Folders with a project file are marked.',
  },
  export: {
    title: 'Export Web Player',
    choose: (here) => `Export to "${here}"`,
    hint: 'Go to where the web player folder should be written, outside the project. Make a new folder (New Folder), pick an empty one, or pick a previous export to replace it.',
  },
};

type Api = NonNullable<NonNullable<typeof window.api>['project']>['browse'];

export function FolderPicker({ kind, start, places, confirm, onDone }: FolderPickerProps) {
  const api: Api | undefined = window.api?.project?.browse;
  // New Project and the export (F6-8) pick a new or empty folder: both may create one
  const isNew = kind !== 'open';
  const text = PICKER_TEXT[kind];
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [typed, setTyped] = useState(start);
  const [showHidden, setShowHidden] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const typing = useRef<TypeAhead>(TYPE_AHEAD_EMPTY);
  const request = useRef(0);
  const listId = useId();

  /** List `path`; a failure keeps the current folder and says why. */
  const go = useCallback(
    async (path: string, hidden: boolean, keepSelection = false) => {
      if (!api) return;
      const mine = ++request.current;
      const r = await api.list(path, hidden);
      if (mine !== request.current) return; // a newer navigation won
      if (!r.ok) {
        setError(r.reason);
        return;
      }
      setError(null);
      setListing(r.listing);
      setTyped(r.listing.path);
      if (!keepSelection) setSelected(null);
    },
    [api],
  );

  useEffect(() => {
    // the first listing (an external read; the state is set when it arrives)
    void Promise.resolve().then(() => go(start, false));
  }, [go, start]);

  const entries = listing?.entries ?? [];
  const names = entries.map((e) => e.name);
  const enter = (name: string) => {
    if (listing) void go(joinPath(listing.path, name), showHidden);
  };
  const up = () => {
    if (listing?.parent) void go(listing.parent, showHidden);
  };

  const choose = async () => {
    if (!listing || busy) return;
    // SH1: a path typed but not entered: go there (or say why not), never confirm the old folder
    const p = cleanTypedPath(typed);
    if (p !== listing.path) {
      if (looksAbsolute(p)) await go(p, showHidden);
      else setError('Type the full path of a folder (it starts with / or a drive letter)');
      return;
    }
    setBusy(true);
    try {
      const r = await confirm(listing.path);
      if (r.ok) onDone(r.path);
      else setError(r.reason);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const createFolder = async () => {
    if (!listing || !api) return;
    const r = await api.create(listing.path, newName);
    if (!r.ok) {
      setError(r.reason);
      return;
    }
    setCreating(false);
    setNewName('');
    await go(r.path, showHidden); // go into the new folder: "Create Project here" is next
  };

  const here = listing ? folderLabel(listing.path) : '';
  return (
    <Dialog
      title={text.title}
      size="lg"
      testId="folder-picker"
      onClose={() => onDone(null)}
      footer={
        <>
          <Button data-testid="folder-picker-cancel" onClick={() => onDone(null)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid="folder-picker-choose"
            disabled={!listing || busy}
            onClick={() => void choose()}
          >
            {text.choose(here)}
          </Button>
        </>
      }
    >
      <p className="rr-fp-hint">{text.hint}</p>
      <div className="rr-fp-row">
        <Button
          aria-label="Parent folder"
          data-testid="folder-picker-up"
          disabled={!listing?.parent}
          onClick={up}
          tip="Parent folder (Backspace)"
        >
          Up
        </Button>
        <TextField
          data-autofocus
          aria-label="Folder path"
          data-testid="folder-picker-path"
          className="rr-fp-path"
          value={typed}
          invalid={error !== null}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            e.stopPropagation();
            const p = cleanTypedPath(typed);
            if (!looksAbsolute(p))
              setError('Type the full path of a folder (it starts with / or a drive letter)');
            else void go(p, showHidden);
          }}
        />
      </div>
      <div className="rr-fp-row rr-fp-places" role="group" aria-label="Places">
        {places.map((p) => (
          <Button
            key={p.path}
            variant="ghost"
            truncate
            data-testid={`folder-picker-place-${p.name}`}
            onClick={() => void go(p.path, showHidden)}
          >
            {p.name}
          </Button>
        ))}
      </div>
      <ListBox
        id={listId}
        tabIndex={0}
        aria-label="Folders"
        aria-activedescendant={selected !== null ? `${listId}-${selected}` : undefined}
        data-testid="folder-picker-list"
        className="rr-fp-list"
        onKeyDown={(e) => {
          const a = folderListKey(names, selected, e, typing.current, performance.now());
          if (a.type === 'none') return;
          e.preventDefault();
          e.stopPropagation();
          if (a.type === 'select') {
            setSelected(a.index);
            if (a.typeAhead) typing.current = a.typeAhead;
            document.getElementById(`${listId}-${a.index}`)?.scrollIntoView({ block: 'nearest' });
          } else if (a.type === 'open') enter(names[a.index]!);
          else up();
        }}
      >
        {entries.map((en, i) => (
          <ListRow
            key={en.name}
            id={`${listId}-${i}`}
            role="option"
            selected={selected === i}
            data-name={en.name}
            data-project={en.project || undefined}
            data-testid="folder-picker-entry"
            className="rr-fp-entry"
            onClick={() => setSelected(i)}
            onDoubleClick={() => enter(en.name)}
          >
            <span className="rr-fp-icon" aria-hidden="true">
              {en.project ? '◆' : '▸'}
            </span>
            <span className="rr-fp-name">{en.name}</span>
            {en.link && <span className="rr-fp-badge rr-lrow-sub">link</span>}
            {en.project && (
              <span className="rr-fp-badge rr-lrow-sub" data-kind="project">
                project
              </span>
            )}
          </ListRow>
        ))}
        {listing && entries.length === 0 && <p className="rr-fp-empty">No folders here</p>}
      </ListBox>
      <div className="rr-fp-row rr-fp-foot">
        <span className="rr-fp-count" data-testid="folder-picker-count" role="status">
          {listing ? folderCountText(entries.length, listing.truncated) : 'Loading...'}
          {listing?.project ? ' - this folder is a project' : ''}
        </span>
        <Checkbox
          checked={showHidden}
          data-testid="folder-picker-hidden"
          onChange={(v) => {
            setShowHidden(v);
            if (listing) void go(listing.path, v, true);
          }}
        >
          Show hidden folders
        </Checkbox>
        {isNew && !creating && (
          <Button data-testid="folder-picker-new-folder" onClick={() => setCreating(true)}>
            New Folder
          </Button>
        )}
      </div>
      {isNew && creating && (
        <div className="rr-fp-row" data-testid="folder-picker-create">
          <TextField
            data-autofocus
            aria-label="New folder name"
            data-testid="folder-picker-new-name"
            className="rr-fp-path"
            placeholder="Folder name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                void createFolder();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setCreating(false);
              }
            }}
          />
          <Button
            variant="primary"
            data-testid="folder-picker-create-go"
            onClick={() => void createFolder()}
          >
            Create
          </Button>
          <Button onClick={() => setCreating(false)}>Cancel</Button>
        </div>
      )}
      {error !== null && (
        <p role="alert" className="rr-fp-error" data-testid="folder-picker-error">
          {error}
        </p>
      )}
    </Dialog>
  );
}
