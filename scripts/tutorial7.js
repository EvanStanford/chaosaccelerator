// CPAL-1.0 License. See chaosaccelerator.com/license.html

// Gravity inside of planets: the README's graph of pull against distance, cut down to three lines. A slideshow, each
// slide adding a line: the inverse square, Jupiter's pull inside, then this tool's.
(function () {
  "use strict";

  var STAGE_ASPECT = 16 / 9, REF_W = 1920, REF_H = 1080; // sizes below are for a 1920 x 1080 stage
  var LETTERBOX_BG = "#000", PAGE_BG = "#14161c";
  var AXIS = "#2c3040", DIM = "#9399ad", TEXT = "#e6e8ef", GUIDE = "rgba(255, 255, 255, 0.14)";
  var PLANET = { fill: "rgba(58, 99, 209, 0.55)", stroke: "#7ea0ff" };
  var FONT = "Saira, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif";
  var TITLE_PX = 76, LABEL_PX = 36, LEGEND_PX = 36, CURVE_PX = 6, AXIS_PX = 3;
  var PLOT = { left: 230, right: 1790, top: 230, bottom: 840 };
  var U_MAX = 2, G_MAX = 2.5; // distance in touching distances, pull in the pull at touching
  var PLANET_R = 24, PLANETS_Y = 896; // two planets drawn under the axis at no distance, touching and apart
  var PAIRS = [0, 1, 2];
  // Under the pairs: touching under its pair, the other two in the middle of their sides.
  var NAMES = [{ u: 0.5, text: "Overlapping" }, { u: 1, text: "Touching" }, { u: 1.5, text: "Non-overlapping" }];

  // Jupiter's pull inside, every hundredth of the way from center to touching: the README's layered model, fitted to
  // its mass and moment of inertia.
  var JUPITER = [
    0, 0.043, 0.087, 0.13, 0.174, 0.217, 0.26, 0.303, 0.346, 0.388, 0.43, 0.473, 0.516, 0.558, 0.6, 0.641, 0.682,
    0.723, 0.763, 0.803, 0.844, 0.884, 0.921, 0.959, 0.996, 1.029, 1.062, 1.09, 1.118, 1.143, 1.166, 1.186, 1.204,
    1.221, 1.235, 1.247, 1.258, 1.267, 1.275, 1.284, 1.291, 1.298, 1.307, 1.314, 1.323, 1.33, 1.337, 1.345, 1.352,
    1.357, 1.364, 1.371, 1.375, 1.38, 1.385, 1.39, 1.394, 1.396, 1.399, 1.401, 1.403, 1.404, 1.404, 1.404, 1.404,
    1.402, 1.4, 1.398, 1.396, 1.392, 1.387, 1.382, 1.377, 1.371, 1.364, 1.356, 1.35, 1.34, 1.331, 1.323, 1.311,
    1.302, 1.289, 1.277, 1.265, 1.252, 1.239, 1.224, 1.21, 1.196, 1.179, 1.163, 1.147, 1.131, 1.112, 1.094, 1.076,
    1.058, 1.039, 1.02, 1,
  ];
  function jupiterAt(u) {
    var k = Math.min(99, Math.floor(u * 100)), f = u * 100 - k;
    return JUPITER[k] + (JUPITER[k + 1] - JUPITER[k]) * f;
  }
  // The engine's overlap pull, which meets the inverse square at touching in value, slope and curvature.
  function toolAt(u) { return u * (15 / 4 - 27 / 8 * u * u + 5 / 8 * Math.pow(u, 6)); }

  var LINES = [
    { name: "Inverse square (naive)", color: "#e0627a", pull: function (u) { return 1 / (u * u); }, from: U_MAX, to: 0.6 },
    { name: "Jupiter", color: "#f0b44c", pull: jupiterAt, from: 1, to: 0 },
    { name: "This tool's simulated gravity", color: "#2bb6c4", pull: toolAt, from: 1, to: 0 },
  ];

  function xAt(u) { return PLOT.left + u / U_MAX * (PLOT.right - PLOT.left); }
  function yAt(g) { return PLOT.bottom - g / G_MAX * (PLOT.bottom - PLOT.top); }

  // ---- Drawing, in stage units ----

  function drawAxes(g) {
    g.strokeStyle = AXIS;
    g.lineWidth = AXIS_PX;
    g.beginPath();
    g.moveTo(PLOT.left, PLOT.top - 20);
    g.lineTo(PLOT.left, PLOT.bottom);
    g.lineTo(PLOT.right + 20, PLOT.bottom);
    g.stroke();

    // Touching: a dashed line up from the axis.
    g.strokeStyle = GUIDE;
    g.lineWidth = 2;
    g.setLineDash([8, 10]);
    g.beginPath();
    g.moveTo(xAt(1), PLOT.bottom);
    g.lineTo(xAt(1), PLOT.top);
    g.stroke();
    g.setLineDash([]);

    g.fillStyle = DIM;
    g.font = LABEL_PX + "px " + FONT;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    g.fillText("Distance between centers", (PLOT.left + PLOT.right) / 2, REF_H - 30);
    g.save();
    g.translate(PLOT.left - 70, (PLOT.top + PLOT.bottom) / 2);
    g.rotate(-Math.PI / 2);
    g.textBaseline = "middle";
    g.fillText("Pull", 0, 0);
    g.restore();

    PAIRS.forEach(function (u) {
      [-1, 1].forEach(function (side) {
        g.beginPath();
        g.arc(xAt(u) + side * u * PLANET_R, PLANETS_Y, PLANET_R, 0, 2 * Math.PI);
        g.fillStyle = PLANET.fill;
        g.fill();
        g.strokeStyle = PLANET.stroke;
        g.lineWidth = 2;
        g.stroke();
      });
    });
    g.fillStyle = DIM;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    NAMES.forEach(function (name) { g.fillText(name.text, xAt(name.u), PLANETS_Y + PLANET_R + 46); });
  }

  function drawLine(g, line) {
    var steps = 240;
    g.save();
    g.beginPath();
    g.rect(PLOT.left, PLOT.top - 40, PLOT.right - PLOT.left + 40, PLOT.bottom - PLOT.top + 40);
    g.clip();
    // Faded out over the top of the plot, which only the inverse square reaches.
    var fade = g.createLinearGradient(0, PLOT.top + 30, 0, PLOT.top - 40);
    fade.addColorStop(0, line.color);
    fade.addColorStop(1, line.color + "00");
    g.strokeStyle = fade;
    g.lineWidth = CURVE_PX;
    g.lineJoin = g.lineCap = "round";
    g.beginPath();
    for (var k = 0; k <= steps; k++) {
      var u = line.from + (line.to - line.from) * k / steps, y = Math.max(PLOT.top - 60, yAt(line.pull(u)));
      if (k === 0) g.moveTo(xAt(u), y);
      else g.lineTo(xAt(u), y);
    }
    g.stroke();
    g.restore();
  }

  // The key in the empty space right of touching.
  function drawLegend(g, lines) {
    var x = xAt(1) + 80, y = PLOT.top + 40;
    g.font = LEGEND_PX + "px " + FONT;
    g.textAlign = "left";
    g.textBaseline = "middle";
    lines.forEach(function (line, i) {
      var at = y + i * 1.9 * LEGEND_PX;
      g.strokeStyle = line.color;
      g.lineWidth = CURVE_PX;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(x, at);
      g.lineTo(x + 56, at);
      g.stroke();
      g.fillStyle = TEXT;
      g.fillText(line.name, x + 80, at);
    });
  }

  // The slide with this many lines.
  function compose(g, slide) {
    g.fillStyle = PAGE_BG;
    g.fillRect(0, 0, REF_W, REF_H);
    g.fillStyle = TEXT;
    g.font = TITLE_PX + "px " + FONT;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    g.fillText("Gravity Inside of Planets", REF_W / 2, 118);
    drawAxes(g);
    var lines = LINES.slice(0, slide);
    lines.forEach(function (line) { drawLine(g, line); });
    drawLegend(g, lines);
  }

  // ---- Stage ----
  // The 16:9 picture centered in the window.
  var canvas = document.getElementById("stage"), ctx = canvas.getContext("2d"), slide = 1;
  function render() {
    var vw = window.innerWidth, vh = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.round(Math.min(vw, vh * STAGE_ASPECT)), h = Math.round(w / STAGE_ASPECT), k = dpr * h / REF_H;
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + "px";
    canvas.style.height = vh + "px";
    ctx.fillStyle = LETTERBOX_BG;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(k, 0, 0, k, dpr * Math.round((vw - w) / 2), dpr * Math.round((vh - h) / 2));
    ctx.beginPath();
    ctx.rect(0, 0, REF_W, REF_H);
    ctx.clip();
    compose(ctx, slide);
  }

  // ---- Stepping ----
  // Each click or space press goes on to the next slide; x jumps to the last.
  function show(next) {
    slide = Math.min(next, LINES.length);
    render();
  }
  canvas.addEventListener("click", function () { show(slide + 1); });
  document.addEventListener("keydown", function (e) {
    if ((e.key === "x" || e.key === "X") && !e.metaKey && !e.ctrlKey) return show(LINES.length);
    if (e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) show(slide + 1);
  });
  window.addEventListener("resize", render);

  document.fonts.load(TITLE_PX + "px Saira").then(render);
})();
