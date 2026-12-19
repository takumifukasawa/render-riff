/**
 * CA7 (decision 0037 §5): the Timeline panel's marker UI, kept out of TimelinePanel.tsx. The panel
 * calls `useMarkerUi` and wires its parts in:
 * - `info`: the names each event track's entity handles, for the lane painter (warning colour);
 * - `ctx`: the panel handle's `markers` member (commands-markers.ts);
 * - `hoverAt` / `clearHover`: the marker tooltip (an invisible box over the hovered flag, as the
 *   clip bar's);
 * - `doubleClickAt`: a double-click on a flag opens its popover; on an event row's empty lane it
 *   adds a marker at the pointer (snapped) and opens the popover (§5.3);
 * - `overlay`: the tooltip box and the popover.
 *
 * The popover (fixed size): a kit Combobox for the name (the declared names with their components
 * as secondary text; free text allowed, an unknown one in the warning colour) and a one-line JSON
 * arg field (empty = no arg; invalid JSON or > 4 KB refused with the reason, the old value stays).
 * Each commit is one undo step. Escape / an outside press close it; the panel gets the focus back.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { formatBarBeat, type TimelineAsset } from '@render-riff/timeline';
import type { Entity, Scene, SceneRegistry } from '@render-riff/scene';
import { Combobox, FieldRow, rectOf, TextField, Tooltip, usePopupPosition } from '../kit';
import type { ScriptComponentSchema } from '../host/protocol';
import type { MarkerPanelContext } from './commands-panel';
import type { PanelSelection } from './edit-selection';
import type { EditTarget } from './edit-target';
import type { KeyRef } from './gesture-refs';
import type { LaneMarkerInfo } from './lane-markers';
import {
  addMarkerOps,
  componentEventsOf,
  eventTrackOf,
  findMarker,
  formatMarkerArg,
  isMarkerRef,
  markerNameChoices,
  markerRef,
  markerTip,
  nextMarkerName,
  parseMarkerArg,
  setMarkerOps,
  unknownNameTip,
  type MarkerNameChoice,
} from './marker-edit';
import { TimelineDetailSection } from './TimelineDetail';
import { hitTest, tickToX, type FlatRow, type Row, type Viewport } from './view-model';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';

export type MarkerUiInput = {
  asset: TimelineAsset;
  roots: readonly Row[];
  rows: readonly FlatRow[];
  scene: Scene | null;
  /** `scripts.state` components (null: not known yet; names do not warn then). */
  schemas: readonly ScriptComponentSchema[] | null | undefined;
  registry: SceneRegistry | null;
  target: EditTarget | null;
  tpf: number;
  viewport: Viewport;
  scrollTop: number;
  rowH: number;
  selection: PanelSelection;
  setSelection: (s: PanelSelection) => void;
  selectedRow: Row | null;
  playheadNow: () => number;
  playing: () => boolean;
  hint: (m: string) => void;
  report: (p: string | null) => void;
  laneAreaRef: RefObject<HTMLDivElement | null>;
  focusPanel: () => void;
};

type PointerAt = { clientX: number; clientY: number; currentTarget: HTMLElement };

export type MarkerUi = {
  info: LaneMarkerInfo;
  ctx: MarkerPanelContext;
  hoverAt: (e: PointerAt) => boolean;
  clearHover: () => void;
  doubleClickAt: (e: PointerAt) => boolean;
  overlay: ReactNode;
  /** The detail bar's marker section (one marker selected), else null. */
  detail: ReactNode;
};

type Rect = ReturnType<typeof rectOf>;

type TrackEntity = { entity: Entity | null; name: string };

/** Event track id -> its binding row's entity (and binding name). */
function trackEntities(roots: readonly Row[], scene: Scene | null): Map<string, TrackEntity> {
  const out = new Map<string, TrackEntity>();
  for (const r of roots) {
    if (r.kind !== 'binding') continue;
    const entity =
      r.entityId && scene ? (scene.entities.find((e) => e.id === r.entityId) ?? null) : null;
    for (const c of r.children)
      if (c.kind === 'event' && c.trackId !== null)
        out.set(c.trackId, { entity, name: r.entityName ?? r.label });
  }
  return out;
}

