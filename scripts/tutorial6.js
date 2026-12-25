// CPAL-1.0 License. See chaosaccelerator.com/license.html

// Why the map has rings, timed to a voice-over: runs on either side of a sharp edge, two far apart on one purple line,
// a cross section, bullet and lob throws and lines, and four lines colliding. The page renders the whole movie first,
// then plays it. The map comes from pictures rendered ahead of time (assets/tutorial-ring); the runs are simulated here.
(function () {
  "use strict";

  var LINK = "#map/v:1.0,body:ci:142.5413:333.2525:0:45;ci:-299.442:115.6453:0:45!;ci:445.3265:110.7049:0:45!,xinp:0.x," +
    "yinp:0.y,outp:0.y,step:500,frmw:1498,frmh:1080,ctrx:266.40407287,ctry:177.70526446,zoom:19.08162868";
  var ASSETS = "assets/tutorial-ring/", TAG = "?v=m339";

  // Places on the map are in map px: the link's view at 1080p, x right and y down from its top left. The stage is
  // 1920 x 1080 units, scaled to the movie.
  var REF_W = 1920, REF_H = 1080, STAGE_ASPECT = 16 / 9;
  var FONT = "Saira, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif";

  // ---- Timing, in seconds from the start ----
  var END = 108.94;
  var T = {
    zoomEdge: [5.5, 7.4], edgeRed: 8.9, edgeGreen: 9.25, edgeBalls: [9.9, 10.25],
    edgePlay: [[10.4, 0], [11.75, 158], [13.5, 170], [14.4, 215]],
    edgeTrace: [14.6, 16.0],
    toRing: 24.0,
    purpleRed: 27.75, purpleGreen: 28.05, purpleTrace: [32.45, 34.05],
    purplePlay: [[36.3, 0], [37.7, 56], [38.5, 130], [39.45, 203], [39.8, 230]],
    clearPurple: 42.75, lineDrag: [44.0, 44.7],
    linePlay: [[45.1, 0], [46.0, 60], [48.8, 500]],
    lineReplay: [[50.8, 0], [51.95, 60]],
    angles: 52.4, sideways: [54.55, 55.7], clearLine: 64.9,
    // "a bullet throw... and a lob throw", then "The bullet aims... The lob aims...": [start, keys] each.
    throwPoints: [65.3, 67.35],
    throws: [
      ["bullet", [[65.5, 0], [66.2, 56], [66.92, 110], [67.4, 181]]],
      ["lob", [[67.55, 0], [68.25, 55], [69.55, 152], [69.85, 226]]],
      ["bullet", [[69.9, 0], [70.5, 56], [72.6, 110], [73.2, 181]]],
      ["lob", [[73.4, 0], [74.1, 55], [77.85, 152], [78.2, 226]]],
    ],
    clearThrows: 78.2,
    // Which arms are lit from each time on: [seconds, bullet, lob].
    lit: [[78.7, 1, 1], [79.95, 1, 0], [81.1, 0, 1], [82.4, 1, 1]], meetRing: 82.85, unlight: 84.4,
    tipPoint: 84.7, tipPlay: [[85.5, 0], [86.5, 52], [89.6, 210]], tipAngle: 88.4,
    clearTip: 96.9,
    // Out to the area under the U, ringed on "below that, no throw makes it", then in to the four-line crossing.
    zoomOut: [92.2, 93.6], underRing: [94.3, 98.3], zoomCross: [99.6, 101.8], crossRing: 101.3,
  };
  var FADE = 0.3;

  // ---- What it shows ----
  var EDGE_PAIR = [[786, 400], [802, 400]]; // either side of the main band's sharp inner edge
  var PURPLE_PAIR = [[741, 150], [1145.94, 150]]; // on the purple level line, one on each arm
  var THROW_POINTS = { bullet: [739.5, 60], lob: [1152, 60] }; // the middle of each arm near the top
  var LINE = { from: [720, 200], to: [1160, 200], count: 29 };
  var TIP_X = 932, TIP_Y = 991; // the U's tip, centered right of the frame
  var UNDER = { zoom: 0.7, tipAt: 690, ring: [932, 1262], radius: 229 }; // the tip at y 690 on screen, the ring under it
  var TIP_THROW = [977.5, 930]; // a 43.5 degree launch on the purple, played for the tip without a map marker
  var CROSS = [966, 582], CROSS_RING = 32; // map px
  var BOTTOM = [932, 918], BOTTOM_RING = 98; // the band's bottom runs from y 845, under the black core, to 991
  var LABELS = { bullet: { text: "Bullet", at: [700, 260], align: "right" }, lob: { text: "Lob", at: [1190, 260], align: "left" } };

  // ---- Look (stage units) ----
  var MARKER_R = 11, MARKER_BORDER = 2.5, MARKER_DOT = 1.8, LINE_MARKER_R = 7; // the cross section's points are 16 px apart
  var FRAME_X = 48, FRAME_W = 1000; // the scene's frame
  var FRAME_BG = "#0c0d11", GRID_STEP = 50, GRID_COLOR = "rgba(255, 255, 255, 0.05)";
  var DOT_R = 2.2, DOT_RING_ALPHA = 0.6;
  var DIM = "rgba(0, 0, 0, 0.62)", INK = "#fff", INK_SHADOW = "rgba(0, 0, 0, 0.7)";
  var ARROW_SECONDS = 0.35; // an arrow shows where the ball would be this long after, without gravity
  var LINE_DASH = [6, 4], LINE_STROKE = "rgba(255, 255, 255, 0.7)";

  // The movie: H.264 at 4K, then at 1080p if that fails. Widths are multiples of 4.
  var FPS = 30, KEYFRAME_EVERY = FPS;
  var VIDEO_TRIES = [
    { codec: "avc1.640033", height: 2160 },
    { codec: "avc1.640034", height: 2160 },
    { codec: "avc1.64002a", height: 1080 },
  ].map(function (t) {
    var width = 4 * Math.round(t.height * STAGE_ASPECT / 4);
    return { codec: t.codec, width: width, height: t.height, framerate: FPS, bitrate: Math.min(150e6, 20 * width * t.height) };
  });
  var LETTERBOX_BG = "#000", BAR_BG = "rgba(255, 255, 255, 0.18)", BAR_FG = "#fff";

  function clamp01(x) { return Math.max(0, Math.min(1, x)); }
  function ramp(x, span) { return clamp01((x - span[0]) / (span[1] - span[0])); }
  function ease(x) { x = clamp01(x); return x * x * (3 - 2 * x); }
  function fadeIn(t, at) { return clamp01((t - at) / FADE); }
  function shown(t, from, to) { return fadeIn(t, from) * (to === undefined ? 1 : 1 - fadeIn(t, to)); }
  // Piecewise linear through [seconds, value] keys, held past both ends.
  function keyed(keys, t) {
    if (t <= keys[0][0]) return keys[0][1];
    for (var k = 1; k < keys.length; k++) {
      if (t <= keys[k][0]) return keys[k - 1][1] + (keys[k][1] - keys[k - 1][1]) * ramp(t, [keys[k - 1][0], keys[k][0]]);
    }
    return keys[keys.length - 1][1];
  }

  // ---- The scene and its runs ----
  var link = ShareUrl.decode(LINK);
  var scene = PhysicsCoords.toEngineJSON(link.scene, link.scene);
  var W = scene.frameWidth, H = scene.frameHeight, DT = 1 / 60, BALL = scene.xInput.body;
  var watched = PhysicsHingeGeometry.wrapWatchedBodyIndices(scene);
  // Map units per map px: the view is the map's DEFAULT_SCALE over its zoom tall.
  var view = link.view, MAP_UNIT = 200 / 0.17 / view.zoom / REF_H;
  var FRAME = { x: FRAME_X, w: FRAME_W, h: FRAME_W * H / W, k: FRAME_W / W };
  FRAME.y = (REF_H - FRAME.h) / 2;
  var RIGHT_MIDDLE = (FRAME.x + FRAME.w + REF_W) / 2; // where the map's subject goes, in the room right of the frame

  function pose(b) { return { x: b.x, y: b.y, angle: b.angle }; }
  function pointHue(i) { return (i * 137.5) % 360; }
  function lineHue(i, n) { return i * 324 / (n - 1); }

  // The run from map px (mx, my), its ball colored by hue: the ball after each step, where and when it ends, and
  // its contacts.
  function runFrom(mx, my, hue, maxSteps) {
    var sim = PhysicsEngine.cloneScene(scene);
    sim.bodies.forEach(PhysicsEngine.computeMass);
    sim.bodies[BALL].x += view.center.x + (mx - REF_W / 2) * MAP_UNIT;
    sim.bodies[BALL].y -= view.center.y - (my - REF_H / 2) * MAP_UNIT;
    var start = sim.bodies.map(pose), rows = [], flags = [], stop = null, contacts = [];
    var limit = Math.min(maxSteps || Infinity, sim.simulationSteps);
    while (!stop && rows.length < limit) {
      var before = sim.bodies[BALL], vx = before.vx, vy = before.vy;
      PhysicsEngine.step(sim, DT, { wrapFlags: flags });
      rows.push(sim.bodies.map(function (b, j) {
        return { x: b.x, y: b.y, angle: b.angle, wrapX: !!(flags[j] & 1), wrapY: !!(flags[j] & 2) };
      }));
      var b = sim.bodies[BALL];
      // A contact changes the velocity by more than gravity does.
      if (Math.hypot(b.vx - vx, b.vy - vy - PhysicsEngine.GRAVITY * DT) > 5) {
        var last = contacts[contacts.length - 1];
        if (!last || last.step < rows.length - 1) contacts.push({ step: rows.length, vx: b.vx, vy: b.vy });
      }
      if (flags.some(Boolean)) stop = PhysicsHingeGeometry.findWrapStopStep(rows, watched, null, W, H, start, DT);
    }
    var frames, final, steps;
    if (stop) {
      frames = [start[BALL]].concat(rows.slice(0, stop.step).map(function (r) { return r[BALL]; }));
      final = pose(PhysicsHingeGeometry.findWrapStopStep(rows, watched, BALL, W, H, start, DT));
      steps = stop.step + stop.tFrac / DT;
    } else {
      frames = [start[BALL]].concat(rows.slice(0, -1).map(function (r) { return r[BALL]; }));
      final = pose(rows[rows.length - 1][BALL]);
      steps = rows.length;
    }
    return {
      at: [mx, my], color: "hsl(" + hue + ", 100%, 50%)", edge: "hsl(" + hue + ", 100%, 75%)",
      frames: frames, final: final, steps: steps, contacts: contacts.filter(function (c) { return c.step <= steps; }),
    };
  }

  // Where the trail turns at a contact: its line in, from two steps before, meets its line out, from two after.
  function cornerAt(run, c) {
    var f = run.frames, a = f[c.step - 2], b = f[c.step - 1], p = f[c.step + 1], q = f[c.step + 2];
    var d1x = b.x - a.x, d1y = b.y - a.y, d2x = q.x - p.x, d2y = q.y - p.y;
    var along = ((p.x - b.x) * d2y - (p.y - b.y) * d2x) / (d1x * d2y - d1y * d2x);
    return { x: b.x + d1x * along, y: b.y + d1y * along };
  }

  // The ball's place at step s (fractional), linear between steps.
  function placeAt(run, s) {
    var n = run.frames.length - 1;
    if (s >= run.steps) return run.final;
    if (s <= n) {
      var k = Math.max(0, Math.floor(s)), a = run.frames[k], b = run.frames[Math.min(n, k + 1)], f = s - k;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, angle: a.angle };
    }
    var a2 = run.frames[n], g = (s - n) / (run.steps - n);
    return { x: a2.x + (run.final.x - a2.x) * g, y: a2.y + (run.final.y - a2.y) * g, angle: a2.angle };
  }
  // Velocity in scene units per second at step s.
  function velocityAt(run, s) {
    var k = Math.min(run.frames.length - 2, Math.max(0, Math.floor(s))), a = run.frames[k], b = run.frames[k + 1];
    return { x: (b.x - a.x) / DT, y: (b.y - a.y) / DT };
  }

  var edgeRuns = EDGE_PAIR.map(function (p, i) { return runFrom(p[0], p[1], pointHue(i)); });
  var purpleRuns = PURPLE_PAIR.map(function (p, i) { return runFrom(p[0], p[1], pointHue(i)); });
  var linePoints = [];
  for (var i = 0; i < LINE.count; i++) {
    var f = i / (LINE.count - 1);
    linePoints.push([LINE.from[0] + (LINE.to[0] - LINE.from[0]) * f, LINE.from[1] + (LINE.to[1] - LINE.from[1]) * f]);
  }
  var lineRuns = linePoints.map(function (p, i) { return runFrom(p[0], p[1], lineHue(i, LINE.count)); });
  var throwRuns = {
    bullet: runFrom(THROW_POINTS.bullet[0], THROW_POINTS.bullet[1], pointHue(0)),
    lob: runFrom(THROW_POINTS.lob[0], THROW_POINTS.lob[1], pointHue(1)),
  };
  var tipRun = runFrom(TIP_THROW[0], TIP_THROW[1], pointHue(0));

  // ---- Pictures and guides ----
  var pictures = {}, guides = null;
  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error("couldn't load " + src)); };
      img.src = src;
    });
  }
  var loaded = fetch(ASSETS + "guides.json" + TAG).then(function (r) { return r.json(); }).then(function (g) {
    guides = g;
    // One at a time: decoding several large PNGs at once can hang headless Chrome.
    return Object.keys(g.pictures).reduce(function (done, name) {
      return done.then(function () { return loadImage(ASSETS + name + ".png" + TAG); }).then(function (img) {
        pictures[name] = { img: img, rect: g.pictures[name].rect };
      });
    }, document.fonts.load("600 40px Saira"));
  });

  // ---- Camera ----
  function pictureView(name) {
    var r = guides.pictures[name].rect;
    return { x: r[0] + r[2] / 2, y: r[1] + r[3] / 2, zoom: REF_W / r[2], picture: name };
  }
  function views() {
    return {
      ring: { x: TIP_X - (RIGHT_MIDDLE - REF_W / 2), y: 540, zoom: 1 },
      under: { x: TIP_X - (RIGHT_MIDDLE - REF_W / 2) / UNDER.zoom, y: TIP_Y - (UNDER.tipAt - REF_H / 2) / UNDER.zoom, zoom: UNDER.zoom },
      edge: pictureView("edge"), cross: pictureView("cross"),
    };
  }
  var MOVES = [["ring", 0, 0], ["edge", T.zoomEdge[0], T.zoomEdge[1]], ["ring", T.toRing, T.toRing],
    ["under", T.zoomOut[0], T.zoomOut[1]], ["cross", T.zoomCross[0], T.zoomCross[1]]];
  // A move zooms about the one point that stays put on screen, or pans when the zoom stays.
  function cameraAt(t) {
    var v = views(), k = 0;
    while (k + 1 < MOVES.length && t >= MOVES[k + 1][1]) k++;
    var to = v[MOVES[k][0]];
    if (k === 0 || t >= MOVES[k][2]) return { x: to.x, y: to.y, zoom: to.zoom, picture: to.picture };
    var from = v[MOVES[k - 1][0]], e = ease(ramp(t, [MOVES[k][1], MOVES[k][2]]));
    if (from.zoom === to.zoom) return { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, zoom: to.zoom };
    var zoom = from.zoom * Math.pow(to.zoom / from.zoom, e);
    var fx = (from.x * from.zoom - to.x * to.zoom) / (from.zoom - to.zoom), fy = (from.y * from.zoom - to.y * to.zoom) / (from.zoom - to.zoom);
    return { x: fx - (fx - from.x) * from.zoom / zoom, y: fy - (fy - from.y) * from.zoom / zoom, zoom: zoom, picture: to.picture || from.picture };
  }
  function toStage(cam, p) { return [(p[0] - cam.x) * cam.zoom + REF_W / 2, (p[1] - cam.y) * cam.zoom + REF_H / 2]; }

  // ---- Map ----
  function drawPicture(g, cam, pic, alpha) {
    if (alpha <= 0) return;
    var r = pic.rect, a = toStage(cam, [r[0], r[1]]);
    g.globalAlpha = alpha;
    g.drawImage(pic.img, a[0], a[1], r[2] * cam.zoom, r[3] * cam.zoom);
    g.globalAlpha = 1;
  }
  function drawMap(g, cam) {
    g.fillStyle = "#000";
    g.fillRect(0, 0, REF_W, REF_H);
    g.imageSmoothingQuality = "high";
    drawPicture(g, cam, pictures.base, 1);
    // A zoom's own picture takes over as the zoom passes 60% of the way there.
    if (cam.picture) {
      var full = REF_W / pictures[cam.picture].rect[2];
      drawPicture(g, cam, pictures[cam.picture], ease(ramp(Math.log(cam.zoom), [Math.log(full) * 0.3, Math.log(full) * 0.6])));
    }
  }

  function strokeHalo(g, width, color) {
    g.lineJoin = g.lineCap = "round";
    g.strokeStyle = INK_SHADOW;
    g.lineWidth = width + 3;
    g.stroke();
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  }
  // The part of a polyline from its start, `f` of its length.
  function tracePath(g, cam, line, f) {
    var lengths = [0];
    for (var i = 1; i < line.length; i++) lengths.push(lengths[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    var upTo = f * lengths[lengths.length - 1];
    g.beginPath();
    for (var k = 0; k < line.length; k++) {
      var p = toStage(cam, line[k]);
      if (k === 0) g.moveTo(p[0], p[1]);
      else if (lengths[k] <= upTo) g.lineTo(p[0], p[1]);
      else {
        var q = toStage(cam, line[k - 1]), s = (upTo - lengths[k - 1]) / (lengths[k] - lengths[k - 1]);
        g.lineTo(q[0] + (p[0] - q[0]) * s, q[1] + (p[1] - q[1]) * s);
        break;
      }
    }
  }
  // The stretch of `line` between the vertices nearest a and b.
  function between(line, a, b) {
    function nearest(p) {
      var best = 0;
      line.forEach(function (q, i) { if (Math.hypot(q[0] - p[0], q[1] - p[1]) < Math.hypot(line[best][0] - p[0], line[best][1] - p[1])) best = i; });
      return best;
    }
    var i = nearest(a), j = nearest(b);
    return i <= j ? line.slice(i, j + 1) : line.slice(j, i + 1).reverse();
  }

  // An Inspect point's dot on the map as the app draws it, larger, with a dot at the point itself.
  function drawMarker(g, cam, p, color, alpha, radius) {
    if (alpha <= 0) return;
    var s = toStage(cam, p), r = (radius || MARKER_R) * (0.6 + 0.4 * alpha);
    g.globalAlpha = alpha;
    g.beginPath();
    g.arc(s[0], s[1], r + MARKER_BORDER / 2 + 1, 0, Math.PI * 2);
    g.fillStyle = "rgba(255, 255, 255, 0.5)";
    g.fill();
    g.beginPath();
    g.arc(s[0], s[1], r, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.lineWidth = MARKER_BORDER;
    g.strokeStyle = "#000";
    g.stroke();
    if (!radius) {
      g.beginPath();
      g.arc(s[0], s[1], MARKER_DOT, 0, Math.PI * 2);
      g.fillStyle = "#000";
      g.fill();
    }
    g.globalAlpha = 1;
  }

  function drawDoubleArrow(g, a, b, alpha) {
    if (alpha <= 0) return;
    var ang = Math.atan2(b[1] - a[1], b[0] - a[0]), head = 16;
    g.globalAlpha = alpha;
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    [[b, ang], [a, ang + Math.PI]].forEach(function (end) {
      var p = end[0], d = end[1];
      g.moveTo(p[0] + head * Math.cos(d + 2.6), p[1] + head * Math.sin(d + 2.6));
      g.lineTo(p[0], p[1]);
      g.lineTo(p[0] + head * Math.cos(d - 2.6), p[1] + head * Math.sin(d - 2.6));
    });
    strokeHalo(g, 4, INK);
    g.globalAlpha = 1;
  }

  function polygonPath(g, cam, poly) {
    poly.forEach(function (p, i) {
      var s = toStage(cam, p);
      if (i === 0) g.moveTo(s[0], s[1]); else g.lineTo(s[0], s[1]);
    });
    g.closePath();
  }
  // Everything but the lit arms goes dark; lit is {bullet, lob} from 0 to 1.
  function drawHighlight(g, cam, lit, alpha) {
    if (alpha <= 0) return;
    // Outside one arm, then outside the other, so where the arms overlap stays lit.
    g.save();
    g.globalAlpha = alpha;
    g.beginPath();
    g.rect(0, 0, REF_W, REF_H);
    polygonPath(g, cam, guides.bullet);
    g.clip("evenodd");
    g.beginPath();
    g.rect(0, 0, REF_W, REF_H);
    polygonPath(g, cam, guides.lob);
    g.fillStyle = DIM;
    g.fill("evenodd");
    g.restore();
    g.fillStyle = DIM;
    ["bullet", "lob"].forEach(function (arm) {
      g.globalAlpha = alpha * (1 - lit[arm]);
      g.beginPath();
      polygonPath(g, cam, guides[arm]);
      g.fill();
    });
    ["bullet", "lob"].forEach(function (arm) {
      if (lit[arm] * lit.labels[arm] <= 0) return;
      var label = LABELS[arm], at = toStage(cam, label.at);
      g.globalAlpha = alpha * lit[arm] * lit.labels[arm];
      g.font = "600 46px " + FONT;
      g.textAlign = label.align;
      g.textBaseline = "middle";
      g.fillStyle = INK_SHADOW;
      g.fillText(label.text, at[0] + 2, at[1] + 2);
      g.fillStyle = INK;
      g.fillText(label.text, at[0], at[1]);
    });
    g.globalAlpha = 1;
  }

  function drawRing(g, cam, p, radius, alpha) {
    if (alpha <= 0) return;
    var s = toStage(cam, p);
    g.globalAlpha = alpha;
    g.beginPath();
    g.arc(s[0], s[1], radius * cam.zoom * (1.25 - 0.25 * alpha), 0, Math.PI * 2);
    strokeHalo(g, 4, INK);
    g.globalAlpha = 1;
  }

  // Each arm's light, faded from one T.lit entry to the next; each label from the entry naming its arm alone.
  function litAt(t) {
    var lit = { bullet: 0, lob: 0 };
    T.lit.forEach(function (entry, k) {
      var f = k === 0 ? 1 : fadeIn(t, entry[0]);
      lit.bullet += (entry[1] - lit.bullet) * f;
      lit.lob += (entry[2] - lit.lob) * f;
    });
    lit.labels = { bullet: fadeIn(t, T.lit[1][0]), lob: fadeIn(t, T.lit[2][0]) };
    return lit;
  }

  function drawMapOverlays(g, cam, t) {
    var a;
    // Either side of the edge, then the edge itself.
    a = shown(t, T.edgeRed, T.toRing - FADE);
    drawMarker(g, cam, EDGE_PAIR[0], edgeRuns[0].color, a);
    drawMarker(g, cam, EDGE_PAIR[1], edgeRuns[1].color, shown(t, T.edgeGreen, T.toRing - FADE));
    var traced = ramp(t, T.edgeTrace);
    if (traced > 0 && t < T.toRing) {
      var r = guides.pictures.edge.rect;
      var edge = guides.edge.filter(function (p) { return p[1] >= r[1] - 5 && p[1] <= r[1] + r[3] + 5; });
      tracePath(g, cam, edge, ease(traced));
      strokeHalo(g, 3, INK);
    }
    // The purple pair and the line joining them.
    drawMarker(g, cam, PURPLE_PAIR[0], purpleRuns[0].color, shown(t, T.purpleRed, T.clearPurple));
    drawMarker(g, cam, PURPLE_PAIR[1], purpleRuns[1].color, shown(t, T.purpleGreen, T.clearPurple));
    var joined = ramp(t, T.purpleTrace);
    if (joined > 0 && t < T.clearPurple + FADE) {
      g.globalAlpha = 1 - fadeIn(t, T.clearPurple);
      tracePath(g, cam, between(guides.purple, PURPLE_PAIR[0], PURPLE_PAIR[1]), ease(joined));
      strokeHalo(g, 3, INK);
      g.globalAlpha = 1;
    }
    // The cross section: dragged, then its points.
    var drag = ramp(t, T.lineDrag), gone = 1 - fadeIn(t, T.clearLine);
    if (drag > 0 && gone > 0) {
      var a0 = toStage(cam, LINE.from), b0 = toStage(cam, LINE.to);
      var lineAlpha = gone * (1 - fadeIn(t, T.lineDrag[1] + 0.1));
      if (lineAlpha > 0) {
        g.globalAlpha = lineAlpha;
        g.beginPath();
        g.moveTo(a0[0], a0[1]);
        g.lineTo(a0[0] + (b0[0] - a0[0]) * drag, a0[1] + (b0[1] - a0[1]) * drag);
        g.setLineDash(LINE_DASH);
        g.strokeStyle = LINE_STROKE;
        g.lineWidth = 2;
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 1;
      }
      var pointsIn = fadeIn(t, T.lineDrag[1] + 0.05) * gone;
      linePoints.forEach(function (p, i) { drawMarker(g, cam, p, lineRuns[i].color, pointsIn, LINE_MARKER_R); });
      var mid = toStage(cam, [(LINE.from[0] + LINE.to[0]) / 2, LINE.from[1]]);
      drawDoubleArrow(g, [mid[0] - 150, mid[1] - 50], [mid[0] + 150, mid[1] - 50], shown(t, T.sideways[0], T.sideways[1]) * gone);
    }
    // A bullet and a lob near the top of each arm.
    drawMarker(g, cam, THROW_POINTS.bullet, throwRuns.bullet.color, shown(t, T.throwPoints[0], T.clearThrows));
    drawMarker(g, cam, THROW_POINTS.lob, throwRuns.lob.color, shown(t, T.throwPoints[1], T.clearThrows));
    // The bullet and lob lines, then where they meet.
    drawHighlight(g, cam, litAt(t), shown(t, T.lit[0][0], T.unlight));
    drawRing(g, cam, BOTTOM, BOTTOM_RING, shown(t, T.meetRing, T.unlight));
    drawRing(g, cam, UNDER.ring, UNDER.radius, shown(t, T.underRing[0], T.underRing[1]));
    drawRing(g, cam, CROSS, CROSS_RING, fadeIn(t, T.crossRing));
  }

  // ---- Inspect, in the scene's frame ----
  function cardPoint(p) { return [FRAME.x + p.x * FRAME.k, FRAME.y + p.y * FRAME.k]; }

  // Trace Tails: a dot at every step reached, over dark rings.
  function drawTrails(g, runs, s) {
    var paths = runs.map(function (run) {
      var path = new Path2D(), last = null, upTo = Math.min(s, run.steps);
      for (var k = 0; k <= upTo && k < run.frames.length; k++) {
        var p = cardPoint(run.frames[k]);
        if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < DOT_R) continue;
        path.moveTo(p[0] + DOT_R, p[1]);
        path.arc(p[0], p[1], DOT_R, 0, Math.PI * 2);
        last = p;
      }
      return path;
    });
    g.globalAlpha = DOT_RING_ALPHA * g.globalAlpha;
    g.strokeStyle = "#000";
    g.lineWidth = 1.5;
    paths.forEach(function (path) { g.stroke(path); });
    g.globalAlpha /= DOT_RING_ALPHA;
    paths.forEach(function (path, i) { g.fillStyle = runs[i].color; g.fill(path); });
  }
  // The balls as the builder draws them, in their runs' colors, the first run on top.
  function drawBalls(g, runs, s) {
    var r = scene.bodies[BALL].radius * FRAME.k;
    runs.slice().reverse().forEach(function (run) {
      var p = placeAt(run, s), c = cardPoint(p);
      g.beginPath();
      g.arc(c[0], c[1], r, 0, Math.PI * 2);
      g.fillStyle = run.color;
      g.fill();
      g.strokeStyle = run.edge;
      g.lineWidth = 2;
      g.stroke();
      g.beginPath();
      g.moveTo(c[0], c[1]);
      g.lineTo(c[0] + Math.cos(p.angle) * r, c[1] + Math.sin(p.angle) * r);
      g.strokeStyle = "rgba(255,255,255,0.35)";
      g.lineWidth = 1.5;
      g.stroke();
    });
  }
  function drawArrow(g, from, to, color, width) {
    var ang = Math.atan2(to[1] - from[1], to[0] - from[0]), head = 4 * width;
    g.beginPath();
    g.moveTo(from[0], from[1]);
    g.lineTo(to[0], to[1]);
    g.moveTo(to[0] + head * Math.cos(ang + 2.6), to[1] + head * Math.sin(ang + 2.6));
    g.lineTo(to[0], to[1]);
    g.lineTo(to[0] + head * Math.cos(ang - 2.6), to[1] + head * Math.sin(ang - 2.6));
    g.lineJoin = g.lineCap = "round";
    g.strokeStyle = "#000";
    g.lineWidth = width + 2.5;
    g.stroke();
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  }
  // Where each ball heads after its first bounce.
  function drawSpeedArrows(g, runs, s, alpha) {
    if (alpha <= 0) return;
    g.globalAlpha = alpha;
    runs.forEach(function (run) {
      var v = velocityAt(run, s), p = placeAt(run, s), a = cardPoint(p);
      drawArrow(g, a, cardPoint({ x: p.x + v.x * ARROW_SECONDS, y: p.y + v.y * ARROW_SECONDS }), run.color, 2.5);
    });
    g.globalAlpha = 1;
  }
  // The launch off the first bounce against the level, from the corner in the trail.
  function drawLaunchAngle(g, run, alpha) {
    if (alpha <= 0) return;
    var c = run.contacts[0], at = cardPoint(cornerAt(run, c)), ang = Math.atan2(c.vy, c.vx), len = 220 * FRAME.k;
    g.globalAlpha = alpha;
    g.setLineDash([7, 6]);
    g.beginPath();
    g.moveTo(at[0], at[1]);
    g.lineTo(at[0] + len * Math.cos(ang), at[1] + len * Math.sin(ang));
    g.moveTo(at[0], at[1]);
    g.lineTo(at[0] - len, at[1]);
    strokeHalo(g, 2.5, INK);
    g.setLineDash([]);
    g.beginPath();
    g.arc(at[0], at[1], len * 0.45, Math.PI, ang, false);
    strokeHalo(g, 2.5, INK);
    g.globalAlpha = 1;
  }

  function drawRuns(g, runs, s) {
    drawTrails(g, runs, s);
    drawBalls(g, runs, s);
  }
  // Each run fading in from its own time, the first on top.
  function drawRunsFrom(g, runs, s, t, from) {
    var base = g.globalAlpha;
    for (var i = runs.length - 1; i >= 0; i--) {
      if (t < from[i]) continue;
      g.globalAlpha = base * fadeIn(t, from[i]);
      drawRuns(g, [runs[i]], s);
    }
    g.globalAlpha = base;
  }
  // The throw playing at t; a lob plays over the bullet thrown just before it, faded back.
  function drawThrows(g, t) {
    var k = -1, base = g.globalAlpha;
    T.throws.forEach(function (entry, i) { if (t >= entry[1][0][0] - FADE) k = i; });
    if (k < 0) return;
    var entry = T.throws[k], run = throwRuns[entry[0]], earlier = T.throws[k - 1];
    if (entry[0] === "lob" && earlier) {
      g.globalAlpha = base * 0.4;
      drawTrails(g, [throwRuns.bullet], Infinity);
    }
    g.globalAlpha = base * fadeIn(t, entry[1][0][0] - FADE);
    drawRuns(g, [run], keyed(entry[1], t));
    g.globalAlpha = base;
  }

  // The runs playing in the frame at t.
  function drawInspect(g, t) {
    var s;
    g.save();
    if (t < T.toRing) {
      drawRunsFrom(g, edgeRuns, keyed(T.edgePlay, t), t, T.edgeBalls);
    } else if (t < T.clearPurple + FADE) {
      g.globalAlpha *= 1 - fadeIn(t, T.clearPurple);
      drawRunsFrom(g, purpleRuns, keyed(T.purplePlay, t), t, [T.purpleRed, T.purpleGreen]);
    } else if (t < T.clearLine + FADE) {
      if (t < T.lineDrag[1] + 0.05) { g.restore(); return; }
      g.globalAlpha *= 1 - fadeIn(t, T.clearLine);
      s = t < T.lineReplay[0][0] ? keyed(T.linePlay, t) : keyed(T.lineReplay, t);
      drawRuns(g, lineRuns, s);
      if (t >= T.lineReplay[0][0]) drawSpeedArrows(g, lineRuns, s, fadeIn(t, T.angles) * (1 - fadeIn(t, T.clearLine)));
    } else if (t < T.clearThrows + FADE) {
      g.globalAlpha *= 1 - fadeIn(t, T.clearThrows);
      drawThrows(g, t);
    } else if (t >= T.tipPoint) {
      g.globalAlpha *= 1 - fadeIn(t, T.clearTip);
      s = keyed(T.tipPlay, t);
      drawRuns(g, [tipRun], s);
      drawLaunchAngle(g, tipRun, fadeIn(t, T.tipAngle) * (1 - fadeIn(t, T.clearTip)));
    }
    g.restore();
  }

  // ---- The scene's frame, drawn as in the builder ----
  var BODY = { fill: "#3a63d1", stroke: "#7ea0ff" }, ANCHORED = { fill: "#5a6178", stroke: "#7a8199" };
  var KEY_BORDER_PX = 10, KEY_STOPS = 24;
  var ends = PhysicsEngine.outputColorEnds(scene), alongY = scene.output.property === "y";
  function keyColor(t) {
    if (ends.flip) t = 1 - t;
    var fade = PhysicsEngine.outputColorFade(ends, t);
    return "oklch(" + (60 * fade).toFixed(2) + "% " + (0.136 * fade).toFixed(4) + " " + (300 * (1 - t)).toFixed(2) + ")";
  }
  function keyGradient(g, x0, y0, x1, y1) {
    var grad = g.createLinearGradient(x0, y0, x1, y1);
    for (var i = 0; i <= KEY_STOPS; i++) grad.addColorStop(i / KEY_STOPS, keyColor(i / KEY_STOPS));
    return grad;
  }

  function drawBuilderBall(g, b, px) {
    var look = b.isAnchored ? ANCHORED : BODY;
    g.fillStyle = look.fill;
    g.strokeStyle = look.stroke;
    g.lineWidth = 2 * px;
    g.beginPath();
    g.arc(b.x, b.y, b.radius, 0, 2 * Math.PI);
    g.fill();
    g.stroke();
    g.beginPath();
    g.moveTo(b.x, b.y);
    g.lineTo(b.x + Math.cos(b.angle) * b.radius, b.y + Math.sin(b.angle) * b.radius);
    g.strokeStyle = "rgba(255,255,255,0.35)";
    g.lineWidth = 1.5 * px;
    g.stroke();
  }
  // The scene's own ball, over the right sphere, until the first runs come in.
  var RIGHT = scene.bodies.filter(function (b) { return b.isAnchored; }).sort(function (a, b) { return b.x - a.x; })[0];
  var SCENE_BALL = { x: RIGHT.x, y: scene.bodies[BALL].y, radius: scene.bodies[BALL].radius, angle: scene.bodies[BALL].angle };
  function sceneBallAlpha(t) { return 1 - fadeIn(t, T.edgeBalls[0]); }

  // Grid ruled from the center, the Output key around the edge, the bodies and the runs.
  function drawFrame(g, t) {
    var r = FRAME, px = 1 / FRAME.k, b = KEY_BORDER_PX * px;
    g.save();
    g.beginPath();
    g.rect(r.x, r.y, r.w, r.h);
    g.clip();
    g.fillStyle = FRAME_BG;
    g.fillRect(r.x, r.y, r.w, r.h);
    g.save();
    g.translate(r.x, r.y);
    g.scale(FRAME.k, FRAME.k);
    g.lineWidth = px;
    g.strokeStyle = GRID_COLOR;
    g.beginPath();
    for (var x = (W / 2) % GRID_STEP; x < W; x += GRID_STEP) { g.moveTo(x, 0); g.lineTo(x, H); }
    for (var y = (H / 2) % GRID_STEP; y < H; y += GRID_STEP) { g.moveTo(0, y); g.lineTo(W, y); }
    g.stroke();
    g.fillStyle = alongY ? keyGradient(g, 0, 0, 0, H) : keyGradient(g, 0, 0, W, 0);
    g.fillRect(0, 0, W, b);
    g.fillRect(0, H - b, W, b);
    g.fillRect(0, b, b, H - 2 * b);
    g.fillRect(W - b, b, b, H - 2 * b);
    var length = alongY ? H : W, span = alongY ? W : H, first = b / 2, last = length - b / 2;
    var intervals = Math.max(1, Math.round((last - first) / (b / 2)));
    g.strokeStyle = "rgba(255, 255, 255, 0.4)";
    g.beginPath();
    for (var k = 0; k <= intervals; k++) {
      var tick = first + k * (last - first) / intervals, marks = k === 0 || k === intervals ? [[0, span]] : [[0, b], [span - b, span]];
      marks.forEach(function (e) {
        if (alongY) { g.moveTo(e[0], tick); g.lineTo(e[1], tick); } else { g.moveTo(tick, e[0]); g.lineTo(tick, e[1]); }
      });
    }
    g.stroke();
    var ballAlpha = sceneBallAlpha(t);
    scene.bodies.forEach(function (body) {
      if (body.isAnchored) {
        drawBuilderBall(g, body, px);
      } else if (ballAlpha > 0) {
        g.globalAlpha = ballAlpha;
        drawBuilderBall(g, SCENE_BALL, px);
        g.globalAlpha = 1;
      }
    });
    g.restore();
    drawInspect(g, t);
    g.restore();
  }

  // ---- One frame, at t seconds ----
  function composeFrame(g, width, height, t) {
    g.setTransform(height / REF_H, 0, 0, height / REF_H, 0, 0);
    var cam = cameraAt(t);
    drawMap(g, cam);
    drawMapOverlays(g, cam, t);
    drawFrame(g, t);
  }

  // ---- The movie ----
  var canvas = document.getElementById("stage"), ctx = canvas.getContext("2d"), movie = document.getElementById("movie");
  var work = document.createElement("canvas"), workCtx = work.getContext("2d");
  var dpr = 1, stage = null, rendered = 0, ready = false, problem = null;
  var FRAMES = Math.ceil(END * FPS);

  function firstSupported(tries, i) {
    i = i || 0;
    if (i >= tries.length) return Promise.resolve(null);
    return VideoEncoder.isConfigSupported(tries[i]).then(function (answer) {
      return answer.supported ? tries[i] : firstSupported(tries, i + 1);
    }, function () { return firstSupported(tries, i + 1); });
  }
  function nextTask() { return new Promise(function (resolve) { setTimeout(resolve, 0); }); }
  // Lets the page draw the progress about every 30 ms.
  var lastPause = 0;
  function pause() {
    if (performance.now() - lastPause < 30) return Promise.resolve();
    lastPause = performance.now();
    return nextTask();
  }

  function renderMovie() {
    if (typeof VideoEncoder !== "function") return Promise.reject(new Error("this browser can't make videos"));
    return firstSupported(VIDEO_TRIES).then(function (config) {
      if (!config) throw new Error("this browser can't make an H.264 video");
      work.width = config.width;
      work.height = config.height;
      // The file in pieces as written; the one write back over earlier bytes is the mdat's size.
      var parts = [], size = 0;
      var muxer = new Mp4Muxer.Muxer({
        target: new Mp4Muxer.StreamTarget({
          onData: function (data, position) {
            if (position === size) {
              parts.push(data);
              size += data.byteLength;
              return;
            }
            var start = 0;
            parts.forEach(function (part) {
              var from = Math.max(position, start), to = Math.min(position + data.byteLength, start + part.byteLength);
              if (from < to) part.set(data.subarray(from - position, to - position), from - start);
              start += part.byteLength;
            });
          },
        }),
        video: { codec: "avc", width: config.width, height: config.height, frameRate: FPS },
        fastStart: false,
        firstTimestampBehavior: "offset",
      });
      var failed = null;
      var encoder = new VideoEncoder({
        output: function (chunk, meta) { muxer.addVideoChunk(chunk, meta); },
        error: function (err) { failed = err; },
      });
      encoder.configure(config);
      function step(i) {
        if (failed) throw failed;
        if (i === FRAMES) {
          return encoder.flush().then(function () {
            muxer.finalize();
            return new Blob(parts, { type: "video/mp4" });
          });
        }
        if (encoder.encodeQueueSize > 4) return nextTask().then(function () { return step(i); });
        composeFrame(workCtx, work.width, work.height, i / FPS);
        var frame = new VideoFrame(work, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
        try {
          encoder.encode(frame, { keyFrame: i % KEYFRAME_EVERY === 0 });
        } finally {
          frame.close();
        }
        rendered = i + 1;
        return pause().then(function () { return step(i + 1); });
      }
      return step(0);
    });
  }

  // ---- Stage ----
  // The 16:9 movie, with the scrubber below it (left out with ?at=, so screenshots are the movie alone).
  var at = /[?&]at=(\d+)/.exec(location.search), SCRUB_H = at ? 0 : 44;
  var scrub = document.getElementById("scrub"), scrubRange = document.getElementById("scrub-range");
  var scrubTime = document.getElementById("scrub-time"), scrubPlay = document.getElementById("scrub-play");
  var scrubIcon = document.getElementById("scrub-icon");
  function measure() {
    var vw = window.innerWidth, vh = window.innerHeight, room = vh - SCRUB_H;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + "px";
    canvas.style.height = vh + "px";
    var sw = Math.round(Math.min(vw, room * STAGE_ASPECT)), sh = Math.round(sw / STAGE_ASPECT);
    stage = { width: vw, height: vh, x: Math.round((vw - sw) / 2), y: Math.round((room - sh) / 2), w: sw, h: sh };
    movie.style.left = stage.x + "px";
    movie.style.top = stage.y + "px";
    movie.style.width = stage.w + "px";
    movie.style.height = stage.h + "px";
    scrub.style.left = stage.x + "px";
    scrub.style.top = stage.y + stage.h + "px";
    scrub.style.width = stage.w + "px";
    scrub.style.height = SCRUB_H + "px";
  }

  // While rendering: the frame last drawn and how far along the movie is.
  function drawProgress() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = LETTERBOX_BG;
    ctx.fillRect(0, 0, stage.width, stage.height);
    if (work.width) ctx.drawImage(work, stage.x, stage.y, stage.w, stage.h);
    var barW = stage.w * 0.4, barH = Math.max(3, stage.h * 0.006), x = stage.x + (stage.w - barW) / 2, y = stage.y + stage.h * 0.92;
    ctx.fillStyle = BAR_BG;
    ctx.fillRect(x, y, barW, barH);
    ctx.fillStyle = BAR_FG;
    ctx.fillRect(x, y, barW * rendered / FRAMES, barH);
    ctx.font = "500 " + Math.round(stage.h * 0.025) + "px " + FONT;
    ctx.textAlign = "center";
    ctx.fillText(problem ? "Rendering stopped: " + problem : "Rendering: frame " + rendered + " of " + FRAMES,
      stage.x + stage.w / 2, y - stage.h * 0.02);
  }

  function frame() {
    if (!ready) {
      drawProgress();
      requestAnimationFrame(frame);
    }
  }

  // Paused on the first frame once rendered; a click or space press plays or pauses, from the start again after the
  // end. x jumps to the end. ?at=ms shows that moment of the movie straight away, without rendering it, for screenshots.
  function toggle() {
    if (!ready || at) return;
    if (!movie.paused) return movie.pause();
    if (movie.ended || movie.currentTime >= movie.duration) movie.currentTime = 0;
    movie.play();
  }
  function clockText(seconds) {
    var m = Math.floor(seconds / 60), sec = seconds - 60 * m;
    return m + ":" + (sec < 10 ? "0" : "") + sec.toFixed(1);
  }
  // The scrubber follows the movie except while it is being dragged.
  var dragging = false;
  function syncScrub() {
    if (!dragging) scrubRange.value = movie.currentTime;
    scrubTime.textContent = clockText(movie.currentTime) + " / " + clockText(movie.duration);
    scrubIcon.setAttribute("d", movie.paused ? "M4 2.5v11l9-5.5z" : "M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z");
    scrubPlay.setAttribute("aria-label", movie.paused ? "Play" : "Pause");
    requestAnimationFrame(syncScrub);
  }
  scrubRange.addEventListener("pointerdown", function () { dragging = true; });
  scrubRange.addEventListener("pointerup", function () { dragging = false; });
  scrubRange.addEventListener("input", function () { movie.currentTime = +scrubRange.value; });
  scrubPlay.addEventListener("click", function () {
    toggle();
    scrubPlay.blur();
  });
  canvas.addEventListener("click", toggle);
  movie.addEventListener("click", toggle);
  document.addEventListener("keydown", function (e) {
    if ((e.key === "x" || e.key === "X") && !e.metaKey && !e.ctrlKey) {
      if (!ready) return;
      movie.pause();
      movie.currentTime = movie.duration;
      return;
    }
    if (e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) toggle();
  });
  window.addEventListener("resize", measure);

  measure();
  if (at) {
    work.width = VIDEO_TRIES[0].width;
    work.height = VIDEO_TRIES[0].height;
    ready = true;
    loaded.then(function () {
      composeFrame(workCtx, work.width, work.height, +at[1] / 1000);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = LETTERBOX_BG;
      ctx.fillRect(0, 0, stage.width, stage.height);
      ctx.drawImage(work, stage.x, stage.y, stage.w, stage.h);
    });
    return;
  }
  requestAnimationFrame(frame);
  loaded.then(renderMovie).then(function (blob) {
    movie.src = URL.createObjectURL(blob);
    movie.addEventListener("loadeddata", function () {
      ready = true;
      movie.hidden = false;
      canvas.style.visibility = "hidden";
      scrubRange.max = movie.duration;
      scrub.hidden = false;
      syncScrub();
    }, { once: true });
  }).catch(function (err) {
    problem = (err && err.message) || String(err);
  });
})();
