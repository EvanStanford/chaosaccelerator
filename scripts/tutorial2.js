// CPAL-1.0 License. See chaosaccelerator.com/license.html

// Bounces between frames, as an animation: a row of balls dropped on a 45 degree line bounces to the wall. With
// the bounce only at frame boundaries they land in clumps; with each bounce at its own moment, evenly.
(function () {
  "use strict";

  // 24 steps a second makes the error about 2.5x what it is at 60, so less zoom shows it. Much lower and the
  // deepest balls would sink out the line's far side.
  var W = 720, H = 1080, G = 800, DT = 1 / 24;
  var THICK = PhysicsEngine.LINE_THICKNESS, RADIUS = 6;
  var LINE = { x: 360, y: 760, length: 480 }; // falls to the right at 45 degrees
  var NX = Math.SQRT1_2, NY = -Math.SQRT1_2; // the line's normal on the balls' side
  var CONTACT = RADIUS + THICK / 2; // ball center to the line's axis at contact
  // Three steps' fall meets the line between x 294 and 423, so the early code bounces these in 3 groups of 4.
  var BALLS = 12, ROW = { x0: 299, x1: 418, y: 60 };
  var TAIL_BALL = 5; // the ball whose path is traced in the zoomed view, the left of the middle two
  var ZOOM_AT = { x: 360, y: 730 }, ZOOM_H = 390; // the zoomed view's center and height in frame units
  var ZOOM_THICK = 1.5; // the line is drawn this much thicker when zoomed in

  var DROP_SPEED = 1; // drops play at real time
  var ZOOM_MS = 1600, REWIND_MS = 1100, SETTLE_MS = 500, UPDATE_MS = 800, GROW_MS = 1400, FADE_MS = 600;
  var FRAME_MS = 1000 / 1.5, SLIDE = 0.35; // slow frames: each moves in the first 35% of its time, then holds
  var RING_MS = 600;

  var STAGE_ASPECT = 16 / 9;
  var LETTERBOX_BG = "#000", PAGE_BG = "#14161c", FRAME_BG = "#0c0d11";
  var BODY = { fill: "#3a63d1", stroke: "#7ea0ff" }, ANCHORED = { fill: "#5a6178", stroke: "#7a8199" };
  var SUNK = { fill: "#c9473c", stroke: "#ff9a8f" };
  var OLD_COLOR = "#ff7a6b", FIXED_COLOR = "#ffcf4d", OLD_DIM = 0.45;
  var GRID_STEP = 50, GRID_COLOR = "rgba(255,255,255,0.05)";
  var KEY_BORDER_PX = 10, KEY_STOPS = 24, TICK_PX = 22;
  var KEY_BAND = 0.8; // share of the key given to the piece of wall the balls land in

  // The builder's key color at t, 0 at the top of the wall to 1 at the bottom; Output y on Sticky Edges.
  var ends = PhysicsEngine.outputColorEnds({ output: { body: 0, property: "y" }, edgeMode: "sticky", bodies: [] });
  function colorAt(t) {
    if (ends.flip) t = 1 - t;
    var fade = PhysicsEngine.outputColorFade(ends, t);
    return "oklch(" + (60 * fade).toFixed(2) + "% " + (0.136 * fade).toFixed(4) + " " + (300 * (1 - t)).toFixed(2) + ")";
  }

  // ---- The runs ----

  function gapOf(p) { return (p.x - LINE.x) * NX + (p.y - LINE.y) * NY - CONTACT; }
  function reflect(vx, vy) {
    var d = vx * NX + vy * NY;
    return d < 0 ? { x: vx - 2 * d * NX, y: vy - 2 * d * NY } : null;
  }

  // The early code: a ball found inside the line at the start of a step bounces from where it is.
  function stepOld(b) {
    b.vy += G * DT;
    var hit = null, v = gapOf(b) < 0 && reflect(b.vx, b.vy);
    if (v) {
      hit = { x: b.x, y: b.y, h: 0 };
      b.vx = v.x;
      b.vy = v.y;
    }
    b.x += b.vx * DT;
    b.y += b.vy * DT;
    return hit;
  }

  // The fix: the step moves to the moment of contact, bounces, and moves on for the rest of the step.
  function stepFixed(b) {
    var vy = b.vy + G * DT, closing = b.vx * NX + vy * NY, t = closing < 0 ? -gapOf(b) / closing : -1;
    if (!(t >= 0 && t <= DT)) {
      b.vy = vy;
      b.x += b.vx * DT;
      b.y += vy * DT;
      return null;
    }
    b.x += b.vx * t;
    b.y += vy * t;
    var hit = { x: b.x, y: b.y, h: t / DT };
    var v = reflect(b.vx, b.vy + G * (t + DT / 2)); // the velocity at the hit, as the engine kicks it
    b.vx = v.x;
    b.vy = v.y + G * (DT / 2 - t);
    b.x += b.vx * (DT - t);
    b.y += b.vy * (DT - t);
    return hit;
  }

  // Ball i's run until its center crosses the wall: frames[k] after k steps (the last one on the wall), hits[k]
  // the bounce in step k + 1, bounce.at when it happened in steps, land.at and land.y where it met the wall.
  function runFrom(i, step) {
    var b = { x: ROW.x0 + (ROW.x1 - ROW.x0) * i / (BALLS - 1), y: ROW.y, vx: 0, vy: 0 };
    var run = { i: i, frames: [{ x: b.x, y: b.y }], hits: [], bounce: null };
    for (var k = 0; k < 600; k++) {
      var from = { x: b.x, y: b.y }, hit = step(b);
      run.hits.push(hit);
      if (hit) run.bounce = { at: k + hit.h, x: hit.x, y: hit.y };
      if (b.x > W) {
        var f = (W - from.x) / (b.x - from.x);
        run.land = { at: k + f, y: from.y + (b.y - from.y) * f };
        run.frames.push({ x: W, y: run.land.y });
        return run;
      }
      run.frames.push({ x: b.x, y: b.y });
    }
    return run;
  }

  var oldRuns = [], fixedRuns = [];
  for (var n = 0; n < BALLS; n++) {
    oldRuns.push(runFrom(n, stepOld));
    fixedRuns.push(runFrom(n, stepFixed));
  }
  function lastLanding(runs) { return Math.max.apply(null, runs.map(function (r) { return r.land.at; })); }

  function lerp(a, b, u) { return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }; }
  // Where a run's ball is s steps in, bending at a bounce inside the step; null once it has met the wall.
  function posAt(run, s) {
    if (s <= 0) return run.frames[0];
    if (s >= run.land.at) return null;
    var k = Math.floor(s), u = s - k, a = run.frames[k], b = run.frames[k + 1], hit = run.hits[k];
    if (k + 2 === run.frames.length) u /= run.land.at - k;
    if (hit && hit.h > 0) return u < hit.h ? lerp(a, hit, u / hit.h) : lerp(hit, b, (u - hit.h) / (1 - hit.h));
    return lerp(a, b, u);
  }

  // The slow frames: from the last step with the row above the zoomed view to the first with every ball out of it.
  var ZOOM_W = ZOOM_H * W / H;
  function anyInZoom(s) {
    return oldRuns.concat(fixedRuns).some(function (r) {
      var p = posAt(r, s);
      return p && Math.abs(p.x - ZOOM_AT.x) < ZOOM_W / 2 + RADIUS && Math.abs(p.y - ZOOM_AT.y) < ZOOM_H / 2 + RADIUS;
    });
  }
  var ZF0 = 0;
  while (oldRuns[0].frames[ZF0 + 1].y + RADIUS < ZOOM_AT.y - ZOOM_H / 2) ZF0++;
  var ZF1 = ZF0 + 1;
  while (anyInZoom(ZF1)) ZF1++;

  // ---- The timeline ----

  // Each click or space press plays one segment.
  var DROP = 0, GRAPH_IN = 1, OLD_LINE = 2, OLD_SHADE = 3, ZOOM_IN = 4, OLD_FRAMES = 5, REWIND = 6, FIXED_FRAMES = 7;
  var FINISH = 8, TAILS = 9;
  var fastRate = DROP_SPEED / (1000 * DT); // steps per ms
  var segMs = [
    lastLanding(oldRuns) / fastRate + SETTLE_MS,
    GROW_MS,
    FADE_MS,
    FADE_MS,
    ZOOM_MS,
    (ZF1 - ZF0) * FRAME_MS,
    REWIND_MS,
    (ZF1 - ZF0) * FRAME_MS,
    UPDATE_MS,
    FADE_MS,
  ];
  var stops = [];
  segMs.reduce(function (at, ms) { stops.push(at + ms); return at + ms; }, 0);

  function locate(ms) {
    if (ms < 0) return { seg: DROP, t: 0 };
    for (var seg = 0; seg < stops.length - 1 && ms > stops[seg]; seg++);
    return { seg: seg, t: Math.min(segMs[seg], ms - (seg ? stops[seg - 1] : 0)) };
  }

  function clamp01(v) { return Math.min(1, Math.max(0, v)); }
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2; }

  // Steps into the slow frames at t ms, and the ms at which they reach step s.
  function slowSteps(t) {
    var k = Math.floor(t / FRAME_MS);
    return ZF0 + k + Math.min(1, (t - k * FRAME_MS) / (SLIDE * FRAME_MS));
  }
  function slowMsAt(s) {
    var k = Math.floor(s - ZF0);
    return k * FRAME_MS + (s - ZF0 - k) * SLIDE * FRAME_MS;
  }

  // Everything that changes with the clock.
  function stateAt(ms) {
    var at = locate(ms), seg = at.seg, t = at.t, st = { seg: seg, t: t, ballAlpha: 1 };
    // 0 before segment s, 1 after it, and in between over its first ms.
    function stepIn(s, ms) { return seg < s ? 0 : seg > s ? 1 : clamp01(t / ms); }
    var update = stepIn(FINISH, UPDATE_MS); // how far the graph has changed over to the fix's landings
    st.grow = seg === GRAPH_IN ? easeInOut(t / GROW_MS) : stepIn(GRAPH_IN, 0);
    st.zoom = seg === ZOOM_IN ? easeInOut(t / ZOOM_MS) : stepIn(ZOOM_IN, 0);
    st.runs = seg >= FIXED_FRAMES ? fixedRuns : oldRuns;
    if (seg === DROP) st.s = t * fastRate;
    else if (seg < ZOOM_IN) st.s = segMs[DROP] * fastRate;
    else if (seg === ZOOM_IN) { st.s = ZF0; st.ballAlpha = 0; } // they fall in from the top of the zoomed view
    else if (seg === OLD_FRAMES || seg === FIXED_FRAMES) st.s = slowSteps(t);
    else if (seg === REWIND) st.s = ZF1 - (ZF1 - ZF0) * easeInOut(t / REWIND_MS);
    else st.s = ZF1;
    // Bounce marks up to these steps, and how strong.
    st.oldMarksTo = seg === OLD_FRAMES ? st.s : seg > OLD_FRAMES ? ZF1 : -1;
    st.oldMarkAlpha = seg <= OLD_FRAMES ? 1 : seg === REWIND ? 1 - (1 - OLD_DIM) * clamp01(t / REWIND_MS) : OLD_DIM;
    st.fixedMarksTo = seg === FIXED_FRAMES ? st.s : seg > FIXED_FRAMES ? ZF1 : -1;
    // The last step trades the bounce marks in the zoomed view for the middle ball's two paths.
    st.tailAlpha = stepIn(TAILS, FADE_MS);
    st.timeline = stepIn(ZOOM_IN, ZOOM_MS);
    // The early code's landing ticks from the drop on, gone in the last step, when the fix's line comes in.
    st.oldLandTo = seg === DROP ? st.s : Infinity;
    st.tickAlpha = 1 - update;
    st.fixedAlpha = update;
    st.oldLineAlpha = stepIn(OLD_LINE, FADE_MS) * (1 - (1 - OLD_DIM) * update);
    st.oldShadeAlpha = stepIn(OLD_SHADE, FADE_MS);
    return st;
  }

  // ---- Drawing ----

  var canvas = document.getElementById("stage"), ctx = canvas.getContext("2d");
  var dpr = 1, view = null;

  // The wall's piece shown magnified on the graph: centered on the early code's landings, tall enough for the fix's.
  function landY(r) { return r.land.y; }
  var oldYs = oldRuns.map(landY), landYs = oldYs.concat(fixedRuns.map(landY));
  var wallMid = (Math.min.apply(null, oldYs) + Math.max.apply(null, oldYs)) / 2;
  var wallHalf = Math.max(wallMid - Math.min.apply(null, landYs), Math.max.apply(null, landYs) - wallMid) + 6;
  var wallLo = wallMid - wallHalf, wallHi = wallMid + wallHalf;

  // Place on the key for a height on the wall, and back: the landings' piece takes KEY_BAND of it.
  var squeeze = (1 - KEY_BAND) / (H - wallHi + wallLo);
  var knotY = [0, wallLo, wallHi, H], knotT = [0, wallLo * squeeze, wallLo * squeeze + KEY_BAND, 1];
  function piecewise(xs, ys, x) {
    for (var i = 1; i < xs.length - 1 && x > xs[i]; i++);
    return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  }
  function keyAt(y) { return piecewise(knotY, knotT, y); }
  oldRuns.concat(fixedRuns).forEach(function (r) { r.color = colorAt(keyAt(r.land.y)); });

  var keyGradient = ctx.createLinearGradient(0, 0, 0, H);
  for (var i = 0; i <= KEY_STOPS; i++) keyGradient.addColorStop(piecewise(knotT, knotY, i / KEY_STOPS) / H, colorAt(i / KEY_STOPS));

  // The stage centered in the window: the sim, then the graph, centered together.
  function measure() {
    var vw = window.innerWidth, vh = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + "px";
    canvas.style.height = vh + "px";
    var sw = Math.round(Math.min(vw, vh * STAGE_ASPECT)), sh = Math.round(sw / STAGE_ASPECT);
    var sx = Math.round((vw - sw) / 2), sy = Math.round((vh - sh) / 2);
    var pad = Math.max(16, 0.06 * Math.min(sw / 2, sh));
    var h = sh - 2 * pad, simW = h * W / H, gap = 2.5 * pad;
    var graphW = Math.min(h * 0.9, sw - 2 * pad - gap - simW), left = sx + (sw - graphW - gap - simW) / 2;
    view = {
      width: vw, height: vh, pad: pad,
      stage: { x: sx, y: sy, w: sw, h: sh },
      sim: { x: left, y: sy + pad, w: simW, h: h },
      graph: { x: left + simW + gap, y: sy + pad, w: graphW, h: h },
    };
  }

  // Frame units to the screen, from the whole frame (zoom 0) to the zoomed view (zoom 1).
  function camera(zoom) {
    var r = view.sim, k0 = r.h / H, k1 = r.h / ZOOM_H, k = k0 * Math.pow(k1 / k0, zoom);
    var moved = (1 - k0 / k) / (1 - k0 / k1);
    var cx = W / 2 + (ZOOM_AT.x - W / 2) * moved, cy = H / 2 + (ZOOM_AT.y - H / 2) * moved;
    return { k: k, x: r.x + r.w / 2 - cx * k, y: r.y + r.h / 2 - cy * k };
  }

  function drawGrid(px) {
    ctx.lineWidth = px;
    ctx.strokeStyle = GRID_COLOR;
    ctx.beginPath();
    for (var x = (W / 2) % GRID_STEP; x < W; x += GRID_STEP) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (var y = (H / 2) % GRID_STEP; y < H; y += GRID_STEP) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }

  // The builder's Output key along y, ruled every half its thickness.
  function drawKeyBorder(px) {
    var b = KEY_BORDER_PX * px;
    ctx.fillStyle = keyGradient;
    ctx.fillRect(0, 0, W, b);
    ctx.fillRect(0, H - b, W, b);
    ctx.fillRect(0, b, b, H - 2 * b);
    ctx.fillRect(W - b, b, b, H - 2 * b);
    var first = b / 2, last = H - b / 2, intervals = Math.max(1, Math.round((last - first) / (b / 2)));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
    ctx.lineWidth = px;
    ctx.beginPath();
    for (var k = 0; k <= intervals; k++) {
      var y = first + k * (last - first) / intervals;
      ctx.moveTo(0, y);
      ctx.lineTo(k === 0 || k === intervals ? W : b, y);
      if (k > 0 && k < intervals) { ctx.moveTo(W - b, y); ctx.lineTo(W, y); }
    }
    ctx.stroke();
  }

  // The anchored line, drawn a ball's radius toward the balls so its surface is where a ball's center is at contact.
  // It widens downward with the zoom, keeping that surface in place.
  function drawLine(px, zoom) {
    var thick = THICK * (1 + (ZOOM_THICK - 1) * zoom), off = CONTACT - thick / 2;
    var dx = Math.SQRT1_2 * LINE.length / 2, dy = dx, ox = NX * off, oy = NY * off;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(LINE.x - dx + ox, LINE.y - dy + oy);
    ctx.lineTo(LINE.x + dx + ox, LINE.y + dy + oy);
    ctx.strokeStyle = ANCHORED.stroke;
    ctx.lineWidth = thick + 2 * px;
    ctx.stroke();
    ctx.strokeStyle = ANCHORED.fill;
    ctx.lineWidth = thick - 2 * px;
    ctx.stroke();
  }
  // The line's surface, brightened in the zoomed view.
  function drawSurface(px, zoom) {
    if (!(zoom > 0)) return;
    var dx = Math.SQRT1_2 * LINE.length / 2, dy = dx, ox = NX * CONTACT, oy = NY * CONTACT;
    ctx.save();
    ctx.globalAlpha = zoom;
    ctx.lineCap = "butt";
    ctx.strokeStyle = "rgba(255,255,255,0.8)";
    ctx.lineWidth = 1.5 * px;
    ctx.beginPath();
    ctx.moveTo(LINE.x - dx + ox, LINE.y - dy + oy);
    ctx.lineTo(LINE.x + dx + ox, LINE.y + dy + oy);
    ctx.stroke();
    ctx.restore();
  }

  // The balls, reddened in the zoomed view while inside the line.
  function drawBalls(st, px) {
    ctx.save();
    ctx.globalAlpha = st.ballAlpha;
    ctx.lineWidth = 2 * px;
    st.runs.forEach(function (run) {
      var p = posAt(run, st.s);
      if (!p) return;
      var sunk = gapOf(p) < -0.01 && st.zoom > 0.5;
      ctx.fillStyle = sunk ? SUNK.fill : BODY.fill;
      ctx.strokeStyle = sunk ? SUNK.stroke : BODY.stroke;
      ctx.beginPath();
      ctx.arc(p.x, p.y, RADIUS, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  }

  // A run's path up to step s: a dot at each frame, joined by a line that also passes through a bounce between
  // frames, marked with an X.
  function drawTail(run, s, color, alpha, px) {
    if (!(alpha > 0) || !(s > 0)) return;
    var end = Math.min(s, run.land.at), pts = [], dots = [], crosses = [];
    for (var k = 0; k <= end && k < run.frames.length - 1; k++) {
      pts.push(run.frames[k]);
      dots.push(run.frames[k]);
      var hit = run.hits[k];
      if (hit && hit.h > 0 && k + hit.h <= end) { pts.push(hit); crosses.push(hit); }
    }
    pts.push(posAt(run, end) || run.frames[run.frames.length - 1]);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5 * px;
    ctx.lineJoin = "round";
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
    ctx.stroke();
    ctx.fillStyle = color;
    dots.forEach(function (p) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3 * px, 0, 2 * Math.PI);
      ctx.fill();
    });
    var arm = 9 * px;
    ctx.lineCap = "round";
    ctx.beginPath();
    crosses.forEach(function (p) {
      ctx.moveTo(p.x - arm, p.y - arm);
      ctx.lineTo(p.x + arm, p.y + arm);
      ctx.moveTo(p.x - arm, p.y + arm);
      ctx.lineTo(p.x + arm, p.y - arm);
    });
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.lineWidth = 5.5 * px;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 * px;
    ctx.stroke();
    ctx.restore();
  }

  // A dot where each ball's center was when it bounced, with a ring as it appears during the slow frames.
  function drawMarks(runs, to, color, alpha, st, px, ringsIn) {
    if (!(alpha * st.zoom > 0)) return;
    ctx.save();
    runs.forEach(function (run) {
      var b = run.bounce;
      if (!(b.at < to)) return;
      var age = st.seg === ringsIn ? st.t - slowMsAt(b.at) : Infinity;
      if (age < RING_MS) {
        var u = age / RING_MS;
        ctx.globalAlpha = st.zoom * (1 - u);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 * px;
        ctx.beginPath();
        ctx.arc(b.x, b.y, (5 + 28 * easeOut(u)) * px, 0, 2 * Math.PI);
        ctx.stroke();
      }
      ctx.globalAlpha = alpha * st.zoom;
      ctx.fillStyle = color;
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.lineWidth = 1.5 * px;
      ctx.beginPath();
      ctx.arc(b.x, b.y, 4.5 * px, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  }

  // A short tick on the wall where each ball landed.
  function drawLandings(runs, to, alpha, px) {
    if (!(alpha > 0)) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = px;
    ctx.beginPath();
    runs.forEach(function (run) {
      if (run.land.at > to) return;
      ctx.moveTo(W, run.land.y);
      ctx.lineTo(W - TICK_PX * px, run.land.y);
    });
    ctx.stroke();
    ctx.restore();
  }

  function drawSim(st) {
    var r = view.sim, cam = camera(st.zoom), px = 1 / cam.k;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.fillStyle = FRAME_BG;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.setTransform(dpr * cam.k, 0, 0, dpr * cam.k, dpr * cam.x, dpr * cam.y);
    drawGrid(px);
    drawKeyBorder(px);
    drawLandings(oldRuns, st.oldLandTo, st.tickAlpha, px);
    drawLine(px, st.zoom);
    drawTail(oldRuns[TAIL_BALL], ZF1, OLD_COLOR, st.tailAlpha, px);
    drawTail(fixedRuns[TAIL_BALL], ZF1, FIXED_COLOR, st.tailAlpha, px);
    drawBalls(st, px);
    drawSurface(px, st.zoom);
    drawMarks(oldRuns, st.oldMarksTo, OLD_COLOR, st.oldMarkAlpha * (1 - st.tailAlpha), st, px, OLD_FRAMES);
    drawMarks(fixedRuns, st.fixedMarksTo, FIXED_COLOR, 1 - st.tailAlpha, st, px, FIXED_FRAMES);
    ctx.restore();
  }

  // The landings magnified: the wall's piece on both side edges with a tick per landing, and each ball's
  // landing height in its own column, left to right along the row.
  function graphY(g, y) { return g.y + (y - wallLo) / (wallHi - wallLo) * g.h; }
  function graphX(g, i) { var strip = KEY_BORDER_PX; return g.x + strip + i * (g.w - 2 * strip) / BALLS; }

  // The graph's rectangle, grown out of the piece of wall it magnifies.
  function graphRect(st) {
    var g = view.graph, cam = camera(0), u = st.grow;
    var from = { x: cam.x + W * cam.k - KEY_BORDER_PX, y: cam.y + wallLo * cam.k, w: KEY_BORDER_PX, h: (wallHi - wallLo) * cam.k };
    return { x: from.x + (g.x - from.x) * u, y: from.y + (g.y - from.y) * u, w: from.w + (g.w - from.w) * u, h: from.h + (g.h - from.h) * u };
  }

  // Each ball's column in the color of where it met the wall.
  function drawGraphColors(g, runs, alpha) {
    if (!(alpha > 0)) return;
    ctx.globalAlpha = alpha;
    runs.forEach(function (run) {
      var x0 = Math.round(graphX(g, run.i)), x1 = Math.round(graphX(g, run.i + 1));
      ctx.fillStyle = run.color;
      ctx.fillRect(x0, g.y, x1 - x0, g.h);
    });
    ctx.globalAlpha = 1;
  }
  // The landings as one smooth sweep of color, the landing height drawn straight from ball to ball.
  function drawGraphGradient(g, runs, alpha) {
    if (!(alpha > 0)) return;
    var x0 = Math.round(graphX(g, 0)), x1 = Math.round(graphX(g, BALLS));
    var fill = ctx.createLinearGradient(x0, 0, x1, 0), stops = 8 * BALLS;
    for (var k = 0; k <= stops; k++) {
      var p = k / stops * BALLS - 0.5, i = Math.max(0, Math.min(BALLS - 2, Math.floor(p)));
      var y = runs[i].land.y + (runs[i + 1].land.y - runs[i].land.y) * (p - i);
      fill.addColorStop(k / stops, colorAt(keyAt(y)));
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    ctx.fillRect(x0, g.y, x1 - x0, g.h);
    ctx.globalAlpha = 1;
  }

  function drawGraphTicks(g, runs, alpha) {
    if (!(alpha > 0)) return;
    var reach = KEY_BORDER_PX + TICK_PX;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    runs.forEach(function (run) {
      var y = graphY(g, run.land.y);
      ctx.moveTo(g.x, y);
      ctx.lineTo(g.x + reach, y);
      ctx.moveTo(g.x + g.w, y);
      ctx.lineTo(g.x + g.w - reach, y);
    });
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawGraphRuns(g, runs, color, alpha) {
    if (!(alpha > 0)) return;
    function x(run) { return graphX(g, run.i + 0.5); }
    function y(run) { return graphY(g, run.land.y); }
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    runs.forEach(function (run, k) {
      if (k) ctx.lineTo(x(run), y(run));
      else ctx.moveTo(x(run), y(run));
    });
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.lineWidth = 1.5;
    runs.forEach(function (run) {
      ctx.beginPath();
      ctx.arc(x(run), y(run), 4.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }

  function drawGraph(st) {
    if (!(st.grow > 0)) return;
    var g = graphRect(st), strip = KEY_BORDER_PX, cam = camera(st.zoom);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // A bracket on the piece of wall the graph magnifies and lines out to the graph, while the whole frame shows.
    var fade = clamp01(st.grow * 3) * (1 - clamp01(st.zoom * 4));
    if (fade > 0) {
      var wx = cam.x + W * cam.k, top = cam.y + wallLo * cam.k, bottom = cam.y + wallHi * cam.k;
      ctx.globalAlpha = fade;
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(g.x, g.y);
      ctx.lineTo(wx + 6, top);
      ctx.moveTo(g.x, g.y + g.h);
      ctx.lineTo(wx + 6, bottom);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.7)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(wx + 3, top);
      ctx.lineTo(wx + 6, top);
      ctx.lineTo(wx + 6, bottom);
      ctx.lineTo(wx + 3, bottom);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.rect(g.x, g.y, g.w, g.h);
    ctx.clip();
    ctx.fillStyle = FRAME_BG;
    ctx.fillRect(g.x, g.y, g.w, g.h);
    drawGraphColors(g, oldRuns, st.oldShadeAlpha);
    drawGraphGradient(g, fixedRuns, st.fixedAlpha);
    var key = ctx.createLinearGradient(0, g.y, 0, g.y + g.h);
    for (var k = 0; k <= KEY_STOPS; k++) key.addColorStop(k / KEY_STOPS, colorAt(keyAt(wallLo + (wallHi - wallLo) * k / KEY_STOPS)));
    ctx.fillStyle = key;
    ctx.fillRect(g.x, g.y, strip, g.h);
    ctx.fillRect(g.x + g.w - strip, g.y, strip, g.h);
    drawGraphTicks(g, oldRuns, st.tickAlpha);
    drawGraphRuns(g, oldRuns, OLD_COLOR, st.oldLineAlpha);
    drawGraphRuns(g, fixedRuns, FIXED_COLOR, st.fixedAlpha);
    ctx.restore();
  }

  // Under the zoomed view: a tick per frame, where the playback is, and a dot at each bounce's moment.
  function drawTimeline(st) {
    if (!(st.timeline > 0)) return;
    var r = view.sim, y = r.y + r.h + view.pad / 2, inset = 12;
    function x(s) { return r.x + inset + (s - ZF0) / (ZF1 - ZF0) * (r.w - 2 * inset); }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = st.timeline;
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x(ZF0), y);
    ctx.lineTo(x(ZF1), y);
    for (var s = ZF0; s <= ZF1; s++) { ctx.moveTo(x(s), y - 8); ctx.lineTo(x(s), y + 8); }
    ctx.stroke();
    function dots(runs, to, color, alpha) {
      ctx.globalAlpha = st.timeline * alpha;
      ctx.fillStyle = color;
      runs.forEach(function (run) {
        var at = run.bounce.at;
        if (!(at < to) || at < ZF0 || at > ZF1) return;
        ctx.beginPath();
        ctx.arc(x(at), y, 3.5, 0, 2 * Math.PI);
        ctx.fill();
      });
    }
    dots(oldRuns, st.oldMarksTo, OLD_COLOR, st.oldMarkAlpha);
    dots(fixedRuns, st.fixedMarksTo, FIXED_COLOR, 1);
    var head = x(Math.min(ZF1, Math.max(ZF0, st.s)));
    ctx.globalAlpha = st.timeline;
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.moveTo(head, y - 10);
    ctx.lineTo(head - 6, y - 19);
    ctx.lineTo(head + 6, y - 19);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function render(ms) {
    var st = stateAt(ms);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = LETTERBOX_BG;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.fillStyle = PAGE_BG;
    ctx.fillRect(view.stage.x, view.stage.y, view.stage.w, view.stage.h);
    drawSim(st);
    drawGraph(st);
    drawTimeline(st);
  }

  // ---- Stepping ----

  // Each click or space press plays the next segment: the drop, the graph growing out of the wall, its line, its
  // colors, the zoom, the early code's slow frames, the rewind, the fix's slow frames, the fix's landings on the
  // graph, then the middle ball's paths. Presses while one plays are ignored.
  var clock = -1, stopIndex = -1, lastFrame = 0, playing = false;
  function frame(now) {
    clock = Math.min(stops[stopIndex], Math.max(0, clock) + Math.min(100, now - lastFrame));
    lastFrame = now;
    render(clock);
    if (clock < stops[stopIndex]) requestAnimationFrame(frame);
    else playing = false;
  }
  function advance() {
    if (playing || stopIndex === stops.length - 1) return;
    stopIndex++;
    playing = true;
    lastFrame = performance.now();
    requestAnimationFrame(frame);
  }
  canvas.addEventListener("click", advance);
  document.addEventListener("keydown", function (e) {
    // x jumps to the end.
    if ((e.key === "x" || e.key === "X") && !e.metaKey && !e.ctrlKey) {
      stopIndex = stops.length - 1;
      clock = stops[stopIndex];
      render(clock);
      return;
    }
    if (e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) advance();
  });
  window.addEventListener("resize", function () {
    measure();
    render(clock);
  });
  measure();
  render(-1);
})();
