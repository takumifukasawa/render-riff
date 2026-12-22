/* global location, document, console */
// F6-R1: opened over file://, the browser blocks the player's module script (origin null), so
// main.ts never runs. This classic script (allowed by the page's `script-src 'self'`) shows the
// plan's file:// text by itself (same text as failures.ts `fetch` with fileProtocol). Over
// http(s) it does nothing.
(function () {
  if (location.protocol !== 'file:') return;
  var text =
    'Opened from file:// : the player must be served over http(s) (for example `npx serve <folder>`). Could not read export.json.';
  var box = document.createElement('div');
  box.className = 'rr-player-fatal';
  box.setAttribute('role', 'alert');
  box.textContent = text;
  (document.getElementById('player') || document.body).appendChild(box);
  console.error('[player] ' + text);
})();
