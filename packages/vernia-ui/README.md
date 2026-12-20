# vernia-ui

Input controls for React: a theme written as CSS custom properties (`--vn-*`) and the shared
mechanics of value inputs (drag modifier keys, drag speed and its gauge, drag and pick hooks,
disabled / invalid field states, overlay placement).

vernia: coined from vernier (a scale for fine readings): move coarsely, then settle precisely.

## Use

```ts
import { applyTheme, createTheme } from 'vernia-ui';
import 'vernia-ui/field-state.css';

applyTheme(document.documentElement, createTheme({ accent: '#12a594' }));
```

`applyTheme` writes the `--vn-*` variables on the element and adds the class `vn`; the stylesheets
apply under it. React is a peer dependency.

## Scripts

- `npm test`: unit tests (vitest)
- `npm run typecheck`
