// CPAL-1.0 License. See chaosaccelerator.com/license.html

// The fractal map: every pixel runs the handed-over scene from its own offset
// starting state in WebGL2 and is colored by the Output value at the end of
// the run. Compiled once per scene; each render redoes the full run per pixel.
(function (global) {
  "use strict";

  // Everything runs on demand: nothing touches WebGL until FractalGrid.start(scene).
  // Started once and kept alive; a later scene goes through setScene().
  var started = false;
  // Set once boot gets as far as installing setScene; a boot that stops early leaves the stubs below.
  var booted = false;
  // A Lyapunov challenge page's { onResult } (challenges/), bound while the builder is still up.
  var lyapunovChallenge = null;
  global.FractalGrid = {
    start: function (scene) {
      if (started && !booted) { restartInMap(scene); return; }
      if (started) { global.FractalGrid.setScene(scene); return; }
      started = true;
      boot(scene);
    },
    isStarted: function () { return started; },
    setScene: function () {},
    shareState: function () { return null; },
    applyShareView: function () {},
    renderStill: function () {},
    useFrictionUniform: function () {},
    setInvertYInput: function () {},
    setAdaptiveSubsteps: function () {},
    // Replaced by boot(); kept as no-ops if boot stops early, so the way back to the builder still works.
    defaultScale: function () { return 1; },
    setScale: function () {},
    resetView: function () {},
    renderNow: function () {},
    pausePlayback: function () {},
    metersPerPixel: function () { return 0; },
    lengthScaleLabel: function () { return ""; },
    toggleRelativePlot: function () {},
    setLyapunovChallenge: function (challenge) { lyapunovChallenge = challenge || null; },
  };

  // Starts the map over in a fresh page, for a tab whose first boot stopped early.
  function restartInMap(scene) {
    var fragment = null;
    try {
      var precision = document.getElementById("precision-select").value;
      fragment = global.ShareUrl.encode({
        page: global.ShareUrl.PAGE_MAP,
        scene: global.PhysicsCoords.toAuthoredJSON(scene),
        view: { precision: precision, volume: PhysicsSound.getVolume() },
      });
    } catch (err) {
      // Reloads where it is: the editor, with the scene it auto-saved.
    }
    if (fragment && global.AppShell && global.AppShell.reloadTo) global.AppShell.reloadTo(fragment);
    else global.location.reload();
  }

  // One Settings body (#shared-settings-body) is MOVED between the builder's panel
  // and the map's card (placeSettings). Until the map starts, the controls hold the state.
  var PERF_PRESETS = {
    low: { endStride: 1, antialias: true, reuse: true, maxDpr: 2, frameMs: 50, drawMs: 20, playbackMB: 96, gestureFirst: true, noTransitions: true, precision: "f32", dropShadow: false },
    high: { endStride: 1, antialias: true, reuse: true, maxDpr: 0, frameMs: 0, drawMs: 5, playbackMB: 256, gestureFirst: false, noTransitions: false, precision: "auto", dropShadow: true },
  };
  var perfDefaultPreset = global.LayoutMode && global.LayoutMode.isConstrained() ? "low" : "high";
  if (global.ShareUrl) global.ShareUrl.setOmittedPrecision(PERF_PRESETS[perfDefaultPreset].precision);
  // Each control at the Low preset or wherever it already sits below it. 0 for maxDpr and frameMs means uncapped.
  // After a crash, resolution also stops one level short and antialiasing goes off.
  function lowerPerfValues(cur) {
    var low = PERF_PRESETS.low;
    return {
      endStride: Math.max(cur.endStride, 2),
      antialias: false,
      reuse: low.reuse,
      maxDpr: cur.maxDpr === 0 ? low.maxDpr : Math.min(cur.maxDpr, low.maxDpr),
      frameMs: cur.frameMs === 0 ? low.frameMs : Math.max(cur.frameMs, low.frameMs),
      drawMs: Math.max(cur.drawMs, low.drawMs),
      playbackMB: Math.min(cur.playbackMB, low.playbackMB),
      gestureFirst: cur.gestureFirst || low.gestureFirst,
      noTransitions: cur.noTransitions || low.noTransitions,
      dropShadow: cur.dropShadow && low.dropShadow,
      precision: cur.precision, // left alone after a crash: the record has to say what was being compiled
    };
  }
  function samePerfValues(a, b) {
    return Object.keys(a).every(function (k) { return a[k] === b[k]; });
  }
  // Written by the context-loss handler for the reload that follows it; read once, at load.
  var PERF_LOWERED_KEY = "fractalGridPerfLowered";
  var CONTEXT_LOSS_KEY = "fractalGridContextLoss";
  // Settings > Performance > Drop shadow: the blur behind floating panels, redone every frame the map changes.
  function applyDropShadow(on) { document.documentElement.classList.toggle("drop-shadow-off", !on); }
  var PERF_LOWERED_MAX_STEPS = 300;

  var sharedSettings = (function () {
    function $(id) { return document.getElementById(id); }
    var body = $("shared-settings-body");
    var el = {
      preset: $("perf-preset-slider"), precision: $("precision-select"),
      resMin: $("resolution-min-slider"), resMax: $("resolution-max-slider"),
      resFill: $("resolution-range-fill"), resReadout: $("resolution-bounds-readout"),
      antialias: $("antialias-checkbox"), reuse: $("reuse-picture-checkbox"), gesture: $("perf-gesture-checkbox"),
      transitions: $("perf-transitions-checkbox"),
      dropShadow: $("perf-drop-shadow-checkbox"),
      dpr: $("perf-dpr-select"), frame: $("perf-frame-select"), draw: $("perf-draw-select"), memory: $("perf-playback-memory-select"),
      lineCount: $("inspect-line-sample-count-slider"), lineCountReadout: $("inspect-line-sample-count-readout"),
      volume: $("grid-sound-volume-slider"), volumeIcon: $("grid-sound-volume-icon"),
      resetAll: $("grid-btn-reset-all"),
    };
    var labels = Array.prototype.slice.call(document.querySelectorAll(".perf-preset-labels [data-preset]"));
    var STOPS = { low: 0, custom: 1, high: 2 };
    var NAMES = { low: "Low Performance Devices", custom: "Custom", high: "High Performance Devices" };
    var RES_MAX = { 1: "100", 2: "90" };

    function readPerf() {
      return {
        endStride: el.resMax.value === RES_MAX[2] ? 2 : 1,
        antialias: el.antialias.checked, maxDpr: Number(el.dpr.value), frameMs: Number(el.frame.value),
        drawMs: Number(el.draw.value), playbackMB: Number(el.memory.value), gestureFirst: el.gesture.checked,
        noTransitions: !el.transitions.checked,
        dropShadow: el.dropShadow.checked,
      };
    }
    function readPrecision(ladder) {
      var v = el.precision.value;
      return v === "auto" || ladder.indexOf(v) !== -1 ? v : "auto";
    }
    function writePreset(name) {
      var p = typeof name === "string" ? PERF_PRESETS[name] : name;
      el.resMin.value = "0";
      el.resMax.value = RES_MAX[p.endStride];
      el.antialias.checked = p.antialias;
      el.reuse.checked = p.reuse;
      el.gesture.checked = p.gestureFirst;
      el.transitions.checked = !p.noTransitions;
      el.precision.value = p.precision;
      el.dpr.value = String(p.maxDpr);
      el.frame.value = String(p.frameMs);
      if (!el.draw.disabled) el.draw.value = String(p.drawMs);
      el.memory.value = String(p.playbackMB);
      el.dropShadow.checked = p.dropShadow;
      applyDropShadow(p.dropShadow);
    }
    function presetNow() {
      var names = ["low", "high"];
      for (var i = 0; i < names.length; i++) {
        var p = PERF_PRESETS[names[i]];
        if (el.resMin.value === "0" && el.resMax.value === RES_MAX[p.endStride] && el.antialias.checked === p.antialias &&
            el.reuse.checked === p.reuse && el.gesture.checked === p.gestureFirst &&
            el.transitions.checked === !p.noTransitions && Number(el.dpr.value) === p.maxDpr &&
            Number(el.frame.value) === p.frameMs && Number(el.memory.value) === p.playbackMB &&
            el.dropShadow.checked === p.dropShadow &&
            (el.draw.disabled || Number(el.draw.value) === p.drawMs)) return names[i];
      }
      return "custom";
    }
    function syncPreset() {
      var preset = presetNow();
      el.preset.value = String(STOPS[preset]);
      el.preset.setAttribute("aria-valuetext", NAMES[preset]);
      labels.forEach(function (l) { l.classList.toggle("is-current", l.getAttribute("data-preset") === preset); });
    }
    function syncReadouts() {
      el.lineCountReadout.textContent = el.lineCount.value;
      el.resFill.style.left = el.resMin.value + "%";
      el.resFill.style.width = Math.max(0, Number(el.resMax.value) - Number(el.resMin.value)) + "%";
      el.resReadout.textContent = el.resMax.value === "100" ? "down to 1 sim/px" : el.resMax.value === "90" ? "down to 2px" : "set";
    }

    // Pre-map half: stands down once the map starts.
    function early(fn) { return function (e) { if (!started) fn(e); }; }
    el.preset.addEventListener("input", early(function () {
      var stop = Number(el.preset.value);
      if (stop === STOPS.low) writePreset("low"); else if (stop === STOPS.high) writePreset("high");
      syncReadouts();
    }));
    el.preset.addEventListener("change", early(syncPreset));
    el.preset.addEventListener("keydown", early(function (e) {
      var toward = { ArrowLeft: "low", ArrowDown: "low", Home: "low", ArrowRight: "high", ArrowUp: "high", End: "high" }[e.key];
      if (!toward) return;
      e.preventDefault();
      writePreset(toward); syncReadouts(); syncPreset();
    }));
    labels.forEach(function (l) {
      var name = l.getAttribute("data-preset");
      if (name !== "custom") l.addEventListener("click", early(function () { writePreset(name); syncReadouts(); syncPreset(); }));
    });
    body.addEventListener("input", early(function (e) {
      if (e.target === el.preset) return;
      if (Number(el.resMin.value) > Number(el.resMax.value)) {
        if (e.target === el.resMin) el.resMin.value = el.resMax.value; else el.resMax.value = el.resMin.value;
      }
      syncReadouts(); syncPreset();
    }));
    body.addEventListener("change", early(function (e) { if (e.target !== el.preset) syncPreset(); }));
    el.dropShadow.addEventListener("change", early(function () { applyDropShadow(el.dropShadow.checked); }));

    function volumeIcon(volume) {
      var muted = volume <= 0;
      el.volumeIcon.querySelector(".vol-arc-1").style.display = muted ? "none" : "inline";
      el.volumeIcon.querySelector(".vol-arc-2").style.display = (muted || volume <= 0.5) ? "none" : "inline";
      el.volumeIcon.querySelector(".vol-mute-x").style.display = muted ? "inline" : "none";
      el.volume.value = String(Math.round(volume * 100));
    }
    el.volume.addEventListener("input", function () { PhysicsSound.setVolume(Number(el.volume.value) / 100); });
    PhysicsSound.onVolumeChange(volumeIcon);
    volumeIcon(PhysicsSound.getVolume());
    el.resetAll.addEventListener("click", function () {
      global.AppMessage.prompt("Reset all settings? This resets Settings, dismissed tips and the intro animation, then reloads. Your scene and challenge progress are kept.",
        ["No", "Yes"], "Yes", function (answer) { if (answer === "Yes") resetAll(); });
    });
    // Settings are page state, so a reload in place resets them; a map address also carries precision and sound.
    function resetAll() {
      try {
        localStorage.removeItem("physicsAppDismissedTips");
        localStorage.removeItem(global.ColorBlind.STORE_KEY);
        localStorage.removeItem("showShortcuts");
      } catch (err) { /* nothing to clear */ }
      global.AdaptiveSubsteps.reset();
      if (global.AppShell) global.AppShell.replayIntro();
      try {
        global.sessionStorage.removeItem(PERF_LOWERED_KEY);
        global.sessionStorage.removeItem(CONTEXT_LOSS_KEY);
      } catch (err) { /* same */ }
      try {
        if (global.AppShell) global.AppShell.syncAddress();
        var state = global.ShareUrl.decode(global.location.hash);
        if (state && state.page === global.ShareUrl.PAGE_MAP) {
          // A challenge keeps the precision its start link pins.
          if (!(global.LayoutMode && global.LayoutMode.challengeKind())) state.view.precision = undefined;
          state.view.samplePrecision = undefined;
          state.view.volume = undefined;
          global.history.replaceState(global.history.state, "", "#" + global.ShareUrl.encode(state));
        }
      } catch (err) { /* reloads the address as it is */ }
      global.location.reload();
    }

    if (/Mac|iPhone|iPad|iPod/.test((global.navigator && (global.navigator.platform || global.navigator.userAgent)) || "")) el.draw.disabled = true;
    writePreset(perfDefaultPreset);
    var lowered = null;
    try {
      lowered = JSON.parse(global.sessionStorage.getItem(PERF_LOWERED_KEY));
      global.sessionStorage.removeItem(PERF_LOWERED_KEY);
    } catch (err) {
      // No storage: the reload comes up on the device default instead.
    }
    if (lowered && lowered.perf) {
      writePreset(lowered.perf);
      if (lowered.readout) $("perf-readout-checkbox").checked = true;
      // Deferred until transition.js, the last script, has picked the view the toast shows in.
      var shortenedText = "Simulation Duration shortened to " + PERF_LOWERED_MAX_STEPS + " steps to avoid crashing";
      var loweredText = !lowered.settings ? shortenedText
        : lowered.steps ? "Performance settings lowered and " + shortenedText : "Performance settings lowered to avoid crashing";
      if (lowered.settings || lowered.steps) document.addEventListener("DOMContentLoaded", function () { global.AppMessage.toast(loweredText); });
    }
    syncReadouts();
    syncPreset();

    function place(view) {
      var home = view === "grid" ? $("grid-settings-panel") : $("editor-settings-mount");
      if (home && body.parentNode !== home) home.appendChild(body);
    }
    place("editor");
    return { readPerf: readPerf, readPrecision: readPrecision, place: place };
  })();
  global.FractalGrid.placeSettings = sharedSettings.place;

  function boot(bootScene) {
  var DEFAULT_CENTER = { x: 0, y: 0 };
  // World span across the reference height on load; the readout calls this 1.00x.
  var DEFAULT_SCALE = 200 / 0.17;
  // The readout's 1e26x: deliberately past the four-word precision's ~1e24x limit.
  var MIN_SCALE = DEFAULT_SCALE / 1e26;
  var MAX_SCALE = 1e6;

  // Settings > Simulation Duration. A uniform: ES 3.00 allows a dynamic loop bound, no recompile.
  var DEFAULT_SIMULATION_STEPS = 500;
  var SIMULATION_STEPS_PER_NOTCH = 100;
  var simulationSteps = DEFAULT_SIMULATION_STEPS;

  var menuColumn = document.getElementById("grid-menu-column");
  var menuStack = document.getElementById("grid-menu-stack");
  var panelResizer = document.getElementById("panel-resizer");
  var canvasArea = document.getElementById("grid-canvas-area");
  var canvas = document.getElementById("grid-canvas");
  var emptyState = document.getElementById("empty-state");
  var statusEl = document.getElementById("grid-status");
  var zoomReadout = document.getElementById("zoom-readout");
  var btnResetView = document.getElementById("btn-reset-view");
  var resolutionMinSlider = document.getElementById("resolution-min-slider");
  var resolutionMaxSlider = document.getElementById("resolution-max-slider");
  var resolutionRangeFill = document.getElementById("resolution-range-fill");
  var resolutionBoundsReadout = document.getElementById("resolution-bounds-readout");
  var renderProgressRingCoarse = document.getElementById("render-progress-ring-coarse");
  var renderProgressRingAa = document.getElementById("render-progress-ring-aa");
  var renderProgressRingCoarseOpen = document.getElementById("render-progress-ring-coarse-open");
  var renderProgressRingAaOpen = document.getElementById("render-progress-ring-aa-open");
  var renderProgressLabel = document.getElementById("render-progress-label");
  var renderProgressGlyphs = Array.prototype.slice.call(document.querySelectorAll(".render-progress-glyph"));
  var renderProgressPrecisionGlyph = document.querySelector(".render-progress-precision-glyph");
  var renderProgressPrecisionText = document.getElementById("render-progress-precision-text");
  var colorZoomCheckbox = document.getElementById("color-zoom-checkbox");
  var colorZoomField = document.getElementById("color-zoom-field");
  var lowSaturationCheckbox = document.getElementById("low-saturation-checkbox");
  var lowSaturationField = document.getElementById("low-saturation-field");
  var displayModePanelBody = document.getElementById("grid-display-mode-list");
  var btnInspectPoint = document.getElementById("btn-inspect-point");
  var btnInspectLine = document.getElementById("btn-inspect-line");
  var btnInspectContour = document.getElementById("btn-inspect-contour");
  var btnInspectGrid = document.getElementById("btn-inspect-grid");
  var btnInspectClearAll = document.getElementById("btn-inspect-clear-all");
  var btnMovieInspect = document.getElementById("movie-inspect");
  var btnSuperlativeLargest = document.getElementById("btn-superlative-largest");
  var btnSuperlativeSmallest = document.getElementById("btn-superlative-smallest");
  var btnSuperlativeEdge = document.getElementById("btn-superlative-edge");
  var btnSuperlativeRarest = document.getElementById("btn-superlative-rarest");
  var inspectMenuEl = document.getElementById("menu-inspect");
  var inspectListEl = document.getElementById("inspect-list");
  var inspectPreviewSvg = document.getElementById("inspect-preview");
  var inspectToastEl = document.getElementById("inspect-toast");
  var separationDetails = document.getElementById("separation-details");
  var separationCanvas = document.getElementById("separation-canvas");
  var separationLambda = document.getElementById("separation-lambda");
  var separationPlayhead = document.getElementById("separation-playhead");
  var separationLambdaValue = document.getElementById("separation-lambda-value");
  var lyapunovMode = !!global.LayoutMode && global.LayoutMode.challengeKind() === "lyap";
  var statsPanelBodyEl = document.getElementById("grid-stats-panel-body");
  var stepsSlider = document.getElementById("steps-slider");
  var stepsReadout = document.getElementById("steps-readout");
  var precisionReadout = document.getElementById("precision-readout");
  var precisionSelect = document.getElementById("precision-select");
  var reusePictureCheckbox = document.getElementById("reuse-picture-checkbox");
  var inspectLineSampleCountSlider = document.getElementById("inspect-line-sample-count-slider");
  var inspectLineSampleCountReadout = document.getElementById("inspect-line-sample-count-readout");
  var inspectGridSizeField = document.getElementById("inspect-grid-size-field");
  var inspectGridSizeSlider = document.getElementById("inspect-grid-size-slider");
  var inspectGridSizeReadout = document.getElementById("inspect-grid-size-readout");
  var gridPlayPauseBtn = document.getElementById("grid-play-pause");
  var evolutionInspectCheckbox = document.getElementById("evolution-inspect-checkbox");
  var gridTimelineSection = document.getElementById("grid-timeline-section");
  var gridRestartBtn = document.getElementById("grid-restart");
  var gridTimelineSlider = document.getElementById("grid-timeline-slider");
  var gridTimelineReadout = document.getElementById("grid-timeline-readout");
  var gridSpeedBtn = document.getElementById("grid-speed-btn");
  var gridSpeedPopup = document.getElementById("grid-speed-popup");
  var gridSpeedSlider = document.getElementById("grid-speed-slider");
  var gridSpeedValueEl = document.getElementById("grid-speed-value");
  var hoverMuteBtn = document.getElementById("hover-mute");
  var gridSoundVolumeSlider = document.getElementById("grid-sound-volume-slider");
  var gridSoundVolumeIcon = document.getElementById("grid-sound-volume-icon");

  function setStatus(ok, message) {
    statusEl.textContent = message;
    statusEl.className = ok ? "status-ok" : "status-error";
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  // Paths, not glyphs: U+23F8 has an emoji form on some phones.
  var PLAY_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a.6.6 0 0 0 .92.5l10.55-6.86a.6.6 0 0 0 0-1L8.92 4.64a.6.6 0 0 0-.92.5z"></path></svg>';
  var PAUSE_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect></svg>';
  function setPlayPauseIcon(button, playing) {
    var want = playing ? "pause" : "play";
    if (button.getAttribute("data-icon") === want) return;
    button.setAttribute("data-icon", want);
    button.innerHTML = playing ? PAUSE_ICON_SVG : PLAY_ICON_SVG;
  }

  // ---- Performance settings: the values ----
  // Settings > Performance Settings; a three-stop slider sets them all. The device
  // only picks the STARTING preset. endStride: where refinement stops (1 = a sim per
  // pixel). maxDpr 0: no cap. frameMs 0: one refresh. gestureFirst: move the old
  // picture during a drag instead of redrawing. Read from the controls.
  var perf = sharedSettings.readPerf();

  var perfStats = {
    gpuMs: 0,              // last GPU-timed frame, where there are timer queries
    workFrameMs: 0,        // smoothed interval between frames that did work
    workFrameMaxMs: 0,     // ...and the longest, since the run began
    drawsThisFrame: 0, drawsLastFrame: 0,
    sliceStepMs: 0,        // what calibrateSliceSteps measured a step at
    calibrationMs: 0,      // page time spent in calibrations, this scene
    builds: 0, buildMs: 0, lastBuildMs: 0,
    run: null,             // the refinement run in progress or last finished
    presentOnlyAt: -1e9,   // when a frame last only moved the picture (see "Gestures first")
    busyWaits: 0,          // frames that sat out because the GPU had not finished the last one
  };

  // ---- Context-loss forensics ----
  // The last GPU-heavy thing this page asked for, main-thread stalls, visibility and battery, all
  // for the record taken when the context goes. The record outlives the reload (sessionStorage).
  var gpuActivity = { what: "idle", at: 0 };
  function noteGpuActivity(what) { gpuActivity.what = what; gpuActivity.at = performance.now(); }
  var programSizes = {}; // label -> fragment source length, for the record
  var CONTEXT_LOSS_LOG_KEY = "fractalGridContextLosses";
  var contextLossLog = (function () {
    try { return JSON.parse(global.sessionStorage.getItem(CONTEXT_LOSS_LOG_KEY)) || []; } catch (err) { return []; }
  })();
  function saveContextLossLog() {
    try { global.sessionStorage.setItem(CONTEXT_LOSS_LOG_KEY, JSON.stringify(contextLossLog)); } catch (err) { /* no storage: the readout still has it */ }
  }
  var debugLogEl = document.getElementById("grid-debug-log");
  var debugCopyBtn = document.getElementById("grid-debug-copy");
  function showDebugLog(text) {
    if (!debugLogEl) return;
    debugLogEl.textContent = text;
    debugLogEl.hidden = false;
    debugCopyBtn.hidden = false;
  }
  // Report, live readout when there is one, and the raw records: pasteable from a phone.
  function debugCopyText() {
    var readout = "";
    try { readout = perfReadoutText(performance.now()); } catch (err) { /* no context: the report is all there is */ }
    return contextLossReportText() + (readout ? "\n\nreadout\n" + readout : "") + "\n\nrecords\n" + JSON.stringify(contextLossLog, null, 1);
  }
  function copyDebugText() {
    var text = debugCopyText();
    function done(ok) {
      debugCopyBtn.textContent = ok ? "Copied" : "Copy failed";
      setTimeout(function () { debugCopyBtn.textContent = "Copy stats"; }, 1500);
    }
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed"; ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      done(ok);
    }
    if (global.navigator.clipboard && global.navigator.clipboard.writeText) {
      // A write can hang on a permission prompt; the old command still works while the tap's activation lasts.
      var settled = false;
      function once(fn) { return function () { if (!settled) { settled = true; fn(); } }; }
      setTimeout(once(fallback), 800);
      global.navigator.clipboard.writeText(text).then(once(function () { done(true); }), once(fallback));
    } else fallback();
  }
  debugCopyBtn.addEventListener("click", copyDebugText);
  // The map's gesture handlers must not see a tap on these, and a long press on the log should select text.
  [debugCopyBtn, debugLogEl].forEach(function (el) {
    ["pointerdown", "touchstart", "mousedown", "wheel"].forEach(function (type) {
      el.addEventListener(type, function (e) { e.stopPropagation(); });
    });
  });

  // Losses closer together than this are the same trouble, not a new one.
  var CONTEXT_LOSS_WINDOW_MS = 90 * 1000;
  var CONTEXT_LOSS_MAX_AUTO_RELOADS = 2;
  function readContextLossRecord() {
    try {
      var rec = JSON.parse(global.sessionStorage.getItem(CONTEXT_LOSS_KEY));
      if (rec && typeof rec.t === "number" && typeof rec.n === "number") return rec;
    } catch (err) {
      // Unreadable or unreachable storage: no history, which is the safe read.
    }
    return { t: 0, n: 0 };
  }
  function noteContextLoss() {
    var rec = readContextLossRecord();
    var now = Date.now();
    rec = { t: now, n: now - rec.t < CONTEXT_LOSS_WINDOW_MS ? rec.n + 1 : 1 };
    try { global.sessionStorage.setItem(CONTEXT_LOSS_KEY, JSON.stringify(rec)); } catch (err) { /* see above */ }
    return rec;
  }

  // Main-thread stalls (a blocking compile or readback shows here), Chrome only.
  var longTask = { longestMs: 0, lastMs: 0, lastAt: 0 };
  try {
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (t) {
        longTask.lastMs = t.duration; longTask.lastAt = t.startTime + t.duration;
        if (t.duration > longTask.longestMs) longTask.longestMs = t.duration;
      });
    }).observe({ entryTypes: ["longtask"] });
  } catch (err) { /* not supported */ }
  var visibleSince = document.hidden ? 0 : performance.now();
  document.addEventListener("visibilitychange", function () { visibleSince = document.hidden ? 0 : performance.now(); });
  var battery = null;
  if (global.navigator.getBattery) {
    global.navigator.getBattery().then(function (b) {
      battery = b;
    }).catch(function () { battery = null; });
  }

  function msText(ms) { return ms >= 9950 ? Math.round(ms / 1000) + "s" : (ms / 1000).toFixed(ms < 995 ? 2 : 1) + "s"; }
  // The lines the readout and the fallback log both print for one record.
  function describeContextLoss(loss, count) {
    var lines = [];
    if (loss.kind === "creation") {
      lines.push("no ctx " + msText(Date.now() - loss.t) + " ago \u00b7 \"" + (loss.reason || "no reason given") + "\"" +
        (loss.sinceLossMs >= 0 ? " \u00b7 " + msText(loss.sinceLossMs) + " after the loss" : ""));
      return lines;
    }
    lines.push("lost   " + msText(Date.now() - loss.t) + " ago \u00b7 \"" + (loss.reason || "no reason given") + "\"" +
      " \u00b7 loss " + loss.n + (count > 1 ? " (" + count + " logged)" : "") +
      " \u00b7 hidden " + (loss.hidden ? "yes" : "no") + " \u00b7 lowered " + (loss.lowered ? "yes" : "no") +
      (loss.restoredAfterMs > 0 ? " \u00b7 restored after " + msText(loss.restoredAfterMs) : " \u00b7 never restored"));
    lines.push("       doing " + loss.doing + (loss.doingAgoMs >= 0 ? " (" + loss.doingAgoMs + "ms before)" : "") +
      " \u00b7 last frame " + (loss.lastFrameAgoMs >= 0 ? loss.lastFrameAgoMs + "ms before" : "never"));
    lines.push("       prec " + loss.precisionMode + " \u2192 " + loss.effective + " (wanted " + loss.wanted + ")" +
      " \u00b7 pass " + loss.passStatus + " \u00b7 sliced " + loss.slicedStatus + (loss.sliceSteps ? " " + loss.sliceSteps + "/draw" : "") +
      " \u00b7 " + loss.buildsInFlight + " building");
    lines.push("       " + loss.steps + " steps \u00b7 zoom " + formatZoom(loss.zoom) + " \u00b7 " + loss.canvas + " \u00b7 draw \u2264" + loss.drawMs + "ms \u00b7 frame " +
      (loss.frameMs > 0 ? loss.frameMs + "ms" : "1 refresh") + (loss.gpuMs > 0 ? " \u00b7 gpu " + loss.gpuMs.toFixed(1) + "ms" : "") +
      " \u00b7 max work " + Math.round(loss.workFrameMaxMs) + "ms");
    lines.push("       build last " + Math.round(loss.lastBuildMs) + "ms" + (loss.sliceStepMs > 0 ? " \u00b7 slice step " + loss.sliceStepMs.toFixed(4) + "ms" : "") +
      " \u00b7 long task max " + Math.round(loss.longestTaskMs) + "ms" +
      (loss.lastTaskMs > 0 ? ", last " + Math.round(loss.lastTaskMs) + "ms " + Math.round(loss.lastTaskAgoMs) + "ms before" : ""));
    lines.push("       up " + msText(loss.sinceLoadMs) + " \u00b7 visible " + (loss.visibleForMs >= 0 ? msText(loss.visibleForMs) : "no") +
      (loss.heapMB ? " \u00b7 heap " + loss.heapMB + "MB" : "") + (loss.deviceMemoryGB ? " \u00b7 device " + loss.deviceMemoryGB + "GB" : "") +
      " \u00b7 " + loss.cores + " cores" + (loss.battery ? " \u00b7 battery " + loss.battery : ""));
    if (loss.sizes) lines.push("       sizes " + loss.sizes);
    return lines;
  }
  function contextLossReportText() {
    var lines = ["gpu    " + (gpuRendererName || "?"), "ua     " + global.navigator.userAgent];
    contextLossLog.forEach(function (loss) { lines = lines.concat(describeContextLoss(loss, 1)); });
    if (!contextLossLog.length) lines.push("no context loss recorded this session");
    return lines.join("\n");
  }

  // Canvas pixels per CSS pixel, capped by perf.maxDpr; not window.devicePixelRatio.
  function gridDpr() {
    var dpr = window.devicePixelRatio || 1;
    return perf.maxDpr > 0 ? Math.min(dpr, perf.maxDpr) : dpr;
  }

  // ---- The menus ----
  // One accordion per side; "movie" is a group of one so the Movie card stays open beside Map Evolution.
  var menuGroups = { left: [], right: [], movie: [] };
  var onDockedMenuChange = null;
  function makeMenu(itemId, toggleId, side, onChange) {
    var item = document.getElementById(itemId);
    var toggle = document.getElementById(toggleId);
    var card = item.querySelector(".menu-card");
    var header = card.querySelector(".menu-card-header");
    var group = menuGroups[side];
    var open = false;
    function set(next) {
      next = !!next;
      if (next === open) return;
      open = next;
      if (open) {
        group.forEach(function (other) {
          if (other === api || !other.isOpen()) return;
          if (other.docked !== api.docked) return;
          other.set(false);
        });
        if (api.docked) {
          Object.keys(menuGroups).forEach(function (side) {
            menuGroups[side].forEach(function (other) {
              if (other !== api && other.docked && other.isOpen()) other.set(false);
            });
          });
        }
      }
      item.classList.toggle("is-open", open);
      card.hidden = !open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      menuColumn.classList.toggle("has-open-menu",
        !!document.querySelector("#grid-menu-stack .menu-item.is-open"));
      if (onDockedMenuChange) onDockedMenuChange(api);
      AppTips.follow();
      if (onChange) onChange(open);
    }
    toggle.addEventListener("click", function () { set(!open); });
    header.addEventListener("click", function () { set(false); });
    var api = {
      isOpen: function () { return open; },
      set: set,
      anchor: function () { return open ? card : toggle; },
      item: item,
      toggle: toggle,
      card: card,
      docked: false,
    };
    group.push(api);
    return api;
  }

  // Closing Settings under the Advanced Mode tip starts its wait over.
  var settingsMenu = makeMenu("menu-settings", "grid-btn-settings", "right",
    function (open) { if (!open) AppTips.drop("advanced-mode"); });

  // Collapsing Inspect stops the preview (it has sound) and disarms Line/Contour, but keeps inspectedGroups so
  // reopening restores them. With the map following locked points the preview plays on, muted, for Map Evolution.
  var inspectMenu = makeMenu("menu-inspect", "grid-btn-inspect", "left",
    function (open) {
      if (open) {
        if (inspectedGroups.length > 0) beginInspectOnlySession();
        else showHoverEmpty();
      } else {
        if (!(mapFollowsInspect() && inspectedGroups.length > 0)) showHoverEmpty();
        disarmInspect();
      }
      updateInspectMarkers();
    });
  function setInspectOpen(open) {
    inspectMenu.set(open);
  }

  var statsMenu = makeMenu("menu-stats", "grid-btn-stats", "left",
    function (open) {
      setStatsPanelOpen(open);
    });

  var displayMenu = makeMenu("menu-display", "grid-btn-display", "left");

  // Open with Playback with Inspect tab on, the map follows the Inspect preview's step (followInspection); shut, it is frozen at the end.
  var playbackMenu = makeMenu("menu-playback", "grid-btn-playback", "right",
    function (open) {
      if (open) {
        pauseTimeline();
        mapLinked = false;
        followPreviewIfOn();
      } else {
        freezeMapAtEnd();
      }
      // In the phone dock only one card is open, so the card itself is the Playback switch.
      if (dockActive && evolutionInspectCheckbox.checked !== open) setPlaybackSwitch(open);
      refreshHoverPreview();
    });

  var renderProgressMenu = makeMenu("menu-render-progress", "grid-btn-render-progress", "left");
  // The Output property's exact range: a non-anchored body's x/y is wrapped into
  // [0, frame) by the engine; angle uses mod(angle, TAU), the current facing.
  var TAU = Math.PI * 2;
  function outputRangeMax(sceneForRange, property) {
    if (property === "x") return sceneForRange.frameWidth;
    if (property === "y") return sceneForRange.frameHeight;
    if (property === "distance") return PhysicsEngine.outputDistanceMax(sceneForRange);
    // Lifespan can equal its max, so it clamps rather than mod()s.
    if (property === "lifespan") return simulationSteps;
    return TAU;
  }

  // Errors that leave the map unusable: say so, then go back to the builder.
  function mapUnusable(message) {
    global.AppMessage.alert(message, function () {
      if (global.AppShell && global.AppShell.currentView() === "grid") global.AppShell.goToEditor();
    });
  }

  function showEmptyState(message) {
    canvas.hidden = true;
    emptyState.hidden = false;
    if (message) emptyState.querySelector("p").textContent = message;
  }

  // Substeps come from the Settings choice, never from the scene handed over.
  function showAdaptiveSubstepsSetting(scene) {
    scene.adaptiveSubsteps = global.AdaptiveSubsteps.get();
    global.AdaptiveSubsteps.showFor(scene);
  }
  function showSmoothSpringsSetting(scene) {
    document.getElementById("smooth-springs-checkbox").checked = !scene.hookeSprings;
    document.getElementById("smooth-springs-field").hidden = !PhysicsEngine.sceneSprings(scene).length;
  }

  var raw = bootScene ? JSON.stringify(bootScene) : null;
  var scene = null;
  // Friction as GLSL uniforms (useFrictionUniform); stillFriction is a still's fraction, null for the scene's.
  var frictionUniform = false;
  var stillFriction = null;
  if (raw) {
    try {
      scene = JSON.parse(raw);
      if (!scene || typeof scene !== "object") throw new Error("not an object");
      if (!Array.isArray(scene.bodies) || !Array.isArray(scene.hinges)) throw new Error("missing bodies/hinges");
      var outputProblem = PhysicsEngine.outputMappingError(scene.output, scene.bodies.length);
      if (outputProblem) throw new Error(outputProblem);
      document.getElementById("invert-y-input-checkbox").checked = !!scene.invertYInput;
      showAdaptiveSubstepsSetting(scene);
      showSmoothSpringsSetting(scene);
    } catch (err) {
      showEmptyState("The scene couldn't be read (" + (err.message || err) + "). Go back and send it again.");
      mapUnusable("Cannot load the given pattern: " + (err.message || err));
      scene = null;
    }
  }

  if (!scene) {
    if (!raw) {
      setStatus(true, "No scene");
      showEmptyState();
    }
    return;
  }

  function adoptSceneDuration() {
    simulationSteps = scene.simulationSteps;
    syncStepsUI();
  }
  adoptSceneDuration();

  // ---- Shader assembly: view -> world (X, Y) -> offset + cascade -> step loop -> Output -> color ----

  // FTLE weighs a velocity difference as the distance it covers in this long.
  var FTLE_VELOCITY_SECONDS = 1;

  // precision: "f32" or "df" (same physics end to end, see physics-df.js and
  // pickPrecision). variant: "standard", "derived" or "ftle", see compileScenePieces' end.
  function buildFragmentShader(sceneToCompile, precision, variant) {
    var pieces = compileScenePieces(sceneToCompile, precision);
    if (variant === "ftle") return pieces.ftleSource();
    return variant === "derived" ? pieces.derivedSource : pieces.gridSource;
  }

  // Trick Shot (challenges/): the events a pixel's Output body must start with to be in the goal region,
  // from the page's ?goal= (layout-mode.js), as { body, warp } (warp: in through that portal, else a
  // bounce off that body). Null unless the scene can play it.
  function challengeGoalOrder(sceneToCompile, outputBodies) {
    var tokens = global.LayoutMode && global.LayoutMode.challengeGoal();
    if (!tokens || outputBodies.length !== 1) return null;
    var portals = PhysicsEngine.portalPair(sceneToCompile.bodies) || [];
    var order = tokens.map(function (t) { return { body: Number(t.replace("w", "")), warp: t.charAt(0) === "w" }; });
    for (var i = 0; i < order.length; i++) {
      var e = order[i];
      if (e.warp ? portals.indexOf(e.body) === -1
        : !(e.body >= 0 && e.body < sceneToCompile.bodies.length) || e.body === outputBodies[0] || !PhysicsEngine.collisionsEnabled(sceneToCompile)) return null;
    }
    return order;
  }
  // A warp's code in goalWant: past any body index.
  var GOAL_WARP_CODE = 64;
  function goalCode(e) { return e.warp ? GOAL_WARP_CODE + e.body : e.body; }
  function goalDeclarationLines(order) {
    var lines = ["const float GOAL_LENGTH = " + PhysicsGPU.fnum(order.length) + ";", "int goalWant(int i) {"];
    order.forEach(function (e, i) { lines.push("  if (i == " + i + ") return " + goalCode(e) + ";"); });
    lines.push("  return -1;", "}");
    return lines;
  }
  // Per step: a partner touched now and not last step is a bounce, then a pass through a portal; each
  // must be the next one wanted. Events the order never names are ignored. goalNext counts the matches,
  // -1 once the order is broken; goalMask is last step's partners as bits.
  function goalStepLines(order) {
    var bounces = [], warps = [];
    order.forEach(function (e) {
      var list = e.warp ? warps : bounces;
      if (list.indexOf(e.body) === -1) list.push(e.body);
    });
    bounces.sort(function (a, b) { return a - b; });
    var lines = ["    {"];
    function match(test, e) {
      lines.push("      if (" + test + " && goalNext >= 0.0 && goalNext < GOAL_LENGTH) " +
        "goalNext = goalWant(int(goalNext)) == " + goalCode(e) + " ? goalNext + 1.0 : -1.0;");
    }
    if (bounces.length) {
      lines.push("      int goalHits = 0;");
      bounces.forEach(function (k) { lines.push("      if (g_touch" + k + ") goalHits |= " + (1 << k) + ";"); });
      lines.push("      int goalNew = goalHits & ~int(goalMask);", "      goalMask = float(goalHits);");
      bounces.forEach(function (k) { match("(goalNew & " + (1 << k) + ") != 0", { body: k, warp: false }); });
    }
    warps.forEach(function (k) { match("g_warp && g_warpFrom == " + k, { body: k, warp: true }); });
    lines.push("    }");
    return lines;
  }

  // Closest Basin's colors for every Color Blind Support mode (u_colorBlind picks the row), then the Low Saturation row; gray with no basins.
  function basinColorLines(basins) {
    var count = Math.max(basins.length, 1), colors = [];
    ColorBlind.modes.concat("low").forEach(function (m) {
      for (var k = 0; k < count; k++) {
        var rgb = !basins[k] ? [0.5, 0.5, 0.5] : m === "low" ? ColorBlind.basinRgb(basins[k].color, "off", true) : ColorBlind.basinRgb(basins[k].color, m);
        colors.push("vec3(" + rgb.map(function (v) { return v.toFixed(6); }).join(", ") + ")");
      }
    });
    return [
      "const int BASIN_COUNT = " + count + ";",
      "const vec3 BASIN_COLORS[" + colors.length + "] = vec3[" + colors.length + "](" + colors.join(", ") + ");",
      "vec3 basinColor(float t) {",
      "  int k = clamp(int(t * float(BASIN_COUNT)), 0, BASIN_COUNT - 1);",
      "  int row = u_colorBlind == 0 && u_lowSaturation ? " + ColorBlind.modes.length + " : u_colorBlind;",
      "  return BASIN_COLORS[row * BASIN_COUNT + k];",
      "}",
      "",
    ];
  }

  function compileScenePieces(sceneToCompile, precision) {
    // "df" means any multi-float precision (two, three or four words).
    var df = PhysicsDF.isExtended(precision);
    var B = PhysicsGridCodegen.backendFor(precision);
    var initial = PhysicsGridCodegen.generateGridInitialStateGLSL(sceneToCompile, precision);
    // "x" | "y" | "angle" | "distance" | "lifespan" | "bounces" | "warps" | "totalRotation"
    var outProp = sceneToCompile.output.property;
    var isLifespan = outProp === "lifespan";
    var isDistance = outProp === "distance";
    var outputBodies = PhysicsEngine.outputBodyIndices(sceneToCompile.output);
    var isBounces = outProp === "bounces";
    var isWarps = outProp === "warps";
    var isTotalRotation = outProp === "totalRotation";
    // Closest Basin: the nearest basin's index, colored by the basin itself.
    var isBasin = outProp === "basin";
    var basins = PhysicsEngine.sceneBasins(sceneToCompile);
    var basinCount = Math.max(basins.length, 1);
    var isCount = isBounces || isWarps;
    var isRunTally = isLifespan || isCount;
    // Only a scene with both portals placed can warp.
    var hasPortals = !!PhysicsEngine.portalPair(sceneToCompile.bodies);
    var goalOrder = challengeGoalOrder(sceneToCompile, outputBodies);
    var goalLines = goalOrder ? goalDeclarationLines(goalOrder) : [];
    var goalWarps = !!goalOrder && goalOrder.some(function (e) { return e.warp; });
    var isInfinitePosition = sceneToCompile.edgeMode === "infinite" && (outProp === "x" || outProp === "y" || isDistance);
    // Sticky Edges stop a run with the center on an edge at most: the frame's two ends stay apart.
    var isStickyPosition = PhysicsEngine.edgeModeOf(sceneToCompile) === "sticky" && (outProp === "x" || outProp === "y");
    var rangeMax = outputRangeMax(sceneToCompile, outProp);
    // Circular outputs use the full 360; capped ranges stop at 300 so the ends differ.
    var isCircularOutput = outProp === "angle" || ((outProp === "x" || outProp === "y") && sceneToCompile.edgeMode === "wrap");
    var sceneColorEnds = PhysicsEngine.outputColorEnds(sceneToCompile);
    var hueRangeMax = isCircularOutput ? 360 : 300;
    // Read bodyN (the loop mutates it) at the pass's precision: folding in float32 first wastes the df budget.
    function emitBodyValue(name, bodyIdx, prop) {
      return "  " + B.scalar + " " + name + " = " + (df ? "dbody" : "body") + bodyIdx + "." + prop + ";";
    }

    var outputLines;
    if (isLifespan) {
      outputLines = ["  outputValue = lifespanValue;"];
    } else if (isBounces) {
      outputLines = ["  outputValue = bounceCount;"];
    } else if (isWarps) {
      outputLines = ["  outputValue = warpCount;"];
    } else if (isTotalRotation) {
      outputLines = [emitBodyValue("outAngle", outputBodies[0], "angle"), "  outputValue = " + B.sub("outAngle", "rotationBase") + ";"];
    } else if (isBasin) {
      // Twin of PhysicsEngine.closestBasin, compared at the pass's precision.
      outputLines = [emitBodyValue("outBasinX", outputBodies[0], "x"), emitBodyValue("outBasinY", outputBodies[0], "y"),
        "  " + B.scalar + " basinBest = " + B.zero + ";"];
      var basinWrap = PhysicsEngine.edgeModeOf(sceneToCompile) === "wrap";
      basins.forEach(function (b, k) {
        outputLines.push("  {",
          "    " + B.scalar + " basinDx = " + B.sub("outBasinX", B.lit(b.x)) + ";",
          "    " + B.scalar + " basinDy = " + B.sub("outBasinY", B.lit(b.y)) + ";");
        if (basinWrap) {
          var bw = PhysicsGPU.fnum(sceneToCompile.frameWidth), bh = PhysicsGPU.fnum(sceneToCompile.frameHeight);
          outputLines.push("    basinDx = " + B.sub("basinDx", B.mul(B.lit(sceneToCompile.frameWidth), B.fromFloat("floor(" + B.toFloat("basinDx") + " / " + bw + " + 0.5)"))) + ";");
          outputLines.push("    basinDy = " + B.sub("basinDy", B.mul(B.lit(sceneToCompile.frameHeight), B.fromFloat("floor(" + B.toFloat("basinDy") + " / " + bh + " + 0.5)"))) + ";");
        }
        outputLines.push("    " + B.scalar + " basinD = " + B.add(B.mul("basinDx", "basinDx"), B.mul("basinDy", "basinDy")) + ";",
          k === 0 ? "    basinBest = basinD;" : "    if (" + B.less("basinD", "basinBest") + ") { basinBest = basinD; outputValue = " + PhysicsGPU.fnum(k) + "; }",
          "  }");
      });
    } else if (isDistance) {
      // Twin of shortestSeparation, at the pass's precision: derived modes difference it.
      outputLines = [
        emitBodyValue("outAx", outputBodies[0], "x"), emitBodyValue("outAy", outputBodies[0], "y"),
        emitBodyValue("outBx", outputBodies[1], "x"), emitBodyValue("outBy", outputBodies[1], "y"),
      ];
      outputLines.push("  " + B.scalar + " outDx = " + B.sub("outBx", "outAx") + ";");
      outputLines.push("  " + B.scalar + " outDy = " + B.sub("outBy", "outAy") + ";");
      if (PhysicsEngine.wrapsAtEdges(sceneToCompile)) {
        // floor(x + 0.5), not round(): GLSL rounds ties to even, JS upward.
        var fw = PhysicsGPU.fnum(sceneToCompile.frameWidth), fh = PhysicsGPU.fnum(sceneToCompile.frameHeight);
        outputLines.push("  outDx = " + B.sub("outDx", B.mul(B.lit(sceneToCompile.frameWidth), B.fromFloat("floor(" + B.toFloat("outDx") + " / " + fw + " + 0.5)"))) + ";");
        outputLines.push("  outDy = " + B.sub("outDy", B.mul(B.lit(sceneToCompile.frameHeight), B.fromFloat("floor(" + B.toFloat("outDy") + " / " + fh + " + 0.5)"))) + ";");
      }
      outputLines.push("  outputValue = " + (df ? "dv2Length(dv2(outDx, outDy))" : "length(vec2(outDx, outDy))") + ";");
    } else if (outputBodies.length === 2) {
      outputLines = [emitBodyValue("outA", outputBodies[0], outProp), emitBodyValue("outB", outputBodies[1], outProp)];
      outputLines.push("  outputValue = " + B.mul(B.add("outA", "outB"), B.lit(0.5)) + ";");
    } else {
      outputLines = [emitBodyValue("outOne", outputBodies[0], outProp), "  outputValue = outOne;"];
    }
    var frame = PhysicsEngine.wrapsAtEdges(sceneToCompile)
      ? { width: sceneToCompile.frameWidth, height: sceneToCompile.frameHeight } : undefined;
    var stepOnceSource = PhysicsGPU.generateStepOnceGLSL(initial.n, initial.consts, initial.pairs, initial.hingeAnchors, frame, precision, sceneToCompile.mutualGravity, PhysicsEngine.collisionsEnabled(sceneToCompile), initial.springs,
      { contactBody: isBounces ? sceneToCompile.output.body : null, touchBody: goalOrder ? outputBodies[0] : null,
        warpBody: (isWarps || isTotalRotation || goalWarps) && hasPortals ? outputBodies[0] : null, warpFrom: goalWarps,
        adaptiveSubsteps: PhysicsEngine.adaptiveSubstepsOn(sceneToCompile), friction: frictionUniform || PhysicsEngine.frictionRate(sceneToCompile) > 0 });
    var stepOnceCall = "stepOnce(" + PhysicsGPU.stepOnceCallArgs(initial.n, initial.hingeAnchors, precision, initial.springs) + ");";

    // "Stop on wrap": each pixel freezes the first step ANY watched body would cross
    // a frame edge. The discrete step index alone puts a spurious jump wherever
    // starting conditions cross a step boundary, so the exact sub-step instant is
    // solved and every property interpolated to it along that step.
    var watchedIndices = PhysicsHingeGeometry.wrapWatchedBodyIndices(sceneToCompile);
    var outputIndices = isRunTally ? [] : outputBodies;
    var bounceInitLines = isBounces ? ["  float bounceCount = 0.0;", "  bool bounceTouching = false;"] : [];
    var bounceStepLines = isBounces ? [
      "    bool bounceNow = g_contact" + sceneToCompile.output.body + ";",
      "    if (bounceNow && !bounceTouching) bounceCount += 1.0;",
      "    bounceTouching = bounceNow;",
    ] : [];
    if (isWarps) {
      bounceInitLines.push("  float warpCount = 0.0;");
      if (hasPortals) bounceStepLines.push("    if (g_warp) warpCount += 1.0;");
    }
    // Rotation is the angle less its start and every warp's turn.
    if (isTotalRotation) {
      bounceInitLines.push("  " + B.scalar + " rotationBase = " + (df ? "dbody" : "body") + outputBodies[0] + ".angle;");
      if (hasPortals) bounceStepLines.push("    if (g_warp) rotationBase = " + B.add("rotationBase", "g_warpTurn") + ";");
    }
    if (goalOrder) {
      bounceInitLines.push("  float goalNext = 0.0;", "  float goalMask = 0.0;");
      bounceStepLines = bounceStepLines.concat(goalStepLines(goalOrder));
    }
    var trackedIndices = watchedIndices.slice();
    outputIndices.forEach(function (idx) {
      if (trackedIndices.indexOf(idx) === -1) trackedIndices.push(idx);
    });
    // ---- The step loop, shared by the grid program and playback's step pass ----
    // loop.bound: steps THIS draw runs; stepIndex: step number from the start of
    // the whole run; budget: lifespan of a pixel that never stops.
    var isStickyLoop = sceneToCompile.edgeMode === "sticky" && frame && watchedIndices.length > 0;
    function stepLoop(loop) {
      var declarations = [];
      var lines = [];
      if (isStickyLoop) {
        var fullW = PhysicsGPU.fnum(frame.width), fullH = PhysicsGPU.fnum(frame.height);
        var bodyVar = df ? "dbody" : "body";
        trackedIndices.forEach(function (idx) {
          declarations.push("  " + B.scalar + " frozenX" + idx + " = " + bodyVar + idx + ".x;");
          declarations.push("  " + B.scalar + " frozenY" + idx + " = " + bodyVar + idx + ".y;");
          declarations.push("  " + B.scalar + " frozenAngle" + idx + " = " + bodyVar + idx + ".angle;");
        });
        declarations.push("  bool wrapStopped = false;");
        declarations.push("  float lifespanValue = " + loop.budget + ";");
        bounceInitLines.forEach(function (l) { declarations.push(l); });
        // A pixel resumed already stopped must skip the loop: on Apple GPUs, leaving it on the first
        // test while others in its SIMD group run on corrupts the whole group.
        lines.push("  if (!wrapStopped) {");
        lines.push("  for (int i = 0; i < " + loop.bound + "; i++) {");
        lines.push("    " + stepOnceCall);
        bounceStepLines.forEach(function (l) { lines.push(l); });
        // bestFrac: how far into this step the first crossing came, 2.0 for none. fracHi carries the pass's precision.
        lines.push("    float bestFrac = 2.0;");
        lines.push("    " + B.scalar + " bestFracHi = " + B.zero + ";");
        // The step's own wrap flags: a portal moves a body as far as a wrap would. Both axes can
        // wrap in one step (a corner): each is solved and the earlier crossing wins.
        watchedIndices.forEach(function (idx) {
          [["X", "x", fullW], ["Y", "y", fullH]].forEach(function (a) {
            var wrapD = "g_wrapD" + a[1] + idx;
            lines.push("    if (" + wrapD + " != 0.0) {");
            // Wrapped back by a span: it left past the far edge.
            lines.push("      float boundary = " + wrapD + " < 0.0 ? " + a[2] + " : 0.0;");
            lines.push("      " + B.scalar + " rawAxis = " + B.sub(bodyVar + idx + "." + a[1], B.fromFloat(wrapD)) + ";");
            var prevAxis = "frozen" + a[0] + idx;
            if (df) {
              lines.push("      MF fracHi = dfClamp(dfDiv(dfSub(dfFromFloat(boundary), " + prevAxis + "), dfSub(rawAxis, " + prevAxis + ")), DF_ZERO, dfFromFloat(1.0));");
              lines.push("      float frac = dfToFloat(fracHi);");
            } else {
              lines.push("      float frac = clamp((boundary - " + prevAxis + ") / (rawAxis - " + prevAxis + "), 0.0, 1.0);");
              lines.push("      float fracHi = frac;");
            }
            lines.push("      if (frac < bestFrac) { bestFrac = frac; bestFracHi = fracHi; }");
            lines.push("    }");
          });
        });
        lines.push("    if (bestFrac <= 1.0) {");
        lines.push("      lifespanValue = " + loop.stepIndex + " + bestFrac;");
        outputIndices.forEach(function (out) {
          // From the last in-frame state to this step's, with the wrap undone, at the crossing.
          var leader = PhysicsHingeGeometry.wrapLeaderOf(sceneToCompile, out);
          function atCrossing(axis, field, wrapVar) {
            var now = bodyVar + out + "." + field;
            var raw = wrapVar && leader >= 0 ? B.sub(now, B.fromFloat(wrapVar + leader)) : now;
            return B.add("frozen" + axis + out, B.mul("bestFracHi", B.sub(raw, "frozen" + axis + out)));
          }
          lines.push("      " + bodyVar + out + ".x = " + atCrossing("X", "x", "g_wrapDx") + ";");
          lines.push("      " + bodyVar + out + ".y = " + atCrossing("Y", "y", "g_wrapDy") + ";");
          lines.push("      " + bodyVar + out + ".angle = " + atCrossing("Angle", "angle", null) + ";");
        });
        lines.push("      wrapStopped = true;");
        lines.push("    } else {");
        trackedIndices.forEach(function (idx) {
          lines.push("      frozenX" + idx + " = " + bodyVar + idx + ".x; frozenY" + idx + " = " + bodyVar + idx + ".y; frozenAngle" + idx + " = " + bodyVar + idx + ".angle;");
        });
        lines.push("    }");
        lines.push("    if (wrapStopped) break;");
        lines.push("  }");
        lines.push("  }");
        return { declarations: declarations, loop: lines };
      }
      declarations.push("  float lifespanValue = " + loop.budget + ";");
      bounceInitLines.forEach(function (l) { declarations.push(l); });
      lines.push("  for (int i = 0; i < " + loop.bound + "; i++) {");
      lines.push("    " + stepOnceCall);
      bounceStepLines.forEach(function (l) { lines.push(l); });
      lines.push("  }");
      return { declarations: declarations, loop: lines };
    }
    var gridLoop = stepLoop({ bound: "u_maxSteps", stepIndex: "float(i)", budget: "float(u_maxSteps)" });
    var stepLoopLines = gridLoop.declarations.concat(gridLoop.loop).join("\n");

    // Loop state that outlives a draw (see playbackStateVariables). Only what cannot
    // be re-derived: each float costs bandwidth and, past 32 outputs, extra draws.
    // frozen* are re-derived from the body.
    var loopStateVariables = [];
    var loopStateRestoreLines = [];
    if (isStickyLoop) {
      var stickyBodyVar = df ? "dbody" : "body";
      var outputText = outputLines.join("\n");
      trackedIndices.forEach(function (idx) {
        [["X", "x"], ["Y", "y"], ["Angle", "angle"]].forEach(function (f) {
          loopStateRestoreLines.push("frozen" + f[0] + idx + " = " + stickyBodyVar + idx + "." + f[1] + ";");
        });
      });
      loopStateVariables.push({ name: "wrapStopped", type: "bool" });
      if (/\blifespanValue\b/.test(outputText)) loopStateVariables.push({ name: "lifespanValue", type: "float" });
    }
    if (isBounces) {
      loopStateVariables.push({ name: "bounceCount", type: "float" }, { name: "bounceTouching", type: "bool" });
    }
    if (isWarps) loopStateVariables.push({ name: "warpCount", type: "float" });
    if (isTotalRotation) loopStateVariables.push({ name: "rotationBase", type: df ? "df" : "float" });
    if (goalOrder) loopStateVariables.push({ name: "goalNext", type: "float" }, { name: "goalMask", type: "float" });
    PhysicsGridCodegen.withWords(loopStateVariables, precision);

    // ---- Derived display modes ----
    // A derivative of the field from a stencil of neighboring starting points, in
    // WORLD space: differencing 8-bit ramped color would show false edges at hue breakpoints.
    var OB = isRunTally || isBasin ? PhysicsGridCodegen.backendFor("f32") : B;
    var outScalar = OB.scalar;
    var outZero = OB.zero;
    var deltaDenom = isBasin ? PhysicsGPU.fnum(basinCount)
      : isCount ? "max(u_bounceMax, 1.0)"
      : isTotalRotation ? "(2.0 * u_bounceMax)"
      : isLifespan ? "float(u_durationSteps)"
        : "OUTPUT_RANGE_MAX";
    // Contours needs the gradient of t ITSELF: under the sigmoid that is deltaT
    // times k * t * (1 - t), or the saturated tails paint whole regions solid.
    var contourSlopeGain = isInfinitePosition
      ? " * (" + PhysicsGPU.fnum(PhysicsEngine.OUTPUT_SIGMOID_STEEPNESS) + " * t * (1.0 - t))"
      : "";

    // ---- Raw Output value -> the t the color ramp reads ----
    var tLine =
    // mod() at the pass's precision (folding in float32 first merges neighboring
    // pixels); lifespan and distance clamp. Counts and Cumulative Rotation are scaled by
    // the largest value in view and NOT clamped; u_bounceMax = 0 reads back the raw value.
    // A basin index k reads as the middle of the k-th of basinCount bands.
    isBasin
      ? "  float t = (outputValue + 0.5) / " + PhysicsGPU.fnum(basinCount) + ";"
    : isCount
      ? "  float t = u_bounceMax > 0.0 ? outputValue / u_bounceMax : outputValue;"
      : isTotalRotation
        ? "  float t = " + B.toFloat("outputValue") + ";\n  if (u_bounceMax > 0.0) t = 0.5 + 0.5 * t / u_bounceMax;"
      : isLifespan
        ? "  float t = clamp(outputValue / float(u_durationSteps), 0.0, 1.0);"
        : isInfinitePosition
          ? "  float t = frameSigmoid(" + B.toFloat(B.div("outputValue", B.fromFloat("OUTPUT_RANGE_MAX"))) + ");"
          : isDistance || isStickyPosition
            ? "  float t = clamp(" + B.toFloat(B.div("outputValue", B.fromFloat("OUTPUT_RANGE_MAX"))) + ", 0.0, 1.0);"
            : "  float t = " + B.toFloat(B.div(B.mod("outputValue", "OUTPUT_RANGE_MAX"), B.fromFloat("OUTPUT_RANGE_MAX"))) + ";";

    var physicsDeclarationLines = [
      initial.declarationLines.map(function (l) { return "  " + l; }).join("\n"),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
    ];

    var worldCoordLines = [
      "  vec2 fullCoord = (gl_FragCoord.xy - 0.5) * u_gridStride + u_gridOrigin + 0.5;",
      "  vec2 uv = (fullCoord - 0.5 * u_resolution) / u_resolution.y;",
      // uv * u_scale stays float32 (~1e-4 px of error); the ADD onto the center is df.
      df ? "  MF worldX = dfAddFloat(" + PhysicsDF.wordUniformValue("u_center", "x", precision) + ", uv.x * u_scale);" : "  float worldX = u_centerHi.x + uv.x * u_scale;",
      df ? "  MF worldY = dfAddFloat(" + PhysicsDF.wordUniformValue("u_center", "y", precision) + ", uv.y * u_scale);" : "  float worldY = u_centerHi.y + uv.y * u_scale;",
    ];

    // Plus u_tileOrigin (one TILE per state texture) and u_stencil (5 texels per pixel in derived modes).
    var stateWorldCoordLines = [
      "  ivec2 stateTexel = ivec2(gl_FragCoord.xy);",
      "  int stencilIndex = stateTexel.x % u_stencil;",
      "  vec2 latticeIndex = vec2(float(stateTexel.x / u_stencil), float(stateTexel.y)) + u_tileOrigin;",
      "  vec2 fullCoord = latticeIndex * u_gridStride + u_gridOrigin + 0.5;",
      "  vec2 uv = (fullCoord - 0.5 * u_resolution) / u_resolution.y;",
      "  vec2 stencilOffset = STATE_STENCIL[stencilIndex] * (u_scale / u_resolution.y);",
      df ? "  MF worldX = dfAddFloat(dfAddFloat(" + PhysicsDF.wordUniformValue("u_center", "x", precision) + ", uv.x * u_scale), stencilOffset.x);"
         : "  float worldX = (u_centerHi.x + uv.x * u_scale) + stencilOffset.x;",
      df ? "  MF worldY = dfAddFloat(dfAddFloat(" + PhysicsDF.wordUniformValue("u_center", "y", precision) + ", uv.y * u_scale), stencilOffset.y);"
         : "  float worldY = (u_centerHi.y + uv.y * u_scale) + stencilOffset.y;",
    ];

    var gridHeaderLines = [
      "#version 300 es",
      "precision highp float;",
      // FULL-resolution size, never the current target's: every level must agree.
      "uniform vec2 u_resolution;",
      "uniform float u_gridStride;",
      "uniform vec2 u_gridOrigin;",
      // Center as float32 WORDS: one uniform would drop all but 24 bits at upload.
    ].concat(PhysicsDF.wordUniformDecls("u_center"), [
      "uniform float u_scale;",
      "uniform bool u_colorZoom;",
      "uniform bool u_lowSaturation;",
      "uniform int u_colorBlind;",
      "uniform float u_fadeAt;",
      "uniform int u_maxSteps;",
      "uniform int u_durationSteps;",
      "uniform float u_bounceMax;",
      "uniform int u_displayMode;",
      "out vec4 fragColor;",
      "",
      PhysicsGPU.libraryGLSL(precision, PhysicsEngine.frictionRate(sceneToCompile), frictionUniform),
      "",
    ]);

    var colorLibraryLines = [
      "vec3 hsl2rgb(float h, float s, float l) {",
      "  float c = (1.0 - abs(2.0 * l - 1.0)) * s;",
      "  float hp = h / 60.0;",
      "  float x = c * (1.0 - abs(mod(hp, 2.0) - 1.0));",
      "  vec3 rgb;",
      "  if (hp < 1.0) rgb = vec3(c, x, 0.0);",
      "  else if (hp < 2.0) rgb = vec3(x, c, 0.0);",
      "  else if (hp < 3.0) rgb = vec3(0.0, c, x);",
      "  else if (hp < 4.0) rgb = vec3(0.0, x, c);",
      "  else if (hp < 5.0) rgb = vec3(x, 0.0, c);",
      "  else rgb = vec3(c, 0.0, x);",
      "  return rgb + vec3(l - c * 0.5);",
      "}",
      "",
      // ---- Low Saturation: sRGB <-> OKLab (Ottosson). JS lowSaturate is a copy ----
      "vec3 srgb2linear(vec3 c) {",
      "  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));",
      "}",
      "vec3 linear2srgb(vec3 c) {",
      "  c = clamp(c, 0.0, 1.0);",
      "  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));",
      "}",
      "vec3 linear2oklab(vec3 c) {",
      "  vec3 lms = vec3(",
      "    0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b,",
      "    0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b,",
      "    0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b);",
      // max() first: pow() below zero may yield NaN.
      "  lms = pow(max(lms, vec3(0.0)), vec3(1.0 / 3.0));",
      "  return vec3(",
      "    0.2104542553 * lms.x + 0.7936177850 * lms.y - 0.0040720468 * lms.z,",
      "    1.9779984951 * lms.x - 2.4285922050 * lms.y + 0.4505937099 * lms.z,",
      "    0.0259040371 * lms.x + 0.7827717662 * lms.y - 0.8086757660 * lms.z);",
      "}",
      "vec3 oklab2linear(vec3 lab) {",
      "  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;",
      "  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;",
      "  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;",
      "  float l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;",
      "  return vec3(",
      "    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,",
      "    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,",
      "    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);",
      "}",
      // Keep hue; pull OKLab L and C LOW_SAT_KEEP of the way from an even ramp toward the original.
      "const float LOW_SAT_L = 0.70;",
      "const float LOW_SAT_C = 0.20;",
      "const float LOW_SAT_KEEP = 0.5;",
      "vec3 lowSaturate(vec3 srgb) {",
      "  vec3 lab = linear2oklab(srgb2linear(srgb));",
      "  float C = length(lab.yz);",
      // The rainbow is never gray, but a zero chroma would divide by zero.
      "  vec2 dir = C > 1e-6 ? lab.yz / C : vec2(1.0, 0.0);",
      "  float L2 = mix(LOW_SAT_L, lab.x, LOW_SAT_KEEP);",
      "  float C2 = mix(LOW_SAT_C, C, LOW_SAT_KEEP);",
      "  return linear2srgb(oklab2linear(vec3(L2, dir * C2)));",
      "}",
      "",
    ].concat(ColorBlind.glsl, [
      // 360 for circular outputs (t=0 and t=1 coincide), 300 otherwise. Color Zoom
      // repeats the ramp 10x, saturation 40%-100% across full t to tell repeats apart.
      "const float HUE_RANGE_MAX = " + PhysicsGPU.fnum(hueRangeMax) + ";",
      "const bool CIRCULAR_OUTPUT = " + isCircularOutput + ";",
      // PhysicsEngine.outputColorEnds: which way the scale runs, and how the point at u_fadeAt fades to black.
      "const bool FLIP_SCALE = " + sceneColorEnds.flip + ";",
      "const float FADE_SPAN = " + PhysicsGPU.fnum(sceneColorEnds.fadeSpan) + ";",
      "const bool FADE_WRAPS = " + !!sceneColorEnds.fadeWraps + ";",
      "float frameSigmoid(float v) {",
      "  return 1.0 / (1.0 + exp(" + PhysicsGPU.fnum(-PhysicsEngine.OUTPUT_SIGMOID_STEEPNESS) + " * (v - 0.5)));",
      "}",
      "",
      "vec3 rainbow(float t) {",
      // Bounce Count's unclamped t can arrive a hair over 1.
      "  t = clamp(t, 0.0, 1.0);",
      "  float hue = HUE_RANGE_MAX * (1.0 - t);",
      "  return hsl2rgb(hue, 1.0, 0.5);",
      "}",
      "",
      // Color Blind Support's scale for this Output; Low Saturation does not apply to it.
      "vec3 colorBlindRamp(float t) {",
      "  return CIRCULAR_OUTPUT ? cbCyclic(u_colorBlind, t) : cbSequential(u_colorBlind, t);",
      "}",
      "",
    ], isBasin ? basinColorLines(basins) : [], [
      "vec3 colorMap(float t) {",
      isBasin ? "  if (BASIN_COUNT > 0) return basinColor(t);" : "",
      "  t = clamp(t, 0.0, 1.0);",
      "  vec3 color;",
      "  if (u_colorBlind != 0) {",
      "    if (!u_colorZoom) return colorBlindRamp(t);",
      "    color = colorBlindRamp(mod(t * 10.0, 1.0));",
      "    return mix(vec3(dot(color, vec3(0.2126, 0.7152, 0.0722))), color, t * 0.6 + 0.4);",
      "  }",
      "  if (FLIP_SCALE) t = 1.0 - t;",
      "  if (u_colorZoom) {",
      "    float tZoom = mod(t * 10.0, 1.0);",
      "    float hue = HUE_RANGE_MAX * (1.0 - tZoom);",
      "    float sat = t * 0.6 + 0.4;",
      "    color = hsl2rgb(hue, sat, 0.5);",
      "  } else {",
      "    color = rainbow(t);",
      "  }",
      "  if (u_lowSaturation) color = lowSaturate(color);",
      "  if (u_fadeAt >= 0.0) {",
      "    float d = abs(t - u_fadeAt);",
      "    if (FADE_WRAPS) d = min(d, 1.0 - d);",
      "    color *= clamp(d / FADE_SPAN, 0.0, 1.0);",
      "  }",
      "  return color;",
      "}",
      "",

      // ---- The derived modes' own color formulas ----
      "const int MODE_STANDARD = 0;",
      "const int MODE_GRADIENT = 1;",
      "const int MODE_LAPLACIAN = 2;",
      "const int MODE_CONTOURS = 3;",
      "const int MODE_FTLE = 4;",
      // t per full-res pixel spans decades (<= 0.5 folded; thousandths on a wash),
      // so a LOG ramp of ~four decades; DERIVED_FLOOR is what counts as flat.
      "const float DERIVED_FLOOR = 1e-4;",
      "const float DERIVED_CEIL = 0.5;",
      "float magnitudeLift(float m) {",
      // max(): a driver may turn log2(0) into NaN.
      "  float lifted = log2(max(m, 1e-30) / DERIVED_FLOOR) / log2(DERIVED_CEIL / DERIVED_FLOOR);",
      "  return clamp(lifted, 0.0, 1.0);",
      "}",
      "",
      "vec3 gradientColor(vec2 g) {",
      // atan(0, 0) is undefined: a flat neighborhood is common on integer outputs.
      "  float m = magnitudeLift(length(g));",
      "  if (u_colorBlind != 0) return cbVector(u_colorBlind, g, m);",
      "  if (m <= 0.0) return vec3(0.0);",
      "  float hue = degrees(atan(g.y, g.x));",
      "  if (hue < 0.0) hue += 360.0;",
      "  return hsl2rgb(hue, 1.0, 0.5 * m);",
      "}",
      "",
      "vec3 laplacianColor(float lap) {",
      // Blue against orange holds up for both dichromacies; monochrome gets lighter and darker instead.
      "  if (u_colorBlind == 3) return cbDiverging(sign(lap) * magnitudeLift(abs(lap) * 0.5));",
      "  return hsl2rgb(lap < 0.0 ? 205.0 : 25.0, 0.9, 0.5 * magnitudeLift(abs(lap) * 0.5));",
      "}",
      "",
      // Isolines at CONTOUR_LEVELS levels, constant SCREEN width (distance-to-level
      // over gradient). Fades at both ends: too steep (over one contour per pixel,
      // Nyquist) and too flat (a saturated sigmoid pins t on a level: 0/0 reads as full).
      "const float CONTOUR_LEVELS = 24.0;",
      "const float CONTOUR_WIDTH_PX = 1.4;",
      "const float CONTOUR_SLOPE_FLOOR = 1e-3;",
      "vec3 contourColor(float t, vec2 g) {",
      "  float f = t * CONTOUR_LEVELS;",
      "  float distInLevels = abs(f - floor(f + 0.5));",
      "  float slope = length(g)" + contourSlopeGain + " * CONTOUR_LEVELS;",
      "  float distInPixels = distInLevels / max(slope, 1e-12);",
      "  float alpha = 1.0 - smoothstep(0.0, CONTOUR_WIDTH_PX, distInPixels);",
      "  alpha *= 1.0 - smoothstep(0.5, 1.5, slope);",
      "  alpha *= smoothstep(CONTOUR_SLOPE_FLOOR, CONTOUR_SLOPE_FLOOR * 3.0, slope);",
      // Off the scale's dark end, which would vanish on the black.
      "  return (u_colorBlind != 0 ? cbSequential(u_colorBlind, 0.2 + 0.8 * t) : rainbow(FLIP_SCALE ? 1.0 - t : t)) * alpha;",
      "}",
      "",
    ]);

    var gridPhysicsLines = [
      isRunTally ? "" : "const float OUTPUT_RANGE_MAX = " + PhysicsGPU.fnum(rangeMax) + ";",
      goalLines.join("\n"),
      "",
      stepOnceSource,
      "",
    ];

    // From here to gridTailLines: the DERIVED program only.
    var sampleOutputLines = [
      // ---- One pixel's whole simulation: re-entrant, and called from ONE site so
      // the compiler does not inline a copy of the step function per stencil point ----
      outScalar + " sampleOutput(" + B.scalar + " worldX, " + B.scalar + " worldY) {",
      initial.declarationLines.map(function (l) { return "  " + l; }).join("\n"),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
      stepLoopLines,

      "  " + outScalar + " outputValue = " + outZero + ";",
      outputLines.join("\n"),
      "  return outputValue;",
      "}",
      "",
    ];

    var deltaTLines = [
      // ---- b - a, in t units ----
      // Subtract at the pass's precision, THEN collapse: neighbors at a deep zoom
      // differ by under a float32 ULP of t. Fold: twin of fractal-stats.js's delta().
      "float deltaT(" + outScalar + " a, " + outScalar + " b) {",
      "  " + outScalar + " d = " + OB.sub("b", "a") + ";",
      isCircularOutput
        ? "  float k = floor(" + OB.toFloat("d") + " / OUTPUT_RANGE_MAX + 0.5);\n" +
          "  d = " + OB.sub("d", OB.mul(OB.fromFloat("OUTPUT_RANGE_MAX"), OB.fromFloat("k"))) + ";"
        : "",
      "  return " + OB.toFloat("d") + " / " + deltaDenom + ";",
      "}",
      "",
    ];

    // ---- FTLE: the moving bodies' state difference between two neighboring starts ----
    // Per body: position, velocity * FTLE_VELOCITY_SECONDS, and for a line or portal the
    // same two for its end relative to its center. Twin of ftleMotionDelta in JS.
    var bodyPrefix = df ? "dbody" : "body";
    var ftleBodies = [];
    for (var fb = 0; fb < initial.n; fb++) {
      if (initial.consts[fb].isAnchored) continue;
      var fbBody = sceneToCompile.bodies[fb];
      ftleBodies.push({ index: fb, half: fbBody.type === "circle" ? 0 : fbBody.length / 2 });
    }
    var ftleK = ftleBodies.reduce(function (k, f) { return k + (f.half > 0 ? 8 : 4); }, 0);
    var ftleCapture = ftleBodies.length
      ? "FtleMotion(" + ftleBodies.map(function (f) { return bodyPrefix + f.index; }).join(", ") + ")"
      : "FtleMotion(0.0)";
    var ftleLines = [
      "uniform float u_ftleInit;",
      "uniform float u_ftleRange;",
      "const int FTLE_K = " + Math.max(ftleK, 1) + ";",
      "const float FTLE_VELOCITY_SECONDS = " + PhysicsGPU.fnum(FTLE_VELOCITY_SECONDS) + ";",
      "struct FtleMotion { " + (ftleBodies.length
        ? ftleBodies.map(function (f) { return (df ? "DBody" : "Body") + " m" + f.index + ";"; }).join(" ")
        : "float unused;") + " };",
      "void ftleDelta(FtleMotion p, FtleMotion m, out float d[FTLE_K]) {",
    ];
    if (!ftleBodies.length) ftleLines.push("  d[0] = 0.0;");
    var ftleWrap = sceneToCompile.edgeMode === "wrap";
    var fj = 0;
    ftleBodies.forEach(function (f) {
      var P = "p.m" + f.index, M = "m.m" + f.index;
      function diff(field) { return "(" + B.toFloat(B.sub(P + "." + field, M + "." + field)) + ")"; }
      ftleLines.push("  {", "    float dx = " + diff("x") + ";", "    float dy = " + diff("y") + ";");
      if (ftleWrap) {
        var fw = PhysicsGPU.fnum(sceneToCompile.frameWidth), fh = PhysicsGPU.fnum(sceneToCompile.frameHeight);
        ftleLines.push("    dx -= " + fw + " * floor(dx / " + fw + " + 0.5);", "    dy -= " + fh + " * floor(dy / " + fh + " + 0.5);");
      }
      ftleLines.push("    d[" + fj++ + "] = dx;", "    d[" + fj++ + "] = dy;");
      ftleLines.push("    d[" + fj++ + "] = " + diff("vx") + " * FTLE_VELOCITY_SECONDS;");
      ftleLines.push("    d[" + fj++ + "] = " + diff("vy") + " * FTLE_VELOCITY_SECONDS;");
      if (f.half > 0) {
        // The end's offset is half * (cos a, sin a); its change is a chord, exact at any angle difference.
        var half = PhysicsGPU.fnum(f.half);
        ftleLines.push(
          "    float da = " + diff("angle") + ";",
          "    da -= 6.2831853 * floor(da / 6.2831853 + 0.5);",
          "    float am = " + B.toFloat(M + ".angle") + ";",
          "    float ap = am + da;",
          "    float chord = 2.0 * " + half + " * sin(0.5 * da);",
          "    d[" + fj++ + "] = -chord * sin(am + 0.5 * da);",
          "    d[" + fj++ + "] = chord * cos(am + 0.5 * da);",
          "    float wp = " + B.toFloat(P + ".w") + ";",
          "    float wm = " + B.toFloat(M + ".w") + ";",
          "    d[" + fj++ + "] = " + half + " * FTLE_VELOCITY_SECONDS * (wm * sin(am) - wp * sin(ap));",
          "    d[" + fj++ + "] = " + half + " * FTLE_VELOCITY_SECONDS * (wp * cos(ap) - wm * cos(am));");
      }
      ftleLines.push("  }");
    });
    ftleLines.push(
      "}",
      "",
      // c1, c2: the differences across +-x and +-y, `spacing` full-res pixels either side.
      "float ftleT(float c1[FTLE_K], float c2[FTLE_K], float spacing) {",
      "  float a = 0.0, b = 0.0, e = 0.0;",
      "  for (int j = 0; j < FTLE_K; j++) { a += c1[j] * c1[j]; b += c1[j] * c2[j]; e += c2[j] * c2[j]; }",
      "  float h = 0.5 * (a - e);",
      // Largest singular value of the 2-column difference matrix: the most any direction stretched.
      "  float stretch = sqrt(max(0.5 * (a + e) + sqrt(h * h + b * b), 0.0)) / spacing;",
      "  return clamp(log(max(stretch, 1e-30) / u_ftleInit) / u_ftleRange, 0.0, 1.0);",
      "}",
      "",
      "vec3 ftleColor(float t) {",
      "  if (u_colorBlind != 0) return cbSequential(u_colorBlind, t);",
      "  return hsl2rgb(300.0 * (1.0 - t), 1.0, 0.5);",
      "}",
      "");

    var gridTailLines = [
      "const vec2 STENCIL[4] = vec2[4](",
      "  vec2( 1.0,  0.0), vec2(-1.0,  0.0), vec2( 0.0,  1.0), vec2( 0.0, -1.0)",
      ");",
      "",

      "vec3 shadeDerived(" + B.scalar + " worldX, " + B.scalar + " worldY, " + outScalar + " outputValue, float t) {",
      // One FULL-RES pixel whatever level draws, so every level differentiates the same picture.
      "  float eps = u_scale / u_resolution.y;",
      "  float d[4];",
      "  for (int k = 0; k < 4; k++) {",
      "    vec2 o = STENCIL[k] * eps;",
      "    d[k] = deltaT(outputValue, sampleOutput(" +
        B.add("worldX", B.fromFloat("o.x")) + ", " + B.add("worldY", B.fromFloat("o.y")) + "));",
      "  }",
      "",
      "  if (u_displayMode == MODE_LAPLACIAN) return laplacianColor(d[0] + d[1] + d[2] + d[3]);",
      "",
      "  vec2 g = vec2(d[0] - d[1], d[2] - d[3]) * 0.5;",
      "  if (u_displayMode == MODE_CONTOURS) return contourColor(t, g);",
      "  return gradientColor(g);",
      "}",
      "",
      "void main() {",
    ];

    // The FTLE program: four runs per pixel from a single call site, as with sampleOutput().
    function ftleSource() {
      return PhysicsGPU.pruneUnusedGLSL([].concat(gridHeaderLines, colorLibraryLines, gridPhysicsLines, ftleLines, [
        "void sampleMotion(" + B.scalar + " worldX, " + B.scalar + " worldY, out FtleMotion motion) {",
        initial.declarationLines.map(function (l) { return "  " + l; }).join("\n"),
        "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
        "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
        stepLoopLines,
        "  motion = " + ftleCapture + ";",
        "}",
        "",
        "const vec2 STENCIL[4] = vec2[4](",
        "  vec2( 1.0,  0.0), vec2(-1.0,  0.0), vec2( 0.0,  1.0), vec2( 0.0, -1.0)",
        ");",
        "",
        "vec3 shadeFTLE(" + B.scalar + " worldX, " + B.scalar + " worldY) {",
        "  float eps = u_scale / u_resolution.y;",
        "  FtleMotion plus, here;",
        "  float c1[FTLE_K], c2[FTLE_K], d[FTLE_K];",
        "  for (int j = 0; j < FTLE_K; j++) { c1[j] = 0.0; c2[j] = 0.0; }",
        "  for (int k = 0; k < 4; k++) {",
        "    vec2 o = STENCIL[k] * eps;",
        "    sampleMotion(" + B.add("worldX", B.fromFloat("o.x")) + ", " + B.add("worldY", B.fromFloat("o.y")) + ", here);",
        "    if (k == 0 || k == 2) { plus = here; continue; }",
        "    ftleDelta(plus, here, d);",
        "    for (int j = 0; j < FTLE_K; j++) { if (k == 1) c1[j] = d[j]; else c2[j] = d[j]; }",
        "  }",
        "  return ftleColor(ftleT(c1, c2, 1.0));",
        "}",
        "",
        "void main() {",
      ], worldCoordLines, [
        "  fragColor = vec4(shadeFTLE(worldX, worldY), 1.0);",
        "}",
      ]).join("\n"));
    }

    var gridMainLines = [
      // Standard stays INLINE, not a call to sampleOutput(): measured, the call
      // changed 3.5% of a colliding scene's pixels (driver float contraction across
      // the function boundary, ~1 ULP on the start coordinate, which is everything here).
      initial.declarationLines.map(function (l) { return "  " + l; }).join("\n"),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
      stepLoopLines,
      "  " + outScalar + " outputValue = " + outZero + ";",
      outputLines.join("\n"),
      tLine,
      // A goal pixel's t is -1: read back as such, and drawn clear so the page behind shows.
      goalOrder ? "  if (goalNext >= GOAL_LENGTH) t = -1.0;" : "",
    ];
    var goalTailLine = goalOrder ? "  if (t < 0.0) { fragColor = vec4(0.0); return; }" : "";

    // ---- Two programs from the same pieces ----
    // STANDARD: with u_sampleField 1 it writes raw t to a float target, so every
    // measurement reads the program that drew; 2 writes the Output's words (MF is vecN). DERIVED is built only when picked.
    var rawWords = outScalar === "float" ? 1 : PhysicsDF.wordsFor(precision);
    var rawColor = rawWords === 4 ? "outputValue" : "vec4(outputValue" + new Array(5 - rawWords).join(", 0.0") + ")";
    var standardTailLines = [
      "  if (u_sampleField == 2) { fragColor = " + rawColor + "; return; }",
      "  if (u_sampleField == 1) { fragColor = vec4(t, 0.0, 0.0, 1.0); return; }",
      goalTailLine,
      "  fragColor = vec4(colorMap(t), 1.0);",
      "}",
    ];
    var derivedTailLines = [
      goalTailLine,
      "  if (u_displayMode != MODE_STANDARD) {",
      "    fragColor = vec4(shadeDerived(worldX, worldY, outputValue, t), 1.0);",
      "    return;",
      "  }",
      "  fragColor = vec4(colorMap(t), 1.0);",
      "}",
    ];

    return {
      gridSource: PhysicsGPU.pruneUnusedGLSL([].concat(gridHeaderLines, ["uniform int u_sampleField;", ""], colorLibraryLines, gridPhysicsLines,
        ["void main() {"], worldCoordLines, gridMainLines, standardTailLines).join("\n")),
      derivedSource: PhysicsGPU.pruneUnusedGLSL([].concat(gridHeaderLines, colorLibraryLines, gridPhysicsLines, sampleOutputLines, deltaTLines,
        gridTailLines, worldCoordLines, gridMainLines, derivedTailLines).join("\n")),
      ftleSource: ftleSource,
      ftleLines: ftleLines,
      ftleCapture: ftleCapture,
      precision: df ? "df" : "f32",
      initial: initial,
      outScalar: outScalar,
      outZero: outZero,
      outputLines: outputLines,
      tLine: tLine,
      rawColor: rawColor,
      outputBodyIndices: outputIndices,
      stepOnceSource: stepOnceSource,
      stepLoop: stepLoop,
      loopStateVariables: loopStateVariables,
      loopStateRestoreLines: loopStateRestoreLines,
      physicsDeclarationLines: physicsDeclarationLines,
      worldCoordLines: worldCoordLines,
      stateWorldCoordLines: stateWorldCoordLines,
      colorLibraryLines: colorLibraryLines,
      deltaTLines: deltaTLines,
      libraryLines: [PhysicsGPU.libraryGLSL(precision, PhysicsEngine.frictionRate(sceneToCompile), frictionUniform)],
      constantLines: [
        isRunTally ? "" : "const float OUTPUT_RANGE_MAX = " + PhysicsGPU.fnum(rangeMax) + ";",
        goalLines.join("\n"),
      ],
      hasGoal: !!goalOrder,
    };
  }

  // antialias:false is load-bearing: blitFramebuffer into a multisampled draw
  // framebuffer is INVALID_OPERATION in ES 3.0, and every frame blits the accumulator.
  var gpuRendererName = "";
  var contextCreationError = "";
  canvas.addEventListener("webglcontextcreationerror", function (e) { contextCreationError = e.statusMessage || ""; });
  var gl = canvas.getContext("webgl2", { antialias: false });
  if (!gl) {
    var lossRec = readContextLossRecord();
    var afterLoss = lossRec.n > 0 && Date.now() - lossRec.t < CONTEXT_LOSS_WINDOW_MS;
    contextLossLog = contextLossLog.concat([{ kind: "creation", t: Date.now(), reason: contextCreationError, sinceLossMs: afterLoss ? Date.now() - lossRec.t : -1 }]).slice(-4);
    saveContextLossLog();
    // Chrome refuses 3D contexts to every page for a while after a GPU reset: try again once that has passed.
    var CONTEXT_CREATION_RETRY_MS = 12000;
    var retrying = afterLoss && lossRec.n <= CONTEXT_LOSS_MAX_AUTO_RELOADS;
    showEmptyState(retrying ? "The browser refused a WebGL2 context after resetting the page's graphics. Trying again shortly."
      : "This browser/device doesn't support WebGL2, which the map needs.");
    if (!retrying) mapUnusable("This browser/device doesn't support WebGL2, which the map needs.");
    var retryAt = performance.now() + CONTEXT_CREATION_RETRY_MS;
    function paintDebugLog() {
      showDebugLog(contextLossReportText() + (retrying ? "\nretry  in " + Math.max(0, Math.ceil((retryAt - performance.now()) / 1000)) + "s" : ""));
    }
    paintDebugLog();
    if (retrying) {
      var tick = setInterval(paintDebugLog, 1000);
      setTimeout(function () { clearInterval(tick); global.location.reload(); }, CONTEXT_CREATION_RETRY_MS);
    }
    return;
  }

  var vs, quadBuffer;
  try {
    vs = PhysicsGPU.compileShader(gl, gl.VERTEX_SHADER, PhysicsGPU.VERTEX_SOURCE);
  } catch (err) {
    showEmptyState("Couldn't build the map shader: " + (err.message || err));
    mapUnusable("Couldn't build the map: " + (err.message || err));
    return;
  }

  // ---- Building a program without stalling the page ----
  // On ANGLE/Metal a df program's real cost is its FIRST DRAW (0.5-11s of pipeline
  // build), so a build is a POLLED state machine: linking (background, via
  // KHR_parallel_shader_compile) -> warming (1x1 draw per format + fence) -> ready/failed.
  var parallelCompileExt = gl.getExtension("KHR_parallel_shader_compile");

  function startProgramBuild(fragmentSource, label, precision) {
    noteGpuActivity("compile " + label);
    programSizes[label] = fragmentSource.length;
    var shader = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(shader, fragmentSource);
    gl.compileShader(shader);
    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, shader);
    gl.linkProgram(program);
    return { status: "linking", program: program, shader: shader, sync: null, error: null, startedAt: performance.now(), label: label, precision: precision };
  }

  function discardProgramBuild(build) {
    if (!build) return;
    if (build.sync) gl.deleteSync(build.sync);
    if (build.shader) gl.deleteShader(build.shader);
    if (build.program) gl.deleteProgram(build.program);
    build.sync = null; build.shader = null; build.program = null;
  }

  // One 1x1 draw per format so the pipelines build now. Program left for the caller to restore.
  function warmUpProgram(program, formats) {
    if (gl.isContextLost()) return;
    var prevViewport = gl.getParameter(gl.VIEWPORT);
    var prevFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    var prevTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    var hadScissor = gl.isEnabled(gl.SCISSOR_TEST);
    if (hadScissor) gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(program);
    bindQuad(gl.getAttribLocation(program, "a_position"));
    gl.viewport(0, 0, 1, 1);
    formats.forEach(function (entry) {
      var format = entry.format || entry, count = entry.count || 1;
      if (entry.blend) { gl.enable(gl.BLEND); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); }
      var textures = [], attachments = [];
      var fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      for (var k = 0; k < count; k++) {
        var texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, format, 1, 1);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, texture, 0);
        textures.push(texture);
        attachments.push(gl.COLOR_ATTACHMENT0 + k);
      }
      gl.drawBuffers(attachments);
      // No checkFramebufferStatus: a GPU round trip that would block for the very stall this avoids.
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (entry.blend) gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      textures.forEach(function (t) { gl.deleteTexture(t); });
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFramebuffer);
    gl.bindTexture(gl.TEXTURE_2D, prevTexture);
    if (prevViewport) gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
    if (hadScissor) gl.enable(gl.SCISSOR_TEST);
  }

  function pumpProgramBuild(build, warmFormats, wait) {
    if (build.status === "linking") {
      if (!wait && parallelCompileExt &&
          !gl.getProgramParameter(build.program, parallelCompileExt.COMPLETION_STATUS_KHR)) return build.status;
      if (!gl.getProgramParameter(build.program, gl.LINK_STATUS)) {
        build.error = gl.getShaderInfoLog(build.shader) || gl.getProgramInfoLog(build.program) || "unknown shader error";
        discardProgramBuild(build);
        build.status = "failed";
        return build.status;
      }
      // The warm draw below pauses the screen: the loading notice goes up first.
      if (!wait && !loadingNoticeReady(build.precision)) return build.status;
      gl.deleteShader(build.shader);
      build.shader = null;
      if (wait) { build.status = "ready"; noteBuildDone(build); return build.status; }
      noteGpuActivity("warm " + build.label);
      warmUpProgram(build.program, warmFormats);
      build.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      build.status = "warming";
      return build.status;
    }
    if (build.status === "warming") {
      if (wait || gl.getSyncParameter(build.sync, gl.SYNC_STATUS) === gl.SIGNALED) {
        gl.deleteSync(build.sync);
        build.sync = null;
        build.status = "ready";
        noteBuildDone(build);
      }
    }
    return build.status;
  }
  function noteBuildDone(build) {
    if (!build.startedAt) return;
    var ms = performance.now() - build.startedAt;
    build.startedAt = 0;
    perfStats.builds += 1;
    perfStats.buildMs += ms;
    perfStats.lastBuildMs = ms;
  }

  // ---- The grid's programs ----
  // One per (precision, variant). float32 builds blocking; df builds in the
  // background while float32 stands in (just above the wall they must match).
  var passes = {};
  function passKey(precision, variant) { return precision + ":" + variant; }

  function finalizePass(pass) {
    var prog = pass.build.program;
    pass.program = prog;
    pass.build = null;
    pass.posLoc = gl.getAttribLocation(prog, "a_position");
    pass.uniforms = {
      resolution: gl.getUniformLocation(prog, "u_resolution"),
      gridStride: gl.getUniformLocation(prog, "u_gridStride"),
      gridOrigin: gl.getUniformLocation(prog, "u_gridOrigin"),
      centerHi: gl.getUniformLocation(prog, "u_centerHi"),
      centerLo: gl.getUniformLocation(prog, "u_centerLo"),
      centerLo2: gl.getUniformLocation(prog, "u_centerLo2"),
      centerLo3: gl.getUniformLocation(prog, "u_centerLo3"),
      scale: gl.getUniformLocation(prog, "u_scale"),
      colorZoom: gl.getUniformLocation(prog, "u_colorZoom"),
      lowSaturation: gl.getUniformLocation(prog, "u_lowSaturation"),
      colorBlind: gl.getUniformLocation(prog, "u_colorBlind"),
      fadeAt: gl.getUniformLocation(prog, "u_fadeAt"),
      substepFloor: gl.getUniformLocation(prog, "u_substepFloor"),
      substepN: gl.getUniformLocation(prog, "u_substepN"),
      substepScale: gl.getUniformLocation(prog, "u_substepScale"),
      maxSteps: gl.getUniformLocation(prog, "u_maxSteps"),
      durationSteps: gl.getUniformLocation(prog, "u_durationSteps"),
      bounceMax: gl.getUniformLocation(prog, "u_bounceMax"),
      displayMode: gl.getUniformLocation(prog, "u_displayMode"),
      sampleField: gl.getUniformLocation(prog, "u_sampleField"),
      ftleInit: gl.getUniformLocation(prog, "u_ftleInit"),
      ftleRange: gl.getUniformLocation(prog, "u_ftleRange"),
    };
    frictionLocations(prog, pass.uniforms);
    pass.status = "ready";
  }

  // Null unless the program was compiled with frictionUniform.
  function frictionLocations(prog, uniforms) {
    uniforms.friction = gl.getUniformLocation(prog, "FRICTION");
    uniforms.dfFriction = gl.getUniformLocation(prog, "DF_FRICTION");
    uniforms.dfDecay = gl.getUniformLocation(prog, "DF_FRICTION_STEP_DECAY");
    uniforms.dfPhi = gl.getUniformLocation(prog, "DF_FRICTION_STEP_PHI");
  }

  function pumpPass(pass, wait) {
    if (pass.status !== "building") return;
    var formats = [gl.RGBA8];
    if (pass.variant === "standard" && hasFloatColorBuffer) formats.push(gl.RGBA32F);
    if (antialiasSupported()) formats.push({ format: gl.RGBA16F, blend: true });
    var status = pumpProgramBuild(pass.build, formats, wait);
    if (status === "ready") {
      finalizePass(pass);
      onPassReady(pass);
    } else if (status === "failed") {
      pass.status = "failed";
      pass.error = pass.build.error;
      pass.build = null;
      if (pass.precision !== "f32") global.AppMessage.toast("High-precision shader unavailable: " + pass.error);
      updatePrecisionReadout();
    }
  }

  function requestPass(precision, variant, wait) {
    var key = passKey(precision, variant);
    if (!passes[key]) {
      var pass = { key: key, precision: precision, variant: variant, status: "building", build: null,
        program: null, posLoc: -1, uniforms: null, error: null };
      try {
        pass.build = startProgramBuild(buildFragmentShader(scene, precision, variant), precision + " " + variant + " grid program", precision);
      } catch (err) {
        pass.status = "failed";
        pass.error = err.message || String(err);
        if (precision !== "f32") global.AppMessage.toast("High-precision shader unavailable: " + pass.error);
      }
      passes[key] = pass;
    }
    if (wait) pumpPass(passes[key], true);
    return passes[key].status === "ready" ? passes[key] : null;
  }

  function pumpPassBuilds() {
    Object.keys(passes).forEach(function (k) { pumpPass(passes[k], false); });
  }

  function onPassReady(pass) {
    if (!activePass) return;
    updatePrecisionReadout();
    if (pass.precision === pickPrecision() && pass.variant === wantedVariant() && pass !== activePass) markDirty();
  }

  function pumpPlaybackBuilds() {
    Object.keys(playbackGpu.programs).forEach(function (precision) {
      var entry = playbackGpu.programs[precision];
      if (entry.status !== "building") return;
      pumpPlaybackBuild(entry, false);
      if (entry.status === "ready" && precision === effectivePrecision() && (precision !== "f32" || f32NeedsSlicing())) {
        updatePrecisionReadout();
        markDirty();
      }
    });
  }

  var buildStatusShowing = false;
  // "Compiling double precision" over the map while a higher precision builds, up at least two frames before
  // a build's first draw, which pauses the screen.
  var loadingNotice = document.getElementById("precision-loading");
  var loadingNoticeText = document.getElementById("precision-loading-text");
  var loadingNoticeGlyph = document.getElementById("precision-loading-glyph");
  var LOADING_NOTICE_LINGER_MS = 300;
  var loadingWanted = null, loadingShownAt = -1, loadingWantedAt = 0, frameIndex = 0;
  function noteLoading(precision) {
    if (!PhysicsDF.isExtended(precision)) return;
    if (!loadingWanted || PRECISION_LADDER.indexOf(precision) > PRECISION_LADDER.indexOf(loadingWanted)) loadingWanted = precision;
  }
  function loadingNoticeReady(precision) {
    if (!PhysicsDF.isExtended(precision)) return true;
    noteLoading(precision);
    return loadingShownAt >= 0 && frameIndex - loadingShownAt >= 2;
  }
  function updateLoadingNotice(now) {
    Object.keys(passes).forEach(function (k) { if (passes[k].status === "building") noteLoading(passes[k].precision); });
    Object.keys(playbackGpu.programs).forEach(function (p) { if (playbackGpu.programs[p].status === "building") noteLoading(p); });
    PhysicsGPU.pendingTrajectoryPrecisions().forEach(noteLoading);
    var text = loadingWanted ? "Compiling " + PRECISION_TITLES[loadingWanted].toLowerCase() : substepWaitText(now);
    if (text) {
      loadingWantedAt = now;
      if (loadingNoticeText.textContent !== text) {
        loadingNoticeText.textContent = text;
        if (loadingWanted) loadingNoticeGlyph.setAttribute("href", "#precision-glyph-" + loadingWanted);
        else loadingNoticeGlyph.removeAttribute("href");
      }
      if (loadingNotice.hidden) { loadingNotice.hidden = false; loadingShownAt = frameIndex; }
    } else if (!loadingNotice.hidden && now - loadingWantedAt > LOADING_NOTICE_LINGER_MS) {
      loadingNotice.hidden = true;
      loadingShownAt = -1;
    }
    loadingWanted = null;
  }
  PhysicsGPU.setWarmGate(loadingNoticeReady);
  // Adaptive Substeps: a first picture that takes this long says how far along it is, so the page never looks stuck.
  var SUBSTEP_NOTICE_AFTER_MS = 1000;
  function substepWaitText(now) {
    var run = perfStats.run;
    if (!run || progressive.complete || progressive.accumStride > 0 || substepN(effectivePrecision()) <= 1) return null;
    if (now - run.startedAt < SUBSTEP_NOTICE_AFTER_MS) return null;
    var tile = progressive.tile;
    return "Rendering with Adaptive Substeps: " + (tile ? Math.floor(100 * tile.done / Math.max(1, tile.spec.totalSteps)) : 0) + "%";
  }

  function refreshBuildStatus() {
    var message = null;
    if (pickPrecision() !== "f32" && precisionPending(pickPrecision())) message = "Preparing high precision\u2026";
    else if (f32SlicedPending()) message = "Preparing a heavy scene\u2026";
    else if (timeline.playing && playbackProgramsPending(effectivePrecision())) message = "Preparing playback\u2026";
    if (message) {
      setStatus(true, message);
      buildStatusShowing = true;
    } else if (buildStatusShowing) {
      setStatus(true, "Ready");
      buildStatusShowing = false;
    }
  }

  function discardAllPasses() {
    Object.keys(passes).forEach(function (k) {
      var pass = passes[k];
      if (pass.build) discardProgramBuild(pass.build);
      if (pass.program) gl.deleteProgram(pass.program);
      delete passes[k];
    });
  }

  if (!requestPass("f32", "standard", true)) {
    var buildError = passes[passKey("f32", "standard")].error || "unknown error";
    showEmptyState("Couldn't build the map shader: " + buildError);
    mapUnusable("Couldn't build the map: " + buildError);
    return;
  }
  var activePass = passes[passKey("f32", "standard")];
  gl.useProgram(activePass.program);
  // Counts and Cumulative Rotation are scaled by the largest value in view (bounceMaxValue).
  var isCountOutput = isCountProperty(scene.output.property);
  var isTotalRotationOutput = scene.output.property === "totalRotation";
  // The shader's isInfinitePosition: Distance Apart is squashed the same way.
  var isInfinitePositionOutput = scene.edgeMode === "infinite" &&
    (scene.output.property === "x" || scene.output.property === "y" || scene.output.property === "distance");
  var bounceMaxValue = 1;
  function isCountProperty(prop) { return prop === "bounces" || prop === "warps"; }
  function isBasinOutput() { return scene.output.property === "basin"; }
  // The shader's BASIN_COUNT.
  function basinBands() { return Math.max(PhysicsEngine.sceneBasins(scene).length, 1); }
  // The color of the basin whose band t is in, as colorMap draws it; null with no basins.
  function basinColorForT(t) {
    var basins = PhysicsEngine.sceneBasins(scene);
    var basin = basins[Math.min(basins.length - 1, Math.max(0, Math.floor(t * basins.length)))];
    if (!basin) return null;
    return ColorBlind.css(ColorBlind.basinRgb(basin.color, null, !ColorBlind.on() && lowSaturationEnabled));
  }
  function isViewScaledOutput() { return isCountOutput || isTotalRotationOutput; }
  function currentOutputRangeMax() { return outputRangeMax(scene, scene.output.property); }
  function computeIsCircularOutput() {
    var prop = scene.output.property;
    return prop === "angle" || ((prop === "x" || prop === "y") && scene.edgeMode === "wrap");
  }
  var isCircularOutput = computeIsCircularOutput();
  var hueRangeMaxValue = isCircularOutput ? 360 : 300;
  var colorEnds = PhysicsEngine.outputColorEnds(scene);
  quadBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  function bindQuad(posLoc) {
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
  }
  bindQuad(activePass.posLoc);

  function setCenterUniforms(u) {
    var words = PhysicsDF.wordUniformValues(view.center.x, view.center.xLo, view.center.y, view.center.yLo);
    gl.uniform2f(u.centerHi, words[0][0], words[1][0]);
    gl.uniform2f(u.centerLo, words[0][1], words[1][1]);
    gl.uniform2f(u.centerLo2, words[0][2], words[1][2]);
    gl.uniform2f(u.centerLo3, words[0][3], words[1][3]);
  }

  function drawnFriction() {
    return stillFriction === null ? PhysicsEngine.frictionOf(scene) : stillFriction;
  }
  // One entry per precision: tf and qf words come from BigInt math.
  var frictionUniformCache = {};
  function setFrictionUniforms(u, precision) {
    if (!frictionUniform) return;
    var fraction = drawnFriction();
    var cached = frictionUniformCache[precision];
    if (!cached || cached.fraction !== fraction) {
      cached = frictionUniformCache[precision] = { fraction: fraction, vals: PhysicsGPU.frictionUniforms(precision, fraction) };
    }
    var vals = cached.vals;
    if (u.friction) gl.uniform1f(u.friction, vals.FRICTION[0]);
    var words = PhysicsDF.wordsFor(precision);
    if (words < 2) return;
    var upload = "uniform" + words + "fv";
    if (u.dfFriction) gl[upload](u.dfFriction, vals.DF_FRICTION);
    if (u.dfDecay) gl[upload](u.dfDecay, vals.DF_FRICTION_STEP_DECAY);
    if (u.dfPhi) gl[upload](u.dfPhi, vals.DF_FRICTION_STEP_PHI);
  }

  // ---- Measuring the field: the standard program, in sample mode ----
  // u_sampleField writes raw t into RGBA32F: no 8-bit noise, no second compile,
  // and it cannot disagree with the picture. Always standard, whatever mode shows.
  var SAMPLE_SIZE = 24;
  var hasFloatColorBuffer = !!gl.getExtension("EXT_color_buffer_float");
  // Null when nothing can measure now. Never falls back across precisions.
  function currentSampler() {
    if (!hasFloatColorBuffer) return null; // heuristic only, skip quietly if this GPU/browser can't render float textures
    if (effectivePrecision() !== "f32" || f32NeedsSlicing()) return null;
    return requestPass("f32", "standard", true);
  }

  function canSampleField() {
    return !!(hasFloatColorBuffer && (slicedProgramsForGrid() || currentSampler()));
  }

  setStatus(true, "Ready");

  // The center is a DOUBLE-DOUBLE (x + xLo, ~106 bits): past ~1e-13 a float64
  // cannot tell pixels apart. Anything that must land on a PIXEL uses the helpers below.
  var view = { center: { x: DEFAULT_CENTER.x, y: DEFAULT_CENTER.y, xLo: 0, yLo: 0 }, scale: DEFAULT_SCALE };

  function ddAddNumber(hi, lo, delta) {
    var s = PhysicsDF.twoSum64(hi, delta);
    return PhysicsDF.twoSum64(s[0], s[1] + lo);
  }
  function shiftViewCenter(dx, dy) {
    var nx = ddAddNumber(view.center.x, view.center.xLo, dx);
    var ny = ddAddNumber(view.center.y, view.center.yLo, dy);
    view.center.x = nx[0]; view.center.xLo = nx[1];
    view.center.y = ny[0]; view.center.yLo = ny[1];
  }
  function shiftViewCenterByProducts(ax, bx, ay, by) {
    var px = PhysicsDF.twoProd64(ax, bx), py = PhysicsDF.twoProd64(ay, by);
    shiftViewCenter(px[0], py[0]);
    shiftViewCenter(px[1], py[1]);
  }
  function setViewCenter(x, y) {
    view.center.x = x; view.center.xLo = 0;
    view.center.y = y; view.center.yLo = 0;
  }
  // Every digit, for keys: at a deep zoom a pan moves only the low halves.
  function viewCenterKey() {
    return [view.center.x, view.center.xLo, view.center.y, view.center.yLo].join(" ");
  }
  function worldPointAtUV(uvx, uvy) {
    var px = ddAddNumber(view.center.x, view.center.xLo, uvx * view.scale);
    var py = ddAddNumber(view.center.y, view.center.yLo, uvy * view.scale);
    return { x: px[0], y: py[0], xLo: px[1], yLo: py[1] };
  }
  // The inverse, as [u, v]; high and low differenced separately.
  function worldPointToUV(point) {
    return [
      ((point.x - view.center.x) + ((point.xLo || 0) - view.center.xLo)) / view.scale,
      ((point.y - view.center.y) + ((point.yLo || 0) - view.center.yLo)) / view.scale,
    ];
  }
  function snappedWorldPointAtUV(uvx, uvy) {
    var col = Math.floor(uvx * canvas.height + 0.5 * canvas.width);
    var row = Math.floor(uvy * canvas.height + 0.5 * canvas.height);
    var point = worldPointAtUV((col + 0.5 - 0.5 * canvas.width) / canvas.height, (row + 0.5 - 0.5 * canvas.height) / canvas.height);
    point.cell = col + "," + row;
    return point;
  }
  function worldPointDelta(a, b, axis) {
    return (b[axis] - a[axis]) + ((b[axis + "Lo"] || 0) - (a[axis + "Lo"] || 0));
  }
  function lerpWorldPoint(a, b, t) {
    var px = ddAddNumber(a.x, a.xLo || 0, worldPointDelta(a, b, "x") * t);
    var py = ddAddNumber(a.y, a.yLo || 0, worldPointDelta(a, b, "y") * t);
    return { x: px[0], y: py[0], xLo: px[1], yLo: py[1] };
  }

  // ---- Progressive refinement state ----
  // Declared here: markDirty() runs from setup before the ladder's vars exist.
  // stride: current level's spacing in full-res px; sublattice: 0 base, else 1-3.
  var progressive = {
    stride: 0,          // 0 = nothing started yet; set on the first step after a reset
    sublattice: 1,      // 1..3, which of the level's three new sub-lattices is next
    band: 0,            // next un-drawn row of the current sub-lattice's target
    complete: false,
    accumStride: 0,     // spacing of the data currently sitting in the accumulator
    // 0 while the ladder runs; then how many whole-screen samples averaged.
    aaSample: 0,
    // Sliced rendering only: the tile still running, and its row offset.
    tile: null,
    tileX: 0,
  };

  // ---- Picture reuse (Settings > Reuse Last Picture) ----
  // A full-res copy of the best picture (`source`) and its mapping onto the run
  // (`run`, reusePlanRun): a PREVIEW for any view change (presentWithSource), and
  // EXACT reuse for a pan, snapped to whole device pixels (reuseFillCovered).
  var reuseEnabled = false;
  var reuse = {
    source: null,        // {tex, fbo, width, height}, full resolution
    center: null,        // the view the source is a picture of...
    scale: 0,
    stride: 0,           // ...the spacing of its samples, in its own pixels...
    aaRect: null,
    look: "",            // ...and the look and precision it was rendered with
    precision: "",
    // What the accumulator holds a picture OF; null when playback painted it.
    image: null,
    // How the source maps onto the run in progress; null when it doesn't.
    run: null,
    // The fractions of a device pixel that snapping a pan has set aside.
    panCarryX: 0,
    panCarryY: 0,
  };
  var sceneGeneration = 0;
  // Below this screen coverage an unbettered source is dropped anyway.
  var REUSE_KEEP_COVERAGE = 0.15;
  // Cost of a level with nothing to simulate: not 0, which reads as "done".
  var REUSE_FREE_COST = 1e-6;

  // ---- The playback timeline ----
  // `step` is what the grid shows (renderedSteps); rests at Simulation Duration.
  var timeline = {
    step: simulationSteps,
    playing: false,
    // Steps the playback clock has asked for but no draw has run yet.
    carry: 0,
    lastTickAt: 0,
    // Which view the CURRENT state texture was built for, and its steps.
    stateKey: null,
    stateStep: 0,
    // A write into the OTHER state texture that is still in flight, or null.
    pass: null,
    // Last view seen and when: playback waits for the view to hold still.
    seenKey: null,
    seenAt: 0,
    presentedKey: null,
    drawing: false,
    catchingUp: false,
    catchUpFraction: 0,
    stride: 1,
    // While `following`, the step comes from the Inspect preview's clock.
    following: false,
    followTarget: 0,
    followPlaying: false,
  };
  function renderedSteps() { return Math.min(timeline.step, simulationSteps); }

  var dirty = true;
  // Whether the canvas shows a picture of the current view: a level of it, a playback frame or its average.
  var viewPictured = false;
  // Invalidates the image, every partial refinement level and Global Stats.
  function markDirty() { dirty = true; viewPictured = false; resetProgressive(); scheduleColorSpreadCheck(); statsOnViewChanged(); }

  // ---- Choosing a precision ----
  // The float32 wall: one pixel's world distance under the ULP of the largest coordinate in play.
  function computeSceneCoordinateSpan() {
    var m = 1;
    scene.bodies.forEach(function (b) {
      m = Math.max(m, Math.abs(b.x || 0), Math.abs(b.y || 0));
    });
    return Math.max(m, scene.frameWidth || 0, scene.frameHeight || 0);
  }
  var sceneCoordinateSpan = computeSceneCoordinateSpan();
  // The wall is at ~1 ULP per pixel (clean at 3, gone by 0.3): a 20x margin. A df
  // pixel costs 5x-25x, and the crossover should happen while both passes agree.
  var DF_SWITCH_MARGIN_ULPS = 64;
  // Coarsest first; rungs above df need BigInt, so without it the ladder stops at df.
  var PRECISION_LADDER = ["f32", "df", "tf", "qf"].filter(function (precision) {
    return PhysicsDF.isSupported(precision);
  });
  var PRECISION_LABELS = {
    f32: "float32 (~7 digits)",
    df: "double-float (~15 digits)",
    tf: "triple-float (~21 digits)",
    qf: "quad-float (~28 digits)",
  };
  // Cost over float32 as one round figure (measured: df ~10x typical; tf 4x, qf 7x of that).
  var PRECISION_TITLES = { f32: "Single Precision", df: "Double Precision", tf: "Triple Precision", qf: "Quadruple Precision" };
  var PRECISION_SLOWDOWN = { df: 10, tf: 40, qf: 70 };
  var sliceSteps = {};
  var sliceCalibrated = {};
  var sliceTooHeavy = {};
  // Adaptive Substeps: the most a step may take, by precision, where that is under the scene's N.
  var substepCaps = {};
  // While a draw is timed: every pixel takes substepFloor substeps, of substepTrial at most when set.
  var substepFloor = 0, substepTrial = 0;
  var substepCapChanged = false, substepCapToast = null;
  // "auto" or a rung (the Settings override). Page state: Auto on arrival unless changed on the builder page.
  var precisionMode = sharedSettings.readPrecision(PRECISION_LADDER);

  function float32UlpAt(magnitude) {
    return Math.pow(2, Math.ceil(Math.log2(Math.max(magnitude, 1e-30))) - 24);
  }
  // The FINEST spacing the view reaches, so the choice is stable across a run. A movie still has its own height.
  function referenceHeightPx() {
    if (stillSize) return stillSize.height;
    return Math.max(canvasArea.clientHeight * gridDpr(), canvas.height, 1);
  }
  // The distance in world units between two adjacent simulated points.
  function worldPixelSpacing() { return view.scale / referenceHeightPx(); }
  // Smallest step at `precision`: 24 bits per word, words don't overlap.
  function precisionUlpAt(precision, magnitude) {
    return float32UlpAt(magnitude) * Math.pow(2, -24 * (PhysicsDF.wordsFor(precision) - 1));
  }
  // Coarsest rung with DF_SWITCH_MARGIN_ULPS of its own ULPs per `spacing`, around `center` (the view's if left out).
  function precisionForSpacing(spacing, center) {
    center = center || view.center;
    var magnitude = Math.max(Math.abs(center.x), Math.abs(center.y), sceneCoordinateSpan);
    for (var i = 0; i < PRECISION_LADDER.length; i++) {
      if (spacing >= precisionUlpAt(PRECISION_LADDER[i], magnitude) * DF_SWITCH_MARGIN_ULPS) return PRECISION_LADDER[i];
    }
    return PRECISION_LADDER[PRECISION_LADDER.length - 1];
  }
  // The builder/map transition zooms through one pixel to the default framing: pick precision for where it ends.
  var transitionScaleFloor = 0;
  function precisionSpacing() { return Math.max(view.scale, transitionScaleFloor) / referenceHeightPx(); }
  function autoPrecision() {
    var base = precisionForSpacing(precisionSpacing());
    return samplePrecisionOn ? sampledRaise(view.center.x, view.center.y, precisionSpacing(), base) : base;
  }
  function pickPrecision() {
    return precisionMode === "auto" ? autoPrecision() : precisionMode;
  }

  function updatePrecisionReadout() {
    if (!precisionReadout || !activePass) return;
    var active = effectivePrecision(), wanted = pickPrecision();
    var text = PRECISION_LABELS[active];
    if (precisionMode === "auto" && active === wanted && wanted !== precisionForSpacing(precisionSpacing())) text += ", raised by sampling";
    if (active !== wanted) {
      var name = PRECISION_LABELS[wanted].replace(/ \(.*$/, "");
      text += ", " + name + (precisionPending(wanted) ? " is compiling\u2026" : sliceTooHeavy[wanted] ? " is too slow for this scene on this GPU" : " is unavailable");
    }
    precisionReadout.textContent = text;
  }
  if (precisionSelect) {
    precisionSelect.value = precisionMode;
    // A rung this browser cannot build (see PRECISION_LADDER) is not offered.
    Array.prototype.slice.call(precisionSelect.options).forEach(function (option) {
      if (option.value !== "auto" && PRECISION_LADDER.indexOf(option.value) === -1) precisionSelect.removeChild(option);
    });
    precisionSelect.addEventListener("change", function () {
      precisionMode = precisionSelect.value;
      markDirty();
    });
  }
  // Presets set the precision too; a rung this browser can't build becomes Auto.
  function setPrecisionMode(mode) {
    precisionMode = mode === "auto" || PRECISION_LADDER.indexOf(mode) !== -1 ? mode : "auto";
    if (precisionSelect) precisionSelect.value = precisionMode;
    markDirty();
  }

  // Shared by the checkbox and the presets; switched on at the end of boot (applyPerfValues).
  function setReuseEnabled(on) {
    on = !!on;
    if (reusePictureCheckbox) reusePictureCheckbox.checked = on;
    if (on === reuseEnabled) return;
    reuseEnabled = on;
    reuse.panCarryX = reuse.panCarryY = 0;
    if (reuseEnabled) {
      if (!dirty && progressive.stride > 0) reuseNoteImage();
      return;
    }
    // Off mid-run: a reusing run drew only part of each level.
    reuse.image = null;
    reuseDropSource();
    markDirty();
  }
  if (reusePictureCheckbox) {
      // Not set from reuseEnabled here: the end of boot takes reuseEnabled from IT.
    reusePictureCheckbox.addEventListener("change", function () {
      setReuseEnabled(reusePictureCheckbox.checked);
      syncPerfPresetUI();
    });
  }

  // ---- "Those radial lines aren't real" ----
  // Both axes on one body's velocity, zoomed out past MAX_SPEED: the cap keeps
  // direction and drops length, so the region is a function of angle alone, a fan.
  var VELOCITY_CAP_TIP_MAX_ZOOM = 0.1;
  // True when both axes are one body's `a` and `b` properties.
  function inputPlaneIs(a, b) {
    var xi = scene && scene.xInput, yi = scene && scene.yInput;
    if (!xi || !yi) return false;
    if (xi.body !== yi.body) return false;
    return [xi.property, yi.property].sort().join(",") === a + "," + b;
  }
  function maybeShowVelocityCapTip() {
    if (!inputPlaneIs("vx", "vy") || DEFAULT_SCALE / view.scale > VELOCITY_CAP_TIP_MAX_ZOOM) {
      AppTips.drop("velocity-speed-cap");
      return false;
    }
    return AppTips.show("velocity-speed-cap", null);
  }

  function maybeShowMapIntroTip() {
    if (!inputPlaneIs("x", "y")) {
      AppTips.drop("map-intro");
      return false;
    }
    // Touch has no hover: point at Inspect (Point), and OK arms it.
    if (global.LayoutMode && global.LayoutMode.isMobile()) {
      return AppTips.show("map-intro", btnInspectPoint, function () {
        if (inspectArmMode !== "point") btnInspectPoint.click();
      });
    }
    var rect = canvas.getBoundingClientRect();
    return AppTips.show("map-intro", { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }

  // Which of a scene's two programs the display mode calls for.
  function wantedVariant() {
    if (!displayMode || displayMode.id === 0) return "standard";
    return displayMode.value === "ftle" ? "ftle" : "derived";
  }

  // Above float32: the sliced programs, or the single-draw one on a device
  // without float targets. Asking also STARTS the build.
  function precisionReady(precision) {
    if (precision === "f32") return true;
    if (sliceTooHeavy[precision]) return false;
    if (hasFloatColorBuffer) return !!playbackProgramsFor(precision);
    return !!requestPass(precision, wantedVariant(), false);
  }
  function precisionBuilt(precision) {
    if (precision === "f32") return true;
    if (sliceTooHeavy[precision]) return false;
    if (hasFloatColorBuffer) {
      var entry = playbackGpu.programs[precision];
      return !!entry && entry.status === "ready";
    }
    var pass = passes[passKey(precision, wantedVariant())];
    return !!pass && pass.status === "ready";
  }
  function precisionPending(precision) {
    if (precision === "f32") return false;
    if (hasFloatColorBuffer) return playbackProgramsPending(precision);
    var pass = passes[passKey(precision, wantedVariant())];
    return !!pass && pass.status === "building";
  }

  // What the zoom wants, or the finest built rung below it while that builds.
  // Anything that must agree with the picture asks this, not pickPrecision().
  function effectivePrecision() {
    if (forcedSamplePrecision) return forcedSamplePrecision;
    var wanted = pickPrecision();
    if (precisionReady(wanted)) return wanted;
    for (var i = PRECISION_LADDER.indexOf(wanted) - 1; i > 0; i--) {
      if (precisionBuilt(PRECISION_LADDER[i])) return PRECISION_LADDER[i];
    }
    return "f32";
  }

  // ---- Sample based precision (Settings > Performance > Advanced; off by default) ----
  // Once a picture finishes, 3x3 blocks of neighboring pixels across the view are sampled again. Where one scatters
  // like static, the next rung renders the same points; if its picture there differs and is calmer, the view moves up
  // a rung. Only ever raises Auto's choice. A raise holds inside its view and down to SAMPLE_RAISE_REACH times out.
  var samplePrecisionCheckbox = document.getElementById("perf-sample-precision-checkbox");
  var samplePrecisionOn = !!(samplePrecisionCheckbox && samplePrecisionCheckbox.checked);
  var SAMPLE_BLOCKS_PER_SIDE = 5;
  var SAMPLE_PAIR_GAP = 0.05;      // neighbors further apart than this (in t) disagree
  var SAMPLE_STATIC_PAIRS = 6;     // of a 3x3 block's 12 neighbor pairs: an edge crosses about 3
  var SAMPLE_RUNG_CHANGE = 0.05;   // mean change in t over the static blocks that counts as a different picture
  var SAMPLE_SETTLE_MS = 300;
  var SAMPLE_RAISE_REACH = 2;
  var precisionRaises = [];        // { precision, spacing, x, y, halfWidth, halfHeight }
  var sampleCheck = null;          // the view being checked, or the last one checked
  var forcedSamplePrecision = null;

  function rungAbove(precision) {
    var i = PRECISION_LADDER.indexOf(precision);
    return i >= 0 && i + 1 < PRECISION_LADDER.length ? PRECISION_LADDER[i + 1] : null;
  }
  function higherRung(a, b) { return PRECISION_LADDER.indexOf(b) > PRECISION_LADDER.indexOf(a) ? b : a; }
  // The highest raise covering a view at (x, y) whose pixels are `spacing` apart, never below `base`.
  function sampledRaise(x, y, spacing, base) {
    var best = base;
    precisionRaises.forEach(function (r) {
      if (spacing <= r.spacing * SAMPLE_RAISE_REACH && Math.abs(x - r.x) <= r.halfWidth && Math.abs(y - r.y) <= r.halfHeight) {
        best = higherRung(best, r.precision);
      }
    });
    return best;
  }
  function samplePrecisionKey() {
    return [viewCenterKey(), view.scale, canvas.width, canvas.height, simulationSteps, timeline.step, sceneGeneration, wantedVariant()].join(" ");
  }
  // Each block's nine t values, one pixel apart, rendered at `precision`; null where the field can't be sampled.
  function sampleBlocks(precision) {
    var n = SAMPLE_BLOCKS_PER_SIDE, aspect = canvas.width / Math.max(1, canvas.height), spacing = worldPixelSpacing();
    var centers = [], blocks = [];
    for (var by = 0; by < n; by++) {
      for (var bx = 0; bx < n; bx++) centers.push(worldPointAtUV(((bx + 0.5) / n - 0.5) * aspect, (by + 0.5) / n - 0.5));
    }
    var saved = { x: view.center.x, xLo: view.center.xLo, y: view.center.y, yLo: view.center.yLo }, savedScale = view.scale;
    forcedSamplePrecision = precision;
    try {
      if (!canSampleField()) return null;
      for (var i = 0; i < centers.length; i++) {
        var c = centers[i];
        view.center.x = c.x; view.center.xLo = c.xLo; view.center.y = c.y; view.center.yLo = c.yLo;
        view.scale = 3 * spacing;
        var grid = sampleValueGrid(3, 3, false);
        if (!grid) return null;
        var values = [];
        for (var k = 0; k < 9; k++) values.push(grid.values[k * 4]);
        blocks.push(values);
      }
    } finally {
      forcedSamplePrecision = null;
      view.center.x = saved.x; view.center.xLo = saved.xLo; view.center.y = saved.y; view.center.yLo = saved.yLo;
      view.scale = savedScale;
    }
    return blocks;
  }
  // Values run row by row, 3 to a row.
  function blockIsStatic(values) {
    var disagree = 0;
    for (var r = 0; r < 3; r++) {
      for (var c = 0; c < 3; c++) {
        var v = values[r * 3 + c];
        if (c < 2 && valueDistance(v, values[r * 3 + c + 1]) > SAMPLE_PAIR_GAP) disagree++;
        if (r < 2 && valueDistance(v, values[r * 3 + c + 3]) > SAMPLE_PAIR_GAP) disagree++;
      }
    }
    return disagree >= SAMPLE_STATIC_PAIRS;
  }
  function staticIndices(blocks) {
    var out = [];
    blocks.forEach(function (values, i) { if (blockIsStatic(values)) out.push(i); });
    return out;
  }
  function meanBlockChange(a, b, indices) {
    var sum = 0, count = 0;
    indices.forEach(function (i) { for (var k = 0; k < a[i].length; k++) { sum += valueDistance(a[i][k], b[i][k]); count++; } });
    return count ? sum / count : 0;
  }
  // A movie still waits for its view's check.
  function samplePrecisionHolds() {
    return samplePrecisionOn && precisionMode === "auto" && !!sampleCheck && !sampleCheck.done && sampleCheck.key === samplePrecisionKey();
  }
  // A still is delivered in the same task as its finishing draw (the canvas keeps no picture): one checked later
  // asks for a fresh draw to deliver from.
  function finishSampleCheck(check) {
    check.done = true;
    if (stillJob && !check.inFinishingDraw) markDirty();
  }
  // Called once a picture finishes: check it, unless it is a stand-in or was already checked at this rung.
  function samplePrecisionAfterRun() {
    if (!samplePrecisionOn || precisionMode !== "auto") return;
    var key = samplePrecisionKey(), precision = effectivePrecision();
    if (precision !== pickPrecision()) return;
    if (sampleCheck && sampleCheck.key === key && sampleCheck.precision === precision) return;
    if (sampleCheck && sampleCheck.timer) clearTimeout(sampleCheck.timer);
    var check = sampleCheck = { key: key, precision: precision, done: false, timer: null, blocks: null, next: null, inFinishingDraw: false };
    if (stillJob) {
      check.inFinishingDraw = true;
      runSampleCheck(check);
      check.inFinishingDraw = false;
      return;
    }
    check.timer = setTimeout(function () { check.timer = null; runSampleCheck(check); }, SAMPLE_SETTLE_MS);
  }
  function sampleCheckCurrent(check) {
    return sampleCheck === check && samplePrecisionKey() === check.key && samplePrecisionOn && precisionMode === "auto";
  }
  function runSampleCheck(check) {
    if (!sampleCheckCurrent(check)) return;
    if (!stillJob && gestureInProgress(performance.now())) {
      check.timer = setTimeout(function () { check.timer = null; runSampleCheck(check); }, SAMPLE_SETTLE_MS);
      return;
    }
    var blocks = sampleBlocks(check.precision);
    check.next = rungAbove(check.precision);
    check.statics = blocks ? staticIndices(blocks) : [];
    if (!blocks || !check.next || !check.statics.length) { finishSampleCheck(check); return; }
    check.blocks = blocks;
    waitForNextRung(check);
  }
  // Asking for the next rung also starts its build; the same points are sampled at it once it lands.
  function waitForNextRung(check) {
    if (!sampleCheckCurrent(check)) return;
    var next = check.next, entry = hasFloatColorBuffer ? playbackGpu.programs[next] : null;
    precisionReady(next);
    if (sliceTooHeavy[next] || (entry && entry.status === "failed")) { finishSampleCheck(check); return; }
    if (!precisionBuilt(next)) {
      check.timer = setTimeout(function () { check.timer = null; waitForNextRung(check); }, 150);
      return;
    }
    // Different there, and calmer: equally static at the next rung is the scene's own chaos, not rounding.
    var above = sampleBlocks(next), calmer = above && check.statics.filter(function (i) { return !blockIsStatic(above[i]); }).length > 0;
    if (above && calmer && meanBlockChange(check.blocks, above, check.statics) > SAMPLE_RUNG_CHANGE) {
      var aspect = canvas.width / Math.max(1, canvas.height);
      precisionRaises.push({ precision: next, spacing: worldPixelSpacing(), x: view.center.x, y: view.center.y,
        halfWidth: view.scale * aspect / 2, halfHeight: view.scale / 2 });
      check.done = true;
      markDirty();
      updatePrecisionReadout();
      return;
    }
    finishSampleCheck(check);
  }
  function setSamplePrecision(on) {
    on = !!on;
    if (samplePrecisionCheckbox) samplePrecisionCheckbox.checked = on;
    if (on === samplePrecisionOn) return;
    samplePrecisionOn = on;
    if (sampleCheck && sampleCheck.timer) clearTimeout(sampleCheck.timer);
    sampleCheck = null;
    if (!on) precisionRaises = [];
    markDirty();
  }
  if (samplePrecisionCheckbox) samplePrecisionCheckbox.addEventListener("change", function () { setSamplePrecision(samplePrecisionCheckbox.checked); });

  // Start the next rung's build this many margins early: several wheel notches.
  var DF_PREWARM_FACTOR = 16;
  function prewarmPasses() {
    if (precisionMode !== "auto") return;
    precisionReady(precisionForSpacing(precisionSpacing() / DF_PREWARM_FACTOR));
  }

  // The hover replay's program, built as soon as the map draws at an extended precision, so its pipeline build
  // pauses the screen beside the map's own instead of on the first hover. Skipped where the GPU is weak or no one hovers.
  var hoverWarm = { key: null, compiled: null };
  var inMovieEngine = (function () {
    try { return !!global.frameElement && global.frameElement.id === "engine" && !(global.LayoutMode && global.LayoutMode.challengeKind()); }
    catch (err) { return false; }
  })();
  function prewarmHoverProgram() {
    var precision = effectivePrecision();
    if (!PhysicsDF.isExtended(precision) || inMovieEngine || (global.LayoutMode && global.LayoutMode.isConstrained())) return;
    var key = sceneGeneration + " " + precision;
    if (hoverWarm.key !== key) {
      hoverWarm.key = key;
      try {
        hoverWarm.compiled = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, 0, 0, hoverStepCount(), precision, 0, 0);
      } catch (err) {
        hoverWarm.compiled = null; // a hover reports it
      }
    }
    if (hoverWarm.compiled && !PhysicsGPU.trajectoryProgramPending(hoverWarm.compiled)) hoverWarm.compiled = null;
  }

  // Binds the single-draw program; above float32 only float-texture-less devices use it.
  function useCurrentPass() {
    var variant = wantedVariant();
    var precision = effectivePrecision();
    var pass = null;
    if (precision !== "f32" && !hasFloatColorBuffer) pass = requestPass(precision, variant, false);
    if (!pass) pass = requestPass("f32", variant, true);
    // A derived program that won't build still leaves the field itself.
    if (!pass) pass = requestPass("f32", "standard", true);
    if (!pass) return null;
    if (pass !== activePass) {
      activePass = pass;
      updatePrecisionReadout();
    }
    gl.useProgram(pass.program);
    bindQuad(pass.posLoc);
    return pass;
  }

  // View-only preference, never saved: a uniform flipped and redrawn.
  var colorZoomEnabled = false;
  var lowSaturationEnabled = false;

  // ---- Display mode ----
  // `samples`: simulations per pixel. `value` is also the thumbnail filename.
  // ids are the GLSL MODE_* constants. A blurb over ~5 wrapped lines drives row height.
  var DISPLAY_MODES = [
    { id: 0, value: "standard", label: "Standard", samples: 1,
      blurb: "The Output value as hue." },
    { id: 2, value: "laplacian", label: "Laplacian", samples: 5,
      blurb: "Ridges and dips by sign as hue." },
    { id: 3, value: "contours", label: "Contours", samples: 5,
      blurb: "Concentric lines of equal magnitude." },
    { id: 4, value: "ftle", label: "FTLE", samples: 5,
      blurb: "Finite-Time Lyapunov Exponent: Rate of separation between neighboring simulations as hue." },
    { id: 1, value: "gradient", label: "Gradient", samples: 5,
      blurb: "Steepness and direction of change, as brightness and hue." },
  ];
  function displayModeByValue(value) {
    for (var i = 0; i < DISPLAY_MODES.length; i++) {
      if (DISPLAY_MODES[i].value === value) return DISPLAY_MODES[i];
    }
    return DISPLAY_MODES[0];
  }
  var displayMode = DISPLAY_MODES[0];

  // Offscreen RGBA32F target for reading raw t back; made per call, never per
  // frame. rawBounces: sample with u_bounceMax = 0 to get a scaled Output's raw value.
  function createSampleTarget(w, h) {
    var texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { texture: texture, fbo: fbo, width: w, height: h };
  }

  // Shades rows [rowStart, +rowCount) of a blockWidth x blockHeight grid into the
  // first rows of `target`; banded so Global Stats never issues one watchdog-length
  // draw. Selected via u_gridOrigin (no full block texture). Restores all GL state.
  function drawSampleBand(target, blockWidth, blockHeight, rowStart, rowCount, rawBounces) {
    var slicedPrograms = hasFloatColorBuffer ? slicedProgramsForGrid() : null;
    var sampler = slicedPrograms ? null : currentSampler();
    if (!slicedPrograms && !sampler) return 0;
    rowCount = Math.min(rowCount, target.height, blockHeight - rowStart);
    if (rowCount <= 0) return 0;
    // gl.getParameter returns null once the context is lost; this is reached from a timer, so bail rather than throw.
    var prevViewport = gl.isContextLost() ? null : gl.getParameter(gl.VIEWPORT);
    if (!prevViewport) return 0;
    if (slicedPrograms) {
      drawSampleBandSliced(slicedPrograms, target, blockWidth, blockHeight, rowStart, rowCount, rawBounces);
      gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
      useCurrentPass();
      return rowCount;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.width, target.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, blockWidth, rowCount);
    gl.useProgram(sampler.program);
    gl.uniform1i(sampler.uniforms.sampleField, 1);
    setSubstepUniforms(sampler.uniforms, sampler.precision);
    // The FULL block, not the band: the shader divides by this to get uv.
    gl.uniform2f(sampler.uniforms.resolution, blockWidth, blockHeight);
    gl.uniform1f(sampler.uniforms.gridStride, 1);
    gl.uniform2f(sampler.uniforms.gridOrigin, 0, rowStart);
    setCenterUniforms(sampler.uniforms);
    setFrictionUniforms(sampler.uniforms, sampler.precision);
    gl.uniform1f(sampler.uniforms.scale, view.scale);
    // rawBounces: the bounce divisor is measured over the whole duration so colors hold while the timeline plays.
    gl.uniform1i(sampler.uniforms.maxSteps, rawBounces ? simulationSteps : renderedSteps());
    gl.uniform1i(sampler.uniforms.durationSteps, simulationSteps);
    gl.uniform1f(sampler.uniforms.bounceMax, rawBounces ? 0 : bounceMaxValue);
    bindQuad(sampler.posLoc);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
    useCurrentPass(); // render() assumes its own program/attribute state is already bound
    return rowCount;
  }

  // Reads rowCount rows of a band into `into`. readPixels is a GPU sync: an idle deadline measured around it is real.
  function readSampleBand(target, rowCount, into) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.readPixels(0, 0, target.width, rowCount, gl.RGBA, gl.FLOAT, into);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function freeSampleTarget(target) {
    if (!target) return;
    gl.deleteFramebuffer(target.fbo);
    gl.deleteTexture(target.texture);
  }

  // One-shot sampler for the small fixed-size scans; Global Stats drives drawSampleBand itself.
  function sampleValueGrid(w, h, rawBounces) {
    if (!canSampleField()) return null;
    var target = createSampleTarget(w, h);
    if (drawSampleBand(target, w, h, 0, h, rawBounces) === 0) {
      freeSampleTarget(target);
      return null;
    }
    var values = new Float32Array(w * h * 4);
    readSampleBand(target, h, values);
    freeSampleTarget(target);
    return { width: w, height: h, values: values };
  }

  // One sample per screen pixel of the view, filled a band at a time over several frames.
  // done gets { width, height, t }, t row by row from the bottom. A new request replaces the one running.
  var viewSample = null;
  var VIEW_SAMPLE_FRAME_MS = 8;
  function viewSampleKey() { return bounceMaxViewKey() + " " + renderedSteps() + " " + bounceMaxValue + " " + sceneGeneration; }

  function cancelViewSample() {
    if (!viewSample) return;
    if (viewSample.frame) cancelAnimationFrame(viewSample.frame);
    if (viewSample.shown) hideInspectToast();
    freeSampleTarget(viewSample.target);
    viewSample = null;
  }

  function sampleViewPerPixel(label, contour, done) {
    cancelViewSample();
    var h = clamp(Math.round(canvas.getBoundingClientRect().height), 2, MAX_TEXTURE_SIZE);
    var w = clamp(Math.round(h * canvas.width / canvas.height), 2, MAX_TEXTURE_SIZE);
    // Global Stats' band size: half the ladder's pixel budget, capped.
    var bandRows = clamp(Math.floor(ladderBudget.budget / 2 / w), 1, Math.min(h, Math.max(1, Math.floor(STATS_MAX_BAND_SAMPLES / w))));
    viewSample = {
      key: viewSampleKey(), label: label, contour: contour, done: done, grid: { width: w, height: h, t: new Float32Array(w * h) }, row: 0,
      target: createSampleTarget(w, bandRows), bandRows: bandRows, bandBuffer: new Float32Array(w * bandRows * 4), frame: 0, shown: false,
    };
    sampleViewBands(viewSample);
  }

  // Bands for about VIEW_SAMPLE_FRAME_MS a frame; readSampleBand waits on the GPU, so the time is real.
  function sampleViewBands(run) {
    run.frame = 0;
    if (run !== viewSample) return;
    if (run.key !== viewSampleKey()) {
      cancelViewSample();
      showInspectToast("The map changed, click again");
      return;
    }
    var grid = run.grid, start = performance.now();
    while (run.row < grid.height) {
      var drawn = drawSampleBand(run.target, grid.width, grid.height, run.row, run.bandRows, false);
      if (drawn === 0) {
        cancelViewSample();
        showInspectToast("The map can't be measured at this precision");
        return;
      }
      readSampleBand(run.target, drawn, run.bandBuffer);
      for (var i = 0; i < drawn * grid.width; i++) grid.t[run.row * grid.width + i] = run.bandBuffer[i * 4];
      run.row += drawn;
      if (run.row < grid.height && performance.now() - start > VIEW_SAMPLE_FRAME_MS) {
        showInspectToast(run.label + " " + Math.floor(100 * run.row / grid.height) + "%");
        run.shown = true;
        run.frame = requestAnimationFrame(function () { sampleViewBands(run); });
        return;
      }
    }
    cancelViewSample();
    run.done(grid);
  }

  // Trick Shot: whether the rendered pixel under (clientX, clientY) is in the goal region, by sampling the
  // field at that pixel's own world point. Null while nothing can measure (or without a goal).
  function goalAtPixel(clientX, clientY) {
    if (!challengeGoalOrder(scene, PhysicsEngine.outputBodyIndices(scene.output))) return null;
    var rect = canvas.getBoundingClientRect();
    var col = Math.floor((clientX - rect.left) * (canvas.width / rect.width));
    var row = Math.floor((rect.bottom - clientY) * (canvas.height / rect.height));
    var point = worldPointAtUV((col + 0.5 - 0.5 * canvas.width) / canvas.height, (row + 0.5 - 0.5 * canvas.height) / canvas.height);
    var saved = { x: view.center.x, xLo: view.center.xLo, y: view.center.y, yLo: view.center.yLo };
    var sample = null;
    view.center.x = point.x; view.center.xLo = point.xLo; view.center.y = point.y; view.center.yLo = point.yLo;
    try {
      sample = sampleValueGrid(1, 1, false);
    } finally {
      view.center.x = saved.x; view.center.xLo = saved.xLo; view.center.y = saved.y; view.center.yLo = saved.yLo;
    }
    return sample ? sample.values[0] < 0 : null;
  }
  global.FractalGrid.goalAt = goalAtPixel;

  // ---- Superlatives: largest/smallest/rarest/sharpest-edge point in the view, locked as Inspect points ----
  // Circular outputs need a wraparound-aware distance (t=0.99 and t=0.02 are close).
  function valueDistance(a, b) {
    // Basins are categories: different or not.
    if (isBasinOutput()) return Math.floor(a * basinBands()) === Math.floor(b * basinBands()) ? 0 : 1;
    var d = Math.abs(a - b);
    return isCircularOutput ? Math.min(d, 1 - d) : d;
  }

  // t=0 and t=1 coincide on a circular output, so comparisons straddling that seam are skipped.
  var WRAP_BORDER_EPSILON = 0.15;
  function wrapBorderSide(t) {
    if (!isCircularOutput) return null;
    if (t < WRAP_BORDER_EPSILON) return "low";
    if (t > 1 - WRAP_BORDER_EPSILON) return "high";
    return null;
  }
  function pairCrossesWrapBorder(a, b) {
    var sideA = wrapBorderSide(a), sideB = wrapBorderSide(b);
    return sideA !== null && sideB !== null && sideA !== sideB;
  }

  // Mirrors buildFragmentShader's uv/world formula; gl_FragCoord is bottom-left like readPixels, so no Y-flip.
  function sampleCoordToWorld(grid, col, row) {
    var uvx = (col + 0.5 - 0.5 * grid.width) / grid.height;
    var uvy = (row + 0.5 - 0.5 * grid.height) / grid.height;
    return worldPointAtUV(uvx, uvy);
  }

  // A separate seam from the OUTPUT wrap: the INPUT position is settled into the frame before simulating, so
  // adjacent samples straddling a reset start far apart. Detected from the computed initial state.
  function initialStateAt(worldX, worldY) {
    try {
      return PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldX, worldY);
    } catch (err) {
      return null;
    }
  }

  // Adjacent samples' starts differ by a tiny amount; a jump near a frame dimension can only be the settle wrap.
  function inputStateCrossesSeam(a, b) {
    if (!a || !b) return false;
    for (var i = 0; i < a.bodies.length; i++) {
      var ba = a.bodies[i], bb = b.bodies[i];
      if (scene.frameWidth && Math.abs(ba.x - bb.x) > scene.frameWidth / 2) return true;
      if (scene.frameHeight && Math.abs(ba.y - bb.y) > scene.frameHeight / 2) return true;
    }
    return false;
  }

  // seam(i, j): whether neighboring samples i and j start on opposite sides of a frame edge.
  // Starts are found on every SEAM_BLOCK-th sample; only blocks whose corners straddle a seam look at every sample.
  var SEAM_BLOCK = 8;
  function sampleSeams(grid) {
    if (!PhysicsEngine.wrapsAtEdges(scene)) return function () { return false; };
    var w = grid.width, h = grid.height, states = {}, blocks = {};
    function stateOf(c, r) {
      var i = r * w + c;
      if (!(i in states)) {
        var p = sampleCoordToWorld(grid, c, r);
        states[i] = initialStateAt(p.x, p.y);
      }
      return states[i];
    }
    function blockHasSeam(bc, br) {
      var key = br * w + bc;
      if (!(key in blocks)) {
        var c0 = bc * SEAM_BLOCK, c1 = Math.min(c0 + SEAM_BLOCK, w - 1), r0 = br * SEAM_BLOCK, r1 = Math.min(r0 + SEAM_BLOCK, h - 1);
        var a = stateOf(c0, r0), b = stateOf(c1, r0), c = stateOf(c0, r1), d = stateOf(c1, r1);
        blocks[key] = inputStateCrossesSeam(a, b) || inputStateCrossesSeam(a, c) || inputStateCrossesSeam(a, d) ||
          inputStateCrossesSeam(b, c) || inputStateCrossesSeam(b, d) || inputStateCrossesSeam(c, d);
      }
      return blocks[key];
    }
    return function (i, j) {
      var ci = i % w, ri = (i - ci) / w, cj = j % w, rj = (j - cj) / w;
      if (!blockHasSeam(Math.floor(Math.min(ci, cj) / SEAM_BLOCK), Math.floor(Math.min(ri, rj) / SEAM_BLOCK))) return false;
      return inputStateCrossesSeam(stateOf(ci, ri), stateOf(cj, rj));
    };
  }

  function findExtremeT(grid, wantMax) {
    var best = wantMax ? -Infinity : Infinity, bestIndex = 0;
    for (var i = 0; i < grid.t.length; i++) {
      var v = grid.t[i];
      if (wantMax ? v > best : v < best) { best = v; bestIndex = i; }
    }
    return bestIndex;
  }

  // Rarest = least like its 8 neighbors (mean valueDistance, maximized); neighbors across either seam are skipped.
  function findRarest(grid, seam) {
    var w = grid.width, h = grid.height, t = grid.t;
    var bestScore = -Infinity, bestIndex = 0, near = [];
    function score(i, skipSeams) {
      var sum = 0, count = 0;
      for (var k = 0; k < near.length; k++) {
        var n = near[k];
        if (pairCrossesWrapBorder(t[i], t[n])) continue;
        if (skipSeams && seam(i, n)) continue;
        sum += valueDistance(t[i], t[n]);
        count++;
      }
      return count > 0 ? sum / count : 0;
    }
    for (var row = 0; row < h; row++) {
      for (var col = 0; col < w; col++) {
        var i = row * w + col;
        near.length = 0;
        for (var dr = -1; dr <= 1; dr++) {
          for (var dc = -1; dc <= 1; dc++) {
            if ((dr !== 0 || dc !== 0) && col + dc >= 0 && col + dc < w && row + dr >= 0 && row + dr < h) near.push(i + dr * w + dc);
          }
        }
        // No mean is above the largest neighbor distance, so seams are checked only where that could win.
        var bound = 0;
        for (var k = 0; k < near.length; k++) bound = Math.max(bound, valueDistance(t[i], t[near[k]]));
        if (bound <= bestScore) continue;
        var s = score(i, true);
        if (s > bestScore) { bestScore = s; bestIndex = i; }
      }
    }
    return bestIndex;
  }

  // Most different adjacent pair; checking right and down neighbors visits each edge once.
  function findSharpestEdge(grid, seam) {
    var w = grid.width, h = grid.height, t = grid.t;
    var bestScore = -Infinity, best = null;
    function consider(i, j) {
      if (pairCrossesWrapBorder(t[i], t[j])) return;
      var d = valueDistance(t[i], t[j]);
      if (d > bestScore && !seam(i, j)) { bestScore = d; best = [i, j]; }
    }
    for (var row = 0; row < h; row++) {
      for (var col = 0; col < w; col++) {
        var i = row * w + col;
        if (col + 1 < w) consider(i, i + 1);
        if (row + 1 < h) consider(i, i + w);
      }
    }
    return best;
  }

  function sampleIndexToWorld(grid, i) {
    return sampleCoordToWorld(grid, i % grid.width, Math.floor(i / grid.width));
  }

  function runSuperlative(kind) {
    if (MAX_INSPECT_POINTS - reservedPointCount() < (kind === "edge" ? 2 : 1)) {
      toastInspectFull(false);
      return;
    }
    if (!canSampleField()) return;
    sampleViewPerPixel("Searching the map", false, function (grid) {
      if (kind === "largest" || kind === "smallest") {
        lockPointAt(sampleIndexToWorld(grid, findExtremeT(grid, kind === "largest")));
      } else if (kind === "rarest") {
        lockPointAt(sampleIndexToWorld(grid, findRarest(grid, sampleSeams(grid))));
      } else {
        var pair = findSharpestEdge(grid, sampleSeams(grid));
        if (pair) lockPoints([sampleIndexToWorld(grid, pair[0]), sampleIndexToWorld(grid, pair[1])]);
      }
    });
  }

  // Where Sharpest Pair would land, in client pixels, from a coarse sample; nothing is inspected.
  var ZOOM_TIP_SAMPLE_LONG_SIDE = 200;
  function sharpestPairClientPoint() {
    var aspect = canvasArea.clientHeight > 0 ? canvasArea.clientWidth / canvasArea.clientHeight : 1;
    var w = aspect >= 1 ? ZOOM_TIP_SAMPLE_LONG_SIDE : Math.max(1, Math.round(ZOOM_TIP_SAMPLE_LONG_SIDE * aspect));
    var h = aspect >= 1 ? Math.max(1, Math.round(ZOOM_TIP_SAMPLE_LONG_SIDE / aspect)) : ZOOM_TIP_SAMPLE_LONG_SIDE;
    var sample = sampleValueGrid(w, h);
    if (!sample) return null;
    var grid = { width: w, height: h, t: new Float32Array(w * h) };
    for (var i = 0; i < w * h; i++) grid.t[i] = sample.values[i * 4];
    var pair = findSharpestEdge(grid, sampleSeams(grid));
    if (!pair) return null;
    var rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + ((pair[0] % w + pair[1] % w) / 2 + 0.5) / w * rect.width,
      y: rect.bottom - ((Math.floor(pair[0] / w) + Math.floor(pair[1] / w)) / 2 + 0.5) / h * rect.height,
    };
  }

  // After a first inspected point, once the picture is finished.
  function maybeShowZoomInTip() {
    if (!AppTips.doneAt("inspected-point") || timeline.playing || renderedSteps() < simulationSteps) return false;
    if (!AppTips.ready("zoom-in")) return false;
    var spot = sharpestPairClientPoint();
    return !!spot && AppTips.show("zoom-in", spot);
  }

  // Smallest arc of the color wheel holding every t: 1 minus the largest gap (t=0 and t=1 coincide).
  function circularSpread(values) {
    if (values.length === 0) return 0;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var maxGap = 1 - sorted[sorted.length - 1] + sorted[0]; // the gap that wraps through t=1/t=0
    for (var i = 1; i < sorted.length; i++) {
      maxGap = Math.max(maxGap, sorted[i] - sorted[i - 1]);
    }
    return 1 - maxGap;
  }

  var COLOR_SPREAD_SUGGEST_THRESHOLD = 0.2; // 20% of the full output range
  var COLOR_SPREAD_CHECK_DELAY_MS = 500; // debounced off markDirty, only check once the view settles, not on every drag tick
  var colorSpreadCheckTimer = null;

  function colorZoomTipApplies() {
    if (colorZoomEnabled || !AppTips.canShow("color-zoom") || global.AppMode.isSimple()) return false;
    // Trick Shot and Lyapunov frames hide the Display card.
    var challenge = global.LayoutMode && global.LayoutMode.challengeKind();
    return challenge !== "trick" && challenge !== "lyap";
  }

  function checkColorSpreadAndMaybeSuggestColorZoom() {
    if (!colorZoomTipApplies()) return;
    // Only about the finished picture: partway along the timeline a narrow spread is often just early.
    if (timeline.playing || renderedSteps() < simulationSteps) return;
    startColorSpreadProbe();
  }

  function suggestColorZoomFrom(sample) {
    if (!colorZoomTipApplies()) return;
    var values = [];
    for (var i = 0; i < sample.length; i += 4) values.push(sample[i]);
    if (circularSpread(values) > COLOR_SPREAD_SUGGEST_THRESHOLD) {
      AppTips.drop("color-zoom");
    } else if (AppTips.ready("color-zoom")) {
      displayMenu.set(true);
      AppTips.show("color-zoom", colorZoomCheckbox, function () {
        colorZoomCheckbox.checked = true;
        colorZoomCheckbox.dispatchEvent(new Event("change"));
      });
    }
  }

  // The tip's sample: one slice draw a frame, read back behind a fence. A view change drops it.
  var colorSpreadProbe = null;
  function colorSpreadKey() { return bounceMaxViewKey() + " " + renderedSteps() + " " + bounceMaxValue + " " + sceneGeneration; }

  function startColorSpreadProbe() {
    dropColorSpreadProbe();
    if (!canSampleField()) return;
    var n = SAMPLE_SIZE;
    var probe = { key: colorSpreadKey(), target: createSampleTarget(n, n), job: null, entry: null, sync: null, pbo: null,
      values: new Float32Array(n * n * 4) };
    colorSpreadProbe = probe;
    var programs = slicedProgramsForGrid();
    if (programs) {
      probe.entry = playbackGpu.programs[effectivePrecision()];
      // Its own state pair: "sampler" starts and finishes in one call.
      probe.job = beginSliceJob("tip", programs, { cols: n, rows: n, stencil: 1, tileX: 0, tileY: 0,
        stride: 1, originX: 0, originY: 0, resW: n, resH: n, totalSteps: renderedSteps() });
    } else if (drawSampleBand(probe.target, n, n, 0, n) > 0) {
      readColorSpreadLater(probe);
    } else {
      dropColorSpreadProbe();
    }
  }

  function readColorSpreadLater(probe) {
    probe.pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, probe.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, probe.values.byteLength, gl.STREAM_READ);
    gl.bindFramebuffer(gl.FRAMEBUFFER, probe.target.fbo);
    gl.readPixels(0, 0, probe.target.width, probe.target.height, gl.RGBA, gl.FLOAT, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    probe.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  function dropColorSpreadProbe() {
    var probe = colorSpreadProbe;
    if (!probe) return;
    colorSpreadProbe = null;
    if (probe.sync) gl.deleteSync(probe.sync);
    if (probe.pbo) gl.deleteBuffer(probe.pbo);
    if (probe.job) releaseSliceState("tip");
    freeSampleTarget(probe.target);
  }

  // Every frame, from the render loop.
  function pumpColorSpreadProbe() {
    var probe = colorSpreadProbe;
    if (!probe) return;
    // A moved view, or programs rebuilt under it, makes it worthless.
    if (probe.key !== colorSpreadKey() || (probe.entry && playbackGpu.programs[effectivePrecision()] !== probe.entry)) {
      dropColorSpreadProbe();
      return;
    }
    if (probe.sync) {
      if (gl.getSyncParameter(probe.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, probe.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, probe.values);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      var values = probe.values;
      dropColorSpreadProbe();
      suggestColorZoomFrom(values);
      return;
    }
    var prevViewport = gl.getParameter(gl.VIEWPORT);
    var job = probe.job;
    advanceSliceJob(job, sliceSteps[effectivePrecision()] || SLICE_STEPS_MIN);
    if (job.done >= job.spec.totalSteps) {
      resolveSliceJob(job, probe.target.fbo, 0, 0, { sample: true, bounceMax: bounceMaxValue });
      readColorSpreadLater(probe);
    }
    gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
    useCurrentPass();
  }

  // Simple Mode only, once the user has zoomed, inspected a point and a line, and mapped two different scenes,
  // or has had the page open a minute and been to the map.
  var advancedModeLabel = document.querySelector('#mode-switch [data-mode="advanced"]');
  var ADVANCED_MODE_TIP_FACTS = ["zoomed", "inspected-point", "inspected-line", "mapped-two-scenes"];
  var ADVANCED_MODE_TIP_PAGE_MS = 60000;
  function maybeShowAdvancedModeTip() {
    var explored = ADVANCED_MODE_TIP_FACTS.every(function (id) { return AppTips.doneAt(id); });
    var lingered = performance.now() >= ADVANCED_MODE_TIP_PAGE_MS && !!AppTips.doneAt("visited-map");
    if (!global.AppMode.isSimple() || !(explored || lingered)) {
      AppTips.drop("advanced-mode");
      return false;
    }
    if (!AppTips.ready("advanced-mode")) return false;
    settingsMenu.set(true);
    if (AppTips.show("advanced-mode", advancedModeLabel, function () { global.AppMode.set("advanced"); })) return true;
    scheduleColorSpreadCheck(); // a docked card is sized after this task
    return false;
  }
  // The minute passing is no event of its own.
  setTimeout(function () {
    if (AppTips.view() === "grid" && !AppTips.showing()) scheduleColorSpreadCheck();
  }, Math.max(0, ADVANCED_MODE_TIP_PAGE_MS - performance.now()));

  // Planet Mode at zoom 150 or more, substeps off: opens Settings at the slider, and OK sets it to 32.
  var ADAPTIVE_SUBSTEPS_TIP_ZOOM = 150;
  var adaptiveSubstepsField = document.getElementById("adaptive-substeps-field");
  var ADAPTIVE_SUBSTEPS_TIP_N = 32;
  function maybeShowAdaptiveSubstepsTip() {
    if (!scene || !scene.mutualGravity || PhysicsEngine.substepsOf(scene) || global.AppMode.isSimple() ||
        DEFAULT_SCALE / view.scale < ADAPTIVE_SUBSTEPS_TIP_ZOOM) {
      AppTips.drop("adaptive-substeps");
      return false;
    }
    if (!AppTips.ready("adaptive-substeps")) return false;
    settingsMenu.set(true);
    adaptiveSubstepsField.scrollIntoView({ block: "nearest" });
    if (AppTips.show("adaptive-substeps", adaptiveSubstepsField, function () {
      global.AdaptiveSubsteps.set(ADAPTIVE_SUBSTEPS_TIP_N);
    })) return true;
    scheduleColorSpreadCheck();
    return false;
  }

  // One popover, so tips run in priority order: the speed cap explains a collapsed spread; Color Zoom does not.
  function checkSettledViewTips() {
    if (maybeShowMapIntroTip() || maybeShowVelocityCapTip() || maybeShowAdaptiveSubstepsTip() || maybeShowZoomInTip() ||
        maybeShowAdvancedModeTip()) return;
    checkColorSpreadAndMaybeSuggestColorZoom();
  }

  function scheduleColorSpreadCheck() {
    if (colorSpreadCheckTimer) clearTimeout(colorSpreadCheckTimer);
    colorSpreadCheckTimer = setTimeout(function () {
      colorSpreadCheckTimer = null;
      checkSettledViewTips();
    }, COLOR_SPREAD_CHECK_DELAY_MS);
  }
  // Arriving on the map, or a tip answered, can let the next tip show.
  AppTips.onChange(function () {
    if (AppTips.view() === "grid" && !AppTips.showing()) scheduleColorSpreadCheck();
  });

  // Bounce-count divisor: the largest count in the view, from a small offscreen float sample over the whole
  // duration. Measured once per VIEW change (beginProgressive): a mid-refinement re-measure would shift every hue.
  // Cumulative Rotation uses the largest turn either way.
  var BOUNCE_MAX_SAMPLE_SIZE = 32;

  // Never 0: an all-quiet view would divide by zero.
  function viewMaxOf(values) {
    var max = 0;
    for (var i = 0; i < values.length; i += 4) max = Math.max(max, Math.abs(values[i]));
    return Math.max(isTotalRotationOutput ? TAU / 360 : 1, max);
  }

  // The view-scaled Outputs' scale moves only part of the way to each new measurement, so it doesn't jump between views.
  var VIEW_SCALE_KEEP = 0.7;
  var viewScaleSet = false;
  // A tile of a larger still uses the whole picture's scale (renderStill's colorScale) instead of measuring its own.
  var heldColorScale = null;
  function easedViewMax(max) {
    var eased = viewScaleSet ? VIEW_SCALE_KEEP * bounceMaxValue + (1 - VIEW_SCALE_KEEP) * max : max;
    viewScaleSet = true;
    return eased;
  }

  // Asynchronous (PBO behind a fence): it runs every frame of a drag, and a readPixels stall hitched each one.
  var bounceMaxProbe = { target: null, pbo: null, sync: null, key: null, measuredKey: null,
    values: new Float32Array(BOUNCE_MAX_SAMPLE_SIZE * BOUNCE_MAX_SAMPLE_SIZE * 4) };

  function bounceMaxViewKey() {
    return [viewCenterKey(), view.scale, canvas.width, canvas.height, simulationSteps, effectivePrecision()].join(" ") +
      (frictionUniform ? " " + drawnFriction() : "");
  }

  function requestBounceMax() {
    if (heldColorScale !== null) return;
    var key = bounceMaxViewKey();
    // Already measured, or being measured, for this view.
    if (key === bounceMaxProbe.measuredKey || (bounceMaxProbe.sync && key === bounceMaxProbe.key)) return;
    if (!canSampleField()) return; // no float targets to measure into: keep what we had
    var n = BOUNCE_MAX_SAMPLE_SIZE;
    if (!bounceMaxProbe.target) bounceMaxProbe.target = createSampleTarget(n, n);
    if (drawSampleBand(bounceMaxProbe.target, n, n, 0, n, true) === 0) return;
    if (bounceMaxProbe.sync) { gl.deleteSync(bounceMaxProbe.sync); bounceMaxProbe.sync = null; }
    if (!bounceMaxProbe.pbo) {
      bounceMaxProbe.pbo = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, bounceMaxProbe.pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, bounceMaxProbe.values.byteLength, gl.STREAM_READ);
    } else {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, bounceMaxProbe.pbo);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, bounceMaxProbe.target.fbo);
    gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    bounceMaxProbe.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    bounceMaxProbe.key = key;
    gl.flush();
  }

  // Every frame, from the render loop.
  function pollBounceMax() {
    if (!bounceMaxProbe.sync) return;
    if (gl.getSyncParameter(bounceMaxProbe.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return;
    gl.deleteSync(bounceMaxProbe.sync);
    bounceMaxProbe.sync = null;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, bounceMaxProbe.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bounceMaxProbe.values);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    // A stale view's measurement says nothing; the move queued its own.
    if (bounceMaxProbe.key !== bounceMaxViewKey() || heldColorScale !== null) return;
    bounceMaxProbe.measuredKey = bounceMaxProbe.key;
    var max = easedViewMax(viewMaxOf(bounceMaxProbe.values));
    // A still held for this measurement needs a fresh draw to deliver from.
    if (max !== bounceMaxValue || (stillJob && progressive.complete)) {
      bounceMaxValue = max;
      markDirty();
    }
  }

  // Blocking form, for the one caller that cannot draw a first frame without it.
  function findBounceMax() {
    var grid = sampleValueGrid(BOUNCE_MAX_SAMPLE_SIZE, BOUNCE_MAX_SAMPLE_SIZE, true);
    if (!grid) return bounceMaxValue; // no float-texture support: keep whatever we had
    return easedViewMax(viewMaxOf(grid.values));
  }

  // Draws one sub-lattice: rendered pixel (i, j) carries full-res pixel (i*stride + originX, j*stride + originY).
  // ---- FTLE scale ----
  // JS twin of the GLSL ftleDelta: the moving bodies' state difference between scenes p and m.
  function ftleMotionDelta(p, m) {
    var d = [];
    p.bodies.forEach(function (bp, i) {
      var bm = m.bodies[i];
      if (bp.isAnchored) return;
      var dx = bp.x - bm.x, dy = bp.y - bm.y;
      if (scene.edgeMode === "wrap") {
        dx -= scene.frameWidth * Math.floor(dx / scene.frameWidth + 0.5);
        dy -= scene.frameHeight * Math.floor(dy / scene.frameHeight + 0.5);
      }
      d.push(dx, dy, (bp.vx - bm.vx) * FTLE_VELOCITY_SECONDS, (bp.vy - bm.vy) * FTLE_VELOCITY_SECONDS);
      if (bp.type === "circle") return;
      var half = bp.length / 2, da = bp.angle - bm.angle;
      da -= 2 * Math.PI * Math.floor(da / (2 * Math.PI) + 0.5);
      var am = bm.angle, ap = am + da, chord = 2 * half * Math.sin(0.5 * da);
      d.push(-chord * Math.sin(am + 0.5 * da), chord * Math.cos(am + 0.5 * da),
        half * FTLE_VELOCITY_SECONDS * ((bm.w || 0) * Math.sin(am) - (bp.w || 0) * Math.sin(ap)),
        half * FTLE_VELOCITY_SECONDS * ((bp.w || 0) * Math.cos(ap) - (bm.w || 0) * Math.cos(am)));
    });
    return d;
  }
  // Largest stretch per map unit of the starting states, near the authored start.
  // Parameter Inputs (radius, length) move no state at the start: 1 then.
  var ftleInitFor = null, ftleInitValue = 1;
  function ftleInitStretch() {
    if (ftleInitFor === scene) return ftleInitValue;
    var h = 0.5, offset = PhysicsGridCodegen.computeOffsetSceneNumeric;
    var c1 = ftleMotionDelta(offset(scene, h, 0), offset(scene, -h, 0));
    var c2 = ftleMotionDelta(offset(scene, 0, h), offset(scene, 0, -h));
    var a = 0, b = 0, e = 0;
    for (var j = 0; j < c1.length; j++) { a += c1[j] * c1[j]; b += c1[j] * c2[j]; e += c2[j] * c2[j]; }
    var half = 0.5 * (a - e);
    var stretch = Math.sqrt(Math.max(0.5 * (a + e) + Math.sqrt(half * half + b * b), 0)) / (2 * h);
    ftleInitFor = scene;
    ftleInitValue = stretch > 1e-9 ? stretch : 1;
    return ftleInitValue;
  }
  // u_ftleInit: starting separation of neighbors one full-res pixel either side. u_ftleRange: the
  // log stretch at which they are a scene apart, the top of the hue ramp at this zoom.
  function setFtleUniforms(u, heightPx) {
    if (!u.ftleInit || displayMode.value !== "ftle") return;
    var init = 2 * (view.scale / (heightPx || canvas.height)) * ftleInitStretch();
    gl.uniform1f(u.ftleInit, init);
    gl.uniform1f(u.ftleRange, Math.max(1, Math.log(Math.hypot(scene.frameWidth, scene.frameHeight) / init)));
  }

  // Caller owns framebuffer/viewport/scissor. u_resolution is always the FULL-res canvas size, never the target's.
  function drawSublattice(stride, originX, originY, steps) {
    var pass = useCurrentPass();
    if (!pass) return;
    if (steps === undefined) steps = renderedSteps();
    setGridUniforms(pass, canvas.width, canvas.height, stride, originX, originY, steps, bounceMaxValue, 0);
    noteGpuActivity("grid draw " + pass.precision + " stride " + stride + ", " + steps + " steps");
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
  // A bound grid program's uniforms for a full-res picture width x height px.
  function setGridUniforms(pass, width, height, stride, originX, originY, steps, bounceMax, sampleField) {
    gl.uniform1i(pass.uniforms.sampleField, sampleField);
    setSubstepUniforms(pass.uniforms, pass.precision);
    gl.uniform2f(pass.uniforms.resolution, width, height);
    gl.uniform1f(pass.uniforms.gridStride, stride);
    gl.uniform2f(pass.uniforms.gridOrigin, originX, originY);
    setCenterUniforms(pass.uniforms);
    setFrictionUniforms(pass.uniforms, pass.precision);
    gl.uniform1f(pass.uniforms.scale, view.scale);
    gl.uniform1i(pass.uniforms.colorZoom, colorZoomEnabled ? 1 : 0);
    gl.uniform1i(pass.uniforms.lowSaturation, lowSaturationEnabled ? 1 : 0);
    gl.uniform1i(pass.uniforms.colorBlind, ColorBlind.id());
    gl.uniform1f(pass.uniforms.fadeAt, PhysicsEngine.outputColorEnds(scene, steps).fadeAt);
    gl.uniform1i(pass.uniforms.maxSteps, steps);
    gl.uniform1i(pass.uniforms.durationSteps, simulationSteps);
    gl.uniform1f(pass.uniforms.bounceMax, bounceMax);
    gl.uniform1i(pass.uniforms.displayMode, displayMode.id);
    setFtleUniforms(pass.uniforms, height);
  }

  // ---- Inspect: locked reference points played back alongside the hover ----
  // Groups: "point" (one entry), "line" (entries along a drag), "contour" (entries along a level line), "grid" (entries
  // over a dragged box). An entry is trajectoryEntry's result plus a color.
  var MAX_INSPECT_POINTS = 300;
  // each: { type, points: [...], startWorld, endWorld (line/contour/grid), contourPoints (contour only), cells (grid only) }
  var inspectedGroups = [];
  function totalInspectedPointCount() {
    var total = 0;
    for (var i = 0; i < inspectedGroups.length; i++) total += inspectedGroups[i].points.length;
    return total;
  }

  // Which drag the next gesture commits to. "point" is touch-only (no hover) and never takes the drag from panning.
  var inspectArmMode = null; // null | "point" | "line" | "contour" | "grid"
  function inspectArmTakesDrag() {
    return inspectArmMode === "line" || inspectArmMode === "grid";
  }
  function disarmInspect() {
    inspectArmMode = null;
    if (viewSample && viewSample.contour) cancelViewSample();
    btnInspectPoint.classList.remove("inspect-armed");
    btnInspectLine.classList.remove("inspect-armed");
    btnInspectContour.classList.remove("inspect-armed");
    btnInspectGrid.classList.remove("inspect-armed");
  }

  // Never reassigned, so removing a point never recolors the others; resets only once every group is gone.
  var nextColorIndex = 0;
  // Golden-angle hue step keeps successive points visually distinct.
  var INSPECT_HUE_STEP = 137.5;
  // `made` says how to remake the color when Color Blind Support changes.
  function lockedPointColor(colorIndex) {
    var made = ["point", colorIndex];
    if (ColorBlind.on()) return { fill: ColorBlind.categorical(colorIndex), stroke: "#000000", made: made };
    var hue = (colorIndex * INSPECT_HUE_STEP) % 360;
    return { fill: "hsl(" + hue + ", 100%, 50%)", stroke: "#000000", made: made };
  }

  // Points per Inspect (Line) drag, hues split evenly; the dot pool is built at the slider's max so it never resizes.
  var INSPECT_LINE_SAMPLE_MAX = 60;
  var inspectLineSampleCount = Number(document.getElementById("inspect-line-sample-count-slider").value) || 29;
  // Short of 360 so the last point never matches the first.
  var INSPECT_LINE_MAX_HUE = 324;
  function inspectLinePointColor(i, count) {
    count = count || inspectLineSampleCount;
    var made = ["line", i, count];
    // The scale from a quarter up: its dark end is lost on the map.
    if (ColorBlind.on()) return { fill: ColorBlind.css(ColorBlind.sequential(0.25 + 0.75 * (count > 1 ? i / (count - 1) : 0))), stroke: "#000000", made: made };
    var hue = count > 1 ? i * (INSPECT_LINE_MAX_HUE / (count - 1)) : 0;
    return { fill: "hsl(" + hue + ", 100%, 50%)", stroke: "#000000", made: made };
  }
  function evenlySpacedPoints(start, end, count) {
    var points = [];
    for (var i = 0; i < count; i++) {
      var t = count > 1 ? i / (count - 1) : 0;
      points.push(lerpWorldPoint(start, end, t));
    }
    return points;
  }

  // Inspect (Grid): size squared points over the box, row by row from the drag's start corner. The plots draw an
  // INSPECT_GRID_MESH square mesh, so size - 1 is a multiple of INSPECT_GRID_MESH - 1; the points between bend it.
  var INSPECT_GRID_MESH = 5, INSPECT_GRID_MAX = 49;
  var inspectGridSize = gridSizeOf(Number(inspectGridSizeSlider.value) || 17);
  function gridSizeOf(n) {
    var step = INSPECT_GRID_MESH - 1;
    return clamp(step * Math.round((n - 1) / step) + 1, INSPECT_GRID_MESH, INSPECT_GRID_MAX);
  }
  // A grid past MAX_INSPECT_POINTS fits only with nothing else inspected.
  function gridFits(size) {
    var used = reservedPointCount();
    return used === 0 || used + size * size <= MAX_INSPECT_POINTS;
  }
  function gridWorldPoints(start, end, n) {
    var points = [];
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        var px = lerpWorldPoint(start, end, c / (n - 1)), py = lerpWorldPoint(start, end, r / (n - 1));
        points.push({ x: px.x, xLo: px.xLo, y: py.y, yLo: py.yLo });
      }
    }
    return points;
  }
  function onGridMeshLine(cell, n) {
    var every = (n - 1) / (INSPECT_GRID_MESH - 1);
    return Math.floor(cell / n) % every === 0 || cell % n % every === 0;
  }
  function gridMeshCells(n) {
    var cells = [];
    for (var cell = 0; cell < n * n; cell++) if (onGridMeshLine(cell, n)) cells.push(cell);
    return cells;
  }
  // Hue by column as along a line, light to dark by row, so a turned or flipped mesh still shows which way is which.
  function inspectGridPointColor(cell, n) {
    var col = cell % n, row = Math.floor(cell / n);
    var color = inspectLinePointColor(col, n);
    if (!ColorBlind.on()) color.fill = "hsl(" + col * (INSPECT_LINE_MAX_HUE / (n - 1)) + ", 100%, " + (72 - 30 * row / (n - 1)) + "%)";
    color.made = ["grid", cell, n];
    return color;
  }

  function remadeInspectColor(color) {
    var m = color && color.made;
    if (!m) return color;
    if (m[0] === "point") return lockedPointColor(m[1]);
    if (m[0] === "grid") return inspectGridPointColor(m[1], m[2]);
    return inspectLinePointColor(m[1], m[2]);
  }

  // World point -> CSS pixels relative to #canvas-area. gl_FragCoord is bottom-left, the DOM top-left: hence fy.
  // A caller placing many elements reads this once and passes it in: a read after each write forces a layout.
  function canvasAreaFrame() {
    var canvasRect = canvas.getBoundingClientRect();
    var areaRect = canvasArea.getBoundingClientRect();
    return { canvasRect: canvasRect, areaRect: areaRect };
  }
  function worldToCanvasAreaPixel(worldX, worldY, worldXLo, worldYLo, frame) {
    var uv = worldPointToUV({ x: worldX, y: worldY, xLo: worldXLo, yLo: worldYLo });
    var fx = uv[0] * canvas.height + 0.5 * canvas.width;
    var fy = 0.5 * canvas.height - uv[1] * canvas.height;
    var f = frame || canvasAreaFrame(), canvasRect = f.canvasRect, areaRect = f.areaRect;
    var cssX = fx * (canvasRect.width / canvas.width) + (canvasRect.left - areaRect.left);
    var cssY = fy * (canvasRect.height / canvas.height) + (canvasRect.top - areaRect.top);
    return { x: cssX, y: cssY };
  }
  function worldPointToCanvasArea(p, frame) { return worldToCanvasAreaPixel(p.x, p.y, p.xLo, p.yLo, frame); }

  // Pooled .inspect-marker per inspected point. Clicking removes the
  // WHOLE group; inspectMarkerGroupIndex is read fresh per click since slots change as points come and go.
  var inspectMarkerEls = [];
  var inspectMarkerGroupIndex = [];
  function updateInspectMarkers() {
    var visible = inspectMenu.isOpen();
    var flatPoints = [];
    inspectMarkerGroupIndex = [];
    inspectedGroups.forEach(function (group, groupIndex) {
      group.points.forEach(function (point) {
        flatPoints.push(point);
        inspectMarkerGroupIndex.push(groupIndex);
      });
    });
    // The lock in progress: -1, so a click cancels it.
    if (lockJob) {
      lockJob.entries.forEach(function (entry) {
        if (!entry) return;
        flatPoints.push(entry);
        inspectMarkerGroupIndex.push(-1);
      });
    }
    while (inspectMarkerEls.length < flatPoints.length) {
      var el = document.createElement("div");
      el.className = "inspect-marker";
      el.addEventListener("click", function (e) {
        var slot = inspectMarkerEls.indexOf(e.currentTarget);
        if (slot === -1) return;
        if (inspectMarkerGroupIndex[slot] === -1) dropLockJob(lockJob);
        else removeInspectedGroup(inspectMarkerGroupIndex[slot]);
      });
      // The dot sits over the canvas, so it must zoom too or it blocks the wheel.
      el.addEventListener("wheel", onWheelZoom, { passive: false });
      canvasArea.appendChild(el);
      inspectMarkerEls.push(el);
    }
    while (inspectMarkerEls.length > flatPoints.length) {
      inspectMarkerEls.pop().remove();
    }
    var frame = canvasAreaFrame();
    flatPoints.forEach(function (entry, i) {
      var p = worldPointToCanvasArea(entry.worldPoint, frame);
      var el = inspectMarkerEls[i];
      el.style.left = p.x + "px";
      el.style.top = p.y + "px";
      // A custom property, so .inspect-marker:hover's own background rule wins without !important.
      el.style.setProperty("--marker-color", entry.color.fill);
      el.hidden = !visible;
    });
  }

  // Inspect (Line) drag preview, pooled at the slider's max; hidden per element.
  var SVG_NS = "http://www.w3.org/2000/svg";
  var inspectLinePreviewLine = document.createElementNS(SVG_NS, "line");
  inspectLinePreviewLine.setAttribute("stroke", "rgba(255,255,255,0.7)");
  inspectLinePreviewLine.setAttribute("stroke-width", "2");
  inspectLinePreviewLine.setAttribute("stroke-dasharray", "6,4");
  inspectLinePreviewLine.setAttribute("hidden", "");
  inspectPreviewSvg.appendChild(inspectLinePreviewLine);
  // Inspect (Grid)'s box; its dots share the line's pool.
  var inspectGridPreviewBox = document.createElementNS(SVG_NS, "polygon");
  ["stroke", "stroke-width", "stroke-dasharray"].forEach(function (name) {
    inspectGridPreviewBox.setAttribute(name, inspectLinePreviewLine.getAttribute(name));
  });
  inspectGridPreviewBox.setAttribute("fill", "none");
  inspectGridPreviewBox.setAttribute("hidden", "");
  inspectPreviewSvg.appendChild(inspectGridPreviewBox);
  var inspectLinePreviewDots = [];
  for (var cli = 0; cli < Math.max(INSPECT_LINE_SAMPLE_MAX, gridMeshCells(INSPECT_GRID_MAX).length); cli++) {
    var dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("r", "6");
    dot.setAttribute("stroke", "#000000");
    dot.setAttribute("stroke-width", "2");
    dot.setAttribute("hidden", "");
    inspectPreviewSvg.appendChild(dot);
    inspectLinePreviewDots.push(dot);
  }

  function updateInspectLinePreview(startWorld, endWorld) {
    var frame = canvasAreaFrame();
    var startPx = worldPointToCanvasArea(startWorld, frame);
    var endPx = worldPointToCanvasArea(endWorld, frame);
    inspectLinePreviewLine.setAttribute("x1", startPx.x);
    inspectLinePreviewLine.setAttribute("y1", startPx.y);
    inspectLinePreviewLine.setAttribute("x2", endPx.x);
    inspectLinePreviewLine.setAttribute("y2", endPx.y);
    // Attributes, not .hidden: the IDL property is unreliable on SVGElement.
    inspectLinePreviewLine.removeAttribute("hidden");
    showInspectPreviewDots(evenlySpacedPoints(startWorld, endWorld, inspectLineSampleCount), function (i) { return inspectLinePointColor(i); }, frame);
  }
  // The box and the points on its mesh lines.
  function updateInspectGridPreview(startWorld, endWorld) {
    var n = inspectGridSize, frame = canvasAreaFrame(), points = gridWorldPoints(startWorld, endWorld, n), cells = gridMeshCells(n);
    var corners = [points[0], points[n - 1], points[n * n - 1], points[n * (n - 1)]].map(function (p) {
      var px = worldPointToCanvasArea(p, frame);
      return px.x + "," + px.y;
    });
    inspectGridPreviewBox.setAttribute("points", corners.join(" "));
    inspectGridPreviewBox.removeAttribute("hidden");
    showInspectPreviewDots(cells.map(function (cell) { return points[cell]; }), function (i) { return inspectGridPointColor(cells[i], n); }, frame);
  }
  function showInspectPreviewDots(points, colorOf, frame) {
    points.forEach(function (worldPoint, i) {
      var px = worldPointToCanvasArea(worldPoint, frame);
      inspectLinePreviewDots[i].setAttribute("cx", px.x);
      inspectLinePreviewDots[i].setAttribute("cy", px.y);
      inspectLinePreviewDots[i].setAttribute("fill", colorOf(i).fill);
    });
    for (var i = 0; i < inspectLinePreviewDots.length; i++) {
      if (i < points.length) inspectLinePreviewDots[i].removeAttribute("hidden");
      else inspectLinePreviewDots[i].setAttribute("hidden", "");
    }
  }
  function hideInspectLinePreview() {
    inspectLinePreviewLine.setAttribute("hidden", "");
    inspectGridPreviewBox.setAttribute("hidden", "");
    inspectLinePreviewDots.forEach(function (d) { d.setAttribute("hidden", ""); });
  }


  // "Drag to inspect" toast. Never [hidden]: display:none and an opacity transition can't combine in one frame.
  var INSPECT_TOAST_VISIBLE_MS = 2200;
  var inspectToastHideTimer = null;
  function showInspectToast(message) {
    if (inspectToastHideTimer) clearTimeout(inspectToastHideTimer);
    inspectToastEl.textContent = message;
    inspectToastEl.classList.add("visible");
    inspectToastHideTimer = setTimeout(hideInspectToast, INSPECT_TOAST_VISIBLE_MS);
  }
  function hideInspectToast() {
    if (inspectToastHideTimer) clearTimeout(inspectToastHideTimer);
    inspectToastHideTimer = null;
    inspectToastEl.classList.remove("visible");
  }

  // A line row's icon: five overlapping dots up a diagonal, red to blue; a contour's bend into an arch.
  function inspectLineIcon(curved) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 18 28");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "28");
    for (var i = 0; i < 5; i++) {
      var dot = document.createElementNS(SVG_NS, "circle");
      dot.setAttribute("cx", String(curved ? 3.5 + i * 2.75 : 4 + i * 2.5));
      dot.setAttribute("cy", String(curved ? 20 - 10 * Math.sin(i * Math.PI / 4) : 23 - i * 4.5));
      dot.setAttribute("r", "3.6");
      dot.setAttribute("fill", ColorBlind.on() ? inspectLinePointColor(i, 5).fill : "hsl(" + i * 60 + ", 100%, 50%)");
      dot.setAttribute("stroke", "#000");
      dot.setAttribute("stroke-width", "0.8");
      svg.appendChild(dot);
    }
    return svg;
  }
  // A grid row's icon: three by three dots in the colors of the grid's corners, edge middles and center.
  function inspectGridIcon() {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 18 28");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "28");
    for (var i = 0; i < 9; i++) {
      var dot = document.createElementNS(SVG_NS, "circle"), r = Math.floor(i / 3), c = i % 3;
      dot.setAttribute("cx", String(3.5 + c * 5.5));
      dot.setAttribute("cy", String(8.5 + r * 5.5));
      dot.setAttribute("r", "2.6");
      var n = INSPECT_GRID_MESH, half = (n - 1) / 2;
      dot.setAttribute("fill", inspectGridPointColor(r * half * n + c * half, n).fill);
      dot.setAttribute("stroke", "#000");
      dot.setAttribute("stroke-width", "0.8");
      svg.appendChild(dot);
    }
    return svg;
  }

  // Decimal places for a millionth of a pixel at the view's zoom (ShareUrl.centerDecimals).
  function viewPlaces() { return ShareUrl.centerDecimals(view.scale); }
  // A world point's x and y to a tenth of a pixel at the zoom whose places are given.
  function coordTexts(p, places) {
    var shown = Math.max(0, places - 5);
    return [ShareUrl.fixedDD(p.x, p.xLo || 0, shown), ShareUrl.fixedDD(p.y, p.yLo || 0, shown)];
  }

  // dotColor: a point row's fill; corners: the point(s), or a line's or grid's two ends.
  function inspectRow(type, dotColor, corners, places, onRemove) {
    var li = document.createElement("li");
    li.className = "inspect-row";
    var removeBtn = document.createElement("button");
    removeBtn.className = "inspect-row-remove";
    removeBtn.textContent = "×";
    removeBtn.setAttribute("aria-label", "Remove this " + type);
    removeBtn.addEventListener("click", onRemove);

    var icon = document.createElement("span");
    if (type === "point") {
      icon.className = "inspect-dot";
      icon.style.background = dotColor;
    } else {
      icon.className = "inspect-row-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.appendChild(type === "grid" ? inspectGridIcon() : inspectLineIcon(type === "contour"));
    }
    var coords = document.createElement("div");
    coords.className = "inspect-coords-group";
    corners.forEach(function (p) {
      var line = document.createElement("div");
      var text = coordTexts(p, places);
      line.textContent = text[0] + ", " + text[1];
      coords.appendChild(line);
    });
    li.appendChild(icon);
    li.appendChild(coords);
    li.appendChild(removeBtn);
    return li;
  }

  // Newest first; Clear All stands in for the top row's remove button.
  var clearAllHome = btnInspectClearAll.parentNode, clearAllNext = btnInspectClearAll.nextSibling;
  function updateInspectList() {
    inspectListEl.innerHTML = "";
    var rows = [];
    inspectedGroups.forEach(function (group, i) {
      var corners = group.type === "point" ? [group.points[0].worldPoint] : [group.startWorld, group.endWorld];
      rows.push(inspectRow(group.type, group.type === "point" ? group.points[0].color.fill : null,
        corners, group.places, function () { removeInspectedGroup(i); }));
    });
    [lockJob].concat(lockQueue).forEach(function (job) {
      if (!job) return;
      var d = job.describe[0];
      rows.push(inspectRow(job.type, job.colorOf(0).fill, job.type === "point" ? job.worldPoints : [d.a, d.b],
        d.places, function () { dropLockJob(job); }));
    });
    rows.reverse();
    if (rows.length) rows[0].replaceChild(btnInspectClearAll, rows[0].lastChild);
    else clearAllHome.insertBefore(btnInspectClearAll, clearAllNext);
    rows.forEach(function (row) { inspectListEl.appendChild(row); });
  }

  // ---- Separation plot: how spread out every inspected run is, frame by frame ----
  // Every inspected point, in list order; null under two.
  function separationEntries() {
    var entries = [];
    inspectedGroups.forEach(function (group) { entries = entries.concat(group.points); });
    return entries.length >= 2 ? entries : null;
  }

  // RMS distance between every two runs over every body's on-screen position, via N * sum |Xi - mean|^2;
  // a run stopped at a Sticky Edge holds still until the last one stops. Cached per set of runs.
  var separationCache = null;
  function sameEntries(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  // b minus a in one field of two trajectory rows: the hi word plus the lower words an extended-precision log carries (PhysicsGPU xLo/yLo).
  function rowDelta(a, b, field) {
    var d = b[field] - a[field], la = a[field + "Lo"], lb = b[field + "Lo"];
    if (la && lb) for (var w = 0; w < la.length && w < lb.length; w++) d += lb[w] - la[w];
    return d;
  }
  function separationSeries(entries) {
    if (separationCache && sameEntries(separationCache.entries, entries)) return separationCache;
    var n = entries.length, steps = 0, s, i, k;
    entries.forEach(function (entry) { steps = Math.max(steps, entry.effectiveMaxStep); });
    var distance = new Float64Array(steps);
    var offsets = null, mean = null;
    for (s = 0; s < steps; s++) {
      // Each run's offset from the first, which keeps the lower words; the spread is the same about any origin.
      var base = inspectedRowAt(entries[0], s), m = base.length * 2;
      if (!offsets) { offsets = new Float64Array(n * m); mean = new Float64Array(m); }
      mean.fill(0);
      for (i = 0; i < n; i++) {
        var row = inspectedRowAt(entries[i], s);
        for (k = 0; k < base.length; k++) {
          var dx = rowDelta(base[k], row[k], "x"), dy = rowDelta(base[k], row[k], "y");
          offsets[i * m + 2 * k] = dx; offsets[i * m + 2 * k + 1] = dy;
          mean[2 * k] += dx / n; mean[2 * k + 1] += dy / n;
        }
      }
      var spread = 0;
      for (i = 0; i < n; i++) {
        for (k = 0; k < m; k++) { var e = offsets[i * m + k] - mean[k]; spread += e * e; }
      }
      distance[s] = Math.sqrt(2 * spread / (n - 1));
    }
    separationCache = { entries: entries.slice(), distance: distance, lambda: separationExponent(distance) };
    return separationCache;
  }

  // Largest Lyapunov exponent per second: least-squares slope of ln(distance) from the first positive frame
  // until the distance first reaches a third of its peak; a stretch under SEPARATION_FIT_MIN_FRAMES fits the whole run.
  var SEPARATION_FIT_MIN_FRAMES = 10;
  function separationExponent(distance) {
    var first = -1, peak = 0, i;
    for (i = 0; i < distance.length; i++) {
      if (!(distance[i] > 0)) continue;
      if (first === -1) first = i;
      if (distance[i] > peak) peak = distance[i];
    }
    if (first === -1) return null;
    var end = first;
    while (end < distance.length && distance[end] < peak / 3) end++;
    if (end - first < SEPARATION_FIT_MIN_FRAMES) end = distance.length;
    var n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (i = first; i < end; i++) {
      if (!(distance[i] > 0)) continue;
      var y = Math.log(distance[i]);
      n++; sx += i; sy += y; sxx += i * i; sxy += i * y;
    }
    var det = n * sxx - sx * sx;
    if (n < 2 || det === 0) return null;
    return (n * sxy - sx * sy) / det / PhysicsGPU.FIXED_DT;
  }

  var SEPARATION_PLOT_HEIGHT = 150;
  var SEPARATION_FONT = "10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  // The curve's log10 range: the top is its largest value, the bottom its smallest positive one, at
  // least a decade down. Null when nothing is positive.
  function separationScale(values) {
    var max = -Infinity, min = Infinity;
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (!(v > 0) || !isFinite(v)) continue;
      if (v > max) max = v;
      if (v < min) min = v;
    }
    if (max === -Infinity) return null;
    var top = Math.log10(max);
    return { top: top, bottom: Math.min(Math.log10(min), top - 1) };
  }
  // The drawn plot's frame: axes box, step count, log scale and values, for the curve and the playhead.
  var separationLayout = null;
  function separationX(l, s) { return l.left + (l.steps > 1 ? s / (l.steps - 1) : 0.5) * l.plotW; }
  function separationY(l, v) { return l.top + l.plotH - (Math.log10(v) - l.scale.bottom) / (l.scale.top - l.scale.bottom) * l.plotH; }
  function drawSeparationPlot() {
    separationLayout = null;
    updateSeparationPlayhead();
    var entries = separationEntries();
    if ((!entries && !lyapunovMode) || !separationDetails.open) return;
    var width = separationCanvas.parentNode.clientWidth;
    if (width <= 0) return;
    var series = entries ? separationSeries(entries) : null;
    var dpr = window.devicePixelRatio || 1, height = SEPARATION_PLOT_HEIGHT;
    separationCanvas.width = Math.max(1, Math.round(width * dpr));
    separationCanvas.height = Math.max(1, Math.round(height * dpr));
    var ctx = separationCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    var cs = getComputedStyle(document.documentElement);
    function pick(name, fallback) { var v = cs.getPropertyValue(name).trim(); return v || fallback; }
    var dim = pick("--text-dim", "#9399ad"), border = pick("--border", "#2c3040"), accent = pick("--accent", "#5b8cff");
    var left = 22, right = 6, top = 6, bottom = 28;
    var plotW = width - left - right, plotH = height - top - bottom, steps = series ? series.distance.length : simulationSteps;

    ctx.font = SEPARATION_FONT;
    ctx.textBaseline = "alphabetic";
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left + 0.5, top);
    ctx.lineTo(left + 0.5, top + plotH + 0.5);
    ctx.lineTo(left + plotW, top + plotH + 0.5);
    ctx.stroke();
    ctx.fillStyle = dim;
    ctx.textAlign = "left";
    ctx.fillText("1", left, height - 16);
    ctx.textAlign = "right";
    ctx.fillText(String(steps), left + plotW, height - 16);
    ctx.textAlign = "center";
    ctx.fillText("Step", left + plotW / 2, height - 4);
    ctx.save();
    ctx.translate(10, top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("Separation (log)", 0, 0);
    ctx.restore();
    if (!series) {
      separationLambda.hidden = true;
      ctx.textAlign = "center";
      ctx.fillText("Inspect a line to compare its runs", left + plotW / 2, top + plotH / 2);
      return;
    }

    var l = { left: left, top: top, plotW: plotW, plotH: plotH, steps: steps, scale: separationScale(series.distance), distance: series.distance };
    // One stroke per run of positive values, each opened with a hair of a segment so a lone sample still
    // paints (a bare moveTo draws nothing).
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (l.scale) {
      ctx.strokeStyle = accent;
      ctx.beginPath();
      var pen = false;
      for (var s = 0; s < steps; s++) {
        var v = series.distance[s];
        if (!(v > 0) || !isFinite(v)) { pen = false; continue; }
        var x = separationX(l, s), y = separationY(l, v);
        if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); ctx.lineTo(x + 0.01, y); }
        pen = true;
      }
      ctx.stroke();
    } else {
      ctx.fillStyle = dim;
      ctx.textAlign = "center";
      ctx.fillText("The runs never separate", left + plotW / 2, top + plotH / 2);
    }
    separationLambda.hidden = series.lambda === null;
    // Snapped so a hair below zero never prints as -0.000.
    if (series.lambda !== null) separationLambdaValue.textContent = (Math.abs(series.lambda) < 5e-4 ? 0 : series.lambda).toFixed(3);
    separationLayout = l;
    updateSeparationPlayhead();
  }
  // The playback bar's thumb over the plot: at the frame on screen, on the curve, or on the axis where the
  // curve has no value there. Past the plot's last frame (every run stopped) it parks at the end.
  function updateSeparationPlayhead() {
    var l = separationLayout;
    if (!l || !playbackHasSession) { separationPlayhead.hidden = true; return; }
    var s = Math.min(l.steps - 1, Math.floor(playbackStep)), v = l.distance[s];
    var onCurve = l.scale && v > 0 && isFinite(v);
    separationPlayhead.style.left = separationX(l, s) + "px";
    separationPlayhead.style.top = (onCurve ? separationY(l, v) : l.top + l.plotH) + "px";
    separationPlayhead.hidden = false;
  }
  function updateSeparationPlot() {
    var entries = separationEntries();
    separationDetails.hidden = !entries && !lyapunovMode;
    // A closed plot outside a challenge lets go of the runs it last measured.
    if (!entries || (!separationDetails.open && !lyapunovChallenge)) separationCache = null;
    drawSeparationPlot();
    reportLyapunov(entries);
  }
  separationDetails.addEventListener("toggle", drawSeparationPlot);

  // A Lyapunov challenge frame (challenges/): plot always open, exponent on its own line, lines only. onResult
  // gets { lambda, distance, gap, shortest }: the furthest start gap (input units) and the shortest run (frames).
  var lyapunovReported;
  if (lyapunovMode) {
    separationDetails.open = true;
    separationLambda.insertBefore(document.createTextNode("Lyapunov exponent: "), separationLambda.firstChild);
  }
  function reportLyapunov(entries) {
    if (!lyapunovChallenge) return;
    var series = entries ? separationSeries(entries) : null;
    if (series === lyapunovReported) return;
    lyapunovReported = series;
    var gap = 0, shortest = Infinity;
    if (series) {
      for (var i = 0; i < entries.length; i++) {
        shortest = Math.min(shortest, entries[i].effectiveMaxStep);
        for (var j = i + 1; j < entries.length; j++) {
          var a = entries[i].worldPoint, b = entries[j].worldPoint;
          gap = Math.max(gap, Math.hypot(worldPointDelta(a, b, "x"), worldPointDelta(a, b, "y")));
        }
      }
    }
    try {
      lyapunovChallenge.onResult(series ? { lambda: series.lambda, distance: series.distance, gap: gap, shortest: shortest } : null);
    } catch (err) { /* the page's problem */ }
  }
  global.FractalGrid.setLyapunovChallenge = function (challenge) {
    lyapunovChallenge = challenge || null;
    lyapunovReported = undefined;
    reportLyapunov(separationEntries());
  };
  // The canvas only has a width once its card and section are open and laid out; the observer draws then.
  new ResizeObserver(function () { drawSeparationPlot(); }).observe(separationCanvas.parentNode);

  // Restarts the hover preview whenever the inspected set changes, so a slow batch's points all start at step 0.
  function restartCurrentPreview() {
    if (inspectedGroups.length > 0) {
      beginInspectOnlySession();
    } else if (isHoveringGrid && hoverWorldPoint && !hoverPreviewSuppressed()) {
      // The cell's instant preview until its replay lands, not the last replay; no replay while a lock runs.
      stopHoverReplay();
      showHoverInstant(hoverWorldPoint);
      if (!lockJob) runHoverAt(hoverWorldPoint);
    } else {
      showHoverEmpty();
    }
  }

  function updateInspectUI() {
    updateInspectMarkers();
    updateInspectList();
    updateSeparationPlot();
    updateInspectButtons();
    restartCurrentPreview();
    drawRelativePlot();
    drawSurfacePlot();
  }
  function updateInspectButtons() {
    var full = reservedPointCount() >= MAX_INSPECT_POINTS;
    btnInspectPoint.disabled = full;
    btnInspectLine.disabled = full;
    btnInspectContour.disabled = full;
    btnInspectGrid.disabled = !gridFits(inspectGridSize);
    btnInspectClearAll.hidden = inspectedGroups.length === 0 && !lockJob;
    updateMovieInspectButton();
  }
  // Not while a link's points are still being rebuilt: the movie would miss the rest.
  function updateMovieInspectButton() {
    btnMovieInspect.disabled = inspectedGroups.length === 0 || !!pendingInspect || !!lockJob || recomputingInspect;
  }
  // Back from the player can bring this page back as it was left, button disabled.
  global.addEventListener("pageshow", updateMovieInspectButton);

  // ---- Inspect runs between tasks, so the page keeps responding ----
  var INSPECT_TASK_MS = 12;
  // How often a run waiting on its program's background build looks again.
  var PROGRAM_POLL_MS = 50;
  function preparingText(precision) { return "Preparing " + PRECISION_TITLES[precision].toLowerCase() + "\u2026"; }
  // Runs the next slice as soon as pending input and frames have had their turn.
  var sliceChannel = new MessageChannel(), sliceQueue = [];
  sliceChannel.port1.onmessage = function () { sliceQueue.shift()(); };
  function nextSlice(fn) {
    sliceQueue.push(fn);
    sliceChannel.port2.postMessage(null);
  }

  // One GPU run of `compiled`, a slice per task, once its program has built (onWaiting is called meanwhile).
  // done(err, trajectories) is called once, never before this returns; cancel() stops it.
  function runInSteps(compiled, steps, done, onWaiting) {
    var handle = { job: null, timer: null, progress: 0, canceled: false, waiting: false, startedAt: performance.now() };
    function pump() {
      handle.timer = null;
      if (handle.canceled) return;
      var finished;
      try {
        if (!handle.job) {
          if (PhysicsGPU.trajectoryProgramPending(compiled)) {
            handle.waiting = true;
            if (onWaiting) onWaiting();
            handle.timer = setTimeout(pump, PROGRAM_POLL_MS);
            return;
          }
          handle.waiting = false;
          handle.job = PhysicsGPU.startTrajectoryRun(compiled, steps);
        }
        finished = handle.job.step(INSPECT_TASK_MS);
        handle.progress = handle.job.progress;
      } catch (err) {
        handle.job = null;
        done(err, null);
        return;
      }
      if (!finished) {
        nextSlice(pump);
        return;
      }
      var trajectories = handle.job.trajectories;
      handle.job = null;
      done(null, trajectories);
    }
    handle.cancel = function () {
      handle.canceled = true;
      if (handle.timer) clearTimeout(handle.timer);
      handle.timer = null;
      if (handle.job) handle.job.cancel();
      handle.job = null;
    };
    nextSlice(pump);
    return handle;
  }

  // Each point's replay entry at the current precision and duration: onEntry(i, entry) in order (null if its run
  // failed), then onDone(). One shared run above float32, one run per point at float32.
  function computeEntriesInSteps(worldPoints, onEntry, onDone, onWaiting) {
    var precision = effectivePrecision(), steps = hoverStepCount();
    var batched = PhysicsDF.isExtended(precision);
    var queue = batched ? [worldPoints.map(function (p, i) { return i; })] : worldPoints.map(function (p, i) { return [i]; });
    var handle = { timer: null, precision: precision, waiting: false, done: 0, canceled: false, startedAt: performance.now() };
    // The run in hand: its points, program, job, the trajectories read back so far and the next to make an entry of.
    var indices = null, compiled = null, job = null, ready = null, k = 0;
    handle.progress = function () {
      return (handle.done + (job ? job.progress * indices.length - k : 0)) / Math.max(1, worldPoints.length);
    };
    function pump() {
      handle.timer = null;
      if (handle.canceled) return;
      var until = performance.now() + INSPECT_TASK_MS;
      do {
        if (!indices) {
          indices = queue.shift();
          if (!indices) { onDone(); return; }
          compiled = null;
          ready = null;
          k = 0;
        }
        if (ready && k < ready.length) {
          var i = indices[k], entry = null;
          try { entry = trajectoryEntry(worldPoints[i], ready[k]); } catch (err) { /* as a failed run */ }
          handle.done += 1;
          k += 1;
          if (k === indices.length) indices = null;
          onEntry(i, entry);
          continue;
        }
        try {
          if (!job) {
            if (!compiled) {
              var points = indices.map(function (n) { return worldPoints[n]; }), p = points[0];
              compiled = withMapSubsteps(batched ? PhysicsGridCodegen.compileHoverBatchGLSL(scene, points, steps, precision)
                : PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, p.x, p.y, steps, precision, p.xLo, p.yLo), precision);
            }
            if (PhysicsGPU.trajectoryProgramPending(compiled)) {
              handle.waiting = true;
              if (onWaiting) onWaiting();
              handle.timer = setTimeout(pump, PROGRAM_POLL_MS);
              return;
            }
            handle.waiting = false;
            job = PhysicsGPU.startTrajectoryRun(compiled, steps);
            ready = job.ready;
          }
          if (job.step(Math.max(0, until - performance.now()))) job = null;
        } catch (err) {
          job = null;
          // A batch fails as a whole: its undelivered points go again one at a time.
          var left = indices.slice(k);
          if (indices.length > 1) {
            queue = left.map(function (n) { return [n]; }).concat(queue);
            indices = null;
          } else {
            indices = null;
            handle.done += 1;
            onEntry(left[0], null);
          }
        }
      } while (performance.now() < until);
      nextSlice(pump);
    }
    handle.cancel = function () {
      handle.canceled = true;
      if (handle.timer) clearTimeout(handle.timer);
      handle.timer = null;
      if (job) job.cancel();
      job = null;
    };
    nextSlice(pump);
    return handle;
  }
  function trajectoryEntry(worldPoint, trajectory) {
    var isLifespan = scene.output.property === "lifespan";
    var effectiveMaxStep = trajectory.length, wrapOverride = null, lifespanValue = simulationSteps;
    if (scene.edgeMode === "sticky") {
      var initialAtPoint = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldPoint.x, worldPoint.y);
      var watchedIndices = PhysicsHingeGeometry.wrapWatchedBodyIndices(scene);
      // Neither Scene Lifespan nor Bounce Count has an output body to reconstruct.
      var targetBodyIndex = (isLifespan || isCountOutput) ? null : scene.output.body;
      var wrapStop = PhysicsHingeGeometry.findWrapStopStep(trajectory, watchedIndices, targetBodyIndex, scene.frameWidth, scene.frameHeight, initialAtPoint.bodies, PhysicsGPU.FIXED_DT);
      if (wrapStop !== null) {
        effectiveMaxStep = Math.max(1, Math.min(trajectory.length, wrapStop.step));
        wrapOverride = wrapStop;
        lifespanValue = wrapStop.step + wrapStop.tFrac / PhysicsGPU.FIXED_DT;
      }
    }
    return {
      worldPoint: worldPoint,
      trajectory: trajectory,
      effectiveMaxStep: effectiveMaxStep,
      wrapOverride: wrapOverride,
      lifespanValue: isLifespan ? lifespanValue : null,
      bounceEvents: bounceEventsAt(worldPoint, trajectory),
      warpEvents: PhysicsEngine.warpEventsFromTrajectory(trajectory),
    };
  }

  // ---- The lock in progress, and the ones waiting behind it ----
  // A lock's points arrive a run at a time: a row in the list, its finished dots, a status line under the preview.
  // A canceled lock keeps nothing.
  var lockJob = null, lockQueue = [];
  var INSPECT_FULL_MESSAGE = "Inspect holds up to " + MAX_INSPECT_POINTS + " points";

  // What the cap counts: points inspected, being locked or waiting to be.
  function reservedPointCount() {
    return [lockJob].concat(lockQueue).reduce(function (n, job) {
      return n + (job ? job.worldPoints.length : 0);
    }, totalInspectedPointCount());
  }
  // Points of the point locks ahead of `job`: a waiting point's color is the one it will get.
  function pointsAheadOf(job) {
    var jobs = [lockJob].concat(lockQueue), n = 0;
    for (var i = 0; i < jobs.length && jobs[i] !== job; i++) {
      if (jobs[i] && jobs[i].type === "point") n += jobs[i].worldPoints.length;
    }
    return n;
  }

  // A link's groups toast once between them, preferring the cut-short wording: the plain one waits for the last group.
  var linkCapToast = null; // null | "owed" | "shown"
  function toastInspectFull(cut, linkItem) {
    if (linkItem) {
      if (linkCapToast === "shown") return;
      if (!cut && pendingInspect) { linkCapToast = "owed"; return; }
      linkCapToast = "shown";
    }
    global.AppMessage.toast(INSPECT_FULL_MESSAGE + (cut ? ", so this line was cut short" : ""));
  }

  // job: { type, worldPoints, describe (its share-link groups), colorOf(i), finish(entries) (true if it added a
  // group), relock() }. It waits its turn behind a lock in progress.
  function startLockJob(job) {
    job.entries = [];
    job.filled = 0;
    job.armMode = inspectArmMode;
    disarmInspect();
    if (lockJob) lockQueue.push(job);
    else runLockJob(job);
    updateLockUI();
  }

  function runLockJob(job) {
    lockJob = job;
    job.steps = hoverStepCount();
    job.generation = sceneGeneration;
    // Over a hover preview: its replay, if still computing, gives way to the lock.
    if (inspectedGroups.length === 0 && !activeReplay && !previewEmpty && hoverWorldPoint) showHoverInstant(hoverWorldPoint);
    job.handle = computeEntriesInSteps(job.worldPoints, function (i, entry) {
      if (entry) entry.color = job.colorOf(i);
      job.entries[i] = entry;
    }, function () {
      if (lockJob !== job) return;
      lockJob = null;
      // The duration or the physics changed meanwhile: again, with the new runs, ahead of the others.
      if (job.steps !== hoverStepCount() || job.generation !== sceneGeneration) {
        job.relock();
        if (!lockJob) runNextLock();
        updateLockUI();
        return;
      }
      // A point that failed stays armed for a retry.
      if (!job.finish(job.entries) && job.armMode && job.type === "point" && !inspectArmMode) armInspect(job.armMode);
      runNextLock();
      updateInspectUI();
    });
  }

  function runNextLock() {
    var next = lockQueue.shift();
    if (next) runLockJob(next);
  }

  // One lock, running or waiting; the next waiting one starts.
  function dropLockJob(job) {
    if (!job) return;
    if (job === lockJob) {
      lockJob = null;
      job.handle.cancel();
      runNextLock();
    } else if (lockQueue.indexOf(job) !== -1) {
      lockQueue.splice(lockQueue.indexOf(job), 1);
    }
    updateLockUI();
    if (!lockJob && inspectedGroups.length === 0) restartCurrentPreview();
  }

  // Every lock, running and waiting.
  function cancelAllLocks() {
    if (!lockJob) return;
    lockJob.handle.cancel();
    lockJob = null;
    lockQueue = [];
    updateLockUI();
  }

  function updateLockUI() {
    updateInspectMarkers();
    updateInspectList();
    updateInspectButtons();
  }

  function lockJobStatus(job) {
    if (job.handle.waiting && PhysicsDF.isExtended(job.handle.precision)) return preparingText(job.handle.precision);
    var n = job.worldPoints.length;
    return "Adding " + n + " point" + (n === 1 ? "" : "s") + ": " + Math.floor(100 * job.handle.progress()) + "%";
  }

  // Every frame: the lock's new dots and its status. Over the empty preview the status replaces the hint and the
  // placeholder readout; elsewhere it is the line under the preview (empty, so hidden, when no lock runs).
  var inspectProgressEl = document.getElementById("inspect-progress");
  function showLockProgress() {
    var job = lockJob, text = job ? lockJobStatus(job) : "";
    if (previewEmpty) {
      hoverEmptyState.hidden = !!job;
      var readout = job ? text : EMPTY_READOUT;
      if (hoverReadout.textContent !== readout) hoverReadout.textContent = readout;
      // Simple Mode hides the readout, so the status stays on the line below.
      if (!global.AppMode.isSimple()) text = "";
    }
    if (inspectProgressEl.textContent !== text) inspectProgressEl.textContent = text;
    if (job && job.handle.done !== job.filled) {
      job.filled = job.handle.done;
      updateInspectMarkers();
    }
  }

  // places: ShareUrl.centerDecimals at the zoom the group was picked at; the view's when left out.
  function lockPointAt(worldPoint, places, linkItem) {
    lockPoints([worldPoint], places, linkItem);
  }

  // A point group per point, all of them or none when they don't fit.
  function lockPoints(worldPoints, places, linkItem) {
    if (MAX_INSPECT_POINTS - reservedPointCount() < worldPoints.length) {
      toastInspectFull(false, linkItem);
      return;
    }
    if (places === undefined) places = viewPlaces();
    var job = {
      type: "point", worldPoints: worldPoints,
      describe: worldPoints.map(function (p) { return { type: "point", a: p, places: places }; }),
      colorOf: function (i) { return lockedPointColor(nextColorIndex + pointsAheadOf(job) + i); },
      relock: function () { lockPoints(worldPoints, places, linkItem); },
      finish: function (entries) {
        var added = false;
        entries.forEach(function (entry) {
          if (!entry) return; // leave whatever was inspected before (if anything) alone
          entry.color = lockedPointColor(nextColorIndex);
          nextColorIndex++;
          inspectedGroups.push({ type: "point", points: [entry], places: places });
          added = true;
        });
        if (added && !linkItem) {
          AppTips.done("inspected-point");
          AppTips.done("map-intro");
        }
        return added;
      },
    };
    startLockJob(job);
  }

  // Inspect (Line) drag. Past MAX_INSPECT_POINTS only the first `available` points are added.
  // relocked: the same line again at a new duration, already toasted if it was cut.
  function lockLineOfPoints(startWorld, endWorld, sampleCount, places, linkItem, relocked) {
    sampleCount = sampleCount || inspectLineSampleCount;
    var available = MAX_INSPECT_POINTS - reservedPointCount();
    if (available <= 0) {
      // Stays armed: Clear All (or removing a point) might free up room to retry.
      toastInspectFull(false, linkItem);
      return;
    }
    var worldPoints = evenlySpacedPoints(startWorld, endWorld, sampleCount);
    if (worldPoints.length > available && !relocked) toastInspectFull(true, linkItem);
    if (places === undefined) places = viewPlaces();
    startLockJob({
      type: "line", worldPoints: worldPoints.slice(0, available),
      describe: [{ type: "line", a: startWorld, b: endWorld, count: sampleCount, places: places }],
      colorOf: function (i) { return inspectLinePointColor(i, sampleCount); },
      relock: function () { lockLineOfPoints(startWorld, endWorld, sampleCount, places, linkItem, true); },
      finish: function (entries) {
        // One bad point doesn't abort the rest of the line.
        var points = entries.filter(Boolean);
        if (points.length === 0) return false;
        inspectedGroups.push({
          type: "line", points: points, startWorld: startWorld, endWorld: endWorld, sampleCount: sampleCount, places: places,
        });
        if (!linkItem) AppTips.done("inspected-line");
        return true;
      },
    });
  }

  // Inspect (Grid) drag, all of its points or none.
  function lockGridOfPoints(startWorld, endWorld, size, places, linkItem) {
    var worldPoints = gridWorldPoints(startWorld, endWorld, size);
    if (!gridFits(size)) {
      toastInspectFull(false, linkItem);
      return;
    }
    if (places === undefined) places = viewPlaces();
    startLockJob({
      type: "grid", worldPoints: worldPoints,
      describe: [{ type: "grid", a: startWorld, b: endWorld, size: size, places: places }],
      colorOf: function (i) { return inspectGridPointColor(i, size); },
      relock: function () { lockGridOfPoints(startWorld, endWorld, size, places, linkItem); },
      finish: function (entries) {
        // cells[k]: where points[k] sits in the grid, so a failed run leaves a gap.
        var points = [], cells = [];
        entries.forEach(function (entry, i) {
          if (entry) { points.push(entry); cells.push(i); }
        });
        if (points.length === 0) return false;
        inspectedGroups.push({ type: "grid", points: points, cells: cells, size: size, startWorld: startWorld, endWorld: endWorld, places: places });
        return true;
      },
    });
  }

  // ---- Inspect (Contour): points evenly spaced along the Output's level line through a click ----
  // Marching squares on a sample of the view at one sample per screen pixel, linear along cell edges.
  // A contour grid is { width, height, t }, t row by row from the bottom.
  function contourT(grid, c, r) { return grid.t[r * grid.width + c]; }

  // The Output at a fractional sample position, bilinear; null on a goal pixel.
  function contourLevelAt(grid, gx, gy) {
    var c = Math.min(Math.floor(gx), grid.width - 2), r = Math.min(Math.floor(gy), grid.height - 2);
    var fx = gx - c, fy = gy - r, base = contourT(grid, c, r);
    var corners = [contourT(grid, c + 1, r), contourT(grid, c, r + 1), contourT(grid, c + 1, r + 1)];
    if (!(base >= 0) || corners.some(function (t) { return !(t >= 0); })) return null;
    var d = corners.map(function (t) { return isCircularOutput ? t - base - Math.round(t - base) : t - base; });
    var v = base + (1 - fy) * fx * d[0] + fy * ((1 - fx) * d[1] + fx * d[2]);
    return isCircularOutput ? v - Math.floor(v) : v;
  }

  // Each sample's signed offset from the level (NaN on a goal pixel). Basins and counts are steps: their
  // level line is the edge of the region clicked in.
  function contourField(grid, level, stepped) {
    var field = new Float32Array(grid.width * grid.height);
    for (var i = 0; i < field.length; i++) {
      var t = grid.t[i], d = t - level;
      if (!(t >= 0)) field[i] = NaN;
      else if (stepped) field[i] = valueDistance(t, level) < 1e-6 ? 0.5 : -0.5;
      else field[i] = isCircularOutput ? d - Math.round(d) : d;
    }
    return field;
  }

  // The level line at sample position (gx, gy) as { points (sample coordinates), closed }, or null. Through the
  // click when it is on the line, else from the nearest crossing; a closed line starts and ends there.
  // seam(i, j): samples i and j start on opposite sides of a frame edge; the line ends at the first cell that does.
  function traceContour(grid, field, gx, gy, wraps, throughClick, seam) {
    var w = grid.width, h = grid.height, horizontal = (w - 1) * h;
    // Edge ids: horizontal (c, r)-(c+1, r) first, then vertical (c, r)-(c, r+1).
    function ends(e) {
      if (e < horizontal) { var r = Math.floor(e / (w - 1)), c = e % (w - 1); return [r * w + c, r * w + c + 1]; }
      e -= horizontal;
      return [e, e + w];
    }
    function fieldCrossing(e) {
      var ab = ends(e), da = field[ab[0]], db = field[ab[1]];
      if (!(da === da && db === db) || (da >= 0) === (db >= 0)) return -1;
      // The jump from +0.5 to -0.5 on a circular Output is the far side of the wheel, not the level.
      if (wraps && Math.abs(da - db) > 0.5) return -1;
      return da / (da - db);
    }
    function crossing(e) {
      var s = fieldCrossing(e), ab = ends(e);
      return s >= 0 && !seam(ab[0], ab[1]) ? s : -1;
    }
    function crossingPoint(e) {
      var s = fieldCrossing(e);
      if (e < horizontal) return [e % (w - 1) + s, Math.floor(e / (w - 1))];
      e -= horizontal;
      return [e % w, Math.floor(e / w) + s];
    }
    // A cell is its lower left sample's (c, r) as r * (w - 1) + c; -1 is outside.
    function cellEdges(cell) {
      var c = cell % (w - 1), r = Math.floor(cell / (w - 1));
      return [r * (w - 1) + c, horizontal + r * w + c + 1, (r + 1) * (w - 1) + c, horizontal + r * w + c];
    }
    function edgeCells(e) {
      if (e < horizontal) {
        var r = Math.floor(e / (w - 1)), c = e % (w - 1);
        return [r > 0 ? (r - 1) * (w - 1) + c : -1, r < h - 1 ? r * (w - 1) + c : -1];
      }
      e -= horizontal;
      var vr = Math.floor(e / w), vc = e % w;
      return [vc > 0 ? vr * (w - 1) + vc - 1 : -1, vc < w - 1 ? vr * (w - 1) + vc : -1];
    }
    function otherCell(e, cell) { var cells = edgeCells(e); return cells[0] === cell ? cells[1] : cells[0]; }
    // The cell's crossings as pairs joined inside it; a saddle is split by its center value.
    function cellPairs(cell) {
      var c = cell % (w - 1), r = Math.floor(cell / (w - 1)), i = r * w + c;
      if (seam(i, i + 1) || seam(i, i + w) || seam(i, i + w + 1)) return [];
      var edges = cellEdges(cell), crossed = edges.filter(function (e) { return crossing(e) >= 0; });
      if (crossed.length === 2) return [crossed];
      if (crossed.length !== 4) return [];
      var center = (field[i] + field[i + 1] + field[i + w] + field[i + w + 1]) / 4;
      return (center >= 0) === (field[i + 1] >= 0) ? [[edges[3], edges[0]], [edges[1], edges[2]]] : [[edges[0], edges[1]], [edges[2], edges[3]]];
    }
    function partner(cell, e) {
      var pairs = cellPairs(cell);
      for (var i = 0; i < pairs.length; i++) {
        if (pairs[i][0] === e) return pairs[i][1];
        if (pairs[i][1] === e) return pairs[i][0];
      }
      return -1;
    }
    // Crossings past edge e, leaving `from`, until the view's border, a gap, or stopEdge.
    function walk(e, from, stopEdge) {
      var points = [], cell = otherCell(e, from);
      for (var guard = 2 * w * h; cell >= 0 && guard > 0; guard--) {
        var next = partner(cell, e);
        if (next < 0) break;
        if (next === stopEdge) return { points: points, closed: true };
        points.push(crossingPoint(next));
        cell = otherCell(next, cell);
        e = next;
      }
      return { points: points, closed: false };
    }
    function distanceToSegment(p, a, b) {
      var dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
      var s = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
      return Math.hypot(p[0] - a[0] - s * dx, p[1] - a[1] - s * dy);
    }

    var click = [gx, gy];
    var clickCell = Math.min(Math.floor(gy), h - 2) * (w - 1) + Math.min(Math.floor(gx), w - 2);
    var start;
    var pairs = throughClick ? cellPairs(clickCell) : [];
    if (pairs.length) {
      var pair = pairs.length === 1 || distanceToSegment(click, crossingPoint(pairs[0][0]), crossingPoint(pairs[0][1])) <=
        distanceToSegment(click, crossingPoint(pairs[1][0]), crossingPoint(pairs[1][1])) ? pairs[0] : pairs[1];
      start = { before: pair[0], beforeFrom: clickCell, after: pair[1], afterFrom: clickCell, at: 1,
        middle: [crossingPoint(pair[0]), click, crossingPoint(pair[1])] };
    } else {
      // Nearest first, so seams are only checked until one is clear.
      var candidates = [];
      for (var e = 0; e < horizontal + w * (h - 1); e++) {
        if (fieldCrossing(e) < 0) continue;
        var p = crossingPoint(e);
        candidates.push({ edge: e, distance: Math.hypot(p[0] - gx, p[1] - gy) });
      }
      candidates.sort(function (a, b) { return a.distance - b.distance; });
      var best = -1;
      for (var k = 0; k < candidates.length && best < 0; k++) if (crossing(candidates[k].edge) >= 0) best = candidates[k].edge;
      if (best < 0) return null;
      var cells = edgeCells(best);
      start = { before: best, beforeFrom: cells[1], after: best, afterFrom: cells[0], at: 0, middle: [crossingPoint(best)] };
    }
    var forward = walk(start.after, start.afterFrom, start.before);
    if (forward.closed) {
      return { points: start.middle.slice(start.at).concat(forward.points, start.middle.slice(0, start.at + 1)), closed: true };
    }
    var back = walk(start.before, start.beforeFrom, -1).points.reverse();
    return { points: back.concat(start.middle, forward.points), closed: false };
  }

  // `count` points evenly spaced by length along a polyline; a closed one's last point would repeat its first.
  function evenlySpacedAlong(points, count, closed) {
    var lengths = [0];
    for (var i = 1; i < points.length; i++) {
      lengths.push(lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    var total = lengths[lengths.length - 1];
    if (!(total > 0)) return null;
    var out = [], k = 1;
    for (var j = 0; j < count; j++) {
      var at = total * j / (closed ? count : count - 1);
      while (k < points.length - 1 && lengths[k] < at) k++;
      var span = lengths[k] - lengths[k - 1], s = span > 0 ? Math.max(0, Math.min(1, (at - lengths[k - 1]) / span)) : 0;
      out.push([points[k - 1][0] + s * (points[k][0] - points[k - 1][0]), points[k - 1][1] + s * (points[k][1] - points[k - 1][1])]);
    }
    return out;
  }

  // Inspect (Contour) click. Stays armed when there is no line to follow.
  function lockContourAt(clientX, clientY) {
    if (reservedPointCount() >= MAX_INSPECT_POINTS) { toastInspectFull(false); return; }
    if (!canSampleField()) { showInspectToast("Contours can't be measured at this precision"); return; }
    var uv = pixelToUV(clientX, clientY);
    sampleViewPerPixel("Finding contour", true, function (grid) { traceContourAt(grid, uv); });
  }

  function traceContourAt(grid, uv) {
    var gx = Math.max(0, Math.min(grid.width - 1, uv.uvx * grid.height + 0.5 * grid.width - 0.5));
    var gy = Math.max(0, Math.min(grid.height - 1, uv.uvy * grid.height + 0.5 * grid.height - 0.5));
    var stepped = isBasinOutput() || isCountOutput;
    var level = stepped ? contourT(grid, Math.round(gx), Math.round(gy)) : contourLevelAt(grid, gx, gy);
    var line = level === null || !(level >= 0) ? null :
      traceContour(grid, contourField(grid, level, stepped), gx, gy, isCircularOutput && !stepped, !stepped, sampleSeams(grid));
    var spaced = line && evenlySpacedAlong(line.points, inspectLineSampleCount, line.closed);
    if (!spaced) { showInspectToast("No contour line here"); return; }
    lockContourOfPoints(spaced.map(function (p) { return sampleCoordToWorld(grid, p[0], p[1]); }));
  }

  // Past MAX_INSPECT_POINTS only the first `available` points are added.
  function lockContourOfPoints(worldPoints, places, linkItem, relocked) {
    var available = MAX_INSPECT_POINTS - reservedPointCount();
    if (available <= 0) {
      toastInspectFull(false, linkItem);
      return;
    }
    if (worldPoints.length > available && !relocked) toastInspectFull(true, linkItem);
    if (places === undefined) places = viewPlaces();
    var count = worldPoints.length, startWorld = worldPoints[0], endWorld = worldPoints[count - 1];
    startLockJob({
      type: "contour", worldPoints: worldPoints.slice(0, available),
      describe: [{ type: "contour", a: startWorld, b: endWorld, points: worldPoints, places: places }],
      colorOf: function (i) { return inspectLinePointColor(i, count); },
      relock: function () { lockContourOfPoints(worldPoints, places, linkItem, true); },
      finish: function (entries) {
        var points = entries.filter(Boolean);
        if (points.length === 0) return false;
        inspectedGroups.push({
          type: "contour", points: points, startWorld: startWorld, endWorld: endWorld, contourPoints: worldPoints, places: places,
        });
        return true;
      },
    });
  }

  function removeInspectedGroup(index) {
    inspectedGroups.splice(index, 1);
    if (inspectedGroups.length === 0) {
      nextColorIndex = 0;
      disarmInspect();
    }
    updateInspectUI();
  }

  function clearInspected() {
    cancelAllLocks();
    cancelRecompute();
    inspectedGroups = [];
    pendingInspect = null;
    nextColorIndex = 0;
    disarmInspect();
    updateInspectUI();
  }

  // Clicking the armed button cancels it (a toggle).
  function armInspect(mode) {
    if (inspectArmMode === mode) { disarmInspect(); return; }
    inspectArmMode = mode;
    btnInspectPoint.classList.toggle("inspect-armed", mode === "point");
    btnInspectLine.classList.toggle("inspect-armed", mode === "line");
    btnInspectContour.classList.toggle("inspect-armed", mode === "contour");
    btnInspectGrid.classList.toggle("inspect-armed", mode === "grid");
  }
  btnInspectPoint.addEventListener("click", function () {
    AppTips.done("map-intro");
    if (reservedPointCount() >= MAX_INSPECT_POINTS) return;
    armInspect("point");
  });
  btnInspectLine.addEventListener("click", function () {
    if (reservedPointCount() >= MAX_INSPECT_POINTS) return;
    armInspect("line");
  });
  btnInspectContour.addEventListener("click", function () {
    if (reservedPointCount() >= MAX_INSPECT_POINTS) return;
    armInspect("contour");
  });
  btnInspectGrid.addEventListener("click", function () {
    if (!gridFits(inspectGridSize)) return;
    armInspect("grid");
  });

  btnInspectClearAll.addEventListener("click", clearInspected);

  btnSuperlativeLargest.addEventListener("click", function () { runSuperlative("largest"); });
  btnSuperlativeSmallest.addEventListener("click", function () { runSuperlative("smallest"); });
  btnSuperlativeEdge.addEventListener("click", function () { runSuperlative("edge"); });
  btnSuperlativeRarest.addEventListener("click", function () { runSuperlative("rarest"); });

  // Relabels (and for x/y reorders) the extreme buttons per output; which button does which search never changes.
  function relabelSuperlativeExtremeButtons() {
    var prop = scene.output.property;
    var largestLabel = "Largest Point", smallestLabel = "Smallest Point", smallestFirst = false;
    if (prop === "x") {
      // Larger x is further right; this project's world-X isn't flipped.
      largestLabel = "Rightest";
      smallestLabel = "Leftest";
      smallestFirst = true;
    } else if (prop === "y") {
      // Larger y is LOWER on screen (see PhysicsGridCodegen's Y-flip), so largest is "Lowest".
      largestLabel = "Lowest";
      smallestLabel = "Highest";
      smallestFirst = true;
    } else if (prop === "angle") {
      largestLabel = "Highest";
      smallestLabel = "Lowest";
    } else if (prop === "bounces") {
      largestLabel = "Most Bounces";
      smallestLabel = "Least Bounces";
    } else if (prop === "warps") {
      largestLabel = "Most Warps";
      smallestLabel = "Fewest Warps";
    } else if (prop === "totalRotation") {
      // t follows the engine's angle, which turns clockwise on screen.
      largestLabel = "Most Clockwise";
      smallestLabel = "Most Counterclockwise";
    } else if (prop === "distance") {
      largestLabel = "Furthest";
      smallestLabel = "Closest";
    } else if (prop === "lifespan") {
      largestLabel = "Longest Lived";
      smallestLabel = "Shortest Lived";
    }
    btnSuperlativeLargest.textContent = largestLabel;
    btnSuperlativeSmallest.textContent = smallestLabel;
    // Basins have no order to be largest or smallest in, nor a ramp for Color Zoom to repeat.
    btnSuperlativeLargest.hidden = btnSuperlativeSmallest.hidden = prop === "basin";
    colorZoomCheckbox.disabled = prop === "basin";
    colorZoomField.title = prop === "basin" ? "Color Zoom has no effect on Closest Basin" : "";
    if (prop === "basin" && colorZoomEnabled) {
      colorZoomEnabled = false;
      colorZoomCheckbox.checked = false;
      markDirty();
    }
    if (smallestFirst) {
      btnSuperlativeLargest.parentNode.insertBefore(btnSuperlativeSmallest, btnSuperlativeLargest);
    } else {
      btnSuperlativeSmallest.parentNode.insertBefore(btnSuperlativeLargest, btnSuperlativeSmallest);
    }
  }
  relabelSuperlativeExtremeButtons();

  // ---- Progressive refinement ----
  // Ever-finer power-of-two sub-lattices of the full-res pixel grid until every pixel has its own simulation. Starts
  // cheap and stops when out of time, so nothing guesses GPU speed; each level is a small, abandonable draw.

  var COARSEST_STRIDE = 4096;

  // Rows per band; in ROWS so a band's cost scales with the width being drawn, as the budget does.
  var MIN_BAND_ROWS = 1;

  // ---- The per-frame work budget ----
  // A feedback loop on wall-clock frame time, relative to the DISPLAY's refresh period, not 16ms: intervals are
  // quantized to whole refreshes, and on a 30Hz or throttled display 16ms would pin the budget to its floor.
  var displayPeriodMs = 16.7;
  // Running minimum with a slow upward leak, fed by every frame (idle ones are the cleanest observation).
  var DISPLAY_PERIOD_LEAK = 1.01;
  function noteFrameCadence(now) {
    if (lastFrameAt > 0) {
      var dt = now - lastFrameAt;
      // A backgrounded tab or sleep says nothing about the refresh rate.
      if (dt > 0 && dt < 200) displayPeriodMs = Math.min(displayPeriodMs * DISPLAY_PERIOD_LEAK, dt);
    }
    lastFrameAt = now;
  }
  var lastFrameAt = 0;

  // A frame's target length: one refresh, or Settings > Performance > Work per frame. Where even an empty frame takes
  // two refreshes (a phone), one-refresh feedback pins the budget to its floor. Halved while the user interacts.
  function frameBaseMs() { return Math.max(displayPeriodMs, perf.frameMs || 0); }
  function userIsInteracting(now) { return now - lastInteractionAt < INTERACTION_HOLD_MS; }
  function frameTargetMs(now) {
    var base = frameBaseMs();
    return base > displayPeriodMs && userIsInteracting(now) ? Math.max(displayPeriodMs, base / 2) : base;
  }

  // Correcting down is a measurement; probing up is a guess. Under vsync a frame that fit says nothing about its
  // margin, but one that took TWO periods measures throughput, so the budget lands on it instead of limit-cycling.
  var BUDGET_SAFETY = 0.85;   // aim just under measured capacity, not at it
  var BUDGET_GROW = 1.1;      // gentle upward probe when a frame fit
  // How far past one period counts as an overrun rather than jitter; HARD_ is where it is taken at face value.
  var OVERRUN_RATIO = 1.15;
  var HARD_OVERRUN_RATIO = 2.5;
  var BUDGET_SMOOTHING = 0.35; // weight of each new measurement
  var INITIAL_PIXEL_BUDGET = 120000;
  // A floor on the FEEDBACK, not throughput (one band always draws): too high and the loop can never regulate down.
  var MIN_PIXEL_BUDGET = 1000;
  var MAX_PIXEL_BUDGET = 32000000;

  // ---- ...and, where the browser offers it, measuring the GPU after all ----
  // EXT_disjoint_timer_query_webgl2 (Chrome, not Safari) reports GPU time a few frames later without a stall and
  // steers the budget where present (noteGpuTime). Target: most of the period idle, about half while interacting.
  var GPU_SHARE_IDLE = 0.85;
  var GPU_SHARE_INTERACTING = 0.5;
  var INTERACTION_HOLD_MS = 300;
  var lastInteractionAt = -1e9;
  ["pointerdown", "pointermove", "wheel", "keydown", "touchstart", "touchmove"].forEach(function (type) {
    window.addEventListener(type, function () { lastInteractionAt = performance.now(); }, { passive: true, capture: true });
  });
  var gpuTimer = { ext: gl.getExtension("EXT_disjoint_timer_query_webgl2"), active: null, pending: [] };

  function gpuTimerBegin() {
    if (!gpuTimer.ext || gpuTimer.active || gpuTimer.pending.length > 8) return;
    gpuTimer.active = gl.createQuery();
    gl.beginQuery(gpuTimer.ext.TIME_ELAPSED_EXT, gpuTimer.active);
  }
  // `spent` of budget `b`'s units were dispatched inside the span.
  // slice: the frame's sliced draws, { precision, steps, maxK, draws }, for noteSliceGpuTime.
  function gpuTimerEnd(b, spent, slice) {
    if (!gpuTimer.active) return;
    gl.endQuery(gpuTimer.ext.TIME_ELAPSED_EXT);
    gpuTimer.pending.push({ query: gpuTimer.active, b: b, spent: spent, budget: b.budget, slice: slice || null });
    gpuTimer.active = null;
  }
  function gpuTimerPoll(now) {
    while (gpuTimer.pending.length && gl.getQueryParameter(gpuTimer.pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
      var rec = gpuTimer.pending.shift();
      // A disjoint reading (the GPU was reset or throttled mid-span) is void.
      var ok = !gl.getParameter(gpuTimer.ext.GPU_DISJOINT_EXT);
      var ms = gl.getQueryParameter(rec.query, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(rec.query);
      if (ok) noteGpuTime(rec.b, rec.spent, rec.budget, ms, now);
      if (ok && rec.slice) noteSliceGpuTime(rec.slice, ms / rec.slice.draws);
    }
  }
  function noteGpuTime(b, spent, budgetThen, ms, now) {
    // An Inspect run in flight shares the GPU the same way: its chunks wait behind the map's.
    var share = userIsInteracting(now) || inspectRunning() ? GPU_SHARE_INTERACTING : GPU_SHARE_IDLE;
    var targetMs = frameBaseMs() * share;
    perfStats.gpuMs = ms;
    // Only a frame that spent most of its budget measures its cost (a short one is overhead); a LONG one always does.
    if (!(ms > 0.2) || !isFinite(spent) || (spent < budgetThen * 0.5 && ms < targetMs)) return;
    var perMs = spent / ms;
    // Too slow is believed at once; faster is eased into.
    b.gpuPerMs = b.gpuPerMs > 0 && perMs > b.gpuPerMs ? b.gpuPerMs * (1 - BUDGET_SMOOTHING) + perMs * BUDGET_SMOOTHING : perMs;
    b.budget = clamp(b.gpuPerMs * targetMs, b.min, b.max);
    // What one period holds: the figure other budgets are seeded from.
    b.throughput = b.gpuPerMs * frameBaseMs();
  }

  // A work budget: the ladder's (simulated pixels) or playback's (pixel-steps). growMinUse: see noteFrameTiming.
  function makeWorkBudget(initial, min, max, growMinUse) {
    return {
      budget: initial,
      min: min,
      max: max,
      growMinUse: growMinUse || 0,
      // How much work fits in one refresh period, as last measured.
      throughput: 0,
      // The same from GPU timer queries, per ms; 0 until one reports.
      gpuPerMs: 0,
      lastSpent: 0,
      // Last frame that dispatched work. Idle frames are NOT fed back: they return in one period on any GPU.
      lastWorkAt: 0,
    };
  }
  // One budget per ladder program (keyed like `passes`). A never-drawn one is seeded from float32-standard's
  // throughput and a pessimistic cost prior: too dear under-refines a few frames; too cheap hangs the canvas.
  var DF_COST_PRIOR = 64;
  // Rungs above df as multiples of its prior, measured 3.4-5.0x (tf) and 6.5-7.9x (qf); high end taken.
  var PRECISION_COST_PRIOR = { df: DF_COST_PRIOR, tf: DF_COST_PRIOR * 5, qf: DF_COST_PRIOR * 8 };
  var DERIVED_COST_PRIOR = 5;
  var ladderBudgets = {};
  function budgetFor(precision, variant) {
    var sliced = precision !== "f32" || f32NeedsSlicing();
    var key = passKey(precision, variant) + (sliced && precision === "f32" ? ":sliced" : "");
    if (!ladderBudgets[key]) {
      var floor = sliced ? SLICE_MIN_PIXEL_BUDGET : MIN_PIXEL_BUDGET;
      var seed = INITIAL_PIXEL_BUDGET;
      var reference = ladderBudgets[passKey("f32", "standard")];
      if (reference && reference.throughput > 0) {
        var ratio = (sliced ? PRECISION_COST_PRIOR[precision] || DF_COST_PRIOR : 1) * (variant !== "standard" ? DERIVED_COST_PRIOR : 1);
        seed = clamp(reference.throughput * BUDGET_SAFETY / ratio, floor, MAX_PIXEL_BUDGET);
      } else if (sliced) {
        seed = INITIAL_PIXEL_BUDGET / (PRECISION_COST_PRIOR[precision] || DF_COST_PRIOR);
      }
      // Sliced frames can stop at their slice-time cap with budget unspent; fitting says nothing then.
      ladderBudgets[key] = makeWorkBudget(seed, floor, MAX_PIXEL_BUDGET, sliced ? 0.5 : 0);
    }
    return ladderBudgets[key];
  }
  var ladderBudget = budgetFor("f32", "standard");

  // Returns how many periods the previous work frame took (0 if none), for adaptSliceSteps.
  function noteFrameTiming(b, now) {
    var tookPeriods = 0;
    if (b.lastWorkAt > 0 && b.lastSpent > 0 && isFinite(b.lastSpent)) {
      var dt = now - b.lastWorkAt;
      // NOT rounded to whole periods: outside strict vsync a 1.3-period frame would round to 1 and grow the budget.
      var periods = Math.max(1, dt / frameTargetMs(now));
      tookPeriods = periods;
      perfStats.workFrameMs = perfStats.workFrameMs > 0 ? perfStats.workFrameMs * 0.8 + dt * 0.2 : dt;
      perfStats.workFrameMaxMs = Math.max(perfStats.workFrameMaxMs, dt);
      if (b.gpuPerMs > 0) {
        b.lastWorkAt = now;
        return tookPeriods;
      }
      if (periods > OVERRUN_RATIO) {
        // A real measurement of how much work fits in one period.
        var measured = b.lastSpent / periods;
        // A frame several periods long is not noise: taken at face value, or the next frames keep overshooting.
        var blend = periods > HARD_OVERRUN_RATIO ? 1 : BUDGET_SMOOTHING;
        b.throughput = b.throughput > 0
          ? b.throughput * (1 - blend) + measured * blend
          : measured;
        b.budget = b.throughput * BUDGET_SAFETY;
      } else if (b.lastSpent >= b.budget * b.growMinUse) {
        // Fit, by an unknowable margin: creep upward. growMinUse stops playback growing on frames that spent little.
        b.budget *= BUDGET_GROW;
        b.throughput = Math.max(b.throughput, b.budget / BUDGET_SAFETY);
      }
      b.budget = clamp(b.budget, b.min, b.max);
    }
    b.lastWorkAt = now;
    return tookPeriods;
  }

  // Left = where refinement starts (0% = one sample for the screen), right = where it stops (100% = one sim/pixel).
  function strideLadderLength() {
    // Halvings from COARSEST_STRIDE to 1, capped at one sample for the whole canvas.
    var longest = Math.max(canvas.width, canvas.height, 1);
    var coarsest = Math.min(COARSEST_STRIDE, Math.pow(2, Math.ceil(Math.log2(longest))));
    return Math.max(1, Math.round(Math.log2(coarsest)));
  }
  // 0 -> the coarsest stride on the ladder, 100 -> stride 1 (full res).
  function sliderValueToStride(sliderValue) {
    var levels = strideLadderLength();
    var step = Math.round((sliderValue / 100) * levels);
    return Math.pow(2, levels - step);
  }
  function startStride() {
    // A movie still (renderStill) has no use for coarse levels; each costs a run's latency.
    if (stillJob) return endStride();
    return Math.max(sliderValueToStride(Number(resolutionMinSlider.value)), endStride());
  }
  function endStride() {
    // A movie's frames are finished at the movie's own quality, whatever this page's limits say.
    if (stillJob) return 1;
    return sliderValueToStride(Number(resolutionMaxSlider.value));
  }
  // Settings > Performance > Antialiasing, except a movie frame, which says for itself.
  function antialiasWanted() { return stillJob ? stillJob.antialias : perf.antialias; }

  // Allocated at the largest size ever needed and used at sub-rectangles: texelFetch is explicit, so that is free.
  var accum = [null, null];   // {tex, fbo}
  var accumIndex = 0;         // which of the two currently holds the live image
  var sublattices = [];       // three {tex, fbo}, indexed 0..2 for sub-lattices 1..3
  var allocatedFor = { w: 0, h: 0 };
  var compositeProgram = null;

  function makeTarget(w, h, internalFormat, type) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat || gl.RGBA8, w, h, 0,
      gl.RGBA, type || gl.UNSIGNED_BYTE, null);
    // NEAREST, never mipmapped: interpolating point samples of a chaotic field invents colors.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex: tex, fbo: fbo, width: w, height: h };
  }
  function freeTarget(t) {
    if (!t) return;
    gl.deleteFramebuffer(t.fbo);
    gl.deleteTexture(t.tex);
  }

  // ---- The composite ----
  // Folds the accumulator and the three new sub-lattices into one image at the NEW level's size (all composites of a
  // run total 4/3 of a screen). One of each new quadruple is already held, so every pixel is simulated exactly once.
  var COMPOSITE_FRAGMENT_SOURCE = [
    "#version 300 es",
    "precision highp float;",
    "uniform sampler2D u_accum;",
    "uniform sampler2D u_subA;",
    "uniform sampler2D u_subB;",
    "uniform sampler2D u_subC;",
    // How many of the three sub-lattices are drawn (0..3); the rest fall back to the coarser level.
    "uniform int u_shown;",
    "out vec4 fragColor;",
    "void main() {",
    "  ivec2 q = ivec2(gl_FragCoord.xy);",   // index in the NEW level's grid
    "  ivec2 g = q >> 1;",                   // the coarser level's sample it came from
    "  int sel = (q.y & 1) * 2 + (q.x & 1);",
    "  if (sel == 0 || sel > u_shown) {",
    "    fragColor = texelFetch(u_accum, g, 0);",
    "  } else if (sel == 1) {",
    "    fragColor = texelFetch(u_subA, g, 0);",
    "  } else if (sel == 2) {",
    "    fragColor = texelFetch(u_subB, g, 0);",
    "  } else {",
    "    fragColor = texelFetch(u_subC, g, 0);",
    "  }",
    "}",
  ].join("\n");

  function buildCompositeProgram() {
    var prog = PhysicsGPU.linkProgram(gl, vs,
      PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, COMPOSITE_FRAGMENT_SOURCE));
    return {
      program: prog,
      posLoc: gl.getAttribLocation(prog, "a_position"),
      uniforms: {
        accum: gl.getUniformLocation(prog, "u_accum"),
        subA: gl.getUniformLocation(prog, "u_subA"),
        subB: gl.getUniformLocation(prog, "u_subB"),
        subC: gl.getUniformLocation(prog, "u_subC"),
        shown: gl.getUniformLocation(prog, "u_shown"),
      },
    };
  }

  // (Re)allocates every target to the canvas; false if anything failed, so the caller draws nothing.
  function ensureTargets() {
    if (canvas.width <= 0 || canvas.height <= 0) return false;
    if (allocatedFor.w === canvas.width && allocatedFor.h === canvas.height && accum[0]) return true;
    releaseTargets();
    try {
      if (!compositeProgram) compositeProgram = buildCompositeProgram();
      // Full res: the final level's composite output is the whole grid.
      accum[0] = makeTarget(canvas.width, canvas.height);
      accum[1] = makeTarget(canvas.width, canvas.height);
      // Half the full-res grid each way is the largest a sub-lattice needs; ceil so an odd size keeps its last row.
      var sw = Math.max(1, Math.ceil(canvas.width / 2));
      var sh = Math.max(1, Math.ceil(canvas.height / 2));
      sublattices = [makeTarget(sw, sh), makeTarget(sw, sh), makeTarget(sw, sh)];
      allocatedFor = { w: canvas.width, h: canvas.height };
      return true;
    } catch (err) {
      releaseTargets();
      return false;
    }
  }

  function releaseTargets() {
    freeTarget(accum[0]); freeTarget(accum[1]);
    accum[0] = accum[1] = null;
    sublattices.forEach(freeTarget);
    sublattices = [];
    freeTarget(aaAccum);
    aaAccum = null;
    allocatedFor = { w: 0, h: 0 };
  }

  // ---- Antialiasing ----
  // Extra whole-screen passes offset by fractions of a pixel, averaged: an area estimate, nothing interpolated.
  // Sub-pixel chaos averages toward gray, which is truthful. Runs once the ladder settles; sample 0 is the render.
  var MAX_AA_SAMPLES = 4;
  var aaAccum = null;       // RGBA16F, full res: the running average
  var presentProgram = null;

  // Needs a float target: at 8 bits a 1/n blend rounds later samples away after about four.
  function antialiasSupported() { return hasFloatColorBuffer; }

  // R2 low-discrepancy sequence: even coverage without random clumping or a grid's axis alignment. i=0 is the center.
  var R2_A1 = 0.7548776662466927;   // 1/phi2,   phi2 = the plastic number
  var R2_A2 = 0.5698402909980532;   // 1/phi2^2
  function aaOffset(i) {
    if (i === 0) return { x: 0, y: 0 };
    return {
      x: ((0.5 + R2_A1 * i) % 1) - 0.5,
      y: ((0.5 + R2_A2 * i) % 1) - 0.5,
    };
  }

  // Texture -> bound framebuffer, one texel per pixel: blitFramebuffer refuses float-to-fixed conversion.
  var PRESENT_FRAGMENT_SOURCE = [
    "#version 300 es",
    "precision highp float;",
    "uniform sampler2D u_src;",
    "out vec4 fragColor;",
    "void main() {",
    // A goal pixel (challengeGoalOrder) is clear; any sample of one clears the whole pixel, or a sliver of goal
    // would average away under the antialiasing.
    "  vec4 p = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0);",
    "  fragColor = p.a < 0.999 ? vec4(0.0) : p;",
    "}",
  ].join("\n");

  function buildPresentProgram() {
    var prog = PhysicsGPU.linkProgram(gl, vs,
      PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, PRESENT_FRAGMENT_SOURCE));
    return {
      program: prog,
      posLoc: gl.getAttribLocation(prog, "a_position"),
      src: gl.getUniformLocation(prog, "u_src"),
    };
  }

  function drawPresent(srcTex, w, h) {
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(presentProgram.program);
    bindQuad(presentProgram.posLoc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(presentProgram.src, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function ensureAaTarget() {
    if (aaAccum) return true;
    if (!antialiasSupported()) return false;
    try {
      if (!presentProgram) presentProgram = buildPresentProgram();
      aaAccum = makeTarget(canvas.width, canvas.height, gl.RGBA16F, gl.HALF_FLOAT);
      return true;
    } catch (err) {
      freeTarget(aaAccum);
      aaAccum = null;
      return false;
    }
  }

  function beginAntialias() {
    if (!ensureAaTarget()) return false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, aaAccum.fbo);
    gl.disable(gl.BLEND);
    drawPresent(accum[accumIndex].tex, canvas.width, canvas.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    progressive.aaSample = 1;
    return true;
  }

  // A constant-alpha blend of 1/n IS the running mean after n samples: one float target, no extra pass.
  function drawAaBand(pixelsAvailable) {
    // The whole screen, unless a pan reused pixels that were ALREADY antialiased; those are left alone.
    var region = levelSimRegion(1, 0, 0, true);
    if (region.rows === 0 && progressive.band === 0) return REUSE_FREE_COST;
    var at = locateBand(region, progressive.band);
    if (!at) return 0;
    var n = progressive.aaSample + 1;         // the sample being added
    var off = aaOffset(progressive.aaSample); // 0-based index of that sample
    var slicedPrograms = slicedProgramsForGrid();
    if (slicedPrograms) {
      return drawSlicedTile(slicedPrograms, { target: aaAccum, w: canvas.width, h: canvas.height, stride: 1,
        originX: off.x, originY: off.y, blend: n, region: region }, pixelsAvailable);
    }
    var rect = at.rect;
    var rows = Math.min(Math.max(MIN_BAND_ROWS, Math.floor(pixelsAvailable / Math.max(rect.w, 1))), rect.h - at.row);
    gl.bindFramebuffer(gl.FRAMEBUFFER, aaAccum.fbo);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(rect.x, rect.y + at.row, rect.w, rows);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    gl.blendColor(0, 0, 0, 1 / n);
    drawSublattice(1, off.x, off.y);
    perfStats.drawsThisFrame += 1;
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    progressive.band += rows;
    return rows * rect.w;
  }

  // Sample count of a level per axis; ceil so a partial last cell is still painted.
  function levelWidth(stride) { return Math.max(1, Math.ceil(canvas.width / stride)); }
  function levelHeight(stride) { return Math.max(1, Math.ceil(canvas.height / stride)); }

  // ---- Rendering progress ring ----
  // Checkpoints are pinned to strides 32px..1 (coarser reads as 0%); a run stopped short still fills once complete.
  var RENDER_RING_STRIDE_CHECKPOINTS = [32, 16, 8, 4, 2];
  var RENDER_RING_CIRCUMFERENCE = 2 * Math.PI * 17; // matches the r=17 circles in chaos.html

  function renderRingSublatticeFraction() {
    var height = Math.max(1, currentPassRows());
    var bandFraction = Math.min(1, progressive.band / height);
    if (progressive.sublattice <= 0) return bandFraction;
    return Math.min(1, ((progressive.sublattice - 1) + bandFraction) / 3);
  }

  function renderRingGrayFraction() {
    if (progressive.complete) return 1;
    if (progressive.accumStride === 1) return 1;
    var idx = RENDER_RING_STRIDE_CHECKPOINTS.indexOf(progressive.accumStride);
    if (idx < 0) return 0; // coarser than 32px, or nothing accumulated yet
    return Math.min(1, (idx + renderRingSublatticeFraction()) / RENDER_RING_STRIDE_CHECKPOINTS.length);
  }

  function renderRingAaFraction() {
    if (progressive.aaSample <= 0) return 0;
    if (progressive.complete) return 1;
    var bandFraction = Math.min(1, progressive.band / Math.max(1, currentPassRows()));
    return Math.min(1, ((progressive.aaSample - 1) + bandFraction) / MAX_AA_SAMPLES);
  }

  function setRenderRingFraction(circle, fraction) {
    circle.style.strokeDasharray = RENDER_RING_CIRCUMFERENCE;
    circle.style.strokeDashoffset = RENDER_RING_CIRCUMFERENCE * (1 - fraction);
  }

  // The ring's numbers as text for the open menu; "complete" rather than "4 of 4", which read as one more to come.
  function renderProgressLabelText() {
    if (progressive.complete) return "Rendering Complete";
    if (progressive.aaSample > 0) {
      return "Antialiasing Progress: " + Math.min(progressive.aaSample, MAX_AA_SAMPLES) +
        " of " + MAX_AA_SAMPLES + " samples per pixel";
    }
    var stride = progressive.accumStride || progressive.stride || startStride();
    return "Rendering Progress: " + (stride <= 1 ? "1 sim/px" : "1 sim per " + stride + "px");
  }

  // Called from presentFrame, so never more than a frame stale. During playback the ring reports playback instead.
  function playbackRingFraction() {
    if (timeline.catchingUp) return timeline.catchUpFraction;
    if (timeline.stride <= 1) return 1;
    var idx = RENDER_RING_STRIDE_CHECKPOINTS.indexOf(timeline.stride);
    return idx < 0 ? 0 : idx / RENDER_RING_STRIDE_CHECKPOINTS.length;
  }
  function playbackProgressLabelText() {
    if (timeline.catchingUp) {
      return "Playback: catching up to step " + timeline.step.toLocaleString() +
        " (" + Math.floor(timeline.catchUpFraction * 100) + "%)";
    }
    return "Playback: " + (timeline.stride <= 1 ? "1 sim/px" : "1 sim per " + timeline.stride + "px");
  }
  function updateRenderProgressRing() {
    var playback = timeline.playing && timeline.drawing;
    var gray = playback ? playbackRingFraction() : renderRingGrayFraction();
    var aa = playback ? 0 : renderRingAaFraction();
    setRenderRingFraction(renderProgressRingCoarse, gray);
    setRenderRingFraction(renderProgressRingAa, aa);
    setRenderRingFraction(renderProgressRingCoarseOpen, gray);
    setRenderRingFraction(renderProgressRingAaOpen, aa);
    renderProgressLabel.textContent = playback ? playbackProgressLabelText() : renderProgressLabelText();
    updateRenderProgressPrecision();
  }

  // Precision badge, following effectivePrecision (what is ACTUALLY drawn). Writes skipped while unchanged.
  var renderProgressPrecisionShown = null;
  function updateRenderProgressPrecision() {
    // Reachable from setup before the precision machinery is declared.
    if (!PRECISION_LADDER || !precisionMode) return;
    var precision = effectivePrecision();
    if (precision === renderProgressPrecisionShown) return;
    renderProgressPrecisionShown = precision;
    var extended = precision !== "f32";
    // Attributes, not the .hidden property: SVG elements have none.
    renderProgressGlyphs.forEach(function (use) {
      if (extended) use.setAttribute("href", "#precision-glyph-" + precision);
      else use.removeAttribute("href");
      if (extended) use.removeAttribute("hidden"); else use.setAttribute("hidden", "");
    });
    if (renderProgressPrecisionGlyph) {
      if (extended) renderProgressPrecisionGlyph.removeAttribute("hidden");
      else renderProgressPrecisionGlyph.setAttribute("hidden", "");
    }
    if (renderProgressPrecisionText) {
      renderProgressPrecisionText.textContent = PRECISION_TITLES[precision] +
        (extended ? ": Enables high zoom but loads " + PRECISION_SLOWDOWN[precision] + "X slower" : "");
    }
  }

  // Abandons the run in flight but NOT the picture on screen, so a pan never flickers through black.
  function resetProgressive() {
    // Picture reuse: decide, while the run's state still says what it reached, whether to keep its picture.
    if (reuseEnabled) reuseCapture();
    reuse.run = null;
    progressive.stride = 0;
    progressive.sublattice = 1;
    progressive.band = 0;
    progressive.complete = false;
    progressive.accumStride = 0;
    progressive.aaSample = 0;
    // A half-simulated tile belongs to the view that was just abandoned.
    progressive.tile = null;
    progressive.tileX = 0;
    updateRenderProgressRing();
  }

  // Starts a run. Even the coarsest level goes through the banded path: the left slider can be dragged to full res.
  function beginProgressive() {
    if (reuseEnabled) { reuseNoteImage(); reusePlanRun(); }
    if (isViewScaledOutput()) requestBounceMax();
    progressive.stride = startStride();
    // See FIRST_LEVEL_SAMPLES: the coarsest levels cost as much as a useful one.
    while (progressive.stride > endStride() &&
           levelWidth(progressive.stride) * levelHeight(progressive.stride) < FIRST_LEVEL_SAMPLES) {
      progressive.stride /= 2;
    }
    progressive.sublattice = 0;   // 0 = the base level, drawn straight into the accumulator
    progressive.band = 0;
    progressive.complete = false;
    progressive.accumStride = 0;
    // Both describe the view, not the image, so they belong with the start of a run.
    updateInspectMarkers();
    updatePrecisionReadout();
    beginPerfRun();
  }

  // Blits a level magnified by its stride. The destination is w*stride, NOT the canvas size: levelWidth rounds up,
  // so scaling to the canvas would squash each level differently and the image would creep. GL clips the overhang.
  function presentLevel(target, w, h, stride) {
    // blitFramebuffer honors the scissor box.
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w * stride, h * stride, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    viewPictured = true;
  }

  // ---- Picture reuse: the machinery (see the state's own comment, above) ----

  function reuseLookKey() {
    return [sceneGeneration, renderedSteps(), simulationSteps, displayMode ? displayMode.id : 0,
      colorZoomEnabled ? 1 : 0, lowSaturationEnabled ? 1 : 0, ColorBlind.id(), bounceMaxValue, canvas.width, canvas.height].join(" ") +
      (frictionUniform ? " " + drawnFriction() : "");
  }

  function reuseDropSource() {
    freeTarget(reuse.source);
    reuse.source = null;
    reuse.run = null;
  }

  // Called as a run starts. Not while the timeline moves: a run across several steps is a picture of none.
  function reuseNoteImage() {
    if (timeline.playing || timeline.following) { reuse.image = null; return; }
    reuse.image = {
      center: { x: view.center.x, xLo: view.center.xLo, y: view.center.y, yLo: view.center.yLo },
      scale: view.scale, look: reuseLookKey(), precision: effectivePrecision(),
    };
  }

  // to - from on one axis of two double-double centers: at the zoom limit a whole pan lives in the low halves.
  function reuseCenterDelta(from, to, axis) {
    var lows = PhysicsDF.twoSum64(to[axis + "Lo"], -from[axis + "Lo"]);
    return ((to[axis] - from[axis]) + lows[0]) + lows[1];
  }

  // Pixel p of this view shows source texel floor(a*(p+0.5)+b): a = ratio of scales, b = what is left over.
  function reusePlanRun() {
    reuse.run = null;
    if (!reuse.source || timeline.playing || timeline.following) return;
    var W = canvas.width, H = canvas.height;
    if (reuse.source.width !== W || reuse.source.height !== H) { reuseDropSource(); return; }
    if (reuse.look !== reuseLookKey()) return;
    var a = view.scale / reuse.scale;
    if (!(a > 0) || !isFinite(a)) return;
    // See the state's comment: their colors depend on the zoom.
    if (displayMode.id !== 0 && a !== 1) return;
    var perWorld = H / reuse.scale;
    var bx = 0.5 * W * (1 - a) + perWorld * reuseCenterDelta(reuse.center, view.center, "x");
    var by = 0.5 * H * (1 - a) + perWorld * reuseCenterDelta(reuse.center, view.center, "y");
    var samePrecision = reuse.precision === effectivePrecision();
    // The same view at another precision asks what the OTHER arithmetic makes of it; no preview of that.
    if (a === 1 && bx === 0 && by === 0 && !samePrecision) return;
    // Exact when every sample this run wants is one the source HAS: same scale, pan a whole number of source samples.
    var sourceStride = reuse.stride;
    var snappedX = Math.round(bx / sourceStride) * sourceStride, snappedY = Math.round(by / sourceStride) * sourceStride;
    var exact = a === 1 && sourceStride >= 1 && sourceStride <= endStride() && samePrecision &&
      Math.abs(bx - snappedX) < 1e-4 && Math.abs(by - snappedY) < 1e-4;
    if (exact) { bx = snappedX; by = snappedY; }
    // The pixels of this view the source has something for.
    var x0 = clamp(Math.ceil(-bx / a - 0.5), 0, W), x1 = clamp(Math.ceil((W - bx) / a - 0.5), 0, W);
    var y0 = clamp(Math.ceil(-by / a - 0.5), 0, H), y1 = clamp(Math.ceil((H - by) / a - 0.5), 0, H);
    if (x1 <= x0 || y1 <= y0) return;
    // Of those, the ones whose source texel had been antialiased (see levelSimRegion).
    var aa = null, r = reuse.aaRect;
    if (exact && r) {
      aa = { x0: Math.max(x0, r.x0 - bx), y0: Math.max(y0, r.y0 - by), x1: Math.min(x1, r.x1 - bx), y1: Math.min(y1, r.y1 - by) };
      if (aa.x1 <= aa.x0 || aa.y1 <= aa.y0) aa = null;
    }
    reuse.run = {
      a: a, bx: bx, by: by, exact: exact, aa: aa,
      // How coarse the source looks from here, in this view's pixels.
      effStride: reuse.stride / a,
      x0: x0, y0: y0, x1: x1, y1: y1,
      coverage: ((x1 - x0) * (y1 - y0)) / (W * H),
      ladderWon: false,
    };
  }

  // The ladder wins once it has a finished level at least as fine as the source looks from here (ties to the ladder).
  function reuseLadderWins() {
    var run = reuse.run;
    if (!run) return true;
    if (run.ladderWon) return true;
    if (progressive.accumStride > 0 && progressive.accumStride <= Math.max(run.effStride, endStride())) run.ladderWon = true;
    return run.ladderWon;
  }

  // Called as a run is abandoned, BEFORE its state is cleared: keeps the ladder's picture if it bettered the source.
  function reuseCapture() {
    var image = reuse.image;
    if (!image || !accum[accumIndex]) return;
    var fromAa = progressive.complete && progressive.aaSample > 0 && !!aaAccum;
    var stride = fromAa ? 1 : progressive.accumStride;
    if (!(stride > 0)) return;
    var run = reuse.run;
    if (run && !reuseLadderWins() && run.coverage >= REUSE_KEEP_COVERAGE) return;
    var W = canvas.width, H = canvas.height;
    if (reuse.source && (reuse.source.width !== W || reuse.source.height !== H)) reuseDropSource();
    try {
      if (!reuse.source) reuse.source = makeTarget(W, H);
      if (!presentProgram) presentProgram = buildPresentProgram();
    } catch (err) {
      reuseDropSource();
      return;
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    if (fromAa) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, reuse.source.fbo);
      drawPresent(aaAccum.tex, W, H);
    } else {
      // The last finished level, magnified as presentLevel does (mid-antialias: the accumulator, not the average).
      var w = levelWidth(stride), h = levelHeight(stride);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, accum[accumIndex].fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, reuse.source.fbo);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w * stride, h * stride, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    reuse.center = image.center;
    reuse.scale = image.scale;
    reuse.look = image.look;
    reuse.precision = image.precision;
    reuse.stride = stride;
    // Finished everywhere if the run was; otherwise only the rectangle this run skipped.
    reuse.aaRect = progressive.complete ? { x0: 0, y0: 0, x1: W, y1: H }
      : (stride === 1 && run && run.exact ? run.aa : null);
    reuse.image = null;
  }

  // The part of a level still to be SIMULATED, as rectangles in level coordinates, plus the rectangle the source
  // covers. The covered samples form one rectangle; what is left is at most four more around it.
  function levelSimRegion(stride, originX, originY, forAntialias) {
    var w = levelWidth(stride), h = levelHeight(stride);
    var whole = { rects: [{ x: 0, y: 0, w: w, h: h }], covered: null, rows: h };
    var run = reuse.run;
    if (!run || !run.exact) return whole;
    // An AA pass is only skipped where the source's pixels were already antialiased.
    var have = forAntialias ? run.aa : run;
    if (!have) return whole;
    var cx0 = clamp(Math.ceil((have.x0 - originX) / stride), 0, w);
    var cx1 = clamp(Math.floor((have.x1 - 1 - originX) / stride) + 1, 0, w);
    var cy0 = clamp(Math.ceil((have.y0 - originY) / stride), 0, h);
    var cy1 = clamp(Math.floor((have.y1 - 1 - originY) / stride) + 1, 0, h);
    if (cx1 <= cx0 || cy1 <= cy0) return whole;
    var rects = [];
    if (cy0 > 0) rects.push({ x: 0, y: 0, w: w, h: cy0 });
    if (cx0 > 0) rects.push({ x: 0, y: cy0, w: cx0, h: cy1 - cy0 });
    if (cx1 < w) rects.push({ x: cx1, y: cy0, w: w - cx1, h: cy1 - cy0 });
    if (cy1 < h) rects.push({ x: 0, y: cy1, w: w, h: h - cy1 });
    var rows = 0;
    rects.forEach(function (r) { rows += r.h; });
    return { rects: rects, covered: { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 }, rows: rows };
  }

  // progressive.band counts rows through the region's rectangles in turn; this finds which one and how far.
  function locateBand(region, band) {
    for (var i = 0; i < region.rects.length; i++) {
      if (band < region.rects[i].h) return { rect: region.rects[i], row: band };
      band -= region.rects[i].h;
    }
    return null;
  }

  // Where sub-lattice k of a step from `stride` to stride/2 sits: half a cell across, down, or both.
  function sublatticeOrigin(k, stride) {
    var half = stride / 2;
    return { x: (k === 0 || k === 2) ? 0 : half, y: (k === 0 || k === 1) ? 0 : half };
  }

  // Rows the pass in progress has to draw: what progressive.band counts toward.
  function currentPassRows() {
    if (progressive.aaSample > 0) return levelSimRegion(1, 0, 0, true).rows;
    var stride = progressive.stride || startStride();
    var origin = sublatticeOrigin(progressive.sublattice, stride);
    return levelSimRegion(stride, origin.x, origin.y, false).rows;
  }

  var REUSE_FILL_FRAGMENT_SOURCE = [
    "#version 300 es",
    "precision highp float;",
    "uniform sampler2D u_source;",
    "uniform int u_stride;",
    "uniform ivec2 u_origin;",   // the level's origin plus the pan, in source texels
    "out vec4 fragColor;",
    "void main() {",
    "  fragColor = texelFetch(u_source, ivec2(gl_FragCoord.xy) * u_stride + u_origin, 0);",
    "}",
  ].join("\n");
  // While the source is the better picture: source where it has a texel, else the ladder, else a dim edge smear.
  var REUSE_PRESENT_FRAGMENT_SOURCE = [
    "#version 300 es",
    "precision highp float;",
    "uniform sampler2D u_source;",
    "uniform sampler2D u_ladder;",
    "uniform int u_ladderStride;",   // 0: the ladder has no finished level yet
    "uniform float u_a;",
    "uniform vec2 u_b;",
    "uniform ivec2 u_sourceSize;",
    "out vec4 fragColor;",
    "void main() {",
    "  ivec2 q = ivec2(floor(u_a * gl_FragCoord.xy + u_b));",
    "  if (all(greaterThanEqual(q, ivec2(0))) && all(lessThan(q, u_sourceSize))) {",
    "    fragColor = texelFetch(u_source, q, 0);",
    "  } else if (u_ladderStride > 0) {",
    "    fragColor = texelFetch(u_ladder, ivec2(gl_FragCoord.xy) / u_ladderStride, 0);",
    "  } else {",
    // Neither has this pixel yet (a strip a drag just exposed): the source's dimmed edge; black read as tearing.
    "    ivec2 edge = clamp(q, ivec2(0), u_sourceSize - 1);",
    "    fragColor = vec4(texelFetch(u_source, edge, 0).rgb * 0.3, 1.0);",
    "  }",
    "}",
  ].join("\n");
  var reusePrograms = null;
  function ensureReusePrograms() {
    if (reusePrograms) return reusePrograms;
    function build(source, names) {
      var prog = PhysicsGPU.linkProgram(gl, vs, PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, source));
      var out = { program: prog, posLoc: gl.getAttribLocation(prog, "a_position"), uniforms: {} };
      names.forEach(function (n) { out.uniforms[n] = gl.getUniformLocation(prog, "u_" + n); });
      return out;
    }
    reusePrograms = {
      fill: build(REUSE_FILL_FRAGMENT_SOURCE, ["source", "stride", "origin"]),
      present: build(REUSE_PRESENT_FRAGMENT_SOURCE, ["source", "ladder", "ladderStride", "a", "b", "sourceSize"]),
    };
    return reusePrograms;
  }

  function reuseFillCovered(target, stride, originX, originY, region) {
    if (!region.covered) return;
    var prog = ensureReusePrograms().fill, c = region.covered;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, levelWidth(stride), levelHeight(stride));
    gl.disable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(c.x, c.y, c.w, c.h);
    gl.useProgram(prog.program);
    bindQuad(prog.posLoc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, reuse.source.tex);
    gl.uniform1i(prog.uniforms.source, 0);
    gl.uniform1i(prog.uniforms.stride, stride);
    gl.uniform2i(prog.uniforms.origin, originX + reuse.run.bx, originY + reuse.run.by);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function presentWithSource(level) {
    var prog = ensureReusePrograms().present, run = reuse.run;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(prog.program);
    bindQuad(prog.posLoc);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, level ? level.target.tex : reuse.source.tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, reuse.source.tex);
    gl.uniform1i(prog.uniforms.source, 0);
    gl.uniform1i(prog.uniforms.ladder, 1);
    gl.uniform1i(prog.uniforms.ladderStride, level ? level.stride : 0);
    gl.uniform1f(prog.uniforms.a, run.a);
    gl.uniform2f(prog.uniforms.b, run.bx, run.by);
    gl.uniform2i(prog.uniforms.sourceSize, reuse.source.width, reuse.source.height);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (level) viewPictured = true;
  }

  // Draws about `pixelsAvailable` more of the current level; returns the real cost (0: the level is done).
  function drawSublatticeBand(pixelsAvailable) {
    var k = progressive.sublattice;
    var w = levelWidth(progressive.stride);
    var h = levelHeight(progressive.stride);
    var target = k === 0 ? accum[accumIndex] : sublattices[k - 1];
    var origin = sublatticeOrigin(k, progressive.stride), originX = origin.x, originY = origin.y;
    // The whole level, unless a pan reuses the last picture: then only what it exposed.
    var region = levelSimRegion(progressive.stride, originX, originY, false);
    if (progressive.band === 0 && progressive.tileX === 0 && !progressive.tile) {
      reuseFillCovered(target, progressive.stride, originX, originY, region);
      if (region.rows === 0) return REUSE_FREE_COST;
    }
    var at = locateBand(region, progressive.band);
    if (!at) return 0;
    // Above float32: a slice of a tile rather than a band, see "Sliced rendering".
    var slicedPrograms = slicedProgramsForGrid();
    if (slicedPrograms) {
      return drawSlicedTile(slicedPrograms, { target: target, w: w, h: h, stride: progressive.stride,
        originX: originX, originY: originY, blend: 0, region: region }, pixelsAvailable);
    }
    var rect = at.rect;
    var rows = Math.min(Math.max(MIN_BAND_ROWS, Math.floor(pixelsAvailable / Math.max(rect.w, 1))), rect.h - at.row);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, w, h);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(rect.x, rect.y + at.row, rect.w, rows);
    drawSublattice(progressive.stride, originX, originY);
    perfStats.drawsThisFrame += 1;
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    progressive.band += rows;
    return rows * rect.w;
  }

  // Composites into the spare accumulator at the finer size; the caller adopts it (level done) or only shows it.
  function runComposite(shown) {
    var dst = accum[1 - accumIndex];
    var fineW = levelWidth(progressive.stride / 2);
    var fineH = levelHeight(progressive.stride / 2);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, fineW, fineH);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(compositeProgram.program);
    bindQuad(compositeProgram.posLoc);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, accum[accumIndex].tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, sublattices[0].tex);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, sublattices[1].tex);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, sublattices[2].tex);
    gl.uniform1i(compositeProgram.uniforms.accum, 0);
    gl.uniform1i(compositeProgram.uniforms.subA, 1);
    gl.uniform1i(compositeProgram.uniforms.subB, 2);
    gl.uniform1i(compositeProgram.uniforms.subC, 3);
    gl.uniform1i(compositeProgram.uniforms.shown, shown);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { target: dst, w: fineW, h: fineH, stride: progressive.stride / 2 };
  }

  // Exactly one canvas update per frame: a panning frame walks a dozen levels, and only the last is seen.
  function presentFrame() {
    updateRenderProgressRing();
    if (progressive.aaSample > 0 && aaAccum) {
      drawPresent(aaAccum.tex, canvas.width, canvas.height);
      viewPictured = true;
      return;
    }
    var level = null;
    if (progressive.sublattice > 1) {
      level = runComposite(progressive.sublattice - 1);
    } else if (progressive.accumStride > 0) {
      level = { target: accum[accumIndex], w: levelWidth(progressive.accumStride),
        h: levelHeight(progressive.accumStride), stride: progressive.accumStride };
    }
    // Picture reuse: the last picture stays up until the ladder has bettered it.
    if (!reuseLadderWins()) presentWithSource(level);
    else if (level) presentLevel(level.target, level.w, level.h, level.stride);
  }

  function stepProgressive(now) {
    if (!ensureTargets()) return;
    if (progressive.stride === 0) beginProgressive();
    if (progressive.complete) {
      // Idle. Forgotten here, not in finishRun: during a drag every frame restarts AND completes a run.
      ladderBudget.lastWorkAt = 0;
      ladderBudget.lastSpent = 0;
      return;
    }

    // Each (precision, display mode) keeps its own budget rather than inheriting one tuned to something else.
    var drawingWith = budgetFor(effectivePrecision(), wantedVariant());
    if (drawingWith !== ladderBudget) {
      ladderBudget = drawingWith;
      ladderBudget.lastWorkAt = 0;
      ladderBudget.lastSpent = 0;
    }
    // See f32SlicedPending: nothing safe to draw yet.
    if (f32SlicedPending()) return;
    // Before the timing below: the interval should run from work issued to the GPU being free.
    if (lastFrameStillRunning(now)) { perfStats.busyWaits += 1; return; }
    gpuTimerPoll(now);
    adaptSliceSteps(noteFrameTiming(ladderBudget, now));
    sliceFrameMs = 0;
    sliceFrameDraws = null;
    perfStats.drawsThisFrame = 0;
    var pixelBudget = ladderBudget.budget;
    gpuTimerBegin();
    try {
      stepProgressiveWork(pixelBudget);
    } finally {
      if (sliceFrameDraws) sliceFrameDraws.draws = perfStats.drawsThisFrame;
      gpuTimerEnd(ladderBudget, ladderBudget.lastSpent, sliceFrameDraws && sliceFrameDraws.draws > 0 ? sliceFrameDraws : null);
      noteFrameIssued(now);
      perfStats.drawsLastFrame = perfStats.drawsThisFrame;
      notePerfRunProgress(now);
    }
  }

  function stepProgressiveWork(pixelBudget) {
    var spent = 0;

    // Antialiasing runs on the same budget and banding: a whole-screen sample costs as much as the whole ladder.
    if (progressive.aaSample > 0) {
      while (spent < pixelBudget || spent === 0) {
        var aaCost = drawAaBand(pixelBudget - spent);
        if (progressive.stride === 0) break; // a pass just built restarted the run (onPassReady)
        if (aaCost === 0) break;
        spent += aaCost;
        if (progressive.band < currentPassRows()) continue;
        progressive.aaSample += 1;
        progressive.band = 0;
        updateResolutionBoundsUI();
        if (progressive.aaSample >= MAX_AA_SAMPLES) return finishRun(spent);
      }
      ladderBudget.lastSpent = spent;
      presentFrame();
      return;
    }

    var width = levelWidth(progressive.stride);
    var levelChanged = false;

    // Always at least one band per frame, however tight the budget: forward progress beats the frame target.
    while (spent < pixelBudget || spent === 0) {
      var bandCost = drawSublatticeBand(pixelBudget - spent);
      if (progressive.stride === 0) break;
      if (bandCost === 0) break;
      spent += bandCost;
      if (progressive.band < currentPassRows()) continue;

      if (progressive.sublattice === 0) {
        // The base level just landed; it IS the accumulator already.
        progressive.accumStride = progressive.stride;
        progressive.sublattice = 1;
        progressive.band = 0;
        levelChanged = true;
        if (progressive.stride <= endStride()) return finishRun(spent);
        continue;
      }

      if (progressive.sublattice < 3) {
        progressive.sublattice += 1;
        progressive.band = 0;
        continue;
      }

      runComposite(3);
      accumIndex = 1 - accumIndex;
      progressive.stride /= 2;
      progressive.accumStride = progressive.stride;
      progressive.sublattice = 1;
      progressive.band = 0;
      levelChanged = true;
      if (progressive.stride <= endStride()) return finishRun(spent);
      width = levelWidth(progressive.stride);
    }
    ladderBudget.lastSpent = spent;
    presentFrame();
    if (levelChanged) updateResolutionBoundsUI();
  }

  // Recorded here too: during a drag EVERY frame restarts and finishes a run, and the budget must still adapt.
  function finishRun(spent) {
    ladderBudget.lastSpent = spent || 0;
    // With antialiasing on this is only the first sample, and only once the ladder reached 1 sim/px (else it blurs).
    if (progressive.aaSample === 0 && endStride() <= 1 && antialiasWanted() &&
        progressive.accumStride === 1 && beginAntialias()) {
      progressive.band = 0;
      presentFrame();
      updateResolutionBoundsUI();
      return;
    }
    progressive.complete = true;
    progressive.sublattice = 1; // so presentFrame shows the accumulator, not a preview
    presentFrame();
    updateResolutionBoundsUI();
    samplePrecisionAfterRun();
    deliverStill();
  }

  // A resize drops every target and restarts refinement. canvasArea can be display:none (shared document): then
  // skip and let the ResizeObserver call back. view.scale is world per canvas height, so a taller window keeps its
  // world; the small-window dock instead pins the top-left corner (pinViewCornerOnResize) so its sheet just covers.
  var pinViewCornerOnResize = false;
  function pinViewTopLeft(oldW, oldH, newW, newH) {
    if (!(oldW > 1 && oldH > 1)) return; // never sized before: nothing on screen to hold still
    var oldScale = view.scale;
    var newScale = clamp(oldScale * newH / oldH, MIN_SCALE, MAX_SCALE);
    // Corner = center + (-W/2H, +1/2) view-heights; exact products, for zoomAtClientPoint's reason.
    shiftViewCenterByProducts(0.5 * (newW - oldW) / oldH, oldScale, 0.5, oldScale - newScale);
    view.scale = newScale;
    updateZoomReadout();
  }
  // A movie still's own size in pixels (renderStill), whatever the window; null follows the window.
  var stillSize = null;
  function resizeCanvas() {
    if (canvasArea.clientWidth <= 0 || canvasArea.clientHeight <= 0) return;
    var dpr = gridDpr();
    // A capped backing store stretched by a non-integer ratio looks wrong pixelated: smooth-scale it instead.
    canvas.classList.toggle("is-upscaled", dpr < (window.devicePixelRatio || 1));
    var w = stillSize ? stillSize.width : Math.max(1, Math.round(canvasArea.clientWidth * dpr));
    var h = stillSize ? stillSize.height : Math.max(1, Math.round(canvasArea.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      if (pinViewCornerOnResize) pinViewTopLeft(canvas.width, canvas.height, w, h);
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      // Topography's pinned line survives a resize: it is anchored in world coordinates (statsOnViewChanged).
      statsResizing = true;
      markDirty();
      statsResizing = false;
      if (featureOverlayCanvas) drawFeatureOverlay();
      if (statsPanel) {
        if (statsOpen) statsPanel.relayout();
        updateStatsSampleReadout();
      }
    }
    // Spent whether or not the size changed: it was about THIS resize.
    pinViewCornerOnResize = false;
  }

  function formatZoom(z) {
    if (z >= 1e4 || (z > 0 && z < 1e-2)) return z.toExponential(2) + "×";
    return z.toFixed(2) + "×";
  }
  // [smallest length in meters, label]; 1x zoom is a 1 m tall screen.
  var ZOOM_SCALES = [
    [3, "larger than human"], [0.4, "human"], [0.07, "banana"], [2e-3, "insect"], [2e-4, "grain of sand"],
    [2e-5, "human hair width"], [1e-5, "cell"], [4e-6, "cell nucleus"], [4e-7, "bacteria"], [2e-8, "virus"],
    [2e-9, "protein"], [5e-10, "molecule"], [6e-11, "atom"], [2e-14, "subatomic"], [3e-15, "atomic nucleus"],
    [5e-16, "proton"], [1e-17, "sub proton"], [5e-19, "weak force range"], [1e-20, "LHC collision"],
    [0, "smaller than anything ever measured"]
  ];
  function lengthScaleLabel(meters) {
    for (var i = 0; i < ZOOM_SCALES.length; i++) if (meters >= ZOOM_SCALES[i][0]) return ZOOM_SCALES[i][1] + " scale";
    return "";
  }
  function updateZoomReadout() {
    var z = DEFAULT_SCALE / view.scale;
    zoomReadout.textContent = "Zoom: " + z.toPrecision(3).replace("e+", "e") + " (" + lengthScaleLabel(1 / z) + ")";
  }
  // For the Measuring Tape: meters per CSS pixel of the map.
  global.FractalGrid.metersPerPixel = function () {
    return view.scale / DEFAULT_SCALE / canvas.getBoundingClientRect().height;
  };
  global.FractalGrid.lengthScaleLabel = lengthScaleLabel;

  function pixelToUV(clientX, clientY) {
    var rect = canvas.getBoundingClientRect();
    var fx = (clientX - rect.left) * (canvas.width / rect.width);
    var fy = (clientY - rect.top) * (canvas.height / rect.height);
    return {
      uvx: (fx - 0.5 * canvas.width) / canvas.height,
      uvy: (0.5 * canvas.height - fy) / canvas.height,
    };
  }

  // Rescales so the world point under (clientX, clientY) stays put; shared by wheel and pinch.
  function zoomAtClientPoint(clientX, clientY, factor) {
    var uv = pixelToUV(clientX, clientY);
    var oldScale = view.scale;
    view.scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
    if (factor !== 1) {
      AppTips.done("zoom-in");
      AppTips.done("zoomed");
    }
    // center' = center + uv*(oldScale - newScale), formed EXACTLY: a rounded product is a lasting error at deep zoom.
    shiftViewCenterByProducts(uv.uvx, oldScale - view.scale, uv.uvy, oldScale - view.scale);
  }

  // ---- Gestures first ----
  // WebGL has one queue, so prioritizing a pan can only mean not ISSUING the render: with Prioritize panning on, a
  // frame mid-gesture just redraws the last picture moved to the view (presentWithSource); the ladder restarts after.
  var GESTURE_SETTLE_MS = 140;
  var gesture = { down: false, downAt: -1e9, movedAt: -1e9, wheelAt: -1e9 };
  function noteGestureDown() { gesture.down = true; gesture.downAt = performance.now(); }
  function noteGestureUp() { gesture.down = false; }
  function noteGestureMoved() { gesture.movedAt = performance.now(); }
  function gestureInProgress(now) {
    if (!perf.gestureFirst) return false;
    // A wheel has no "down": it is a gesture for as long as notches keep coming.
    if (now - gesture.wheelAt < GESTURE_SETTLE_MS) return true;
    return gesture.down && now - Math.max(gesture.downAt, gesture.movedAt) < GESTURE_SETTLE_MS;
  }
  // A gesture's whole frame, when it can be; false means this frame should be ordinary.
  function presentGestureFrame(now) {
    if (!reuseEnabled || stillJob || !gestureInProgress(now)) return false;
    // The ladder sits this frame out; an interval with no work must not read as a slow frame.
    function sitOut() {
      ladderBudget.lastWorkAt = 0;
      ladderBudget.lastSpent = 0;
      perfStats.presentOnlyAt = now;
      return true;
    }
    // A run in progress or finished means the view has not moved since: the right picture is up.
    if (progressive.stride !== 0 || progressive.complete) return sitOut();
    if (!ensureTargets()) return false;
    reusePlanRun();
    if (!reuse.run) return false;
    presentWithSource(null);
    updateInspectMarkers();
    return sitOut();
  }

  // ---- ...and never more than a frame behind ----
  // With Work per frame long, a frame is only issued once the GPU FINISHED the last (a fence), or the browser queues
  // a sixth of a second between the user and the screen. Nothing here runs at one display refresh.
  var frameInFlight = { sync: null, at: 0 };
  var FRAME_IN_FLIGHT_TIMEOUT_MS = 1500; // a fence that never signals must not end rendering
  function lastFrameStillRunning(now) {
    if (!frameInFlight.sync) return false;
    var done = perf.frameMs <= 0 || now - frameInFlight.at > FRAME_IN_FLIGHT_TIMEOUT_MS || gl.isContextLost() ||
      gl.getSyncParameter(frameInFlight.sync, gl.SYNC_STATUS) === gl.SIGNALED;
    if (!done) return true;
    gl.deleteSync(frameInFlight.sync);
    frameInFlight.sync = null;
    return false;
  }
  function noteFrameIssued(now) {
    if (perf.frameMs <= 0 || gl.isContextLost()) return;
    if (frameInFlight.sync) gl.deleteSync(frameInFlight.sync);
    frameInFlight.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    frameInFlight.at = now;
    // A fence only signals once the commands ahead of it have been sent.
    gl.flush();
  }

  // Also registered on every .inspect-marker (they sit over the canvas), or hovering a marker blocks zooming.
  function onWheelZoom(e) {
    e.preventDefault();
    gesture.wheelAt = performance.now();
    zoomAtClientPoint(e.clientX, e.clientY, Math.pow(1.0016, e.deltaY));
    updateZoomReadout();
    markDirty();
  }
  canvas.addEventListener("wheel", onWheelZoom, { passive: false });

  // Pans by a CLIENT-pixel delta; shared by the mouse drag and both touch gestures.
  function panByClientDelta(dxPix, dyPix) {
    var scaleFactor = canvas.width / canvas.getBoundingClientRect().width;
    if (reuseEnabled) {
      // Snap to whole pixels (whole blocks at a small end stride) so old samples stay reusable; the remainder carries over.
      var REUSE_SNAP_MAX_STRIDE = 4;
      var snap = endStride() <= REUSE_SNAP_MAX_STRIDE ? endStride() : 1;
      var wantX = dxPix * scaleFactor + reuse.panCarryX, wantY = dyPix * scaleFactor + reuse.panCarryY;
      var wholeX = Math.round(wantX / snap) * snap, wholeY = Math.round(wantY / snap) * snap;
      reuse.panCarryX = wantX - wholeX;
      reuse.panCarryY = wantY - wholeY;
      var worldPerDevicePixel = view.scale / canvas.height;
      shiftViewCenter(-wholeX * worldPerDevicePixel, wholeY * worldPerDevicePixel);
      return;
    }
    var worldPerPixel = (view.scale / canvas.height) * scaleFactor;
    shiftViewCenter(-dxPix * worldPerPixel, dyPix * worldPerPixel);
  }

  var dragging = false, lastClientX = 0, lastClientY = 0, dragDistance = 0;
  // Total movement below this is a click, not a drag.
  var CLICK_DRAG_THRESHOLD = 4;
  // A touch pans nothing until this far from the press point (distance, not path: a resting finger jitters); else it is a tap.
  var TOUCH_SLOP_PX = 10;
  var dragIsTouch = false, dragStartClientX = 0, dragStartClientY = 0;
  // False only for a touch that has not yet left its slop radius.
  var dragPastSlop = true;
  var inspectDragStartWorld = null;

  // Snapped to the hover preview's cell resolution; takes a plain {clientX, clientY} (a Touch works too).
  function snappedWorldPointFromEvent(e) {
    var uv = pixelToUV(e.clientX, e.clientY);
    return snappedWorldPointAtUV(uv.uvx, uv.uvy);
  }

  // ---- One-finger drag: mouse and single-touch share beginDrag/handleDragMove/endDrag ----
  function beginDrag(clientX, clientY, isTouch) {
    dragging = true;
    dragIsTouch = !!isTouch;
    dragStartClientX = lastClientX = clientX;
    dragStartClientY = lastClientY = clientY;
    dragDistance = 0;
    dragPastSlop = !dragIsTouch;
    if (inspectArmTakesDrag()) {
      inspectDragStartWorld = snappedWorldPointFromEvent({ clientX: clientX, clientY: clientY });
    } else {
      canvas.classList.add("dragging");
    }
  }
  function handleDragMove(clientX, clientY) {
    if (!dragPastSlop) {
      if (Math.hypot(clientX - dragStartClientX, clientY - dragStartClientY) < TOUCH_SLOP_PX) return;
      dragPastSlop = true;
      // Pick up from HERE: the slop is discarded, not delivered as a jump. No longer a tap.
      lastClientX = clientX;
      lastClientY = clientY;
      dragDistance = CLICK_DRAG_THRESHOLD;
    }
    var dxPix = clientX - lastClientX;
    var dyPix = clientY - lastClientY;
    dragDistance += Math.abs(dxPix) + Math.abs(dyPix);
    lastClientX = clientX;
    lastClientY = clientY;
    if (inspectArmTakesDrag()) {
      if (dragDistance >= CLICK_DRAG_THRESHOLD) {
        var dragEnd = snappedWorldPointFromEvent({ clientX: clientX, clientY: clientY });
        if (inspectArmMode === "grid") updateInspectGridPreview(inspectDragStartWorld, dragEnd);
        else updateInspectLinePreview(inspectDragStartWorld, dragEnd);
      }
      return;
    }
    panByClientDelta(dxPix, dyPix);
    noteGestureMoved();
    markDirty();
  }
  function endDrag(clientX, clientY) {
    if (dragging) {
      var current = snappedWorldPointFromEvent({ clientX: clientX, clientY: clientY });
      // The lock's own dots and row take over from the drag preview.
      hideInspectLinePreview();
      var wasTap = dragIsTouch ? !dragPastSlop : dragDistance < CLICK_DRAG_THRESHOLD;
      if (wasTap) {
        // A plain click locks a point (not in a Lyapunov frame, lines only); with Line armed it only
        // reminds (a real drag is needed), with Contour armed it traces. A click on Topography's pinned line releases it instead.
        if (featurePinned && featurePinnedHit(clientX, clientY)) {
          if (statsPanel) statsPanel.unpin(); else setPinnedOverlay(null);
        }
        else if (inspectArmMode === "line") showInspectToast("Drag to inspect a line");
        else if (inspectArmMode === "grid") showInspectToast("Drag a box to inspect a grid");
        else if (inspectArmMode === "contour") lockContourAt(clientX, clientY);
        // Nothing arms without the Inspect card open, so a collapsed card is checked explicitly here.
        else if (inspectMenu.isOpen()) {
          // Elsewhere a finger's tap only locks a point once Inspect (Point) is armed; unarmed it does nothing.
          if (lyapunovMode) showInspectToast("Press Inspect (Line), then drag across the map");
          else if (inspectArmMode === "point" || !dragIsTouch) lockPointAt(current);
        }
      } else if (inspectArmMode === "line") {
        lockLineOfPoints(inspectDragStartWorld, current);
      } else if (inspectArmMode === "grid") {
        lockGridOfPoints(inspectDragStartWorld, current, inspectGridSize);
      }
      inspectDragStartWorld = null;
    }
    dragging = false;
    canvas.classList.remove("dragging");
  }

  canvas.addEventListener("mousedown", function (e) { noteGestureDown(); beginDrag(e.clientX, e.clientY, false); });
  window.addEventListener("mousemove", function (e) { if (dragging) handleDragMove(e.clientX, e.clientY); });
  window.addEventListener("mouseup", function (e) { noteGestureUp(); endDrag(e.clientX, e.clientY); });

  // ---- Touch: one finger pans (same drag functions as the mouse), two fingers pinch-zoom-and-pan ----
  // touch-action:none plus {passive:false}/preventDefault() on every listener, or the page's own scroll/pinch fights the gesture.
  // A pinch is midpoint + distance only: pan by the midpoint's travel, then zoom anchored at the NEW midpoint.
  var pinchDistance = 0, pinchMidX = 0, pinchMidY = 0;

  function touchMidpoint(t0, t1) {
    return { x: (t0.clientX + t1.clientX) / 2, y: (t0.clientY + t1.clientY) / 2 };
  }
  function touchDistance(t0, t1) {
    return Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
  }

  canvas.addEventListener("touchstart", function (e) {
    e.preventDefault();
    noteGestureDown();
    if (e.touches.length === 1) {
      beginDrag(e.touches[0].clientX, e.touches[0].clientY, true);
    } else if (e.touches.length === 2) {
      // A second finger supersedes the first's pan or Inspect preview: a pinch is never an Inspect gesture.
      dragging = false;
      canvas.classList.remove("dragging");
      hideInspectLinePreview();
      inspectDragStartWorld = null;
      pinchDistance = touchDistance(e.touches[0], e.touches[1]);
      var mid = touchMidpoint(e.touches[0], e.touches[1]);
      pinchMidX = mid.x; pinchMidY = mid.y;
    }
  }, { passive: false });

  window.addEventListener("touchmove", function (e) {
    if (e.touches.length === 2) {
      e.preventDefault();
      var mid = touchMidpoint(e.touches[0], e.touches[1]);
      var dist = touchDistance(e.touches[0], e.touches[1]);
      panByClientDelta(mid.x - pinchMidX, mid.y - pinchMidY);
      // old/new: view.scale is world per pixel, so spreading fingers must shrink it. Two fingers at one spot would divide by zero.
      if (pinchDistance > 0 && dist > 0) zoomAtClientPoint(mid.x, mid.y, pinchDistance / dist);
      pinchMidX = mid.x; pinchMidY = mid.y; pinchDistance = dist;
      updateZoomReadout();
      noteGestureMoved();
      markDirty();
    } else if (e.touches.length === 1 && dragging) {
      e.preventDefault();
      handleDragMove(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: false });

  function onTouchEnd(e) {
    if (e.touches.length === 0) {
      noteGestureUp();
      if (e.type === "touchcancel") {
        dragging = false;
        canvas.classList.remove("dragging");
        hideInspectLinePreview();
        inspectDragStartWorld = null;
        pinchDistance = 0;
        return;
      }
      // changedTouches has the lifted finger's last position; e.touches is empty now.
      var last = e.changedTouches[0];
      endDrag(last.clientX, last.clientY);
      pinchDistance = 0;
    } else if (e.touches.length === 2) {
      pinchDistance = touchDistance(e.touches[0], e.touches[1]);
      var mid = touchMidpoint(e.touches[0], e.touches[1]);
      pinchMidX = mid.x; pinchMidY = mid.y;
    } else if (e.touches.length === 1) {
      // Two fingers to one: keep panning. Not while Line is armed: inspectDragStartWorld
      // was cleared at the pinch, so a resumed drag would preview from null.
      pinchDistance = 0;
      if (!inspectArmTakesDrag()) {
        dragging = true;
        dragIsTouch = true;
        lastClientX = e.touches[0].clientX;
        lastClientY = e.touches[0].clientY;
        // Never a tap: a pinch always ends with one finger resting briefly, which would otherwise lock an Inspect point.
        dragPastSlop = true;
        dragDistance = CLICK_DRAG_THRESHOLD;
        canvas.classList.add("dragging");
      }
    }
  }
  window.addEventListener("touchend", onTouchEnd, { passive: false });
  window.addEventListener("touchcancel", onTouchEnd, { passive: false });

  btnResetView.addEventListener("click", function () {
    setViewCenter(DEFAULT_CENTER.x, DEFAULT_CENTER.y);
    view.scale = DEFAULT_SCALE;
    colorZoomEnabled = false;
    colorZoomCheckbox.checked = false;
    lowSaturationEnabled = false;
    lowSaturationCheckbox.checked = false;
    setDisplayMode(DISPLAY_MODES[0]);
    updateZoomReadout();
    markDirty();
  });

  function describeStride(stride) {
    return stride <= 1 ? "1 sim/px" : stride + "px";
  }
  function updateResolutionBoundsUI() {
    var minV = Number(resolutionMinSlider.value);
    var maxV = Number(resolutionMaxSlider.value);
    resolutionRangeFill.style.left = minV + "%";
    resolutionRangeFill.style.width = Math.max(0, maxV - minV) + "%";
    var text = describeStride(startStride()) + " → " + describeStride(endStride());
    if (progressive.aaSample > 0) {
      text += progressive.complete
        ? " · " + progressive.aaSample + " samples/px"
        : " · averaging " + progressive.aaSample + "/" + MAX_AA_SAMPLES;
    } else if (progressive.stride > 0 && !progressive.complete) {
      text += " · at " + describeStride(progressive.stride);
    }
    resolutionBoundsReadout.textContent = text;
  }
  updateResolutionBoundsUI();

  // Moving a handle restarts refinement (markDirty, cheap per input tick). Handles may touch, never cross.
  function onResolutionBoundInput() {
    if (Number(resolutionMinSlider.value) > Number(resolutionMaxSlider.value)) {
      resolutionMinSlider.value = resolutionMaxSlider.value;
    }
    if (Number(resolutionMaxSlider.value) < Number(resolutionMinSlider.value)) {
      resolutionMaxSlider.value = resolutionMinSlider.value;
    }
    updateResolutionBoundsUI();
    markDirty();
    syncPerfPresetUI();
  }
  resolutionMinSlider.addEventListener("input", onResolutionBoundInput);
  resolutionMaxSlider.addEventListener("input", onResolutionBoundInput);

  // ---- Simulation steps per pixel ----
  // Drag updates only the readout; release applies: a top-end frame costs hundreds of ms and recompiles per locked point.
  function stepsFromSlider() { return Number(stepsSlider.value) * SIMULATION_STEPS_PER_NOTCH; }
  // Puts the control back in step with simulationSteps; the readout can be typed, so the slider rests on the nearest notch.
  function syncStepsUI() {
    stepsSlider.value = String(clamp(Math.round(simulationSteps / SIMULATION_STEPS_PER_NOTCH), Number(stepsSlider.min), Number(stepsSlider.max)));
    updateStepsUI(simulationSteps);
  }
  function updateStepsUI(value) {
    if (stepsReadout.value !== String(value)) stepsReadout.value = String(value);
  }
  // Locked points cached OLD-length trajectories: recompute in place, keeping colors. A failed point
  // group is removed; a line or contour point keeps its stale trajectory so the group's shape survives.
  // A group at a time through computeEntriesInSteps, so the page stays usable and a newer duration cancels the rest.
  var recomputeHandle = null;
  var recomputingInspect = false;
  function cancelRecompute() {
    if (recomputeHandle) recomputeHandle.cancel();
    recomputeHandle = null;
    recomputingInspect = false;
  }
  function recomputeLockedTrajectories() {
    cancelRecompute();
    var groups = inspectedGroups.slice();
    recomputingInspect = true;
    updateMovieInspectButton();
    function nextGroup() {
      var group = groups.shift();
      while (group && inspectedGroups.indexOf(group) < 0) group = groups.shift();
      if (!group) {
        recomputeHandle = null;
        recomputingInspect = false;
        updateInspectUI();
        return;
      }
      recomputeHandle = computeEntriesInSteps(group.points.map(function (p) { return p.worldPoint; }), function (i, entry) {
        var at = inspectedGroups.indexOf(group);
        if (at < 0) return;
        if (entry) {
          entry.color = group.points[i].color;
          group.points[i] = entry;
        } else if (group.type === "point") {
          inspectedGroups.splice(at, 1);
        }
      }, nextGroup);
    }
    nextGroup();
  }
  syncStepsUI();
  stepsSlider.addEventListener("input", function () { updateStepsUI(stepsFromSlider()); });
  stepsSlider.addEventListener("change", function () { applySimulationSteps(stepsFromSlider()); });
  // On commit only: every intermediate number would be a full re-render.
  stepsReadout.addEventListener("change", function () {
    var typed = Math.round(Number(stepsReadout.value));
    if (isFinite(typed) && typed >= 1) {
      applySimulationSteps(Math.min(typed, Number(stepsSlider.max) * SIMULATION_STEPS_PER_NOTCH));
    }
    syncStepsUI();
  });
  stepsReadout.addEventListener("keydown", function (e) {
    if (e.key === "Enter") stepsReadout.blur();
    e.stopPropagation(); // digits and arrows here are not the map's shortcuts
  });
  function applySimulationSteps(next) {
    if (next === simulationSteps) return;
    // A timeline at the end moves with the duration; one partway keeps its step unless it is now past the end.
    var timelineAtEnd = timeline.step >= simulationSteps;
    simulationSteps = next;
    if (timelineAtEnd || timeline.step > next) {
      stopTimelineClock();
      timeline.step = next;
    }
    if (timeline.stateStep > timeline.step) timeline.stateKey = null;
    updateTimelineUI();
    updateStepsUI(simulationSteps);
    // Duration belongs to the SCENE, and the editor has the same slider: write both or they drift.
    scene.simulationSteps = next;
    if (global.PhysicsUI && global.PhysicsUI.setSimulationSteps) {
      global.PhysicsUI.setSimulationSteps(next);
    }
    markDirty();
    if (inspectedGroups.length > 0) recomputeLockedTrajectories();
    else restartCurrentPreview();
  }

  colorZoomCheckbox.addEventListener("change", function () {
    colorZoomEnabled = colorZoomCheckbox.checked;
    if (colorZoomEnabled) AppTips.done("color-zoom");
    // Color Zoom only changes Standard's ramp, so land on Standard; in the change event so keyboard and Reset View go through it too.
    setDisplayMode(DISPLAY_MODES[0]);
    markDirty();
  });

  lowSaturationCheckbox.addEventListener("change", function () {
    lowSaturationEnabled = lowSaturationCheckbox.checked;
    setDisplayMode(DISPLAY_MODES[0]);
    markDirty();
  });

  // ---- The Display Mode menu's rows ----
  // Built from DISPLAY_MODES so the GLSL MODE_* constants, sample counts and thumbnails can't drift. Each row is a radio.
  var displayModeRows = [];
  DISPLAY_MODES.forEach(function (mode) {
    // Standard's row hosts a checkbox, which a <button> may not contain: a <div> with the same role/tabIndex/click wiring.
    var isStandard = mode.value === "standard";
    var row = document.createElement(isStandard ? "div" : "button");
    if (!isStandard) row.type = "button";
    row.className = "display-mode-row";
    row.setAttribute("role", "radio");
    row.dataset.mode = mode.value;

    var img = document.createElement("img");
    // Lazy: the Display card starts closed, and an image under display:none waits until it opens.
    img.loading = "lazy";
    img.decoding = "async";
    img.src = "assets/" + mode.value + ".jpg";
    img.width = 400;
    img.height = 364;
    img.alt = "";
    row.appendChild(img);

    var text = document.createElement("span");
    text.className = "display-mode-text";
    var name = document.createElement("b");
    name.className = "display-mode-name";
    name.textContent = mode.label;
    text.appendChild(name);
    // The exact #color-zoom-checkbox from chaos.html, moved (not cloned) so its listeners keep working.
    if (isStandard) {
      text.appendChild(colorZoomField);
      text.appendChild(lowSaturationField);
    } else text.appendChild(document.createTextNode(mode.blurb));
    var cost = document.createElement("span");
    cost.className = "display-mode-cost";
    cost.textContent = mode.samples === 1
      ? "1 simulation per pixel"
      : mode.samples + " simulations per pixel";
    text.appendChild(cost);
    row.appendChild(text);

    row.addEventListener("click", function () { setDisplayMode(mode); });
    displayModePanelBody.appendChild(row);
    var entry = { mode: mode, row: row, img: img };
    // Lazy loading still decides when: the first load of the original is kept for recoloring.
    img.addEventListener("load", function () {
      if (img.dataset.colorBlind) return;
      if (!thumbnailPixels[mode.value]) thumbnailPixels[mode.value] = imagePixels(img);
      paintThumbnail(entry);
    });
    displayModeRows.push(entry);
  });

  // ---- The rows' pictures under Color Blind Support: each pixel's own hue says what it showed ----
  var thumbnailPixels = {};
  function imagePixels(img) {
    var c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    var cx = c.getContext("2d");
    cx.drawImage(img, 0, 0);
    return cx.getImageData(0, 0, c.width, c.height);
  }
  // Laplacian keeps its blue and orange for both dichromacies, as laplacianColor does.
  function thumbnailRecolors(value) {
    return ColorBlind.on() && (value !== "laplacian" || ColorBlind.mode() === "monochrome");
  }
  function paintThumbnail(entry) {
    var img = entry.img, value = entry.mode.value, original = thumbnailPixels[value];
    if (!thumbnailRecolors(value)) {
      if (img.dataset.colorBlind) {
        delete img.dataset.colorBlind;
        img.src = "assets/" + value + ".jpg";
      }
      return;
    }
    if (!original || img.dataset.colorBlind === ColorBlind.mode()) return;
    var out = new ImageData(original.width, original.height), src = original.data, dst = out.data;
    for (var i = 0; i < src.length; i += 4) {
      var rgb = recolorThumbnailPixel(value, src[i] / 255, src[i + 1] / 255, src[i + 2] / 255);
      dst[i] = rgb[0] * 255;
      dst[i + 1] = rgb[1] * 255;
      dst[i + 2] = rgb[2] * 255;
      dst[i + 3] = 255;
    }
    var c = document.createElement("canvas");
    c.width = out.width;
    c.height = out.height;
    c.getContext("2d").putImageData(out, 0, 0);
    img.dataset.colorBlind = ColorBlind.mode();
    img.src = c.toDataURL("image/jpeg", 0.92);
  }
  // The inverse of each mode's shader colors (hsl2rgb at s 1, lightness 0.5 or 0.5 * magnitude), then the new scale.
  function recolorThumbnailPixel(value, r, g, b) {
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2, h = 0;
    if (d > 0) {
      if (max === r) h = 60 * (((g - b) / d + 6) % 6);
      else if (max === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
    }
    var t = h <= 300 ? (300 - h) / 300 : (h > 330 ? 1 : 0);
    if (value === "laplacian") return ColorBlind.diverging((h >= 90 && h < 300 ? -1 : 1) * Math.min(1, 2 * l));
    if (value === "gradient") {
      var a = h * Math.PI / 180;
      return ColorBlind.vector(Math.cos(a), Math.sin(a), Math.min(1, 2 * l));
    }
    if (value === "contours") {
      var line = ColorBlind.sequential(0.2 + 0.8 * t);
      return [line[0] * max, line[1] * max, line[2] * max];
    }
    return ColorBlind.sequential(t);
  }

  // ---- Color Blind Support changed (color-blind.js): the map, its pictures and every inspected point ----
  function syncLowSaturationAvailability() {
    lowSaturationCheckbox.disabled = ColorBlind.on();
    lowSaturationField.title = ColorBlind.on() ? "Low Saturation is off while Color Blind Support is on" : "";
  }
  syncLowSaturationAvailability();
  function recolorInspected() {
    function recolor(entry) {
      if (entry) entry.color = remadeInspectColor(entry.color);
    }
    inspectedGroups.forEach(function (group) { group.points.forEach(recolor); });
    if (lockJob) lockJob.entries.forEach(recolor);
    updateInspectUI();
  }
  ColorBlind.onChange(function () {
    syncLowSaturationAvailability();
    recolorInspected();
    displayModeRows.forEach(paintThumbnail);
    markDirty();
    if (statsPanel) statsPanel.relayout();
  });

  function syncDisplayModeUI() {
    displayModeRows.forEach(function (entry) {
      var on = entry.mode === displayMode;
      entry.row.setAttribute("aria-checked", on ? "true" : "false");
      // Only the selected row is a tab stop (radiogroup pattern).
      entry.row.tabIndex = on ? 0 : -1;
    });
  }

  function setDisplayMode(mode) {
    if (mode === displayMode) return;
    displayMode = mode;
    syncDisplayModeUI();
    // Full restart: the accumulator holds the old mode's picture.
    markDirty();
  }

  displayModePanelBody.addEventListener("keydown", function (event) {
    var delta = (event.key === "ArrowDown" || event.key === "ArrowRight") ? 1
      : (event.key === "ArrowUp" || event.key === "ArrowLeft") ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    var i = DISPLAY_MODES.indexOf(displayMode);
    var next = DISPLAY_MODES[(i + delta + DISPLAY_MODES.length) % DISPLAY_MODES.length];
    setDisplayMode(next);
    displayModeRows.forEach(function (entry) {
      if (entry.mode === next) entry.row.focus();
    });
  });

  syncDisplayModeUI();

  // ---- Inspection Line Sample Count: read on the NEXT Line drag or Contour click; nothing on screen changes ----
  inspectLineSampleCountSlider.value = String(inspectLineSampleCount);
  inspectLineSampleCountReadout.textContent = String(inspectLineSampleCount);
  inspectLineSampleCountSlider.addEventListener("input", function () {
    inspectLineSampleCount = Number(inspectLineSampleCountSlider.value);
    inspectLineSampleCountReadout.textContent = String(inspectLineSampleCount);
  });
  // Inspection Grid Size: the next Inspect (Grid) drag's points per side.
  inspectGridSizeSlider.value = String(inspectGridSize);
  inspectGridSizeReadout.textContent = String(inspectGridSize);
  inspectGridSizeSlider.addEventListener("input", function () {
    inspectGridSize = gridSizeOf(Number(inspectGridSizeSlider.value));
    inspectGridSizeReadout.textContent = String(inspectGridSize);
    updateInspectButtons();
  });

  // ---- Sound volume (mute button + settings slider) ----
  // Volume is shared with the editor's controls; onVolumeChange keeps every control in sync.
  function setVolumeIconState(container, volume) {
    var muted = volume <= 0;
    // Explicit "inline", not "": .vol-mute-x's stylesheet default is display:none.
    container.querySelector(".vol-arc-1").style.display = muted ? "none" : "inline";
    container.querySelector(".vol-arc-2").style.display = (muted || volume <= 0.5) ? "none" : "inline";
    container.querySelector(".vol-mute-x").style.display = muted ? "inline" : "none";
  }
  function updateVolumeUI(volume) {
    setVolumeIconState(hoverMuteBtn, volume);
    setVolumeIconState(gridSoundVolumeIcon, volume);
    gridSoundVolumeSlider.value = String(Math.round(volume * 100));
    hoverMuteBtn.setAttribute("aria-label", volume <= 0 ? "Unmute" : "Mute");
  }
  hoverMuteBtn.addEventListener("click", function () { PhysicsSound.toggleMute(); });
  // Simple Mode hides the playback row; Mute moves onto the preview's corner.
  var hoverMuteHome = hoverMuteBtn.parentNode, hoverMuteNext = hoverMuteBtn.nextSibling;
  function placeHoverMute() {
    if (global.AppMode.isSimple()) document.getElementById("hover-preview").appendChild(hoverMuteBtn);
    else hoverMuteHome.insertBefore(hoverMuteBtn, hoverMuteNext);
  }
  placeHoverMute();
  global.AppMode.onChange(placeHoverMute);
  gridSoundVolumeSlider.addEventListener("input", function () {
    PhysicsSound.setVolume(Number(gridSoundVolumeSlider.value) / 100);
  });
  PhysicsSound.onVolumeChange(updateVolumeUI);
  updateVolumeUI(PhysicsSound.getVolume());

  // ---- Hover-to-replay ----
  // Two stages so a fast cursor never queues WebGL recompiles: step-0 state via computeOffsetSceneNumeric
  // (pure JS) instantly; after HOVER_UPGRADE_DELAY_MS on the same cell, compileHoverTrajectoryGLSL and
  // replay the logged trajectory. The preview is t=0 and the replay's first row is one step later.

  var HOVER_UPGRADE_DELAY_MS = 500; // cursor dwell time before the cheap preview is upgraded to the real WebGL replay
  // Per-step hold during a replay: flat, so a replay's length is proportional to its step count.
  var HOVER_MS_PER_FRAME = 11;

  // The replay logs every step into a (numBodies x steps) texture: cap at the GPU's max texture size (WebGL2 guarantees only 2048).
  var MAX_TEXTURE_SIZE = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  function hoverStepCount() { return Math.min(simulationSteps, MAX_TEXTURE_SIZE); }

  var hoverCanvas = document.getElementById("hover-canvas");
  var hoverCtx = hoverCanvas.getContext("2d");
  // Drawing coordinates; the backing store follows the on-screen size (sizeHoverCanvas).
  var HOVER_VIEW_W = 280, HOVER_VIEW_H = 200;
  var hoverEmptyState = document.getElementById("hover-empty-state");
  var hoverReadout = document.getElementById("hover-readout");
  var hoverPlayPauseBtn = document.getElementById("hover-play-pause");
  var hoverProgressSlider = document.getElementById("hover-progress-slider");
  var hoverSpeedBtn = document.getElementById("hover-speed-btn");
  var hoverSpeedPopup = document.getElementById("hover-speed-popup");
  var hoverSpeedSlider = document.getElementById("hover-speed-slider");
  var hoverSpeedValueEl = document.getElementById("hover-speed-value");
  var hoverResetBtn = document.getElementById("hover-reset");
  var hoverPlaybackControlsEl = document.getElementById("hover-playback-controls");

  var hoverRafId = null;
  var REPLAY_LOOP_DELAY_MS = 1500;
  var hoverLoopTimer = null;
  var hoverUpgradeTimer = null;
  var hoverKey = null; // last (snapped) world point currently shown (instant preview or replay): skips redundant work while the cursor sits still or jitters within one cell
  var hoverWorldPoint = null; // the actual {x,y} behind hoverKey: kept alongside it so restartCurrentPreview can re-run runHoverAt without needing the cursor to still be there
  var isHoveringGrid = false; // true between the canvas's own mousemove and mouseleave: lets a locked-point edit made from the sidebar (while the cursor is over it, not the grid) refresh beginInspectOnlySession instead of leaving it showing a stale frame

  // ---- Playback controls (Play/Pause, Progress, Reset) ----
  // One player for whatever the panel shows (hovered replay, inspected points, or both); playbackStep is the
  // shared clock, each entry clamped to its own effectiveMaxStep. activeReplay is null in the empty state and in Inspect-only mode.
  var activeReplay = null;
  // 0-indexed step shown: a float while auto-advancing, floored where used as an index.
  var playbackStep = 0;
  var playbackPlaying = false;
  var playbackLastTickTime = 0;
  // hoverStepCount() at session start, NOT playbackClockCeiling(): the slider always spans the
  // configured duration, so an early stop shows as a thumb resting short.
  var playbackConfiguredMax = 1;
  // False only in the true empty state: disables all three controls.
  var playbackHasSession = false;
  // Stamped when code (not a click) starts playback: a Pause within PLAY_PAUSE_GRACE_MS is dropped as an intended Play.
  var playbackAutoStartedAt = -Infinity;
  // Set by a user's Pause (or scrub), cleared only by their Play: no new session autoplays in between.
  var userPaused = false;
  var PLAY_PAUSE_GRACE_MS = 300;

  function updatePlayPauseButtonUI() {
    setPlayPauseIcon(hoverPlayPauseBtn, playbackPlaying);
    hoverPlayPauseBtn.setAttribute("aria-label", playbackPlaying ? "Pause" : "Play");
  }

  // ---- Playback speed ----
  // A multiplier on the base rate, read fresh every tick. ONE speed for both Inspect's transport and the
  // Map Evolution timeline; each button is a view of it (like the two volume controls).
  var SPEED_MIN = 0.5, SPEED_MAX = 16;
  // log2(speed) space with step=1: equal travel per doubling, only whole powers of two.
  var SPEED_LOG_MIN = Math.log2(SPEED_MIN), SPEED_LOG_MAX = Math.log2(SPEED_MAX);
  function sliderValueToSpeed(v) { return Math.pow(2, v); }
  function speedToSliderValue(speed) { return Math.log2(speed); }

  function formatSpeed(v) {
    return (v < 2 ? v.toFixed(1) : String(Math.round(v))) + "x";
  }

  var playbackSpeed = 1;
  var speedRenderers = [];
  function updateSpeedUI() {
    speedRenderers.forEach(function (render) { render(); });
  }
  function setPlaybackSpeed(v) {
    playbackSpeed = clamp(v, SPEED_MIN, SPEED_MAX);
    updateSpeedUI();
  }

  function makeSpeedControl(button, popup, slider, valueEl) {
    // The HTML hardcodes matching min/max/step for a flash-free first paint; set from the same constants so they can't drift.
    slider.min = String(SPEED_LOG_MIN);
    slider.max = String(SPEED_LOG_MAX);
    slider.step = "1";

    speedRenderers.push(function () {
      var text = formatSpeed(playbackSpeed);
      button.textContent = text;
      valueEl.textContent = text;
      slider.value = String(speedToSliderValue(playbackSpeed));
    });

    // position:fixed, so placed by hand: centered above the button, clamped to the window, below if no room.
    function position() {
      var rect = button.getBoundingClientRect();
      var width = popup.offsetWidth, height = popup.offsetHeight;
      var left = clamp(rect.left + rect.width / 2 - width / 2, 8, window.innerWidth - width - 8);
      var top = rect.top - height - 8;
      if (top < 8) top = rect.bottom + 8;
      popup.style.left = left + "px";
      popup.style.top = top + "px";
    }
    function open() {
      popup.hidden = false;
      button.setAttribute("aria-expanded", "true");
      position();
      slider.focus();
    }
    function close() {
      if (popup.hidden) return;
      popup.hidden = true;
      button.setAttribute("aria-expanded", "false");
    }

    button.addEventListener("click", function (e) {
      e.stopPropagation(); // otherwise the document click listener below sees this same click as "outside" and immediately closes what it just opened
      if (popup.hidden) open(); else close();
    });
    slider.addEventListener("input", function () {
      setPlaybackSpeed(sliderValueToSpeed(Number(slider.value)));
    });
    document.addEventListener("click", function (e) {
      if (popup.hidden) return;
      if (button.contains(e.target) || popup.contains(e.target)) return;
      close();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !popup.hidden) { close(); button.focus(); }
    });
    window.addEventListener("resize", function () {
      if (!popup.hidden) position();
    });
  }
  makeSpeedControl(hoverSpeedBtn, hoverSpeedPopup, hoverSpeedSlider, hoverSpeedValueEl);

  function setPlaybackControlsEnabled(enabled) {
    playbackHasSession = enabled;
    hoverPlayPauseBtn.disabled = !enabled;
    hoverProgressSlider.disabled = !enabled;
    hoverResetBtn.disabled = !enabled;
    updateSeparationPlayhead();
  }

  function updateProgressSliderPosition() {
    hoverProgressSlider.value = String(Math.floor(playbackStep));
    updateSeparationPlayhead();
  }

  // Auto-advance ceiling: the latest final frame on screen. Recomputed per call, since inspected points change under a running session.
  function playbackClockCeiling() {
    // Following the map, the clock runs the whole duration so the map reaches its last frame.
    if (mapFollowsInspect()) return playbackConfiguredMax;
    return Math.max(activeReplay ? activeReplay.effectiveMaxStep : 1, lockedClockCeiling(inspectedGroups));
  }

  // colorMap's fade to black at the common end, for a t already flipped.
  function outputFade(t) {
    return PhysicsEngine.outputColorFade(PhysicsEngine.outputColorEnds(scene, renderedSteps()), t);
  }

  // A JS copy of colorMap's hue (hueRangeMaxValue: 360 for a wrapping Output, 300 for a capped one).
  // OKLCH, not HSL, for this animated window: HSL lightness isn't perceptually uniform, so a sweeping
  // hue would flash. Under Color Zoom the hue repeats 10x; chroma/lightness stay fixed but for the fade.
  function hoverOutputColor(t) {
    if (isBasinOutput()) return basinColorForT(t) || "";
    if (ColorBlind.on()) return colorBlindOutputColor(t);
    if (colorEnds.flip) t = 1 - t;
    var hue = colorZoomEnabled ? hueRangeMaxValue * (1 - (t * 10 % 1)) : hueRangeMaxValue * (1 - t);
    var fade = outputFade(t);
    return "oklch(" + (60 * fade).toFixed(2) + "% " + (0.136 * fade).toFixed(4) + " " + hue.toFixed(2) + ")";
  }

  // The exact grid color (colorMap's HSL): only for the FINAL frozen frame, where nothing flashes and
  // the swatch can match the pixel. In a derived display mode it still shows the value's own color.
  function hoverOutputColorFinal(t) {
    if (isBasinOutput()) return basinColorForT(t) || "";
    if (ColorBlind.on()) return colorBlindOutputColor(t);
    if (colorEnds.flip) t = 1 - t;
    var hue, sat, fade = outputFade(t);
    if (colorZoomEnabled) {
      hue = hueRangeMaxValue * (1 - (t * 10 % 1));
      sat = t * 0.6 + 0.4;
    } else {
      hue = hueRangeMaxValue * (1 - t);
      sat = 1;
    }
    if (lowSaturationEnabled) return lowSaturate(hslToRgb(hue, sat, 0.5), fade);
    // Below 50% HSL lightness scales the color, as the shader's multiply does.
    return "hsl(" + hue.toFixed(2) + ", " + (sat * 100).toFixed(2) + "%, " + (50 * fade).toFixed(2) + "%)";
  }

  // The shader's colorMap under Color Blind Support, for the swatch and the animated window alike.
  function colorBlindOutputColor(t) {
    t = Math.min(1, Math.max(0, t));
    var ramp = isCircularOutput ? ColorBlind.cyclic : ColorBlind.sequential;
    if (!colorZoomEnabled) return ColorBlind.css(ramp(t));
    var c = ramp(t * 10 % 1), sat = t * 0.6 + 0.4;
    var luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    return ColorBlind.css(c.map(function (v) { return luma + (v - luma) * sat; }));
  }

  function hslToRgb(h, s, l) {
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var hp = h / 60;
    var x = c * (1 - Math.abs(hp % 2 - 1));
    var rgb;
    if (hp < 1) rgb = [c, x, 0];
    else if (hp < 2) rgb = [x, c, 0];
    else if (hp < 3) rgb = [0, c, x];
    else if (hp < 4) rgb = [0, x, c];
    else if (hp < 5) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    var m = l - c * 0.5;
    return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
  }

  // The shader's lowSaturate, line for line; see the GLSL for why the browser's oklab() is not used.
  var LOW_SAT_L = 0.70, LOW_SAT_C = 0.20, LOW_SAT_KEEP = 0.5;
  function lowSaturate(srgb, fade) {
    var lin = srgb.map(function (v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    var lms = [
      0.4122214708 * lin[0] + 0.5363325363 * lin[1] + 0.0514459929 * lin[2],
      0.2119034982 * lin[0] + 0.6806995451 * lin[1] + 0.1073969566 * lin[2],
      0.0883024619 * lin[0] + 0.2817188376 * lin[1] + 0.6299787005 * lin[2],
    ].map(function (v) { return Math.cbrt(Math.max(v, 0)); });
    var L = 0.2104542553 * lms[0] + 0.7936177850 * lms[1] - 0.0040720468 * lms[2];
    var a = 1.9779984951 * lms[0] - 2.4285922050 * lms[1] + 0.4505937099 * lms[2];
    var b = 0.0259040371 * lms[0] + 0.7827717662 * lms[1] - 0.8086757660 * lms[2];
    var C = Math.sqrt(a * a + b * b);
    var dirA = C > 1e-6 ? a / C : 1, dirB = C > 1e-6 ? b / C : 0;
    var L2 = LOW_SAT_L + (L - LOW_SAT_L) * LOW_SAT_KEEP;
    var C2 = LOW_SAT_C + (C - LOW_SAT_C) * LOW_SAT_KEEP;
    var a2 = dirA * C2, b2 = dirB * C2;
    var l_ = L2 + 0.3963377774 * a2 + 0.2158037573 * b2;
    var m_ = L2 - 0.1055613458 * a2 - 0.0638541728 * b2;
    var s_ = L2 - 0.0894841775 * a2 - 1.2914855480 * b2;
    var l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    var out = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ].map(function (v) {
      v = Math.min(1, Math.max(0, v));
      return Math.round(255 * fade * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
    });
    return "rgb(" + out.join(", ") + ")";
  }

  // Mirrors the shader's tLine: mod(outputValue, OUTPUT_RANGE_MAX) / OUTPUT_RANGE_MAX with the always-positive wrap, unless it clamps.
  function outputColorT(v) {
    if (isBasinOutput()) return (v + 0.5) / basinBands();
    // Lifespan is clamped, not wrapped (its max means "ran the whole run"); Bounce Count scales by the grid's own u_bounceMax.
    if (isCountOutput) return Math.min(1, Math.max(0, v / bounceMaxValue));
    if (isTotalRotationOutput) return Math.min(1, Math.max(0, 0.5 + 0.5 * v / bounceMaxValue));
    var rangeMax = currentOutputRangeMax();
    if (scene.output.property === "lifespan") return Math.min(1, Math.max(0, v / rangeMax));
    // Infinite Space: an unbounded coordinate is squashed by the shader's own curve, not wrapped.
    if (isInfinitePositionOutput) return PhysicsEngine.frameSigmoid(v / rangeMax);
    var prop = scene.output.property;
    if (prop === "distance" || ((prop === "x" || prop === "y") && PhysicsEngine.edgeModeOf(scene) === "sticky")) return Math.min(1, Math.max(0, v / rangeMax));
    return PhysicsHingeGeometry.wrapIntoRange(v, rangeMax) / rangeMax;
  }

  // Stops any animation without touching what is shown: always a prelude to something else.
  function stopHoverReplay() {
    if (hoverRafId) cancelAnimationFrame(hoverRafId);
    hoverRafId = null;
    if (hoverLoopTimer) clearTimeout(hoverLoopTimer);
    hoverLoopTimer = null;
    playbackPlaying = false;
  }

  // A placeholder, not blank: an empty line would collapse and reflow everything below.
  var EMPTY_READOUT = "X: 0, Y: 0";
  var previewEmpty = true;
  function showHoverEmpty(message) {
    cancelHoverRun();
    stopHoverReplay();
    releaseMapFollow();
    if (hoverUpgradeTimer) { clearTimeout(hoverUpgradeTimer); hoverUpgradeTimer = null; }
    hoverKey = null;
    activeReplay = null;
    playbackStep = 0;
    setPlaybackControlsEnabled(false);
    updatePlayPauseButtonUI();
    updateProgressSliderPosition();
    previewEmpty = true;
    // Asked fresh each time: a tablet can gain or lose a mouse.
    hoverEmptyState.textContent = message || (hoverPreviewSuppressed()
      ? (global.LayoutMode && global.LayoutMode.isMobile() ? "Tap" : "Click") + " a point on the map to inspect it."
      : global.LayoutMode && !global.LayoutMode.canHover()
      ? "Press Inspect (Point), then tap the map to see that spot\u2019s simulation"
      : "Hover over the map to inspect a point.");
    hoverReadout.textContent = EMPTY_READOUT;
    showLockProgress();
    hoverCanvas.style.backgroundColor = "";
    hoverCtx.setTransform(1, 0, 0, 1, 0, 0);
    hoverCtx.clearRect(0, 0, hoverCanvas.width, hoverCanvas.height);
  }

  // One fixed camera from the authored scene, so hover points are comparable and a big swing moves off-canvas instead of re-fitting.
  function fitScene(width, height, zoomOut) {
    var minX, maxX, minY, maxY;
    if (scene.frameWidth && scene.frameHeight) {
      // A locked frame is a real wrap boundary: fit it so a wrap shows as a body reappearing on the far edge.
      minX = 0; maxX = scene.frameWidth;
      minY = 0; maxY = scene.frameHeight;
    } else {
      minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
      scene.bodies.forEach(function (b) {
        var half = b.type === "circle" ? b.radius : b.length / 2;
        var pad = half + PhysicsEngine.LINE_THICKNESS / 2;
        minX = Math.min(minX, b.x - pad); maxX = Math.max(maxX, b.x + pad);
        minY = Math.min(minY, b.y - pad); maxY = Math.max(maxY, b.y + pad);
      });
    }
    var w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
    var scale = 0.85 * Math.min(width / w, height / h) / (zoomOut || 1);
    return {
      scale: scale,
      offsetX: width / 2 - scale * (minX + maxX) / 2,
      offsetY: height / 2 - scale * (minY + maxY) / 2,
    };
  }
  var hoverFit = fitScene(HOVER_VIEW_W, HOVER_VIEW_H);

  function setHoverTransform() {
    var k = hoverCanvas.width / HOVER_VIEW_W;
    hoverCtx.setTransform(k * hoverFit.scale, 0, 0, k * hoverFit.scale, k * hoverFit.offsetX, k * hoverFit.offsetY);
  }

  // Backing store at display resolution; resizing clears it, so the current frame is redrawn.
  function sizeHoverCanvas() {
    var dpr = window.devicePixelRatio || 1;
    var w = Math.round(hoverCanvas.clientWidth * dpr), h = Math.round(hoverCanvas.clientHeight * dpr);
    if (w <= 0 || h <= 0 || (hoverCanvas.width === w && hoverCanvas.height === h)) return;
    hoverCanvas.width = w;
    hoverCanvas.height = h;
    if (previewEmpty) return;
    if (activeReplay || inspectedGroups.length > 0) renderPlaybackFrame();
    else if (hoverWorldPoint) showHoverInstant(hoverWorldPoint);
  }
  new ResizeObserver(sizeHoverCanvas).observe(hoverCanvas);

  // drawHoverBody: type/isAnchored come from the authored scene, x/y/angle/half from the trajectory row;
  // colorOverride gives a moving body its inspected point's color; anchored bodies keep the builder's.
  // MIN_DISPLAY_RADIUS matches physics-ui.js's: a radius-linked Input routinely lands near zero.
  var MIN_DISPLAY_RADIUS = 15;

  // Arrows for Input/Output bodies that left the frame: the twin of physics-ui.js's (shared
  // offscreenPointer). One arrow per BODY, not per mapping.
  var OFFSCREEN_ARROW_MAX_FRACTION = 0.12;
  // While a movie frame draws, the part of the scene it shows {x, y, width, height}; arrows point out of that instead.
  var arrowView = null;

  function drawOffscreenMappingArrows(row, colorOverride) {
    var mapped = {};
    [scene.xInput, scene.yInput, scene.output].forEach(function (m) {
      if (m && typeof m.body === "number" && row[m.body]) mapped[m.body] = true;
    });
    var maxLength = OFFSCREEN_ARROW_MAX_FRACTION * Math.min(scene.frameWidth || 0, scene.frameHeight || 0);
    Object.keys(mapped).forEach(function (key) {
      var at = row[key], view = arrowView || { x: 0, y: 0, width: scene.frameWidth, height: scene.frameHeight };
      var pointer = PhysicsHingeGeometry.offscreenPointer(at.x - view.x, at.y - view.y, view.width, view.height, maxLength);
      if (!pointer) return;
      pointer.tipX += view.x;
      pointer.tipY += view.y;
      var pal = ColorBlind.palette(), anchored = scene.bodies[key].isAnchored, override = anchored ? null : colorOverride;
      var color = override ? override.fill : (anchored ? pal.anchoredStroke : pal.bodyStroke);
      drawHoverOffscreenArrow(pointer, color, override ? override.stroke : null);
    });
  }

  function drawHoverOffscreenArrow(pointer, color, outline) {
    // Widths are in scene units (the panel transform scales them), so divide by the scale.
    var s = 1 / hoverFit.scale;
    var dirX = pointer.dirX, dirY = pointer.dirY, length = pointer.length;
    var inset = 3 * s;
    var tx = pointer.tipX - dirX * inset, ty = pointer.tipY - dirY * inset;
    var head = Math.min(13 * s, Math.max(7 * s, length * 0.35));
    var perpX = -dirY, perpY = dirX;

    function shaft() {
      hoverCtx.beginPath();
      hoverCtx.moveTo(tx - dirX * length, ty - dirY * length);
      hoverCtx.lineTo(tx - dirX * head * 0.6, ty - dirY * head * 0.6);
      hoverCtx.stroke();
    }
    function headTriangle() {
      hoverCtx.beginPath();
      hoverCtx.moveTo(tx, ty);
      hoverCtx.lineTo(tx - dirX * head + perpX * head * 0.5, ty - dirY * head + perpY * head * 0.5);
      hoverCtx.lineTo(tx - dirX * head - perpX * head * 0.5, ty - dirY * head - perpY * head * 0.5);
      hoverCtx.closePath();
    }

    hoverCtx.save();
    hoverCtx.lineCap = "round";
    if (outline) {
      hoverCtx.strokeStyle = outline;
      hoverCtx.fillStyle = outline;
      hoverCtx.lineWidth = 5.5 * s;
      shaft();
      headTriangle();
      hoverCtx.lineJoin = "round";
      hoverCtx.lineWidth = 3 * s;
      hoverCtx.stroke();
      hoverCtx.fill();
    }
    hoverCtx.strokeStyle = color;
    hoverCtx.fillStyle = color;
    hoverCtx.lineWidth = 3 * s;
    shaft();
    headTriangle();
    hoverCtx.fill();
    hoverCtx.restore();
  }

  // Every inspected body is drawn solid.
  // A wider dark ring under a portal's oval: a lone light rim vanishes where the background hue matches.
  var HOLLOW_UNDERLAY = "rgba(0, 0, 0, 0.6)";
  var HOLLOW_UNDERLAY_EXTRA = 2.5;

  function drawHoverBody(spec, row, colorOverride) {
    var pal = ColorBlind.palette();
    var fill = colorOverride ? colorOverride.fill : (spec.isAnchored ? pal.anchoredFill : pal.bodyFill);
    var outline = builderLook ? (spec.isAnchored ? pal.anchoredStroke : pal.bodyStroke) : null;
    if (spec.type === "circle") {
      // Display floor only; the simulation used the real radius. A line's `half` is half-LENGTH, left alone.
      var r = Math.max(row.half, MIN_DISPLAY_RADIUS);
      hoverCtx.fillStyle = fill;
      hoverCtx.beginPath();
      hoverCtx.arc(row.x, row.y, r, 0, Math.PI * 2);
      hoverCtx.fill();
      if (outline) {
        hoverCtx.strokeStyle = outline;
        hoverCtx.lineWidth = BUILDER_OUTLINE;
        hoverCtx.stroke();
        hoverCtx.beginPath();
        hoverCtx.moveTo(row.x, row.y);
        hoverCtx.lineTo(row.x + Math.cos(row.angle) * r, row.y + Math.sin(row.angle) * r);
        hoverCtx.strokeStyle = "rgba(255,255,255,0.35)";
        hoverCtx.lineWidth = BUILDER_OUTLINE * 0.75;
        hoverCtx.stroke();
      }
    } else if (spec.type === "portal") {
      drawHoverPortal(spec, row, colorOverride);
    } else {
      var hx = Math.cos(row.angle) * row.half;
      var hy = Math.sin(row.angle) * row.half;
      hoverCtx.lineCap = "round";
      hoverCtx.beginPath();
      hoverCtx.moveTo(row.x - hx, row.y - hy);
      hoverCtx.lineTo(row.x + hx, row.y + hy);
      if (outline) {
        hoverCtx.strokeStyle = outline;
        hoverCtx.lineWidth = PhysicsEngine.LINE_THICKNESS + BUILDER_OUTLINE;
        hoverCtx.stroke();
      }
      hoverCtx.strokeStyle = fill;
      hoverCtx.lineWidth = PhysicsEngine.LINE_THICKNESS - (outline ? BUILDER_OUTLINE : 0);
      hoverCtx.stroke();
    }
  }

  // A portal's oval, under the same dark ring every outline gets over the picture.
  function drawHoverPortal(spec, row, colorOverride) {
    PhysicsUI.drawPortal(hoverCtx, row.x, row.y, row.angle, row.half * 2, spec.color, {
      anchored: spec.isAnchored,
      paint: colorOverride ? colorOverride.fill : undefined,
      underlay: { width: 2 * HOLLOW_UNDERLAY_EXTRA, color: HOLLOW_UNDERLAY },
    });
  }

  // `rows` is indexed by body. An anchor scales with a size-linked body: the row's half over the authored one.
  // Where a body's local anchor is in `rows`; a null body means the anchor is a fixed point on the background.
  function rowPoint(rows, bodyIndex, anchor) {
    if (bodyIndex === null || bodyIndex === undefined) return anchor;
    var row = rows[bodyIndex];
    if (!row) return null;
    var authoredHalf = PhysicsGPU.shapeHalf(scene.bodies, bodyIndex);
    var ratio = authoredHalf > 0 ? row.half / authoredHalf : 1;
    var isLine = scene.bodies[bodyIndex].type !== "circle";
    var r = PhysicsEngine.rotateVec({ x: anchor.x * ratio, y: anchor.y * (isLine ? 1 : ratio) }, row.angle);
    return { x: row.x + r.x, y: row.y + r.y };
  }

  function drawHoverSprings(rows, colorOverride) {
    PhysicsEngine.sceneSprings(scene).forEach(function (sp) {
      var a = rowPoint(rows, sp.bodyA, sp.localAnchorA), b = rowPoint(rows, sp.bodyB, sp.localAnchorB);
      if (!a || !b) return;
      // How far the spring runs inside a ball from the end at p toward q, so its straight stub reaches past the edge.
      function inside(bodyIndex, p, q) {
        if (bodyIndex === null || scene.bodies[bodyIndex].type !== "circle") return 0;
        var row = rows[bodyIndex], r = Math.max(row.half, MIN_DISPLAY_RADIUS);
        var len = Math.hypot(q.x - p.x, q.y - p.y);
        if (!(len > 0)) return 0;
        var ox = p.x - row.x, oy = p.y - row.y, along = (ox * (q.x - p.x) + oy * (q.y - p.y)) / len;
        var room = along * along - (ox * ox + oy * oy - r * r);
        return room > 0 ? Math.max(0, -along + Math.sqrt(room)) : 0;
      }
      var extra = { a: inside(sp.bodyA, a, b), b: inside(sp.bodyB, b, a) };
      var color = movieSpringColor || (colorOverride ? colorOverride.fill : undefined);
      PhysicsUI.drawSpringBetween(hoverCtx, a, b, sp.stiffness, sp.restLength, color, springWide, extra);
    });
  }

  // An entry's bodies at `step`, capped to its effectiveMaxStep, where Sticky Edges' stop shows. A slowed movie of
  // the Inspect tab asks for steps in between: each body then on a straight line from one step to the next (to the
  // stop on the last), and null for one that jumps there, through a portal or round a wrapped edge.
  function inspectedRowAt(entry, step) {
    var rows = entry.trajectory, last = entry.effectiveMaxStep - 1, stop = entry.wrapOverride;
    var s = Math.min(step, last), s0 = Math.floor(s), t = s - s0;
    if (s >= last) {
      if (!stop) return rows[last];
      return rows[last].map(function (at, i) { return stop.bodyIndex === i ? { x: stop.x, y: stop.y, angle: stop.angle, half: at.half } : at; });
    }
    if (t === 0) return rows[s0];
    return rows[s0].map(function (a, i) {
      var toStop = stop && stop.bodyIndex === i && s0 + 1 === last;
      if (!toStop && jumpsAfter(rows, s0, i)) return null;
      var b = toStop ? stop : rows[s0 + 1][i];
      var turn = b.angle - a.angle;
      turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: a.angle + turn * t, half: a.half + (rows[s0 + 1][i].half - a.half) * t };
    });
  }
  // Body i moved far more from step s to s + 1 than in the steps either side of it.
  function jumpsAfter(rows, s, i) {
    function moved(k) {
      if (k < 0 || k + 1 >= rows.length) return 0;
      return Math.hypot(rows[k + 1][i].x - rows[k][i].x, rows[k + 1][i].y - rows[k][i].y);
    }
    return moved(s) > 4 + 3 * Math.max(moved(s - 1), moved(s + 1));
  }

  // Trace Tails (Advanced Mode): a dot at every step's position of each Output body, one tail per run shown.
  var traceTailsCheckbox = document.getElementById("trace-tails-checkbox");
  var TRACE_DOT_RADIUS = 1.5;
  // A movie of the Inspect tab sets this from its snapshot.
  var traceTailsOverride = null;
  function traceTailsOn() {
    if (traceTailsOverride !== null) return traceTailsOverride;
    return traceTailsCheckbox.checked && !global.AppMode.isSimple();
  }
  function redrawForTraceTails() {
    if (!previewEmpty && (activeReplay || inspectedGroups.length > 0)) renderPlaybackFrame();
  }
  traceTailsCheckbox.addEventListener("change", redrawForTraceTails);
  global.AppMode.onChange(redrawForTraceTails);

  // Per Output body, where along its axis the tail sits: 0 at the center, or for a line held by one hinge,
  // +1 or -1 for the end farthest from that hinge.
  function traceTailEnds() {
    var ends = {};
    PhysicsEngine.outputBodyIndices(scene.output).forEach(function (i) { ends[i] = lineFreeEnd(i); });
    return ends;
  }
  // +1 or -1 for the end of a line held by one hinge farthest from it; 0 for anything else.
  function lineFreeEnd(i) {
    var anchors = hingeAnchors(i);
    var lone = scene.bodies[i].type === "line" && anchors.length === 1;
    return !lone ? 0 : anchors[0] && anchors[0].x > 0 ? -1 : 1;
  }
  // Body i's anchor in each hinge that holds it.
  function hingeAnchors(i) {
    var anchors = [];
    scene.hinges.forEach(function (h) {
      if (h.bodyB === i) anchors.push(h.localAnchorB);
      else if (h.bodyA === i) anchors.push(h.localAnchorA);
    });
    return anchors;
  }
  // A point `end` half-lengths along a body's axis from its center (0 is the center).
  function alongBody(row, end) {
    return { x: row.x + end * Math.cos(row.angle) * row.half, y: row.y + end * Math.sin(row.angle) * row.half };
  }

  // Tails build up on two cached layers, dark rings under the dots, so a frame only adds the steps new since the last.
  // Going back in time, or any change to the runs, colors or view, starts the layers over.
  var tailCache = null;
  var TAIL_RING_ALPHA = 0.6; // as HOLLOW_UNDERLAY
  function tailLayer() {
    var canvas = document.createElement("canvas");
    return { canvas: canvas, ctx: canvas.getContext("2d") };
  }
  function sameTailRuns(cache, runs) {
    if (cache.runs.length !== runs.length) return false;
    for (var k = 0; k < runs.length; k++) {
      if (cache.runs[k] !== runs[k] || cache.trajectories[k] !== runs[k].trajectory) return false;
    }
    return true;
  }

  // Dots for steps from..to of one run, added to `path`; `last` holds each body's latest dot.
  function addTailDots(path, entry, from, to, ends, slots, last, r) {
    var rows = entry.trajectory, lastRow = entry.effectiveMaxStep - 1, stop = entry.wrapOverride;
    to = Math.min(to, lastRow);
    slots.forEach(function (i, n) {
      var end = ends[i], prev = last[n];
      for (var s = from; s <= to; s++) {
        var row = rows[s][i];
        if (s === lastRow && stop && stop.bodyIndex === i) row = { x: stop.x, y: stop.y, angle: stop.angle, half: row.half };
        var at = alongBody(row, end), x = at.x, y = at.y;
        // A dot on top of the last one adds nothing.
        if (Math.abs(x - prev.x) < r * 0.5 && Math.abs(y - prev.y) < r * 0.5) continue;
        path.moveTo(x + r, y);
        path.arc(x, y, r, 0, Math.PI * 2);
        prev.x = x; prev.y = y;
      }
    });
  }

  // Under every body: the hovered run's tail (if `replay`), then each inspected point's.
  function drawTraceTails(step, replay) {
    if (!traceTailsOn()) return;
    var ends = traceTailEnds(), slots = Object.keys(ends).map(Number);
    if (!slots.length) return;
    var runs = [], colors = [];
    if (replay) {
      var head = scene.bodies[slots[0]], pal = ColorBlind.palette();
      runs.push(replay);
      colors.push(head.isAnchored ? pal.anchoredFill : pal.bodyFill);
    }
    inspectedGroups.forEach(function (group) {
      group.points.forEach(function (entry) { runs.push(entry); colors.push(entry.color.fill); });
    });
    var target = hoverCtx.canvas, m = hoverCtx.getTransform(), to = Math.floor(step);
    var key = [target.width, target.height, m.a, m.e, m.f, slots.map(function (i) { return i + ":" + ends[i]; }).join(" "), colors.join(" ")].join("|");
    var cache = tailCache;
    if (!cache || cache.target !== target || cache.key !== key || !sameTailRuns(cache, runs) || to < cache.step) {
      cache = tailCache = cache || { rings: tailLayer(), dots: tailLayer() };
      [cache.rings, cache.dots].forEach(function (layer) {
        layer.canvas.width = target.width;
        layer.canvas.height = target.height;
        layer.ctx.setTransform(m);
      });
      cache.target = target;
      cache.key = key;
      cache.runs = runs;
      cache.trajectories = runs.map(function (entry) { return entry.trajectory; });
      cache.last = runs.map(function () { return slots.map(function () { return { x: Infinity, y: Infinity }; }); });
      cache.step = -1;
    }
    if (to > cache.step) {
      var r = TRACE_DOT_RADIUS / hoverFit.scale;
      cache.rings.ctx.lineWidth = 2 / hoverFit.scale;
      cache.rings.ctx.strokeStyle = "#000";
      runs.forEach(function (entry, k) {
        var path = new Path2D();
        addTailDots(path, entry, cache.step + 1, to, ends, slots, cache.last[k], r);
        cache.rings.ctx.stroke(path);
        cache.dots.ctx.fillStyle = colors[k];
        cache.dots.ctx.fill(path);
      });
      cache.step = to;
    }
    hoverCtx.save();
    hoverCtx.setTransform(1, 0, 0, 1, 0, 0);
    hoverCtx.globalAlpha = TAIL_RING_ALPHA;
    hoverCtx.drawImage(cache.rings.canvas, 0, 0);
    hoverCtx.globalAlpha = 1;
    hoverCtx.drawImage(cache.dots.canvas, 0, 0);
    hoverCtx.restore();
  }

  // 0 is drawn on top: moving Output, moving Inputs, other moving bodies, anchored Inputs (or Output), other anchored.
  function bodyLayer(i) {
    var isOutput = PhysicsEngine.outputBodyIndices(scene.output).indexOf(i) >= 0;
    var isInput = [scene.xInput, scene.yInput].some(function (m) { return m && m.body === i; });
    if (scene.bodies[i].isAnchored) return isOutput || isInput ? 3 : 4;
    return isOutput ? 0 : isInput ? 1 : 2;
  }

  // Runs of {shown: rows by body, color, bodyColors (optional, by body)}, layer by layer with springs under the moving
  // bodies; in each layer the first run ends up on top. Anchored bodies keep the builder's colors.
  function drawRunsLayered(runs, arrows) {
    var layers = scene.bodies.map(function (body, i) { return bodyLayer(i); });
    var topLast = runs.slice().reverse();
    function drawLayer(layer) {
      topLast.forEach(function (run) {
        for (var i = 0; i < run.shown.length; i++) {
          if (run.shown[i] && layers[i] === layer && !(movieHidden && movieHidden[i])) drawHoverBody(scene.bodies[i], run.shown[i], scene.bodies[i].isAnchored ? null : run.bodyColors ? run.bodyColors[i] : run.color);
        }
      });
    }
    drawLayer(4);
    drawLayer(3);
    topLast.forEach(function (run) { drawHoverSprings(run.shown, run.bodyColors ? null : run.color); });
    drawLayer(2);
    drawLayer(1);
    drawLayer(0);
    if (arrows) topLast.forEach(function (run) { drawOffscreenMappingArrows(run.shown, run.color); });
  }

  // Every inspected point's bodies at `step` (inspectedRowAt), moving ones in the point's own color.
  function drawInspectedAtStep(step, bodyColors) {
    var runs = [];
    inspectedGroups.forEach(function (group) {
      group.points.forEach(function (entry) { runs.push({ shown: inspectedRowAt(entry, step), color: entry.color, bodyColors: bodyColors }); });
    });
    drawRunsLayered(runs, true);
  }

  // Movies of the Inspect tab with at most this many sets of moving bodies draw tails; with one run each set also gets
  // its own color. Bodies hinged to each other are one set.
  var MOVIE_BODY_COLORS_MAX = 5;
  var MOVIE_TAIL_WIDTH = 0.75; // preview pixels
  var MOVIE_TAIL_CHUNKS = 24;
  // Movies show this much more around the scene than the Inspect tab, with no frame outline. Sticky edges keep the
  // tab's framing and outline.
  var MOVIE_ZOOM_OUT = 1.2;
  // Springs in movies are drawn this many times as wide; springWide is set while a movie frame draws.
  var MOVIE_SPRING_WIDE = 3;
  var springWide = 1;
  // Closest Basin movies draw springs this grey; movieSpringColor is set while a movie frame draws.
  var BASIN_MOVIE_GREY = "#3a3a3a";
  var movieSpringColor = null;
  // Movies of one run with one moving body draw bodies in the builder's colors and outlines, in scene units;
  // builderLook is set while such a frame draws.
  var BUILDER_OUTLINE = 2.5;
  var builderLook = false;
  function movieBodyColors(groups, anyRuns) {
    var runs = groups.reduce(function (n, group) { return n + group.points.length; }, 0);
    var moving = scene.bodies.map(function (body, i) { return i; }).filter(function (i) { return !scene.bodies[i].isAnchored; });
    var joined = scene.bodies.map(function (body, i) { return i; });
    function root(i) { return joined[i] === i ? i : (joined[i] = root(joined[i])); }
    scene.hinges.forEach(function (h) {
      if (h.bodyA !== null && h.bodyA !== undefined) joined[root(h.bodyA)] = root(h.bodyB);
    });
    var sets = [];
    moving.forEach(function (i) { if (sets.indexOf(root(i)) < 0) sets.push(root(i)); });
    if ((runs !== 1 && !anyRuns) || !sets.length || sets.length > MOVIE_BODY_COLORS_MAX) return null;
    // Closest Basin movies draw the first set dark grey with a lighter tail, and the rest from the purple on, clear of
    // the basin colors.
    var basin = isBasinOutput(), colors = [];
    if (!basin && runs === 1 && moving.length === 1) {
      var pal = ColorBlind.palette();
      colors[moving[0]] = { fill: pal.bodyFill, stroke: pal.bodyStroke, builder: true };
      return colors;
    }
    moving.forEach(function (i) {
      var n = sets.indexOf(root(i));
      colors[i] = basin && n === 0 ? { fill: "#262626", stroke: "#000000", tail: "#5e5e5e" } : lockedPointColor(basin ? n + 1 : n);
    });
    return colors;
  }
  // Each run's tails as {entry, colors}: the body colors with one run, else the run's own color.
  function movieTailRuns(groups, bodyColors) {
    var entries = [];
    groups.forEach(function (group) { entries = entries.concat(group.points); });
    if (bodyColors) return [{ entry: entries[0], colors: bodyColors }];
    var moving = movieBodyColors(groups, true);
    if (!moving) return null;
    return entries.map(function (entry) {
      return { entry: entry, colors: moving.map(function (c) { return c && entry.color; }) };
    });
  }

  // Closest Basin movies leave out anchored circles that mark a basin and fill each basin's region with its color.
  var movieHidden = null;
  function basinMarkers() {
    var basins = PhysicsEngine.sceneBasins(scene);
    return scene.bodies.map(function (b) {
      return b.isAnchored && b.type === "circle" && basins.some(function (p) { return Math.hypot(p.x - b.x, p.y - b.y) < b.radius; });
    });
  }
  // Each basin's Voronoi region as {color, poly}. Under Pac-Man Warp the basins are repeated one frame over
  // each way, as closestBasin measures the short way round.
  function basinCells() {
    var basins = PhysicsEngine.sceneBasins(scene), w = scene.frameWidth, h = scene.frameHeight;
    var wrap = PhysicsEngine.edgeModeOf(scene) === "wrap" && w > 0 && h > 0;
    var points = [];
    basins.forEach(function (b) {
      for (var ox = wrap ? -1 : 0; ox <= (wrap ? 1 : 0); ox++) {
        for (var oy = wrap ? -1 : 0; oy <= (wrap ? 1 : 0); oy++) points.push({ x: b.x + ox * w, y: b.y + oy * h, basin: b });
      }
    });
    var reach = 10 * Math.max(w || 0, h || 0, 1);
    points.forEach(function (p) { reach = Math.max(reach, 10 * Math.abs(p.x), 10 * Math.abs(p.y)); });
    return points.map(function (p) {
      var poly = [[-reach, -reach], [reach, -reach], [reach, reach], [-reach, reach]];
      points.forEach(function (q) {
        if (q === p) return;
        // Keep the side of the bisector nearer p.
        var nx = q.x - p.x, ny = q.y - p.y, c = (q.x * q.x + q.y * q.y - p.x * p.x - p.y * p.y) / 2;
        var kept = [];
        poly.forEach(function (v, i) {
          var u = poly[(i + 1) % poly.length], dv = v[0] * nx + v[1] * ny - c, du = u[0] * nx + u[1] * ny - c;
          if (dv <= 0) kept.push(v);
          if ((dv < 0) !== (du < 0) && dv !== du) {
            var t = dv / (dv - du);
            kept.push([v[0] + t * (u[0] - v[0]), v[1] + t * (u[1] - v[1])]);
          }
        });
        poly = kept;
      });
      var rgb = ColorBlind.basinRgb(p.basin.color, null, !ColorBlind.on() && lowSaturationEnabled);
      return { color: ColorBlind.css(rgb), poly: poly };
    });
  }
  // One path per color, so a basin's wrapped copies meet without seams.
  function drawBasinCells(cells) {
    var colors = [];
    cells.forEach(function (cell) { if (colors.indexOf(cell.color) === -1) colors.push(cell.color); });
    colors.forEach(function (color) {
      hoverCtx.fillStyle = color;
      hoverCtx.beginPath();
      cells.forEach(function (cell) {
        if (cell.color !== color || cell.poly.length < 3) return;
        cell.poly.forEach(function (v, i) { if (i) hoverCtx.lineTo(v[0], v[1]); else hoverCtx.moveTo(v[0], v[1]); });
        hoverCtx.closePath();
      });
      hoverCtx.fill();
    });
  }

  // Movies draw each hinge as the builder's pin, wider than the line.
  var MOVIE_HINGE_RADIUS = PhysicsEngine.LINE_THICKNESS * 0.825;
  function drawMovieHinges(rows) {
    scene.hinges.forEach(function (h) {
      var p = rowPoint(rows, h.bodyB, h.localAnchorB);
      if (p) PhysicsUI.drawHingePin(hoverCtx, p.x, p.y, MOVIE_HINGE_RADIUS);
    });
  }

  // Tails behind the moving bodies: everything since the start, or with `fade` up to three eighths of the run long and
  // tapering to nothing at the old end. A smoothed curve through each step's center (a line held by one hinge: its
  // free end). A body held by two or more hinges has none.
  function drawMovieTails(tails, step, steps, fade) {
    if (step <= 0) return;
    var span = fade ? (steps - 1) * 3 / 8 : steps;
    var from = Math.max(0, step - span);
    var at = [from];
    for (var s = Math.ceil(from); s < step; s++) if (s > from) at.push(s);
    at.push(step);
    var size = span / MOVIE_TAIL_CHUNKS, chunks = [];
    tails.forEach(function (tail, run) {
      var entry = tail.entry, last = entry.effectiveMaxStep - 1, first = chunks.length;
      tail.colors.forEach(function (color, i) {
        if (!color || hingeAnchors(i).length > 1) return;
        var end = lineFreeEnd(i);
        // Pieces split where the body jumps (a portal or a wrapped edge).
        var pieces = [[]];
        at.forEach(function (t, k) {
          var row = inspectedRowAt(entry, t);
          if (k > 0 && Math.floor(at[k - 1]) < last && jumpsAfter(entry.trajectory, Math.floor(at[k - 1]), i)) pieces.push([]);
          if (row && row[i]) {
            var p = alongBody(row[i], end);
            pieces[pieces.length - 1].push({ x: p.x, y: p.y, t: t });
          }
        });
        pieces.forEach(function (points) { addTailChunks(chunks, points, i, color.tail || color.fill, size); });
      });
      for (var c = first; c < chunks.length; c++) chunks[c].run = run;
    });
    // Oldest first, so where tails cross the later visit is on top; chunks from the same stretch of time go to the
    // first run, then the lower body index. Chunk edges are fixed in time so the order holds from frame to frame.
    chunks.sort(function (a, b) { return a.id - b.id || b.run - a.run || b.body - a.body; });
    hoverCtx.save();
    hoverCtx.lineCap = "round";
    hoverCtx.lineJoin = "round";
    chunks.forEach(function (chunk) {
      var width = MOVIE_TAIL_WIDTH * (fade ? (chunk.newest - from) / (step - from) : 1) / hoverFit.scale;
      // A width of 0 is ignored by canvas, which would keep the last one.
      if (!(width > 0)) return;
      hoverCtx.strokeStyle = chunk.color;
      hoverCtx.lineWidth = width;
      hoverCtx.stroke(chunk.path);
    });
    hoverCtx.restore();
  }

  // Quadratic curves through the midpoints of `points` ({x, y, t}), cut into chunks wherever t crosses a multiple of `size`.
  function addTailChunks(chunks, points, body, color, size) {
    var n = points.length;
    if (n < 2) return;
    var prev = points[0], chunk = null;
    for (var j = 0; j < n; j++) {
      var id = Math.floor(points[j].t / size);
      if (!chunk || chunk.id !== id) {
        chunk = { id: id, body: body, color: color, newest: points[j].t, path: new Path2D() };
        chunk.path.moveTo(prev.x, prev.y);
        chunks.push(chunk);
      }
      var end = j === n - 1 ? points[j] : { x: (points[j].x + points[j + 1].x) / 2, y: (points[j].y + points[j + 1].y) / 2 };
      if (j === 0 || j === n - 1) chunk.path.lineTo(end.x, end.y);
      else chunk.path.quadraticCurveTo(points[j].x, points[j].y, end.x, end.y);
      chunk.newest = points[j].t;
      prev = end;
    }
  }

  // ---- Relative plot (Shift+R): every inspected run's Output bodies as dots, zoomed to span 80% of the plot ----
  var relativePlotEl = document.getElementById("relative-plot");
  var relativeCanvas = document.getElementById("relative-canvas");
  var relativePlotOn = false;
  var RELATIVE_SPAN = 0.8;
  var RELATIVE_DOT_RADIUS = 3.5;
  // Grid lines every power of ten meters: a level closer than GRID_MIN_PX is skipped, and it reaches GRID_ALPHA at GRID_FULL_PX.
  var GRID_MIN_PX = 6, GRID_FULL_PX = 300, GRID_ALPHA = 0.3;

  function gridLevelAlpha(px) {
    return GRID_ALPHA * clamp(Math.log(px / GRID_MIN_PX) / Math.log(GRID_FULL_PX / GRID_MIN_PX), 0, 1);
  }

  // Lines through the plot's center; each takes the alpha of the coarsest level it belongs to.
  function drawRelativeGrid(ctx, width, height, scale) {
    var pxPerMeter = scale * DEFAULT_SCALE / global.MeasuringTape.LENGTH_FACTOR;
    var spacing = Math.pow(10, Math.ceil(Math.log10(GRID_MIN_PX / pxPerMeter))) * pxPerMeter;
    var cx = width / 2, cy = height / 2, count = Math.floor(Math.max(cx, cy) / spacing);
    ctx.lineWidth = 1;
    for (var n = -count; n <= count; n++) {
      var m = n, px = spacing;
      while (m % 10 === 0 && px < GRID_FULL_PX) { m /= 10; px *= 10; }
      ctx.strokeStyle = "rgba(255, 255, 255, " + gridLevelAlpha(px).toFixed(3) + ")";
      var x = Math.round(cx + n * spacing) + 0.5, y = Math.round(cy + n * spacing) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0); ctx.lineTo(x, height);
      ctx.moveTo(0, y); ctx.lineTo(width, y);
      ctx.stroke();
    }
  }

  // A cleared plot canvas at the device's pixel ratio, drawn in CSS pixels; null while it has no size.
  function plotContext(plotCanvas) {
    var width = plotCanvas.clientWidth, height = plotCanvas.clientHeight;
    if (width <= 0 || height <= 0) return null;
    var dpr = window.devicePixelRatio || 1;
    var w = Math.round(width * dpr), h = Math.round(height * dpr);
    if (plotCanvas.width !== w || plotCanvas.height !== h) { plotCanvas.width = w; plotCanvas.height = h; }
    var ctx = plotCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return { ctx: ctx, width: width, height: height };
  }
  function drawPlotMessage(ctx, width, height, text) {
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--text-dim").trim() || "#9399ad";
    ctx.font = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, width / 2, height / 2);
  }

  function drawRelativePlot(step) {
    if (!relativePlotOn) return;
    var plot = plotContext(relativeCanvas);
    if (!plot) return;
    var ctx = plot.ctx, width = plot.width, height = plot.height;
    if (step === undefined) step = Math.floor(playbackStep);

    // Offsets from the first mark keep the lower words, so deep zooms still spread out. A grid shows only its mesh.
    var slots = PhysicsEngine.outputBodyIndices(scene.output), marks = [], dots = [], meshes = [], origin = null;
    inspectedGroups.forEach(function (group) {
      var grid = group.type === "grid", mesh = grid ? slots.map(function () { return []; }) : null;
      group.points.forEach(function (entry, k) {
        if (grid && !onGridMeshLine(group.cells[k], group.size)) return;
        var row = inspectedRowAt(entry, step);
        slots.forEach(function (i, n) {
          if (!origin) origin = row[i];
          var mark = { x: rowDelta(origin, row[i], "x"), y: rowDelta(origin, row[i], "y"), color: entry.color.fill };
          marks.push(mark);
          if (grid) mesh[n][group.cells[k]] = mark;
          else dots.push(mark);
        });
      });
      if (grid) meshes = meshes.concat(mesh.map(function (cells) { return { cells: cells, size: group.size }; }));
    });
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    marks.forEach(function (d) {
      if (d.x < minX) minX = d.x;
      if (d.x > maxX) maxX = d.x;
      if (d.y < minY) minY = d.y;
      if (d.y > maxY) maxY = d.y;
    });
    var spanX = maxX - minX, spanY = maxY - minY;
    // One mark, or all of them in one place: the preview's scale.
    var scale = spanX > 0 || spanY > 0 ? RELATIVE_SPAN * Math.min(width / spanX, height / spanY) : hoverFit.scale * width / HOVER_VIEW_W;
    drawRelativeGrid(ctx, width, height, scale);

    if (!marks.length) {
      drawPlotMessage(ctx, width, height, slots.length ? "Inspect two or more points" : "No Output object to plot");
      return;
    }
    var midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
    marks.forEach(function (d) {
      d.px = width / 2 + (d.x - midX) * scale;
      d.py = height / 2 + (d.y - midY) * scale;
    });
    // In reverse, so the first inspected group is on top; meshes under the dots.
    for (var m = meshes.length - 1; m >= 0; m--) drawRelativeMesh(ctx, meshes[m]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = HOLLOW_UNDERLAY;
    for (var k = dots.length - 1; k >= 0; k--) {
      ctx.beginPath();
      ctx.arc(dots[k].px, dots[k].py, RELATIVE_DOT_RADIUS, 0, 2 * Math.PI);
      ctx.fillStyle = dots[k].color;
      ctx.fill();
      ctx.stroke();
    }
  }

  // A grid's mesh through every point along its lines; `mesh.cells` holds the plotted marks by grid cell. Each
  // stretch between two points blends their colors.
  var RELATIVE_MESH_WIDTH = 2;
  function drawRelativeMesh(ctx, mesh) {
    var cells = mesh.cells, n = mesh.size, segments = [];
    for (var k = 0; k < n; k += (n - 1) / (INSPECT_GRID_MESH - 1)) {
      for (var j = 0; j + 1 < n; j++) {
        segments.push([cells[k * n + j], cells[k * n + j + 1]], [cells[j * n + k], cells[(j + 1) * n + k]]);
      }
    }
    segments = segments.filter(function (s) { return s[0] && s[1]; });
    ctx.lineCap = "round";
    ctx.strokeStyle = HOLLOW_UNDERLAY;
    ctx.lineWidth = RELATIVE_MESH_WIDTH + 2;
    ctx.beginPath();
    segments.forEach(function (s) { ctx.moveTo(s[0].px, s[0].py); ctx.lineTo(s[1].px, s[1].py); });
    ctx.stroke();
    ctx.lineWidth = RELATIVE_MESH_WIDTH;
    segments.forEach(function (s) {
      var blend = ctx.createLinearGradient(s[0].px, s[0].py, s[1].px, s[1].py);
      blend.addColorStop(0, s[0].color);
      blend.addColorStop(1, s[1].color);
      ctx.strokeStyle = blend;
      ctx.beginPath();
      ctx.moveTo(s[0].px, s[0].py);
      ctx.lineTo(s[1].px, s[1].py);
      ctx.stroke();
    });
  }
  new ResizeObserver(function () { drawRelativePlot(); }).observe(relativeCanvas);

  // ---- Output surface (with the relative plot): each run's Output at the step as a height over its starting point ----
  var surfacePlotEl = document.getElementById("surface-plot");
  var surfaceCanvas = document.getElementById("surface-canvas");
  // Floor from -1 to 1 with the start points over RELATIVE_SPAN of it; heights between SURFACE_LOW and
  // SURFACE_LOW + RELATIVE_SPAN of SURFACE_HEIGHT.
  var SURFACE_HEIGHT = 1.1, SURFACE_LOW = 0.1;
  var surfaceView = { yaw: 0.5, pitch: 0.55 };
  // Toward the light in view space (right, up, into the screen): from the viewer's upper left.
  var SURFACE_LIGHT = [-0.35, 0.55, -0.75];

  // An inspected run's Output at `step`, as the map shows it with Playback on.
  function inspectedOutputValue(entry, step) {
    if (scene.output.property === "lifespan") return Math.min(entry.lifespanValue, step + 1);
    var last = entry.effectiveMaxStep - 1, s = Math.min(step, last);
    var frame = { step: s, row: entry.trajectory[s], isFinal: s >= last };
    if (isCountOutput || isTotalRotationOutput) {
      var key = scene.output.property + ":" + scene.output.body;
      if (entry.talliesKey !== key) {
        entry.tallies = runTalliesAt(entry.worldPoint, entry.trajectory);
        entry.talliesKey = key;
      }
      return tallyAtFrame(entry, frame);
    }
    return hoverOutputValue(frame.row, entry.wrapOverride, frame.isFinal);
  }

  // Delaunay triangles over [x, y] points (Bowyer-Watson) as index triples; none when the points lie on one line.
  function delaunayTriangles(points) {
    var n = points.length;
    if (n < 3) return [];
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    points.forEach(function (q) {
      minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]);
      minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]);
    });
    var span = Math.max(maxX - minX, maxY - minY) || 1;
    // A tiny fixed jitter keeps the four corners of a square off one shared circle.
    var p = points.map(function (q, i) {
      return [(q[0] - minX) / span + 1e-9 * Math.sin(i * 12.9898), (q[1] - minY) / span + 1e-9 * Math.cos(i * 78.233)];
    });
    p.push([-10, -10], [11, -10], [0.5, 20]);
    function withCircle(a, b, c) {
      var A = p[a], B = p[b], C = p[c];
      var d = 2 * (A[0] * (B[1] - C[1]) + B[0] * (C[1] - A[1]) + C[0] * (A[1] - B[1]));
      var a2 = A[0] * A[0] + A[1] * A[1], b2 = B[0] * B[0] + B[1] * B[1], c2 = C[0] * C[0] + C[1] * C[1];
      var x = (a2 * (B[1] - C[1]) + b2 * (C[1] - A[1]) + c2 * (A[1] - B[1])) / d;
      var y = (a2 * (C[0] - B[0]) + b2 * (A[0] - C[0]) + c2 * (B[0] - A[0])) / d;
      return { v: [a, b, c], x: x, y: y, r2: (A[0] - x) * (A[0] - x) + (A[1] - y) * (A[1] - y), area: Math.abs(d) / 4 };
    }
    var tris = [withCircle(n, n + 1, n + 2)];
    p.slice(0, n).forEach(function (q, i) {
      var open = {}, kept = [];
      tris.forEach(function (t) {
        var dx = q[0] - t.x, dy = q[1] - t.y;
        if (!(dx * dx + dy * dy < t.r2)) { kept.push(t); return; }
        [[t.v[0], t.v[1]], [t.v[1], t.v[2]], [t.v[2], t.v[0]]].forEach(function (e) {
          var key = Math.min(e[0], e[1]) + "," + Math.max(e[0], e[1]);
          open[key] = open[key] ? null : e;
        });
      });
      Object.keys(open).forEach(function (key) { if (open[key]) kept.push(withCircle(open[key][0], open[key][1], i)); });
      tris = kept;
    });
    return tris.filter(function (t) { return t.v[0] < n && t.v[1] < n && t.v[2] < n && t.area > 1e-6; }).map(function (t) { return t.v; });
  }

  // The inspected set's floor positions and faces (entry indices): a grid's own squares, Delaunay triangles
  // over the other points. A group with no point on a face is a strand, drawn as a line through its points.
  var surfaceMeshCache = null;
  function surfaceMesh() {
    var entries = [];
    inspectedGroups.forEach(function (group) { entries = entries.concat(group.points); });
    if (surfaceMeshCache && sameEntries(surfaceMeshCache.entries, entries)) return surfaceMeshCache;
    var origin = entries.length ? entries[0].worldPoint : null;
    var floor = entries.map(function (entry) {
      return [worldPointDelta(origin, entry.worldPoint, "x"), worldPointDelta(origin, entry.worldPoint, "y")];
    });
    var faces = [], loose = [], others = [], first = 0;
    inspectedGroups.forEach(function (group) {
      var indices = group.points.map(function (entry, k) { return first + k; });
      first += indices.length;
      if (group.type !== "grid") {
        others.push(indices);
        loose = loose.concat(indices);
        return;
      }
      var at = {}, n = group.size;
      group.cells.forEach(function (cell, k) { at[cell] = indices[k]; });
      for (var r = 0; r + 1 < n; r++) {
        for (var c = 0; c + 1 < n; c++) {
          var square = [at[r * n + c], at[r * n + c + 1], at[(r + 1) * n + c + 1], at[(r + 1) * n + c]];
          if (square.every(function (i) { return i !== undefined; })) faces.push(square);
        }
      }
    });
    delaunayTriangles(loose.map(function (i) { return floor[i]; })).forEach(function (t) {
      faces.push(t.map(function (k) { return loose[k]; }));
    });
    var onFace = {};
    faces.forEach(function (face) { face.forEach(function (i) { onFace[i] = true; }); });
    var strands = others.filter(function (indices) { return !indices.some(function (i) { return onFace[i]; }); });

    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    floor.forEach(function (q) {
      minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]);
      minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]);
    });
    var span = Math.max(maxX - minX, maxY - minY), fit = span > 0 ? 2 * RELATIVE_SPAN / span : 0;
    floor = floor.map(function (q) { return [(q[0] - (minX + maxX) / 2) * fit, (q[1] - (minY + maxY) / 2) * fit]; });
    surfaceMeshCache = { entries: entries, floor: floor, faces: faces, strands: strands };
    return surfaceMeshCache;
  }

  function drawSurfacePlot(step) {
    if (!relativePlotOn) return;
    var plot = plotContext(surfaceCanvas);
    if (!plot) return;
    var ctx = plot.ctx, width = plot.width, height = plot.height;
    if (step === undefined) step = Math.floor(playbackStep);
    var mesh = surfaceMesh();
    if (!mesh.entries.length) {
      drawPlotMessage(ctx, width, height, "Inspect a few points");
      return;
    }

    // Heights on the map's color scale, so a wrapping Output wraps here as well.
    var t = mesh.entries.map(function (entry) { return outputColorT(inspectedOutputValue(entry, step)); });
    var shown = t.filter(isFinite);
    // A wrapping Output is cut open at the widest gap between values, so a cluster across the seam stays in one piece.
    if (isCircularOutput && shown.length) {
      var sorted = shown.slice().sort(function (a, b) { return a - b; });
      var cut = sorted[0], widest = sorted[0] + 1 - sorted[sorted.length - 1];
      for (var g = 1; g < sorted.length; g++) {
        if (sorted[g] - sorted[g - 1] > widest) { widest = sorted[g] - sorted[g - 1]; cut = sorted[g]; }
      }
      t = t.map(function (v) { return v < cut ? v + 1 : v; });
      shown = t.filter(isFinite);
    }
    var minV = Math.min.apply(null, shown), maxV = Math.max.apply(null, shown);

    // Orthographic: the floor turned by yaw (map up is away at yaw 0), then tipped back by pitch. The scale
    // fits the floor's corner circle, so turning never rescales.
    var cosYaw = Math.cos(surfaceView.yaw), sinYaw = Math.sin(surfaceView.yaw);
    var cosPitch = Math.cos(surfaceView.pitch), sinPitch = Math.sin(surfaceView.pitch);
    var scale = 0.92 * Math.min(width / (2 * Math.SQRT2), height / (SURFACE_HEIGHT * cosPitch + 2 * Math.SQRT2 * sinPitch));
    var originY = height / 2 + scale * SURFACE_HEIGHT * cosPitch / 2;
    // View space: right, up, into the screen; then screen pixels.
    function view(u, v, z) {
      var d = u * sinYaw + v * cosYaw;
      return [u * cosYaw - v * sinYaw, z * cosPitch + d * sinPitch, d * cosPitch - z * sinPitch];
    }
    function screen(p) { return [width / 2 + scale * p[0], originY - scale * p[1]]; }
    function polygon(points) {
      ctx.beginPath();
      points.forEach(function (q, k) { if (k) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
      ctx.closePath();
    }
    function shade(color, alpha) {
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle = "rgba(0, 0, 0, " + alpha.toFixed(3) + ")";
      ctx.fill();
      ctx.stroke();
    }
    function colorAt(value) { return hoverOutputColor(value % 1); }

    var corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    ctx.lineWidth = 1;
    ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
    polygon(corners.map(function (c) { return screen(view(c[0], c[1], 0)); }));
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
    corners.forEach(function (a, k) {
      var b = corners[(k + 1) % 4];
      // A back wall: its outward side points away from the viewer.
      if (view((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0)[2] <= 0) return;
      polygon([view(a[0], a[1], 0), view(b[0], b[1], 0), view(b[0], b[1], SURFACE_HEIGHT), view(a[0], a[1], SURFACE_HEIGHT)].map(screen));
      ctx.fill();
      ctx.stroke();
    });

    var points = mesh.floor.map(function (q, i) {
      if (!isFinite(t[i])) return null;
      var z = SURFACE_HEIGHT * (maxV > minV ? SURFACE_LOW + RELATIVE_SPAN * (t[i] - minV) / (maxV - minV) : 0.5);
      return view(q[0], q[1], z);
    });
    var light = Math.hypot(SURFACE_LIGHT[0], SURFACE_LIGHT[1], SURFACE_LIGHT[2]);
    var faces = mesh.faces.filter(function (face) { return face.every(function (i) { return points[i]; }); }).map(function (face) {
      var at = face.map(function (i) { return points[i]; }), last = at.length - 1, value = 0, depth = 0;
      face.forEach(function (i, k) { value += t[i]; depth += at[k][2]; });
      var a = [0, 1, 2].map(function (k) { return at[2][k] - at[0][k]; });
      var b = [0, 1, 2].map(function (k) { return at[last][k] - at[1][k]; });
      var normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      var length = Math.hypot(normal[0], normal[1], normal[2]) || 1, facing = normal[2] > 0 ? -1 : 1;
      var lit = facing * (normal[0] * SURFACE_LIGHT[0] + normal[1] * SURFACE_LIGHT[1] + normal[2] * SURFACE_LIGHT[2]) / (length * light);
      return { at: at.map(screen), value: value / face.length, depth: depth / face.length, dark: 0.6 * (1 - Math.max(0, lit)) };
    });
    // Far faces first; each in the map's color for its value, darker the more it turns from the light.
    faces.sort(function (a, b) { return b.depth - a.depth; });
    ctx.lineWidth = 0.6;
    ctx.lineJoin = "round";
    faces.forEach(function (face) {
      polygon(face.at);
      shade(colorAt(face.value), face.dark);
    });

    // A strand stands on stems from the floor.
    mesh.strands.forEach(function (indices) {
      var on = indices.filter(function (i) { return points[i]; });
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
      ctx.beginPath();
      on.forEach(function (i) {
        var top = screen(points[i]), base = screen(view(mesh.floor[i][0], mesh.floor[i][1], 0));
        ctx.moveTo(base[0], base[1]);
        ctx.lineTo(top[0], top[1]);
      });
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      for (var k = 0; k + 1 < on.length; k++) {
        var from = screen(points[on[k]]), to = screen(points[on[k + 1]]);
        ctx.strokeStyle = colorAt((t[on[k]] + t[on[k + 1]]) / 2);
        ctx.beginPath();
        ctx.moveTo(from[0], from[1]);
        ctx.lineTo(to[0], to[1]);
        ctx.stroke();
      }
      on.forEach(function (i) {
        var at = screen(points[i]);
        ctx.fillStyle = colorAt(t[i]);
        ctx.beginPath();
        ctx.arc(at[0], at[1], 2.5, 0, 2 * Math.PI);
        ctx.fill();
      });
    });
  }
  new ResizeObserver(function () { drawSurfacePlot(); }).observe(surfaceCanvas);

  // Dragging turns the plot around its upright axis and tips it toward or away from the viewer.
  surfaceCanvas.addEventListener("pointerdown", function (e) {
    var startX = e.clientX, startY = e.clientY, yaw = surfaceView.yaw, pitch = surfaceView.pitch;
    surfaceCanvas.setPointerCapture(e.pointerId);
    function move(ev) {
      surfaceView.yaw = yaw + (ev.clientX - startX) * 0.01;
      surfaceView.pitch = clamp(pitch + (ev.clientY - startY) * 0.01, 0.1, 1.5);
      drawSurfacePlot();
    }
    function end() {
      surfaceCanvas.removeEventListener("pointermove", move);
      surfaceCanvas.removeEventListener("pointerup", end);
      surfaceCanvas.removeEventListener("pointercancel", end);
    }
    surfaceCanvas.addEventListener("pointermove", move);
    surfaceCanvas.addEventListener("pointerup", end);
    surfaceCanvas.addEventListener("pointercancel", end);
  });

  // Inspect (Grid) and its size setting show only with the plots.
  global.FractalGrid.toggleRelativePlot = function () {
    relativePlotOn = !relativePlotOn;
    relativePlotEl.hidden = !relativePlotOn;
    surfacePlotEl.hidden = !relativePlotOn;
    btnInspectGrid.hidden = !relativePlotOn;
    inspectGridSizeField.hidden = !relativePlotOn;
    if (!relativePlotOn && inspectArmMode === "grid") disarmInspect();
    if (relativePlotOn && !inspectMenu.isOpen()) setInspectOpen(true);
    drawRelativePlot();
    drawSurfacePlot();
  };

  // The wrap boundary (PhysicsEngine.step), so a wrap reads as wrapped; a no-op without a locked frame.
  function drawFrameBoundary() {
    if (!scene.frameWidth || !scene.frameHeight) return;
    hoverCtx.strokeStyle = "rgba(255,255,255,0.25)";
    hoverCtx.lineWidth = 1.5 / hoverFit.scale;
    hoverCtx.strokeRect(0, 0, scene.frameWidth, scene.frameHeight);
  }
  // Closest Basin's markers, over every body: half their builder size in a small preview, never under it in frame units.
  function drawHoverBasins() {
    if (isBasinOutput()) PhysicsUI.drawSceneBasins(hoverCtx, PhysicsEngine.sceneBasins(scene), Math.max(1, 0.5 / hoverFit.scale));
  }

  // Cheap pure-JS path: the offset scene at t=0, no WebGL, fast enough for every mousemove; t=0 here is
  // the replay's first frame. A VELOCITY Input starts every pixel in the same place, so only this preview
  // draws the throw as an arrow (the editor's); in the replay the motion shows it.
  function drawHoverInputVelocityArrows(offsetScene) {
    var targets = {};
    [scene.xInput, scene.yInput].forEach(function (input) {
      if (input && (input.property === "vx" || input.property === "vy")) targets[input.body] = true;
    });
    var px = 1 / hoverFit.scale; // one preview-canvas pixel, in scene units
    Object.keys(targets).forEach(function (index) {
      var body = offsetScene.bodies[index];
      if (!body) return;
      var vx = body.vx || 0, vy = body.vy || 0;
      var speed = Math.sqrt(vx * vx + vy * vy);
      if (!(speed >= 1) || !isFinite(speed)) return;
      // No longer than the speed cap, past which the engine brakes it.
      var len = Math.min(speed, PhysicsEngine.MAX_SPEED);
      var ux = vx / speed, uy = vy / speed;
      var tipX = body.x + ux * len, tipY = body.y + uy * len;
      var head = Math.min(9 * px, Math.max(5 * px, len * 0.25));
      hoverCtx.save();
      hoverCtx.strokeStyle = ColorBlind.palette().velocity;
      hoverCtx.fillStyle = ColorBlind.palette().velocity;
      hoverCtx.lineWidth = 2 * px;
      hoverCtx.lineCap = "round";
      hoverCtx.beginPath();
      hoverCtx.moveTo(body.x, body.y);
      hoverCtx.lineTo(tipX - ux * head * 0.6, tipY - uy * head * 0.6);
      hoverCtx.stroke();
      hoverCtx.beginPath();
      hoverCtx.moveTo(tipX, tipY);
      hoverCtx.lineTo(tipX - ux * head - uy * head * 0.45, tipY - uy * head + ux * head * 0.45);
      hoverCtx.lineTo(tipX - ux * head + uy * head * 0.45, tipY - uy * head - ux * head * 0.45);
      hoverCtx.closePath();
      hoverCtx.fill();
      hoverCtx.restore();
    });
  }

  function showHoverInstant(worldPoint) {
    cancelHoverRun();
    var offsetScene;
    try {
      offsetScene = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldPoint.x, worldPoint.y);
    } catch (err) {
      global.AppMessage.toast("Couldn't inspect this point: " + (err.message || err));
      showHoverEmpty();
      return;
    }
    // No trajectory yet: controls paused-at-start and disabled until beginPlaybackSession; the slider range is set now so it isn't stale.
    activeReplay = null;
    playbackStep = 0;
    playbackConfiguredMax = hoverStepCount();
    hoverProgressSlider.min = "0";
    hoverProgressSlider.max = String(Math.max(0, playbackConfiguredMax - 1));
    updateProgressSliderPosition();
    setPlaybackControlsEnabled(false);
    playbackPlaying = false;
    updatePlayPauseButtonUI();

    previewEmpty = false;
    hoverEmptyState.hidden = true;
    hoverCtx.setTransform(1, 0, 0, 1, 0, 0);
    hoverCtx.clearRect(0, 0, hoverCanvas.width, hoverCanvas.height);
    setHoverTransform();
    drawFrameBoundary();
    drawRunsLayered([{
      // PhysicsGPU.shapeHalf, the quantity the shader packs into alpha.
      shown: offsetScene.bodies.map(function (body) {
        return { x: body.x, y: body.y, angle: body.angle, half: PhysicsGPU.shapeHalf([body], 0) };
      }),
      color: null,
    }], false);
    drawHoverInputVelocityArrows(offsetScene);
    drawInspectedAtStep(0);
    drawHoverBasins();
    if (inspectedGroups.length > 0) {
      // Several scenes' Output values aren't reconciled into one background; each has its own color.
      hoverCanvas.style.backgroundColor = "";
    } else {
      // Lifespan is unknown before the replay: show "hasn't crossed yet" until the upgrade. Bounce Count is 0 at the start.
      var v0 = scene.output.property === "lifespan" ? simulationSteps
        : isCountOutput ? 0
        : PhysicsEngine.computeOutputValue(offsetScene, scene.output);
      hoverCanvas.style.backgroundColor = hoverOutputColor(outputColorT(v0));
    }
    var hovered = coordTexts(worldPoint, viewPlaces());
    hoverReadout.textContent = "X: " + hovered[0] + ", Y: " + hovered[1] + (lockJob ? "" : " (loading replay\u2026)");
  }

  // From the per-frame duration only (so replay length is proportional to step count), times
  // playbackSpeed. A rate, because the tick is wall-clock driven.
  function hoverStepsPerSecond() {
    return (1000 / HOVER_MS_PER_FRAME) * playbackSpeed;
  }

  // A replay at trajectory row `step`; Sticky Edges freeze it at its effectiveMaxStep.
  function replayFrame(replay, step) {
    var hoveredStep = Math.min(replay.effectiveMaxStep - 1, step);
    return { step: hoveredStep, row: replay.trajectory[hoveredStep], isFinal: hoveredStep >= replay.effectiveMaxStep - 1 };
  }
  function drawReplayFrame(replay, frame) {
    var row = frame.row, shownRows = [];
    for (var i = 0; i < row.length; i++) {
      shownRows[i] = (frame.isFinal && replay.wrapOverride && i === replay.wrapOverride.bodyIndex)
        ? { x: replay.wrapOverride.x, y: replay.wrapOverride.y, angle: replay.wrapOverride.angle, half: row[i].half }
        : row[i];
    }
    drawRunsLayered([{ shown: shownRows, color: null }], true);
  }
  // Lifespan is one fact about the whole run (known since findWrapStopStep): held for every frame.
  function replayBackground(replay, frame) {
    var v = replay.lifespanValue !== null ? replay.lifespanValue
      : replay.tallies ? tallyAtFrame(replay, frame)
      : hoverOutputValue(frame.row, replay.wrapOverride, frame.isFinal, replay.extraWrapOverrides);
    return frame.isFinal ? hoverOutputColorFinal(outputColorT(v)) : hoverOutputColor(outputColorT(v));
  }

  // One frame at `playbackStep`, shared by the rAF loop and slider scrubs. An entry Sticky Edges stopped
  // early freezes at its effectiveMaxStep while the readout keeps the full length and the rest keeps going.
  function renderPlaybackFrame() {
    var step = Math.floor(playbackStep);
    hoverCtx.setTransform(1, 0, 0, 1, 0, 0);
    hoverCtx.clearRect(0, 0, hoverCanvas.width, hoverCanvas.height);
    setHoverTransform();
    drawFrameBoundary();
    drawTraceTails(step, activeReplay);

    var shown = activeReplay ? replayFrame(activeReplay, step) : null;
    if (shown) drawReplayFrame(activeReplay, shown);

    // step, not the capped hoveredStep: an inspected point keeps playing after the hovered scene froze.
    drawInspectedAtStep(step);
    drawHoverBasins();
    drawRelativePlot(step);
    drawSurfacePlot(step);

    if (inspectedGroups.length > 0) {
      hoverCanvas.style.backgroundColor = "";
    } else if (shown) {
      hoverCanvas.style.backgroundColor = replayBackground(activeReplay, shown);
    }

    if (shown) {
      var replayed = coordTexts(activeReplay.worldPoint, viewPlaces());
      hoverReadout.textContent = "X: " + replayed[0] + ", Y: " + replayed[1] +
        " - Step " + (shown.step + 1) + " / " + activeReplay.trajectory.length;
    } else {
      var overallMaxStep = playbackClockCeiling();
      var inspectedCount = totalInspectedPointCount();
      hoverReadout.textContent = "Inspecting " + inspectedCount + " point" + (inspectedCount === 1 ? "" : "s") +
        " - Step " + (Math.min(overallMaxStep - 1, step) + 1) + " / " + overallMaxStep;
    }
    updateProgressSliderPosition();
    // Every frame passes through here, so this one call keeps the map in lockstep; a no-op unless mapFollowsInspect().
    syncMapToInspection();
  }

  // Every trajectory on screen in the order its sound is pitched: hovered first, then Inspect points in list order.
  function activeVoiceEntries() {
    var entries = activeReplay ? [activeReplay] : [];
    inspectedGroups.forEach(function (group) { entries = entries.concat(group.points); });
    return entries;
  }

  // Whether `events` has a step in (fromStep, toStep], at or before lastStep.
  function stepsReached(events, fromStep, toStep, lastStep) {
    return (events || []).some(function (e) { return e <= lastStep && e > fromStep && e <= toStep; });
  }

  // Sounds for steps newly reached between frames (auto-advance only, never scrubbing): fromStep < e <= toStep,
  // INCLUSIVE, since the clock caps at ceiling-1 and a strict < would drop every edge sound.
  function checkPlaybackSounds(fromStep, toStep) {
    // Silent while the Inspect card is collapsed: nothing shows what is bouncing.
    if (PhysicsSound.isMuted() || toStep <= fromStep || !inspectMenu.isOpen()) return;
    var entries = activeVoiceEntries();
    var freqs = PhysicsSound.chordFrequencies(entries.length);
    entries.forEach(function (entry, i) {
      // bounceEvents covers the full configured run, so it can hold events past this entry's frozen final frame.
      var lastVisibleStep = entry.effectiveMaxStep - 1;
      var bounced = false;
      for (var e = 0; e < entry.bounceEvents.length; e++) {
        var ev = entry.bounceEvents[e];
        if (ev > lastVisibleStep) break; // sorted ascending, nothing further is reachable either
        if (ev > fromStep && ev <= toStep) { bounced = true; break; }
      }
      if (bounced) PhysicsSound.playBounce(freqs[i]);
      if (stepsReached(entry.warpEvents, fromStep, toStep, lastVisibleStep)) PhysicsSound.playWarp(freqs[i]);
      // The edge stop is one terminal event: only when first reached, and only for a genuine edge stop (wrapOverride).
      var finalStep = entry.effectiveMaxStep - 1;
      if (entry.wrapOverride && finalStep > fromStep && finalStep <= toStep) {
        PhysicsSound.playEdge(freqs[i]);
      }
    });
  }

  // Driven by elapsed wall-clock time, not steps per callback: rAF stretches under load, and total duration
  // must track hoverStepsPerSecond(). playbackStep is an accumulator, so it can be paused, seeked, resumed.
  function playbackTick() {
    // Inspected points can be cleared under a running Inspect-only preview: bail to the empty state.
    if (!activeReplay && inspectedGroups.length === 0) { hoverRafId = null; showHoverEmpty(); return; }
    var now = performance.now();
    var dt = (now - playbackLastTickTime) / 1000;
    playbackLastTickTime = now;
    var ceiling = playbackClockCeiling();
    var prevStep = Math.floor(playbackStep);
    playbackStep = Math.min(ceiling - 1, playbackStep + dt * hoverStepsPerSecond());
    checkPlaybackSounds(prevStep, Math.floor(playbackStep));
    renderPlaybackFrame();
    if (playbackStep >= ceiling - 1) {
      hoverRafId = null;
      // Following the map, this is the map's clock too, and a map run ends on its last frame;
      // Play from there restarts at 0. Inspect alone loops.
      if (mapFollowsInspect()) {
        playbackPlaying = false;
        updatePlayPauseButtonUI();
        syncMapToInspection();
        return;
      }
      hoverLoopTimer = setTimeout(function () {
        hoverLoopTimer = null;
        if (!playbackPlaying) return;
        if (mapFollowsInspect()) { playbackPlaying = false; updatePlayPauseButtonUI(); syncMapToInspection(); return; }
        playbackStep = 0;
        playbackLastTickTime = performance.now();
        playbackAutoStartedAt = performance.now();
        renderPlaybackFrame();
        hoverRafId = requestAnimationFrame(playbackTick);
      }, REPLAY_LOOP_DELAY_MS);
      return;
    }
    hoverRafId = requestAnimationFrame(playbackTick);
  }

  function ensurePlaybackAdvancing() {
    if (hoverRafId) return; // already ticking
    playbackLastTickTime = performance.now();
    hoverRafId = requestAnimationFrame(playbackTick);
  }

  function pausePlayback() {
    playbackPlaying = false;
    if (hoverRafId) cancelAnimationFrame(hoverRafId);
    hoverRafId = null;
    if (hoverLoopTimer) clearTimeout(hoverLoopTimer);
    hoverLoopTimer = null;
    updatePlayPauseButtonUI();
    // Pausing doesn't draw a frame, so the map has to be told separately.
    syncMapToInspection();
  }

  function pauseByUser() {
    userPaused = true;
    pausePlayback();
  }

  function resumePlayback() {
    userPaused = false;
    if (playbackStep >= playbackClockCeiling() - 1) playbackStep = 0;
    playbackPlaying = true;
    updatePlayPauseButtonUI();
    ensurePlaybackAdvancing();
    syncMapToInspection();
  }

  // The one entry point for showing something new: starts at 0 so a newly added point is in sync, and
  // stops whatever was animating so a slow compile can't draw over a later session.
  function beginPlaybackSession(replay, autoplay) {
    cancelHoverRun();
    if (autoplay === undefined) autoplay = true;
    if (userPaused) autoplay = false;
    stopHoverReplay();
    unlinkMapWhereItIs();
    activeReplay = replay || null;
    playbackStep = 0;
    playbackConfiguredMax = hoverStepCount();
    hoverProgressSlider.min = "0";
    hoverProgressSlider.max = String(Math.max(0, playbackConfiguredMax - 1));
    setPlaybackControlsEnabled(true);
    playbackPlaying = autoplay;
    playbackAutoStartedAt = performance.now();
    updatePlayPauseButtonUI();
    if (autoplay) ensurePlaybackAdvancing();
    if (mapFollowsInspect()) linkMapToPreview();
    renderPlaybackFrame();
    previewEmpty = false;
    hoverEmptyState.hidden = true;
  }

  hoverPlayPauseBtn.addEventListener("click", function () {
    if (!playbackHasSession) return;
    if (playbackPlaying) {
      if (performance.now() - playbackAutoStartedAt < PLAY_PAUSE_GRACE_MS) return;
      linkMapToPreview();
      pauseByUser();
    } else {
      linkMapToPreview();
      resumePlayback();
    }
  });

  hoverProgressSlider.addEventListener("input", function () {
    if (!playbackHasSession) return;
    linkMapToPreview();
    pauseByUser();
    playbackStep = Number(hoverProgressSlider.value);
    renderPlaybackFrame();
  });

  hoverResetBtn.addEventListener("click", function () {
    if (!playbackHasSession) return;
    linkMapToPreview();
    pauseByUser();
    playbackStep = 0;
    renderPlaybackFrame();
  });

  // A run tally's per-step values, read off the trajectory that is drawn; null for the other Outputs.
  function runTalliesAt(worldPoint, trajectory) {
    var prop = scene.output.property, body = scene.output.body;
    if (prop === "bounces") return PhysicsEngine.bounceCountsFromTrajectory(trajectory, body);
    if (prop === "warps") return PhysicsEngine.warpCountsFromTrajectory(trajectory, body);
    if (prop !== "totalRotation") return null;
    var offsetScene = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldPoint.x, worldPoint.y);
    return PhysicsEngine.rotationsFromTrajectory(offsetScene, trajectory, body);
  }

  // A Sticky Edges stop moves the final frame's angle to the crossing instant, and the rotation with it.
  function tallyAtFrame(replay, frame) {
    var v = replay.tallies[Math.min(frame.step, replay.tallies.length - 1)];
    var o = replay.wrapOverride;
    if (isTotalRotationOutput && frame.isFinal && o && o.bodyIndex === scene.output.body) v += o.angle - frame.row[o.bodyIndex].angle;
    return v;
  }

  // Bounce sound events, read off the trajectory that is drawn. Failure never costs the entry: an empty list just means no sound.
  function bounceEventsAt(worldPoint, trajectory) {
    try {
      var offsetScene = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldPoint.x, worldPoint.y);
      return PhysicsEngine.bounceEventsFromTrajectory(offsetScene, trajectory);
    } catch (err) {
      return [];
    }
  }

  // The Output value for one frame; on a wrap-stopped final frame the continuous reconstruction.
  function hoverOutputValue(row, wrapOverride, isFinalFrame, extraWrapOverrides) {
    var prop = scene.output.property;
    var heads = PhysicsEngine.outputBodyIndices(scene.output);
    var overrides = {};
    if (isFinalFrame && wrapOverride) overrides[wrapOverride.bodyIndex] = wrapOverride;
    (extraWrapOverrides || []).forEach(function (o) { if (isFinalFrame && o) overrides[o.bodyIndex] = o; });
    function valueFor(headPos, axis) {
      var idx = heads[headPos];
      return overrides[idx] ? overrides[idx][axis] : row[idx][axis];
    }
    if (prop === "distance") {
      var d = PhysicsEngine.shortestSeparation(scene,
        valueFor(1, "x") - valueFor(0, "x"), valueFor(1, "y") - valueFor(0, "y"));
      return Math.sqrt(d.x * d.x + d.y * d.y);
    }
    if (prop === "basin") return Math.max(0, PhysicsEngine.closestBasin(scene, valueFor(0, "x"), valueFor(0, "y")));
    var total = 0;
    for (var h = 0; h < heads.length; h++) total += valueFor(h, prop);
    return heads.length ? total / heads.length : 0;
  }

  // The replay of `worldPoint` at `precision`. Throws if the GPU run does; no bodies gives an empty trajectory.
  function replayAt(worldPoint, precision) {
    var steps = hoverStepCount();
    var compiled = withMapSubsteps(PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, worldPoint.x, worldPoint.y, steps, precision, worldPoint.xLo, worldPoint.yLo), precision);
    return replayFromTrajectory(worldPoint, PhysicsGPU.runCompiledTrajectoryOnGPU(compiled, steps));
  }
  function replayFromTrajectory(worldPoint, trajectory) {
    if (trajectory.length === 0) return { trajectory: trajectory };
    var isLifespan = scene.output.property === "lifespan";
    var stopStep = null, wrapOverride = null, lifespanValue = simulationSteps;
    var extraWrapOverrides = [];
    if (scene.edgeMode === "sticky") {
      var initialAtPoint = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldPoint.x, worldPoint.y);
      var watchedIndices = PhysicsHingeGeometry.wrapWatchedBodyIndices(scene);
      // Bounce Count and Lifespan aren't positions: findWrapStopStep picks the body that crossed.
      var heads = (isLifespan || isCountOutput) ? [] : PhysicsEngine.outputBodyIndices(scene.output);
      var targetBodyIndex = heads.length ? heads[0] : null;
      var wrapStop = PhysicsHingeGeometry.findWrapStopStep(trajectory, watchedIndices, targetBodyIndex, scene.frameWidth, scene.frameHeight, initialAtPoint.bodies, PhysicsGPU.FIXED_DT);
      if (wrapStop !== null) {
        stopStep = Math.max(1, wrapStop.step);
        wrapOverride = wrapStop;
        lifespanValue = wrapStop.step + wrapStop.tFrac / PhysicsGPU.FIXED_DT;
        // A pair Output needs BOTH halves reconstructed on the stopping frame, as the shader does.
        extraWrapOverrides = heads.slice(1).map(function (idx) {
          return PhysicsHingeGeometry.findWrapStopStep(trajectory, watchedIndices, idx, scene.frameWidth, scene.frameHeight, initialAtPoint.bodies, PhysicsGPU.FIXED_DT);
        }).filter(Boolean);
      }
    }
    var effectiveMaxStep = stopStep != null ? Math.min(trajectory.length, stopStep) : trajectory.length;
    return {
      trajectory: trajectory,
      worldPoint: worldPoint,
      effectiveMaxStep: effectiveMaxStep,
      wrapOverride: wrapOverride,
      lifespanValue: isLifespan ? lifespanValue : null,
      tallies: runTalliesAt(worldPoint, trajectory),
      extraWrapOverrides: extraWrapOverrides,
      bounceEvents: bounceEventsAt(worldPoint, trajectory),
      warpEvents: PhysicsEngine.warpEventsFromTrajectory(trajectory),
    };
  }

  // The hover replay in flight (runInSteps); whatever the panel shows next cancels it.
  var hoverRun = null;
  // A run waiting on its program's build uses no GPU yet.
  function inspectRunning() {
    return [hoverRun, lockJob && lockJob.handle, recomputeHandle].some(function (h) { return h && !h.waiting; });
  }
  // A hover replay or lock the user waits on has the GPU: the map draws nothing meanwhile, once it shows a picture of
  // the current view and unless the view was moved since the run started.
  function mapWaitsForInspect() {
    if (stillJob || gesture.down || !viewPictured) return false;
    var moved = Math.max(gesture.movedAt, gesture.wheelAt);
    return [hoverRun, lockJob && lockJob.handle].some(function (h) { return h && !h.waiting && h.startedAt > moved; });
  }
  // A frame with nothing drawn must not read as slow work, nor move the timeline.
  function sitOutForInspect() {
    ladderBudget.lastWorkAt = 0;
    ladderBudget.lastSpent = 0;
    playbackBudget.lastWorkAt = 0;
    playbackBudget.lastSpent = 0;
    timeline.lastTickAt = 0;
  }
  function cancelHoverRun() {
    if (hoverRun) hoverRun.cancel();
    hoverRun = null;
  }
  function runHoverAt(worldPoint) {
    cancelHoverRun();
    // At the grid's current precision, so the replay is of the pixel under the cursor, not a float32 approximation.
    var precision = effectivePrecision(), steps = hoverStepCount(), compiled;
    function failed(err) {
      global.AppMessage.toast("Couldn't replay this point: " + (err.message || err));
      showHoverEmpty();
    }
    try {
      compiled = withMapSubsteps(PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, worldPoint.x, worldPoint.y, steps, precision, worldPoint.xLo, worldPoint.yLo), precision);
    } catch (err) {
      failed(err);
      return;
    }
    var run = hoverRun = runInSteps(compiled, steps, function (err, trajectories) {
      if (hoverRun !== run) return;
      hoverRun = null;
      var replay;
      try {
        if (err) throw err;
        replay = replayFromTrajectory(worldPoint, trajectories[0]);
      } catch (e) {
        failed(e);
        return;
      }
      if (replay.trajectory.length === 0) { global.AppMessage.toast("This scene has no bodies to replay."); showHoverEmpty(); return; }
      // Following the map, a run is user-started: land on the first frame and wait.
      beginPlaybackSession(replay, /* autoplay */ !mapFollowsInspect());
    }, function () {
      if (hoverRun !== run || !PhysicsDF.isExtended(precision)) return;
      var hovered = coordTexts(worldPoint, viewPlaces());
      hoverReadout.textContent = "X: " + hovered[0] + ", Y: " + hovered[1] + " - " + preparingText(precision).toLowerCase();
    });
  }

  // Cursor off the grid with points inspected: keep playing them together instead of the empty state.
  // inspectedGroups is read fresh each frame, so removals show immediately.
  function beginInspectOnlySession() {
    beginPlaybackSession(null, /* autoplay */ !mapFollowsInspect());
  }

  canvas.addEventListener("mousemove", function (e) {
    isHoveringGrid = true;
    if (dragging) return; // don't fight panning, only preview while not dragging the view
    if (!inspectMenu.isOpen()) return;
    var uv = pixelToUV(e.clientX, e.clientY);
    var world = snappedWorldPointAtUV(uv.uvx, uv.uvy);
    // Keyed by CELL and view, not the point's digits: past float64 resolution every cell prints the same decimals.
    var key = world.cell + " " + viewCenterKey() + " " + view.scale;
    if (key === hoverKey) return; // already showing (or about to show) this exact cell
    hoverKey = key;
    hoverWorldPoint = world;
    // Updated above regardless, so removing the last inspected point can fall back to this cell; with any point locked
    // (or being locked) the panel is theirs.
    if (inspectedGroups.length > 0 || lockJob || hoverPreviewSuppressed()) return;
    stopHoverReplay(); // a previous cell's replay may still be animating: don't let it keep drawing over the new cell's preview
    if (hoverUpgradeTimer) clearTimeout(hoverUpgradeTimer);
    showHoverInstant(world);
    hoverUpgradeTimer = setTimeout(function () {
      if (key !== hoverKey) return; // cursor moved on before the dwell delay elapsed: superseded
      if (inspectedGroups.length > 0 || lockJob) return; // a lock, finished or running, has the panel
      runHoverAt(world);
    }, HOVER_UPGRADE_DELAY_MS);
  });
  canvas.addEventListener("mouseleave", function (e) {
    // Reaching the playback controls crosses out of the canvas, which must not end the session.
    // hoverSpeedPopup is position:fixed outside the row, so checked separately.
    if (e.relatedTarget && (hoverPlaybackControlsEl.contains(e.relatedTarget) || hoverSpeedPopup.contains(e.relatedTarget))) return;
    isHoveringGrid = false;
    // Locked points own the panel while hovering, so their session is still the one showing.
    if (inspectedGroups.length > 0 && playbackHasSession && !activeReplay) return;
    // Moving onto the Inspect bar isn't "done looking" either. (The card may be in the dock, outside #menu-inspect.)
    if (e.relatedTarget && (inspectMenuEl.contains(e.relatedTarget) || inspectMenu.card.contains(e.relatedTarget)) && inspectedGroups.length > 0 && playbackHasSession) return;
    if (inspectedGroups.length > 0) { beginInspectOnlySession(); } else { showHoverEmpty(); }
  });

  // ---- Global Stats ----
  // Measures the fractal CURRENTLY ON SCREEN, so every number goes stale on a pan or zoom. Only while the
  // card is open, only the open section, starting once the view settles; never on the render path (idle
  // slices, GPU sampling banded by the ladder's budget, arithmetic stepped by fractal-stats.js); any view
  // change abandons the run. Measured from a float re-render (drawSampleRows), NOT the 8-bit canvas:
  // hue-ramped bytes are lossy, ambiguous under Color Zoom, and wrong where antialiasing blended hues.

  // ---- How finely to sample the view ----
  // A re-render at its own resolution: 1 sim/px measures exactly what is on screen; 1/8 costs a 64th. A
  // slider under Settings > Performance > Advanced. Full is the default: connected features need it.
  var STATS_SAMPLE_FRACTIONS = [
    { fraction: 1 / 8, label: "1/8" },
    { fraction: 1 / 4, label: "1/4" },
    { fraction: 1 / 2, label: "1/2" },
    { fraction: 1, label: "Full" },
  ];
  var statsSampleStop = STATS_SAMPLE_FRACTIONS.length - 1;

  // The canvas scaled by the fraction (same aspect: the Rose Plot is about direction), capped at 1 sample/px and one texture.
  function statsSampleBlock() {
    var f = STATS_SAMPLE_FRACTIONS[statsSampleStop].fraction;
    var cw = Math.max(1, canvas.width), ch = Math.max(1, canvas.height);
    return {
      width: Math.min(MAX_TEXTURE_SIZE, Math.max(8, Math.round(cw * f))),
      height: Math.min(MAX_TEXTURE_SIZE, Math.max(8, Math.round(ch * f))),
      full: f >= 1,
    };
  }

  // Settle time after the last view change; a pan that pauses briefly never triggers a run.
  var STATS_SETTLE_DELAY_MS = 400;
  // requestIdleCallback's deadline: reached on a busy page, runStatsSlice does a single step per callback.
  var STATS_IDLE_TIMEOUT_MS = 2000;
  // One degree per bin; the rose smooths for display but the peak comes from these.
  var STATS_ORIENTATION_BINS = 180;
  var STATS_HISTOGRAM_BUCKETS = 96;
  var STATS_MAX_BAND_SAMPLES = 262144;

  var statsPanel = null;        // the FractalStatsPanel instance, once built
  var statsResizing = false;    // true only while resizeCanvas's own markDirty runs
  var statsSampleSlider = document.getElementById("stats-sample-slider");
  var statsSampleReadout = document.getElementById("stats-sample-readout");
  function updateStatsSampleReadout() {
    if (!statsSampleReadout) return;
    var block = statsSampleBlock();
    statsSampleReadout.textContent = STATS_SAMPLE_FRACTIONS[statsSampleStop].label +
      " (" + block.width + " × " + block.height + ")";
  }
  var statsOpen = false;
  var statsRun = null;          // the measurement in flight, if any
  // Bumped by every view change: a slice from an older generation stops, which makes abandoning mid-slice safe.
  var statsGeneration = 0;
  var statsSliceHandle = null;
  var statsSettleTimer = null;
  var statsHasResult = false;
  var statsResultIsCurrent = false;
  var statsLastStatus = "";
  // Kept after the run is torn down: later section re-renders still map sample column/row to world.
  var statsLastWidth = 1, statsLastHeight = 1;

  var hasIdleCallback = typeof window.requestIdleCallback === "function";
  function requestStatsSlice(fn) {
    if (hasIdleCallback) return window.requestIdleCallback(fn, { timeout: STATS_IDLE_TIMEOUT_MS });
    // Safari before 16.4 has no idle callback: a short timeout, with each slice kept short.
    return setTimeout(function () { fn(null); }, 32);
  }
  function cancelStatsSlice(handle) {
    if (handle === null) return;
    if (hasIdleCallback) window.cancelIdleCallback(handle);
    else clearTimeout(handle);
  }

  function outputPropertyLabel() {
    var prop = scene.output.property;
    if (prop === "x") return "Center X";
    if (prop === "y") return "Center Y";
    if (prop === "angle") return "Rotation";
    if (prop === "distance") return "Distance Apart";
    if (prop === "lifespan") return "Scene lifespan";
    if (prop === "bounces") return "Bounce Count";
    if (prop === "warps") return "Portal Warp Count";
    if (prop === "totalRotation") return "Cumulative Rotation";
    if (prop === "basin") return "Closest Basin";
    return prop;
  }

  // Output units per unit of t. Exact where t is a plain division; under Infinite Space (a sigmoid) it is the frame dimension, not a constant ratio.
  function statsValueSpan() {
    if (isBasinOutput()) return basinBands();
    if (isCountOutput) return bounceMaxValue;
    if (isTotalRotationOutput) return 2 * bounceMaxValue;
    return currentOutputRangeMax();
  }

  // Every REPORTED number is in authored coordinates (origin at frame center, +y up, +rotation CCW;
  // physics-coords.js); everything upstream is engine space. Distance, lifespan and bounces pass through.
  function authoredOutputValue(v) {
    var prop = scene.output.property;
    if (prop === "x") return PhysicsCoords.toAuthoredX(v, scene);
    if (prop === "y") return PhysicsCoords.toAuthoredY(v, scene);
    if (prop === "angle" || prop === "totalRotation") return PhysicsCoords.flipAngle(v);
    return v;
  }

  // Inverse of outputColorT, branch for branch. Not monotonic for every Output: with +y up, t = 0 is the
  // TOP of the frame (largest Center Y); callers wanting an ordered pair sort themselves.
  function statsValueForT(t) {
    if (isBasinOutput()) return Math.min(basinBands() - 1, Math.max(0, Math.floor(t * basinBands())));
    if (isCountOutput) return authoredOutputValue(t * bounceMaxValue);
    if (isTotalRotationOutput) return authoredOutputValue((2 * t - 1) * bounceMaxValue);
    var rangeMax = currentOutputRangeMax();
    if (scene.output.property === "lifespan") return authoredOutputValue(t * rangeMax);
    if (isInfinitePositionOutput) {
      // frameSigmoid's inverse, clamped off both ends (it only reaches 0 and 1 at infinity).
      var clamped = Math.min(1 - 1e-6, Math.max(1e-6, t));
      return authoredOutputValue(rangeMax * (0.5 - Math.log(1 / clamped - 1) / PhysicsEngine.OUTPUT_SIGMOID_STEEPNESS));
    }
    return authoredOutputValue(t * rangeMax);
  }

  function statsFormatValue(v) {
    if (v === null || v === undefined || !isFinite(v)) return "-";
    var prop = scene.output.property;
    if (prop === "angle") return (v * 180 / Math.PI).toFixed(1) + "°";
    if (prop === "lifespan") return Math.round(v).toLocaleString() + " steps";
    if (prop === "bounces") return (Math.round(v * 10) / 10).toLocaleString() + " bounces";
    if (prop === "warps") return (Math.round(v * 10) / 10).toLocaleString() + " warps";
    if (prop === "totalRotation") return Math.round(v * 180 / Math.PI).toLocaleString() + "°";
    if (prop === "basin") return "Basin " + (Math.round(v) + 1);
    var a = Math.abs(v);
    if (a !== 0 && (a < 1e-3 || a >= 1e6)) return v.toExponential(2);
    return (Math.round(v * 100) / 100).toLocaleString();
  }

  // ---- Finding the input seam, cheaply ----
  // The Input's settle-into-frame is a sawtooth in world coordinates (inputStateCrossesSeam); its resets are
  // perfectly straight false edges that would spike the rose at 0 and 90 degrees. Every seam is a line of
  // constant world X or Y, so one row and one column find them all, at a FIXED number of probes per axis
  // so the cost stays flat; a seam is located to within one probe spacing, all of which is excluded.
  var STATS_SEAM_PROBES = 512;

  function createSeamScan(width, height) {
    var grid = { width: width, height: height };
    var colStride = Math.max(1, Math.ceil(width / STATS_SEAM_PROBES));
    var rowStride = Math.max(1, Math.ceil(height / STATS_SEAM_PROBES));
    var colProbes = Math.ceil(width / colStride);
    var rowProbes = Math.ceil(height / rowStride);
    var cols = new Uint8Array(Math.max(0, width - 1));
    var rows = new Uint8Array(Math.max(0, height - 1));
    function mark(mask, from, to) {
      for (var i = Math.max(0, from); i < Math.min(to, mask.length); i++) mask[i] = 1;
    }
    return {
      cols: cols,
      rows: rows,
      // Nothing settles into the frame under Infinite Space: no seam to find.
      needed: PhysicsEngine.wrapsAtEdges(scene),
      axis: 0,      // 0 = probing columns, 1 = probing rows, 2 = finished
      index: 0,
      prev: null,
      total: colProbes + rowProbes,
      done: 0,
      step: function (count) {
        if (!this.needed) { this.axis = 2; return true; }
        while (count-- > 0) {
          if (this.axis === 0) {
            if (this.index >= colProbes) { this.axis = 1; this.index = 0; this.prev = null; continue; }
            var col = Math.min(width - 1, this.index * colStride);
            var wc = sampleCoordToWorld(grid, col, (height / 2) | 0);
            var sc = initialStateAt(wc.x, wc.y);
            if (this.index > 0 && inputStateCrossesSeam(this.prev, sc)) {
              mark(cols, (this.index - 1) * colStride, col);
            }
            this.prev = sc;
            this.index++;
            this.done++;
          } else if (this.axis === 1) {
            if (this.index >= rowProbes) { this.axis = 2; return true; }
            var row = Math.min(height - 1, this.index * rowStride);
            var wr = sampleCoordToWorld(grid, (width / 2) | 0, row);
            var sr = initialStateAt(wr.x, wr.y);
            if (this.index > 0 && inputStateCrossesSeam(this.prev, sr)) {
              mark(rows, (this.index - 1) * rowStride, row);
            }
            this.prev = sr;
            this.index++;
            this.done++;
          } else {
            return true;
          }
        }
        return this.axis === 2;
      },
    };
  }

  function statsWantsWork() {
    return statsOpen && statsPanel !== null;
  }

  // The t of the Output's STARTING value as authored, for Topography's Return Line; null for a lifespan or bounce count.
  function statsReturnT() {
    var prop = scene.output.property;
    if (prop === "lifespan" || isCountOutput) return null;
    var v = PhysicsEngine.computeOutputValue(scene, scene.output);
    if (typeof v !== "number" || !isFinite(v)) return null;
    return outputColorT(v);
  }

  function statsRunCoversEnabled() {
    if (!statsRun) return false;
    var wanted = statsPanel.enabledGroups();
    for (var key in wanted) {
      if (Object.prototype.hasOwnProperty.call(wanted, key) && !statsRun.groups[key]) return false;
    }
    return true;
  }

  function abandonStatsRun() {
    cancelStatsSlice(statsSliceHandle);
    statsSliceHandle = null;
    if (statsSettleTimer) { clearTimeout(statsSettleTimer); statsSettleTimer = null; }
    if (statsRun) { freeSampleTarget(statsRun.target); statsRun = null; }
  }

  // Called from markDirty on every view change: cheap, and nothing while the card is closed.
  function statsOnViewChanged() {
    if (!statsPanel) return;
    // Hover drawings are in the measured block's coordinates, so they go the moment the view moves. The
    // pinned line survives a resize (anchored to the world) but not a pan or zoom.
    if (statsResizing) statsPanel.hoverOverlaysOff();
    else statsPanel.featureOverlayOff();
    statsGeneration++;
    statsResultIsCurrent = false;
    abandonStatsRun();
    if (!statsWantsWork()) return;
    if (statsHasResult) statsPanel.markStale();
    scheduleStatsRun();
  }

  // Starts a measurement once the view has held still. Does not wait for the ladder: the sampler re-renders the view itself.
  function scheduleStatsRun() {
    if (!statsWantsWork() || statsRun) return;
    statsPanel.setStatus("Measuring…", "loading");
    if (statsSettleTimer) clearTimeout(statsSettleTimer);
    statsSettleTimer = setTimeout(function () {
      statsSettleTimer = null;
      beginStatsRun();
    }, STATS_SETTLE_DELAY_MS);
  }

  function beginStatsRun() {
    if (!statsWantsWork() || statsRun) return;
    if (!canSampleField()) {
      statsPanel.setStatus("This browser can't read floating-point values back from the GPU, so nothing to analyze.", "stale");
      return;
    }
    var block = statsSampleBlock();
    var w = block.width, h = block.height;
    // Band height: half the ladder's adaptive pixel budget, capped by STATS_MAX_BAND_SAMPLES so memory doesn't grow with the slider.
    var bandRows = clamp(Math.floor(ladderBudget.budget / 2 / w), 1,
      Math.min(h, Math.max(1, Math.floor(STATS_MAX_BAND_SAMPLES / w))));

    statsRun = {
      generation: statsGeneration,
      width: w,
      height: h,
      full: block.full,
      target: createSampleTarget(w, bandRows),
      bandRows: bandRows,
      bandBuffer: new Float32Array(w * bandRows * 4),
      t: new Float32Array(w * h),
      row: 0,
      phase: "sample",
      groups: statsPanel.enabledGroups(),
      // Whether this result can MERGE into the panel's last one (same view and block) rather than replace it.
      merge: statsResultIsCurrent,
      seam: null,
      job: null,
    };
    statsPanel.setStatus("Measuring 0%", "working");
    scheduleStatsSlice();
  }

  // One percentage for the whole run: the three phases get fixed shares so it only moves one way.
  var STATS_PHASE_STARTS = [0, 0.4, 0.5, 1];
  function statsProgressText(phase, fraction) {
    var from = STATS_PHASE_STARTS[phase], to = STATS_PHASE_STARTS[phase + 1];
    var f = Math.min(1, Math.max(0, fraction));
    return "Measuring " + Math.round(100 * (from + (to - from) * f)) + "%";
  }

  function scheduleStatsSlice() {
    if (!statsRun) return;
    statsSliceHandle = requestStatsSlice(function (deadline) {
      statsSliceHandle = null;
      runStatsSlice(deadline);
    });
  }

  function runStatsSlice(deadline) {
    var run = statsRun;
    if (!run) return;
    if (run.generation !== statsGeneration || dirty) { abandonStatsRun(); return; }

    // A timed-out idle callback means the page is NOT idle: do the smallest useful amount.
    var pressed = !!(deadline && deadline.didTimeout);
    var sliceStart = performance.now();
    function hasTimeLeft() {
      if (pressed) return false;
      if (deadline && deadline.timeRemaining) return deadline.timeRemaining() > 3;
      return performance.now() - sliceStart < 6;
    }

    if (run.phase === "sample") {
      // Per-band readback caps memory and, since readSampleBand blocks on the GPU, makes hasTimeLeft() measure real GPU time.
      while (run.row < run.height) {
        var drawn = drawSampleBand(run.target, run.width, run.height, run.row, run.bandRows, false);
        // Nothing drawn on the first band: the sampler went away (a precision switch); an untouched target would read as all zeros.
        if (drawn === 0) {
          abandonStatsRun();
          statsPanel.setStatus("Couldn't sample the view, nothing analyzed", "stale");
          return;
        }
        readSampleBand(run.target, drawn, run.bandBuffer);
        for (var j = 0; j < drawn; j++) {
          var srcRow = j * run.width * 4;
          var dstRow = (run.row + j) * run.width;
          for (var i = 0; i < run.width; i++) run.t[dstRow + i] = run.bandBuffer[srcRow + i * 4];
        }
        run.row += drawn;
        if (run.row < run.height && !hasTimeLeft()) {
          statsPanel.setStatus(statsProgressText(0, run.row / run.height), "working");
          scheduleStatsSlice();
          return;
        }
      }
      freeSampleTarget(run.target);
      run.target = null;
      run.bandBuffer = null;
      run.seam = createSeamScan(run.width, run.height);
      run.phase = "seams";
    }

    if (run.phase === "seams") {
      while (!run.seam.step(pressed ? 1 : 8) && hasTimeLeft()) { /* keep going while the slice lasts */ }
      if (run.seam.axis !== 2) {
        statsPanel.setStatus(statsProgressText(1, run.seam.done / run.seam.total), "working");
        scheduleStatsSlice();
        return;
      }
      run.job = FractalStats.createJob({
        width: run.width,
        height: run.height,
        t: run.t,
        circular: isCircularOutput,
        groups: run.groups,
        colSeam: run.seam.needed ? run.seam.cols : null,
        rowSeam: run.seam.needed ? run.seam.rows : null,
        histogramBuckets: STATS_HISTOGRAM_BUCKETS,
        orientationBins: STATS_ORIENTATION_BINS,
        returnT: statsReturnT(),
      });
      run.phase = "analyze";
    }

    if (run.phase === "analyze") {
      var more = true;
      do { more = run.job.step(); } while (more && hasTimeLeft());
      if (more) {
        statsPanel.setStatus(statsProgressText(2, run.job.doneSteps / run.job.totalSteps), "working");
        scheduleStatsSlice();
        return;
      }
      finishStatsRun(run);
    }
  }

  function finishStatsRun(run) {
    var result = run.job.result;
    var sampleHeight = run.height;
    // sampleCoordToWorld normalizes by the block's HEIGHT on both axes (like the shader's uv), so both are height ratios.
    var worldPerSample = view.scale / sampleHeight;
    var cssHeight = Math.max(1, canvasArea.clientHeight);
    var screenPixelsPerSample = cssHeight / sampleHeight;
    var info = {
      circular: isCircularOutput,
      resultantLength: result.resultantLength,
      circularStd: result.circularStd,
      sampleWidth: run.width,
      sampleHeight: sampleHeight,
      worldPerSample: worldPerSample,
      screenPixelsPerSample: screenPixelsPerSample,
      screenPixelsPerSampleRecip: 1 / screenPixelsPerSample,
      valuePerT: statsValueSpan(),
      outputLabel: outputPropertyLabel(),
      seamsFound: run.seam.needed
        ? countSeams(run.seam.cols) + countSeams(run.seam.rows)
        : 0,
    };
    statsLastWidth = run.width;
    statsLastHeight = sampleHeight;
    statsRun = null;
    statsHasResult = true;
    statsResultIsCurrent = true;
    statsPanel.markFresh();
    statsPanel.showResult(result, info, run.merge);
    statsLastStatus = info.seamsFound > 0
      ? info.seamsFound + " input-seam line" + (info.seamsFound === 1 ? "" : "s") +
        " excluded. These are where a starting position wraps back into the frame."
      : "";
    statsPanel.setStatus(statsLastStatus);
  }

  // Seam LINES, not excluded columns: a coarse probe spacing marks a span per seam.
  function countSeams(mask) {
    var n = 0;
    for (var i = 0; i < mask.length; i++) if (mask[i] && !mask[i - 1]) n++;
    return n;
  }

  // ---- The longest ridge / longest valley overlay ----
  // Hovering a Topography "Longest" row draws its path on the map (own 2D canvas, not the WebGL pipeline);
  // clicking pins it. Row 0 is the BOTTOM of the sample block, so y flips; the block is proportioned to
  // this canvas area, so a sample index maps to a CSS pixel by ratio.
  var featureOverlay = null;      // { width, height, path } or null: the hovered "Longest" row's line
  // PINNED by a click: kept until clicked again or the view pans/zooms. Held in WORLD coordinates (low
  // halves included) so a resize redraws it in place.
  var featurePinned = null;         // { world: Float64Array [x, y, xLo, yLo, ...] } or null
  var featurePinnedCss = null;      // the same projected to CSS pixels at the last draw, for hit-testing
  // Every sample of one Topography class, lit while its pie slice or legend line is hovered: { width, height, mask, cls }.
  var featureHighlight = null;
  // The highlight as a tiny image scaled by the GPU: a fillRect per sample would be a million per frame.
  var featureHighlightImage = null;   // { mask, cls, canvas }
  var featureOverlayCanvas = null;

  function ensureFeatureOverlayCanvas() {
    if (featureOverlayCanvas) return featureOverlayCanvas;
    featureOverlayCanvas = document.createElement("canvas");
    featureOverlayCanvas.id = "grid-feature-overlay";
    canvasArea.appendChild(featureOverlayCanvas);
    return featureOverlayCanvas;
  }

  function drawFeatureOverlay() {
    if (!featureOverlayCanvas) return;
    var cw = canvasArea.clientWidth, ch = canvasArea.clientHeight;
    var dpr = gridDpr();
    featureOverlayCanvas.width = Math.max(1, Math.round(cw * dpr));
    featureOverlayCanvas.height = Math.max(1, Math.round(ch * dpr));
    var ctx = featureOverlayCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    if (featureHighlight) drawFeatureHighlight(ctx, cw, ch);
    var css = null;
    if (featureOverlay && featureOverlay.path && featureOverlay.path.length >= 4) {
      var W = featureOverlay.width, H = featureOverlay.height, path = featureOverlay.path;
      if (W > 0 && H > 0) {
        css = new Float64Array(path.length);
        for (var k = 0; k < path.length; k += 2) {
          css[k] = (path[k] + 0.5) / W * cw;
          css[k + 1] = (1 - (path[k + 1] + 0.5) / H) * ch;
        }
      }
    } else if (featurePinned) {
      var world = featurePinned.world;
      css = new Float64Array(world.length / 2);
      var frame = canvasAreaFrame();
      for (var m = 0, n = 0; m < world.length; m += 4, n += 2) {
        var pt = worldToCanvasAreaPixel(world[m], world[m + 1], world[m + 2], world[m + 3], frame);
        css[n] = pt.x; css[n + 1] = pt.y;
      }
      featurePinnedCss = css;
    }
    if (!css) return;

    function stroke(points, color, casing) {
      if (!points || points.length < 4) return;
      ctx.beginPath();
      for (var i = 0; i < points.length; i += 2) {
        if (i === 0) ctx.moveTo(points[i], points[i + 1]); else ctx.lineTo(points[i], points[i + 1]);
      }
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      // Casing in the opposite color: white and black are the two no hue ramp contains. Wide on purpose: 6px read as a hairline.
      ctx.strokeStyle = casing;
      ctx.lineWidth = 12;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 6;
      ctx.stroke();
    }
    stroke(css, "#000000", "#ffffff");
  }

  // White at half strength over the hovered class, nearest-neighbor scaled: each sample IS a block of the map.
  function drawFeatureHighlight(ctx, cw, ch) {
    var hl = featureHighlight;
    var W = hl.width, H = hl.height;
    if (!(W > 0 && H > 0) || !hl.mask) return;
    if (!featureHighlightImage || featureHighlightImage.mask !== hl.mask || featureHighlightImage.cls !== hl.cls) {
      var off = document.createElement("canvas");
      off.width = W; off.height = H;
      var octx = off.getContext("2d");
      var img = octx.createImageData(W, H);
      var px = img.data, mask = hl.mask, cls = hl.cls;
      // Row 0 of the block is the BOTTOM of the map; row 0 of an image is its top.
      for (var r = 0; r < H; r++) {
        var src = r * W, dst = (H - 1 - r) * W * 4;
        for (var c = 0; c < W; c++, dst += 4) {
          if (mask[src + c] === cls) { px[dst] = 255; px[dst + 1] = 255; px[dst + 2] = 255; px[dst + 3] = 128; }
        }
      }
      octx.putImageData(img, 0, 0);
      featureHighlightImage = { mask: mask, cls: cls, canvas: off };
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(featureHighlightImage.canvas, 0, 0, cw, ch);
  }

  function syncFeatureOverlayCanvas() {
    if (!featureOverlay && !featurePinned && !featureHighlight) {
      if (featureOverlayCanvas) {
        featureOverlayCanvas.parentNode.removeChild(featureOverlayCanvas);
        featureOverlayCanvas = null;
      }
      featureHighlightImage = null;
      featurePinnedCss = null;
      return;
    }
    ensureFeatureOverlayCanvas();
    drawFeatureOverlay();
  }

  function setFeatureOverlay(data) {
    featureOverlay = data || null;
    syncFeatureOverlayCanvas();
  }

  function setFeatureHighlight(data) {
    featureHighlight = data || null;
    syncFeatureOverlayCanvas();
  }

  // Pins a path in block coordinates, converted to world once here: the block's mapping is only right for the canvas it was measured on.
  function setPinnedOverlay(data) {
    featurePinned = null;
    featurePinnedCss = null;
    if (data && data.path && data.path.length >= 4 && data.width > 0 && data.height > 0) {
      var grid = { width: data.width, height: data.height }, path = data.path;
      var world = new Float64Array(path.length * 2);
      for (var i = 0, j = 0; i < path.length; i += 2, j += 4) {
        var w = sampleCoordToWorld(grid, path[i], path[i + 1]);
        world[j] = w.x; world[j + 1] = w.y; world[j + 2] = w.xLo || 0; world[j + 3] = w.yLo || 0;
      }
      featurePinned = { world: world };
    }
    syncFeatureOverlayCanvas();
  }

  var PINNED_HIT_PX = 10;
  function featurePinnedHit(clientX, clientY) {
    var pts = featurePinnedCss;
    if (!featurePinned || !pts || pts.length < 4) return false;
    var rect = canvasArea.getBoundingClientRect();
    var x = clientX - rect.left, y = clientY - rect.top;
    var limit = PINNED_HIT_PX * PINNED_HIT_PX;
    var px = pts[0], py = pts[1];
    for (var i = 2; i < pts.length; i += 2) {
      var qx = pts[i], qy = pts[i + 1];
      var dx = qx - px, dy = qy - py, len2 = dx * dx + dy * dy;
      var u = len2 > 0 ? Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / len2)) : 0;
      var ex = px + u * dx - x, ey = py + u * dy - y;
      if (ex * ex + ey * ey <= limit) return true;
      px = qx; py = qy;
    }
    return false;
  }

  if (statsPanelBodyEl && statsSampleSlider && global.FractalStatsPanel && global.FractalStats) {
    statsPanel = FractalStatsPanel.create({
      body: statsPanelBodyEl,
      host: {
        valueForT: statsValueForT,
        formatValue: statsFormatValue,
        // hoverOutputColorFinal is an exact copy of the shader's colorMap, so the swatch is the on-screen
        // color. Bounce Count's t can exceed 1 (its divisor comes from a coarser sample), so clamp.
        colorForT: function (t) { return hoverOutputColorFinal(Math.min(1, Math.max(0, t))); },
        labelForT: function (t) { return statsFormatValue(statsValueForT(t)); },
        worldAt: function (col, row) {
          return sampleCoordToWorld({ width: statsLastWidth, height: statsLastHeight }, col, row);
        },
        setFeatureOverlay: setFeatureOverlay,
        setFeatureHighlight: setFeatureHighlight,
        setPinnedOverlay: setPinnedOverlay,
      },
      onSectionChange: function () {
        if (!statsWantsWork()) return;
        if (statsResultIsCurrent && !statsPanel.needsMeasurement()) {
          if (!statsRun) statsPanel.setStatus(statsLastStatus);
          return;
        }
        // A run in flight that doesn't cover the new section never will (groups are fixed at job build): restart.
        if (statsRun) {
          if (statsRunCoversEnabled()) return;
          abandonStatsRun();
        }
        scheduleStatsRun();
      },
    });

    // ---- The sampling slider, under Settings > Performance > Advanced ----
    statsSampleSlider.min = "0";
    statsSampleSlider.max = String(STATS_SAMPLE_FRACTIONS.length - 1);
    statsSampleSlider.value = String(statsSampleStop);
    updateStatsSampleReadout();
    // Dragging only re-labels; the measurement restarts on release.
    statsSampleSlider.addEventListener("input", function () {
      statsSampleStop = clamp(Number(statsSampleSlider.value) | 0, 0, STATS_SAMPLE_FRACTIONS.length - 1);
      updateStatsSampleReadout();
    });
    statsSampleSlider.addEventListener("change", function () {
      statsSampleStop = clamp(Number(statsSampleSlider.value) | 0, 0, STATS_SAMPLE_FRACTIONS.length - 1);
      updateStatsSampleReadout();
      statsResultIsCurrent = false;
      abandonStatsRun();
      if (statsHasResult) statsPanel.markStale();
      scheduleStatsRun();
    });

    var statsRelayoutTimer = null;
    window.addEventListener("resize", function () {
      if (!statsOpen) return;
      if (statsRelayoutTimer) clearTimeout(statsRelayoutTimer);
      statsRelayoutTimer = setTimeout(function () {
        statsRelayoutTimer = null;
        statsPanel.relayout();
      }, 150);
    });
  }

  function setStatsPanelOpen(open) {
    if (!statsPanel) return;
    statsOpen = open;
    if (!open) { abandonStatsRun(); return; }
    statsPanel.relayout();
    if (statsResultIsCurrent && !statsPanel.needsMeasurement()) {
      statsPanel.setStatus(statsLastStatus);
    } else {
      scheduleStatsRun();
    }
  }

  // Drag #panel-resizer to resize the menu column; #canvas-area's ResizeObserver re-renders the grid.
  var PANEL_MIN_WIDTH = 220;
  var PANEL_MAX_WIDTH_FRACTION = 0.75;
  (function setUpPanelResize() {
    var dragStartX = 0;
    var dragStartWidth = 0;

    function onMove(e) {
      var maxWidth = window.innerWidth * PANEL_MAX_WIDTH_FRACTION;
      var width = clamp(dragStartWidth + (e.clientX - dragStartX), PANEL_MIN_WIDTH, maxWidth);
      document.documentElement.style.setProperty("--panel-width", width + "px");
      AppTips.follow(); // the anchor fires no event when the panel resizes around it
    }
    function onUp() {
      panelResizer.classList.remove("dragging");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    }
    panelResizer.addEventListener("mousedown", function (e) {
      dragStartX = e.clientX;
      // The column, not the stack: the stack's box includes shadow-room padding.
      dragStartWidth = menuColumn.getBoundingClientRect().width;
      panelResizer.classList.add("dragging");
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      e.preventDefault();
    });
  })();

  // ---- Playback: the grid's own timeline ----
  //
  // Every pixel's simulation state lives in float textures between frames
  // (playbackStateVariables): a step pass adds steps into a ping-pong pair, a
  // color pass paints it. Runs on a sub-lattice (playbackStride); pausing hands
  // the image to the ladder (seedLadderFromPlayback). State belongs to the view:
  // a pan/zoom/resize drops it and, after PLAYBACK_SETTLE_MS, it rebuilds
  // ("catching up"); going backward is a rebuild from step 0.

  // 1x is real time: one step per FIXED_DT.
  var PLAYBACK_STEPS_PER_SECOND = 1 / PhysicsGPU.FIXED_DT;
  // Any shorter and a slow drag restarts the rebuild on every mousemove.
  var PLAYBACK_SETTLE_MS = 250;
  // Both state copies together; playback coarsens its lattice until they fit.
  // Kept well short of what the GPU process will allocate: exhausting it crashes the browser.
  function playbackStateMaxBytes() { return perf.playbackMB * 1024 * 1024; }
  var BYTES_PER_STATE_TEXEL = 16; // RGBA32F, one layer
  // Most wall-clock time the clock owes steps for: a hitch costs playback, not a burst of catch-up.
  var PLAYBACK_MAX_CARRY_SECONDS = 0.25;
  // In pixel-steps, not shared with the ladder's (a different cost unit).
  var playbackBudget = makeWorkBudget(8000000, 20000, 4000000000, 0.5);
  var MAX_STATE_ATTACHMENTS = Math.min(gl.getParameter(gl.MAX_DRAW_BUFFERS), gl.getParameter(gl.MAX_COLOR_ATTACHMENTS));

  // Programs per precision, built on the first Play that needs them (null: couldn't build).
  var playbackGpu = {
    programs: {},
    textures: [null, null],
    current: 0, // which of the two holds the complete state
    fbo: null,
    width: 0,
    height: 0,
    layers: 0,
    viewKey: null,
  };

  function indentLines(lines, by) {
    return lines.map(function (l) { return by + l; });
  }

  // The step pass: advance each pixel by u_steps from u_state (or its starting state when u_init).
  function buildPlaybackStepShader(pieces, vars, layersPerGroup) {
    var loop = pieces.stepLoop({
      bound: "u_steps",
      stepIndex: "float(u_baseStep + i)",
      budget: "float(u_baseStep + u_steps)",
    });
    var carriesLifespan = vars.some(function (v) { return v.name === "lifespanValue"; });
    return PhysicsGPU.pruneUnusedGLSL([
      "#version 300 es",
      "precision highp float;",
      "precision highp sampler2DArray;",
      "uniform vec2 u_resolution;",
      "uniform float u_gridStride;",
      "uniform vec2 u_gridOrigin;",
    ].concat(PhysicsDF.wordUniformDecls("u_center"), [
      "uniform float u_scale;",
      "uniform sampler2DArray u_state;",
      "uniform bool u_init;",
      "uniform int u_baseStep;",
      "uniform int u_steps;",
      "uniform int u_group;",
      // Lattice tile the state holds, and stencil texels per pixel (stateWorldCoordLines); playback: (0, 0), 1.
      "uniform vec2 u_tileOrigin;",
      "uniform int u_stencil;",
      // The center, then the grid program's own STENCIL[] in its order.
      "const vec2 STATE_STENCIL[5] = vec2[5](vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0));",
    ]).concat(
      PhysicsGridCodegen.generatePlaybackStateOutputsGLSL(layersPerGroup),
      [""], pieces.libraryLines, [""], pieces.constantLines,
      ["", pieces.stepOnceSource, "", "void main() {"],
      pieces.stateWorldCoordLines,
      pieces.physicsDeclarationLines,
      loop.declarations,
      ["  if (!u_init) {"],
      indentLines(PhysicsGridCodegen.generatePlaybackStateLoadGLSL(vars, "u_state", "ivec2(gl_FragCoord.xy)"), "    "),
      // What the state deliberately leaves out: see loopStateVariables.
      indentLines(pieces.loopStateRestoreLines, "    "),
      // A still-running pixel's saved lifespan is the save's step count; add this draw's steps.
      carriesLifespan ? ["    if (!wrapStopped) lifespanValue = float(u_baseStep + u_steps);"] : [],
      ["  }"],
      loop.loop,
      indentLines(PhysicsGridCodegen.generatePlaybackStateStoreGLSL(vars, "u_group", layersPerGroup), "  "),
      ["}"]
    ).join("\n"));
  }

  // The color pass: each texel's Output value from its saved state, through
  // exactly the grid program's own t and color code.
  function buildPlaybackColorShader(pieces, vars) {
    var outScalar = pieces.outScalar;
    var carriesLifespan = vars.some(function (v) { return v.name === "lifespanValue"; });
    return PhysicsGPU.pruneUnusedGLSL([
      "#version 300 es",
      "precision highp float;",
      "precision highp sampler2DArray;",
      "uniform sampler2DArray u_state;",
      "uniform ivec2 u_stateSize;",
      "uniform int u_stateSteps;",
      "uniform float u_gridStride;",
      "uniform bool u_colorZoom;",
      "uniform bool u_lowSaturation;",
      "uniform int u_colorBlind;",
      "uniform float u_fadeAt;",
      "uniform int u_durationSteps;",
      "uniform float u_bounceMax;",
      "uniform int u_displayMode;",
      // Where texel (0, 0) lands in the TARGET, and state texels per target pixel; playback: (0, 0), 1.
      "uniform ivec2 u_targetOrigin;",
      "uniform int u_stencil;",
      // 0 color, 1 raw t, 2 the raw Output value.
      "uniform int u_sampleField;",
      "out vec4 fragColor;",
      "",
    ].concat(
      pieces.libraryLines, [""], pieces.colorLibraryLines, pieces.constantLines,
      ["", outScalar + " outputAt(ivec2 texel) {"],
      carriesLifespan ? [] : ["  float lifespanValue = float(u_stateSteps);"],
      indentLines(PhysicsGridCodegen.generatePlaybackStateDeclarationsGLSL(vars), "  "),
      indentLines(PhysicsGridCodegen.generatePlaybackStateLoadGLSL(vars, "u_state", "texel"), "  "),
      [
        "  " + outScalar + " outputValue = " + pieces.outZero + ";",
        pieces.outputLines.join("\n"),
        "  return outputValue;",
        "}",
        "",
      ],
      pieces.deltaTLines,
      pieces.hasGoal ? ["float goalNextAt(ivec2 texel) {"].concat(
        indentLines(PhysicsGridCodegen.generatePlaybackStateDeclarationsGLSL(vars), "  "),
        indentLines(PhysicsGridCodegen.generatePlaybackStateLoadGLSL(vars, "u_state", "texel"), "  "),
        ["  return goalNext;", "}", ""]) : [],
      [
        "const ivec2 PLAYBACK_STENCIL[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));",
        "",
        // Derived modes from neighboring TEXELS' saved values (re-simulating a
        // stencil is the cost playback exists to avoid). Neighbors are u_gridStride
        // full-res pixels apart, so differences are rescaled to per full-res pixel.
        "vec3 shadePlaybackDerived(ivec2 texel, " + outScalar + " outputValue, float t) {",
        "  float d[4];",
        "  for (int k = 0; k < 4; k++) {",
        "    ivec2 q = clamp(texel + PLAYBACK_STENCIL[k], ivec2(0), u_stateSize - 1);",
        "    d[k] = deltaT(outputValue, outputAt(q)) / u_gridStride;",
        "  }",
        "  if (u_displayMode == MODE_LAPLACIAN) return laplacianColor((d[0] + d[1] + d[2] + d[3]) / u_gridStride);",
        "  vec2 g = vec2(d[0] - d[1], d[2] - d[3]) * 0.5;",
        "  if (u_displayMode == MODE_CONTOURS) return contourColor(t, g);",
        "  return gradientColor(g);",
        "}",
        "",
        // From a pixel's OWN five-point stencil (u_stencil == 5, texels +1..4 in STENCIL order): shadeDerived() exactly.
        "vec3 shadeStencilDerived(ivec2 texel, " + outScalar + " outputValue, float t) {",
        "  float d[4];",
        "  for (int k = 0; k < 4; k++) d[k] = deltaT(outputValue, outputAt(texel + ivec2(k + 1, 0)));",
        "  if (u_displayMode == MODE_LAPLACIAN) return laplacianColor(d[0] + d[1] + d[2] + d[3]);",
        "  vec2 g = vec2(d[0] - d[1], d[2] - d[3]) * 0.5;",
        "  if (u_displayMode == MODE_CONTOURS) return contourColor(t, g);",
        "  return gradientColor(g);",
        "}",
        "",
      ],
      pieces.ftleLines,
      ["FtleMotion motionAt(ivec2 texel) {"],
      indentLines(PhysicsGridCodegen.generatePlaybackStateDeclarationsGLSL(vars), "  "),
      indentLines(PhysicsGridCodegen.generatePlaybackStateLoadGLSL(vars, "u_state", "texel"), "  "),
      [
        "  return " + pieces.ftleCapture + ";",
        "}",
        "",
        "vec3 shadeStencilFTLE(ivec2 texel) {",
        "  float c1[FTLE_K], c2[FTLE_K];",
        "  ftleDelta(motionAt(texel + ivec2(1, 0)), motionAt(texel + ivec2(2, 0)), c1);",
        "  ftleDelta(motionAt(texel + ivec2(3, 0)), motionAt(texel + ivec2(4, 0)), c2);",
        "  return ftleColor(ftleT(c1, c2, 1.0));",
        "}",
        "",
        // Neighboring texels are u_gridStride full-res pixels apart.
        "vec3 shadePlaybackFTLE(ivec2 texel) {",
        "  ivec2 hi = u_stateSize - 1;",
        "  float c1[FTLE_K], c2[FTLE_K];",
        "  ftleDelta(motionAt(clamp(texel + ivec2(1, 0), ivec2(0), hi)), motionAt(clamp(texel - ivec2(1, 0), ivec2(0), hi)), c1);",
        "  ftleDelta(motionAt(clamp(texel + ivec2(0, 1), ivec2(0), hi)), motionAt(clamp(texel - ivec2(0, 1), ivec2(0), hi)), c2);",
        "  return ftleColor(ftleT(c1, c2, u_gridStride));",
        "}",
        "",
        "void main() {",
        "  ivec2 targetPixel = ivec2(gl_FragCoord.xy) - u_targetOrigin;",
        "  ivec2 texel = ivec2(targetPixel.x * u_stencil, targetPixel.y);",
        "  " + outScalar + " outputValue = outputAt(texel);",
        "  if (u_sampleField == 2) { fragColor = " + pieces.rawColor + "; return; }",
        pieces.tLine,
        pieces.hasGoal ? "  if (goalNextAt(texel) >= GOAL_LENGTH) t = -1.0;" : "",
        "  if (u_sampleField == 1) { fragColor = vec4(t, 0.0, 0.0, 1.0); return; }",
        pieces.hasGoal ? "  if (t < 0.0) { fragColor = vec4(0.0); return; }" : "",
        "  if (u_displayMode == MODE_FTLE) {",
        "    fragColor = vec4(u_stencil == 5 ? shadeStencilFTLE(texel) : shadePlaybackFTLE(texel), 1.0);",
        "    return;",
        "  }",
        "  if (u_displayMode != MODE_STANDARD) {",
        "    fragColor = vec4(u_stencil == 5 ? shadeStencilDerived(texel, outputValue, t)",
        "                                    : shadePlaybackDerived(texel, outputValue, t), 1.0);",
        "    return;",
        "  }",
        "  fragColor = vec4(colorMap(t), 1.0);",
        "}",
      ]
    ).join("\n"));
  }

  var PLAYBACK_STEP_UNIFORMS = ["resolution", "gridStride", "gridOrigin", "centerHi", "centerLo", "centerLo2", "centerLo3", "scale", "state", "init", "baseStep", "steps", "group", "tileOrigin", "stencil", "substepFloor", "substepN", "substepScale"];
  var PLAYBACK_COLOR_UNIFORMS = ["state", "stateSize", "stateSteps", "gridStride", "colorZoom", "lowSaturation", "colorBlind", "fadeAt", "durationSteps", "bounceMax", "displayMode", "targetOrigin", "stencil", "sampleField", "ftleInit", "ftleRange"];

  function finishedPlaybackProgram(build, uniformNames) {
    var prog = build.program;
    var uniforms = {};
    uniformNames.forEach(function (name) { uniforms[name] = gl.getUniformLocation(prog, "u_" + name); });
    frictionLocations(prog, uniforms);
    return { program: prog, posLoc: gl.getAttribLocation(prog, "a_position"), uniforms: uniforms };
  }

  // Bodies whose angle nothing reads: circles on no hinge or spring, unless the Output is their angle.
  // Left out of the carried state; three free circles at df then fit one group of draws instead of two.
  function angleFreeBodies(s) {
    var outBodies = PhysicsEngine.outputBodyIndices(s.output);
    var outReadsAngle = s.output.property === "angle" || s.output.property === "totalRotation";
    var linked = {};
    (s.hinges || []).concat(PhysicsEngine.sceneSprings(s)).forEach(function (link) {
      if (link.bodyA !== null) linked[link.bodyA] = true;
      linked[link.bodyB] = true;
    });
    var free = [];
    s.bodies.forEach(function (b, i) {
      if (b.type === "circle" && !linked[i] && !(outReadsAngle && outBodies.indexOf(i) !== -1)) free.push(i);
    });
    return free;
  }

  // Both playback programs for one precision as a build in flight (startProgramBuild); df compiles too slowly to block.
  function startPlaybackBuild(precision) {
    var pieces = compileScenePieces(scene, precision);
    var vars = PhysicsGridCodegen.playbackStateVariables(pieces.initial, pieces.outputBodyIndices, angleFreeBodies(scene))
      .concat(pieces.loopStateVariables);
    var layers = PhysicsGridCodegen.playbackStateLayerCount(vars);
    return {
      status: "building",
      precision: precision,
      programs: null,
      layers: layers,
      groups: Math.ceil(layers / MAX_STATE_ATTACHMENTS),
      stepBuild: startProgramBuild(buildPlaybackStepShader(pieces, vars, MAX_STATE_ATTACHMENTS), precision + " step program", precision),
      colorBuild: startProgramBuild(buildPlaybackColorShader(pieces, vars), precision + " color program", precision),
    };
  }

  function pumpPlaybackBuild(entry, wait) {
    if (entry.status !== "building") return;
    var stepFormats = [{ format: gl.RGBA32F, count: Math.min(entry.layers, MAX_STATE_ATTACHMENTS) }];
    var lastGroup = entry.layers - (entry.groups - 1) * MAX_STATE_ATTACHMENTS;
    if (entry.groups > 1 && lastGroup !== MAX_STATE_ATTACHMENTS) stepFormats.push({ format: gl.RGBA32F, count: lastGroup });
    var colorFormats = [gl.RGBA8, gl.RGBA32F];
    if (antialiasSupported()) colorFormats.push({ format: gl.RGBA16F, blend: true });
    var a = pumpProgramBuild(entry.stepBuild, stepFormats, wait);
    var b = pumpProgramBuild(entry.colorBuild, colorFormats, wait);
    if (a === "failed" || b === "failed") {
      entry.status = "failed";
      global.AppMessage.toast("Playback unavailable: " + (entry.stepBuild.error || entry.colorBuild.error));
      discardProgramBuild(entry.stepBuild);
      discardProgramBuild(entry.colorBuild);
      return;
    }
    if (a === "ready" && b === "ready") {
      entry.programs = {
        precision: entry.precision,
        layers: entry.layers,
        groups: entry.groups,
        step: finishedPlaybackProgram(entry.stepBuild, PLAYBACK_STEP_UNIFORMS),
        color: finishedPlaybackProgram(entry.colorBuild, PLAYBACK_COLOR_UNIFORMS),
      };
      entry.status = "ready";
    }
  }

  // The programs, or null while "failed" or still "building" (playbackPlan tells them apart).
  function playbackProgramsFor(precision) {
    var entry = playbackGpu.programs[precision];
    if (!entry) {
      try {
        entry = startPlaybackBuild(precision);
      } catch (err) {
        entry = { status: "failed", programs: null };
        global.AppMessage.toast("Playback unavailable: " + (err.message || err));
      }
      playbackGpu.programs[precision] = entry;
    }
    pumpPlaybackBuild(entry, precision === "f32");
    return entry.programs;
  }

  function playbackProgramsPending(precision) {
    var entry = playbackGpu.programs[precision];
    return !!entry && entry.status === "building";
  }

  // ---- Sliced rendering: no draw ever runs more than a slice of the steps ----
  //
  // A df step is ~60us of sequential work per pixel, so a long run can't fit
  // one draw however few pixels it covers, and on an Apple GPU with its display
  // on a fragment tile shading past ~30-45ms is killed SILENTLY (no error, no
  // lost context, pixels never written; after a few the OS ignores the page's
  // GPU work until reload). So above float32 the grid is drawn with playback's
  // step + color programs, a tile at a time, a slice of steps per draw; ladder,
  // antialiasing and samplers all have sliced twins here (the hover replay is
  // the exception). Derived modes carry five state texels per pixel (shadeStencilDerived).
  var MAX_TEXTURE_SIZE = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  // Most state texels per tile: two textures of this x state layers x 16 bytes, ~30MB typical.
  var SLICE_MAX_TEXELS = 131072;
  // Steps per draw are MEASURED per scene and precision (calibrateSliceSteps),
  // steered several times under the limit above: a tile shades as slowly as its
  // slowest pixel. 5ms is the Longest single GPU draw setting's safest stop and
  // is held there on an Apple GPU; elsewhere watchdogs allow seconds and a longer draw is cheaper.
  var SLICE_TARGET_BASE_MS = 5;
  gpuRendererName = (function () {
    try {
      var info = gl.getExtension("WEBGL_debug_renderer_info");
      return String((info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || "");
    } catch (err) {
      return "";
    }
  })();
  // By renderer name, or platform where the browser masks it (Safari: "Apple GPU"; an iPad says Mac).
  var drawLengthLocked = /apple|metal/i.test(gpuRendererName) ||
    /Mac|iPhone|iPad|iPod/.test((global.navigator && (global.navigator.platform || global.navigator.userAgent)) || "");
  function sliceTargetMs() {
    return drawLengthLocked ? SLICE_TARGET_BASE_MS : Math.max(SLICE_TARGET_BASE_MS, perf.drawMs || SLICE_TARGET_BASE_MS);
  }
  var SLICE_STEPS_MIN = 1;
  // At the base draw length; a longer draw may run proportionally more.
  var SLICE_STEPS_BASE_MAX = 256;
  function sliceStepsMax() { return Math.round(SLICE_STEPS_BASE_MAX * sliceTargetMs() / SLICE_TARGET_BASE_MS); }
  // A precision whose SINGLE step takes longer than this can't be drawn at all: off the ladder.
  function sliceSingleStepLimitMs() { return 3 * sliceTargetMs(); }
  // Calibration stops doubling once a slice runs this long: clear of the ~1ms round-trip cost.
  var SLICE_CALIBRATION_STOP_MS = 3;
  // A readback also waits for whatever else the GPU process is busy with (builds, other tabs), so a
  // calibration only trusts a reading taken while a bare readback was this quick.
  var CALIBRATION_IDLE_MS = 2;
  // No timed draw goes past this, however slow the readback.
  var CALIBRATION_MAX_MS = 8;
  // An untrusted reading is used conservatively and taken again this much later, then 4x as long each time.
  var CALIBRATION_RETRY_MS = 400;
  var CALIBRATION_RETRIES = 2;
  var calibrationRetries = {};
  var f32SliceStepMs = null;

  // Times run(k) (a draw of k steps plus a readback) for k = 1, 2, 4... up to kMax, judging each by its time
  // above a bare readback; each timed draw is at most double one seen to be short. Times are per draw.
  // ---- Adaptive Substeps: how many a step may take ----
  // A step can cost up to N substeps' worth and a draw holds at least one step, so the scene's N is only used
  // where a single step at N fits a safe draw; otherwise the most that fits, per precision, until the scene or N changes.
  // The most substeps a step takes at `precision`: 0 when the programs have none, 1 for plain steps.
  function substepN(precision) {
    if (!PhysicsEngine.adaptiveSubstepsOn(scene)) return 0;
    return Math.min(PhysicsEngine.substepsOf(scene), substepCaps[precision] || Infinity);
  }
  function setSubstepUniforms(u, precision) {
    if (!u.substepN) return;
    var n = substepTrial || substepN(precision);
    gl.uniform1i(u.substepN, n);
    gl.uniform1f(u.substepScale, PhysicsGPU.substepScale(n));
    gl.uniform1i(u.substepFloor, substepFloor);
  }
  // Caps only come down, so two timings of one precision can't take turns undoing each other.
  function lowerSubstepCap(precision, most) {
    most = most < PhysicsEngine.SUBSTEP_NOTCHES[1] ? 1 : most;
    if (most >= substepN(precision)) return;
    substepCaps[precision] = most;
    substepCapChanged = true;
  }
  // Times one step forced to 1, 2, 4... substeps, each at most double one seen to be quick, and caps `precision`
  // at the most whose step stayed under the longest draw allowed.
  function measureSubstepCap(run, readOnly, draws, precision) {
    var wanted = substepN(precision), limit = 0.8 * sliceSingleStepLimitMs();
    if (wanted <= 1) return;
    function timed() { return run(1) / draws; }
    var most = 1, took = 0;
    try {
      substepTrial = substepFloor = 1;
      timed();
      timed();
      var idle = Math.min(readOnly(), readOnly(), readOnly()) / draws;
      for (;;) {
        substepTrial = substepFloor = most;
        took = Math.min(timed(), timed()) - idle;
        // A slow reading may be a wait behind other GPU work: the quickest of four decides.
        if (took > limit / 2) took = Math.min(took, timed() - idle, timed() - idle);
        if (most >= wanted || took > limit / 2) break;
        most = Math.min(most * 2, wanted);
      }
    } finally {
      substepTrial = substepFloor = 0;
    }
    if (took > limit && most > 1) most = Math.ceil(most / 2);
    lowerSubstepCap(precision, most);
  }
  // Between frames: a lowered cap restarts the picture and Inspect, and tells the user.
  function applySubstepCapChange() {
    if (!substepCapChanged) return;
    substepCapChanged = false;
    var precision = effectivePrecision(), most = substepN(precision), asked = PhysicsEngine.substepsOf(scene);
    if (most > 0 && most < asked && substepCapToast !== precision + most) {
      substepCapToast = precision + most;
      global.AppMessage.toast(most > 1 ? "Adaptive Substeps lowered to " + most + " here: " + asked + " is too slow for this GPU."
        : "Adaptive Substeps is off here: " + asked + " is too slow for this GPU.");
    }
    // A movie frame or an export in flight timed its precision before drawing at it.
    if (exportJob) return;
    if (stillJob) { progressive.tile = null; progressive.tileX = 0; markDirty(); return; }
    rerunSceneView(global.FractalGrid.shareState().view, "timings");
  }
  PhysicsGPU.setSubstepLimitHook(function (precision, most) { lowerSubstepCap(precision, most); });
  // An Inspect run takes the substeps the map's pixels do at its precision.
  function withMapSubsteps(compiled, precision) {
    if (compiled.substeps) compiled.substeps = substepN(precision);
    return compiled;
  }
  // For the crash guard and the Settings readout.
  function noteSubstepState() {
    var on = PhysicsEngine.adaptiveSubstepsOn(scene);
    global.AdaptiveSubsteps.busy(on && (!progressive.complete || !!stillJob || !!exportJob));
    global.AdaptiveSubsteps.limited(on ? substepN(effectivePrecision()) : null);
  }

  // Timed runs take every step at the most substeps, the cost a close pass reaches.
  function calibrateRun(run, readOnly, kMax, draws, precision) {
    measureSubstepCap(run, readOnly, draws, precision);
    substepFloor = substepN(precision);
    try { return calibrateRunAt(run, readOnly, kMax, draws); } finally { substepFloor = 0; }
  }
  function calibrateRunAt(run, readOnly, kMax, draws) {
    run(1);
    run(1);
    var idleRaw = Math.min(readOnly(), readOnly(), readOnly());
    var idle = idleRaw / draws;
    function timed(k) {
      var t = Math.min(run(k), run(k));
      // The reading that ends the doubling decides the result: three more, keeping the quickest.
      if (t / draws - idle >= SLICE_CALIBRATION_STOP_MS) t = Math.min(t, run(k), run(k), run(k));
      return t / draws;
    }
    var k = 1, took = timed(1), lastK = 0, before = 0;
    while (k < kMax && took - idle < SLICE_CALIBRATION_STOP_MS && took < CALIBRATION_MAX_MS) {
      lastK = k;
      before = took;
      k = Math.min(k * 2, kMax);
      took = timed(k);
    }
    var ranMs = Math.max(0, took - idle);
    // The step's cost is the slope between the last two timings; the fixed part (round trip, load/store) isn't per step.
    // Doubled all the way to kMax, the whole run was timed: never less than that.
    var perStep = lastK > 0 ? Math.max((took - before) / (k - lastK), ranMs / k / (k >= kMax ? 1 : 8)) : ranMs / k;
    // One step past the stop says nothing of how the time scales with steps: the GPU may be busy elsewhere.
    var trusted = Math.max(idleRaw, Math.min(readOnly(), readOnly())) <= CALIBRATION_IDLE_MS && lastK > 0 &&
      (ranMs >= SLICE_CALIBRATION_STOP_MS / 2 || k >= kMax);
    // Untrusted: all the draw took, round trip included, counts as steps.
    if (!trusted) perStep = Math.max(perStep, took / k);
    return { perStep: Math.max(perStep, 1e-6), took: took, k: k, ranMs: ranMs, trusted: trusted };
  }
  function noteCalibration(key, trusted) {
    var retry = calibrationRetries[key];
    if (trusted || (retry && retry.left <= 0)) { delete calibrationRetries[key]; return; }
    calibrationRetries[key] = {
      at: performance.now(),
      left: retry ? retry.left - 1 : CALIBRATION_RETRIES,
      wait: retry ? retry.wait * 4 : CALIBRATION_RETRY_MS,
    };
  }
  // Called between frames: a changed float32 decision restarts the run, a new slice length needn't.
  function retryCalibrations(now) {
    // A trusted timing of float32's sliced programs that says a whole run fits one draw outranks the reading that sent it there.
    if (f32SliceStepMs !== null) {
      var variant = wantedVariant();
      if (effectivePrecision() === "f32" && f32NeedsSlicing() && f32SliceStepMs * simulationSteps < f32SingleDrawLimitMs() / 2) {
        f32StepMs[variant] = f32SliceStepMs;
        delete calibrationRetries["f32:" + variant];
        if (!progressive.complete) markDirty();
      }
      f32SliceStepMs = null;
    }
    Object.keys(calibrationRetries).forEach(function (key) {
      var retry = calibrationRetries[key];
      if (now - retry.at < retry.wait) return;
      var parts = key.split(":");
      if (parts[0] === "f32") {
        if (parts[1] !== wantedVariant() || effectivePrecision() !== "f32") { delete calibrationRetries[key]; return; }
        var slicedBefore = f32NeedsSlicing();
        f32StepMs[parts[1]] = measureF32StepMs(key);
        if (f32NeedsSlicing() !== slicedBefore && !progressive.complete) markDirty();
        return;
      }
      var entry = playbackGpu.programs[parts[1]];
      if (!entry || entry.status !== "ready") { delete calibrationRetries[key]; return; }
      calibrateSliceSteps(parts[1], entry.programs);
      if (sliceTooHeavy[parts[1]]) { updatePrecisionReadout(); markDirty(); }
    });
  }
  // A slice costs at least what its steps cost ONE pixel, so small tiles leave the GPU idle.
  // Tiles are at least this big where the level has that much left (steps per slice brought down to fit)...
  var SLICE_SATURATE_TEXELS = 32768;
  // ...the ladder starts no coarser than this many samples, sliced or not: a draw costs at least one pixel's
  // whole run, and the first frame would otherwise draw a dozen tiny levels only the last of which is shown...
  var FIRST_LEVEL_SAMPLES = 4096;
  // ...and a frame stops issuing slices once their runs add up to this share of
  // its target length: the pixel budget thinks a tiny tile's slice is free; the GPU doesn't.
  var SLICE_FRAME_SHARE = 0.75;
  var sliceFrameMs = 0;
  var sliceFrameDraws = null;
  function sliceFrameCapMs() { return frameTargetMs(performance.now()) * SLICE_FRAME_SHARE; }
  // Raises steps per slice once frames of full-length slices show the GPU timing them well short of the
  // target: a calibration taken while the GPU was busy elsewhere would otherwise hold for the scene.
  var SLICE_RAISE_SHARE = 0.4;
  var SLICE_RAISE_FRAMES = 3;
  var sliceRoomyFrames = 0;
  function noteSliceGpuTime(slice, drawMs) {
    var precision = slice.precision;
    // Adaptive Substeps: a quick draw only means no close pass yet, so the calibrated length stands.
    var roomy = !PhysicsEngine.adaptiveSubstepsOn(scene) &&
      sliceSteps[precision] === slice.steps && slice.maxK >= slice.steps && !sliceTooHeavy[precision] &&
      slice.steps < sliceStepsMax() && drawMs < SLICE_RAISE_SHARE * sliceTargetMs();
    if (!roomy) { sliceRoomyFrames = 0; return; }
    if (++sliceRoomyFrames < SLICE_RAISE_FRAMES) return;
    sliceRoomyFrames = 0;
    sliceSteps[precision] = Math.min(sliceStepsMax(), slice.steps * 2);
  }
  var SLICE_MIN_PIXEL_BUDGET = 16;

  // ---- Float32, when its whole run is too long for one draw ----
  //
  // The limit above is not about precision, so float32 is timed too, once per scene
  // and display mode; a run that won't fit comfortably in one draw is sliced as well.
  function f32SingleDrawLimitMs() { return 2.4 * sliceTargetMs(); }
  var f32StepMs = {};   // by variant; emptied with the scene (releaseAllSliceStates)
  function measureF32StepMs(retryKey) {
    var measureStartedAt = performance.now();
    var target = makeTarget(8, 8);
    var stride = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / 8));
    var texel = new Uint8Array(4);
    function read(k) {
      var startedAt = performance.now();
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.viewport(0, 0, 8, 8);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.BLEND);
      if (k > 0) drawSublattice(stride, 0, 0, k);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, texel);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return performance.now() - startedAt;
    }
    var reading = calibrateRun(read, function () { return read(0); }, Math.max(1, simulationSteps), 1, "f32");
    freeTarget(target);
    gl.viewport(0, 0, canvas.width, canvas.height);
    noteCalibration(retryKey, reading.trusted);
    perfStats.calibrationMs += performance.now() - measureStartedAt;
    return reading.perStep;
  }
  function f32NeedsSlicing() {
    if (!hasFloatColorBuffer || !accum || !accum[0]) return false;
    var variant = wantedVariant();
    if (f32StepMs[variant] === undefined) {
      if (!requestPass("f32", variant, true)) return false;
      f32StepMs[variant] = measureF32StepMs("f32:" + variant);
    }
    return f32StepMs[variant] * simulationSteps > f32SingleDrawLimitMs();
  }
  // Float32 needs the sliced programs and they are still building: the grid draws NOTHING meanwhile.
  function f32SlicedPending() {
    if (effectivePrecision() !== "f32" || !f32NeedsSlicing()) return false;
    return f32SlicedBuild().status === "building";
  }
  // The float32 sliced programs' build, started here if it hasn't been.
  function f32SlicedBuild() {
    if (!playbackGpu.programs.f32) {
      try {
        playbackGpu.programs.f32 = startPlaybackBuild("f32");
      } catch (err) {
        playbackGpu.programs.f32 = { status: "failed", programs: null };
      }
    }
    return playbackGpu.programs.f32;
  }

  // Named state-texture pairs: "ladder" (the tile in flight, lives across frames), "sampler" (measurements, start
  // and finish in one call: must not share) and "tip" (the Color Zoom tip's sample, freed when it ends).
  var sliceStates = {};

  function releaseSliceState(name) {
    var st = sliceStates[name];
    if (!st) return;
    gl.deleteFramebuffer(st.fbo);
    gl.deleteTexture(st.textures[0]);
    gl.deleteTexture(st.textures[1]);
    delete sliceStates[name];
  }
  function releaseAllSliceStates() {
    Object.keys(sliceStates).forEach(releaseSliceState);
    progressive.tile = null;
    progressive.tileX = 0;
    sliceSteps = {};
    sliceCalibrated = {};
    sliceTooHeavy = {};
    f32StepMs = {};
    calibrationRetries = {};
    substepCaps = {};
  }

  // Grow-only: reallocating two float array textures per size change costs more than the tile.
  function ensureSliceState(name, w, h, layers) {
    var st = sliceStates[name];
    if (st && st.w >= w && st.h >= h && st.layers === layers) return st;
    var newW = Math.max(w, st && st.layers === layers ? st.w : 0);
    var newH = Math.max(h, st && st.layers === layers ? st.h : 0);
    releaseSliceState(name);
    var textures = [];
    for (var i = 0; i < 2; i++) {
      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA32F, newW, newH, layers);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      textures.push(tex);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    st = { textures: textures, fbo: gl.createFramebuffer(), w: newW, h: newH, layers: layers, current: 0 };
    sliceStates[name] = st;
    return st;
  }

  // A tile of a lattice: cols x rows pixels at (tileX, tileY), stencil texels per pixel; the rest of spec is the pixel -> world mapping.
  function beginSliceJob(stateName, programs, spec) {
    var st = ensureSliceState(stateName, spec.cols * spec.stencil, spec.rows, programs.layers);
    return { state: st, programs: programs, spec: spec, done: 0, started: false };
  }

  // One step draw: up to `steps` more (the first also builds the starting state).
  // Returns steps run. `maxDraws` spreads a multi-group state over calls: a slice
  // left part-way returns 0 and resumes at its next group; state swaps after the last.
  function advanceSliceJob(job, steps, maxDraws) {
    var spec = job.spec, st = job.state, prog = job.programs.step, u = prog.uniforms;
    var resuming = job.nextGroup > 0;
    var k = resuming ? job.sliceSteps : Math.max(0, Math.min(steps, spec.totalSteps - job.done));
    if (k === 0 && job.started) return 0;
    noteGpuActivity("slice draw " + k + " steps, " + spec.cols + "\u00d7" + spec.rows + " tile, " + job.programs.groups + " group(s)");
    var target = st.textures[1 - st.current];
    gl.useProgram(prog.program);
    bindQuad(prog.posLoc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, st.textures[st.current]);
    gl.uniform1i(u.state, 0);
    gl.uniform2f(u.resolution, spec.resW, spec.resH);
    gl.uniform1f(u.gridStride, spec.stride);
    gl.uniform2f(u.gridOrigin, spec.originX, spec.originY);
    setCenterUniforms(u);
    setFrictionUniforms(u, job.programs.precision);
    gl.uniform1f(u.scale, view.scale);
    gl.uniform1i(u.init, job.started ? 0 : 1);
    gl.uniform1i(u.baseStep, job.done);
    gl.uniform1i(u.steps, k);
    setSubstepUniforms(u, job.programs.precision);
    gl.uniform2f(u.tileOrigin, spec.tileX, spec.tileY);
    gl.uniform1i(u.stencil, spec.stencil);
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.fbo);
    // The viewport IS the tile: texel (0, 0) is the tile's first point.
    gl.viewport(0, 0, spec.cols * spec.stencil, spec.rows);
    gl.disable(gl.SCISSOR_TEST);
    var layers = job.programs.layers;
    var firstGroup = resuming ? job.nextGroup : 0;
    var lastGroup = Math.min(job.programs.groups, firstGroup + (maxDraws > 0 ? maxDraws : job.programs.groups));
    for (var g = firstGroup; g < lastGroup; g++) {
      var buffers = [];
      for (var a = 0; a < MAX_STATE_ATTACHMENTS; a++) {
        var layer = g * MAX_STATE_ATTACHMENTS + a;
        var used = layer < layers;
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + a, used ? target : null, 0, used ? layer : 0);
        buffers.push(used ? gl.COLOR_ATTACHMENT0 + a : gl.NONE);
      }
      gl.drawBuffers(buffers);
      gl.uniform1i(u.group, g);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    job.drawsIssued = lastGroup - firstGroup;
    perfStats.drawsThisFrame += job.drawsIssued;
    if (lastGroup < job.programs.groups) {
      job.nextGroup = lastGroup;
      job.sliceSteps = k;
      return 0;
    }
    job.nextGroup = 0;
    st.current = 1 - st.current;
    job.done += k;
    job.started = true;
    return k;
  }

  // The color pass into fbo at (x, y). opts.sample writes raw t, opts.raw the raw Output; opts.blend = n averages in
  // as the n-th AA sample; opts.height is the full-res height pixels are spaced by, the canvas's if left out.
  function resolveSliceJob(job, fbo, x, y, opts) {
    opts = opts || {};
    var spec = job.spec, st = job.state, prog = job.programs.color, u = prog.uniforms;
    gl.useProgram(prog.program);
    bindQuad(prog.posLoc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, st.textures[st.current]);
    gl.uniform1i(u.state, 0);
    gl.uniform2i(u.stateSize, spec.cols * spec.stencil, spec.rows);
    gl.uniform1i(u.stateSteps, spec.totalSteps);
    gl.uniform1f(u.gridStride, spec.stride);
    gl.uniform1i(u.colorZoom, colorZoomEnabled ? 1 : 0);
    gl.uniform1i(u.lowSaturation, lowSaturationEnabled ? 1 : 0);
    gl.uniform1i(u.colorBlind, ColorBlind.id());
    gl.uniform1f(u.fadeAt, PhysicsEngine.outputColorEnds(scene, spec.totalSteps).fadeAt);
    gl.uniform1i(u.durationSteps, simulationSteps);
    gl.uniform1f(u.bounceMax, opts.bounceMax === undefined ? bounceMaxValue : opts.bounceMax);
    gl.uniform1i(u.displayMode, displayMode.id);
    setFtleUniforms(u, opts.height);
    gl.uniform2i(u.targetOrigin, x, y);
    gl.uniform1i(u.stencil, spec.stencil);
    gl.uniform1i(u.sampleField, opts.raw ? 2 : opts.sample ? 1 : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(x, y, spec.cols, spec.rows);
    gl.disable(gl.SCISSOR_TEST);
    if (opts.blend) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      gl.blendColor(0, 0, 0, 1 / opts.blend);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (opts.blend) gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Steps one sliced draw may run at `precision`, by timing a small tile for
  // 1, 2, 4... steps with a readback after each; each timed slice is at most
  // double one seen to be short, so the measurement can't itself hang. Blocks the page, once per scene.
  function calibrateSliceSteps(precision, programs) {
    var CAL = 8;
    var job = beginSliceJob("calibrate", programs, {
      cols: CAL, rows: CAL, stencil: 1, tileX: 0, tileY: 0,
      stride: Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / CAL)), originX: 0, originY: 0,
      resW: canvas.width, resH: canvas.height, totalSteps: 1 << 20,
    });
    var texel = new Float32Array(4);
    function read(k) {
      var startedAt = performance.now();
      noteGpuActivity("calibrate " + precision + " " + k + " steps (blocking readback)");
      if (k > 0) advanceSliceJob(job, k);
      gl.bindFramebuffer(gl.FRAMEBUFFER, job.state.fbo);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, texel);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return performance.now() - startedAt;
    }
    var calibrationStartedAt = performance.now();
    var stepsMax = sliceStepsMax(), targetMs = sliceTargetMs();
    // Per draw: a multi-group state is one draw per group.
    var retryKey = "slice:" + precision;
    var lastTry = !!calibrationRetries[retryKey] && calibrationRetries[retryKey].left <= 0;
    var reading, heavy;
    // A step too long to draw gives up substeps, a half at a time, before it gives up the precision.
    for (;;) {
      reading = calibrateRun(read, function () { return read(0); }, stepsMax, programs.groups, precision);
      heavy = reading.k === 1 && reading.ranMs > sliceSingleStepLimitMs() && (reading.trusted || lastTry);
      if (!heavy || substepN(precision) <= 1) break;
      lowerSubstepCap(precision, Math.floor(substepN(precision) / 2));
    }
    if (heavy) {
      sliceTooHeavy[precision] = true;
      sliceSteps[precision] = SLICE_STEPS_MIN;
      delete calibrationRetries[retryKey];
    } else {
      var perStep = reading.perStep, fixed = Math.max(0, reading.took - perStep * reading.k);
      sliceSteps[precision] = clamp(Math.floor((targetMs - Math.min(fixed, targetMs / 2)) / perStep), SLICE_STEPS_MIN, stepsMax);
      perfStats.sliceStepMs = perStep;
      noteCalibration(retryKey, reading.trusted);
      if (precision === "f32" && reading.trusted) f32SliceStepMs = perStep;
    }
    perfStats.calibrationMs += performance.now() - calibrationStartedAt;
    sliceCalibrated[precision] = sliceSteps[precision];
    releaseSliceState("calibrate");
  }

  // Sliced programs to draw the GRID with, or null when the grid program should (float32, no float targets, or still building).
  function slicedProgramsForGrid() {
    var precision = effectivePrecision();
    if (!hasFloatColorBuffer) return null;
    if (precision === "f32") {
      if (!f32NeedsSlicing()) return null;
      f32SlicedBuild();
    }
    var entry = playbackGpu.programs[precision];
    if (!entry || entry.status !== "ready") return null;
    if (!sliceSteps[precision]) {
      calibrateSliceSteps(precision, entry.programs);
      // One step alone was too long: this precision is off the ladder for this scene.
      if (sliceTooHeavy[precision]) { updatePrecisionReadout(); markDirty(); return null; }
    }
    return entry.programs;
  }

  // The ladder's unit of work under slicing: one more slice of the tile in
  // flight (starting the next of `lattice` if none), plus the color pass when
  // its run finishes. Returns cost in whole simulated pixels (k of n steps =
  // k/n of the tile), never 0, which callers read as "nothing left".
  function drawSlicedTile(programs, lattice, pixelsAvailable) {
    var total = renderedSteps();
    var perDraw = sliceSteps[effectivePrecision()] || SLICE_STEPS_MIN;
    // See SLICE_FRAME_SHARE. Never before the frame's first slice; 0 means "stop here".
    if (sliceFrameMs >= sliceFrameCapMs()) return 0;
    var job = progressive.tile;
    // A slice can't be trimmed like a band: after the frame's first, the next goes only if most of it fits.
    if (sliceFrameMs > 0) {
      var nextCost = job ? job.spec.cols * job.spec.rows * Math.min(job.perDraw, total - job.done) / Math.max(total, 1)
                         : ladderBudget.budget;
      if (nextCost > pixelsAvailable * 2) return 0;
    }
    if (!job) {
      var at = locateBand(lattice.region, progressive.band), rect = at.rect;
      var stencil = displayMode.id !== 0 ? 5 : 1;
      var slices = Math.max(1, Math.ceil(total / perDraw));
      var maxPixels = Math.max(1, Math.floor(SLICE_MAX_TEXELS / stencil));
      var maxCols = Math.max(1, Math.floor(MAX_TEXTURE_SIZE / stencil));
      // Budget's worth or enough to keep the GPU busy, but never so many that a ONE-step slice overruns the frame.
      var saturate = Math.min(Math.floor(SLICE_SATURATE_TEXELS / stencil), Math.floor(ladderBudget.budget * Math.max(total, 1)));
      var pixels = clamp(Math.max(Math.floor(pixelsAvailable * slices), saturate), 64, maxPixels);
      var cols, rows;
      if (progressive.tileX === 0 && pixels >= rect.w && rect.w <= maxCols) {
        cols = rect.w;
        rows = Math.min(rect.h - at.row, Math.floor(pixels / rect.w));
      } else {
        rows = 1;
        cols = Math.min(rect.w - progressive.tileX, pixels, maxCols);
      }
      job = beginSliceJob("ladder", programs, {
        cols: cols, rows: rows, stencil: stencil, tileX: rect.x + progressive.tileX, tileY: rect.y + at.row,
        stride: lattice.stride, originX: lattice.originX, originY: lattice.originY,
        resW: canvas.width, resH: canvas.height, totalSteps: total,
      });
      job.rectWidth = rect.w;
      job.perDraw = clamp(Math.floor(ladderBudget.budget * total / Math.max(cols * rows, 1)), SLICE_STEPS_MIN, perDraw);
      progressive.tile = job;
    }
    // Calibrated count ~ sliceTargetMs() a draw; a frame issues only as many group draws as its cap allows.
    var sliceK = Math.min(job.perDraw || perDraw, perDraw);
    var drawMs = sliceTargetMs() * Math.max(job.nextGroup > 0 ? job.sliceSteps : sliceK, 1) / perDraw;
    var room = Math.max(1, Math.floor((sliceFrameCapMs() - sliceFrameMs) / drawMs));
    var ran = advanceSliceJob(job, sliceK, room);
    sliceFrameMs += drawMs * job.drawsIssued;
    var drawnK = job.nextGroup > 0 ? job.sliceSteps : ran;
    sliceFrameDraws = { precision: effectivePrecision(), steps: perDraw,
      maxK: Math.max(sliceFrameDraws ? sliceFrameDraws.maxK : 0, drawnK), draws: 0 };
    if (job.nextGroup > 0) { sliceFrameMs = Infinity; return REUSE_FREE_COST; }
    var area = job.spec.cols * job.spec.rows;
    var cost = total > 0 ? area * ran / total : area;
    if (job.done >= total) {
      resolveSliceJob(job, lattice.target.fbo, job.spec.tileX, job.spec.tileY, { blend: lattice.blend });
      if (job.spec.cols === job.rectWidth) {
        progressive.band += job.spec.rows;
      } else {
        progressive.tileX += job.spec.cols;
        if (progressive.tileX >= job.rectWidth) { progressive.tileX = 0; progressive.band += 1; }
      }
      progressive.tile = null;
    }
    return Math.max(cost, 1e-6);
  }

  // drawSampleBand's twin, in slices. Draws are only QUEUED: nothing waits until the caller reads back.
  function drawSampleBandSliced(programs, target, blockWidth, blockHeight, rowStart, rowCount, rawBounces) {
    var total = rawBounces ? simulationSteps : renderedSteps();
    var perDraw = sliceSteps[effectivePrecision()] || SLICE_STEPS_MIN;
    var maxRows = Math.max(1, Math.floor(SLICE_MAX_TEXELS / Math.max(blockWidth, 1)));
    for (var r = 0; r < rowCount; r += maxRows) {
      var rows = Math.min(maxRows, rowCount - r);
      var job = beginSliceJob("sampler", programs, {
        cols: blockWidth, rows: rows, stencil: 1, tileX: 0, tileY: rowStart + r,
        stride: 1, originX: 0, originY: 0, resW: blockWidth, resH: blockHeight, totalSteps: total,
      });
      do { advanceSliceJob(job, perDraw); } while (job.done < total);
      resolveSliceJob(job, target.fbo, 0, r, { sample: true, bounceMax: rawBounces ? 0 : bounceMaxValue });
    }
  }

  // A step can get dearer later in a run (a split wakes more bodies): a bad
  // overrun with the budget at its floor means the draw itself is too long.
  // Halve it, never raise it, but only to a quarter of the measurement: overruns also come from GC and builds.
  var sliceOverrunsInARow = 0;
  function adaptSliceSteps(tookPeriods) {
    var precision = effectivePrecision();
    if (!sliceSteps[precision] || tookPeriods <= HARD_OVERRUN_RATIO || ladderBudget.budget > ladderBudget.min * 1.5) {
      if (tookPeriods > 0) sliceOverrunsInARow = 0;
      return;
    }
    sliceOverrunsInARow += 1;
    if (sliceOverrunsInARow < 3) return;
    sliceOverrunsInARow = 0;
    var floor = Math.max(SLICE_STEPS_MIN, Math.ceil((sliceCalibrated[precision] || sliceSteps[precision]) / 4));
    sliceSteps[precision] = Math.max(floor, Math.floor(sliceSteps[precision] / 2));
  }

  function releasePlaybackPrograms() {
    Object.keys(playbackGpu.programs).forEach(function (k) {
      var entry = playbackGpu.programs[k];
      if (entry.programs) {
        gl.deleteProgram(entry.programs.step.program);
        gl.deleteProgram(entry.programs.color.program);
      } else if (entry.status === "building") {
        discardProgramBuild(entry.stepBuild);
        discardProgramBuild(entry.colorBuild);
      }
    });
    playbackGpu.programs = {};
  }

  // Frees the state the moment it stops being useful (view moved, page left, scene changed).
  function releasePlaybackTextures() {
    if (playbackGpu.fbo) gl.deleteFramebuffer(playbackGpu.fbo);
    playbackGpu.textures.forEach(function (t) { if (t) gl.deleteTexture(t); });
    playbackGpu.textures = [null, null];
    playbackGpu.fbo = null;
    playbackGpu.width = playbackGpu.height = playbackGpu.layers = 0;
    playbackGpu.viewKey = null;
    timeline.stateKey = null;
    timeline.pass = null;
    timeline.presentedKey = null;
  }

  function releaseAllPlayback() {
    stopTimelineClock();
    timeline.following = false;
    releasePlaybackTextures();
    releasePlaybackPrograms();
  }

  function playbackViewKey() {
    return [viewCenterKey(), view.scale, canvas.width, canvas.height].join(" ");
  }

  // State is worthless once the view moves: free it now rather than hold hundreds of MB.
  function releasePlaybackIfViewMoved() {
    if (playbackGpu.fbo && playbackGpu.viewKey !== playbackViewKey()) releasePlaybackTextures();
  }

  function ensurePlaybackTextures(w, h, layers) {
    if (playbackGpu.fbo && playbackGpu.width === w && playbackGpu.height === h && playbackGpu.layers === layers) return true;
    releasePlaybackTextures();
    while (gl.getError() !== gl.NO_ERROR) { /* drain */ }
    for (var i = 0; i < 2; i++) {
      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA32F, w, h, layers);
      // Float textures aren't filterable; asking makes the texture incomplete (texelFetch reads zero).
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      playbackGpu.textures[i] = tex;
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    playbackGpu.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, playbackGpu.fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, playbackGpu.textures[0], 0, 0);
    var complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete || gl.getError() !== gl.NO_ERROR) {
      releasePlaybackTextures();
      return false;
    }
    playbackGpu.width = w;
    playbackGpu.height = h;
    playbackGpu.layers = layers;
    playbackGpu.current = 0;
    playbackGpu.viewKey = playbackViewKey();
    return true;
  }

  // Playback's sub-lattice: never finer than one sample per CSS pixel or the Resolution
  // Limits setting, coarser until both state copies fit. A power of two: one of the ladder's levels.
  function playbackStride(layers) {
    var dpr = gridDpr();
    var stride = Math.max(endStride(), Math.pow(2, Math.floor(Math.log2(Math.max(1, dpr)))));
    while (stride < COARSEST_STRIDE &&
      2 * layers * BYTES_PER_STATE_TEXEL * levelWidth(stride) * levelHeight(stride) > playbackStateMaxBytes()) {
      stride *= 2;
    }
    return stride;
  }

  // What one playback frame needs, or null when playback can't run here. Allocates NO
  // state: that waits for the view to hold still (stepPlayback), or a resize reallocates every frame.
  function playbackPlan() {
    if (!hasFloatColorBuffer || !ensureTargets()) return null;
    var precision = effectivePrecision();
    var programs = playbackProgramsFor(precision);
    // Still building: "not yet", not "can't"; the ladder keeps the frame.
    if (!programs) return playbackProgramsPending(precision) ? { pending: true } : null;
    var stride = playbackStride(programs.layers);
    var w = levelWidth(stride), h = levelHeight(stride);
    return {
      programs: programs,
      stride: stride,
      w: w,
      h: h,
      key: [viewCenterKey(), view.scale, canvas.width, canvas.height, stride, precision].join(" "),
    };
  }

  function playbackLookKey(res) {
    return [res.key, timeline.stateStep, displayMode.id, colorZoomEnabled, lowSaturationEnabled, simulationSteps, bounceMaxValue].join(" ");
  }

  // Rows [band, band + rows) of one step pass into the non-current texture, one group per draw.
  function drawPlaybackBand(res, pass, rows) {
    noteGpuActivity("playback band " + rows + " rows, " + res.programs.groups + " group(s)");
    var prog = res.programs.step, u = prog.uniforms;
    var layers = res.programs.layers;
    var target = playbackGpu.textures[1 - playbackGpu.current];
    gl.useProgram(prog.program);
    bindQuad(prog.posLoc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, playbackGpu.textures[playbackGpu.current]);
    gl.uniform1i(u.state, 0);
    gl.uniform2f(u.resolution, canvas.width, canvas.height);
    gl.uniform1f(u.gridStride, res.stride);
    gl.uniform2f(u.gridOrigin, 0, 0);
    setCenterUniforms(u);
    setFrictionUniforms(u, res.programs.precision);
    gl.uniform1f(u.scale, view.scale);
    gl.uniform1i(u.init, pass.init ? 1 : 0);
    gl.uniform1i(u.baseStep, pass.from);
    gl.uniform1i(u.steps, pass.steps);
    setSubstepUniforms(u, res.programs.precision);
    gl.uniform2f(u.tileOrigin, 0, 0);
    gl.uniform1i(u.stencil, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, playbackGpu.fbo);
    gl.viewport(0, 0, res.w, res.h);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, pass.band, res.w, rows);
    for (var g = 0; g < res.programs.groups; g++) {
      var buffers = [];
      for (var k = 0; k < MAX_STATE_ATTACHMENTS; k++) {
        var layer = g * MAX_STATE_ATTACHMENTS + k;
        var used = layer < layers;
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, used ? target : null, 0, used ? layer : 0);
        buffers.push(used ? gl.COLOR_ATTACHMENT0 + k : gl.NONE);
      }
      gl.drawBuffers(buffers);
      gl.uniform1i(u.group, g);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function presentPlayback(res) {
    var prog = res.programs.color, u = prog.uniforms;
    var target = accum[accumIndex];
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, res.w, res.h);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(prog.program);
    bindQuad(prog.posLoc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, playbackGpu.textures[playbackGpu.current]);
    gl.uniform1i(u.state, 0);
    gl.uniform2i(u.stateSize, res.w, res.h);
    gl.uniform1i(u.stateSteps, timeline.stateStep);
    gl.uniform1f(u.gridStride, res.stride);
    gl.uniform1i(u.colorZoom, colorZoomEnabled ? 1 : 0);
    gl.uniform1i(u.lowSaturation, lowSaturationEnabled ? 1 : 0);
    gl.uniform1i(u.colorBlind, ColorBlind.id());
    gl.uniform1f(u.fadeAt, PhysicsEngine.outputColorEnds(scene, timeline.stateStep).fadeAt);
    gl.uniform1i(u.durationSteps, simulationSteps);
    gl.uniform1f(u.bounceMax, bounceMaxValue);
    gl.uniform1i(u.displayMode, displayMode.id);
    setFtleUniforms(u);
    gl.uniform2i(u.targetOrigin, 0, 0);
    gl.uniform1i(u.stencil, 1);
    gl.uniform1i(u.sampleField, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    presentLevel(target, res.w, res.h, res.stride);
    timeline.presentedKey = playbackLookKey(res);
    reuse.image = null;
  }

  // One frame of playback; false when not drawing this frame (paused, or view still moving): the ladder gets it.
  function stepPlayback(now) {
    timeline.drawing = false;
    if (!timeline.playing) return false;
    var dt = timeline.lastTickAt > 0 ? (now - timeline.lastTickAt) / 1000 : 0;
    timeline.lastTickAt = now;
    var res = playbackPlan();
    if (res && res.pending) {
      timeline.lastTickAt = 0;
      return false;
    }
    if (!res) {
      stopTimelineClock();
      timeline.following = false;
      markDirty();
      updateTimelineUI();
      return false;
    }
    if (res.key !== timeline.seenKey) {
      if (timeline.seenKey !== null) timeline.seenAt = now;
      timeline.seenKey = res.key;
    }
    var building = timeline.pass && timeline.pass.key === res.key;
    if (res.key !== timeline.stateKey && !building) {
      timeline.pass = null;
      timeline.carry = 0;
      if (now - timeline.seenAt < PLAYBACK_SETTLE_MS) {
        playbackBudget.lastWorkAt = 0;
        playbackBudget.lastSpent = 0;
        updateTimelineUI();
        return false;
      }
    }
    if (!ensurePlaybackTextures(res.w, res.h, res.programs.layers)) {
      global.AppMessage.toast("Playback unavailable: not enough video memory for its state");
      stopTimelineClock();
      timeline.following = false;
      markDirty();
      updateTimelineUI();
      return false;
    }

    // The ladder's timing is meaningless across playback frames; left alone it would shrink its budget to nothing.
    ladderBudget.lastWorkAt = 0;
    ladderBudget.lastSpent = 0;
    noteFrameTiming(playbackBudget, now);
    var budget = playbackBudget.budget;
    var groups = res.programs.groups;
    var following = timeline.following;
    var catchingUp = timeline.stateKey !== res.key || timeline.stateStep < timeline.step;
    if (!catchingUp && !following) {
      var rate = PLAYBACK_STEPS_PER_SECOND * playbackSpeed;
      timeline.carry = Math.min(timeline.carry + dt * rate, Math.max(1, rate * PLAYBACK_MAX_CARRY_SECONDS));
    }

    var spent = 0, advanced = false;
    while (spent < budget || spent === 0) {
      if (!timeline.pass) {
        var fresh = timeline.stateKey !== res.key;
        var have = fresh ? 0 : timeline.stateStep;
        var want = following ? Math.min(simulationSteps, timeline.followTarget)
          : (fresh || have < timeline.step) ? timeline.step
          : Math.min(simulationSteps, have + Math.floor(timeline.carry));
        if (!fresh && want <= have) break;
        if (fresh && isViewScaledOutput()) bounceMaxValue = findBounceMax();
        var affordable = Math.max(1, Math.floor((budget - spent) / (res.w * res.h * groups)));
        timeline.pass = { key: res.key, init: fresh, from: have, steps: Math.min(want - have, affordable), band: 0 };
      }
      var pass = timeline.pass;
      var rowCost = res.w * Math.max(1, pass.steps) * groups;
      var rows = Math.min(res.h - pass.band, Math.max(1, Math.floor((budget - spent) / rowCost)));
      drawPlaybackBand(res, pass, rows);
      spent += rows * rowCost;
      pass.band += rows;
      if (pass.band < res.h) continue;

      playbackGpu.current = 1 - playbackGpu.current;
      timeline.stateKey = pass.key;
      timeline.stateStep = pass.from + pass.steps;
      timeline.pass = null;
      if (following) {
        timeline.step = timeline.stateStep;
      } else if (timeline.stateStep > timeline.step) {
        timeline.carry = Math.max(0, timeline.carry - (timeline.stateStep - timeline.step));
        timeline.step = timeline.stateStep;
      }
      advanced = true;
      if (timeline.stateStep >= simulationSteps) break;
    }
    playbackBudget.lastSpent = spent;

    if (following) {
      // Best effort: show whatever step the state reached; a slow GPU trails Inspect rather than freezing.
      catchingUp = timeline.stateKey !== res.key;
      timeline.catchingUp = catchingUp;
      timeline.catchUpFraction = 0;
      timeline.stride = res.stride;
      timeline.drawing = true;
      if (!catchingUp && (advanced || timeline.presentedKey !== playbackLookKey(res))) presentPlayback(res);
      updateRenderProgressRing();
      if (!catchingUp && !timeline.followPlaying && timeline.stateStep >= timeline.followTarget) pauseTimeline();
      else updateTimelineUI();
      return true;
    }

    catchingUp = timeline.stateKey !== res.key || timeline.stateStep < timeline.step;
    timeline.catchingUp = catchingUp;
    timeline.catchUpFraction = timeline.step > 0 && timeline.stateKey === res.key ? timeline.stateStep / timeline.step : 0;
    timeline.stride = res.stride;
    timeline.drawing = true;
    if (!catchingUp && (advanced || timeline.presentedKey !== playbackLookKey(res))) presentPlayback(res);
    updateRenderProgressRing();
    if (!catchingUp && timeline.step >= simulationSteps) pauseTimeline();
    else updateTimelineUI();
    return true;
  }

  // Hands playback's last image to the ladder as a finished level, so pausing
  // sharpens what is on screen. Only when it is exactly the ladder's picture, and
  // only in Standard: derived-mode playback shading approximates the stencil and would show a seam.
  function seedLadderFromPlayback() {
    if (displayMode !== DISPLAY_MODES[0] || !timeline.presentedKey) return false;
    var res = playbackPlan();
    if (!res || res.pending || timeline.stateKey !== res.key || timeline.stateStep !== timeline.step) return false;
    if (timeline.presentedKey !== playbackLookKey(res)) return false;
    dirty = false;
    if (reuseEnabled) reuseNoteImage();
    progressive.stride = res.stride;
    progressive.accumStride = res.stride;
    progressive.sublattice = 1;
    progressive.band = 0;
    progressive.complete = false;
    progressive.aaSample = 0;
    updateInspectMarkers();
    updatePrecisionReadout();
    if (res.stride <= endStride()) {
      finishRun(0);
    } else {
      presentFrame();
      updateResolutionBoundsUI();
    }
    scheduleColorSpreadCheck();
    statsOnViewChanged();
    return true;
  }

  // Stops the clock without deciding what the grid shows next.
  function stopTimelineClock() {
    timeline.playing = false;
    timeline.drawing = false;
    timeline.catchingUp = false;
    // A pass in flight is abandoned; the current texture is still complete.
    timeline.pass = null;
    timeline.carry = 0;
    timeline.lastTickAt = 0;
    playbackBudget.lastWorkAt = 0;
    playbackBudget.lastSpent = 0;
  }

  function seedPlaybackBudget() {
    if (playbackBudget.throughput === 0 && ladderBudget.throughput > 0) {
      playbackBudget.budget = clamp(ladderBudget.throughput * Math.max(1, renderedSteps()) * displayMode.samples,
        playbackBudget.min, playbackBudget.max);
    }
  }

  function playTimeline() {
    if (timeline.playing || timeline.following || !hasFloatColorBuffer) return;
    if (timeline.step >= simulationSteps) {
      timeline.step = 0;
      timeline.stateKey = null;
    }
    seedPlaybackBudget();
    timeline.playing = true;
    timeline.carry = 0;
    timeline.lastTickAt = 0;
    timeline.seenKey = null;
    timeline.seenAt = 0;
    statsOnViewChanged();
    updateTimelineUI();
  }

  function pauseTimeline() {
    if (!timeline.playing) return;
    stopTimelineClock();
    if (!seedLadderFromPlayback()) markDirty();
    updateRenderProgressRing();
    updateTimelineUI();
  }

  // Pauses first: a user scrubbing the timeline is choosing the step.
  function seekTimeline(step) {
    step = clamp(Math.round(step), 0, simulationSteps);
    var wasPlaying = timeline.playing;
    if (wasPlaying) stopTimelineClock();
    if (step === timeline.step && !wasPlaying) return;
    // State only moves forward; a later step is still reachable from it.
    if (step < timeline.stateStep) timeline.stateKey = null;
    timeline.step = step;
    markDirty();
    updateTimelineUI();
  }

  // ---- The map in lockstep with Inspect ----
  //
  // With Map Evolution open and Playback with Inspect tab on, the map shows the step the Inspect preview shows:
  // the preview's clock is the one clock and both cards' transports drive it
  // (previewOwnsTimeline), or the map's own timeline with no preview session.
  var mapLinked = false;
  function linkMapToPreview() { mapLinked = true; }

  function unlinkMapWhereItIs() {
    if (!mapLinked) return;
    mapLinked = false;
    pauseTimeline(); // stops the follow clock and sharpens the frame it stopped on
    timeline.following = false;
    updateTimelineUI();
  }

  function mapFollowsInspect() {
    return playbackMenu.isOpen() && evolutionInspectCheckbox.checked;
  }

  function setMapFollowsInspect(on) {
    evolutionInspectCheckbox.checked = on;
    gridTimelineSection.hidden = !on;
    // Collapsed Inspect: the locked points' session is only for the map, so it comes and goes with the switch.
    if (!inspectMenu.isOpen() && inspectedGroups.length > 0) {
      if (on && !playbackHasSession) beginInspectOnlySession();
      else if (!on) showHoverEmpty();
    }
    // Off, the map shows the Simulation Duration's final step, as with the card shut.
    if (on) unlinkMapWhereItIs();
    else freezeMapAtEnd();
    followPreviewIfOn();
    updateTimelineUI();
    refreshHoverPreview();
  }
  // Following the Inspect tab with the Map Evolution card open, the map plays locked points only: a hovered
  // pixel would drive the whole map.
  function hoverPreviewSuppressed() {
    return mapFollowsInspect() && playbackMenu.isOpen();
  }
  // The hover preview comes or goes with that rule; locked points play on untouched.
  function refreshHoverPreview() {
    if (inspectedGroups.length === 0) restartCurrentPreview();
  }

  // The map jumps to the preview's step and follows it from there.
  function followPreviewIfOn() {
    if (!previewOwnsTimeline()) return;
    linkMapToPreview();
    syncMapToInspection();
  }

  // Switching Playback on presses its play button.
  function setPlaybackSwitch(on) {
    setMapFollowsInspect(on);
    if (on && !gridPlayPauseBtn.disabled && gridPlayPauseBtn.getAttribute("aria-label") === "Play") gridPlayPauseBtn.click();
  }
  evolutionInspectCheckbox.addEventListener("change", function () { setPlaybackSwitch(evolutionInspectCheckbox.checked); });

  function previewOwnsTimeline() {
    return hasFloatColorBuffer && mapFollowsInspect() && (inspectMenu.isOpen() || inspectedGroups.length > 0) && playbackHasSession
      // Mid-run on its own clock: keep controlling THAT, or Pause would leave the map running.
      && (mapLinked || !timeline.playing);
  }

  function followInspection(step, playing) {
    if (!mapFollowsInspect() || !mapLinked || !hasFloatColorBuffer) return;
    step = clamp(step, 0, simulationSteps);
    if (timeline.following && step === timeline.followTarget && playing === timeline.followPlaying) return;
    if (!timeline.following) {
      stopTimelineClock();
      timeline.following = true;
      timeline.seenKey = null;
      timeline.seenAt = 0;
      seedPlaybackBudget();
      statsOnViewChanged();
    }
    var backward = step < timeline.stateStep;
    timeline.followTarget = step;
    timeline.followPlaying = playing;
    if (playing || (!backward && timeline.playing)) {
      // Advancing, or paused just ahead of the map (reachable). Behind the state is a rebuild from 0.
      if (backward) {
        timeline.stateKey = null;
        timeline.pass = null;
      }
      timeline.playing = true;
    } else {
      // Paused where the state can't reach (a scrub): the ladder renders the step directly.
      stopTimelineClock();
      if (backward) timeline.stateKey = null;
      timeline.step = step;
      markDirty();
    }
    updateTimelineUI();
  }

  // Row 0 of the preview's log is the state after one step, so map step = playbackStep + 1.
  function syncMapToInspection() {
    if (!playbackHasSession) return;
    followInspection(Math.floor(playbackStep) + 1, playbackPlaying);
  }

  // The finished field (Simulation Duration's step): what the grid shows with Map Evolution shut.
  function freezeMapAtEnd() {
    stopTimelineClock();
    timeline.following = false;
    mapLinked = false;
    timeline.step = simulationSteps;
    if (timeline.stateStep > timeline.step) timeline.stateKey = null;
    markDirty();
    updateTimelineUI();
  }

  // Back to the map's own timeline at its end when the followed preview goes away. Never stomps a user's own run.
  function releaseMapFollow() {
    if (!timeline.following) return;
    freezeMapAtEnd();
  }

  function updateTimelineUI() {
    // Sharing Inspect's clock, this row reports and controls THAT clock (playbackPlaying).
    var linked = previewOwnsTimeline();
    var playing = linked ? playbackPlaying : timeline.playing;
    setPlayPauseIcon(gridPlayPauseBtn, playing);
    gridPlayPauseBtn.title = !linked && !hasFloatColorBuffer
      ? "Playback needs floating-point render targets, which this browser doesn't provide"
      : "";
    gridPlayPauseBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
    gridPlayPauseBtn.disabled = !linked && !hasFloatColorBuffer;
    gridRestartBtn.disabled = false;
    gridTimelineSlider.disabled = false;
    gridSpeedBtn.disabled = false;
    gridTimelineSlider.max = String(simulationSteps);
    gridTimelineSlider.value = String(renderedSteps());
    var text = "Step " + renderedSteps() + " / " + simulationSteps;
    if (timeline.drawing && timeline.catchingUp) {
      text += timeline.following ? " · catching up"
        : playing ? " · catching up " + Math.floor(timeline.catchUpFraction * 100) + "%" : "";
    }
    gridTimelineReadout.textContent = text;
  }

  makeSpeedControl(gridSpeedBtn, gridSpeedPopup, gridSpeedSlider, gridSpeedValueEl);

  // One handler each, for the shared preview clock or the map's own timeline. Map frame N = preview row N-1.
  gridPlayPauseBtn.addEventListener("click", function () {
    if (previewOwnsTimeline()) {
      if (playbackPlaying) {
        // Same grace window as Inspect's own button.
        if (performance.now() - playbackAutoStartedAt < PLAY_PAUSE_GRACE_MS) return;
        linkMapToPreview();
        pauseByUser();
      } else {
        linkMapToPreview();
        resumePlayback();
      }
      return;
    }
    if (timeline.playing) pauseTimeline(); else playTimeline();
  });
  gridRestartBtn.addEventListener("click", function () {
    if (previewOwnsTimeline()) {
      linkMapToPreview();
      pauseByUser();
      playbackStep = 0;
      renderPlaybackFrame();
      return;
    }
    seekTimeline(0);
  });
  gridTimelineSlider.addEventListener("input", function () {
    var frame = Number(gridTimelineSlider.value);
    if (previewOwnsTimeline()) {
      linkMapToPreview();
      pauseByUser();
      playbackStep = clamp(frame - 1, 0, playbackClockCeiling() - 1);
      renderPlaybackFrame();
      return;
    }
    seekTimeline(frame);
  });

  new ResizeObserver(resizeCanvas).observe(canvasArea);

  // ResizeObserver misses a devicePixelRatio change; an exact-dppx matchMedia only matches once, so re-subscribe.
  function watchDevicePixelRatio() {
    var mq = window.matchMedia("(resolution: " + window.devicePixelRatio + "dppx)");
    mq.addEventListener("change", function () {
      resizeCanvas();
      sizeHoverCanvas();
      watchDevicePixelRatio();
    }, { once: true });
  }
  watchDevicePixelRatio();

  resizeCanvas();
  updateZoomReadout();
  updateSpeedUI(); // both speed buttons at once: they share one value
  updateTimelineUI();
  showHoverEmpty();
  // Inspect opens on arrival (it explains the colors), via a click's path. First arrival only: setScene re-opens.
  // A shared map link opens with every card shut.
  if (global.AppMode.landedPage() !== "map") setInspectOpen(true);
  scheduleColorSpreadCheck(); // the default view (before any pan/zoom) can already qualify

  // `dirty` means "the view moved, start over"; refinement carries on across frames until the
  // ladder ends. Playback takes the frame while playing, except while the view moves.
  requestAnimationFrame(function frame(now) {
    // Every GL call on a lost context is a silent no-op returning null. See "Losing the WebGL context".
    if (contextLost) { requestAnimationFrame(frame); return; }
    frameIndex += 1;
    updatePerfReadout(now);
    noteFrameCadence(now);
    pumpPassBuilds();
    pumpPlaybackBuilds();
    prewarmPasses();
    prewarmHoverProgram();
    pollBounceMax();
    refreshBuildStatus();
    pumpPendingInspect();
    showLockProgress();
    retryCalibrations(now);
    applySubstepCapChange();
    noteSubstepState();
    if (dirty) { resetProgressive(); dirty = false; }
    releasePlaybackIfViewMoved();
    if (mapWaitsForInspect()) {
      sitOutForInspect();
    } else {
      pumpColorSpreadProbe();
      if (!presentGestureFrame(now) && !stepPlayback(now)) stepProgressive(now);
      stepExport();
    }
    updateLoadingNotice(now);
    requestAnimationFrame(frame);
  });

  // ---- Re-entering with a different scene, and what the transition needs ----
  //
  // setScene recomputes and drops rather than re-booting (see the file's head).
  // The explainer drives the zoom from far inside one pixel out to the default
  // framing (transition.js): DEFAULT_SCALE / n shows one default-view pixel filling n.
  global.FractalGrid.defaultScale = function () { return DEFAULT_SCALE; };
  // The movie player carries the eased color scale across a resume; null starts it over.
  global.FractalGrid.colorScale = function () { return bounceMaxValue; };
  global.FractalGrid.setColorScale = function (value) {
    heldColorScale = null;
    viewScaleSet = value != null;
    if (value != null) bounceMaxValue = value;
    bounceMaxProbe.measuredKey = null;
    markDirty();
  };
  global.FractalGrid.setScale = function (scale) {
    view.scale = scale;
    transitionScaleFloor = DEFAULT_SCALE;
    // The readout is driven by the user's zoom handlers, so a programmatic zoom must update it.
    updateZoomReadout();
    markDirty();
  };
  global.FractalGrid.resetView = function () {
    transitionScaleFloor = 0;
    setViewCenter(DEFAULT_CENTER.x, DEFAULT_CENTER.y);
    view.scale = DEFAULT_SCALE;
    updateZoomReadout();
    markDirty();
  };
  // Leaving the grid for the editor (transition.js): hiding #grid-view stops neither the preview loop, its sounds, nor the timeline.
  global.FractalGrid.pausePlayback = function () {
    cancelAllLocks();
    cancelHoverRun();
    pausePlayback();
    endExport(null);
    releaseAllPlayback();
    markDirty();
    updateTimelineUI();
  };
  // Forces the pending frame out for the transition to composite against. ONE step: the intro re-drives the zoom every frame.
  global.FractalGrid.renderNow = function () {
    if (dirty) { resetProgressive(); dirty = false; }
    stepProgressive(performance.now());
  };

  booted = true;
  global.FractalGrid.setScene = function (nextScene) {
    // Context gone while the editor was up: reload into the map with this scene ("Losing the WebGL context").
    if (contextLost) { reloadIntoMap(nextScene); return; }
    // The default framing is for whatever size the canvas ends up: no corner pinning (see the dock).
    dockSuppressPin = true;
    // An old replay or run must not reach the new scene's bodies.
    showHoverEmpty();
    scene = nextScene;
    document.getElementById("invert-y-input-checkbox").checked = !!scene.invertYInput;
    showAdaptiveSubstepsSetting(scene);
    showSmoothSpringsSetting(scene);
    sceneGeneration += 1;
    reuse.image = null;
    reuseDropSource();
    adoptSceneDuration();
    releaseAllPlayback();
    timeline.step = simulationSteps;
    updateTimelineUI();
    isCountOutput = isCountProperty(scene.output.property);
    isTotalRotationOutput = scene.output.property === "totalRotation";
    isInfinitePositionOutput = scene.edgeMode === "infinite" &&
      (scene.output.property === "x" || scene.output.property === "y" || scene.output.property === "distance");
    // Whether Output WRAPS decides hue range, superlative neighbor distance and circular stats.
    isCircularOutput = computeIsCircularOutput();
    hueRangeMaxValue = isCircularOutput ? 360 : 300;
    colorEnds = PhysicsEngine.outputColorEnds(scene);
    relabelSuperlativeExtremeButtons();
    sceneCoordinateSpan = computeSceneCoordinateSpan();
    precisionRaises = [];
    sampleCheck = null;
    viewScaleSet = false;
    // Compiled against the OLD scene, builds in flight included; requestPass rebuilds lazily.
    discardAllPasses();
    releaseAllSliceStates();
    bounceMaxProbe.measuredKey = null;
    bounceMaxProbe.key = null;
    clearInspected();
    movie.keyframes = [];
    stillJob = null;
    updateMovieUI();
    setViewCenter(DEFAULT_CENTER.x, DEFAULT_CENTER.y);
    view.scale = DEFAULT_SCALE;
    // Display mode and Color Zoom are this page's lens, not the scene's: reset, as Reset View does.
    colorZoomEnabled = false;
    colorZoomCheckbox.checked = false;
    lowSaturationEnabled = false;
    lowSaturationCheckbox.checked = false;
    setDisplayMode(DISPLAY_MODES[0]);
    // Inspect open, as boot() does: the menus are an accordion, so a user could otherwise return to no preview.
    setInspectOpen(true);
    canvas.hidden = false;
    emptyState.hidden = true;
    setStatus(true, "Ready");
    if (statsPanel) { statsHasResult = false; statsResultIsCurrent = false; statsPanel.clearResult(); }
    resizeCanvas();
    markDirty();
    scheduleDockLayout(false);
  };

  // For a movie whose frames differ in friction: recompiles with friction as a uniform, for the rest of the page's life.
  global.FractalGrid.useFrictionUniform = function () {
    if (frictionUniform) return;
    frictionUniform = true;
    reuse.image = null;
    reuseDropSource();
    releaseAllPlayback();
    discardAllPasses();
    releaseAllSliceStates();
    bounceMaxProbe.measuredKey = null;
    bounceMaxProbe.key = null;
    sceneGeneration += 1;
    markDirty();
  };

  // Invert Y Input on the map: recompiles and mirrors the view, Inspect points and keyframes so they land on the same runs.
  global.FractalGrid.setInvertYInput = function (on) {
    if (!!scene.invertYInput === on) return;
    var shared = global.FractalGrid.shareState().view;
    function flip(p) { return p && { x: p.x, xLo: p.xLo, y: -p.y, yLo: -(p.yLo || 0) }; }
    shared.center = flip(shared.center);
    shared.inspect.forEach(function (group) { group.a = flip(group.a); group.b = flip(group.b); });
    shared.movie.keyframes.forEach(function (k) { k.center = flip(k.center); });
    scene.invertYInput = on;
    rerunSceneView(shared);
  };

  // n: the most substeps per step, 0 for off. Only off <-> on builds programs; another N keeps them and is timed again.
  global.FractalGrid.setAdaptiveSubsteps = function (n) {
    if (PhysicsEngine.substepsOf(scene) === n) return;
    var was = PhysicsEngine.adaptiveSubstepsOn(scene);
    var shared = contextLost ? null : global.FractalGrid.shareState().view;
    scene.adaptiveSubsteps = n;
    var now = PhysicsEngine.adaptiveSubstepsOn(scene);
    if (contextLost || (!was && !now)) return;
    if (n) AppTips.done("adaptive-substeps");
    substepCapToast = null;
    rerunSceneView(shared, was === now ? "programs" : null);
  };

  global.FractalGrid.setHookeSprings = function (on) {
    if (!!scene.hookeSprings === on) return;
    var shared = global.FractalGrid.shareState().view;
    scene.hookeSprings = on;
    rerunSceneView(shared);
  };

  // After a scene flag changes from Settings: recompile and rerun the same view, Inspect and keyframes.
  // keep: "programs" drops the pictures and what was timed, "timings" only the pictures.
  function rerunSceneView(shared, keep) {
    showHoverEmpty();
    reuse.image = null;
    reuseDropSource();
    if (keep) {
      stopTimelineClock();
      timeline.following = false;
      releasePlaybackTextures();
    } else {
      releaseAllPlayback();
      discardAllPasses();
    }
    if (keep === "timings") {
      progressive.tile = null;
      progressive.tileX = 0;
    } else {
      releaseAllSliceStates();
    }
    bounceMaxProbe.measuredKey = null;
    bounceMaxProbe.key = null;
    precisionRaises = [];
    sampleCheck = null;
    sceneGeneration += 1;
    if (statsPanel) { statsHasResult = false; statsResultIsCurrent = false; statsPanel.clearResult(); }
    global.FractalGrid.applyShareView(shared);
  }

  // ---- Movies ----
  //
  // A movie is a list of KEYFRAMES (view + Map Evolution frame) a camera travels
  // between (movie-path.js). Done hands the list, in a link, to chaosplayback.html,
  // which loads this app in a frame and asks for one picture after another via renderStill.

  // keyframes: movie-path.js's shape, [{ center, scale, step, seconds, friction }], seconds null until typed. size: in pixels.
  var movie = { keyframes: [], size: { width: 1280, height: 720 }, antialias: true, loop: true };

  var movieCenterLines = document.getElementById("movie-center-lines");
  var movieCenterLinesCheckbox = document.getElementById("movie-center-lines-checkbox");
  var movieMenu = makeMenu("menu-movie", "grid-btn-movie", "movie", function (open) {
    if (open) checkPausedRender();
    updateMovieCenterLines();
  });
  function updateMovieCenterLines() {
    movieCenterLines.hidden = !(movieCenterLinesCheckbox.checked && movieMenu.isOpen());
  }
  movieCenterLinesCheckbox.addEventListener("change", updateMovieCenterLines);
  var challengesMenu = makeMenu("menu-challenges", "grid-btn-challenges", "movie");
  global.AppMode.onChange(function () {
    if (!global.AppMode.isSimple()) {
      AppTips.done("advanced-mode");
      return;
    }
    [statsMenu, displayMenu, playbackMenu, movieMenu, challengesMenu, renderProgressMenu].forEach(function (menu) { menu.set(false); });
    if (inspectArmMode === "contour") disarmInspect();
    // The Display card and speed buttons are hidden: back to the standard look at normal speed.
    colorZoomEnabled = false;
    colorZoomCheckbox.checked = false;
    lowSaturationEnabled = false;
    lowSaturationCheckbox.checked = false;
    setDisplayMode(DISPLAY_MODES[0]);
    setPlaybackSpeed(1);
    markDirty();
    if (!inspectMenu.docked) setInspectOpen(true);
  });
  var movieHint = document.getElementById("movie-hint");
  var btnMovieAddKeyframe = document.getElementById("movie-add-keyframe");
  var movieKeyframeList = document.getElementById("movie-keyframe-list");
  var movieWidthInput = document.getElementById("movie-width");
  var movieHeightInput = document.getElementById("movie-height");
  var movieAntialiasCheckbox = document.getElementById("movie-antialias-checkbox");
  var movieLoopCheckbox = document.getElementById("movie-loop-checkbox");
  var movieFrictionCheckbox = document.getElementById("movie-friction-checkbox");
  var movieFrictionEnabled = movieFrictionCheckbox.checked;
  var movieSummary = document.getElementById("movie-summary");
  var btnMovieDone = document.getElementById("movie-done");

  function currentKeyframe(seconds, friction) {
    return {
      center: { x: view.center.x, xLo: view.center.xLo, y: view.center.y, yLo: view.center.yLo },
      scale: view.scale,
      step: timeline.step,
      seconds: seconds === undefined ? null : seconds,
      friction: friction === undefined ? PhysicsEngine.frictionOf(scene) : friction,
    };
  }

  // Keyframes may go past the map's duration, up to the longest duration it allows; the movie runs that far.
  function maxKeyframeStep() { return Number(stepsSlider.max) * SIMULATION_STEPS_PER_NOTCH; }

  function goToKeyframe(k) {
    // A step short of the last is only on screen with Map Evolution open.
    if (k.step < simulationSteps) playbackMenu.set(true);
    view.center.x = k.center.x; view.center.xLo = k.center.xLo;
    view.center.y = k.center.y; view.center.yLo = k.center.yLo;
    view.scale = k.scale;
    if (previewOwnsTimeline()) {
      // Keeps Inspect on the same step; map step N is preview row N-1.
      linkMapToPreview();
      pausePlayback();
      playbackStep = clamp(k.step - 1, 0, playbackClockCeiling() - 1);
      renderPlaybackFrame();
    } else {
      unlinkMapWhereItIs();
      seekTimeline(Math.min(k.step, simulationSteps));
    }
    updateZoomReadout();
    markDirty();
  }

  function movieButton(glyph, label, onClick) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button";
    button.textContent = glyph;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", onClick);
    return button;
  }

  // A zoom as typed: "1.4e+25", "1.4e25", "1.4x10^25", "10^25", "1,400", with or without a trailing "x". Positive, or null.
  function parseZoomText(text) {
    var s = String(text).trim().toLowerCase().replace(/[\s,]/g, "").replace(/[\u00d7x*]$/, "");
    s = s.replace(/[\u00d7x*]10\^/, "e").replace(/^10\^/, "1e");
    var zoom = Number(s);
    return zoom > 0 && isFinite(zoom) ? zoom : null;
  }

  function frictionPercent(f) { return Math.round(f * 10000) / 100; }

  // One number in a keyframe's row. `field`: show() text at rest, edit() text to type over
  // (default show()), parse(text) -> value or undefined, step(dir) one arrow away, apply(value) commits.
  function movieField(caption, label, field) {
    var wrap = document.createElement("label");
    wrap.className = "movie-field";
    var input = document.createElement("input");
    input.type = "text";
    input.inputMode = "decimal";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = field.show();
    if (field.placeholder) input.placeholder = field.placeholder;
    input.setAttribute("aria-label", label);
    var editing = false;
    function commit(value) {
      if (value === undefined) { updateMovieUI(); return; }
      field.apply(value);
      updateMovieUI();
    }
    input.addEventListener("focus", function () {
      if (!editing) {
        editing = true;
        input.value = field.edit ? field.edit() : field.show();
      }
      input.select();
    });
    input.addEventListener("blur", function () { if (editing) commit(field.parse(input.value)); });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") { event.preventDefault(); input.blur(); }
      else if (event.key === "Escape") { event.preventDefault(); editing = false; updateMovieUI(); }
      else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        editing = false;
        commit(field.step(event.key === "ArrowUp" ? 1 : -1));
      }
    });
    var arrows = document.createElement("span");
    arrows.className = "movie-field-arrows";
    [["\u25b2", "up", 1], ["\u25bc", "down", -1]].forEach(function (a) {
      var button = document.createElement("button");
      button.type = "button";
      button.tabIndex = -1;
      button.textContent = a[0];
      button.setAttribute("aria-label", label + " " + a[1] + (field.stepHint ? " " + field.stepHint : ""));
      // mousedown, not click: a click would first blur the input, whose commit rebuilds the row.
      button.addEventListener("mousedown", function (event) { event.preventDefault(); });
      button.addEventListener("click", function () { editing = false; commit(field.step(a[2])); });
      arrows.appendChild(button);
    });
    var cap = document.createElement("span");
    cap.className = "movie-field-caption";
    cap.textContent = caption;
    wrap.appendChild(cap);
    wrap.appendChild(input);
    wrap.appendChild(arrows);
    return wrap;
  }

  function updateMovieUI() {
    movieKeyframeList.textContent = "";
    var moves = MoviePath.moves(movie.keyframes, movie.loop);
    movie.keyframes.forEach(function (k, i) {
      var row = document.createElement("li");
      row.className = "movie-keyframe";

      var what = document.createElement("div");
      what.className = "movie-keyframe-what";
      var index = document.createElement("b");
      index.textContent = String(i + 1);
      what.appendChild(index);

      what.appendChild(movieField("zoom", "Zoom of keyframe " + (i + 1), {
        stepHint: "a power of ten",
        show: function () { return formatZoom(DEFAULT_SCALE / k.scale); },
        edit: function () { return (DEFAULT_SCALE / k.scale).toExponential(1); },
        parse: function (text) { var z = parseZoomText(text); return z === null ? undefined : z; },
        step: function (dir) { return DEFAULT_SCALE / k.scale * (dir > 0 ? 10 : 0.1); },
        apply: function (zoom) { k.scale = clamp(DEFAULT_SCALE / zoom, MIN_SCALE, MAX_SCALE); },
      }));

      what.appendChild(movieField("step", "Step of keyframe " + (i + 1), {
        stepHint: "a step",
        show: function () { return k.step.toLocaleString(); },
        edit: function () { return String(k.step); },
        parse: function (text) {
          var n = Number(String(text).replace(/[\s,]/g, ""));
          return isFinite(n) ? Math.round(n) : undefined;
        },
        step: function (dir) { return k.step + dir; },
        apply: function (step) { k.step = clamp(step, 0, maxKeyframeStep()); },
      }));

      // The move ARRIVING here (the first keyframe has one only when looping). Empty: worked out; arrows step from that.
      var arriving = i > 0 ? moves[i - 1] : (movie.loop && movie.keyframes.length > 1 ? moves[moves.length - 1] : null);
      if (arriving) {
        what.appendChild(movieField("s", "Seconds to reach keyframe " + (i + 1), {
          stepHint: "a tenth of a second",
          placeholder: String(arriving.seconds),
          show: function () { return k.seconds ? String(k.seconds) : ""; },
          parse: function (text) {
            if (String(text).trim() === "") return null;
            var v = Number(text);
            return v > 0 ? v : undefined;
          },
          step: function (dir) { return (k.seconds || arriving.seconds) + dir * 0.1; },
          apply: function (seconds) { k.seconds = seconds === null ? null : clamp(Math.round(seconds * 10) / 10, 0.1, 60); },
        }));
      }
      if (movieFrictionEnabled) {
        what.appendChild(movieField("friction", "Friction at keyframe " + (i + 1), {
          stepHint: "a percent",
          show: function () { return frictionPercent(k.friction) + "%"; },
          edit: function () { return String(frictionPercent(k.friction)); },
          parse: function (text) {
            var s = String(text).replace(/[\s%]/g, "");
            var v = Number(s);
            return s !== "" && isFinite(v) ? v : undefined;
          },
          step: function (dir) { return frictionPercent(k.friction) + dir; },
          apply: function (pct) { k.friction = PhysicsEngine.frictionOf({ friction: Math.round(pct * 100) / 10000 }); },
        }));
      }
      row.appendChild(what);

      var actions = document.createElement("div");
      actions.className = "movie-keyframe-actions";
      actions.appendChild(movieButton("⌖", "Go to this keyframe", function () { goToKeyframe(k); }));
      actions.appendChild(movieButton("⟳", "Replace with the current view and step", function () {
        movie.keyframes[i] = currentKeyframe(k.seconds, k.friction);
        updateMovieUI();
      }));
      var earlier = movieButton("▲", "Move earlier", function () {
        movie.keyframes.splice(i - 1, 0, movie.keyframes.splice(i, 1)[0]);
        updateMovieUI();
      });
      earlier.disabled = i === 0;
      var later = movieButton("▼", "Move later", function () {
        movie.keyframes.splice(i + 1, 0, movie.keyframes.splice(i, 1)[0]);
        updateMovieUI();
      });
      later.disabled = i === movie.keyframes.length - 1;
      actions.appendChild(earlier);
      actions.appendChild(later);
      actions.appendChild(movieButton("✕", "Delete this keyframe", function () {
        movie.keyframes.splice(i, 1);
        updateMovieUI();
      }));
      row.appendChild(actions);
      movieKeyframeList.appendChild(row);
    });

    movieHint.hidden = movie.keyframes.length > 0;
    movieWidthInput.value = String(movie.size.width);
    movieHeightInput.value = String(movie.size.height);
    movieAntialiasCheckbox.checked = movie.antialias;
    movieLoopCheckbox.checked = movie.loop;
    var seconds = MoviePath.totalSeconds(movie.keyframes, movie.loop);
    movieSummary.textContent = movie.keyframes.length < 2
      ? (movie.keyframes.length ? "One keyframe makes a picture; add another to make a video." : "")
      : movie.keyframes.length + " keyframes  \u00b7  " + seconds.toFixed(1) + " s  \u00b7  " +
        Math.round(seconds * MoviePath.FPS).toLocaleString() + " frames to render";
    btnMovieDone.textContent = movie.keyframes.length === 1 ? "Export Frame" : "Render Video";
    btnMovieDone.disabled = movie.keyframes.length < 1;
  }

  // A render left unfinished (movie-store.js): the player saves after every frame, so closing it mid-render
  // leaves a job to resume or discard here. One still running in another tab holds a lock.
  var pausedEl = document.getElementById("movie-paused");
  var pausedText = document.getElementById("movie-paused-text");
  var btnPausedDiscard = document.getElementById("movie-paused-discard");
  var btnPausedResume = document.getElementById("movie-paused-resume");
  var pausedJob = null;

  function checkPausedRender() {
    if (!global.MovieStore) return;
    Promise.all([global.MovieStore.load(), global.MovieStore.running()]).then(function (found) {
      var saved = found[0], running = found[1];
      pausedJob = saved;
      pausedEl.hidden = !saved;
      if (!saved) return;
      var percent = Math.floor(100 * saved.done / Math.max(1, saved.total)) + "%";
      pausedText.textContent = "Render In Progress: " + (running ? "Running in another tab at " : "Paused at ") + percent;
      btnPausedDiscard.disabled = btnPausedResume.disabled = running;
    }).catch(function () { pausedEl.hidden = true; });
  }
  btnPausedDiscard.addEventListener("click", function () {
    global.AppMessage.prompt("Discard the paused render? The frames rendered so far are deleted.", ["Cancel", "Yes, discard"], "Yes, discard",
      function (answer) {
        if (answer === "Yes, discard") global.MovieStore.discard().then(checkPausedRender, checkPausedRender);
      });
  });
  btnPausedResume.addEventListener("click", function () {
    if (!pausedJob) return;
    if (global.AppShell && global.AppShell.syncAddress) global.AppShell.syncAddress();
    global.location.href = "chaosplayback.html#" + pausedJob.link;
  });
  checkPausedRender();

  btnMovieAddKeyframe.addEventListener("click", function () {
    movie.keyframes.push(currentKeyframe());
    updateMovieUI();
  });
  // Rounded down to what video encoders take (width a multiple of 4, height even), within ShareUrl's limits; anything else is put back.
  function commitMovieSize() {
    var w = Math.floor(Number(movieWidthInput.value.replace(/[\s,]/g, "")));
    var h = Math.floor(Number(movieHeightInput.value.replace(/[\s,]/g, "")));
    if (w > 0 && h > 0) {
      var fit = Math.min(1, Math.sqrt(ShareUrl.MAX_MOVIE_PIXELS / (w * h)));
      w = clamp(Math.floor(w * fit), 16, ShareUrl.MAX_MOVIE_SIDE);
      h = clamp(Math.floor(h * fit), 16, ShareUrl.MAX_MOVIE_SIDE);
      movie.size = { width: w - w % 4, height: h - h % 2 };
    }
    movieWidthInput.value = String(movie.size.width);
    movieHeightInput.value = String(movie.size.height);
  }
  [movieWidthInput, movieHeightInput].forEach(function (input) {
    input.addEventListener("focus", function () { input.select(); });
    input.addEventListener("change", commitMovieSize);
  });
  movieAntialiasCheckbox.addEventListener("change", function () {
    movie.antialias = movieAntialiasCheckbox.checked;
  });
  movieLoopCheckbox.addEventListener("change", function () {
    movie.loop = movieLoopCheckbox.checked;
    updateMovieUI();
  });
  movieFrictionCheckbox.addEventListener("change", function () {
    movieFrictionEnabled = movieFrictionCheckbox.checked;
    updateMovieUI();
  });
  btnMovieDone.addEventListener("click", function () {
    if (movie.keyframes.length < 1) return;
    var shared = global.FractalGrid.shareState();
    var link = "chaosplayback.html#" + ShareUrl.encode({
      page: ShareUrl.PAGE_MOVIE,
      scene: PhysicsCoords.toAuthoredJSON(shared.scene),
      // Keyframes are the movie's views; how the map is drawn (mode, Color Zoom, Low Saturation) rides along, and the
      // Inspect points with the view they were locked in, for the player's overlay.
      view: { center: shared.view.center, scale: shared.view.scale, zoom: shared.view.zoom, display: shared.view.display,
        lowSaturation: shared.view.lowSaturation, precision: shared.view.precision, samplePrecision: shared.view.samplePrecision,
        inspect: shared.view.inspect, movie: shared.view.movie },
    });
    // The address left behind must hold the card, or Back from the player loses the keyframes.
    if (global.AppShell && global.AppShell.syncAddress) global.AppShell.syncAddress();
    global.location.href = link;
  });
  // A movie of the Inspect tab's locked points. The link describes them; the trajectories on screen go along
  // in MovieStore for the player to film.
  btnMovieInspect.addEventListener("click", function () {
    if (!inspectedGroups.length) return;
    var shared = global.FractalGrid.shareState(), sharedView = shared.view;
    var fragment = ShareUrl.encode({
      page: ShareUrl.PAGE_MOVIE,
      scene: PhysicsCoords.toAuthoredJSON(shared.scene),
      view: {
        center: sharedView.center, zoom: sharedView.zoom, display: sharedView.display, lowSaturation: sharedView.lowSaturation,
        precision: sharedView.precision, speed: sharedView.speed, volume: sharedView.volume, inspect: sharedView.inspect,
        movie: { keyframes: sharedView.movie.keyframes, size: movie.size, antialias: movie.antialias, loop: movie.loop, subject: "inspect" },
      },
    });
    if (global.AppShell && global.AppShell.syncAddress) global.AppShell.syncAddress();
    var gone = false;
    function go() {
      if (gone) return;
      gone = true;
      global.location.href = "chaosplayback.html#" + fragment;
    }
    btnMovieInspect.disabled = true;
    setTimeout(go, 10000);
    var saving;
    try {
      saving = global.MovieStore.saveInspect(inspectTabSnapshot(fragment));
    } catch (err) {
      saving = Promise.resolve(); // the player rebuilds the points from the link instead
    }
    saving.then(go, go);
  });
  updateMovieUI();

  // ---- Raw data export ----
  //
  // The view as JSON at the Movie card's size: each simulation's map point, raw Output and drawn color. Drawn beside
  // the map as a movie frame would be, a band of rows at a time (every sample of it), and written as bands finish.
  var btnMovieExport = document.getElementById("movie-export");
  var movieExportProgress = document.getElementById("movie-export-progress");
  var movieExportText = document.getElementById("movie-export-text");
  var movieExportBar = document.getElementById("movie-export-bar");
  var btnMovieExportCancel = document.getElementById("movie-export-cancel");
  var EXPORT_LINK_BASE = "https://chaosaccelerator.com/chaos.html#";
  // Significant digits per multi-float Output; a float32 one gets the shortest text that reads back the same.
  var EXPORT_DIGITS = { df: 15, tf: 22, qf: 29 };
  // Drawing and writing time per frame, and the most drawn bands left waiting for the writing.
  var EXPORT_DRAW_MS = 8;
  var EXPORT_WRITE_MS = 8;
  var EXPORT_BANDS_AHEAD = 2;
  // Pixel-steps a frame may issue; the GPU keeping up with the last frame's decides the next.
  var EXPORT_MAX_BUDGET = 2e9;
  // Text gathered into one Blob part at a time, so the strings can go.
  var EXPORT_PART_CHARS = 8 * 1024 * 1024;
  var EXPORT_CONFIRM_BYTES = 1024 * 1024 * 1024;
  var HEX_BYTE = [];
  for (var hexByte = 0; hexByte < 256; hexByte++) HEX_BYTE.push((hexByte < 16 ? "0" : "") + hexByte.toString(16));
  var exportJob = null, exportChoosing = false;
  if (!hasFloatColorBuffer) {
    btnMovieExport.disabled = true;
    btnMovieExport.title = "Exporting raw data needs floating-point render targets, which this browser doesn't provide";
  }

  function formatBytes(bytes) {
    var units = ["B", "KB", "MB", "GB"], u = 0;
    while (bytes >= 1024 && u < units.length - 1) { bytes /= 1024; u++; }
    return (u === 0 || bytes >= 100 ? Math.round(bytes) : bytes.toFixed(1)) + " " + units[u];
  }

  // Fixed at the click: the view, step and look on screen, and the card's size and antialiasing.
  function newExportJob() {
    var width = movie.size.width, height = movie.size.height, spacing = view.scale / height;
    var center = { x: view.center.x, xLo: view.center.xLo, y: view.center.y, yLo: view.center.yLo };
    var stencil = displayMode.id !== 0 ? 5 : 1;
    var bandRows = clamp(Math.floor(SLICE_MAX_TEXELS / (stencil * width)), 1, height);
    var state = global.FractalGrid.shareState();
    var job = {
      width: width, height: height, center: center, scale: view.scale, step: renderedSteps(),
      samples: movie.antialias ? MAX_AA_SAMPLES : 1,
      // The view's own precision, not one picked for the card's size.
      precision: pickPrecision(),
      // Lifespan and the counts are one float32 at any precision.
      tally: ["lifespan", "bounces", "warps", "basin"].indexOf(scene.output.property) !== -1,
      look: { mode: displayMode, colorZoom: colorZoomEnabled, lowSaturation: lowSaturationEnabled, duration: simulationSteps },
      stencil: stencil,
      bandRows: bandRows,
      bands: Math.ceil(height / bandRows),
      chunkCols: Math.min(width, Math.floor(MAX_TEXTURE_SIZE / stencil), Math.floor(SLICE_MAX_TEXELS / (stencil * bandRows))),
      // Map coordinates to a thousandth of a pixel.
      decimals: clamp(Math.ceil(3 - Math.log10(spacing)), 0, 60),
      view: state.view,
      fragment: ShareUrl.encode({ page: ShareUrl.PAGE_MAP, scene: PhysicsCoords.toAuthoredJSON(state.scene), view: state.view }),
      generation: sceneGeneration,
      ready: false, band: 0, sample: 0, chunk: 0, row: 0, slice: null, sampleDrawn: false, raw: null, pending: [],
      fence: null, behind: false, budget: 0,
      parts: [], partChars: 0, blobs: [], entries: 0, rowsWritten: 0,
    };
    job.estimate = estimateExportBytes(job);
    return job;
  }

  // The file's size in bytes, roughly, from the widths of its numbers.
  function estimateExportBytes(job) {
    var reach = Math.max(Math.abs(job.center.x), Math.abs(job.center.y)) + job.scale * job.width / job.height;
    var axis = 3 + Math.max(0, Math.floor(Math.log10(reach))) + job.decimals;
    var raw = (job.tally || job.precision === "f32" ? 9 : EXPORT_DIGITS[job.precision]) + 3;
    var sample = 29 + 2 * axis + raw;
    var entry = 61 + 2 * axis + raw + (job.samples > 1 ? 28 + (job.samples - 1) * sample : 0);
    return job.width * job.height * entry;
  }

  btnMovieExport.addEventListener("click", function () {
    if (exportJob || exportChoosing || !hasFloatColorBuffer) return;
    var job = newExportJob();
    // Asked where to save first, in the click.
    function begin() {
      if (exportJob || exportChoosing) return;
      exportChoosing = true;
      SaveFile.choose("chaosaccelerator-raw-data.json", "application/json", "JSON data").then(function (file) {
        exportChoosing = false;
        if (!file || exportJob) return;
        job.file = file;
        exportJob = job;
        btnMovieExport.hidden = true;
        movieExportProgress.hidden = false;
        showExportProgress(job);
      });
    }
    if (job.estimate < EXPORT_CONFIRM_BYTES) begin();
    else global.AppMessage.prompt("This file will be about " + formatBytes(job.estimate) + ". Export it anyway?",
      ["Cancel", "Export"], "Export", function (answer) { if (answer === "Export") begin(); });
  });
  btnMovieExportCancel.addEventListener("click", function () { endExport(null); });

  // The export's view and look stand in for the map's while `run` draws: the draw helpers read them.
  function withExportLook(job, run) {
    var saved = [view.center, view.scale, displayMode, colorZoomEnabled, lowSaturationEnabled, simulationSteps];
    view.center = job.center;
    view.scale = job.scale;
    displayMode = job.look.mode;
    colorZoomEnabled = job.look.colorZoom;
    lowSaturationEnabled = job.look.lowSaturation;
    simulationSteps = job.look.duration;
    try {
      run();
    } finally {
      view.center = saved[0];
      view.scale = saved[1];
      displayMode = saved[2];
      colorZoomEnabled = saved[3];
      lowSaturationEnabled = saved[4];
      simulationSteps = saved[5];
    }
  }

  // Once a frame, after the map's own work: draws while the GPU keeps up, then writes what is drawn.
  function stepExport() {
    var job = exportJob;
    if (!job) return;
    try {
      if (job.generation !== sceneGeneration || (job.entry && playbackGpu.programs[job.precision] !== job.entry)) {
        endExport("Raw data export stopped: the map's scene changed");
        return;
      }
      if (!job.ready) {
        withExportLook(job, function () { prepareExport(job); });
        if (!job.ready) return;
      }
      if (!exportGpuBehind(job)) {
        var spent = 0, startedAt = performance.now();
        withExportLook(job, function () {
          while (job.band < job.bands && job.pending.length < EXPORT_BANDS_AHEAD && (spent === 0 || spent < job.budget)) {
            spent += exportWork(job, Math.max(1, job.budget - spent));
          }
        });
        // Read-backs wait for the GPU, so a frame they made long shrinks the next one's work too.
        var took = performance.now() - startedAt;
        if (took > EXPORT_DRAW_MS) job.budget = Math.max(SLICE_STEPS_MIN, job.budget * EXPORT_DRAW_MS / took);
        gl.viewport(0, 0, canvas.width, canvas.height);
        if (spent > 0) {
          job.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
        }
      }
      writeExportText(job);
      if (job.band >= job.bands && !job.pending.length) finishExport(job);
      else showExportProgress(job);
    } catch (err) {
      endExport("Exporting raw data failed: " + (err.message || err));
    }
  }

  // Float32 in one draw where the map draws it so, otherwise the sliced programs (built, a rung lower if they can't be
  // at this one, and their steps per draw measured); then the count divisor and the targets. job.ready once all are.
  function prepareExport(job) {
    job.singleDraw = job.precision === "f32" && !f32NeedsSlicing();
    if (!job.singleDraw) {
      var programs = playbackProgramsFor(job.precision);
      if (!programs && playbackProgramsPending(job.precision)) return;
      if (programs && !sliceSteps[job.precision]) calibrateSliceSteps(job.precision, programs);
      if (!programs || sliceTooHeavy[job.precision]) {
        var lower = PRECISION_LADDER.indexOf(job.precision) - 1;
        if (lower < 0) endExport("Exporting raw data failed: the map's programs couldn't be built");
        else job.precision = PRECISION_LADDER[lower];
        return;
      }
      job.programs = programs;
      job.entry = playbackGpu.programs[job.precision];
    }
    job.words = job.tally ? 1 : PhysicsDF.wordsFor(job.precision);
    // Whole-picture targets: the map's arithmetic for a pixel starts from its place in the picture.
    var side = BOUNCE_MAX_SAMPLE_SIZE;
    job.rawTarget = makeTarget(Math.max(job.width, side), Math.max(job.height, side), gl.RGBA32F, gl.FLOAT);
    job.rawRead = new Float32Array(Math.max(job.width, side) * Math.max(job.bandRows, side) * 4);
    job.color = makeTarget(job.width, job.height);
    if (job.samples > 1) job.average = makeTarget(job.width, job.height, gl.RGBA16F, gl.HALF_FLOAT);
    if (!presentProgram) presentProgram = buildPresentProgram();
    job.bounceMax = isViewScaledOutput() ? exportBounceMax(job) : bounceMaxValue;
    job.axes = [];
    for (var s = 0; s < job.samples; s++) job.axes.push(exportAxisTexts(job, s));
    job.budget = job.singleDraw ? 4 * exportRowCost(job) : (sliceSteps[job.precision] || SLICE_STEPS_MIN) * 4096;
    job.ready = true;
  }

  // The largest count or turn in view, as the map measures it for its colors, drawn the way the export draws.
  function exportBounceMax(job) {
    var n = BOUNCE_MAX_SAMPLE_SIZE, duration = job.look.duration;
    if (job.singleDraw) {
      var pass = exportGridPass("standard");
      gl.bindFramebuffer(gl.FRAMEBUFFER, job.rawTarget.fbo);
      gl.viewport(0, 0, n, n);
      gl.disable(gl.SCISSOR_TEST);
      setGridUniforms(pass, n, n, 1, 0, 0, duration, 0, 2);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    } else {
      var slice = beginSliceJob("export", job.programs, {
        cols: n, rows: n, stencil: 1, tileX: 0, tileY: 0, stride: 1, originX: 0, originY: 0, resW: n, resH: n, totalSteps: duration,
      });
      do { advanceSliceJob(slice, sliceSteps[job.precision] || SLICE_STEPS_MIN); } while (slice.done < duration);
      resolveSliceJob(slice, job.rawTarget.fbo, 0, 0, { raw: true });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, job.rawTarget.fbo);
    gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, job.rawRead);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return viewMaxOf(job.rawRead.subarray(0, n * n * 4));
  }

  // Every column's map X and every row's map Y for one sample, as decimals; row 0 is the bottom, as in GL.
  function exportAxisTexts(job, sample) {
    var off = aaOffset(sample), xs = [], ys = [];
    for (var col = 0; col < job.width; col++) {
      var x = ddAddNumber(job.center.x, job.center.xLo, (col + 0.5 + off.x - 0.5 * job.width) / job.height * job.scale);
      xs.push(ShareUrl.fixedDD(x[0], x[1], job.decimals));
    }
    for (var row = 0; row < job.height; row++) {
      var y = ddAddNumber(job.center.y, job.center.yLo, (row + 0.5 + off.y - 0.5 * job.height) / job.height * job.scale);
      ys.push(ShareUrl.fixedDD(y[0], y[1], job.decimals));
    }
    return { x: xs, y: ys };
  }

  // True while the GPU is still on the export's last frame; the next frame's work grows or shrinks by that.
  function exportGpuBehind(job) {
    if (!job.fence) return false;
    if (gl.getSyncParameter(job.fence, gl.SYNC_STATUS) !== gl.SIGNALED) {
      job.behind = true;
      return true;
    }
    gl.deleteSync(job.fence);
    job.fence = null;
    job.budget = clamp(job.budget * (job.behind ? 0.75 : 1.25), SLICE_STEPS_MIN, EXPORT_MAX_BUDGET);
    job.behind = false;
    return false;
  }

  function exportRowCost(job) { return job.width * Math.max(1, job.step) * (job.look.mode.samples + 1); }
  function exportColorTarget(job) { return job.sample ? job.average : job.color; }
  // Sample n (0-based) blends in at 1 / (n + 1); the first is drawn as it is.
  function exportBlend(job) { return job.sample ? job.sample + 1 : 0; }

  // One draw of the band in flight; once a sample of it is all drawn, it joins the band's colors. Returns pixel-steps.
  function exportWork(job, allowance) {
    var rows = Math.min(job.bandRows, job.height - job.band * job.bandRows);
    var y0 = job.height - job.band * job.bandRows - rows;
    if (!job.raw) job.raw = [];
    if (job.raw.length === job.sample) job.raw.push(new Float32Array(job.width * rows * job.words));
    var cost = job.singleDraw ? exportDrawRows(job, rows, y0, allowance) : exportDrawChunk(job, rows, y0, allowance);
    if (!job.sampleDrawn) return cost;
    job.sampleDrawn = false;
    // The pixel's own sample enters the average at 8 bits, as on the map.
    if (job.samples > 1 && !job.sample) exportPresent(job.color, job.average, y0, rows);
    if (++job.sample < job.samples) return cost;
    if (job.samples > 1) exportPresent(job.average, job.color, y0, rows);
    var colors = new Uint8Array(job.width * rows * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, job.color.fbo);
    gl.readPixels(0, y0, job.width, rows, gl.RGBA, gl.UNSIGNED_BYTE, colors);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    job.pending.push({ y0: y0, rows: rows, raw: job.raw, colors: colors, written: 0, col: 0 });
    job.raw = null;
    job.sample = 0;
    job.band += 1;
    return cost;
  }

  // Sliced: one step draw of the band's chunk in flight, or once its run is done, its colors and raw values.
  function exportDrawChunk(job, rows, y0, allowance) {
    var x0 = job.chunk * job.chunkCols, cols = Math.min(job.chunkCols, job.width - x0), area = cols * rows;
    if (!job.slice) {
      var off = aaOffset(job.sample);
      job.slice = beginSliceJob("export", job.programs, {
        cols: cols, rows: rows, stencil: job.stencil, tileX: x0, tileY: y0, stride: 1, originX: off.x, originY: off.y,
        resW: job.width, resH: job.height, totalSteps: job.step,
      });
    }
    var slice = job.slice;
    if (!slice.started || slice.done < job.step) {
      var steps = clamp(Math.floor(allowance / area), 1, sliceSteps[job.precision] || SLICE_STEPS_MIN);
      return area * Math.max(1, advanceSliceJob(slice, steps)) * job.programs.groups;
    }
    job.slice = null;
    resolveSliceJob(slice, exportColorTarget(job).fbo, x0, y0, { blend: exportBlend(job), bounceMax: job.bounceMax, height: job.height });
    resolveSliceJob(slice, job.rawTarget.fbo, x0, y0, { raw: true });
    exportReadRaw(job, x0, y0, cols, rows);
    job.chunk += 1;
    if (x0 + cols < job.width) return area;
    job.chunk = 0;
    job.sampleDrawn = true;
    return area;
  }

  // Float32 whose run fits one draw, as the map draws it: rows of colors with the map's own program, the same rows'
  // raw Output with the standard one, and those read back once the band is drawn.
  function exportDrawRows(job, rows, y0, allowance) {
    var n = clamp(Math.floor(allowance / exportRowCost(job)), 1, rows - job.row);
    exportGridDraw(job, false, y0 + job.row, n);
    exportGridDraw(job, true, y0 + job.row, n);
    job.row += n;
    if (job.row >= rows) {
      exportReadRaw(job, 0, y0, job.width, rows);
      job.row = 0;
      job.sampleDrawn = true;
    }
    return n * exportRowCost(job);
  }

  function exportGridPass(variant) {
    var pass = requestPass("f32", variant, true);
    if (!pass) throw new Error("the map's float32 program couldn't be built");
    gl.useProgram(pass.program);
    bindQuad(pass.posLoc);
    return pass;
  }

  // Picture rows [row, row + n) of the sample being drawn: its colors, or with `raw` its raw Output.
  function exportGridDraw(job, raw, row, n) {
    var pass = exportGridPass(raw ? "standard" : wantedVariant());
    var off = aaOffset(job.sample), blend = raw ? 0 : exportBlend(job);
    gl.bindFramebuffer(gl.FRAMEBUFFER, (raw ? job.rawTarget : exportColorTarget(job)).fbo);
    gl.viewport(0, 0, job.width, job.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, row, job.width, n);
    setGridUniforms(pass, job.width, job.height, 1, off.x, off.y, job.step, job.bounceMax, raw ? 2 : 0);
    if (blend) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      gl.blendColor(0, 0, 0, 1 / blend);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Pixels [x0, x0 + cols) x [y0, y0 + rows) of the sample being drawn into its raw values, words as the GPU wrote them.
  function exportReadRaw(job, x0, y0, cols, rows) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, job.rawTarget.fbo);
    gl.readPixels(x0, y0, cols, rows, gl.RGBA, gl.FLOAT, job.rawRead);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    var raw = job.raw[job.sample], words = job.words;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var from = (r * cols + c) * 4, to = (r * job.width + x0 + c) * words;
        for (var k = 0; k < words; k++) raw[to + k] = job.rawRead[from + k];
      }
    }
  }

  // drawPresent for rows [y0, y0 + rows) only.
  function exportPresent(from, to, y0, rows) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, to.width, to.height);
    gl.disable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, y0, to.width, rows);
    gl.useProgram(presentProgram.program);
    bindQuad(presentProgram.posLoc);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from.tex);
    gl.uniform1i(presentProgram.src, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Finished bands as JSON, top row first, a few hundred entries at a time until this frame's writing time is up.
  function writeExportText(job) {
    var until = performance.now() + EXPORT_WRITE_MS;
    while (job.pending.length && performance.now() < until) {
      var band = job.pending[0], glRow = band.y0 + band.rows - 1 - band.written;
      var end = Math.min(job.width, band.col + 256);
      var text = exportEntries(job, band, glRow, band.col, end);
      job.parts.push(text);
      job.partChars += text.length;
      if (job.partChars >= EXPORT_PART_CHARS) {
        job.blobs.push(new Blob(job.parts));
        job.parts = [];
        job.partChars = 0;
      }
      band.col = end;
      if (end < job.width) continue;
      band.col = 0;
      band.written += 1;
      job.rowsWritten += 1;
      if (band.written === band.rows) job.pending.shift();
    }
  }

  // Pixels [from, to) of GL row glRow, one entry a line.
  function exportEntries(job, band, glRow, from, to) {
    var lines = [], base = (glRow - band.y0) * job.width, own = job.axes[0];
    for (var col = from; col < to; col++) {
      var i = base + col;
      var text = '{"x": ' + own.x[col] + ', "y": ' + own.y[glRow] + ', "raw_value": ' + exportRawText(job, band.raw[0], i);
      if (job.samples > 1) {
        var others = [];
        for (var s = 1; s < job.samples; s++) {
          others.push('{"x": ' + job.axes[s].x[col] + ', "y": ' + job.axes[s].y[glRow] + ', "raw_value": ' + exportRawText(job, band.raw[s], i) + "}");
        }
        text += ', "antialias_samples": [' + others.join(", ") + "]";
      }
      var k = i * 4;
      lines.push(text + ', "mapped_color": "#' + HEX_BYTE[band.colors[k]] + HEX_BYTE[band.colors[k + 1]] + HEX_BYTE[band.colors[k + 2]] + '"}');
    }
    var first = job.entries === 0;
    job.entries += lines.length;
    return (first ? "    " : ",\n    ") + lines.join(",\n    ");
  }

  // Pixel i's Output: its words summed into a double-double without loss, then written to the precision's digits.
  function exportRawText(job, raw, i) {
    if (job.words === 1) return float32Text(raw[i]);
    var at = i * job.words, hi = 0, lo = 0;
    for (var k = 0; k < job.words; k++) {
      var b = raw[at + k], s = hi + b, bb = s - hi;
      lo += (hi - (s - bb)) + (b - bb);
      hi = s;
    }
    var top = hi + lo;
    lo -= top - hi;
    hi = top;
    if (!isFinite(hi) || !isFinite(lo)) return "null";
    if (hi === 0) return "0";
    var digits = EXPORT_DIGITS[job.precision];
    if (digits <= 15) return trimNumberText(hi.toPrecision(digits));
    return trimNumberText(ShareUrl.fixedDD(hi, lo, clamp(digits - 1 - Math.floor(Math.log10(Math.abs(hi))), 0, 100)));
  }

  // The shortest text that reads back as the same float32; null for NaN or infinity, which JSON lacks.
  function float32Text(v) {
    if (!isFinite(v)) return "null";
    if (v === 0) return "0";
    for (var p = 6; p < 9; p++) {
      var text = v.toPrecision(p);
      if (Math.fround(Number(text)) === v) return trimNumberText(text);
    }
    return trimNumberText(v.toPrecision(9));
  }

  // "12.500" to "12.5", "1.20e+7" to "1.2e+7", "-0" to "0".
  function trimNumberText(text) {
    var e = text.indexOf("e"), mantissa = e === -1 ? text : text.slice(0, e);
    if (mantissa.indexOf(".") !== -1) mantissa = mantissa.replace(/0+$/, "").replace(/\.$/, "");
    if (mantissa === "-0") mantissa = "0";
    return mantissa + (e === -1 ? "" : text.slice(e));
  }

  // A number written as given, digits a double would drop included.
  function ExportNumber(text) { this.text = text; }
  function exportDecimal(hi, lo, decimals) { return new ExportNumber(trimNumberText(ShareUrl.fixedDD(hi, lo || 0, decimals))); }

  // Two-space indented JSON, as JSON.stringify(value, null, 2) writes it, plus ExportNumbers.
  function jsonText(value, indent) {
    if (value instanceof ExportNumber) return value.text;
    if (value === null || typeof value !== "object") return JSON.stringify(value === undefined ? null : value);
    var inner = indent + "  ";
    if (Array.isArray(value)) {
      if (!value.length) return "[]";
      return "[\n" + value.map(function (v) { return inner + jsonText(v, inner); }).join(",\n") + "\n" + indent + "]";
    }
    var keys = Object.keys(value);
    if (!keys.length) return "{}";
    return "{\n" + keys.map(function (k) { return inner + JSON.stringify(k) + ": " + jsonText(value[k], inner); }).join(",\n") + "\n" + indent + "}";
  }

  function snakeKeys(value) {
    if (Array.isArray(value)) return value.map(snakeKeys);
    if (!value || typeof value !== "object" || value instanceof ExportNumber) return value;
    var out = {};
    Object.keys(value).forEach(function (k) {
      out[k.replace(/[A-Z]/g, function (c) { return "_" + c.toLowerCase(); })] = snakeKeys(value[k]);
    });
    return out;
  }

  // The link's view, points with the digits the link gives them.
  function exportViewJSON(v) {
    var places = ShareUrl.centerDecimals(v.scale);
    function point(p, decimals) { return { x: exportDecimal(p.x, p.xLo, decimals), y: exportDecimal(p.y, p.yLo, decimals) }; }
    return {
      center: point(v.center, places),
      zoom: v.zoom,
      display: v.display,
      low_saturation: v.lowSaturation,
      precision: v.precision,
      speed: v.speed,
      volume: v.volume,
      inspect: v.inspect.map(function (group) {
        var decimals = group.places >= 0 ? group.places : places;
        var out = { type: group.type, a: point(group.a, decimals) };
        if (group.b) out.b = point(group.b, decimals);
        if (group.type === "line") out.count = group.count;
        if (group.type === "contour") out.points = group.points.map(function (p) { return point(p, decimals); });
        return out;
      }),
      movie: {
        keyframes: v.movie.keyframes.map(function (k) {
          return { center: point(k.center, ShareUrl.centerDecimals(k.scale)), zoom: k.zoom, step: k.step, seconds: k.seconds, friction: k.friction };
        }),
        size: { width: v.movie.size.width, height: v.movie.size.height },
        antialias: v.movie.antialias,
        loop: v.movie.loop,
      },
    };
  }

  // Everything before the first entry: created_with and the link, then the link's scene and view, then the export's own facts.
  function exportHeaderText(job) {
    var s = ShareUrl.decode(job.fragment).scene;
    var sceneJSON = snakeKeys({
      bodies: s.bodies, hinges: s.hinges, springs: s.springs, xInput: s.xInput, yInput: s.yInput, invertYInput: s.invertYInput, output: s.output,
      edgeMode: s.edgeMode, mutualGravity: s.mutualGravity, collisionsEnabled: s.collisionsEnabled, adaptiveSubsteps: PhysicsEngine.substepsOf(s), hookeSprings: !!s.hookeSprings, friction: s.friction,
      simulationSteps: s.simulationSteps, frameWidth: s.frameWidth, frameHeight: s.frameHeight,
    });
    sceneJSON.view = exportViewJSON(job.view);
    var text = jsonText({
      created_with: "chaosaccelerator.com",
      link: EXPORT_LINK_BASE + job.fragment,
      scene: sceneJSON,
      metadata: {
        exported_at: new Date().toISOString(),
        width: job.width,
        height: job.height,
        antialiasing: job.samples > 1,
        simulation_step: job.step,
        precision: job.precision,
        precision_name: PRECISION_LABELS[job.precision],
        pixel_size: job.scale / job.height,
        gpu: gpuRendererName || null,
      },
    }, "");
    return text.slice(0, -2) + ',\n  "outputs": [\n';
  }

  function finishExport(job) {
    var blob = new Blob([exportHeaderText(job)].concat(job.blobs, job.parts, ["\n  ]\n}\n"]), { type: "application/json" });
    endExport(null);
    job.file.save(blob).catch(function (err) { global.AppMessage.alert("Saving failed: " + ((err && err.message) || err)); });
  }

  // Stops the export, finished or not, and frees what it held; `message` says why when it stopped early.
  function endExport(message) {
    var job = exportJob;
    if (!job) return;
    exportJob = null;
    if (job.fence) gl.deleteSync(job.fence);
    freeTarget(job.rawTarget);
    freeTarget(job.color);
    freeTarget(job.average);
    releaseSliceState("export");
    movieExportProgress.hidden = true;
    btnMovieExport.hidden = false;
    if (message) global.AppMessage.toast(message);
  }

  // Drawing and writing count half each.
  function showExportProgress(job) {
    var rows = Math.min(job.bandRows, job.height - job.band * job.bandRows);
    var inSample = job.singleDraw ? job.row / rows
      : (job.chunk + (job.slice ? job.slice.done / Math.max(1, job.step) : 0)) / Math.ceil(job.width / job.chunkCols);
    var drawn = job.band < job.bands ? job.band * job.bandRows + rows * (job.sample + inSample) / job.samples : job.height;
    var percent = Math.floor(clamp((drawn + job.rowsWritten) / (2 * job.height), 0, 1) * 100);
    movieExportText.textContent = "Exporting raw data: " + percent + "% of about " + formatBytes(job.estimate);
    movieExportBar.style.width = percent + "%";
  }

  // ---- One finished picture, on request ----
  //
  // The movie player asks: show THIS view at THIS step, render fully, and call
  // `onDone` in the same task as the finishing draw (no preserved drawing buffer).
  // Delivered only at the view's precision: a float32 stand-in's picture is held back until the build lands.
  var stillJob = null;
  function deliverStill() {
    if (!stillJob) return;
    var wanted = pickPrecision();
    if (effectivePrecision() !== wanted && precisionPending(wanted)) return;
    if (samplePrecisionHolds()) return;
    if (bounceMaxProbe.sync && bounceMaxProbe.key === bounceMaxViewKey()) return; // its color scale is still being measured
    var job = stillJob;
    stillJob = null;
    job.onDone(canvas);
  }
  // spec: { center: { x, xLo, y, yLo }, scale, step, antialias, width, height, friction, colorScale }; no width and height: the window's size.
  // friction: a fraction; absent draws at the scene's. colorScale: a colorScale() to draw at; absent measures the view.
  global.FractalGrid.renderStill = function (spec, onDone) {
    heldColorScale = spec.colorScale == null ? null : spec.colorScale;
    if (heldColorScale !== null) bounceMaxValue = heldColorScale;
    stillFriction = spec.friction == null ? null : PhysicsEngine.frictionOf({ friction: spec.friction });
    if (stillFriction !== null && !frictionUniform && stillFriction !== PhysicsEngine.frictionOf(scene)) global.FractalGrid.useFrictionUniform();
    stillJob = { antialias: spec.antialias !== false, onDone: onDone };
    stillSize = spec.width > 0 && spec.height > 0 ? { width: spec.width, height: spec.height } : null;
    resizeCanvas();
    stopTimelineClock();
    unlinkMapWhereItIs();
    view.center.x = spec.center.x; view.center.xLo = spec.center.xLo || 0;
    view.center.y = spec.center.y; view.center.yLo = spec.center.yLo || 0;
    view.scale = clamp(spec.scale, MIN_SCALE, MAX_SCALE);
    timeline.step = clamp(Math.round(spec.step), 0, simulationSteps);
    timeline.stateKey = null;
    updateZoomReadout();
    updateTimelineUI();
    markDirty();
  };

  // The precision renderStill(spec) draws at, with its cost over float32, for the movie player's time estimate.
  global.FractalGrid.stillPrecision = function (spec) {
    var spacing = clamp(spec.scale, MIN_SCALE, MAX_SCALE) / (spec.height || referenceHeightPx());
    var precision = precisionMode === "auto" ? precisionForSpacing(spacing, spec.center) : precisionMode;
    if (precisionMode === "auto" && samplePrecisionOn) precision = sampledRaise(spec.center.x, spec.center.y, spacing, precision);
    return { name: precision, slowdown: PRECISION_SLOWDOWN[precision] || 1 };
  };

  // The Inspect tab's sounds, voice by voice in its order: each point's pitch, the steps it bounces on, and the
  // step it stops at an edge on, if it does.
  function inspectVoices(groups) {
    var entries = [];
    groups.forEach(function (group) { entries = entries.concat(group.points); });
    var freqs = PhysicsSound.chordFrequencies(entries.length);
    return entries.map(function (entry, i) {
      var last = entry.effectiveMaxStep - 1;
      return {
        freq: freqs[i], bounces: (entry.bounceEvents || []).filter(function (e) { return e <= last; }),
        warps: (entry.warpEvents || []).filter(function (e) { return e <= last; }), edgeStep: entry.wrapOverride ? last : null,
      };
    });
  }

  // The latest final frame among locked points: how long the Inspect tab plays them.
  function lockedClockCeiling(groups) {
    var ceiling = 1;
    groups.forEach(function (group) {
      group.points.forEach(function (entry) { ceiling = Math.max(ceiling, entry.effectiveMaxStep); });
    });
    return ceiling;
  }

  // What the Inspect tab is playing, for a movie of it (FractalGrid.inspectTab on the player's page). Positions are float32.
  function inspectTabSnapshot(link) {
    return {
      link: link,
      steps: lockedClockCeiling(inspectedGroups),
      stepsPerSecond: hoverStepsPerSecond(),
      tails: traceTailsOn(),
      groups: inspectedGroups.map(function (group) {
        return {
          type: group.type,
          points: group.points.map(function (entry) {
            var rows = entry.trajectory, bodies = rows.length ? rows[0].length : 0;
            var packed = new Float32Array(rows.length * bodies * 4), k = 0;
            rows.forEach(function (row) {
              for (var i = 0; i < bodies; i++) {
                packed[k++] = row[i].x; packed[k++] = row[i].y; packed[k++] = row[i].angle; packed[k++] = row[i].half;
              }
            });
            return { color: entry.color, effectiveMaxStep: entry.effectiveMaxStep, wrapOverride: entry.wrapOverride, bounceEvents: entry.bounceEvents || [], warpEvents: entry.warpEvents || [], bodies: bodies, trajectory: packed };
          }),
        };
      }),
    };
  }
  function unpackInspectGroups(groups) {
    return groups.map(function (group) {
      return {
        type: group.type,
        points: group.points.map(function (point) {
          var rows = [], data = point.trajectory;
          for (var k = 0; k < data.length;) {
            var row = [];
            for (var i = 0; i < point.bodies; i++, k += 4) row.push({ x: data[k], y: data[k + 1], angle: data[k + 2], half: data[k + 3] });
            rows.push(row);
          }
          return { color: point.color, effectiveMaxStep: point.effectiveMaxStep, wrapOverride: point.wrapOverride, bounceEvents: point.bounceEvents, warpEvents: point.warpEvents || [], trajectory: rows };
        }),
      };
    });
  }

  // The Inspect tab's locked points for a movie: a snapshot's, or this page's own once a link's are rebuilt (null
  // until then). draw() paints step `step` as the preview does, scaled up from its size, lines and all. look:
  // { background: "plain" (the preview's), "grid" (the editor's over that) or "black", trail }.
  global.FractalGrid.inspectTab = function (snapshot, look) {
    if (!snapshot && (pendingInspect || lockJob)) return null;
    var groups = snapshot ? unpackInspectGroups(snapshot.groups) : inspectedGroups;
    var background = look && look.background, fade = !!look && look.trail === "fade";
    var fill = background === "black" ? "#000" : global.getComputedStyle(hoverCanvas.parentNode).backgroundColor;
    var steps = snapshot ? snapshot.steps : lockedClockCeiling(groups);
    var bodyColors = movieBodyColors(groups);
    var noTrail = !!look && look.trail === "none", tails = noTrail ? null : movieTailRuns(groups, bodyColors);
    var cells = isBasinOutput() ? basinCells() : null, hidden = cells ? basinMarkers() : null;
    var sticky = PhysicsEngine.edgeModeOf(scene) === "sticky";
    return {
      points: groups.reduce(function (n, group) { return n + group.points.length; }, 0),
      aspect: scene.frameWidth && scene.frameHeight ? scene.frameWidth / scene.frameHeight : HOVER_VIEW_W / HOVER_VIEW_H,
      steps: steps,
      stepsPerSecond: snapshot ? snapshot.stepsPerSecond : hoverStepsPerSecond(),
      // The pause on the last frame before the tab loops.
      endHoldSeconds: REPLAY_LOOP_DELAY_MS / 1000,
      voices: inspectVoices(groups),
      draw: function (ctx, width, height, step) {
        var k = width / HOVER_VIEW_W;
        var savedCtx = hoverCtx, savedFit = hoverFit, savedGroups = inspectedGroups;
        hoverCtx = ctx;
        hoverFit = fitScene(width / k, height / k, sticky ? 1 : MOVIE_ZOOM_OUT);
        inspectedGroups = groups;
        if (snapshot || noTrail) traceTailsOverride = !noTrail && !!snapshot.tails;
        movieHidden = hidden;
        movieSpringColor = cells ? BASIN_MOVIE_GREY : null;
        builderLook = !!bodyColors && bodyColors.some(function (c) { return c && c.builder; });
        springWide = MOVIE_SPRING_WIDE;
        arrowView = sticky ? null : { x: -hoverFit.offsetX / hoverFit.scale, y: -hoverFit.offsetY / hoverFit.scale,
          width: width / k / hoverFit.scale, height: height / k / hoverFit.scale };
        try {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, width, height);
          ctx.setTransform(k * hoverFit.scale, 0, 0, k * hoverFit.scale, k * hoverFit.offsetX, k * hoverFit.offsetY);
          if (sticky) drawFrameBoundary();
          drawTraceTails(step, null);
          if (tails) drawMovieTails(tails, step, steps, fade);
          drawInspectedAtStep(step, bodyColors);
          groups.forEach(function (group) {
            group.points.forEach(function (entry) {
              var rows = inspectedRowAt(entry, step);
              if (rows) drawMovieHinges(rows);
            });
          });
          if (!cells) drawHoverBasins();
          // The backdrop goes under the drawing.
          ctx.globalCompositeOperation = "destination-over";
          if (cells) drawBasinCells(cells);
          else if (background === "grid") {
            var x0 = -hoverFit.offsetX / hoverFit.scale, y0 = -hoverFit.offsetY / hoverFit.scale;
            PhysicsUI.drawGridOver(ctx, scene.frameWidth, scene.frameHeight, x0, y0, x0 + width / k / hoverFit.scale, y0 + height / k / hoverFit.scale);
          }
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillStyle = fill;
          ctx.fillRect(0, 0, width, height);
        } finally {
          ctx.globalCompositeOperation = "source-over";
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          hoverCtx = savedCtx;
          hoverFit = savedFit;
          inspectedGroups = savedGroups;
          traceTailsOverride = null;
          movieHidden = null;
          movieSpringColor = null;
          builderLook = false;
          springWide = 1;
          arrowView = null;
        }
      },
    };
  };

  // The Inspect replay of `world` (double-double) at `precision`, for the movie player's overlay, or null if the
  // scene has no bodies. draw() paints Map Evolution frame `frame` into the player's canvas as the preview would.
  global.FractalGrid.inspection = function (world, precision) {
    var replay = replayAt(world, precision);
    if (!replay.trajectory.length) return null;
    return {
      aspect: scene.frameWidth && scene.frameHeight ? scene.frameWidth / scene.frameHeight : HOVER_VIEW_W / HOVER_VIEW_H,
      // The run's length, and how fast Inspect plays it at 1x.
      steps: replay.trajectory.length,
      stepsPerSecond: 1000 / HOVER_MS_PER_FRAME,
      draw: function (ctx, width, height, frame) {
        // Frame N is the state after N steps: row N - 1.
        var shown = replayFrame(replay, Math.max(0, frame - 1));
        // The preview's drawing goes to hoverCtx at hoverFit: pointed at the player's canvas for this one frame.
        var savedCtx = hoverCtx, savedFit = hoverFit;
        hoverCtx = ctx;
        hoverFit = fitScene(width, height);
        try {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, width, height);
          ctx.setTransform(hoverFit.scale, 0, 0, hoverFit.scale, hoverFit.offsetX, hoverFit.offsetY);
          drawFrameBoundary();
          drawReplayFrame(replay, shown);
          drawHoverBasins();
          // Under the drawing, as inspectTab's.
          ctx.globalCompositeOperation = "destination-over";
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillStyle = replayBackground(replay, shown);
          ctx.fillRect(0, 0, width, height);
        } finally {
          ctx.globalCompositeOperation = "source-over";
          hoverCtx = savedCtx;
          hoverFit = savedFit;
        }
      },
    };
  };

  // ---- The address bar ----
  //
  // A link carries this page's view as well as the scene (share-url.js; transition.js decides when it is read and written).

  // Inspections a link asked for, not yet rebuilt, with a/b WORLD points so panning first doesn't move them.
  var pendingInspect = null;
  var pendingInspectFrames = 0;

  function describeInspectGroup(group) {
    if (group.type === "point") return { type: "point", a: group.points[0].worldPoint, places: group.places };
    if (group.type === "line") return { type: "line", a: group.startWorld, b: group.endWorld, count: group.sampleCount, places: group.places };
    if (group.type === "grid") return { type: "grid", a: group.startWorld, b: group.endWorld, size: group.size, places: group.places };
    return { type: "contour", a: group.startWorld, b: group.endWorld, points: group.contourPoints, places: group.places };
  }

  // One group at a time (each a lock job), once the view's precision is built (the float32 stand-in can't tell a deep
  // zoom's points apart) and the map has drawn a first picture with it, or PENDING_INSPECT_MAX_FRAMES have passed.
  var PENDING_INSPECT_MAX_FRAMES = 30;
  function pumpPendingInspect() {
    if (!pendingInspect || lockJob) return;
    var wanted = pickPrecision();
    if (effectivePrecision() !== wanted && precisionPending(wanted)) { pendingInspectFrames = 0; return; }
    if (++pendingInspectFrames < (viewPictured ? 3 : PENDING_INSPECT_MAX_FRAMES)) return;
    var next = pendingInspect.shift();
    if (!pendingInspect.length) pendingInspect = null;
    if (next.type === "point") lockPointAt(next.a, next.places, next);
    else if (next.type === "line") lockLineOfPoints(next.a, next.b, next.count, next.places, next);
    else if (next.type === "grid") lockGridOfPoints(next.a, next.b, next.size, next.places, next);
    else lockContourOfPoints(next.points, next.places, next);
    if (pendingInspect) return;
    if (linkCapToast === "owed") toastInspectFull(false, next);
    // A last group that failed to lock leaves the button as it was.
    updateMovieInspectButton();
  }

  // The scene as run here (its own Simulation Duration) and the view; inspection points as view-heights from the center, pending included.
  global.FractalGrid.shareState = function () {
    var shared = {};
    Object.keys(scene).forEach(function (k) { shared[k] = scene[k]; });
    shared.simulationSteps = simulationSteps;
    var locking = [lockJob].concat(lockQueue).reduce(function (all, job) { return job ? all.concat(job.describe) : all; }, []);
    var inspect = inspectedGroups.map(describeInspectGroup).concat(locking, pendingInspect || []);
    return {
      scene: shared,
      view: {
        center: { x: view.center.x, xLo: view.center.xLo, y: view.center.y, yLo: view.center.yLo },
        scale: view.scale,
        zoom: DEFAULT_SCALE / view.scale,
        // Color Zoom only shows in Standard (colorMap): "colorzoom" only when that is the picture on screen.
        display: colorZoomEnabled && displayMode.value === "standard" ? "colorzoom" : displayMode.value,
        lowSaturation: lowSaturationEnabled,
        precision: precisionMode,
        samplePrecision: samplePrecisionOn,
        speed: playbackSpeed,
        volume: PhysicsSound.getVolume(),
        inspect: inspect,
        movie: {
          keyframes: movie.keyframes.map(function (k) {
            // null leaves the scene's friction: a hidden field never changes a render.
            var friction = movieFrictionEnabled && k.friction !== PhysicsEngine.frictionOf(scene) ? k.friction : null;
            return { center: k.center, scale: k.scale, zoom: DEFAULT_SCALE / k.scale, step: k.step, seconds: k.seconds, friction: friction };
          }),
          size: movie.size,
          antialias: movie.antialias,
          loop: movie.loop,
        },
      },
    };
  };

  // The way back in for a ShareUrl.decode view (every field present and typed), right after the link's scene reset everything.
  global.FractalGrid.applyShareView = function (shared) {
    dockSuppressPin = true;
    scheduleDockLayout(false);
    view.center.x = shared.center.x; view.center.xLo = shared.center.xLo;
    view.center.y = shared.center.y; view.center.yLo = shared.center.yLo;
    view.scale = clamp(DEFAULT_SCALE / shared.zoom, MIN_SCALE, MAX_SCALE);

    colorZoomEnabled = shared.display === "colorzoom" && !isBasinOutput();
    colorZoomCheckbox.checked = colorZoomEnabled;
    lowSaturationEnabled = shared.lowSaturation === true;
    lowSaturationCheckbox.checked = lowSaturationEnabled;
    setDisplayMode(colorZoomEnabled ? DISPLAY_MODES[0] : displayModeByValue(shared.display));

    // Left out of the link: the viewer's own setting stays. A rung this browser can't build (PRECISION_LADDER) becomes Auto.
    if (shared.precision !== undefined) {
      precisionMode = (shared.precision === "auto" || PRECISION_LADDER.indexOf(shared.precision) !== -1) ? shared.precision : "auto";
      if (precisionSelect) precisionSelect.value = precisionMode;
    }
    if (shared.samplePrecision !== undefined) setSamplePrecision(shared.samplePrecision);
    if (shared.speed !== undefined) setPlaybackSpeed(shared.speed);
    if (shared.volume !== undefined) PhysicsSound.setVolume(shared.volume);

    clearInspected();
    var groups = shared.inspect.map(function (group) {
      return {
        type: group.type,
        a: group.a,
        b: group.b || null,
        places: group.places,
        count: clamp(group.count || 0, 2, INSPECT_LINE_SAMPLE_MAX),
        size: gridSizeOf(group.size || 0),
        points: group.points || null,
      };
    });
    pendingInspect = groups.length ? groups : null;
    pendingInspectFrames = 0;
    linkCapToast = null;

    movie.keyframes = shared.movie.keyframes.map(function (k) {
      return {
        center: k.center,
        scale: clamp(DEFAULT_SCALE / k.zoom, MIN_SCALE, MAX_SCALE),
        step: clamp(k.step, 0, maxKeyframeStep()),
        seconds: k.seconds,
        friction: k.friction == null ? PhysicsEngine.frictionOf(scene) : PhysicsEngine.frictionOf({ friction: k.friction }),
      };
    });
    // A link with friction in it shows the fields, so Back from the player never hides them.
    if (shared.movie.keyframes.some(function (k) { return k.friction != null; })) {
      movieFrictionCheckbox.checked = true;
      movieFrictionEnabled = true;
    }
    movie.size = shared.movie.size;
    movie.antialias = shared.movie.antialias;
    movie.loop = shared.movie.loop;
    updateMovieUI();

    updateZoomReadout();
    markDirty();
  };

  // ---- Performance settings: the controls ----
  //
  // Values and presets live at the top of boot. The slider is an OUTPUT too: Low and
  // High set every control; Custom can't be chosen and is never stored, only derived (perfPresetNow).
  var perfPresetSlider = document.getElementById("perf-preset-slider");
  var perfPresetLabels = Array.prototype.slice.call(document.querySelectorAll(".perf-preset-labels [data-preset]"));
  var antialiasCheckbox = document.getElementById("antialias-checkbox");
  var perfDprSelect = document.getElementById("perf-dpr-select");
  var perfDprReadout = document.getElementById("perf-dpr-readout");
  var perfFrameSelect = document.getElementById("perf-frame-select");
  var perfDrawSelect = document.getElementById("perf-draw-select");
  var perfPlaybackMemorySelect = document.getElementById("perf-playback-memory-select");
  var perfGestureCheckbox = document.getElementById("perf-gesture-checkbox");
  var perfTransitionsCheckbox = document.getElementById("perf-transitions-checkbox");
  var perfDropShadowCheckbox = document.getElementById("perf-drop-shadow-checkbox");
  var perfReadoutCheckbox = document.getElementById("perf-readout-checkbox");
  var perfReadoutEl = document.getElementById("perf-readout");
  var PERF_PRESET_STOPS = { low: 0, custom: 1, high: 2 };
  var PERF_PRESET_NAMES = { low: "Low Performance Devices", custom: "Custom", high: "High Performance Devices" };
  // Right-hand resolution handle for an endStride of 2. Not computed from the ladder's
  // length, which changes with the canvas; 90 rounds to "one short of the end" for 6-14 levels.
  var RESOLUTION_SLIDER_FOR_STRIDE = { 1: "100", 2: "90" };

  function perfValuesNow() {
    return {
      startAtCoarsest: Number(resolutionMinSlider.value) === 0,
      endStride: sliderValueToStride(Number(resolutionMaxSlider.value)),
      antialias: perf.antialias,
      reuse: reuseEnabled,
      maxDpr: perf.maxDpr,
      frameMs: perf.frameMs,
      drawMs: perf.drawMs,
      playbackMB: perf.playbackMB,
      gestureFirst: perf.gestureFirst,
      noTransitions: perf.noTransitions,
      dropShadow: perf.dropShadow,
    };
  }
  function perfPresetNow() {
    var now = perfValuesNow();
    var names = ["low", "high"];
    for (var i = 0; i < names.length; i++) {
      var p = PERF_PRESETS[names[i]];
      if (now.startAtCoarsest && now.endStride === p.endStride &&
          now.antialias === p.antialias && now.reuse === p.reuse && now.maxDpr === p.maxDpr &&
          now.frameMs === p.frameMs && now.playbackMB === p.playbackMB && now.gestureFirst === p.gestureFirst &&
          now.noTransitions === p.noTransitions && now.dropShadow === p.dropShadow &&
          // A control this GPU can't use (drawLengthLocked) can't keep the slider off a preset.
          (drawLengthLocked || now.drawMs === p.drawMs)) return names[i];
    }
    return "custom";
  }

  function syncPerfPresetUI() {
    if (!perfPresetSlider) return; // called from a run that began before the card was wired
    antialiasCheckbox.checked = perf.antialias;
    perfDprSelect.value = String(perf.maxDpr);
    perfFrameSelect.value = String(perf.frameMs);
    perfDrawSelect.value = String(drawLengthLocked ? SLICE_TARGET_BASE_MS : perf.drawMs);
    perfPlaybackMemorySelect.value = String(perf.playbackMB);
    perfGestureCheckbox.checked = perf.gestureFirst;
    perfTransitionsCheckbox.checked = !perf.noTransitions;
    perfDropShadowCheckbox.checked = perf.dropShadow;
    var devDpr = window.devicePixelRatio || 1, dpr = gridDpr();
    perfDprReadout.textContent = (Math.round(dpr * 100) / 100) + "×" + (dpr < devDpr ? " of " + (Math.round(devDpr * 100) / 100) + "×" : "");
    var preset = perfPresetNow();
    perfPresetSlider.value = String(PERF_PRESET_STOPS[preset]);
    perfPresetSlider.setAttribute("aria-valuetext", PERF_PRESET_NAMES[preset]);
    perfPresetLabels.forEach(function (el) { el.classList.toggle("is-current", el.getAttribute("data-preset") === preset); });
  }

  function setPerfMaxDpr(v) {
    if (v === perf.maxDpr) return;
    perf.maxDpr = v;
    resizeCanvas(); // a different backing store, if this display is past the cap
    markDirty();
  }
  function setPerfFrameMs(v) {
    if (v === perf.frameMs) return;
    perf.frameMs = v;
    ladderBudgets = {};
    ladderBudget = budgetFor(effectivePrecision(), wantedVariant());
    markDirty();
  }
  function setPerfDrawMs(v) {
    if (v === perf.drawMs) return;
    perf.drawMs = v;
    // Calibrated against the old length, as was whether float32 needs slicing (f32StepMs is the GPU's and stays).
    sliceSteps = {};
    sliceCalibrated = {};
    sliceTooHeavy = {};
    substepCaps = {};
    progressive.tile = null;
    progressive.tileX = 0;
    ladderBudgets = {};
    ladderBudget = budgetFor(effectivePrecision(), wantedVariant());
    updatePrecisionReadout();
    markDirty();
  }
  function setPerfPlaybackMB(v) {
    if (v === perf.playbackMB) return;
    perf.playbackMB = v;
    releasePlaybackTextures();
    markDirty();
  }
  function setPerfAntialias(on) {
    on = !!on;
    if (on === perf.antialias) return;
    perf.antialias = on;
    markDirty();
  }

  function applyPerfValues(p) {
    resolutionMinSlider.value = "0";
    resolutionMaxSlider.value = RESOLUTION_SLIDER_FOR_STRIDE[p.endStride] || "100";
    setPerfAntialias(p.antialias);
    setReuseEnabled(p.reuse);
    setPerfMaxDpr(p.maxDpr);
    setPerfFrameMs(p.frameMs);
    setPerfDrawMs(p.drawMs);
    setPerfPlaybackMB(p.playbackMB);
    perf.gestureFirst = !!p.gestureFirst; // read fresh every frame; nothing to set in motion
    perf.noTransitions = !!p.noTransitions;
    perf.dropShadow = !!p.dropShadow;
    applyDropShadow(perf.dropShadow);
    setPrecisionMode(p.precision);
    markDirty();
    updateResolutionBoundsUI();
    syncPerfPresetUI();
  }
  function applyPerfPreset(name) {
    if (!PERF_PRESETS[name]) { syncPerfPresetUI(); return; }
    applyPerfValues(PERF_PRESETS[name]); // even when the slider already reads it: precision is outside the match
  }

  // The middle is fine to drag through but not to stop on: released there, it goes back to where the controls put it.
  perfPresetSlider.addEventListener("input", function () {
    var stop = Number(perfPresetSlider.value);
    if (stop === PERF_PRESET_STOPS.low) applyPerfPreset("low");
    else if (stop === PERF_PRESET_STOPS.high) applyPerfPreset("high");
  });
  perfPresetSlider.addEventListener("change", syncPerfPresetUI);
  // From the keyboard the middle would be a wall, so the arrows step over it.
  perfPresetSlider.addEventListener("keydown", function (e) {
    var toward = { ArrowLeft: "low", ArrowDown: "low", Home: "low", ArrowRight: "high", ArrowUp: "high", End: "high" }[e.key];
    if (!toward) return;
    e.preventDefault();
    applyPerfPreset(toward);
  });
  perfPresetLabels.forEach(function (el) {
    var name = el.getAttribute("data-preset");
    if (name === "custom") return;
    el.addEventListener("click", function () { applyPerfPreset(name); });
  });

  antialiasCheckbox.addEventListener("change", function () { setPerfAntialias(antialiasCheckbox.checked); syncPerfPresetUI(); });
  perfDprSelect.addEventListener("change", function () { setPerfMaxDpr(Number(perfDprSelect.value)); syncPerfPresetUI(); });
  perfFrameSelect.addEventListener("change", function () { setPerfFrameMs(Number(perfFrameSelect.value)); syncPerfPresetUI(); });
  perfDrawSelect.addEventListener("change", function () { setPerfDrawMs(Number(perfDrawSelect.value)); syncPerfPresetUI(); });
  perfPlaybackMemorySelect.addEventListener("change", function () { setPerfPlaybackMB(Number(perfPlaybackMemorySelect.value)); syncPerfPresetUI(); });
  perfGestureCheckbox.addEventListener("change", function () { perf.gestureFirst = perfGestureCheckbox.checked; syncPerfPresetUI(); });
  perfTransitionsCheckbox.addEventListener("change", function () { perf.noTransitions = !perfTransitionsCheckbox.checked; syncPerfPresetUI(); });
  perfDropShadowCheckbox.addEventListener("change", function () {
    perf.dropShadow = perfDropShadowCheckbox.checked;
    applyDropShadow(perf.dropShadow);
    syncPerfPresetUI();
  });
  // Held at its first stop on an Apple GPU (sliceTargetMs): shown, not offered.
  if (drawLengthLocked) perfDrawSelect.disabled = true;

  // Picture reuse is the one setting perf couldn't take from its control at the top of boot. Before the first frame.
  setReuseEnabled(reusePictureCheckbox.checked);
  updateResolutionBoundsUI();
  syncPerfPresetUI();

  // ---- The performance readout ----
  //
  // Nerd Stats: text over the map, meant to be screenshotted from a device
  // without a debugger, so it favors WHY a render is slow. Gathered whether or not showing (perfStats).
  var PERF_READOUT_INTERVAL_MS = 250;
  var perfReadoutShown = perfReadoutCheckbox.checked; // off, unless switched on from the builder page
  var perfReadoutAt = 0;
  var perfFrame = { lastAt: 0, ms: 0 };

  function beginPerfRun() {
    perfStats.run = {
      startedAt: performance.now(), steps: renderedSteps(), spent: 0,
      firstPictureAt: 0, levels: [], lastStride: 0, aa: [], aaSeen: 0, doneAt: 0,
    };
    perfStats.workFrameMaxMs = 0;
    perfStats.busyWaits = 0;
  }
  function notePerfRunProgress() {
    var run = perfStats.run;
    if (!run || run.doneAt) return;
    var t = performance.now() - run.startedAt;
    run.spent += ladderBudget.lastSpent || 0;
    if (progressive.accumStride > 0) {
      if (!run.firstPictureAt) run.firstPictureAt = t;
      if (progressive.accumStride !== run.lastStride) {
        run.lastStride = progressive.accumStride;
        run.levels.push({ stride: progressive.accumStride, t: t });
      }
    }
    if (progressive.aaSample > run.aaSeen) {
      run.aaSeen = progressive.aaSample;
      // aaSample n means sample n is being averaged in: n - 1 are done.
      if (progressive.aaSample > 1) run.aa.push({ n: progressive.aaSample - 1, t: t });
    }
    if (progressive.complete) run.doneAt = t;
  }

  function perfSeconds(ms) { return ms >= 9950 ? Math.round(ms / 1000) + "s" : (ms / 1000).toFixed(ms < 995 ? 2 : 1) + "s"; }
  function perfCount(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + "G";
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M";
    if (n >= 1e4) return Math.round(n / 1e3) + "k";
    return String(Math.round(n));
  }
  function perfReadoutText(now) {
    var precision = effectivePrecision();
    // Read what's measured, NOT f32NeedsSlicing(), which measures (blocking) when it hasn't.
    var stepMs = f32StepMs[wantedVariant()];
    var sliced = precision !== "f32" || (stepMs !== undefined && stepMs * simulationSteps > f32SingleDrawLimitMs());
    var lines = [];
    var gpu = gpuRendererName.replace(/^ANGLE \((.*)\)$/, "$1");
    if (gpu.length > 44) gpu = gpu.slice(0, 43) + "…";
    lines.push("gpu    " + (gpu || "?"));
    lines.push("       timer " + (gpuTimer.ext ? "yes" : "no") + " · attach " + MAX_STATE_ATTACHMENTS +
      " · parallel-compile " + (parallelCompileExt ? "yes" : "no"));
    var devDpr = window.devicePixelRatio || 1;
    lines.push("view   " + canvas.width + "×" + canvas.height + " @" + (Math.round(gridDpr() * 100) / 100) +
      " (display " + (Math.round(devDpr * 100) / 100) + ") · " + renderedSteps() + " steps · " + precision);

    var path = sliced ? "sliced" : "single draw";
    if (sliced) {
      var perDraw = sliceSteps[precision], tile = progressive.tile;
      path += perDraw ? " · " + (tile ? tile.perDraw + "/" : "") + perDraw + " steps/draw" +
        (sliceCalibrated[precision] && sliceCalibrated[precision] !== perDraw ? " (was " + sliceCalibrated[precision] + ")" : "") : " · calibrating";
      if (tile) path += " · tile " + tile.spec.cols + "×" + tile.spec.rows;
      var slicedEntry = playbackGpu.programs[precision];
      if (!slicedEntry || slicedEntry.status === "building") path += " · programs building";
      else if (slicedEntry.status !== "ready") path += " · programs " + slicedEntry.status;
    }
    lines.push("path   " + path);
    lines.push("       draw ≤" + sliceTargetMs() + "ms" + (drawLengthLocked ? " (fixed)" : "") +
      (stepMs !== undefined ? " · f32 step " + stepMs.toFixed(4) + "ms → run " + (stepMs * simulationSteps).toFixed(1) + "ms" : "") +
      (perfStats.sliceStepMs > 0 && sliced ? " · slice step " + perfStats.sliceStepMs.toFixed(4) + "ms" : ""));

    lines.push("frame  " + (perfStats.workFrameMs > 0 ? perfStats.workFrameMs.toFixed(1) + "ms work (max " + Math.round(perfStats.workFrameMaxMs) + ")" : "idle") +
      " · page " + perfFrame.ms.toFixed(1) + "ms · display " + displayPeriodMs.toFixed(1) + "ms" +
      (perfStats.gpuMs > 0 ? " · gpu " + perfStats.gpuMs.toFixed(1) + "ms" : ""));
    var b = ladderBudget;
    lines.push("budget " + perfCount(b.budget) + " px/frame" + (b.budget <= b.min * 1.5 ? " (AT FLOOR " + b.min + ")" : "") +
      " · target " + Math.round(frameTargetMs(now)) + "ms · " + perfStats.drawsLastFrame + " draws/frame");
    lines.push("input  " + (now - perfStats.presentOnlyAt < 400 ? "GESTURE, moving the picture, rendering nothing" :
      perf.gestureFirst ? (reuseEnabled ? "gestures first" : "gestures first (needs Reuse Last Picture)") : "renders through gestures") +
      (perf.frameMs > 0 ? " · gpu waits " + perfStats.busyWaits : "") +
      (reuse.run ? (reuse.run.exact ? " · reusing " + Math.round(reuse.run.coverage * 100) + "%" : " · preview only") : ""));

    var run = perfStats.run;
    if (run) {
      var elapsed = run.doneAt || (performance.now() - run.startedAt);
      var parts = [];
      if (run.firstPictureAt) parts.push("first " + perfSeconds(run.firstPictureAt));
      run.levels.slice(-4).forEach(function (l) { parts.push(describeStride(l.stride).replace(" sim/px", "/px") + " " + perfSeconds(l.t)); });
      run.aa.forEach(function (a) { parts.push("aa" + a.n + " " + perfSeconds(a.t)); });
      lines.push("run    " + (parts.join(" · ") || "starting") + (run.doneAt ? " · DONE " + perfSeconds(run.doneAt) : " · " + perfSeconds(elapsed) + "…"));
      lines.push("rate   " + (elapsed > 50 ? perfCount(run.spent * Math.max(run.steps, 1) / (elapsed / 1000)) + " px·steps/s" : "…") +
        " · stop at " + describeStride(endStride()) + (antialiasWanted() && endStride() <= 1 ? " + aa" : "") + (reuseEnabled ? " · reuse" : ""));
    }
    lines.push("build  " + perfStats.builds + " programs " + Math.round(perfStats.buildMs) + "ms (last " + Math.round(perfStats.lastBuildMs) + ")" +
      " · calibrate " + Math.round(perfStats.calibrationMs) + "ms");
    lines.push("doing  " + gpuActivity.what + (gpuActivity.at ? " (" + Math.round(performance.now() - gpuActivity.at) + "ms ago)" : ""));
    lines.push("stall  long task max " + Math.round(longTask.longestMs) + "ms" + (longTask.lastMs > 0 ? " · last " + Math.round(longTask.lastMs) + "ms " + msText(performance.now() - longTask.lastAt) + " ago" : ""));
    var loss = contextLossLog[contextLossLog.length - 1];
    if (loss) lines = lines.concat(describeContextLoss(loss, contextLossLog.length));
    lines = lines.concat(global.AppMessage.readoutLines());
    return lines.join("\n");
  }
  function updatePerfReadout(now) {
    if (perfFrame.lastAt > 0) {
      var dt = now - perfFrame.lastAt;
      if (dt > 0 && dt < 1000) perfFrame.ms = perfFrame.ms > 0 ? perfFrame.ms * 0.9 + dt * 0.1 : dt;
    }
    perfFrame.lastAt = now;
    if (!perfReadoutShown || now - perfReadoutAt < PERF_READOUT_INTERVAL_MS) return;
    perfReadoutAt = now;
    try {
      perfReadoutEl.textContent = perfReadoutText(now);
    } catch (err) {
      // A readout must never be what stops the render loop it is reporting on.
      perfReadoutEl.textContent = "readout: " + (err && err.message || err);
    }
  }
  function setPerfReadoutShown(on) {
    perfReadoutShown = !!on;
    perfReadoutCheckbox.checked = perfReadoutShown;
    perfReadoutEl.hidden = !perfReadoutShown;
    debugCopyBtn.hidden = !perfReadoutShown && debugLogEl.hidden;
    perfReadoutAt = 0;
  }
  perfReadoutCheckbox.addEventListener("change", function () { setPerfReadoutShown(perfReadoutCheckbox.checked); });
  setPerfReadoutShown(perfReadoutShown);

  // ---- The dock: where the menus live in the small-window layout ----
  //
  // In the small-window layout (LayoutMode.isMobile) the menus move into a dock
  // along the bottom edge (right edge on its side): buttons into a tab bar, the
  // open card into a sheet. MOVED, not rebuilt: makeMenu holds the elements by
  // reference and every listener is on them. One card at a time. No Movie tab:
  // its card stays in the hidden right column, shut on the way in, keyframes intact.
  var gridViewEl = document.getElementById("grid-view");
  var dockSheetEl = document.getElementById("grid-dock-sheet");
  var dockTabsEl = document.getElementById("grid-dock-tabs");
  var dockMenus = [inspectMenu, statsMenu, displayMenu, playbackMenu, settingsMenu];
  var dockActive = false;
  var DOCK_MAX_SHARE = 0.5;
  // True from a programmatic view reset until the dock settles: that resize re-frames about the center, no corner pin.
  var dockSuppressPin = false;
  var dockLayoutQueued = false, dockLayoutWantsPin = false;

  // Set ONCE per change of open cards: every change of the sheet's height restarts the render from coarsest.
  function layoutDock(pin) {
    if (!dockActive) return;
    var anyOpen = dockMenus.some(function (menu) { return menu.isOpen(); });
    gridViewEl.classList.toggle("dock-sheet-open", anyOpen);
    if (!anyOpen || global.LayoutMode.orientation() !== "portrait") {
      dockSheetEl.style.height = "";
    } else {
      // One fixed height for every card, so switching tabs never resizes the map.
      dockSheetEl.style.height = Math.max(140, Math.round(gridViewEl.clientHeight * DOCK_MAX_SHARE) - dockTabsEl.offsetHeight) + "px";
    }
    // Now, not when the ResizeObserver gets to it: the frame between would stretch the old picture.
    pinViewCornerOnResize = !!pin;
    resizeCanvas();
    pinViewCornerOnResize = false;
    if (statsPanel && statsOpen) statsPanel.relayout();
    AppTips.follow();
  }
  // Coalesced to the end of the task: accordion side effects and a mid-reset Inspect open would mis-measure the sheet.
  function scheduleDockLayout(pin) {
    dockLayoutWantsPin = dockLayoutWantsPin || !!pin;
    if (dockLayoutQueued) return;
    dockLayoutQueued = true;
    Promise.resolve().then(function () {
      var wantsPin = dockLayoutWantsPin && !dockSuppressPin;
      dockLayoutQueued = false;
      dockLayoutWantsPin = false;
      dockSuppressPin = false;
      layoutDock(wantsPin);
    });
  }

  function setDockActive(active) {
    if (active === dockActive) { scheduleDockLayout(false); return; }
    dockActive = active;
    gridViewEl.classList.toggle("dock-active", active);
    if (active && movieMenu.isOpen()) movieMenu.set(false);
    if (active && challengesMenu.isOpen()) challengesMenu.set(false);
    if (active) {
      var keep = null;
      dockMenus.forEach(function (menu) {
        if (!menu.isOpen()) return;
        if (keep) menu.set(false); else keep = menu;
      });
      if (playbackMenu.isOpen() && !evolutionInspectCheckbox.checked) setPlaybackSwitch(true);
    }
    dockMenus.forEach(function (menu) {
      menu.docked = active;
      if (active) {
        dockTabsEl.appendChild(menu.toggle);
        dockSheetEl.appendChild(menu.card);
      } else {
        menu.item.insertBefore(menu.toggle, menu.item.firstChild);
        menu.item.appendChild(menu.card);
      }
    });
    if (!active) {
      gridViewEl.classList.remove("dock-sheet-open");
      dockSheetEl.style.height = "";
      if (renderProgressMenu.isOpen() && (inspectMenu.isOpen() || statsMenu.isOpen() || displayMenu.isOpen())) {
        renderProgressMenu.set(false);
      }
    }
    scheduleDockLayout(false);
  }

  onDockedMenuChange = function (menu) {
    if (!dockActive || !menu.docked) return;
    if (menu.isOpen()) {
      dockSheetEl.insertBefore(menu.card, dockSheetEl.firstChild);
      dockSheetEl.scrollTop = 0;
    }
    scheduleDockLayout(true);
  };

  // The cap moves with the view (phone turned, address bar sliding); also sizes the sheet first when started hidden.
  new ResizeObserver(function () { if (dockActive) scheduleDockLayout(false); }).observe(gridViewEl);

  if (global.LayoutMode) {
    global.LayoutMode.onChange(function (mode) { setDockActive(mode.isMobile()); });
    dockSuppressPin = true; // the default framing: see setScene
    setDockActive(global.LayoutMode.isMobile());
  }

  // ---- Losing the WebGL context ----
  //
  // A browser may take the context away at any moment (phones routinely do).
  // Rather than re-create every GL object, the address bar already holds the
  // page's whole state: recovery is to sync it and reload. A hidden page waits
  // until looked at; a visible one first gives the browser a grace period; the
  // EDITOR on screen reloads nothing (setScene finds it gone: reloadIntoMap);
  // repeated losses stop the auto-reload and force float32.
  var contextLost = false;
  var contextLostEl = document.getElementById("grid-context-lost");
  var contextLostReloadBtn = document.getElementById("grid-context-lost-reload");
  var CONTEXT_RESTORE_GRACE_MS = 2000;

  function reloadToCurrentAddress() {
    if (global.AppShell && global.AppShell.syncAddress) global.AppShell.syncAddress();
    global.location.reload();
  }
  function reloadIntoMap(sceneForMap) {
    var fragment = null;
    try {
      fragment = global.ShareUrl.encode({
        page: global.ShareUrl.PAGE_MAP,
        scene: global.PhysicsCoords.toAuthoredJSON(sceneForMap),
        view: { precision: precisionMode, volume: PhysicsSound.getVolume() },
      });
    } catch (err) {
      // Reloads where it is, then: the editor, with the scene it auto-saved.
    }
    if (fragment && global.AppShell) global.AppShell.reloadTo(fragment);
    else global.location.reload();
  }

  var contextRecoveryTimer = null;
  function scheduleContextRecovery() {
    if (!contextLost || contextRecoveryTimer) return;
    if (document.hidden) return; // visibilitychange calls back in
    if (global.AppShell && global.AppShell.currentView() !== "grid") return; // see above: the editor is left alone
    contextRecoveryTimer = setTimeout(reloadToCurrentAddress, CONTEXT_RESTORE_GRACE_MS);
  }

  // The reload lands on Low or lower, float32, and a short duration, or the same loss repeats and the browser
  // stops handing out contexts. Precision and duration travel in the address; the rest waits in sessionStorage.
  function lowerSettingsForReload() {
    var cur = perfValuesNow();
    delete cur.startAtCoarsest;
    cur.precision = precisionMode;
    var lowered = lowerPerfValues(cur);
    if (drawLengthLocked) lowered.drawMs = cur.drawMs; // held at its first stop: not a change
    var shortened = simulationSteps > PERF_LOWERED_MAX_STEPS;
    var settingsLowered = !samePerfValues(cur, lowered);
    var changed = settingsLowered || shortened;
    precisionMode = lowered.precision;
    if (shortened) {
      simulationSteps = scene.simulationSteps = PERF_LOWERED_MAX_STEPS;
      if (global.PhysicsUI && global.PhysicsUI.setSimulationSteps) global.PhysicsUI.setSimulationSteps(PERF_LOWERED_MAX_STEPS);
    }
    try { global.sessionStorage.setItem(PERF_LOWERED_KEY, JSON.stringify({ perf: lowered, settings: settingsLowered, steps: shortened, readout: perfReadoutShown })); } catch (err) { /* see above */ }
    return changed;
  }

  // Everything the readout can say about a loss, kept across the reload (three most recent).
  function recordContextLoss(e, rec) {
    var wanted = pickPrecision(), pass = passes[passKey(wanted, wantedVariant())], slicedEntry = playbackGpu.programs[wanted];
    var mem = global.performance && global.performance.memory;
    var entry = {
      t: Date.now(),
      reason: (e && e.statusMessage) || "",
      hidden: !!document.hidden,
      n: rec.n,
      lowered: false,
      doing: gpuActivity.what,
      doingAgoMs: gpuActivity.at ? Math.round(performance.now() - gpuActivity.at) : -1,
      precisionMode: precisionMode,
      effective: effectivePrecision(),
      wanted: wanted,
      passStatus: pass ? pass.status : "none",
      slicedStatus: slicedEntry ? slicedEntry.status : "none",
      sliceSteps: sliceSteps[wanted] || 0,
      sliceStepMs: perfStats.sliceStepMs,
      steps: simulationSteps,
      zoom: DEFAULT_SCALE / view.scale,
      canvas: canvas.width + "\u00d7" + canvas.height,
      drawMs: sliceTargetMs(),
      frameMs: perf.frameMs,
      gpuMs: perfStats.gpuMs,
      workFrameMaxMs: perfStats.workFrameMaxMs,
      lastBuildMs: perfStats.lastBuildMs,
      buildsInFlight: Object.keys(passes).filter(function (k) { return passes[k].status === "building"; }).length,
      heapMB: mem && mem.usedJSHeapSize ? Math.round(mem.usedJSHeapSize / 1048576) : 0,
      deviceMemoryGB: global.navigator.deviceMemory || 0,
      cores: global.navigator.hardwareConcurrency || 0,
      battery: battery ? Math.round(battery.level * 100) + "%" + (battery.charging ? " charging" : "") : "",
      sinceLoadMs: Math.round(performance.now()),
      lastFrameAgoMs: perfFrame.lastAt > 0 ? Math.round(performance.now() - perfFrame.lastAt) : -1,
      visibleForMs: visibleSince > 0 ? Math.round(performance.now() - visibleSince) : -1,
      longestTaskMs: longTask.longestMs,
      lastTaskMs: longTask.lastMs,
      lastTaskAgoMs: longTask.lastAt > 0 ? performance.now() - longTask.lastAt : 0,
      restoredAfterMs: 0,
      lostAtMs: performance.now(),
      sizes: Object.keys(programSizes).map(function (k) { return k + " " + Math.round(programSizes[k] / 1000) + "k"; }).join(", "),
    };
    contextLossLog = contextLossLog.concat([entry]).slice(-3);
    return entry;
  }

  canvas.addEventListener("webglcontextlost", function (e) {
    // Without this the browser never offers the context back at all.
    e.preventDefault();
    contextLost = true;
    var rec = noteContextLoss();
    var entry = recordContextLoss(e, rec); // before the lowering: the record is what the page was doing
    var substepsOn = PhysicsEngine.adaptiveSubstepsOn(scene);
    if (substepsOn) {
      global.AdaptiveSubsteps.failed("Adaptive Substeps was turned off because the browser reset this page\u2019s graphics while it was on.", true);
    }
    // A first loss with substeps on gives up only the substeps.
    entry.lowered = substepsOn && rec.n <= 1 ? false : lowerSettingsForReload();
    saveContextLossLog();
    showDebugLog(contextLossReportText());
    if (rec.n > CONTEXT_LOSS_MAX_AUTO_RELOADS) {
      global.AppMessage.alert("The browser keeps resetting this page\u2019s graphics, which usually means the device is out of graphics memory. Closing other tabs or apps may help.",
        reloadToCurrentAddress);
      return; // OK is the only way on from here
    }
    contextLostEl.hidden = false;
    scheduleContextRecovery();
  });
  canvas.addEventListener("webglcontextrestored", function () {
    if (!contextLost) return;
    var last = contextLossLog[contextLossLog.length - 1];
    if (last && last.lostAtMs) { last.restoredAfterMs = Math.round(performance.now() - last.lostAtMs); saveContextLossLog(); showDebugLog(contextLossReportText()); }
    if (readContextLossRecord().n > CONTEXT_LOSS_MAX_AUTO_RELOADS) return;
    if (document.hidden || (global.AppShell && global.AppShell.currentView() !== "grid")) return;
    if (contextRecoveryTimer) clearTimeout(contextRecoveryTimer);
    reloadToCurrentAddress();
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && readContextLossRecord().n <= CONTEXT_LOSS_MAX_AUTO_RELOADS) scheduleContextRecovery();
  });
  contextLostReloadBtn.addEventListener("click", reloadToCurrentAddress);
  }
})(window);
