// CPAL-1.0 License. See chaosaccelerator.com/license.html

// App shell: which of chaos.html's two views is on screen, the animated
// explainer between them, and the address-bar sync ("The address bar" below).
// Both views live in one document so the transition can show them at once.
(function (global) {
  "use strict";

  var editorView = document.getElementById("editor-view");
  var gridView = document.getElementById("grid-view");
  var layer = document.getElementById("transition-layer");
  var canvas = document.getElementById("transition-canvas");
  var skipBtn = document.getElementById("transition-skip");
  var backLink = document.getElementById("back-link");
  var emptyStateLink = document.getElementById("empty-state-link");
  var ctx = canvas.getContext("2d");
  var editorPanel = document.getElementById("panel");
  var editorCanvasArea = document.getElementById("canvas-area");
  var gridCanvasArea = document.getElementById("grid-canvas-area");

  var current = "editor";

  // ---- Intro seen? ---- one localStorage key, a map by DIRECTION: each direction plays once.
  var INTRO_SEEN_KEY = "physicsAppSeenIntro";

  function loadSeen() {
    try {
      return JSON.parse(localStorage.getItem(INTRO_SEEN_KEY)) || {};
    } catch (err) {
      return {};
    }
  }

  function introSeen(direction) {
    return !!loadSeen()[direction];
  }

  function markIntroSeen(direction) {
    var seen = loadSeen();
    seen[direction] = true;
    try {
      localStorage.setItem(INTRO_SEEN_KEY, JSON.stringify(seen));
    } catch (err) {
    }
  }

  function forgetIntro() {
    try {
      localStorage.removeItem(INTRO_SEEN_KEY);
    } catch (err) {}
  }

  // ---- Timings ---- the long version tiles a frozen frame of the scene; the short one only zooms and fades.
  var FULL_MS = 7200;
  var QUICK_MS = 500;
  var MIN_LEGIBLE_CELL_PX = 22;

  function prefersReducedMotion() {
    return global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  // Settings > Performance Settings > Transitions. The control holds the value whether or not the map has started.
  var transitionsCheckbox = document.getElementById("perf-transitions-checkbox");
  function transitionsDisabled() {
    return !!(transitionsCheckbox && !transitionsCheckbox.checked);
  }

  function ease(u) {
    return u * u * (3 - 2 * u);
  }

  // ---- The zoom ---- cellPx (device px per copy of the scene) drives both the
  // tiling and the grid scale, held so one grid pixel is one cell. Geometric, not linear.
  function cellPxAt(u, startPx) {
    return Math.pow(startPx, 1 - ease(u));
  }

  // Where the zoom leaves the copies too small to read (the side panel's fade starts there too):
  // the copies fade from this point to the very end.
  function tileFadeStart(startPx) {
    var lo = 0, hi = 1;
    for (var i = 0; i < 30; i++) {
      var mid = (lo + hi) / 2;
      if (cellPxAt(mid, startPx) > MIN_LEGIBLE_CELL_PX + startPx * 0.25) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  function nudgeLayout() {
    global.dispatchEvent(new Event("resize"));
  }

  function showOnly(which) {
    editorView.hidden = which !== "editor";
    gridView.hidden = which !== "grid";
    editorView.classList.remove("is-transitioning");
    gridView.classList.remove("is-transitioning");
    if (editorPanel) {
      editorPanel.style.opacity = "";
    }
    editorView.style.removeProperty("--float-fade");
    current = which;
    global.AppTips.setView(which);
    if (global.FractalGrid.placeSettings) global.FractalGrid.placeSettings(which);
    nudgeLayout();
    syncAddress();
  }

  // ---- Tiled scene ---- rendered ONCE per run into an offscreen canvas, then stamped per frame.
  var CELL_RENDER_PX = 256;
  var TILE_BORDER_PX = 3;
  var cellCanvas = null;
  var cellCtx = null;
  var cellPattern = null;

  function ensureCellCanvas(scene) {
    var aspect = (scene.frameWidth || 1) / (scene.frameHeight || 1);
    var w = Math.max(1, Math.round(CELL_RENDER_PX * Math.min(1, aspect)));
    var h = Math.max(1, Math.round(CELL_RENDER_PX / Math.max(1, aspect)));
    if (!cellCanvas) {
      cellCanvas = document.createElement("canvas");
      cellCtx = cellCanvas.getContext("2d");
    }
    if (cellCanvas.width !== w || cellCanvas.height !== h) {
      cellCanvas.width = w;
      cellCanvas.height = h;
    }
    return cellCanvas;
  }

  function drawCell(scene) {
    var fw = scene.frameWidth || 1, fh = scene.frameHeight || 1;
    ensureCellCanvas(scene);
    var s = Math.min(cellCanvas.width / fw, cellCanvas.height / fh);
    cellCtx.setTransform(1, 0, 0, 1, 0, 0);
    cellCtx.fillStyle = "#0c0d11";
    cellCtx.fillRect(0, 0, cellCanvas.width, cellCanvas.height);
    cellCtx.setTransform(s, 0, 0, s, 0, 0);
    global.PhysicsUI.drawSceneBodies(cellCtx, scene.bodies);
    global.PhysicsUI.drawSceneSprings(cellCtx, scene);
    cellPattern = ctx.createPattern(cellCanvas, "repeat");
  }

  // Lattice centered on (centerX, centerY) = world (0, 0), seams drawn over the cell edges. One
  // pattern fill, not a drawImage per copy: late in the zoom the copies are a few pixels wide.
  function stampTiles(cellPx, alpha, viewW, viewH, dpr, centerX, centerY, clip) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (alpha <= 0 || !cellPattern) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
    ctx.clip();
    ctx.globalAlpha = alpha;
    var cw = cellPx, ch = cellPx * (cellCanvas.height / cellCanvas.width);
    var cx = centerX - cw / 2, cy = centerY - ch / 2;
    var firstX = cx - Math.ceil((cx + cw) / cw) * cw;
    var firstY = cy - Math.ceil((cy + ch) / ch) * ch;
    cellPattern.setTransform(new DOMMatrix([cw / cellCanvas.width, 0, 0, ch / cellCanvas.height, firstX, firstY]));
    ctx.fillStyle = cellPattern;
    ctx.fillRect(0, 0, viewW, viewH);
    // A few px wide, but a small share of each copy as the copies shrink, so they stay visible.
    // Drawn however thin they get: a cutoff would snap the purple away mid-fade.
    var border = Math.min(TILE_BORDER_PX * (dpr || 1), cw * 0.05);
    if (border > 0) {
      ctx.beginPath();
      for (var gx = firstX; gx <= viewW + cw; gx += cw) { ctx.moveTo(gx, 0); ctx.lineTo(gx, viewH); }
      for (var gy = firstY; gy <= viewH + ch; gy += ch) { ctx.moveTo(0, gy); ctx.lineTo(viewW, gy); }
      if (document.documentElement.classList.contains("eighties-off")) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = border * 2;
        ctx.stroke();
      } else {
        // The '80s theme: purple seams with a glow and a thin white core, like the landing page's grid.
        ctx.strokeStyle = ColorBlind.palette().seam;
        ctx.lineWidth = border * 2;
        ctx.shadowColor = ColorBlind.palette().seamGlow;
        ctx.shadowBlur = Math.min(border * 6, cw * 0.15);
        ctx.stroke();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = border * 0.7;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function sizeTransitionCanvas() {
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var w = Math.max(1, Math.round(layer.clientWidth * dpr));
    var h = Math.max(1, Math.round(layer.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w: w, h: h, dpr: dpr };
  }
  // A full-window backing store, idle between runs: shrunk once a run ends, regrown by the next.
  function releaseTransitionCanvas() {
    canvas.width = 1;
    canvas.height = 1;
  }

  // ---- Where the zoom starts ---- the editor canvas's rect, read fresh each run. Its center is
  // world (0, 0) and walks linearly to gridCenter. startPx is the WIDTH: stampTiles derives ch from cw.
  function zoomOrigin(dims) {
    var layerRect = layer.getBoundingClientRect();
    var caRect = editorCanvasArea.getBoundingClientRect();
    var left = (caRect.left - layerRect.left) * dims.dpr;
    var top = (caRect.top - layerRect.top) * dims.dpr;
    var width = caRect.width * dims.dpr;
    var height = caRect.height * dims.dpr;
    return {
      left: left,
      top: top,
      right: left + width,
      bottom: top + height,
      centerX: left + width / 2,
      centerY: top + height / 2,
      startPx: Math.max(2, width),
    };
  }

  // Where the zoom ENDS: the map's own center, not the window's. Read per frame: the dock settles late.
  function gridCenter(dims) {
    var rect = gridCanvasArea ? gridCanvasArea.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: dims.w / 2, y: dims.h / 2 };
    var layerRect = layer.getBoundingClientRect();
    return {
      x: (rect.left - layerRect.left + rect.width / 2) * dims.dpr,
      y: (rect.top - layerRect.top + rect.height / 2) * dims.dpr,
    };
  }

  // ---- Running one ----
  var active = null;
  var lastFrameInfo = null;

  function stopActive(jumpToEnd) {
    if (!active) return;
    var a = active;
    active = null;
    if (a.raf) cancelAnimationFrame(a.raf);
    layer.hidden = true;
    releaseTransitionCanvas();
    if (jumpToEnd) a.finish();
  }

  function runTransition(opts) {
    stopActive(true);
    // Un-hide BEFORE measuring: display:none rects are zero, and a reverse run starts with #editor-view hidden.
    layer.hidden = false;
    editorView.hidden = false;
    gridView.hidden = false;
    editorView.classList.add("is-transitioning");
    gridView.classList.add("is-transitioning");
    var dims = sizeTransitionCanvas();
    var durationMs = opts.durationMs;
    var forward = opts.forward;
    var origin = zoomOrigin(dims);
    var startPx = origin.startPx;
    var clip = origin;
    var defaultScale = global.FractalGrid.defaultScale();
    var fadeFrom = tileFadeStart(startPx);

    if (opts.tiled) drawCell(opts.scene);

    skipBtn.hidden = durationMs < 2000;

    function finish() {
      layer.hidden = true;
      releaseTransitionCanvas();
      skipBtn.hidden = true;
      global.FractalGrid.resetView();
      global.FractalGrid.renderNow();
      showOnly(forward ? "grid" : "editor");
      if (opts.onDone) opts.onDone();
    }

    function renderAt(elapsedMs) {
      var raw = Math.min(1, elapsedMs / durationMs);
      var u = forward ? raw : 1 - raw;
      var cellPx = cellPxAt(u, startPx);

      global.FractalGrid.setScale(defaultScale / Math.max(1, cellPx));
      global.FractalGrid.renderNow();

      // The side panel goes once the copies are too small to read; the copies themselves fade
      // from there, slowly, until the very end.
      var fade = Math.min(1, Math.max(0, (cellPx - MIN_LEGIBLE_CELL_PX) / (startPx * 0.25)));
      var tileFade = 1 - ease(Math.min(1, Math.max(0, (u - fadeFrom) / (1 - fadeFrom))));

      // Pan is LINEAR in u, not eased or tied to fade: otherwise it sits frozen
      // while the shrink is already underway, then catches up in a visible kink.
      var centerT = u;
      var end = gridCenter(dims);
      var centerX = origin.centerX + (end.x - origin.centerX) * centerT;
      var centerY = origin.centerY + (end.y - origin.centerY) * centerT;

      if (opts.tiled) {
        // cellPx is already device px: no dpr scale here, only on the border.
        stampTiles(cellPx, tileFade, dims.w, dims.h, dims.dpr, centerX, centerY, clip);
      } else {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.globalAlpha = forward ? 1 - raw : raw;
        ctx.fillStyle = "#0c0d11";
        ctx.fillRect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
        ctx.globalAlpha = 1;
      }

      if (editorPanel) {
        editorPanel.style.opacity = String(fade);
      }
      // The builder's floating controls sit above the transition layer (app-shell.css) and follow this:
      // gone early going out, back only at the very end.
      editorView.style.setProperty("--float-fade", String(1 - ease(Math.min(1, u / 0.25))));

      lastFrameInfo = { raw: raw, cellPx: cellPx, gridScale: defaultScale / Math.max(1, cellPx) };
      return raw >= 1;
    }

    var startedAt = performance.now();
    function frame(now) {
      if (renderAt(now - startedAt)) { active = null; finish(); return; }
      active.raf = requestAnimationFrame(frame);
    }

    active = { finish: finish, raf: 0, renderAt: renderAt, durationMs: durationMs, fragment: opts.fragment || null };
    active.raf = requestAnimationFrame(frame);
  }

  function transitionTo(which, scene) {
    // A run still going ends first, or its own address write would use up this navigation's push.
    stopActive(true);
    global.AppTips.setView(null);
    if (which === "grid") {
      syncAddress();
      pushNext("grid", { fromEditor: PAGE_LOAD });
    } else {
      leaveMap();
    }
    // No animation either way while the builder is letterboxed.
    var instant = prefersReducedMotion() || transitionsDisabled() || global.PhysicsUI.isLetterboxed();
    var direction = which === "grid" ? "forward" : "reverse";
    var full = !introSeen(direction);
    var fragment = null;
    if (which === "grid") {
      global.FractalGrid.start(scene);
      if (reloading) return;
      fragment = startedMapFragment(scene);
      global.FractalGrid.setScale(global.FractalGrid.defaultScale() / Math.max(2, layer.clientHeight));
    } else {
      // Retrace from world (0, 0), not from wherever the user panned: renderAt only sets scale.
      global.FractalGrid.resetView();
      // The Inspect preview's playback (and sound) would otherwise run on a hidden page.
      global.FractalGrid.pausePlayback();
      fragment = builderFragment();
    }
    if (instant) {
      if (which === "grid") global.FractalGrid.resetView();
      showOnly(which);
      return;
    }
    runTransition({
      forward: which === "grid",
      durationMs: full ? FULL_MS : QUICK_MS,
      tiled: full,
      scene: scene || (global.PhysicsUI && global.PhysicsUI.currentScene()),
      fragment: fragment,
      onDone: full ? function () { markIntroSeen(direction); } : null,
    });
    // The new view's address is written from the start, so Back during the animation returns to the view it left.
    syncAddress();
  }

  function startedMapFragment(scene) {
    var state = global.FractalGrid.shareState();
    var P = global.PhysicsCoords;
    if (!state || !sameScene(P.toAuthoredJSON(state.scene), P.toAuthoredJSON(scene))) return null;
    return mapFragment(state);
  }

  function leaveMap() {
    if (returning) return;
    syncAddress();
    var state = global.history.state;
    if (current === "grid" && state && state.fromEditor === PAGE_LOAD) {
      returning = true;
      global.history.back();
    } else {
      pushNext("editor", null);
    }
  }

  global.AppShell = {
    currentView: function () { return current; },
    syncAddress: function () { syncAddress(); },
    goToGrid: function (scene) { transitionTo("grid", scene); },
    goToEditor: function () { transitionTo("editor", null); },
    // Set by the page around a frame, which keeps the frame's history; told "grid" or "editor" as the frame moves.
    onNavigate: null,
    reloadTo: function (fragment) { reloadTo(fragment); },
    replayIntro: forgetIntro,
    debugRenderAt: function (elapsedMs) {
      if (!active) return null;
      var durationMs = active.durationMs;
      var done = active.renderAt(elapsedMs);
      // Cancel the real loop's frame too, or it finishes the transition a SECOND time.
      if (done) { var a = active; active = null; if (a.raf) cancelAnimationFrame(a.raf); a.finish(); }
      return {
        elapsedMs: elapsedMs, durationMs: durationMs, done: done,
        cellPx: lastFrameInfo && Math.round(lastFrameInfo.cellPx * 100) / 100,
        gridScale: lastFrameInfo && lastFrameInfo.gridScale,
        view: current,
      };
    },
    debugIsRunning: function () { return !!active; },
  };

  if (backLink) {
    backLink.addEventListener("click", function (e) {
      e.preventDefault();
      global.AppShell.goToEditor();
    });
  }
  if (emptyStateLink) {
    emptyStateLink.addEventListener("click", function (e) {
      e.preventDefault();
      stopActive(true);
      global.FractalGrid.pausePlayback();
      leaveMap(); // a navigation, like transitionTo's
      showOnly("editor");
    });
  }
  skipBtn.addEventListener("click", function () { stopActive(true); });
  global.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && active) stopActive(true);
  });
  global.addEventListener("resize", function () {
    if (active) sizeTransitionCanvas();
  });

  // ---- The address bar ---- the whole app state is in the URL fragment (share-url.js).
  // Navigating BETWEEN pages pushes a history entry; changes WITHIN a page replace it on a
  // timer (replaceState never fires hashchange, and stays under Safari's rate limit).
  var ADDRESS_SYNC_MS = 500;
  var lastFragment = null;
  // A navigation is pending: the next address write is a new history entry, with this state.
  var pushPending = false;
  var pushTag = null;
  // Marks the map entries this page load pushed from the editor (history.state.fromEditor).
  var PAGE_LOAD = Date.now() + ":" + Math.random();
  // Going back to the editor's entry: nothing is written until the browser gets there.
  var returning = false;
  var reloading = false;
  var inFrame = global.top !== global;

  function pushNext(which, tag) {
    if (inFrame) {
      if (global.AppShell.onNavigate) global.AppShell.onNavigate(which);
      return;
    }
    pushPending = true;
    pushTag = tag;
  }

  function mapFragment(state) {
    return global.ShareUrl.encode({
      page: global.ShareUrl.PAGE_MAP,
      scene: global.PhysicsCoords.toAuthoredJSON(state.scene),
      view: state.view,
    });
  }

  function builderFragment() {
    var scene = global.PhysicsUI.shareScene();
    return scene ? global.ShareUrl.encode({ page: global.ShareUrl.PAGE_BUILDER, scene: scene }) : null;
  }

  function currentFragment() {
    if (active) return active.fragment;
    if (current === "grid") {
      var state = global.FractalGrid.shareState();
      return state ? mapFragment(state) : null;
    }
    return builderFragment();
  }

  function syncAddress() {
    if (returning || reloading) return;
    var fragment = currentFragment();
    if (fragment === null) return;
    if (fragment === lastFragment) { pushPending = false; return; }
    try {
      if (pushPending) global.history.pushState(pushTag, "", "#" + fragment);
      else global.history.replaceState(global.history.state, "", "#" + fragment);
      pushPending = false;
      lastFragment = fragment;
    } catch (err) {
      // Refused (rate limit, sandboxed frame): stale until the next tick.
    }
  }

  // A reload into another address (a context loss in the editor): a pending navigation still gets its own entry.
  function reloadTo(fragment) {
    try {
      if (pushPending) global.history.pushState(pushTag, "", "#" + fragment);
      else global.history.replaceState(global.history.state, "", "#" + fragment);
    } catch (err) { /* reloads the address as it is */ }
    reloading = true;
    global.location.reload();
  }

  function sameScene(a, b) {
    try {
      var P = global.ShareUrl.PAGE_BUILDER;
      return !!a && !!b && global.ShareUrl.encode({ page: P, scene: a }) === global.ShareUrl.encode({ page: P, scene: b });
    } catch (err) {
      return false;
    }
  }

  // A link that can't be opened: say why, then show the editor with the scene it already holds (never saved over).
  function linkProblem(message) {
    global.AppMessage.alert(message, function () {
      if (current !== "editor") {
        global.FractalGrid.pausePlayback();
        showOnly("editor");
      }
      syncAddress();
    });
  }

  function noteUnreadLists(view) {
    var lost = [];
    if (view.unread.indexOf("insp") !== -1) lost.push("Inspect points");
    if (view.unread.indexOf("kfrm") !== -1) lost.push("movie keyframes");
    if (lost.length) global.AppMessage.toast("Couldn't read this link's " + lost.join(" or ") + ".");
  }

  function openAddress(onLoad) {
    // The address's entry already exists: no pending push. On load the editor already took the scene.
    pushPending = false;
    var link;
    try {
      link = global.ShareUrl.decode(global.location.hash);
    } catch (err) {
      linkProblem("Cannot load the given scene: " + err.message);
      return;
    }
    if (!link || !link.scene) return;
    if (link.page === global.ShareUrl.PAGE_MOVIE) {
      // The player's back link must not take chaos.html, its referrer, for the page before it.
      try { global.sessionStorage.setItem("backLinkForwarded", "1"); } catch (err) { /* blocked storage marks nothing anyway */ }
      global.location.replace("chaosplayback.html" + global.location.hash);
      return;
    }
    if (link.newerVersion) global.AppMessage.alert(global.ShareUrl.NEWER_VERSION_MESSAGE);
    // Skipped when the editor already holds it: reloading would cost the selection.
    var editorHasIt = !onLoad && sameScene(global.PhysicsUI.shareScene(), link.scene);
    var problem = onLoad ? global.PhysicsUI.sharedSceneProblem(link.scene)
      : editorHasIt ? null : global.PhysicsUI.loadSharedScene(link.scene);
    if (problem) {
      linkProblem("Cannot load the given scene: " + problem);
      return;
    }
    global.AdaptiveSubsteps.noteLink(link.scene);
    stopActive(true);
    if (link.page === global.ShareUrl.PAGE_MAP) {
      // Same scene already compiled: only the view is put back (a restart rebuilds every shader).
      var gridState = !onLoad && global.FractalGrid.isStarted() ? global.FractalGrid.shareState() : null;
      if (gridState && sameScene(global.PhysicsCoords.toAuthoredJSON(gridState.scene), link.scene)) {
        global.FractalGrid.applyShareView(link.view);
        showOnly("grid");
        noteUnreadLists(link.view);
        return;
      }
      var gridScene = null;
      try {
        gridScene = global.PhysicsUI.gridSceneFromShared(link.scene);
      } catch (err) {
        linkProblem("Cannot load the given pattern: " + err.message);
      }
      if (gridScene) {
        // No explainer for someone who never saw the scene.
        global.FractalGrid.start(gridScene);
        global.FractalGrid.applyShareView(link.view);
        showOnly("grid");
        noteUnreadLists(link.view);
        return;
      }
    }
    if (current !== "editor") {
      global.FractalGrid.pausePlayback();
      showOnly("editor");
    }
  }

  openAddress(true);
  global.AppTips.setView(current);
  // Set by chaos.html's inline script for a map link, so the editor does not flash first.
  document.documentElement.classList.remove("opening-map");
  syncAddress();
  setInterval(syncAddress, ADDRESS_SYNC_MS);
  // leaveMap's history.back() has landed: the editor is already on its way, so the hashchange after this is skipped.
  global.addEventListener("popstate", function () {
    if (!returning) return;
    returning = false;
    lastFragment = global.ShareUrl.cleanFragment(global.location.hash);
    syncAddress();
  });
  global.addEventListener("hashchange", function () {
    if (global.ShareUrl.cleanFragment(global.location.hash) === lastFragment) return;
    openAddress(false);
    lastFragment = null;
    syncAddress();
  });

  ["btn-replay-intro", "grid-btn-replay-intro"].forEach(function (id) {
    var btn = document.getElementById(id);
    if (!btn) return;
    var original = btn.textContent;
    btn.addEventListener("click", function () {
      forgetIntro();
      btn.textContent = "Intro will replay next time";
      setTimeout(function () { btn.textContent = original; }, 2200);
    });
  });
})(window);
