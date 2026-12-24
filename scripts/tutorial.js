// CPAL-1.0 License. See chaosaccelerator.com/license.html

// How the map is made, as an animation: each square of a small map is one run of the scene, played on
// the left, colored by where the ball leaves the frame, then shrunk into its square on the right. Then the
// pixels shrink to a quarter and fast runs fill the gaps, a row at a time, then 8 x 8 blocks at a time; after
// that the pixels halve a level at a time.
(function () {
  "use strict";

  // The scene, and an Inspect line whose two ends are the corners of the box that becomes the map.
  // On row START_ROW the ball falls 2 m (375 px a meter) before it meets the sphere.
  var LINK = "#map/v:1.0,body:ci:-1.7689:460.38:0:45;ci:-1.7689:-420.12:0:85.5!,xinp:0.x,yinp:0.y,outp:0.y,step:800," +
    "frmw:1080,frmh:1590,ctrx:-12.9,ctry:-234,insp:l:-.153:.447525:.153:-.447525:30";
  var BOX_COLUMNS = 8, COLUMNS = 9; // squares across the Inspect box, and across the map, which runs on past its right side
  var X_STRETCH = 2.6; // the map is drawn this much wider than its own shape: a square covers this much more y than x
  var START_COL = 5, START_ROW = 2; // the first square

  // A square's turn, phase by phase.
  var OUTLINE = 0, SPAWN = 1, RUN = 2, POINT = 3, FILL = 4, HOLD = 5, FLY = 6, UNHIGHLIGHT = 7;
  var PHASE_MS = [500, 400, null, 1000, 500, 300, 1100, 250]; // RUN lasts as long as its run
  var DT = 1 / 60; // one step
  var RUN_SPEED = 1.3; // at 1x a run plays 30% faster than real time
  var SHRINK_MS = 1200; // each shrink of the pixels
  // Level 0: the first PLAYED squares one after another at 1x, then fast runs from FAST_FIRST_MS long, each
  // FAST_GROWTH times shorter than the last, their colors flying to the map while the next ones run.
  var PLAYED = 3, FAST_FIRST_MS = 400, FAST_GROWTH = 1.1;
  // Fast runs: level 1 takes FAST_ROW_MS a row, and each color flies FAST_FLY_MS. At a press no more start, and once
  // the last color lands the sim splits into BLOCK x BLOCK small ones over GRID_MS, each grid of runs flying to a
  // block, BLOCK_SLOWER times as long apart as single runs.
  var FAST_ROW_MS = 1000, FAST_FLY_MS = 550, GRID_MS = 700, BLOCK = 8, BLOCK_SLOWER = 4;
  var SMALL_SIM_GAP = 0.2; // space between the small sims, in their widths
  var START_AT_SHRINK = false; // true opens with level 0 filled in, ready for the first shrink

  var STAGE_ASPECT = 16 / 9; // the picture's shape, black bars around it in a window of any other
  var LETTERBOX_BG = "#000", PAGE_BG = "#14161c", FRAME_BG = "#0c0d11";
  var BODY = { fill: "#3a63d1", stroke: "#7ea0ff" }, ANCHORED = { fill: "#5a6178", stroke: "#7a8199" };
  var GHOST = { fill: "#a9aeb9", stroke: "#cfd3db" };
  var GHOST_SCALE = 1, GHOSTS_SHOWN = 5, GHOST_FADE_MS = 400; // the ball's size; about 5 at once
  var GHOSTS_GONE_AFTER = 20; // squares until no ghost shows at all
  var TRAIL_COLOR = "#d3ddff", TRAIL_CASING = "rgba(0,0,0,0.55)", TRAIL_PX = 3;
  var OUTLINE_COLOR = "#ffcf4d";
  var GRID_STEP = 50, GRID_COLOR = "rgba(255,255,255,0.05)";
  var KEY_BORDER_PX = 10, KEY_STOPS = 24;
  var SPOT_RING_PX = 45; // how far the ring around the edge mark spreads

  var link = ShareUrl.decode(LINK);
  var scene = PhysicsCoords.toEngineJSON(link.scene, link.scene);
  var W = scene.frameWidth, H = scene.frameHeight;
  var output = scene.output, alongY = output.property === "y";
  var ends = PhysicsEngine.outputColorEnds(scene);

  // The builder's key color at t, the Output's place along its axis (0 to 1); x and y stop at hue 300 on Sticky Edges.
  function colorAt(t) {
    if (ends.flip) t = 1 - t;
    var fade = PhysicsEngine.outputColorFade(ends, t);
    return "oklch(" + (60 * fade).toFixed(2) + "% " + (0.136 * fade).toFixed(4) + " " + (300 * (1 - t)).toFixed(2) + ")";
  }

  // ---- The runs ----

  // One square of the map in map units (the Input body's offset, y up), BOX_COLUMNS of them across the Inspect box,
  // and the map's top left: as many rows as fit the box's height, centered on it.
  var box = link.view.inspect[0];
  var cellX = Math.abs(box.b.x - box.a.x) / BOX_COLUMNS, cellY = cellX * X_STRETCH;
  var ROWS = Math.round(Math.abs(box.a.y - box.b.y) / cellY);
  var mapLeft = Math.min(box.a.x, box.b.x), mapTop = (box.a.y + box.b.y) / 2 + ROWS * cellY / 2;
  var watched = PhysicsHingeGeometry.wrapWatchedBodyIndices(scene);

  function pose(b) { return { x: b.x, y: b.y, angle: b.angle }; }

  // Which edge the center crossed at p, and the point on it.
  function crossingEdge(p) {
    var gaps = [p.x, W - p.x, p.y, H - p.y], which = gaps.indexOf(Math.min.apply(null, gaps));
    return { which: which, x: which === 0 ? 0 : which === 1 ? W : p.x, y: which === 2 ? 0 : which === 3 ? H : p.y };
  }

  // Steps the scene from map point (u, v), in squares from the top left, until the center leaves the frame.
  function simulate(u, v) {
    var sim = PhysicsEngine.cloneScene(scene);
    sim.bodies.forEach(PhysicsEngine.computeMass);
    sim.bodies[scene.xInput.body].x += mapLeft + u * cellX;
    sim.bodies[scene.yInput.body].y -= mapTop - v * cellY;
    var start = sim.bodies.map(pose), rows = [], flags = [], stop = null;
    while (!stop && rows.length < sim.simulationSteps) {
      PhysicsEngine.step(sim, DT, { wrapFlags: flags });
      rows.push(sim.bodies.map(function (b, j) {
        return { x: b.x, y: b.y, angle: b.angle, wrapX: !!(flags[j] & 1), wrapY: !!(flags[j] & 2) };
      }));
      if (flags.some(Boolean)) stop = PhysicsHingeGeometry.findWrapStopStep(rows, watched, null, W, H, start, DT);
    }
    return { start: start, rows: rows, stop: stop };
  }

  // The Output's place along its axis at p, 0 to 1.
  function placeOf(p) { return Math.min(1, Math.max(0, alongY ? p.y / H : p.x / W)); }

  // Just the place the run from (u, v) ends at, which is all a map pixel needs.
  function placeFrom(u, v) {
    var s = simulate(u, v), rows = s.rows;
    return placeOf(s.stop ? PhysicsHingeGeometry.findWrapStopStep(rows, watched, output.body, W, H, s.start, DT) :
      rows[rows.length - 1][output.body]);
  }

  // The run from (u, v): frames[k] is every body after k steps, final the state at the crossing, steps
  // (fractional) when that happened.
  function runFrom(u, v) {
    var s = simulate(u, v), start = s.start, rows = s.rows, stop = s.stop;
    var run = { u: u, v: v };
    if (stop) {
      run.frames = [start].concat(rows.slice(0, stop.step));
      run.final = start.map(function (b, j) { return pose(PhysicsHingeGeometry.findWrapStopStep(rows, watched, j, W, H, start, DT)); });
      run.steps = stop.step + stop.tFrac / DT;
    } else {
      run.frames = [start].concat(rows.slice(0, -1));
      run.final = rows[rows.length - 1].map(pose);
      run.steps = rows.length;
    }
    var end = run.final[output.body];
    run.t = placeOf(end);
    run.color = colorAt(run.t);
    run.edge = stop ? crossingEdge(end) : null;
    return run;
  }

  // Outward from (col, row) of a cols x rows grid, a turn at a time, skipping places off it.
  function spiralOrder(cols, rows, col, row) {
    var order = [{ col: col, row: row }], moves = [[-1, 0], [0, -1], [1, 0], [0, 1]]; // left, up, right, down
    for (var length = 1, turn = 0; order.length < cols * rows; turn++) {
      var move = moves[turn % 4];
      for (var k = 0; k < length; k++) {
        col += move[0];
        row += move[1];
        if (col >= 0 && col < cols && row >= 0 && row < rows) order.push({ col: col, row: row });
      }
      if (turn % 2 === 1) length++;
    }
    return order;
  }

  // ---- The map's levels ----

  // Each level's pixel size in squares and its lattice, centers at (k + offset) * size from the top left, and how
  // dark the lines between its pixels are. A level keeps the last one's centers; from level 1 on, the lattice takes
  // in the map's edges, where pixels are cut in half. A blend level fades in over the last one instead.
  var LEVELS = [
    { w: 1, h: 1, ox: 0.5, oy: 0.5, grid: 0.12 },
    { w: 0.25, h: 0.25, ox: 0, oy: 0, grid: 0.09 },
    { w: 0.125, h: 0.125, ox: 0, oy: 0, grid: 0.03 },
    { w: 0.0625, h: 0.0625, ox: 0, oy: 0, grid: 0.012 },
    { w: 0.03125, h: 0.03125, ox: 0, oy: 0, grid: 0 },
    { w: 1 / 64, h: 1 / 64, ox: 0, oy: 0, grid: 0, blend: true },
    { w: 1 / 128, h: 1 / 128, ox: 0, oy: 0, grid: 0, blend: true },
    // Rendered ahead of time from LINK with 16 x 4 samples a pixel, so lines thinner than a pixel stay whole.
    { w: 1 / 256, h: 1 / 256, ox: 0, oy: 0, grid: 0, blend: true, picture: "assets/tutorial-map.png?v=m330" },
  ];
  // From EXACT_LEVELS on, a new point is run only where the last level's points around it differ by more than
  // SMOOTH_T, and is their average elsewhere.
  var EXACT_LEVELS = 5, SMOOTH_T = 0.01;
  var LUT_SIZE = 4096; // key colors stored along t

  // Every square shown on the left, and every pixel; shownAt is when one is on the map.
  var total = 0, squares = [], pixels = [];
  function play(run, level, speed, ring) {
    run.level = level;
    run.speed = speed;
    run.ring = ring;
    // The first square's ball is in from the start, so it has no spawn.
    run.early = squares.length < 1;
    // phaseMs at 1x, phaseStart on the real clock.
    run.phaseMs = PHASE_MS.map(function (ms, phase) {
      if (phase === RUN) return run.steps * DT * 1000 / RUN_SPEED;
      return phase === SPAWN && run.early ? 0 : ms;
    });
    run.phaseStart = run.phaseMs.map(function (ms) { var at = total; total += ms / speed; return at; });
    run.end = total;
    run.shownAt = run.phaseStart[UNHIGHLIGHT];
    squares.push(run);
    pixels.push(run);
  }
  // Level 0's squares in order: the first PLAYED in full, the rest as fast runs ({ s, d, p } in fast0), never
  // shorter than a level 1 run.
  var fast0 = [];
  function playLevel(points) {
    var d = FAST_FIRST_MS * FAST_GROWTH;
    points.forEach(function (p, i) {
      var run = runFrom(p.u, p.v);
      if (i < PLAYED) {
        play(run, 0, 1, true);
        return;
      }
      d = Math.max(FAST_ROW_MS / latticeSize(1).x, d / FAST_GROWTH);
      run.shownAt = total + d + FAST_FLY_MS;
      fast0.push({ s: total, d: d, p: run });
      pixels.push(run);
      total += d;
    });
    pixels.forEach(function (p) { total = Math.max(total, p.shownAt); });
  }
  // fullAt[level]: when that level is filled in, and the shrink into the next one starts.
  var fullAt = [];
  playLevel(spiralOrder(COLUMNS, ROWS, START_COL, START_ROW).map(function (cell) { return { u: cell.col + 0.5, v: cell.row + 0.5 }; }));
  fullAt.push(total);
  total += SHRINK_MS;
  // Where each level 0 run started, when, and how long its ghost takes to count as the newest.
  var starts = squares.map(function (sq) {
    return { at: sq.phaseStart[RUN], ms: GHOST_FADE_MS / sq.speed, p: sq.frames[0][scene.xInput.body] };
  }).concat(fast0.map(function (f) {
    return { at: f.s, ms: f.d, p: f.p.frames[0][scene.xInput.body] };
  }));
  function latticeSize(level) {
    return { x: Math.round(COLUMNS / LEVELS[level].w) + 1, y: Math.round(ROWS / LEVELS[level].h) + 1 };
  }

  // Level 1 at speed: one run at a time, row by row, then blocks once the viewer moves on.
  var NX = latticeSize(1).x, NY = latticeSize(1).y;
  var lattice = []; // every level 1 point by j * NX + i, level 0's squares included
  pixels.forEach(function (p) { lattice[Math.round(p.v / LEVELS[1].h) * NX + Math.round(p.u / LEVELS[1].w)] = p; });
  var fastRows = [];
  for (var j = 0; j < NY; j++) {
    fastRows.push([]);
    for (var i = 0; i < NX; i++) {
      if (lattice[j * NX + i]) continue;
      var u = i * LEVELS[1].w, v = j * LEVELS[1].h, t = placeFrom(u, v);
      lattice[j * NX + i] = { u: u, v: v, i: i, j: j, t: t, color: colorAt(t), shownAt: Infinity };
      fastRows[j].push(lattice[j * NX + i]);
      pixels.push(lattice[j * NX + i]);
    }
  }
  var fast = { start: total, stopAt: Infinity, switchAt: Infinity, runs: [], blocks: [] };
  // Times every level 1 pixel, and every level after, with no single runs starting from stopAt on (Infinity for all
  // of them). The switch to blocks comes as the last color in flight lands.
  function scheduleFast(stopAt) {
    var end = fast.start;
    fast.stopAt = stopAt;
    fast.switchAt = Infinity;
    fast.runs = [];
    fast.blocks = [];
    fastRows.forEach(function (row, r) {
      var d = FAST_ROW_MS / row.length;
      row.forEach(function (p, k) {
        var s = fast.start + r * FAST_ROW_MS + k * d;
        p.shownAt = s < stopAt ? s + d + FAST_FLY_MS : Infinity;
        if (s < stopAt) fast.runs.push({ s: s, d: d, p: p });
      });
    });
    var left = pixels.filter(function (p) { return p.shownAt === Infinity; });
    if (left.length) {
      fast.switchAt = fast.runs.length ? fast.runs[fast.runs.length - 1].p.shownAt : stopAt;
      var top = Math.min.apply(null, left.map(function (p) { return p.j; })), d = BLOCK_SLOWER * FAST_ROW_MS / NX;
      for (var a = top; a < NY; a += BLOCK) {
        for (var b = 0; b < NX; b += BLOCK) {
          var cells = left.filter(function (p) { return p.j >= a && p.j < a + BLOCK && p.i >= b && p.i < b + BLOCK; });
          if (!cells.length) continue;
          var s = fast.switchAt + GRID_MS + fast.blocks.length * d;
          cells.forEach(function (p) { p.shownAt = s + d + FAST_FLY_MS; });
          fast.blocks.push({ s: s, d: d, i: b, j: a });
        }
      }
    }
    pixels.forEach(function (p) { end = Math.max(end, p.shownAt); });
    fullAt.length = 1;
    fullAt.push(end);
    // Levels 2 on appear all at once as their change ends, each drawn from one image. They are worked out after
    // load, a level at a time, as a grid of every lattice point's place t, then painted through the key's colors.
    for (var n = 2; n < LEVELS.length; n++) fullAt.push(end + (n - 1) * SHRINK_MS);
  }
  scheduleFast(Infinity);
  var levelImages = [], grids = [], building = null, nextLevel = 2;
  grids[1] = new Float32Array(lattice.map(function (p) { return p.t; }));

  function keyColors() {
    var strip = document.createElement("canvas"), g;
    strip.width = LUT_SIZE;
    strip.height = 1;
    g = strip.getContext("2d", { willReadFrequently: true });
    for (var k = 0; k < LUT_SIZE; k++) {
      g.fillStyle = colorAt(k / (LUT_SIZE - 1));
      g.fillRect(k, 0, 1, 1);
    }
    return g.getImageData(0, 0, LUT_SIZE, 1).data;
  }
  var lut = keyColors();

  function startLevel(level) {
    var size = latticeSize(level), from = latticeSize(level - 1);
    var image = document.createElement("canvas");
    image.width = size.x;
    image.height = size.y;
    return {
      level: level, nx: size.x, grid: new Float32Array(size.x * size.y), next: 0,
      prev: grids[level - 1], px: from.x, py: from.y,
      image: image, data: image.getContext("2d").createImageData(size.x, size.y), row: 0,
    };
  }

  // Point k of a level: copied if the last level has it, else run, or the mean of the last level's points around it
  // (the 4 corners of its square, or the 6 of the two squares beside its edge) when they agree.
  function fillPoint(b, k) {
    var i = k % b.nx, j = (k - i) / b.nx, x = i >> 1, y = j >> 1, oi = i & 1, oj = j & 1, prev = b.prev, px = b.px;
    if (!oi && !oj) {
      b.grid[k] = prev[y * px + x];
      return;
    }
    if (b.level >= EXACT_LEVELS) {
      var lo = Infinity, hi = -Infinity;
      for (var yy = Math.max(0, oj ? y : y - 1); yy <= Math.min(b.py - 1, y + 1); yy++) {
        for (var xx = Math.max(0, oi ? x : x - 1); xx <= Math.min(px - 1, x + 1); xx++) {
          var q = prev[yy * px + xx];
          if (q < lo) lo = q;
          if (q > hi) hi = q;
        }
      }
      if (hi - lo <= SMOOTH_T) {
        var x2 = x + oi, y2 = y + oj;
        b.grid[k] = (prev[y * px + x] + prev[y * px + x2] + prev[y2 * px + x] + prev[y2 * px + x2]) / 4;
        return;
      }
    }
    b.grid[k] = placeFrom(i * LEVELS[b.level].w, j * LEVELS[b.level].h);
  }

  // Row r of a level's image, each texel the key color at its point.
  function paintRow(b, r) {
    var out = b.data.data;
    for (var c = 0; c < b.nx; c++) {
      var o = 4 * (r * b.nx + c), at = 4 * Math.round(b.grid[r * b.nx + c] * (LUT_SIZE - 1));
      out[o] = lut[at];
      out[o + 1] = lut[at + 1];
      out[o + 2] = lut[at + 2];
      out[o + 3] = 255;
    }
  }

  // Works on the next level while more() says to go on, a few points or a row at a time.
  function work(more) {
    while (nextLevel < LEVELS.length && more()) {
      if (LEVELS[nextLevel].picture) {
        nextLevel++;
        continue;
      }
      var b = building || (building = startLevel(nextLevel));
      if (b.next < b.grid.length) {
        for (var k = 0; k < 16 && b.next < b.grid.length; k++) fillPoint(b, b.next++);
        continue;
      }
      if (b.row < b.image.height) {
        paintRow(b, b.row++);
        continue;
      }
      b.image.getContext("2d").putImageData(b.data, 0, 0);
      levelImages[b.level] = b.image;
      var after = LEVELS[b.level + 1];
      grids[b.level] = after && !after.picture ? b.grid : null;
      grids[b.level - 1] = null;
      building = null;
      nextLevel++;
      if (!playing) render(clock);
    }
  }
  // Slices stay short while a step plays, so its frames keep time.
  function workInBackground() {
    var until = performance.now() + (playing ? 3 : 30);
    work(function () { return performance.now() < until; });
    if (nextLevel < LEVELS.length) setTimeout(workInBackground, 0);
  }
  LEVELS.forEach(function (L, n) {
    if (!L.picture) return;
    var image = new Image();
    image.onload = function () {
      levelImages[n] = image;
      if (!playing) render(clock);
    };
    image.src = L.picture;
  });

  // Where the animation is `ms` in: the square whose turn it is, its phase, and how far into that at 1x.
  function locate(ms) {
    for (var i = 0; i < squares.length; i++) {
      var sq = squares[i];
      if (ms >= sq.end) continue;
      if (ms < sq.phaseStart[OUTLINE]) break;
      var phase = PHASE_MS.length - 1;
      while (phase > 0 && ms < sq.phaseStart[phase]) phase--;
      var into = (ms - sq.phaseStart[phase]) * sq.speed;
      return { square: sq, phase: phase, ms: into, t: Math.min(1, into / sq.phaseMs[phase]) };
    }
    return { square: null };
  }

  // The level the map is at, at ms, and how far through the shrink into it (1 once it has settled).
  function levelAt(ms) {
    var level = 0, p = 1;
    for (var k = 0; k + 1 < LEVELS.length; k++) {
      if (ms > fullAt[k]) { level = k + 1; p = clamp01((ms - fullAt[k]) / SHRINK_MS); }
    }
    return { level: level, p: p };
  }
  function pixelSize(at) {
    var to = LEVELS[at.level];
    if (at.level === 0) return to;
    var from = LEVELS[at.level - 1], e = easeInOut(at.p);
    return { w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e };
  }

  function clamp01(v) { return Math.min(1, Math.max(0, v)); }
  function smooth(t) { return t * t * (3 - 2 * t); }
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2; }
  function overshoot(t) { return t <= 0 ? 0 : 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2); }

  // Every body s steps into the run, straight between logged steps.
  function posesAt(sq, s) {
    if (s >= sq.steps) return sq.final;
    var k = Math.floor(s), a = sq.frames[k], b = k + 1 < sq.frames.length ? sq.frames[k + 1] : sq.final;
    var f = (s - k) / (Math.min(k + 1, sq.steps) - k);
    return a.map(function (p, j) {
      return { x: p.x + (b[j].x - p.x) * f, y: p.y + (b[j].y - p.y) * f, angle: p.angle + (b[j].angle - p.angle) * f };
    });
  }

  // The run on the left at `at`, or null between squares: the steps reached, the ball's grow-in, ms since the edge mark, the fill.
  function runState(at, ms) {
    var first = squares[0];
    if (ms < first.phaseStart[RUN]) return { square: first, s: 0, grow: 1, spotMs: -1, fill: 0 };
    var sq = at.square;
    if (sq && at.phase === OUTLINE && sq.early) return { square: sq, s: 0, grow: overshoot(at.t), spotMs: -1, fill: 0 };
    if (!sq || at.phase === OUTLINE || at.phase === UNHIGHLIGHT) return null;
    return {
      square: sq,
      s: at.phase === RUN ? Math.min(sq.steps, at.ms * RUN_SPEED / 1000 / DT) : at.phase === SPAWN ? 0 : sq.steps,
      grow: at.phase === SPAWN ? overshoot(at.t) : 1,
      spotMs: at.phase >= POINT ? (sq.phaseStart[at.phase] - sq.phaseStart[POINT]) * sq.speed + at.ms : -1,
      fill: at.phase < FILL ? 0 : at.phase === FILL ? easeOut(at.t) : 1,
    };
  }

  // ---- Drawing ----

  var canvas = document.getElementById("stage"), ctx = canvas.getContext("2d");
  var dpr = 1, view = null;

  var keyGradient = alongY ? ctx.createLinearGradient(0, 0, 0, H) : ctx.createLinearGradient(0, 0, W, 0);
  for (var i = 0; i <= KEY_STOPS; i++) keyGradient.addColorStop(i / KEY_STOPS, colorAt(i / KEY_STOPS));

  // The stage centered in the window, the sim against its left side and the map its right, the same margin from each,
  // the same height.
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
    var h = Math.min(sh - 2 * pad, (sw - 3 * pad) / (W / H + COLUMNS / ROWS));
    var simW = h * W / H, mapW = h * COLUMNS / ROWS, top = sy + (sh - h) / 2;
    view = {
      width: vw, height: vh,
      stage: { x: sx, y: sy, w: sw, h: sh },
      sim: { x: sx + pad, y: top, w: simW, h: h },
      map: { x: sx + sw - pad - mapW, y: top, w: mapW, h: h },
      px: W / simW, // one screen pixel of the sim, in frame units
    };
  }
  function snap(v) { return Math.round(v * dpr) / dpr; }
  // A pixel's rect on screen at size (in squares), cut to the map and snapped to device pixels so neighbors meet.
  function pixelRect(p, size) {
    var m = view.map, cell = m.w / COLUMNS;
    var x0 = snap(m.x + Math.max(0, p.u - size.w / 2) * cell), x1 = snap(m.x + Math.min(COLUMNS, p.u + size.w / 2) * cell);
    var y0 = snap(m.y + Math.max(0, p.v - size.h / 2) * cell), y1 = snap(m.y + Math.min(ROWS, p.v + size.h / 2) * cell);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  // The builder's grid, ruled from the frame's center.
  function drawGrid(px) {
    ctx.lineWidth = px;
    ctx.strokeStyle = GRID_COLOR;
    ctx.beginPath();
    for (var x = (W / 2) % GRID_STEP; x < W; x += GRID_STEP) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (var y = (H / 2) % GRID_STEP; y < H; y += GRID_STEP) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }

  // The builder's Output key: the frame's edge shaded along the Output's axis, ruled every half its thickness.
  function drawKeyBorder(px, plain) {
    var b = KEY_BORDER_PX * px, length = alongY ? H : W, span = alongY ? W : H;
    ctx.fillStyle = keyGradient;
    ctx.fillRect(0, 0, W, b);
    ctx.fillRect(0, H - b, W, b);
    ctx.fillRect(0, b, b, H - 2 * b);
    ctx.fillRect(W - b, b, b, H - 2 * b);
    if (plain) return;
    function tick(along, from, to) {
      if (alongY) { ctx.moveTo(from, along); ctx.lineTo(to, along); } else { ctx.moveTo(along, from); ctx.lineTo(along, to); }
    }
    var first = b / 2, last = length - b / 2, intervals = Math.max(1, Math.round((last - first) / (b / 2)));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
    ctx.lineWidth = px;
    ctx.beginPath();
    for (var k = 0; k <= intervals; k++) {
      var at = first + k * (last - first) / intervals;
      if (k === 0 || k === intervals) tick(at, 0, span);
      else { tick(at, 0, b); tick(at, span - b, span); }
    }
    ctx.stroke();
  }

  function drawBall(spec, p, px, grow) {
    var look = spec.isAnchored ? ANCHORED : BODY, r = spec.radius * grow;
    if (!(r > 0)) return;
    ctx.fillStyle = look.fill;
    ctx.strokeStyle = look.stroke;
    ctx.lineWidth = 2 * px;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + Math.cos(p.angle) * r, p.y + Math.sin(p.angle) * r);
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1.5 * px;
    ctx.stroke();
  }

  // Light grey where the latest level 0 runs started: each fades a step as a newer run comes in and is gone once
  // GHOSTS_SHOWN have, and all fade with every run, gone after GHOSTS_GONE_AFTER.
  function drawGhosts(ms, px) {
    var r = GHOST_SCALE * scene.bodies[scene.xInput.body].radius, base = ctx.globalAlpha;
    var last = -1, newer = 0, shown = [];
    while (last + 1 < starts.length && starts[last + 1].at <= ms) last++;
    if (last < 0) return;
    function arrived(i) { return clamp01((ms - starts[i].at) / starts[i].ms); }
    var dim = Math.max(0, last - 1 + arrived(last)) / GHOSTS_GONE_AFTER;
    for (var i = last; i >= 0; i--) {
      var alpha = 1 - newer / GHOSTS_SHOWN - dim;
      if (alpha <= 0) break;
      shown.push({ p: starts[i].p, alpha: alpha });
      newer += arrived(i);
    }
    ctx.fillStyle = GHOST.fill;
    ctx.strokeStyle = GHOST.stroke;
    ctx.lineWidth = 2 * px;
    for (var k = shown.length - 1; k >= 0; k--) {
      ctx.globalAlpha = base * shown[k].alpha;
      ctx.beginPath();
      ctx.arc(shown[k].p.x, shown[k].p.y, r, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    ctx.globalAlpha = base;
  }

  // The ball's path up to step s of its run, in the frame's units.
  function drawTrail(run, s, width) {
    if (!(s > 0)) return;
    var end = posesAt(run, s)[output.body];
    ctx.beginPath();
    for (var k = 0; k < s && k < run.frames.length; k++) ctx.lineTo(run.frames[k][output.body].x, run.frames[k][output.body].y);
    ctx.lineTo(end.x, end.y);
    ctx.lineJoin = "round";
    ctx.strokeStyle = TRAIL_CASING;
    ctx.lineWidth = 2 * width;
    ctx.stroke();
    ctx.strokeStyle = TRAIL_COLOR;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  // Where the ball crossed: a disc of the key's color over it, with a ring going out from it if asked.
  function drawSpot(p, radius, color, ms, px, ring) {
    ctx.lineWidth = 3 * px;
    var u = (ms - 150) / 900;
    if (ring && u >= 0 && u <= 1) {
      ctx.strokeStyle = "rgba(255,255,255," + (0.8 * (1 - u)).toFixed(3) + ")";
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius + SPOT_RING_PX * px * easeOut(u), 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.strokeStyle = "#fff";
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius * overshoot(clamp01(ms / 350)), 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }

  // The scene fitted in rect: the frame (in its run's color as far as the fill has spread), the grid and key,
  // the runs' starts, the trail, the bodies, and the mark where the run crossed the edge. fade dims all but the color.
  function drawSim(rect, state, fade, ms) {
    var px = view.px, k = Math.min(rect.w / W, rect.h / H);
    var frameAt = [dpr * k, 0, 0, dpr * k, dpr * (rect.x + (rect.w - W * k) / 2), dpr * (rect.y + (rect.h - H * k) / 2)];
    var sq = state && state.square, edge = sq && sq.edge;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.fillStyle = state && state.fill >= 1 ? sq.color : FRAME_BG;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.setTransform.apply(ctx, frameAt);
    if (state && state.fill > 0 && state.fill < 1 && edge) {
      ctx.fillStyle = sq.color;
      ctx.beginPath();
      ctx.arc(edge.x, edge.y, state.fill * Math.hypot(Math.max(edge.x, W - edge.x), Math.max(edge.y, H - edge.y)), 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.globalAlpha = fade;
    drawGrid(px);
    drawKeyBorder(px);
    drawGhosts(ms, px);
    var poses = state && posesAt(sq, state.s);
    if (state) drawTrail(sq, state.s, TRAIL_PX * px);
    scene.bodies.forEach(function (spec, j) {
      if (spec.isAnchored) drawBall(spec, spec, px, 1);
      else if (state) drawBall(spec, poses[j], px, state.grow);
    });
    ctx.restore();
    // Over the frame's edge, so outside its clip.
    if (state && state.spotMs >= 0 && edge) {
      ctx.save();
      ctx.setTransform.apply(ctx, frameAt);
      ctx.globalAlpha = fade;
      drawSpot(sq.final[output.body], scene.bodies[output.body].radius, sq.color, state.spotMs, px, sq.ring);
      ctx.restore();
    }
  }

  // The faint lines between a level's pixels.
  function drawLattice(L, alpha) {
    if (!(L.grid * alpha > 0)) return;
    var m = view.map, cell = m.w / COLUMNS;
    ctx.strokeStyle = "rgba(0,0,0," + (L.grid * alpha).toFixed(3) + ")";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var u = (L.ox + 0.5) % 1 * L.w; u < COLUMNS; u += L.w) {
      if (u > 0) { ctx.moveTo(m.x + u * cell, m.y); ctx.lineTo(m.x + u * cell, m.y + m.h); }
    }
    for (var v = (L.oy + 0.5) % 1 * L.h; v < ROWS; v += L.h) {
      if (v > 0) { ctx.moveTo(m.x, m.y + v * cell); ctx.lineTo(m.x + m.w, m.y + v * cell); }
    }
    ctx.stroke();
  }

  // A level's image scaled a texel to a pixel, smoothed once texels are smaller than the screen's pixels, with white
  // between pixels while they shrink to size.
  function drawLevelImage(level, size, alpha) {
    var m = view.map, cell = m.w / COLUMNS, L = LEVELS[level], image = levelImages[level];
    var d = COLUMNS / (image.width - 1) * cell, gap = (L.w - size.w) * cell;
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.x, m.y, m.w, m.h);
    ctx.clip();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = d * dpr < 1;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, m.x - d / 2, m.y - d / 2, image.width * d, image.height * d);
    if (gap > 0) {
      ctx.fillStyle = "#fff";
      for (var i = 0; i + 1 < image.width; i++) ctx.fillRect(m.x + (i + 0.5) * d - gap / 2, m.y, gap, m.h);
      for (var j = 0; j + 1 < image.height; j++) ctx.fillRect(m.x, m.y + (j + 0.5) * d - gap / 2, m.w, gap);
    }
    ctx.restore();
  }

  // White until a run lands in a pixel, the pixels shrinking as each level halves them; the square whose turn it
  // is outlined, with a dot at its center while it runs. While a level shrinks, its pixels are the last level's.
  function drawMap(at, ms) {
    var m = view.map, cell = m.w / COLUMNS, level = levelAt(ms), size = pixelSize(level);
    var blend = level.p < 1 && LEVELS[level.level].blend;
    var shownLevel = level.p < 1 && !blend ? level.level - 1 : level.level;
    // After a jump ahead, a level not ready yet shows as the finest one that is.
    while (shownLevel >= 2 && !levelImages[shownLevel]) {
      shownLevel--;
      size = LEVELS[shownLevel];
      blend = false;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(m.x, m.y, m.w, m.h);
    if (shownLevel >= 2) {
      if (blend) drawLevelImage(shownLevel - 1, LEVELS[shownLevel - 1], 1);
      drawLevelImage(shownLevel, blend ? LEVELS[shownLevel] : size, blend ? easeInOut(level.p) : 1);
    } else {
      pixels.forEach(function (p) {
        if (p.shownAt > ms) return;
        var r = pixelRect(p, size);
        ctx.fillStyle = p.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
      });
    }
    drawLattice(LEVELS[level.level], level.p);
    if (level.p < 1) drawLattice(LEVELS[level.level - 1], 1 - level.p);
    if (!at.square) return;
    var rect = pixelRect(at.square, LEVELS[at.square.level]);
    // The outline closes in on its square, and fades once the color is in.
    var grow = at.phase === OUTLINE ? 0.5 * cell * (1 - easeOut(at.t)) : 0;
    ctx.globalAlpha = at.phase === OUTLINE ? easeOut(at.t) : at.phase === UNHIGHLIGHT ? 1 - at.t : 1;
    ctx.strokeStyle = "rgba(0,0,0,0.8)";
    ctx.lineWidth = 6;
    ctx.strokeRect(rect.x - grow, rect.y - grow, rect.w + 2 * grow, rect.h + 2 * grow);
    ctx.strokeStyle = OUTLINE_COLOR;
    ctx.lineWidth = 3;
    ctx.strokeRect(rect.x - grow, rect.y - grow, rect.w + 2 * grow, rect.h + 2 * grow);
    if (at.phase >= SPAWN && at.phase < FLY) {
      ctx.globalAlpha = at.phase === SPAWN ? at.t : 1;
      ctx.fillStyle = BODY.fill;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(m.x + at.square.u * cell, m.y + at.square.v * cell, 4, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // The finished run shrinking from the left into its square, its drawing fading to leave the color.
  function drawFlight(state, t, ms) {
    var from = view.sim, to = pixelRect(state.square, LEVELS[state.square.level]), e = easeInOut(t);
    var w = from.w * Math.pow(to.w / from.w, e), h = from.h * Math.pow(to.h / from.h, e);
    var x = from.x + from.w / 2 + (to.x + to.w / 2 - from.x - from.w / 2) * e - w / 2;
    var y = from.y + from.h / 2 + (to.y + to.h / 2 - from.y - from.h / 2) * e - h / 2;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.shadowColor = "rgba(0,0,0," + (0.6 * Math.sin(Math.PI * e)).toFixed(3) + ")";
    ctx.shadowBlur = 30 * dpr;
    ctx.shadowOffsetY = 8 * dpr;
    ctx.fillStyle = state.square.color;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
    drawSim({ x: x, y: y, w: w, h: h }, state, 1 - smooth(clamp01((t - 0.1) / 0.6)), ms);
  }

  function drawStage() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = LETTERBOX_BG;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.fillStyle = PAGE_BG;
    ctx.fillRect(view.stage.x, view.stage.y, view.stage.w, view.stage.h);
  }

  function render(ms) {
    var at = locate(ms), state = runState(at, ms), flying = state && at.phase === FLY;
    drawStage();
    if (fast0.length && ms >= fast0[0].s) {
      drawMap(at, ms);
      drawFastFlights(ms);
      drawFastSims(ms);
      return;
    }
    drawSim(view.sim, flying ? null : state, 1, ms);
    drawMap(at, ms);
    if (flying) drawFlight(state, at.t, ms);
  }

  // ---- Level 1 at speed ----

  // The full run from a point, kept for a while since a grid of them is drawn for a few frames.
  var runCache = new Map();
  function cachedRun(p) {
    var run = runCache.get(p);
    if (!run) {
      if (runCache.size > 400) runCache.clear();
      runCache.set(p, run = runFrom(p.u, p.v));
    }
    return run;
  }
  // The run from p, f of the way through, drawn at alpha.
  function runPart(p, f, alpha) {
    var run = p.frames ? p : cachedRun(p);
    return { run: run, s: Math.min(1, f) * run.steps, alpha: alpha };
  }

  // The last of a list of { s, d } started by ms, and the last finished.
  function current(list, ms) {
    var now = null, done = null;
    for (var k = 0; k < list.length && list[k].s <= ms; k++) {
      if (ms < list[k].s + list[k].d) now = list[k];
      else done = list[k];
    }
    return { now: now, done: done };
  }

  // Small sim (i, j) of the BLOCK x BLOCK grid over the sim, its share of the way there at e.
  function smallSim(i, j, e) {
    var r = view.sim, cw = r.w / BLOCK, ch = r.h / BLOCK, gap = SMALL_SIM_GAP * cw;
    var to = { x: r.x + i * cw + gap / 2, y: r.y + j * ch + gap / 2, w: cw - gap, h: ch - gap };
    return { x: r.x + (to.x - r.x) * e, y: r.y + (to.y - r.y) * e, w: r.w + (to.w - r.w) * e, h: r.h + (to.h - r.h) * e };
  }
  function blockPoint(block, i, j) {
    var x = block.i + i, y = block.j + j;
    return x < NX && y < NY ? lattice[y * NX + x] : null;
  }

  // A sim in rect, its frame the color of the last run, with each run part's trail and ball. Small ones keep the big
  // one's line widths, so they read as the same picture shrunk, but for trails, which stay a screen pixel wide.
  function drawFastSim(rect, color, parts, gridAlpha, small, ms) {
    var px = view.px, k = rect.w / W;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.fillStyle = color || FRAME_BG;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * rect.x, dpr * rect.y);
    if (gridAlpha > 0) {
      ctx.globalAlpha = gridAlpha;
      drawGrid(px);
      ctx.globalAlpha = 1;
    }
    drawKeyBorder(px, small);
    drawGhosts(ms, px);
    parts = parts.filter(function (part) { return part.alpha > 0; });
    parts.forEach(function (part) {
      ctx.globalAlpha = part.alpha;
      drawTrail(part.run, part.s, Math.max(TRAIL_PX * px, 1 / k));
    });
    ctx.globalAlpha = 1;
    scene.bodies.forEach(function (spec, j) {
      if (spec.isAnchored) drawBall(spec, spec, px, 1);
      else parts.forEach(function (part) {
        ctx.globalAlpha = part.alpha;
        drawBall(spec, posesAt(part.run, part.s)[j], px, 1);
      });
      ctx.globalAlpha = 1;
    });
    ctx.restore();
  }

  function drawFastSims(ms) {
    var runs = current(fast0.concat(fast.runs), ms), last = runs.done || runs.now, now = runs.now;
    // After the last single run its ball stays at the edge.
    if (ms < fast.switchAt) {
      var part = now ? runPart(now.p, (ms - now.s) / now.d, 1) : ms >= fast.stopAt && last ? runPart(last.p, 1, 1) : null;
      drawFastSim(view.sim, runs.done && runs.done.p.color, part ? [part] : [], 1, false, ms);
      return;
    }
    // Split into the grid, the last single run fading out as the balls of the first block come in, then each block's
    // runs; empty once level 1 is in.
    var e = easeInOut(clamp01((ms - fast.switchAt) / GRID_MS)), blocks = current(fast.blocks, ms), done = ms >= fullAt[1];
    var shown = blocks.now || (ms < fast.switchAt + GRID_MS ? fast.blocks[0] : null), lastBlock = blocks.done;
    for (var j = 0; j < BLOCK; j++) {
      for (var i = 0; i < BLOCK; i++) {
        var p = shown && blockPoint(shown, i, j), q = lastBlock && blockPoint(lastBlock, i, j);
        var f = blocks.now ? (ms - shown.s) / shown.d : 0, parts = [];
        if (last && e < 0.25) parts.push(runPart(last.p, 1, 1 - 4 * e));
        if (!done && p) parts.push(runPart(p, f, blocks.now ? 1 : e));
        drawFastSim(smallSim(i, j, e), done ? null : q ? q.color : last && last.p.color, parts, 1 - 4 * e, e > 0.5, ms);
      }
    }
  }

  // A color shrinking from rect a into rect b.
  function flyColor(a, b, color, e) {
    var w = a.w * Math.pow(b.w / a.w, e), h = a.h * Math.pow(b.h / a.h, e);
    ctx.fillStyle = color;
    ctx.fillRect(a.x + a.w / 2 + (b.x + b.w / 2 - a.x - a.w / 2) * e - w / 2, a.y + a.h / 2 + (b.y + b.h / 2 - a.y - a.h / 2) * e - h / 2, w, h);
  }
  // Every color on its way, newest on top: single runs from the sim, blocks from the grid.
  function drawFastFlights(ms) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    function flying(list, draw) {
      list.forEach(function (f) {
        var e = (ms - f.s - f.d) / FAST_FLY_MS;
        if (e >= 0 && e < 1) draw(f, easeInOut(e));
      });
    }
    flying(fast0, function (f, e) { flyColor(view.sim, pixelRect(f.p, LEVELS[0]), f.p.color, e); });
    flying(fast.runs, function (f, e) { flyColor(view.sim, pixelRect(f.p, LEVELS[1]), f.p.color, e); });
    flying(fast.blocks, function (f, e) {
      for (var j = 0; j < BLOCK; j++) {
        for (var i = 0; i < BLOCK; i++) {
          var p = blockPoint(f, i, j);
          if (p) flyColor(smallSim(i, j, 1), pixelRect(p, LEVELS[1]), p.color, e);
        }
      }
    });
  }

  // ---- Stepping ----

  // Each click or space press plays on to the next stop: for each of the first PLAYED squares the outline, the ball
  // coming in (all but the first), the run, the color, the move to the map; then the rest of level 0; the shrink to
  // level 1, then its fast runs, which a press while they play turns into blocks; then each level after, a shrink
  // and its pixels at once, the finest ones fading in. Other presses while it plays are ignored.
  function stopTimes() {
    var stops = [];
    squares.forEach(function (sq) {
      stops.push(sq.phaseStart[SPAWN]);
      if (sq.phaseMs[SPAWN]) stops.push(sq.phaseStart[RUN]);
      stops.push(sq.phaseStart[POINT], sq.phaseStart[FLY], sq.end);
    });
    stops.push(fullAt[0], fullAt[0] + SHRINK_MS);
    stops.push.apply(stops, fullAt.slice(1));
    return stops;
  }
  var stops = stopTimes();

  // The clock holds through hidden tabs and long frames, so no square is skipped.
  var stopIndex = START_AT_SHRINK ? stops.indexOf(fullAt[0]) : -1, clock = stopIndex < 0 ? -1 : stops[stopIndex];
  var lastFrame = 0, playing = false;
  function frame(now) {
    var next = Math.min(stops[stopIndex], Math.max(0, clock) + Math.min(100, now - lastFrame));
    // A change into a level not ready yet waits at its start.
    var waiting = 2;
    while (waiting < LEVELS.length && levelImages[waiting]) waiting++;
    if (waiting < LEVELS.length) next = Math.max(clock, Math.min(next, fullAt[waiting - 1]));
    clock = next;
    lastFrame = now;
    render(clock);
    if (clock < stops[stopIndex]) requestAnimationFrame(frame);
    else playing = false;
  }
  function advance() {
    if (playing && fast.stopAt === Infinity && clock >= fast.start && clock < fullAt[1]) {
      scheduleFast(clock);
      stops = stopTimes();
      return;
    }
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
  render(clock);
  workInBackground();
})();
