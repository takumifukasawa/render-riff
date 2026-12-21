// @vitest-environment jsdom
// UI01: the kit parts' roles, ARIA state and keyboard behaviour in a DOM (the pure models have
// their own tests next to them; the real-browser run is e2e/kit-gallery.spec.ts).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Checkbox,
  Dialog,
  DropdownMenu,
  Notice,
  Section,
  Select,
  Slider,
  Tabs,
  TextField,
  Toggle,
  Tooltip,
  Button,
} from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const render = (node: ReactNode) => act(() => root.render(node));
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
  });
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta', disabled: true },
  { value: 'c', label: 'Charlie' },
];

function SelectDemo() {
  const [v, setV] = useState('a');
  return <Select aria-label="Pick" options={OPTIONS} value={v} onChange={setV} testId="sel" />;
}

describe('Select', () => {
  it('opens with the keyboard, moves over enabled options, Enter chooses, Escape closes', () => {
    render(<SelectDemo />);
    const t = q('[data-testid="sel"]');
    expect(t.getAttribute('role')).toBe('combobox');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    key(t, 'ArrowDown');
    expect(t.getAttribute('aria-expanded')).toBe('true');
    const list = q('[role="listbox"]');
    expect(t.getAttribute('aria-controls')).toBe(list.id);
    expect(list.querySelectorAll('[role="option"]')).toHaveLength(3);
    const active = () =>
      document.getElementById(t.getAttribute('aria-activedescendant')!)?.textContent;
    expect(active()).toBe('Alpha');
    key(t, 'ArrowDown');
    expect(active()).toBe('Charlie'); // Beta is disabled
    key(t, 'Home');
    expect(active()).toBe('Alpha');
    key(t, 'End');
    key(t, 'Enter');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(t.textContent).toContain('Charlie');
    key(t, 'ArrowDown');
    key(t, 'Escape');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(t.textContent).toContain('Charlie');
  });

  it('type-ahead opens on the matching option', () => {
    render(<SelectDemo />);
    const t = q('[data-testid="sel"]');
    key(t, 'c');
    expect(t.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(t.getAttribute('aria-activedescendant')!)?.textContent).toBe(
      'Charlie',
    );
  });

  it('a click on an option chooses it; a disabled option does nothing', () => {
    render(<SelectDemo />);
    const t = q('[data-testid="sel"]');
    act(() => t.click());
    act(() => q('[data-testid="sel-option-b"]').click());
    expect(t.getAttribute('aria-expanded')).toBe('true');
    act(() => q('[data-testid="sel-option-c"]').click());
    expect(t.textContent).toContain('Charlie');
  });
});

describe('Select: groups and long options (UIF1)', () => {
  it('separatorBefore marks the option (not the first); the CSS ellipsises option text and caps the list width', () => {
    const opts = [
      { value: 'a', label: 'Alpha', separatorBefore: true },
      { value: 'b', label: 'Beta', separatorBefore: true },
    ];
    render(<Select aria-label="Pick" options={opts} value="a" onChange={() => {}} testId="sg" />);
    act(() => q('[data-testid="sg"]').click());
    expect(q('[data-testid="sg-option-a"]').dataset.separator).toBeUndefined();
    expect(q('[data-testid="sg-option-b"]').dataset.separator).toBe('true');
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'kit.css'), 'utf8');
    expect(css).toMatch(/\.rr-list\s*\{[^}]*max-width:\s*var\(--vj-size-select-list-max\)/);
    expect(css).toMatch(
      /\.rr-option-text\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap/,
    );
  });
});

