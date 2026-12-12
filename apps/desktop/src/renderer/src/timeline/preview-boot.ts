/**
 * EDITOR window (TB7c): the page's Preview rule (preview-rule.ts) wired to the Timeline panel's
 * presence in the shell, the link to the output and its `timeline.state` event.
 */
import { onEngineLink } from '../host/editor-boot';
import { getEngineClient } from '../host/engine-client';
import { PANEL_IDS } from '../shell/layouts';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import {
  createPreviewRule,
  linkPreviewRule,
  observePreviewRule,
  presencePreviewRule,
  togglePreviewRule,
  type PreviewRule,
} from './preview-rule';

let rule: PreviewRule | null = null;

const sendPreview = (on: boolean) => void getEngineClient().send({ type: 'timeline.preview', on });

export function bootTimelinePreview(): void {
  if (rule) return;
  const r = createPreviewRule(sendPreview);
  rule = r;
  const follow = () => presencePreviewRule(r, panelPresence(PANEL_IDS.timeline));
  subscribePanelPresence(follow);
  follow();
  onEngineLink((up) => {
    if (up) linkPreviewRule(r);
  });
  getEngineClient().on('timeline.state', (e) => observePreviewRule(r, e.previewing));
}

/** The panel toolbar's Preview toggle (without the boot, e.g. tests: straight to the output). */
export function setTimelinePreview(on: boolean): void {
  if (rule) togglePreviewRule(rule, on);
  else sendPreview(on);
}
