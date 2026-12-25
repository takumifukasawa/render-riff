import { describe, expect, it } from 'vitest';
import {
  dropDeletedPostFile,
  followRenamedPostFile,
  postIdOfPath,
  selectedPostId,
  selectPostFile,
} from './post-file-selection';
import { createSelection, getSelection, setSelection } from './selection';

describe('a post pass file in the selection (M4R)', () => {
  it('only a file directly in post/ is one', () => {
    expect(postIdOfPath('post/a.post.json')).toBe('a');
    for (const p of ['post/a.glsl', 'post/x/a.post.json', 'a.post.json', 'materials/a.post.json'])
      expect(postIdOfPath(p), p).toBeNull();
  });

  it('follows a rename and goes with a delete; other selections stay', () => {
    const s = createSelection();
    const id = () => selectedPostId(getSelection(s));
    selectPostFile(s, 'a');
    followRenamedPostFile(s, { from: 'post/x.post.json', to: 'post/y.post.json' });
    expect(id()).toBe('a');
    followRenamedPostFile(s, { from: 'post/a.post.json', to: 'post/b.post.json' });
    expect(id()).toBe('b');
    dropDeletedPostFile(s, 'post/a.post.json');
    expect(id()).toBe('b');
    dropDeletedPostFile(s, 'post');
    expect(getSelection(s)).toEqual([]);
    const entity = [{ kind: 'entity', id: 'a' }];
    setSelection(s, entity);
    dropDeletedPostFile(s, 'post/a.post.json');
    expect(getSelection(s)).toEqual(entity);
  });
});
