// click-loop client helper, served by click-loop.mjs as /__loop.js.
// A mockup page includes <script src="/__loop.js"></script> and calls pick('<id>', '<optional note>').
// The page remembers the round it loaded with; a pick carries that round, so a pick from an outdated
// page is rejected (409) instead of being counted for the wrong round. The page reloads itself when
// the round changes. When the round could not be read at load time, a pick reloads the page instead of
// guessing its round; when the server stops answering, the page says so.
(function () {
  'use strict';

  var POLL_MS = 2000;
  var MAX_FAILED_POLLS = 5;
  var overlay = null;
  var hideTimer = null;
  var polling = false;
  var failedPolls = 0;

  function readRound() {
    return fetch('/__round', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('round ' + res.status);
      return res.text();
    }).then(function (text) {
      return text.trim();
    });
  }

  var loadedRound = readRound();

  function show(message, kind) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.setAttribute('role', 'status');
      overlay.style.cssText = [
        'position:fixed', 'right:16px', 'bottom:16px', 'z-index:2147483647', 'padding:10px 14px',
        'border-radius:8px', 'font:14px/1.4 system-ui,sans-serif', 'color:#fff',
        'box-shadow:0 4px 16px rgba(0,0,0,.25)', 'max-width:80vw', 'pointer-events:none',
      ].join(';');
      document.body.appendChild(overlay);
    }
    overlay.style.background = kind === 'ok' ? '#1f7a3a' : kind === 'warn' ? '#8a6100' : '#a32020';
    overlay.textContent = message;
    overlay.style.display = 'block';
    clearTimeout(hideTimer);
    if (kind === 'ok') hideTimer = setTimeout(function () { overlay.style.display = 'none'; }, 4000);
  }

  function startPolling(round) {
    if (polling) return;
    polling = true;
    setInterval(function () {
      readRound().then(function (current) {
        if (failedPolls >= MAX_FAILED_POLLS && overlay) overlay.style.display = 'none';
        failedPolls = 0;
        if (current !== round) location.reload();
      }).catch(function () {
        failedPolls++;
        if (failedPolls === MAX_FAILED_POLLS) show('server stopped — tell Claude in chat', 'error');
      });
    }, POLL_MS);
  }

  function pick(id, note) {
    var known = true;
    return loadedRound.catch(function () {
      // This page's round is unknown, so a pick could count for the wrong round: when the server
      // answers now, reload to get a page that knows its round, and pick again there.
      known = false;
      return readRound().then(function () {
        show('page reloaded — click again', 'warn');
        setTimeout(function () { location.reload(); }, 800);
        return null;
      });
    }).then(function (round) {
      if (!known) return null;
      var url = '/__pick/' + encodeURIComponent(String(id)) + '?round=' + encodeURIComponent(round);
      if (note) url += '&note=' + encodeURIComponent(String(note));
      return fetch(url, { method: 'POST', cache: 'no-store' });
    }).then(function (res) {
      if (res === null) return;
      if (res.status === 204) {
        show('sent: ' + id, 'ok');
      } else if (res.status === 409) {
        show('stale page, reloading', 'warn');
        setTimeout(function () { location.reload(); }, 800);
      } else {
        show('not delivered — tell Claude in chat', 'error');
      }
    }).catch(function () {
      show('not delivered — tell Claude in chat', 'error');
    });
  }

  window.pick = pick;

  loadedRound.then(startPolling).catch(function () {
    // No round known: reload as soon as the server answers, so the page learns its round.
    var waiting = setInterval(function () {
      readRound().then(function () {
        clearInterval(waiting);
        location.reload();
      }).catch(function () { /* still down: a click reports it */ });
    }, POLL_MS);
  });
})();