export function useMarkerUi(input: MarkerUiInput): MarkerUi {
  const { asset, roots, scene, schemas, registry } = input;
  const events = useMemo(() => componentEventsOf(schemas), [schemas]);
  const entities = useMemo(() => trackEntities(roots, scene), [roots, scene]);
  const label = useMemo(
    () => (type: string) => registry?.components.get(type)?.label ?? type,
    [registry],
  );
  /** Names offered and names handled, per event track (computed once per input change). */
  const names = useMemo(() => {
    const out = new Map<
      string,
      { choices: MarkerNameChoice[]; known: ReadonlySet<string> | null }
    >();
    for (const [trackId, te] of entities) {
      const choices = markerNameChoices(te.entity, events, label);
      out.set(trackId, {
        choices,
        known: events && te.entity ? new Set(choices.map((c) => c.name)) : null,
      });
    }
    return out;
  }, [entities, events, label]);
  const choicesOf = useCallback(
    (trackId: string): MarkerNameChoice[] => names.get(trackId)?.choices ?? [],
    [names],
  );
  const knownOf = useCallback(
    (trackId: string): ReadonlySet<string> | null => names.get(trackId)?.known ?? null,
    [names],
  );
  const info = useMemo<LaneMarkerInfo>(() => ({ known: knownOf }), [knownOf]);

  const recent = useRef(new Map<string, string>());
  const [popover, setPopover] = useState<{ ref: KeyRef; anchor: Rect } | null>(null);
  const [hover, setHover] = useState<{
    key: string;
    left: number;
    top: number;
    width: number;
    height: number;
    tip: string;
  } | null>(null);

  const anchorOf = (ref: KeyRef): Rect => {
    const i = input;
    const area = i.laneAreaRef.current?.getBoundingClientRect();
    const index = i.rows.findIndex((r) => r.row.kind === 'event' && r.row.trackId === ref.trackId);
    const tick = findMarker(i.asset, ref)?.marker.tick ?? ref.tick;
    return {
      left: (area?.left ?? 0) + tickToX(i.viewport, tick),
      top: (area?.top ?? 0) + Math.max(0, index) * i.rowH - i.scrollTop,
      width: 1,
      height: i.rowH,
    };
  };

  // the latest input / callbacks for the handle's stable members (updated after each render)
  const latest = useRef(input);
  // AR2: the popover opens over the hovered flag (a portal: no pointerleave reaches the lane), so
  // the flag's tooltip is dropped at the same time
  const open = (ref: KeyRef) => {
    setHover(null);
    setPopover({ ref, anchor: anchorOf(ref) });
  };
  const openRef = useRef(open);
  const choicesOfRef = useRef(choicesOf);
  useLayoutEffect(() => {
    latest.current = input;
    openRef.current = open;
    choicesOfRef.current = choicesOf;
  });

  const ctx = useMemo<MarkerPanelContext>(
    () => ({
      trackId: () => {
        const l = latest.current;
        if (l.selectedRow?.kind === 'event') return l.selectedRow.trackId;
        return l.selection.keys.find(isMarkerRef)?.trackId ?? null;
      },
      selected: () => latest.current.selection.keys.filter(isMarkerRef),
      binding: () => {
        const r = latest.current.selectedRow;
        return r?.kind === 'binding' ? r.label : null;
      },
      playhead: () => latest.current.playheadNow(),
      playing: () => latest.current.playing(),
      editable: () => latest.current.target !== null,
      hint: (m) => latest.current.hint(m),
      select: (refs) => latest.current.setSelection({ keys: [...refs], clips: [] }),
      choices: (t) => choicesOfRef.current(t),
      recent: (t) => recent.current.get(t) ?? null,
      remember: (t, name) => void recent.current.set(t, name),
      edit: (ref) => openRef.current(ref),
    }),
    [],
  );

  const hit = (e: PointerAt) => {
    const i = latest.current;
    if (i.rowH <= 0) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top + i.scrollTop;
    return { h: hitTest({ rows: i.rows, viewport: i.viewport, rowHeight: i.rowH, x, y }), x, y };
  };

  const hoverAt = (e: PointerAt): boolean => {
    const at = hit(e);
    const h = at?.h;
    if (!at || h?.kind !== 'key' || h.key.kind !== 'marker' || h.row.row.kind !== 'event') {
      if (hover) setHover(null);
      return false;
    }
    const f = findMarker(asset, markerRef(h.key.trackId, { id: h.key.markerId!, tick: 0 }));
    if (!f) return false;
    const i = latest.current;
    const x = tickToX(i.viewport, f.marker.tick);
    const index = Math.floor(at.y / i.rowH);
    const key = `${f.marker.id}/${x}/${index}/${i.scrollTop}/${f.marker.event}/${f.marker.tick}`;
    if (hover?.key === key) return true;
    const tip = markerTip(f.marker, {
      duration: asset.duration,
      ticksPerFrame: i.tpf,
      barBeat: asset.tempo ? formatBarBeat(asset.tempo, asset.tickResolution, f.marker.tick) : null,
      entity: entities.get(f.track.id)?.name ?? null,
      known: knownOf(f.track.id),
    }).join(' · ');
    setHover({
      key,
      left: x - i.rowH / 4,
      top: index * i.rowH - i.scrollTop,
      width: i.rowH / 2,
      height: i.rowH,
      tip,
    });
    return true;
  };

  const doubleClickAt = (e: PointerAt): boolean => {
    const at = hit(e);
    const h = at?.h;
    const i = latest.current;
    if (!at || !h || !i.target) return false;
    if (h.kind === 'key' && h.key.kind === 'marker' && h.key.markerId !== undefined) {
      const ref = markerRef(h.key.trackId, { id: h.key.markerId, tick: h.key.tick });
      i.setSelection({ keys: [ref], clips: [] });
      open(ref);
      return true;
    }
    if (h.kind !== 'empty' || h.row?.row.kind !== 'event' || h.row.row.trackId === null)
      return false;
    const trackId = h.row.row.trackId;
    const event = nextMarkerName(
      eventTrackOf(asset, trackId),
      choicesOf(trackId),
      recent.current.get(trackId),
    );
    const r = addMarkerOps(
      asset,
      trackId,
      snapEditTick(h.tick, snapTargetFor(asset, i.tpf)),
      event,
    );
    if (!r.ok) {
      i.report(r.message);
      return true;
    }
    const p = i.target.apply(r.ops, 'Add marker');
    i.report(p);
    if (p) return true;
    recent.current.set(trackId, event);
    i.setSelection({ keys: r.refs, clips: [] });
    open(r.refs[0]!);
    return true;
  };

  const found = popover ? findMarker(asset, popover.ref) : undefined;
  const close = () => {
    setPopover(null);
    latest.current.focusPanel();
  };
  const apply = (patch: { event?: string; arg?: unknown }, label: string): string | null => {
    const i = latest.current;
    if (!popover || !i.target) return 'This timeline is read-only here';
    const r = setMarkerOps(i.asset, popover.ref, patch);
    if (!r.ok) return r.message;
    if (r.ops.length === 0) return null;
    return i.target.apply(r.ops, label);
  };

  const overlay = (
    <>
      {hover && (
        <Tooltip text={hover.tip}>
          <div
            className="rr-tl-clip-hover"
            data-testid="timeline-marker-hover"
            style={{ left: hover.left, top: hover.top, width: hover.width, height: hover.height }}
          />
        </Tooltip>
      )}
      {popover && found && (
        <MarkerPopover
          key={found.marker.id}
          anchor={popover.anchor}
          event={found.marker.event}
          arg={found.marker.arg}
          choices={choicesOf(found.track.id)}
          entity={entities.get(found.track.id)?.name ?? null}
          known={knownOf(found.track.id)}
          onName={(name) => {
            const p = apply({ event: name }, 'Rename marker');
            if (!p) recent.current.set(found.track.id, name);
            return p;
          }}
          onArg={(text) => {
            const a = parseMarkerArg(text);
            if (!a.ok) return a.message;
            return apply({ arg: a.arg }, 'Set marker arg');
          }}
          onClose={close}
        />
      )}
    </>
  );

  const sel = input.selection;
  const one = sel.clips.length === 0 && sel.keys.length === 1 ? sel.keys[0]! : null;
  const picked = one && isMarkerRef(one) ? findMarker(asset, one) : undefined;
  const detail =
    picked && input.target ? (
      <TimelineDetailSection
        kind="marker"
        name={`${picked.marker.event} @ ${frameText(picked.marker.tick / input.tpf)}`}
      >
        <span className="rr-tl-detail-slot" data-slot="arg">
          <span className="rr-tl-detail-label">Arg</span>
          <MarkerArgField
            key={picked.marker.id}
            arg={picked.marker.arg}
            onCommit={(text) => {
              const a = parseMarkerArg(text);
              if (!a.ok) return input.report(a.message);
              const r = setMarkerOps(asset, one!, { arg: a.arg });
              if (!r.ok) return input.report(r.message);
              if (r.ops.length > 0) input.report(input.target!.apply(r.ops, 'Set marker arg'));
            }}
          />
        </span>
      </TimelineDetailSection>
    ) : null;

  return { info, ctx, hoverAt, clearHover: () => setHover(null), doubleClickAt, overlay, detail };
}

