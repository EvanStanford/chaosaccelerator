// CPAL-1.0 License. See chaosaccelerator.com/license.html

// How exact the drop has to be: tutorial.js's finished map with a brace across the pattern for one bounce, then
// the movie camera's zoom into dead center of the 2 m row, down to the 15-bounce strip, every bounce count's brace
// drawn into the map. The page renders the whole movie first, then plays it.
// The map comes from pictures it rendered ahead of time (assets/tutorial-zoom), one per halving of the view.
(function () {
  "use strict";

  var STRETCH = 2.6; // tutorial.js's X_STRETCH: the map is drawn this much wider than its own shape
  // tutorial.js's map in map units (the ball's offset from its place in the link, y up): 9 x 9 squares of 45 x 117.
  // Its picture has a texel every 1/256 of a square, edges included. u = 0, v = 0 is dead center on the 2 m row.
  var MAP = { left: -192.9, top: 292.5, width: 405, height: 1053 };
  var MAP_PICTURE = "assets/tutorial-map.png?v=m338", MAP_TEXELS = 2305;
  var ZOOM_DIR = "assets/tutorial-zoom/", ZOOM_TAG = "?v=m338";
  var MAP_FADE = 0.1; // the map's picture gives way to the rendered levels over this many halvings

  // Half the lit width of each bounce count's strip on the 2 m row, in map units, centered on u = 0.
  var HALF_WIDTHS = [
    117.1, 2.419, 0.05044, 1.052e-3, 2.193e-5, 4.573e-7, 9.536e-9, 1.988e-10, 4.146e-12, 8.646e-14,
    1.803e-15, 3.759e-17, 7.840e-19, 1.635e-20, 3.409e-22,
  ];
  // A brace is part of the map: its height above the 2 m row, its point, line, label and shadow are fixed
  // shares of its own drawn width.
  var BRACE_RISE = 0.273, BRACE_DEPTH = 0.052, BRACE_LINE = 0.0064, LABEL_SIZE = 0.069, BRACE_SHADOW = 0.012;
  var INK = "#fff", INK_SHADOW = "rgba(0, 0, 0, 0.55)";
  var FONT = "Saira, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif";

  // Things for scale, drawn into the map just under the 2 m point on alternating sides, starting right: a thing's
  // box starts THING_NEAR of its own width out from the middle and THING_DROP of it down, so each grows out of the
  // point. `meters` is the box's width as the Measuring Tape reads; a drawing fills a box its icon's `aspect` tall
  // per unit wide, y down. The banana is about 18 cm long and the ant 5 mm. `near`, where set, replaces THING_NEAR to keep
  // the drawing on one of the map's colored bands.
  var UNITS_PER_METER = 372.3;
  var THING_NEAR = 0.25, THING_DROP = 0.1, THING_SHADOW = 0.03;
  var THINGS = [
    { name: "banana", meters: 0.15, icon: ScaleIcons.banana, colors: ["#000"] },
    { name: "ant", meters: 3.5e-3, icon: ScaleIcons.ant, near: 0.4, colors: ["#000"] },
    { name: "virus", meters: 1e-7, icon: ScaleIcons.virus, near: 2.75, colors: ["#000"] },
    { name: "atomic nucleus", meters: 3.4e-15, icon: ScaleIcons.nucleus, colors: ScaleIcons.NUCLEUS_COLORS },
    { name: "close button on mobile ad", meters: 1e-22, icon: ScaleIcons.closeButton, colors: ["#d6d6d6"] },
  ];
  // "<thing> for scale" stays put in a bottom corner on the thing's side, with a line to the bottom of its box. It
  // takes over as the caption before it fades, even while its own thing is too small to see, and fades once less
  // than CAPTION_SHOWN of the box is on screen or the box comes within CAPTION_CLEAR of the height of the caption.
  var CAPTION_SIZE = 0.034, CAPTION_LINE = 0.003, CAPTION_INSET = [0.04, 0.06], CAPTION_GAP = 0.012;
  var CAPTION_SHOWN = [0.7, 0.95], CAPTION_CLEAR = [0, 0.04];

  // Draft makes the movie, and the pictures video/tutorial-zoom/render.sh renders for it, 240p; false for 4K.
  var DRAFT = false;
  var MOVIE_HEIGHT = DRAFT ? 240 : 2160;

  // The movie: H.264 at MOVIE_HEIGHT, then at 1080p if that fails. Widths are multiples of 4.
  var FPS = MoviePath.FPS, KEYFRAME_EVERY = FPS;
  var STAGE_ASPECT = 16 / 9;
  var VIDEO_TRIES = [
    { codec: "avc1.640033", height: MOVIE_HEIGHT },
    { codec: "avc1.640034", height: MOVIE_HEIGHT },
    { codec: "avc1.64002a", height: Math.min(MOVIE_HEIGHT, 1080) },
  ].map(function (t) {
    var width = 4 * Math.round(t.height * STAGE_ASPECT / 4);
    return { codec: t.codec, width: width, height: t.height, framerate: FPS, bitrate: Math.min(150e6, 20 * width * t.height) };
  });

  var LETTERBOX_BG = "#000", BAR_BG = "rgba(255, 255, 255, 0.18)", BAR_FG = "#fff";

  // ---- Camera ---- views are {center, scale} with x in drawn units (STRETCH times map units) and y in map units;
  // scale is the view's height. The end is the start shrunk about the 2 m point until the last strip is as wide
  // as the first was, so its brace ends where the first began.
  var START = { center: { x: STRETCH * (MAP.left + MAP.width / 2), y: MAP.top - MAP.height / 2 }, scale: MAP.height, step: 0 };
  var SHRINK = HALF_WIDTHS[HALF_WIDTHS.length - 1] / HALF_WIDTHS[0];
  var END = { center: { x: START.center.x * SHRINK, y: START.center.y * SHRINK }, scale: START.scale * SHRINK, step: 0 };

  // Timing along the movie camera's route: its ease at SPEEDUP times the speed up to the ease's fastest, that
  // speed held, then a stop BRAKE times quicker than the start.
  var SPEEDUP = 2, BRAKE = 4;
  var route = MoviePath.path(START, END);
  var EASE_SECONDS = MoviePath.autoSeconds(START, END) / SPEEDUP;
  var TOP_SPEED = (MoviePath.ease(0.501, 0, 0) - MoviePath.ease(0.499, 0, 0)) / 0.002 / EASE_SECONDS;
  var BRAKE_FROM = EASE_SECONDS / 2 + (0.5 - 0.5 / BRAKE) / TOP_SPEED;
  var EASED_SECONDS = BRAKE_FROM + EASE_SECONDS / 2 / BRAKE;

  function routeAt(seconds) {
    if (seconds <= EASE_SECONDS / 2) return MoviePath.ease(seconds / EASE_SECONDS, 0, 0);
    if (seconds <= BRAKE_FROM) return 0.5 + TOP_SPEED * (seconds - EASE_SECONDS / 2);
    var t = Math.min(1, 0.5 + (seconds - BRAKE_FROM) * BRAKE / EASE_SECONDS);
    return 1 - (1 - MoviePath.ease(t, 0, 0)) / BRAKE;
  }

  // BOOST times the speed from brace BOOST_FROM to brace BOOST_TO, eased in and out over the bounce on each side.
  var BOOST = 2, BOOST_FROM = 10, BOOST_TO = 14;
  function braceDepth(n) { return Math.log(HALF_WIDTHS[0] / HALF_WIDTHS[n - 1]); }
  function boostAt(seconds) {
    var depth = Math.log(START.scale / route.at(routeAt(seconds)).scale);
    var on = ramp(depth, [braceDepth(BOOST_FROM - 1), braceDepth(BOOST_FROM)]) -
      ramp(depth, [braceDepth(BOOST_TO), braceDepth(BOOST_TO + 1)]);
    return 1 + (BOOST - 1) * MoviePath.ease(on, 0, 0);
  }

  // Movie seconds at each step of eased seconds.
  var TABLE_STEPS = 2000, TABLE_STEP = EASED_SECONDS / TABLE_STEPS;
  var movieAt = [0];
  for (var k = 0; k < TABLE_STEPS; k++) movieAt.push(movieAt[k] + TABLE_STEP / boostAt((k + 0.5) * TABLE_STEP));
  var MOVIE_SECONDS = movieAt[TABLE_STEPS];

  function easedAt(seconds) {
    var k = 0;
    while (k < TABLE_STEPS - 1 && movieAt[k + 1] < seconds) k++;
    return (k + ramp(seconds, [movieAt[k], movieAt[k + 1]])) * TABLE_STEP;
  }

  // The movie holds the start view for HOLD_SECONDS without the first thing, which fades in over FIRST_FADE as the
  // zoom starts.
  var HOLD_SECONDS = 1, FIRST_FADE = 0.5;
  var holdCount = Math.round(HOLD_SECONDS * FPS), frameCount = Math.round(MOVIE_SECONDS * FPS) + 1;
  var frames = Array.from({ length: holdCount + frameCount }, function (_, i) {
    var f = route.at(routeAt(easedAt(MOVIE_SECONDS * Math.max(0, i - holdCount) / (frameCount - 1))));
    return {
      x: f.center.x + (f.center.xLo || 0), y: f.center.y + (f.center.yLo || 0), scale: f.scale,
      first: ramp((i - holdCount) / FPS, [0, FIRST_FADE]),
    };
  });

  function depthOf(view) { return Math.max(0, Math.log2(START.scale / view.scale)); }

  // ---- Pictures ---- levels.json lists one picture per level, level k drawn while the view is between 2^-k and
  // 2^-(k+1) of the start's: a file with its rect in map units, or a row of rows.png that holds for any v.
  var mapPicture = null, levels = [];

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      image.onload = function () { resolve(image); };
      image.onerror = function () { reject(new Error("couldn't load " + src)); };
      image.src = src;
    });
  }

  var loaded = Promise.all([
    loadImage(MAP_PICTURE),
    fetch(ZOOM_DIR + "levels.json" + ZOOM_TAG).then(function (r) { return r.json(); }),
    document.fonts ? document.fonts.load("600 20px Saira") : null,
  ]).then(function (got) {
    mapPicture = got[0];
    levels = got[1].levels.map(function (rect) { return { rect: rect, bitmap: null, decoding: null }; });
    return loadImage(ZOOM_DIR + got[1].rows + ZOOM_TAG);
  }).then(function (rows) {
    var all = document.createElement("canvas");
    all.width = rows.width;
    all.height = rows.height;
    var g = all.getContext("2d", { willReadFrequently: true });
    g.drawImage(rows, 0, 0);
    levels.forEach(function (level) {
      if (level.rect.row == null) return;
      var c = document.createElement("canvas");
      c.width = level.rect.w;
      c.height = 1;
      c.getContext("2d").putImageData(g.getImageData(0, level.rect.row, level.rect.w, 1), 0, 0);
      level.bitmap = c;
    });
  });

  // The big pictures stay decoded only near `depth`: ready for k - 1 to k + 1, the next one on its way. They
  // decode one at a time.
  var decoded = Promise.resolve();
  function levelsNear(depth) {
    var k = Math.floor(depth), waits = [];
    levels.forEach(function (level, i) {
      if (!level.rect.file) return;
      if (i >= k - 1 && i <= k + 2) {
        if (!level.bitmap && !level.decoding) {
          level.decoding = decoded = decoded.then(function () {
            return fetch(ZOOM_DIR + level.rect.file + ZOOM_TAG);
          }).then(function (r) { return r.blob(); })
            .then(function (blob) { return createImageBitmap(blob); })
            .then(function (bitmap) {
              level.bitmap = bitmap;
              level.decoding = null;
            });
        }
        if (i <= k + 1 && level.decoding) waits.push(level.decoding);
      } else if (level.bitmap) {
        level.bitmap.close();
        level.bitmap = null;
      }
    });
    return Promise.all(waits);
  }

  // ---- One frame ----

  function toX(view, u) { return view.w / 2 + (STRETCH * u - view.x) * view.h / view.scale; }
  function toY(view, v) { return view.h / 2 - (v - view.y) * view.h / view.scale; }

  function drawLevel(g, view, i, alpha) {
    var level = levels[i];
    if (!level || !level.bitmap || !(alpha > 0)) return;
    var r = level.rect, x0 = toX(view, r.x0), x1 = toX(view, r.x1);
    g.globalAlpha = Math.min(1, alpha);
    if (r.row != null) g.drawImage(level.bitmap, x0, 0, x1 - x0, view.h);
    else {
      var y0 = toY(view, r.y1), y1 = toY(view, r.y0);
      g.drawImage(level.bitmap, x0, y0, x1 - x0, y1 - y0);
    }
    g.globalAlpha = 1;
  }

  function drawMapPicture(g, view, alpha) {
    if (!mapPicture || !(alpha > 0)) return;
    var half = 0.5 / (MAP_TEXELS - 1);
    var x0 = toX(view, MAP.left - half * MAP.width), x1 = toX(view, MAP.left + (1 + half) * MAP.width);
    var y0 = toY(view, MAP.top + half * MAP.height), y1 = toY(view, MAP.top - (1 + half) * MAP.height);
    g.globalAlpha = Math.min(1, alpha);
    g.drawImage(mapPicture, x0, y0, x1 - x0, y1 - y0);
    g.globalAlpha = 1;
  }

  // A brace from x0 to x1 at y, its point up at the middle; ends far past the picture are cut straight.
  function bracePath(g, view, x0, x1, y, depth) {
    var m = (x0 + x1) / 2, r = Math.min(depth / 2, (x1 - x0) / 4);
    var lo = -4 * depth, hi = view.w + 4 * depth;
    g.beginPath();
    if (x0 < lo) g.moveTo(lo, y);
    else {
      g.moveTo(x0, y + depth / 2);
      g.quadraticCurveTo(x0, y, x0 + r, y);
    }
    g.lineTo(Math.max(m - r, lo), y);
    g.quadraticCurveTo(m, y, m, y - depth / 2);
    g.quadraticCurveTo(m, y, Math.min(m + r, hi), y);
    if (x1 > hi) g.lineTo(hi, y);
    else {
      g.lineTo(x1 - r, y);
      g.quadraticCurveTo(x1, y, x1, y + depth / 2);
    }
  }

  // Bounce count n's brace and label, skipped when too small to see or wholly off the picture.
  function drawBrace(g, view, n) {
    var half = HALF_WIDTHS[n - 1], x0 = toX(view, -half), x1 = toX(view, half), width = x1 - x0;
    var y = toY(view, BRACE_RISE * STRETCH * 2 * half), depth = BRACE_DEPTH * width, size = LABEL_SIZE * width;
    if (width < 1 || y + depth < 0 || y - depth - 1.3 * size > view.h) return;
    var m = (x0 + x1) / 2;
    g.save();
    g.shadowColor = INK_SHADOW;
    g.shadowBlur = BRACE_SHADOW * width;
    g.strokeStyle = INK;
    g.lineWidth = BRACE_LINE * width;
    g.lineCap = "round";
    g.lineJoin = "round";
    bracePath(g, view, x0, x1, y, depth);
    g.stroke();
    if (size >= 1) {
      g.fillStyle = INK;
      g.font = "600 " + size + "px " + FONT;
      g.textAlign = "center";
      g.textBaseline = "alphabetic";
      g.fillText(n === 1 ? "1 bounce" : n + " bounces", m, y - depth / 2 - 0.3 * size);
    }
    g.restore();
  }

  // ---- Things for scale ----

  function ramp(x, edges) { return Math.max(0, Math.min(1, (x - edges[0]) / (edges[1] - edges[0]))); }

  // Thing k's box on screen, in pixels.
  function thingBox(view, k) {
    var thing = THINGS[k], side = k % 2 ? -1 : 1, width = STRETCH * thing.meters * UNITS_PER_METER;
    var px = view.h / view.scale, w = width * px, near = thing.near || THING_NEAR;
    return {
      side: side, w: w, h: thing.icon.aspect * w,
      x: view.w / 2 + ((side > 0 ? near : -1 - near) * width - view.x) * px,
      y: view.h / 2 + (THING_DROP * width + view.y) * px,
    };
  }

  // How far a box is past the edge of the picture, in pixels: 0 or less while any of it shows.
  function pastEdge(view, b) { return Math.max(b.x - view.w, -b.x - b.w, b.y - view.h, -b.y - b.h); }

  // How far thing k's box still holds its caption up: 1 while it is on screen and clear of the caption, down to 0
  // as it leaves or comes down to the caption.
  function holds(view, k) {
    var b = thingBox(view, k);
    if (pastEdge(view, b) > 0) return 0;
    var inside = b.x >= 0 && b.y >= 0 && b.x + b.w <= view.w && b.y + b.h <= view.h;
    var onScreen = inside ? 1 :
      (Math.min(b.x + b.w, view.w) - Math.max(b.x, 0)) * (Math.min(b.y + b.h, view.h) - Math.max(b.y, 0)) / (b.w * b.h);
    var captionTop = 1 - CAPTION_INSET[1] - CAPTION_SIZE;
    return Math.min(ramp(onScreen, CAPTION_SHOWN), ramp(captionTop - (b.y + b.h) / view.h, CAPTION_CLEAR));
  }

  // Thing k drawn into the view; returns its caption while it shows, else null.
  function drawThing(g, view, k, fade) {
    var thing = THINGS[k], b = thingBox(view, k);
    if (pastEdge(view, b) > 0 || fade <= 0) return null;
    if (b.w >= 0.5) {
      g.save();
      g.globalAlpha = fade;
      g.shadowColor = INK_SHADOW;
      g.shadowBlur = Math.min(THING_SHADOW * b.w, THING_SHADOW * view.h);
      g.translate(b.x, b.y);
      g.scale(b.w, b.w);
      thing.icon.draw(g, thing.colors);
      g.restore();
    }
    var alpha = fade * Math.min(k ? 1 - holds(view, k - 1) : 1, holds(view, k));
    return alpha > 0 ? { text: thing.name + " for scale", side: b.side, alpha: alpha, x: b.x + b.w / 2, y: b.y + b.h, w: b.w } : null;
  }

  // Captions on one side stack upward, the biggest thing's lowest.
  function drawCaptions(g, view, captions) {
    var size = CAPTION_SIZE * view.h;
    g.save();
    g.font = "600 " + size + "px " + FONT;
    g.fillStyle = INK;
    g.strokeStyle = INK;
    g.lineWidth = CAPTION_LINE * view.h;
    g.lineCap = "round";
    g.shadowColor = INK_SHADOW;
    g.shadowBlur = 0.4 * size;
    [1, -1].forEach(function (side) {
      captions.filter(function (c) { return c.side === side; })
        .sort(function (a, b) { return b.w - a.w; })
        .forEach(function (c, slot) {
          var x = side > 0 ? view.w * (1 - CAPTION_INSET[0]) : view.w * CAPTION_INSET[0];
          var y = view.h * (1 - CAPTION_INSET[1]) - slot * 1.5 * size;
          var middle = x - side * g.measureText(c.text).width / 2;
          g.globalAlpha = c.alpha;
          g.textAlign = side > 0 ? "right" : "left";
          g.fillText(c.text, x, y);
          g.beginPath();
          g.moveTo(middle, y - 0.95 * size);
          g.lineTo(c.x, c.y + CAPTION_GAP * view.h);
          g.stroke();
        });
    });
    g.restore();
  }

  // The level on show, the one under it where it falls short, and the next one fading in over the last 8% of
  // each halving (each picture covers that much past its own); the map's picture over the very start.
  function composeFrame(g, w, h, frame) {
    var view = { x: frame.x, y: frame.y, scale: frame.scale, w: w, h: h };
    var depth = depthOf(view), k = Math.min(Math.floor(depth), levels.length - 1), f = depth - k;
    var fadeFrom = 1 - Math.log2(1.08);
    g.fillStyle = "#000";
    g.fillRect(0, 0, w, h);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    if (depth < 2) drawMapPicture(g, view, 1);
    drawLevel(g, view, k - 1, 1);
    drawLevel(g, view, k, 1);
    drawLevel(g, view, k + 1, (f - fadeFrom) / (1 - fadeFrom));
    drawMapPicture(g, view, 1 - depth / MAP_FADE);
    var captions = [];
    THINGS.forEach(function (thing, i) {
      var caption = drawThing(g, view, i, i ? 1 : frame.first);
      if (caption) captions.push(caption);
    });
    for (var n = 1; n <= HALF_WIDTHS.length; n++) drawBrace(g, view, n);
    drawCaptions(g, view, captions);
  }

  // ---- The movie ---- every frame drawn into `work`, encoded, and put in an MP4 that plays in #movie.

  var canvas = document.getElementById("stage"), ctx = canvas.getContext("2d");
  var movie = document.getElementById("movie");
  var work = document.createElement("canvas"), workCtx = work.getContext("2d");
  var dpr = 1, stage = null;
  var rendered = 0, ready = false, problem = null;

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
        if (i === frames.length) {
          return encoder.flush().then(function () {
            muxer.finalize();
            return new Blob(parts, { type: "video/mp4" });
          });
        }
        if (encoder.encodeQueueSize > 4) return nextTask().then(function () { return step(i); });
        return levelsNear(depthOf(frames[i])).then(function () {
          composeFrame(workCtx, work.width, work.height, frames[i]);
          var frame = new VideoFrame(work, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
          try {
            encoder.encode(frame, { keyFrame: i % KEYFRAME_EVERY === 0 });
          } finally {
            frame.close();
          }
          rendered = i + 1;
          return pause().then(function () { return step(i + 1); });
        });
      }
      return step(0);
    });
  }

  // ---- Stage ----

  function measure() {
    var vw = window.innerWidth, vh = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + "px";
    canvas.style.height = vh + "px";
    var sw = Math.round(Math.min(vw, vh * STAGE_ASPECT)), sh = Math.round(sw / STAGE_ASPECT);
    stage = { width: vw, height: vh, x: Math.round((vw - sw) / 2), y: Math.round((vh - sh) / 2), w: sw, h: sh };
    movie.style.left = stage.x + "px";
    movie.style.top = stage.y + "px";
    movie.style.width = stage.w + "px";
    movie.style.height = stage.h + "px";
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
    ctx.fillRect(x, y, barW * rendered / frames.length, barH);
    ctx.font = "500 " + Math.round(stage.h * 0.025) + "px " + FONT;
    ctx.textAlign = "center";
    ctx.fillText(problem ? "Rendering stopped: " + problem : "Rendering the zoom: frame " + rendered + " of " + frames.length,
      stage.x + stage.w / 2, y - stage.h * 0.02);
  }

  function frame() {
    if (!ready) {
      drawProgress();
      requestAnimationFrame(frame);
    }
  }

  // ---- Stepping ----

  // Paused on the first frame once rendered; a click or space press plays the zoom. x jumps to the end.
  // ?at=ms shows that moment's frame straight away, without the movie, for screenshots.
  function play() {
    if (ready && movie.paused && !movie.ended && movie.currentTime === 0) movie.play();
  }
  canvas.addEventListener("click", play);
  movie.addEventListener("click", play);
  document.addEventListener("keydown", function (e) {
    if ((e.key === "x" || e.key === "X") && !e.metaKey && !e.ctrlKey) {
      if (!ready) return;
      movie.pause();
      movie.currentTime = movie.duration;
      return;
    }
    if (e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) play();
  });
  window.addEventListener("resize", measure);

  measure();
  var at = /[?&]at=(\d+)/.exec(location.search);
  if (at) {
    var shown = frames[Math.min(frames.length - 1, Math.round(+at[1] * FPS / 1000))];
    work.width = VIDEO_TRIES[0].width;
    work.height = VIDEO_TRIES[0].height;
    ready = true;
    loaded.then(function () { return levelsNear(depthOf(shown)); }).then(function () {
      composeFrame(workCtx, work.width, work.height, shown);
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
    }, { once: true });
  }).catch(function (err) {
    problem = (err && err.message) || String(err);
  });
})();
