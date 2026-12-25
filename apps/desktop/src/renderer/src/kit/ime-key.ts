/**
 * SH2: whether a keydown belongs to an IME conversion (Japanese, Chinese, Korean input): Enter that
 * confirms it, Escape that cancels it, the arrows that pick a candidate. A field must not act on
 * such a key. `keyCode` 229 also covers the key the browser reports outside `isComposing` (the one
 * that starts a conversion, and in some browsers the Enter that ends it).
 *
 * The kit's fields (TextField, Combobox, NumberField, VectorField, ColorField) keep these keys from
 * their own handlers and from every element around them, so a panel that uses them needs no check.
 */
type ImeKeyFields = { isComposing?: boolean; keyCode?: number };

/** Takes a DOM event or a React one (its `isComposing` is only on `nativeEvent`). */
export function isImeKey(e: ImeKeyFields & { nativeEvent?: ImeKeyFields }): boolean {
  const n = e.nativeEvent ?? e;
  return n.isComposing === true || n.keyCode === 229;
}

/** Keeps an IME key from the other handlers; true when it was one. The browser still gets it. */
export function stopImeKey(e: Parameters<typeof isImeKey>[0] & { stopPropagation(): void }) {
  if (!isImeKey(e)) return false;
  e.stopPropagation();
  return true;
}
