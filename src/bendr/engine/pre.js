/*
 * CUTR engine pre-script. Injected by scripts/build-engine.mjs into a generated copy of the
 * pinned BENDR build, as the first script in <head>, so it runs before any BENDR code.
 *
 * It runs inside BENDR's own window (an iframe), never in CUTR's. It does three things:
 *
 *  1. Gives BENDR an in-memory localStorage, so the engine inside CUTR never reads or writes
 *     anything in CUTR's storage (its autosave, first-run notice, view settings, presets).
 *  2. In "engine" mode (the hidden renderer), stops BENDR's own animation loop and records its
 *     interval timers, so CUTR decides when every frame is rendered. The bridge clears the
 *     timers once BENDR has finished starting up: all of them are interface refreshes.
 *  3. In "editor" mode (the interactive BENDR window), leaves BENDR exactly as it is.
 */
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var mode = params.get('mode') === 'editor' ? 'editor' : 'engine';
  window.__CUTR_MODE = mode;

  var mem = new Map();
  mem.set('bendr.seen', '1'); // the first-run notice is shown by CUTR in its own words
  var store = {
    getItem: function (k) { return mem.has(String(k)) ? mem.get(String(k)) : null; },
    setItem: function (k, v) { mem.set(String(k), String(v)); },
    removeItem: function (k) { mem.delete(String(k)); },
    clear: function () { mem.clear(); },
    key: function (i) { return Array.from(mem.keys())[i] ?? null; },
    get length() { return mem.size; },
  };
  try {
    Object.defineProperty(window, 'localStorage', { value: store, configurable: true, enumerable: true });
  } catch (e) {
    window.__CUTR_STORAGE_SHIM_FAILED = String(e);
  }

  if (mode === 'engine') {
    var realSetInterval = window.setInterval.bind(window);
    var ids = [];
    window.__cutrRealSetInterval = realSetInterval;
    window.__cutrIntervals = ids;
    window.setInterval = function (fn, ms) {
      var id = realSetInterval.apply(window, arguments);
      ids.push(id);
      return id;
    };
    window.__cutrRealRAF = window.requestAnimationFrame.bind(window);
    // CUTR renders every frame itself; BENDR's own loop never starts.
    window.requestAnimationFrame = function () { return 0; };
  }
})();