/** A frame number as the detail shows it (2 decimals when off-frame, 0037 §4.5). */
const frameText = (f: number): string => `f${Number.isInteger(f) ? f : f.toFixed(2)}`;

/** The detail bar's one-line JSON arg (commits on Enter / blur; a refusal keeps the old value). */
function MarkerArgField(p: { arg: unknown; onCommit: (text: string) => void }) {
  const [text, setText] = useState(() => formatMarkerArg(p.arg));
  const [seen, setSeen] = useState(p.arg);
  if (seen !== p.arg) {
    setSeen(p.arg);
    setText(formatMarkerArg(p.arg));
  }
  const commit = () => {
    if (text !== formatMarkerArg(p.arg)) p.onCommit(text);
  };
  return (
    <TextField
      aria-label="Marker arg (JSON)"
      size="sm"
      placeholder="JSON, empty = none"
      data-testid="timeline-detail-marker-arg"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') setText(formatMarkerArg(p.arg));
      }}
    />
  );
}

export type MarkerPopoverProps = {
  anchor: Rect;
  event: string;
  arg: unknown;
  choices: readonly MarkerNameChoice[];
  entity: string | null;
  known: ReadonlySet<string> | null;
  /** Commit a name; returns why it was refused (null: done). */
  onName: (name: string) => string | null;
  /** Commit the arg text; returns why it was refused (null: done). */
  onArg: (text: string) => string | null;
  onClose: () => void;
};