describe('Checkbox / Toggle', () => {
  it('role + aria-checked follow the state; click toggles; mixed turns on', () => {
    const calls: boolean[] = [];
    render(
      <>
        <Checkbox checked={false} onChange={(c) => calls.push(c)} data-testid="c">
          Grid
        </Checkbox>
        <Checkbox checked={false} mixed onChange={(c) => calls.push(c)} data-testid="m">
          Some
        </Checkbox>
        <Toggle checked onChange={(c) => calls.push(c)} data-testid="t">
          Blackout
        </Toggle>
      </>,
    );
    expect(q('[data-testid="c"]').getAttribute('role')).toBe('checkbox');
    expect(q('[data-testid="c"]').getAttribute('aria-checked')).toBe('false');
    expect(q('[data-testid="m"]').getAttribute('aria-checked')).toBe('mixed');
    expect(q('[data-testid="t"]').getAttribute('role')).toBe('switch');
    expect(q('[data-testid="t"]').getAttribute('aria-checked')).toBe('true');
    act(() => q('[data-testid="c"]').click());
    act(() => q('[data-testid="m"]').click());
    act(() => q('[data-testid="t"]').click());
    expect(calls).toEqual([true, true, false]);
  });
});

describe('Checkbox / Toggle: label, name, disabled', () => {
  it('the label is the accessible name and clicks toggle; disabled does nothing', () => {
    const calls: boolean[] = [];
    render(
      <>
        <Checkbox checked={false} onChange={(c) => calls.push(c)} data-testid="c">
          Grid
        </Checkbox>
        <Toggle checked={false} onChange={(c) => calls.push(c)} aria-label="Mute" data-testid="t" />
        <Toggle checked disabled onChange={(c) => calls.push(c)} data-testid="d">
          Off
        </Toggle>
      </>,
    );
    expect(q('[data-testid="c"]').getAttribute('aria-label')).toBe('Grid');
    expect(q('[data-testid="t"]').getAttribute('aria-label')).toBe('Mute');
    act(() => (document.querySelector('.vn-toggle-text') as HTMLElement).click());
    expect(calls).toEqual([true]);
    act(() => q('[data-testid="d"]').click());
    expect(calls).toEqual([true]);
    expect(q('[data-testid="d"]').hasAttribute('disabled')).toBe(true);
  });
});

describe('TextField', () => {
  it('a typed-text input: no spell check / autocomplete, numeric hint, invalid, test id kept', () => {
    const seen: string[] = [];
    render(
      <>
        <TextField data-testid="a" value="x" onChange={(e) => seen.push(e.target.value)} />
        <TextField data-testid="n" numeric invalid defaultValue="1" />
        <TextField data-testid="d" disabled defaultValue="1" />
      </>,
    );
    const a = q('[data-testid="a"]') as HTMLInputElement;
    expect(a.tagName).toBe('INPUT');
    expect(a.type).toBe('text');
    expect(a.getAttribute('spellcheck')).toBe('false');
    expect(a.getAttribute('autocomplete')).toBe('off');
    expect(a.classList.contains('rr-text')).toBe(true);
    expect(q('[data-testid="n"]').getAttribute('inputmode')).toBe('decimal');
    expect(q('[data-testid="n"]').getAttribute('aria-invalid')).toBe('true');
    expect((q('[data-testid="d"]') as HTMLInputElement).disabled).toBe(true);
  });
});

