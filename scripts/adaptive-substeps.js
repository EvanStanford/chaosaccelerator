// CPAL-1.0 License. See chaosaccelerator.com/license.html

// The Adaptive Substeps setting: the slider in Settings, the choice it holds for this tab, and turning it
// off after a crash. The builder and the map read the choice here and put it in their scenes.
(function (global) {
  "use strict";

  var PhysicsEngine = global.PhysicsEngine;
  var NOTCHES = PhysicsEngine.SUBSTEP_NOTCHES;
  // Kept for the tab, so a reload or the movie player keeps the choice and a link opened elsewhere starts at Off.
  var STORE_KEY = "adaptiveSubsteps";
  // Set while a picture renders with substeps on. Still there on load: the page died mid-render.
  var BUSY_KEY = "adaptiveSubstepsBusy";
  var NOTE_KEY = "adaptiveSubstepsNote";
  var CRASH_NOTE = "Adaptive Substeps was turned off because the page stopped while rendering with it.";
  var ABOUT = "Splits each step into smaller steps when objects pass close together, a spring moves fast or a hinged object swings fast. " +
    "Raise it until the picture stops changing. Higher is slower.";
  var NO_EFFECT = "Adaptive Substeps is only advantageous in Planet Mode or in scenes with springs or hinges.";

  var framed;
  try { framed = global.top !== global; } catch (err) { framed = true; }

  function stored(key) {
    try { return global.sessionStorage.getItem(key); } catch (err) { return null; }
  }
  function store(key, value) {
    try {
      if (value === null) global.sessionStorage.removeItem(key);
      else global.sessionStorage.setItem(key, String(value));
    } catch (err) { /* no storage: the choice lasts as long as the page */ }
  }

  var chosen = Number(stored(STORE_KEY)) || 0;
  if (NOTCHES.indexOf(chosen) === -1) chosen = 0;
  var note = stored(NOTE_KEY);
  if (stored(BUSY_KEY)) {
    if (chosen) note = CRASH_NOTE;
    chosen = 0;
    store(STORE_KEY, null);
  }
  store(BUSY_KEY, null);
  store(NOTE_KEY, null);

  var applies = true;   // whether the scene on screen can use substeps
  var limit = null;     // the most this GPU takes here, when that is under the choice
  var busy = false;
  var listeners = [];
  var field = document.getElementById("adaptive-substeps-field");
  var slider = document.getElementById("adaptive-substeps-slider");
  var readout = document.getElementById("adaptive-substeps-readout");

  function get() { return global.AppMode && global.AppMode.isSimple() ? 0 : chosen; }

  function text(n) {
    if (!n) return "Off";
    if (limit !== null && limit < n) return limit > 1 ? "up to " + limit + " per step (" + n + " is too slow here)" : "Off here (" + n + " is too slow)";
    return "up to " + n + " per step";
  }

  function sync() {
    if (!slider) return;
    var n = applies ? chosen : 0;
    slider.disabled = !applies;
    slider.value = String(NOTCHES.indexOf(n));
    slider.setAttribute("aria-valuetext", text(n));
    readout.textContent = text(n);
    field.classList.toggle("is-disabled", !applies);
    field.title = slider.title = applies ? ABOUT : NO_EFFECT;
  }

  function notify() {
    var n = get();
    listeners.slice().forEach(function (fn) {
      try { fn(n); } catch (err) { if (global.console) global.console.error(err); }
    });
  }

  function set(n) {
    n = NOTCHES.indexOf(n) === -1 ? 0 : n;
    if (n === chosen) { sync(); return; }
    var before = get();
    chosen = n;
    limit = null;
    store(STORE_KEY, n || null);
    sync();
    if (get() !== before) notify();
  }

  function say(message) {
    if (framed || !global.AppMessage) return;
    global.AppMessage.alert(message);
  }

  // The page lost its graphics, or a draw was dropped, with substeps on. `reloading`: said after the reload.
  function failed(message, reloading) {
    if (!chosen) return;
    if (reloading) store(NOTE_KEY, message);
    set(0);
    if (!reloading) say(message);
  }

  // A link's scene asks for substeps this tab does not have on: said, never applied.
  function noteLink(scene) {
    var asked = PhysicsEngine.substepsOf(scene);
    if (framed || !asked || !PhysicsEngine.substepsApply(scene) || asked === get() || !global.AppMessage) return;
    global.AppMessage.alert("Adaptive substeps (specified to " + asked + " in the url) have been " +
      (get() ? "kept at " + get() + ". Feel free to change in performance settings." : "disabled. Feel free to reenable in performance settings."));
  }

  if (slider) {
    slider.max = String(NOTCHES.length - 1);
    // The readout follows the drag; the choice is taken on release.
    slider.addEventListener("input", function () { readout.textContent = text(NOTCHES[Number(slider.value)]); });
    slider.addEventListener("change", function () { set(NOTCHES[Number(slider.value)]); });
  }
  if (global.AppMode) global.AppMode.onChange(function () { if (chosen) notify(); });
  global.addEventListener("pagehide", function () { store(BUSY_KEY, null); });
  if (note) document.addEventListener("DOMContentLoaded", function () { say(note); });
  sync();

  global.AdaptiveSubsteps = {
    get: get,
    set: set,
    onChange: function (fn) { listeners.push(fn); },
    // Grays the slider out, reading Off, for a scene substeps do nothing for. The choice is kept.
    showFor: function (scene) {
      var next = PhysicsEngine.substepsApply(scene);
      if (next === applies) return;
      applies = next;
      sync();
    },
    // The most substeps the map could take here when under the choice, else null.
    limited: function (n) {
      n = n === null || n >= chosen ? null : n;
      if (n === limit) return;
      limit = n;
      sync();
    },
    busy: function (on) {
      on = !!on && chosen > 0;
      if (on === busy) return;
      busy = on;
      store(BUSY_KEY, on ? "1" : null);
    },
    failed: failed,
    noteLink: noteLink,
    reset: function () { store(NOTE_KEY, null); set(0); },
  };
})(window);
