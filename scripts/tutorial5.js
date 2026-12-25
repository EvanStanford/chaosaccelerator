// CPAL-1.0 License. See chaosaccelerator.com/license.html

// Two runs that start less than a yoctometer apart: the separation plot, large, drawn as the runs play in the
// upper right with a dotted line between the two balls. The runs are recorded from the app at its own precision
// (assets/tutorial-separation.json, made by video/tutorial-separation/render.sh), since doubles can't hold the gap.
(function () {
  "use strict";

  // The scene, with the two Inspect points.
  var LINK = "#map/v:1.0,body:ci:1.7689:460.62:0:45;ci:-1.7689:-420.12:0:85.5!,xinp:0.x,yinp:0.y,outp:0.y,step:3100," +
    "frmw:1080,frmh:1590,ctrx:-3.5378000000000611180439827923619,ctry:-.000062743810571888989173147963," +
    "zoom:7.332142487e24,insp:p:-.0510528407:.1080651572;p:.3482320222:.105681367";
  var RUNS = "assets/tutorial-separation.json?v=m339";
  var PLAY_SECONDS = 6.1; // the whole run plays in this long

  var STAGE_ASPECT = 16 / 9; // the picture's shape, black bars around it in a window of any other
  var REF_H = 1080; // sizes below are for a stage this tall
  var LETTERBOX_BG = "#000", PAGE_BG = "#14161c", FRAME_BG = "#0c0d11";
  var BODY = { fill: "#3a63d1", stroke: "#7ea0ff" }, ANCHORED = { fill: "#5a6178", stroke: "#7a8199" };
  var GRID_STEP = 50, GRID_COLOR = "rgba(255,255,255,0.05)";
  var KEY_BORDER_PX = 10, KEY_STOPS = 24;
  var SIM_SHARE = 0.55; // the playback's height, as a share of the stage's
  var DOT_PX = 4, DOT_GAP_PX = 11; // the dotted line's dots and their spacing
  // The app's plot colors.
  var ACCENT = "#5b8cff", AXIS = "#2c3040", DIM = "#9399ad", TEXT = "#e6e8ef";
  var FONT = "Saira, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif";
  var TITLE_PX = 76, LABEL_PX = 30, LAMBDA_PX = 36, CURVE_PX = 4, PLAYHEAD_PX = 13, TICK_PX = 12, ICON_PX = 48;
  var GUIDE = "rgba(255, 255, 255, 0.14)";
  var UNITS_PER_METER = 372.3; // px a meter, as the Measuring Tape reads
  // Things for scale on the separation axis at their sizes, black on white: a banana about 18 cm long, a 5 mm ant,
  // a 100 nm virus and a helium nucleus.
  var THINGS = [
    { meters: 0.18, icon: ScaleIcons.banana, colors: ["#000", "#fff"] },
    { meters: 5e-3, icon: ScaleIcons.ant, colors: ["#000", "#fff"] },
    { meters: 1e-7, icon: ScaleIcons.virus, colors: ["#000", "#fff"] },
    { meters: 3.4e-15, icon: ScaleIcons.nucleus, colors: ScaleIcons.NUCLEUS_COLORS },
  ];

  var link = ShareUrl.decode(LINK);
  var scene = PhysicsCoords.toEngineJSON(link.scene, link.scene);
  var W = scene.frameWidth, H = scene.frameHeight;
  var ball = scene.bodies[scene.xInput.body], alongY = scene.output.property === "y";
  var ends = PhysicsEngine.outputColorEnds(scene);

  // The builder's key color at t, the Output's place along its axis (0 to 1); x and y stop at hue 300 on Sticky Edges.
  function colorAt(t) {
    if (ends.flip) t = 1 - t;
    var fade = PhysicsEngine.outputColorFade(ends, t);
    return "oklch(" + (60 * fade).toFixed(2) + "% " + (0.136 * fade).toFixed(4) + " " + (300 * (1 - t)).toFixed(2) + ")";
  }

  // ---- The runs ----

  // The ball's pose in a run at a step, which may fall between steps; the last step is where it met the edge.
  function poseAt(run, s) {
    var last = run.steps - 1;
    function row(k) { return k === last && run.stop ? run.stop : { x: run.path[3 * k], y: run.path[3 * k + 1], angle: run.path[3 * k + 2] }; }
    if (s >= last) return row(last);
    var s0 = Math.floor(s), t = s - s0, a = row(s0), b = row(s0 + 1);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: a.angle + (b.angle - a.angle) * t };
  }

  // The separation at a step, log-linear between steps.
  function separationAt(s) {
    var sep = data.separation, s0 = Math.min(Math.floor(s), sep.length - 1), s1 = Math.min(s0 + 1, sep.length - 1);
    return Math.exp(Math.log(sep[s0]) + (Math.log(sep[s1]) - Math.log(sep[s0])) * (s - s0));
  }

  // ---- Layout ----

  var canvas = document.getElementById("stage"), ctx = canvas.getContext("2d");
  var dpr = 1, view = null, data = null, lastStep = 0, scale = null;
  var keyGradient = alongY ? ctx.createLinearGradient(0, 0, 0, H) : ctx.createLinearGradient(0, 0, W, 0);
  for (var i = 0; i <= KEY_STOPS; i++) keyGradient.addColorStop(i / KEY_STOPS, colorAt(i / KEY_STOPS));

  // The playback in the stage's upper right and the plot filling the rest of its width, the same margin all round.
  function measure() {
    var vw = window.innerWidth, vh = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + "px";
    canvas.style.height = vh + "px";
    var sw = Math.round(Math.min(vw, vh * STAGE_ASPECT)), sh = Math.round(sw / STAGE_ASPECT);
    var sx = Math.round((vw - sw) / 2), sy = Math.round((vh - sh) / 2), u = sh / REF_H;
    var pad = Math.max(16, 0.06 * Math.min(sw / 2, sh)), simH = SIM_SHARE * sh, simW = simH * W / H;
    var sim = { x: sx + sw - pad - simW, y: sy + pad, w: simW, h: simH };
    view = {
      width: vw, height: vh, u: u,
      stage: { x: sx, y: sy, w: sw, h: sh },
      sim: sim,
      plot: { x: sx + pad, y: sy + pad, w: sim.x - pad - (sx + pad), h: sh - 2 * pad },
    };
  }

  // ---- Drawing ----

  function drawStage() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = LETTERBOX_BG;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.fillStyle = PAGE_BG;
    ctx.fillRect(view.stage.x, view.stage.y, view.stage.w, view.stage.h);
  }

  // The app's plot at the stage's size, in meters: the axes, a labeled tick every thousandfold, the things for
  // scale on dashed lines at their sizes, the curve up to step s, and the playhead at its end.
  function drawPlot(s) {
    var r = view.plot, u = view.u;
    var left = r.x + 1.15 * TITLE_PX * u + 4.4 * LABEL_PX * u, top = r.y, bottom = r.y + r.h, right = r.x + r.w;
    var plotW = right - left, plotH = bottom - top;
    function xAt(k) { return left + k / lastStep * plotW; }
    function yAt(meters) { return bottom - (Math.log10(meters) - scale.bottom) / (scale.top - scale.bottom) * plotH; }
    function font(px) { return px * u + "px " + FONT; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = AXIS;
    ctx.lineWidth = 2 * u;
    ctx.beginPath();
    ctx.moveTo(left, top);
    ctx.lineTo(left, bottom);
    ctx.lineTo(right, bottom);
    for (var e = 3 * Math.ceil(scale.bottom / 3); e <= scale.top; e += 3) {
      ctx.moveTo(left - TICK_PX * u, yAt(Math.pow(10, e)));
      ctx.lineTo(left, yAt(Math.pow(10, e)));
    }
    ctx.stroke();

    ctx.fillStyle = DIM;
    ctx.textBaseline = "middle";
    for (e = 3 * Math.ceil(scale.bottom / 3); e <= scale.top; e += 3) {
      var y = yAt(Math.pow(10, e)), x = left - 1.6 * TICK_PX * u;
      ctx.textAlign = "right";
      ctx.font = font(LABEL_PX);
      if (e === 0) { ctx.fillText("1 m", x, y); continue; }
      ctx.fillText(" m", x, y);
      x -= ctx.measureText(" m").width;
      ctx.font = font(0.65 * LABEL_PX);
      ctx.fillText("\u2212" + -e, x, y - 0.4 * LABEL_PX * u);
      x -= ctx.measureText("\u2212" + -e).width;
      ctx.font = font(LABEL_PX);
      ctx.fillText("10", x, y);
    }
    ctx.save();
    ctx.translate(r.x + 0.5 * TITLE_PX * u, top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.font = font(TITLE_PX);
    ctx.fillText("Separation (log)", 0, 0);
    ctx.restore();

    // Each drawing centered in a column ICON_PX wide, its guide starting past the column.
    var column = left + 2 * TICK_PX * u;
    THINGS.forEach(function (thing) {
      var y = yAt(thing.meters), h = ICON_PX * u, w = h / thing.icon.aspect, x = column + (ICON_PX * u - w) / 2;
      ctx.strokeStyle = GUIDE;
      ctx.lineWidth = 2 * u;
      ctx.setLineDash([8 * u, 10 * u]);
      ctx.beginPath();
      ctx.moveTo(column + (ICON_PX + TICK_PX) * u, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.save();
      ctx.translate(x, y - h / 2);
      ctx.scale(w, w);
      thing.icon.draw(ctx, thing.colors);
      ctx.restore();
    });

    if (data.lambda !== null) {
      ctx.fillStyle = TEXT;
      ctx.textAlign = "right";
      ctx.textBaseline = "alphabetic";
      ctx.font = font(LAMBDA_PX);
      ctx.fillText("Maximal Lyapunov exponent", right, bottom - 2.5 * LAMBDA_PX * u);
      ctx.fillText("\u2248 " + data.lambda.toFixed(3) + " per simulated second", right, bottom - 1.2 * LAMBDA_PX * u);
    }

    var at = separationAt(s) / UNITS_PER_METER, cx = xAt(s), cy = yAt(at);
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = CURVE_PX * u;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(xAt(0), yAt(data.separation[0] / UNITS_PER_METER));
    for (var k = 1; k <= s; k++) ctx.lineTo(xAt(k), yAt(data.separation[k] / UNITS_PER_METER));
    ctx.lineTo(cx + 0.01, cy);
    ctx.stroke();
    ctx.fillStyle = ACCENT;
    ctx.strokeStyle = PAGE_BG;
    ctx.lineWidth = 3 * u;
    ctx.beginPath();
    ctx.arc(cx, cy, PLAYHEAD_PX * u, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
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
  function drawKeyBorder(px) {
    var b = KEY_BORDER_PX * view.u * px, length = alongY ? H : W, span = alongY ? W : H;
    ctx.fillStyle = keyGradient;
    ctx.fillRect(0, 0, W, b);
    ctx.fillRect(0, H - b, W, b);
    ctx.fillRect(0, b, b, H - 2 * b);
    ctx.fillRect(W - b, b, b, H - 2 * b);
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

  function drawBall(spec, p, px) {
    var look = spec.isAnchored ? ANCHORED : BODY, r = spec.radius;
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

  // The scene in the upper right at step s: both runs' balls and a dotted line between their centers, shown once
  // they are a dot's spacing apart.
  function drawSim(s) {
    var r = view.sim, k = r.w / W, px = 1 / k;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.fillStyle = FRAME_BG;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * r.x, dpr * r.y);
    drawGrid(px);
    drawKeyBorder(px);
    scene.bodies.forEach(function (spec) { if (spec.isAnchored) drawBall(spec, spec, px); });
    var a = poseAt(data.runs[0], s), b = poseAt(data.runs[1], s);
    drawBall(ball, a, px);
    drawBall(ball, b, px);
    if (Math.hypot(b.x - a.x, b.y - a.y) >= DOT_GAP_PX * view.u * px) {
      ctx.setLineDash([0, DOT_GAP_PX * view.u * px]);
      ctx.lineCap = "round";
      ctx.lineWidth = DOT_PX * view.u * px;
      ctx.strokeStyle = "#fff";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  function render(ms) {
    drawStage();
    if (!data) return;
    var s = Math.min(lastStep, Math.max(0, ms) / endMs * lastStep);
    drawPlot(s);
    drawSim(s);
  }

  // ---- Playing ----

  // A click or space press plays the runs from the start; x jumps to the end. ?at=ms opens at that moment, for
  // screenshots.
  var clock = 0, endMs = 0, lastFrame = 0, playing = false;
  function frame(now) {
    clock = Math.min(endMs, clock + Math.min(100, now - lastFrame));
    lastFrame = now;
    render(clock);
    if (clock < endMs) requestAnimationFrame(frame);
    else playing = false;
  }
  function play() {
    if (playing || !data) return;
    if (clock >= endMs) clock = 0;
    playing = true;
    lastFrame = performance.now();
    requestAnimationFrame(frame);
  }
  canvas.addEventListener("click", play);
  document.addEventListener("keydown", function (e) {
    if ((e.key === "x" || e.key === "X") && !e.metaKey && !e.ctrlKey) {
      playing = false;
      clock = endMs;
      render(clock);
      return;
    }
    if (e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) play();
  });
  window.addEventListener("resize", function () {
    measure();
    render(clock);
  });

  measure();
  render(clock);
  var at = /[?&]at=(\d+)/.exec(location.search);
  Promise.all([
    fetch(RUNS).then(function (r) { return r.json(); }),
    document.fonts.load(LABEL_PX + "px Saira"),
  ]).then(function (got) {
    data = got[0];
    lastStep = data.separation.length - 1;
    scale = {
      top: Math.log10(Math.max.apply(null, data.separation) / UNITS_PER_METER),
      bottom: Math.log10(Math.min.apply(null, data.separation) / UNITS_PER_METER),
    };
    endMs = PLAY_SECONDS * 1000;
    if (at) clock = Math.min(endMs, +at[1]);
    render(clock);
  });
})();