/** The marker popover (fixed size; the note line is always reserved, so nothing moves). */
export function MarkerPopover(p: MarkerPopoverProps) {
  const box = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const [argText, setArgText] = useState(() => formatMarkerArg(p.arg));
  // a new arg from outside (undo, another edit) replaces the field's text
  const [argSeen, setArgSeen] = useState(p.arg);
  if (argSeen !== p.arg) {
    setArgSeen(p.arg);
    setArgText(formatMarkerArg(p.arg));
  }
  const [error, setError] = useState<string | null>(null);
  const pos = usePopupPosition(box, p.anchor);
  useEffect(() => nameRef.current?.focus({ preventScroll: true }), []);
  const onClose = useRef(p.onClose);
  useLayoutEffect(() => {
    onClose.current = p.onClose;
  });
  // an outside press closes (the name list is a portal of its own: a press there is inside)
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t && (box.current?.contains(t) || t.closest('[role="listbox"]'))) return;
      onClose.current();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, []);

  const unknown = p.known !== null && p.entity !== null && !p.known.has(p.event);
  const note = error ?? (unknown ? unknownNameTip(p.entity!, p.event) : '');
  const commitArg = (): boolean => {
    if (argText === formatMarkerArg(p.arg)) {
      setError(null);
      return true;
    }
    const why = p.onArg(argText);
    setError(why);
    return why === null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    p.onClose();
  };

  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label="Marker"
      data-testid="timeline-marker-popover"
      className="rr-popup rr-tl-marker-pop"
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onKeyDown}
    >
      <FieldRow label="Event">
        {() => (
          <Combobox
            ref={nameRef}
            aria-label="Event"
            value={p.event}
            options={p.choices.map((c) => ({ value: c.name, detail: c.components.join(', ') }))}
            tone={unknown ? 'warn' : undefined}
            size="sm"
            testId="timeline-marker-name"
            onCommit={(name) => setError(p.onName(name))}
          />
        )}
      </FieldRow>
      <FieldRow label="Arg">
        {() => (
          <TextField
            aria-label="Arg (JSON)"
            size="sm"
            placeholder="JSON, empty = none"
            invalid={error !== null && error !== undefined}
            data-testid="timeline-marker-arg"
            value={argText}
            onChange={(e) => setArgText(e.target.value)}
            onBlur={() => void commitArg()}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              if (commitArg()) p.onClose();
            }}
          />
        )}
      </FieldRow>
      <p
        className="rr-tl-marker-pop-note rr-truncate"
        data-testid="timeline-marker-note"
        data-tone={error ? 'error' : unknown ? 'warn' : undefined}
      >
        {note}
      </p>
    </div>,
    document.body,
  );
}
