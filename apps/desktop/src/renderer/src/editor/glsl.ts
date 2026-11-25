import { StreamLanguage } from '@codemirror/language';
import { shader } from '@codemirror/legacy-modes/mode/clike';

/** Lightweight GLSL highlighting via the legacy clike `shader` mode. */
export const glsl = StreamLanguage.define(shader);