const ptr = (type: string, x: number): Event => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
};
const fire = (el: Element, e: Event) => act(() => void el.dispatchEvent(e));
const typeInto = (input: HTMLInputElement, text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('Slider (the kit NumberField with a range, R7)', () => {
  function Demo() {
    const [v, setV] = useState(0.5);
    return <Slider label="Gain" min={0} max={1} step={0.1} value={v} onChange={setV} testId="g" />;
  }
  it('exposes the range and valuetext; arrows move one step', () => {
    render(<Demo />);
    const s = q('[data-testid="g-slider"]');
    expect(s.getAttribute('role')).toBe('spinbutton');
    expect(s.getAttribute('aria-valuenow')).toBe('0.5');
    expect(s.getAttribute('aria-valuemin')).toBe('0');
    expect(s.getAttribute('aria-valuemax')).toBe('1');
    expect(s.getAttribute('aria-valuetext')).toBe('0.5');
    key(s, 'ArrowUp'); // the field's key step is 1 % of the range, below the step: one step
    expect(s.getAttribute('aria-valuenow')).toBe('0.6');
    key(s, 'ArrowDown');
    key(s, 'ArrowDown');
    expect(s.getAttribute('aria-valuenow')).toBe('0.4');
    expect(q('.vn-num-bar')).toBeTruthy(); // the bar is the value
  });
  it('valueText feeds aria-valuetext', () => {
    render(
      <Slider
        label="Gain"
        min={0}
        max={1}
        step={0.1}
        value={0.5}
        valueText={(v) => `${v * 100} %`}
        onChange={() => {}}
        testId="g"
      />,
    );
    expect(q('[data-testid="g-slider"]').getAttribute('aria-valuetext')).toBe('50 %');
  });
  it('a click types: Enter commits (snapped, clamped), junk reverts, Escape reverts', () => {
    render(<Demo />);
    const open = () => {
      fire(q('[data-testid="g-slider"]'), ptr('pointerdown', 0));
      fire(q('[data-testid="g-slider"]'), ptr('pointerup', 0));
      return q<HTMLInputElement>('input');
    };
    let input = open();
    typeInto(input, '0.93');
    key(input, 'Enter');
    expect(q('[data-testid="g-slider"]').getAttribute('aria-valuenow')).toBe('0.9');
    input = open();
    typeInto(input, 'abc');
    key(input, 'Enter');
    expect(q('[data-testid="g-slider"]').getAttribute('aria-valuenow')).toBe('0.9');
    input = open();
    typeInto(input, '0.2');
    key(input, 'Escape');
    expect(q('[data-testid="g-slider"]').getAttribute('aria-valuenow')).toBe('0.9');
    input = open();
    typeInto(input, '7');
    key(input, 'Enter');
    expect(q('[data-testid="g-slider"]').getAttribute('aria-valuenow')).toBe('1');
  });
  it('a typed value is committed once', () => {
    const calls: number[] = [];
    render(
      <Slider
        label="Gain"
        min={0}
        max={1}
        step={0.1}
        value={0.5}
        onChange={(v) => calls.push(v)}
        testId="g"
      />,
    );
    const s = q('[data-testid="g-slider"]');
    fire(s, ptr('pointerdown', 0));
    fire(s, ptr('pointerup', 0));
    const input = q<HTMLInputElement>('input');
    typeInto(input, '0.9');
    key(input, 'Enter');
    expect(calls).toEqual([0.9]);
  });
  it('one drag is bracketed by onDragStart / onDragEnd (one undo step); Escape puts the value back', () => {
    const log: string[] = [];
    function Owner() {
      const [v, setV] = useState(0.5);
      return (
        <Slider
          label="Gain"
          min={0}
          max={1}
          step={0.1}
          value={v}
          onChange={(n) => {
            log.push(`c${n}`);
            setV(n);
          }}
          onDragStart={() => log.push('start')}
          onDragEnd={() => log.push('end')}
          testId="g"
        />
      );
    }
    render(<Owner />);
    const s = q('[data-testid="g-slider"]');
    s.setPointerCapture = () => {};
    s.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 10 }) as DOMRect;
    fire(s, ptr('pointerdown', 20));
    fire(s, ptr('pointermove', 60));
    fire(s, ptr('pointermove', 80));
    fire(s, ptr('pointerup', 80));
    expect(log.filter((l) => l === 'start')).toHaveLength(1);
    expect(log.filter((l) => l === 'end')).toHaveLength(1);
    expect(log[0]).toBe('start');
    expect(log.at(-1)).toBe('end');
    expect(log.slice(1, -1).every((l) => l.startsWith('c'))).toBe(true);
    key(s, 'ArrowUp'); // keys are not bracketed
    expect(log.at(-1)).not.toBe('end');
    expect(log.filter((l) => l === 'start')).toHaveLength(1);

    log.length = 0;
    const before = s.getAttribute('aria-valuenow');
    fire(s, ptr('pointerdown', 20));
    fire(s, ptr('pointermove', 60));
    fire(s, ptr('pointermove', 90));
    key(s, 'Escape');
    expect(s.getAttribute('aria-valuenow')).toBe(before);
    expect(log.at(-1)).toBe('end');
    expect(log.filter((l) => l === 'end')).toHaveLength(1);
  });
  it('disabled: no spinbutton keys change the value', () => {
    const calls: number[] = [];
    render(
      <Slider
        label="Gain"
        min={0}
        max={1}
        step={0.1}
        value={0.5}
        disabled
        onChange={(v) => calls.push(v)}
        testId="g"
      />,
    );
    const s = q('[data-testid="g-slider"]');
    key(s, 'ArrowUp');
    expect(calls).toEqual([]);
    expect(s.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('DropdownMenu', () => {
  it('opens on click / ArrowDown, focuses the first enabled item, runs it, Escape returns focus', () => {
    const ran: string[] = [];
    render(
      <DropdownMenu
        items={[
          { id: 'x', label: 'Off', enabled: false },
          { id: 'y', label: 'Yes' },
          { id: 'z', label: 'Zed' },
        ]}
        menuLabel="Actions"
        menuTestId="dm"
        data-testid="dd"
        onRun={(id) => ran.push(id)}
      >
        Actions
      </DropdownMenu>,
    );
    const b = q('[data-testid="dd"]');
    expect(b.getAttribute('aria-expanded')).toBe('false');
    b.focus();
    key(b, 'ArrowDown');
    expect(b.getAttribute('aria-expanded')).toBe('true');
    const menu = q('[role="menu"]');
    expect(document.activeElement?.textContent).toBe('Yes');
    key(menu, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Zed');
    key(menu, 'Escape');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(b);
    act(() => b.click());
    act(() => q('[data-testid="dm-y"]').click());
    expect(ran).toEqual(['y']);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});

describe('Menu scrolling (UX2)', () => {
  it('a long menu is capped to the window height and scrolls (kit.css tokens, not a per-caller style)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const kit = readFileSync(join(import.meta.dirname, 'kit.css'), 'utf8');
    const at = kit.indexOf('\n.rr-menu {');
    expect(at).toBeGreaterThan(-1);
    const block = kit.slice(at, kit.indexOf('}', at));
    expect(block).toMatch(/max-height:\s*calc\(100vh - /);
    expect(block).toMatch(/overflow-y:\s*auto/);
  });

  it('keyboard movement scrolls the focused item into view (nearest)', async () => {
    const { Menu } = await import('./index');
    const scrolled: string[] = [];
    const proto = HTMLElement.prototype as { scrollIntoView?: (o?: unknown) => void };
    const prev = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement, o?: unknown) {
      scrolled.push(`${this.textContent}:${JSON.stringify(o)}`);
    };
    try {
      render(
        <Menu
          aria-label="Long"
          testId="lm"
          x={0}
          y={0}
          items={Array.from({ length: 40 }, (_, i) => ({ id: `i${i}`, label: `Item ${i}` }))}
          onRun={() => {}}
          onClose={() => {}}
        />,
      );
      scrolled.length = 0;
      key(q('[role="menu"]'), 'End');
      expect(document.activeElement?.textContent).toBe('Item 39');
      expect(scrolled).toEqual(['Item 39:{"block":"nearest"}']);
    } finally {
      if (prev) proto.scrollIntoView = prev;
      else delete proto.scrollIntoView;
    }
  });
});

describe('Tooltip', () => {
  it('shows after the delay with aria-describedby and hides on Escape / leave', () => {
    vi.useFakeTimers();
    render(
      <Tooltip text="Reload the tree">
        <Button data-testid="b">Reload</Button>
      </Tooltip>,
    );
    const b = q('[data-testid="b"]');
    expect(b.hasAttribute('title')).toBe(false);
    act(() => {
      b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    act(() => void vi.advanceTimersByTime(600));
    const tip = q('[role="tooltip"]');
    expect(tip.textContent).toBe('Reload the tree');
    expect(b.getAttribute('aria-describedby')).toBe(tip.id);
    key(b, 'Escape');
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(b.hasAttribute('aria-describedby')).toBe(false);
  });

  // AR2 D3: a popover opened over the anchor (a portal: React sees no mouseleave) must not leave
  // the tip behind; the pointer moving onto anything outside the anchor hides it
  it('hides when the pointer moves onto something outside the anchor while it shows', () => {
    vi.useFakeTimers();
    render(
      <>
        <Tooltip text="hit · frame 90">
          <Button data-testid="b">Marker</Button>
        </Tooltip>
        <div data-testid="over">popover</div>
      </>,
    );
    act(() => {
      q('[data-testid="b"]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    act(() => void vi.advanceTimersByTime(600));
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    // still over the anchor: stays
    act(() => {
      q('[data-testid="b"]').dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      q('[data-testid="over"]').dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });
});

describe('Tabs / Section / Notice', () => {
  it('Tabs: roving tabindex, arrows move and select, the panel is labelled by its tab', () => {
    function Demo() {
      const [v, setV] = useState('a');
      return (
        <Tabs
          aria-label="T"
          value={v}
          onChange={setV}
          tabs={[
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B', disabled: true },
            { id: 'c', label: 'C' },
          ]}
          renderPanel={(id) => <span>panel {id}</span>}
        />
      );
    }
    render(<Demo />);
    const tabs = document.querySelectorAll<HTMLElement>('[role="tab"]');
    expect([...tabs].map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    tabs[0]!.focus();
    key(q('[role="tablist"]'), 'ArrowRight');
    expect(tabs[2]!.getAttribute('aria-selected')).toBe('true');
    const panel = q('[role="tabpanel"]');
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[2]!.id);
    expect(panel.textContent).toBe('panel c');
  });

  it('Section: the header button toggles aria-expanded and hides the body', () => {
    render(
      <Section title="Flags" defaultOpen={false}>
        <p>body</p>
      </Section>,
    );
    const h = q('.rr-section-head');
    expect(h.getAttribute('aria-expanded')).toBe('false');
    expect(q('.rr-section-body').hidden).toBe(true);
    act(() => h.click());
    expect(h.getAttribute('aria-expanded')).toBe('true');
    expect(q('.rr-section-body').hidden).toBe(false);
  });

  it('Notice: a question is an alertdialog that focuses its first action; Escape is reported', () => {
    const esc = vi.fn();
    const ok = vi.fn();
    render(
      <Notice
        tone="ask"
        label="Confirm"
        message="Sure?"
        onEscape={esc}
        actions={[{ label: 'Yes', onClick: ok, testId: 'ok' }]}
      />,
    );
    const n = q('[role="alertdialog"]');
    expect(document.activeElement).toBe(q('[data-testid="ok"]'));
    key(n, 'Escape');
    expect(esc).toHaveBeenCalledOnce();
    act(() => q('[data-testid="ok"]').click());
    expect(ok).toHaveBeenCalledOnce();
  });
});

describe('Dialog (UI04)', () => {
  it('is a modal dialog named by its title; focus goes to [data-autofocus]; Escape closes; Tab wraps', () => {
    const onClose = vi.fn();
    render(
      <Dialog
        title="Pick"
        onClose={onClose}
        footer={
          <>
            <Button data-testid="a">A</Button>
            <Button data-testid="b" data-autofocus>
              B
            </Button>
          </>
        }
      >
        <p>body</p>
      </Dialog>,
    );
    const d = q('[role="dialog"]');
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(d.getAttribute('aria-labelledby')!)!.textContent).toBe('Pick');
    expect(document.activeElement).toBe(q('[data-testid="b"]'));
    key(q('[data-testid="b"]'), 'Tab'); // last control: wraps to the first
    expect(document.activeElement).toBe(q('[data-testid="a"]'));
    key(q('[data-testid="a"]'), 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(q('[data-testid="b"]'));
    key(d, 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('returns the focus to the opener when it closes', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    render(
      <Dialog title="X" onClose={() => {}}>
        x
      </Dialog>,
    );
    expect(document.activeElement).not.toBe(opener);
    render(<span />);
    expect(document.activeElement).toBe(opener);
  });
});

describe('UI10 parts: Tabs overflow, ListRow / ListBox, Menu reason', () => {
  const OVERFLOW_TABS = ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    label: id.toUpperCase(),
    data: { 'data-function-id': id },
  }));
  // jsdom has no layout: every tab is 50 px wide and the strip 120 px (the More button 40 px)
  beforeEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const w = this.classList.contains('rr-tab-more') ? 40 : 50;
      return { width: w, height: 28, x: 0, y: 0, top: 0, left: 0, right: w, bottom: 28 } as DOMRect;
    });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 120 });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  });

  it('Tabs overflow: the tabs that do not fit go into the More menu; the selected one stays', () => {
    const onChange = vi.fn();
    render(
      <Tabs
        aria-label="F"
        variant="strip"
        overflow
        slot="s"
        moreLabel="More F"
        tabs={OVERFLOW_TABS}
        value="d"
        onChange={onChange}
      />,
    );
    const shown = [...document.querySelectorAll('[role="tablist"] [role="tab"]')].map((t) =>
      t.getAttribute('data-function-id'),
    );
    expect(shown).toEqual(['d']); // 80 px budget: the selected tab replaces the fitting ones
    const more = q('[data-slot="s-more"]');
    expect(more.getAttribute('aria-label')).toBe('More F (3)');
    act(() => more.click());
    const menu = q('[role="menu"]');
    expect(menu.getAttribute('aria-label')).toBe('More F');
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((i) => i.getAttribute('data-function-id'))).toEqual(['a', 'b', 'c']);
    act(() => items[2]!.click());
    expect(onChange).toHaveBeenCalledWith('c');
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('Tabs overflow: a shorter tab list in the next render does not read a stale fit', () => {
    const props = { 'aria-label': 'F', overflow: true, slot: 's', onChange: () => {} } as const;
    render(<Tabs {...props} tabs={OVERFLOW_TABS} value="a" />);
    expect(() =>
      render(<Tabs {...props} tabs={OVERFLOW_TABS.slice(0, 1)} value="a" />),
    ).not.toThrow();
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });

  it('ListRow: option / current / inert semantics, a status button, a ListBox with a role', async () => {
    const { ListBox, ListRow } = await import('./index');
    render(
      <>
        <ListBox aria-label="Rows">
          <ListRow role="option" variant="row" selected data-testid="r1">
            One
          </ListRow>
          <ListRow role="option" variant="row" current inert data-testid="r2">
            Two
          </ListRow>
        </ListBox>
        <ListBox aria-label="Tree" role="tree">
          <ListRow role="treeitem" aria-level={1} data-testid="t1">
            Node
          </ListRow>
        </ListBox>
        <ListRow as="button" variant="status" data-testid="st">
          Status
        </ListRow>
      </>,
    );
    expect(q('[data-testid="r1"]').getAttribute('aria-selected')).toBe('true');
    expect(q('[data-testid="r2"]').getAttribute('aria-selected')).toBe('false');
    expect(q('[data-testid="r2"]').getAttribute('aria-current')).toBe('true');
    expect(q('[data-testid="r2"]').hasAttribute('data-inert')).toBe(true);
    expect(q('[role="listbox"]').getAttribute('aria-label')).toBe('Rows');
    expect(q('[role="tree"] [role="treeitem"]').getAttribute('aria-selected')).toBe('false');
    expect(q('[data-testid="st"]').tagName).toBe('BUTTON');
    expect(q('[data-testid="st"]').getAttribute('type')).toBe('button');
  });

  it('ListRow (UI11): the states are drawn only from --vj-state-* tokens, in the kit, once', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(import.meta.dirname, '..');
    const kit = readFileSync(join(dir, 'kit/kit.css'), 'utf8');
    const tokens = readFileSync(join(dir, 'styles/vj-tokens.css'), 'utf8');
    const block = (sel: string) => {
      const at = kit.indexOf(sel);
      expect(at, sel).toBeGreaterThan(-1);
      return kit.slice(at, kit.indexOf('}', at));
    };
    const want: [string, string[]][] = [
      ['.rr-lrow[data-inert]:not([data-selected]) {', ['--vj-state-inert-fg']],
      [
        ".rr-lrow[aria-current='true']:not([data-selected], [data-variant='tree']) {",
        ['--vj-state-current-bg', '--vj-state-current-fg', '--vj-state-current-bar'],
      ],
      [
        ".rr-lrow[data-selected],\n.rr-lrow[data-variant='tree'][aria-current='true'] {",
        ['--vj-state-selected-idle-bg', '--vj-state-selected-idle-fg'],
      ],
      [
        ".rr-lrow:is([data-selected], [data-variant='tree'][aria-current='true']) {",
        ['--vj-state-selected-bg', '--vj-state-selected-fg'],
      ],
      ['[data-drop] {', ['--vj-state-drop-ok']],
      ["[data-drop][data-drop-ok='false'] {", ['--vj-state-drop-bad']],
    ];
    for (const [sel, vars] of want)
      for (const v of vars) {
        expect(block(sel), `${sel} uses ${v}`).toContain(`var(${v})`);
        expect(tokens, `${v} is defined`).toMatch(new RegExp(`${v}:`));
      }
    // no state of the one look carries a literal colour in the kit, and no screen file restyles it
    expect(kit).not.toMatch(/\.rr-lrow[^{]*\{[^}]*#[0-9a-f]{3,6}/i);
    // the own-tone variant is gone
    expect(kit).not.toContain("data-variant='plain'");
    const { ListBox, ListRow } = await import('./index');
    render(
      <ListBox aria-label="L" data-list-active="">
        <ListRow role="option" selected data-testid="a">
          A
        </ListRow>
        <ListRow role="option" current data-testid="b" data-drop="into">
          B
        </ListRow>
      </ListBox>,
    );
    expect(q('[data-testid="a"]').getAttribute('data-variant')).toBe('row');
    expect(q('[data-testid="a"]').hasAttribute('data-selected')).toBe(true);
    expect(q('[data-testid="b"]').getAttribute('aria-current')).toBe('true');
  });

  it('Menu: a reason keeps the item a keyboard stop', async () => {
    const { Menu } = await import('./index');
    const onRun = vi.fn();
    render(
      <Menu
        aria-label="File actions"
        testId="m"
        x={0}
        y={0}
        items={[
          { id: 'ok', label: 'Rename' },
          { id: 'no', label: 'Delete', enabled: false, reason: 'The folder is not empty' },
        ]}
        onRun={onRun}
        onClose={() => {}}
      />,
    );
    const no = q('[data-testid="m-no"]');
    expect(no.getAttribute('aria-disabled')).toBe('true');
    expect(no.hasAttribute('disabled')).toBe(false);
    expect(no.getAttribute('aria-description')).toBe('The folder is not empty');
    key(q('[data-testid="m-ok"]'), 'ArrowDown'); // the disabled item with a reason is a stop
    expect(document.activeElement).toBe(no);
    expect(q('[data-testid="m-reason"]').textContent).toBe('The folder is not empty');
    act(() => no.click());
    expect(onRun).not.toHaveBeenCalled();
  });
});
