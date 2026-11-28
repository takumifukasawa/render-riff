// LUT file of the grade (T409; inspector Grade section since U03): the path of a .cube LUT under
// the sketches root, loaded by the `grade.lut` command on Enter (empty clears). Controlled: shows
// the LUT the engine reports (also after an editor reload); typing is a draft until blur, so the
// text is not overwritten by a hud.tick while it is being edited. Its strength is the
// `grade.lut.strength` param (a generated row).
import { useState } from 'react';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { FIELD_CLASS } from '../inspector/controls';

export function LutFileControl({ testId = 'grade' }: { testId?: string }) {
  const post = useEngineEvent('hud.tick')?.engine.post;
  const lutError = post?.['grade.lut.error'];
  const lutPath = typeof post?.['grade.lut.path'] === 'string' ? post['grade.lut.path'] : '';
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <>
      <input
        type="text"
        data-testid={`${testId}-lut-path`}
        aria-label="LUT file"
        placeholder="sketch/file.cube"
        title="Path of a .cube LUT under the sketches root; Enter loads it, empty clears (grade.lut)"
        value={draft ?? lutPath}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => setDraft(null)}
        className={`${FIELD_CLASS} w-full`}
        onKeyDown={(e) => {
          if (e.key === 'Enter')
            getEngineClient().send({ type: 'grade.lut', path: e.currentTarget.value.trim() });
          e.stopPropagation(); // typing here is not a stage-3 / layout shortcut
        }}
      />
      {typeof lutError === 'string' && lutError !== '' && (
        <span className="w-full text-xs text-red-300" data-testid={`${testId}-lut-error`}>
          {lutError}
        </span>
      )}
    </>
  );
}
