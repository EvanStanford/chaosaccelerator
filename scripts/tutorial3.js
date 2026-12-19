// CPAL-1.0 License. See chaosaccelerator.com/license.html

// Why deep zooms need more precision: the tutorial's scene with a diamond for the ball, a zoom into the diamond's
// bottom point that finds two diamonds one float32 step apart, a ghost sliding between them, then a diagram.
(function () {
  "use strict";

  // The scene and first square of tutorial.js.
  var LINK = "#map/v:1.0,body:ci:13.4731:468.3284:0:45;ci:9.9353:-341.1889:0:74.0785!,xinp:0.x,yinp:0.y,outp:0.y,step:800," +
    "frmw:1080,frmh:1590,ctrx:-70.206147,ctry:-362.445428,insp:l:-.1106435251:.4335978834:.1678164749:-.3140211642:30";
  var BOX_COLUMNS = 8, X_STRETCH = 2.345, START_COL = 5, START_ROW = 3;

  var DIAMOND_R = 56; // center to corner, about the ball's area
  var SPREAD = 0.6; // the tips' gap at full zoom, in stage widths
  var TIP_AT = 0.7; // the tips' height at full zoom, down the stage
  var GAP_POWER = 2; // how the tips' gap grows with the zoom's depth; higher holds it back longer
  // The zoom speeds up to halfway in ACCEL_MS, keeps speeding up evenly, then brakes over BRAKE_MS to stop
  // FINISH_MS after halfway.
  var ACCEL_MS = 2500, FINISH_MS = 1300, BRAKE_MS = 500;
  var PEAK_SPEED = Math.PI / (4 * ACCEL_MS), PUSH_MS = FINISH_MS - BRAKE_MS, BRAKE_RATIO = 2 * BRAKE_MS / Math.PI;
  var PUSH = (0.5 - PEAK_SPEED * (PUSH_MS + BRAKE_RATIO)) / (PUSH_MS * PUSH_MS / 2 + PUSH_MS * BRAKE_RATIO);
  var BRAKE_SPEED = PEAK_SPEED + PUSH * PUSH_MS, ZOOM_MS = ACCEL_MS + FINISH_MS;
  var GHOST_IN_MS = 500, GHOST_PERIOD_MS = 2400, DIAGRAM_MS = 700;

  var STAGE_ASPECT = 16 / 9;
  var LETTERBOX_BG = "#000", PAGE_BG = "#14161c", FRAME_BG = "#0c0d11";
  var BODY = { fill: "#3a63d1", stroke: "#7ea0ff" }, ANCHORED = { fill: "#5a6178", stroke: "#7a8199" };
  var GHOST = { fill: "#a9aeb9", stroke: "#cfd3db", alpha: 0.3 };
  // The ghost's breakage, each part on its own switch: held jumps off the smooth path, snaps onto a real diamond,
  // and flicker.
  var BROKEN = { jumps: true, snaps: true, flicker: true };
  var HOLD_MS = [60, 240]; // how long each jump holds, shortest to longest
  var JITTER = 0.12; // how far a jump lands off the smooth path, in the tips' gap
  var GRID_STEP = 50, GRID_COLOR = "rgba(255,255,255,0.05)";
  var GRID_FADE_PX = [8, 80]; // a finer grid fades in as its lines spread from 8 to 80 px apart
  var KEY_BORDER_PX = 10, KEY_STOPS = 24;

  var link = ShareUrl.decode(LINK);
  var scene = PhysicsCoords.toEngineJSON(link.scene, link.scene);
  var W = scene.frameWidth, H = scene.frameHeight;
  var alongY = scene.output.property === "y";
  var ends = PhysicsEngine.outputColorEnds(scene);

  function colorAt(t) {
    if (ends.flip) t = 1 - t;
    var fade = PhysicsEngine.outputColorFade(ends, t);
    return "oklch(" + (60 * fade).toFixed(2) + "% " + (0.136 * fade).toFixed(4) + " " + (300 * (1 - t)).toFixed(2) + ")";
  }

  // Where tutorial.js starts its first run.
  var box = link.view.inspect[0];
  var cellX = Math.abs(box.b.x - box.a.x) / BOX_COLUMNS, cellY = cellX * X_STRETCH;
  var ROWS = Math.round(Math.abs(box.a.y - box.b.y) / cellY);
  var mapLeft = Math.min(box.a.x, box.b.x), mapTop = (box.a.y + box.b.y) / 2 + ROWS * cellY / 2;
  var MOVING = scene.xInput.body;
  var startX = scene.bodies[MOVING].x + mapLeft + (START_COL + 0.5) * cellX;
  var startY = scene.bodies[scene.yInput.body].y - (mapTop - (START_ROW + 0.5) * cellY);

  // Two neighboring starting points: the float32 nearest the start and the next one up.
  var f32 = new Float32Array(1), bits = new Int32Array(f32.buffer);
  function nextFloat32(x) {
    f32[0] = x;
    bits[0] += x >= 0 ? 1 : -1;
    return f32[0];
  }
  var xa = Math.fround(startX), xb = nextFloat32(xa);
  var TIP = { x: (xa + xb) / 2, y: startY + DIAMOND_R }; // the zoom's target, between the two bottom points

  // ---- Layout and camera ----

  var canvas = document.getElementById("stage"), ctx = canvas.getContext("2d");
  var diagram = document.getElementById("diagram");
  var dpr = 1, view = null;

  function measure() {
    var vw = window.innerWidth, vh = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + "px";
    canvas.style.height = vh + "px";
    var sw = Math.round(Math.min(vw, vh * STAGE_ASPECT)), sh = Math.round(sw / STAGE_ASPECT);
    var sx = Math.round((vw - sw) / 2), sy = Math.round((vh - sh) / 2);
    view = { width: vw, height: vh, x: sx, y: sy, w: sw, h: sh, pad: Math.max(16, 0.06 * Math.min(sw / 2, sh)) };
    diagram.style.left = sx + "px";
    diagram.style.top = sy + "px";
    diagram.style.width = sw + "px";
    diagram.style.height = sh + "px";
    diagram.style.setProperty("--u", sh / 100 + "px");
  }

  // The zoom's depth on a log scale, 0 to 1, ms into it.
  function depthAt(ms) {
    if (ms >= ZOOM_MS) return 1;
    if (ms < ACCEL_MS) return 0.5 - 0.5 * Math.cos(Math.PI * ms / (2 * ACCEL_MS));
    var s = ms - ACCEL_MS;
    if (s < PUSH_MS) return 0.5 + PEAK_SPEED * s + PUSH * s * s / 2;
    var depth = BRAKE_SPEED * BRAKE_RATIO;
    return 1 - depth + depth * Math.sin(Math.PI * (s - PUSH_MS) / (2 * BRAKE_MS));
  }

  // Screen = c + (frame point - TIP) * k, all in float64 so the deepest zoom stays exact. z is the depth; the
  // tip settles to its final spot as k grows.
  function camera(z) {
    var k0 = (view.h - 2 * view.pad) / H, k1 = SPREAD * view.w / (xb - xa);
    var k = k0 * Math.pow(k1 / k0, z), moved = (1 - k0 / k) / (1 - k0 / k1);
    var x0 = view.x + view.w / 2 + (TIP.x - W / 2) * k0, y0 = view.y + view.h / 2 + (TIP.y - H / 2) * k0;
    var x1 = view.x + view.w / 2, y1 = view.y + TIP_AT * view.h;
    return { z: z, k: k, x: x0 + (x1 - x0) * moved, y: y0 + (y1 - y0) * moved };
  }
  // The grid's scale: the true zoom while the frame shows, then growing at the tips' gap's pace, so the grid
  // spreads with the diamonds. Both rates are per unit of depth z, blended once the diamond fills the stage.
  function gridScale(cam) {
    var k0 = (view.h - 2 * view.pad) / H, span = Math.log(SPREAD * view.w / (xb - xa) / k0);
    var z0 = Math.log(view.w / (2 * DIAMOND_R) / k0) / span, z1 = z0 + 0.15, steps = 200, logK = Math.log(k0);
    for (var i = 0; i < steps; i++) {
      var z = (i + 0.5) / steps * cam.z, u = clamp01((z - z0) / (z1 - z0)), w = u * u * (3 - 2 * u);
      logK += ((1 - w) * span + w * GAP_POWER / z) * cam.z / steps;
    }
    return { k: Math.exp(logK), x: cam.x, y: cam.y };
  }
  function toX(cam, x) { return cam.x + (x - TIP.x) * cam.k; }
  function toY(cam, y) { return cam.y + (y - TIP.y) * cam.k; }

  // The stage plus a margin; shapes are cut to it before they reach the canvas.
  function bounds() {
    var m = 8;
    return { x0: view.x - m, y0: view.y - m, x1: view.x + view.w + m, y1: view.y + view.h + m };
  }
  function clampTo(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function fillFrameRect(cam, b, x0, y0, x1, y1) {
    var a = clampTo(toX(cam, x0), b.x0, b.x1), c = clampTo(toX(cam, x1), b.x0, b.x1);
    var d = clampTo(toY(cam, y0), b.y0, b.y1), e = clampTo(toY(cam, y1), b.y0, b.y1);
    if (c > a && e > d) ctx.fillRect(a, d, c - a, e - d);
  }
  function vline(cam, b, x, y0, y1) {
    var sx = toX(cam, x);
    if (sx < b.x0 || sx > b.x1) return;
    ctx.moveTo(sx, clampTo(toY(cam, y0), b.y0, b.y1));
    ctx.lineTo(sx, clampTo(toY(cam, y1), b.y0, b.y1));
  }
  function hline(cam, b, y, x0, x1) {
    var sy = toY(cam, y);
    if (sy < b.y0 || sy > b.y1) return;
    ctx.moveTo(clampTo(toX(cam, x0), b.x0, b.x1), sy);
    ctx.lineTo(clampTo(toX(cam, x1), b.x0, b.x1), sy);
  }

  // Sutherland-Hodgman against the bounds, in screen units.
  function clipPolygon(points, b) {
    var edges = [
      function (p) { return p.x >= b.x0; }, function (p) { return p.x <= b.x1; },
      function (p) { return p.y >= b.y0; }, function (p) { return p.y <= b.y1; },
    ];
    var cuts = [
      function (p, q) { return (b.x0 - p.x) / (q.x - p.x); }, function (p, q) { return (b.x1 - p.x) / (q.x - p.x); },
      function (p, q) { return (b.y0 - p.y) / (q.y - p.y); }, function (p, q) { return (b.y1 - p.y) / (q.y - p.y); },
    ];
    for (var e = 0; e < 4 && points.length; e++) {
      var out = [], inside = edges[e];
      for (var i = 0; i < points.length; i++) {
        var p = points[i], q = points[(i + 1) % points.length], pin = inside(p), qin = inside(q);
        if (pin) out.push(p);
        if (pin !== qin) {
          var t = cuts[e](p, q);
          out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
        }
      }
      points = out;
    }
    return points;
  }

  function diamondPath(cam, b, cx, cy) {
    var r = DIAMOND_R, corners = [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]];
    var pts = clipPolygon(corners.map(function (c) { return { x: toX(cam, c[0]), y: toY(cam, c[1]) }; }), b);
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
    ctx.closePath();
    return pts.length > 0;
  }

  // ---- Drawing ----

  // The builder's grid, with a ten times finer one fading in each time the last spreads past GRID_FADE_PX.
  function drawGrid(cam, b, color, alpha) {
    var gx0 = (W / 2) % GRID_STEP, gy0 = (H / 2) % GRID_STEP;
    var left = TIP.x + (b.x0 - cam.x) / cam.k, top = TIP.y + (b.y0 - cam.y) / cam.k;
    ctx.lineWidth = 1;
    for (var j = 0, step = GRID_STEP; step * cam.k >= GRID_FADE_PX[0]; j++, step /= 10) {
      var fade = j === 0 ? 1 : clamp01(Math.log(step * cam.k / GRID_FADE_PX[0]) / Math.log(GRID_FADE_PX[1] / GRID_FADE_PX[0]));
      ctx.globalAlpha = alpha * fade;
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (var x = gx0 + Math.max(0, Math.ceil((left - gx0) / step)) * step; x < W && toX(cam, x) <= b.x1; x += step) {
        vline(cam, b, x, 0, H);
      }
      for (var y = gy0 + Math.max(0, Math.ceil((top - gy0) / step)) * step; y < H && toY(cam, y) <= b.y1; y += step) {
        hline(cam, b, y, 0, W);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function drawFrame(cam, b) {
    ctx.fillStyle = FRAME_BG;
    fillFrameRect(cam, b, 0, 0, W, H);
    drawGrid(gridScale(cam), b, GRID_COLOR, 1);

    // The Output key around the edge, while any of it is in view.
    var kb = KEY_BORDER_PX / ((view.h - 2 * view.pad) / H); // the key's width in frame units, as at the start
    if (toX(cam, kb) < b.x0 && toX(cam, W - kb) > b.x1 && toY(cam, kb) < b.y0 && toY(cam, H - kb) > b.y1) return;
    var g = alongY ? ctx.createLinearGradient(0, toY(cam, 0), 0, toY(cam, H)) : ctx.createLinearGradient(toX(cam, 0), 0, toX(cam, W), 0);
    for (var i = 0; i <= KEY_STOPS; i++) g.addColorStop(i / KEY_STOPS, colorAt(i / KEY_STOPS));
    ctx.fillStyle = g;
    fillFrameRect(cam, b, 0, 0, W, kb);
    fillFrameRect(cam, b, 0, H - kb, W, H);
    fillFrameRect(cam, b, 0, kb, kb, H - kb);
    fillFrameRect(cam, b, W - kb, kb, W, H - kb);
    var length = alongY ? H : W, span = alongY ? W : H;
    var lo = kb / 2, hi = length - kb / 2, intervals = Math.max(1, Math.round((hi - lo) / (kb / 2)));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
    ctx.beginPath();
    for (var k = 0; k <= intervals; k++) {
      var at = lo + k * (hi - lo) / intervals, spans = k === 0 || k === intervals ? [[0, span]] : [[0, kb], [span - kb, span]];
      spans.forEach(function (e) { if (alongY) hline(cam, b, at, e[0], e[1]); else vline(cam, b, at, e[0], e[1]); });
    }
    ctx.stroke();
  }

  function drawAnchored(cam, b) {
    scene.bodies.forEach(function (spec) {
      if (!spec.isAnchored) return;
      var cx = toX(cam, spec.x), cy = toY(cam, spec.y), r = spec.radius * cam.k;
      if (cx + r < b.x0 || cx - r > b.x1 || cy + r < b.y0 || cy - r > b.y1) return;
      ctx.fillStyle = ANCHORED.fill;
      ctx.strokeStyle = ANCHORED.stroke;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    });
  }

  // Both fills first so both outlines show where the diamonds overlap.
  // The tips' gap on screen grows with the zoom's depth, so the two show from early on, and is the true float32
  // gap at full zoom.
  function gapPx(z) { return SPREAD * view.w * Math.pow(z, GAP_POWER); }
  function drawDiamonds(cam, b) {
    var half = gapPx(cam.z) / (2 * cam.k), xs = [TIP.x - half, TIP.x + half];
    ctx.fillStyle = BODY.fill;
    xs.forEach(function (x) { if (diamondPath(cam, b, x, startY)) ctx.fill(); });
    ctx.strokeStyle = BODY.stroke;
    ctx.lineWidth = 2;
    ctx.lineJoin = "miter";
    xs.forEach(function (x) { if (diamondPath(cam, b, x, startY)) ctx.stroke(); });
  }

  function smoothU(ms) { return 0.5 - 0.5 * Math.cos(2 * Math.PI * ms / GHOST_PERIOD_MS); }
  // A repeatable 0 to 1 for each (n, salt).
  function noise(n, salt) {
    var h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(salt + 1, 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 13), 0x27d4eb2d);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  // The ghost moves in held jumps: jump n lands at holdStarts[n].
  var holdStarts = [0];
  function holdAt(ms) {
    while (holdStarts[holdStarts.length - 1] <= ms) {
      var n = holdStarts.length - 1;
      holdStarts.push(holdStarts[n] + HOLD_MS[0] + (HOLD_MS[1] - HOLD_MS[0]) * noise(n, 1));
    }
    var lo = 0, hi = holdStarts.length - 1;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (holdStarts[mid] <= ms) lo = mid; else hi = mid;
    }
    return lo;
  }

  // Where the ghost is (u, 0 at one diamond and 1 at the other) and how visible.
  function ghostPose(ms) {
    if (!BROKEN.jumps) return { u: smoothU(ms), alpha: 1 };
    var n = holdAt(ms), u = smoothU(holdStarts[n]), r = noise(n, 2);
    if (BROKEN.snaps && r < 0.2) u = Math.round(u); // onto a real diamond
    else if (r < 0.32) u = smoothU(holdStarts[Math.max(0, n - 2)]); // a skip back
    else u += (noise(n, 3) - 0.5) * 2 * JITTER;
    var f = noise(n, 4), alpha = !BROKEN.flicker ? 1 : f < 0.07 ? 0 : f < 0.25 ? 0.4 : 1;
    return { u: clampTo(u, 0, 1), alpha: alpha };
  }

  function drawGhost(cam, b, alpha, ms) {
    if (!(alpha > 0)) return;
    var pose = ghostPose(ms);
    alpha *= pose.alpha;
    if (!(alpha > 0) || !diamondPath(cam, b, xa + (xb - xa) * pose.u, startY)) return;
    ctx.globalAlpha = alpha * GHOST.alpha;
    ctx.fillStyle = GHOST.fill;
    ctx.fill();
    ctx.globalAlpha = alpha * 0.8;
    ctx.strokeStyle = GHOST.stroke;
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 8]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }


  function clamp01(v) { return Math.min(1, Math.max(0, v)); }
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2; }

  // step -1 is the still scene; 0 the zoom, 1 the ghost, 2 the diagram. ms is the time into the step.
  function render(step, ms, ghostMs) {
    var cam = camera(step < 0 ? 0 : step === 0 ? depthAt(ms) : 1), b = bounds();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = LETTERBOX_BG;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(view.x, view.y, view.w, view.h);
    ctx.clip();
    ctx.fillStyle = PAGE_BG;
    ctx.fillRect(view.x, view.y, view.w, view.h);
    drawFrame(cam, b);
    drawAnchored(cam, b);
    drawDiamonds(cam, b);
    drawGhost(cam, b, step < 1 ? 0 : step === 1 ? clamp01(ms / GHOST_IN_MS) : 1, ghostMs);
    ctx.restore();
    var shown = step < 2 ? 0 : easeInOut(clamp01(ms / DIAGRAM_MS));
    diagram.style.opacity = shown;
    diagram.style.visibility = shown > 0 ? "visible" : "hidden";
  }

  // ---- Stepping ----

  // Each click or space press starts the next step once the zoom has finished; x jumps to the diagram.
  // ?at=step:ms opens at that moment, for screenshots.
  var step = -1, stepStart = 0, ghostStart = 0;
  function now() { return performance.now(); }
  function frame() {
    var t = now();
    render(step, t - stepStart, t - ghostStart);
    requestAnimationFrame(frame);
  }
  function goTo(s, ms) {
    step = s;
    stepStart = now() - ms;
    if (s === 1) ghostStart = stepStart;
    if (s === 2 && ghostStart === 0) ghostStart = stepStart;
  }
  function advance() {
    if (step === 2 || (step === 0 && now() - stepStart < ZOOM_MS)) return;
    goTo(step + 1, 0);
  }
  canvas.addEventListener("click", advance);
  diagram.addEventListener("click", advance);
  document.addEventListener("keydown", function (e) {
    if ((e.key === "x" || e.key === "X") && !e.metaKey && !e.ctrlKey) {
      if (step < 1) ghostStart = now();
      goTo(2, DIAGRAM_MS);
      return;
    }
    if (e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) advance();
  });
  window.addEventListener("resize", measure);

  var at = /[?&]at=(-?\d+):(\d+)/.exec(location.search);
  measure();
  if (at) {
    if (+at[1] >= 1) ghostStart = now() - +at[2];
    goTo(Math.min(2, +at[1]), +at[2]);
  }
  requestAnimationFrame(frame);
})();
