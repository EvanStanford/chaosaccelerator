// CPAL-1.0 License. See chaosaccelerator.com/license.html

// Regression suite for PhysicsEngine / PhysicsGPU / PhysicsHingeGeometry /
// PhysicsGridCodegen. Each test reproduces a bug that was found and fixed.
(function () {
  "use strict";

  var DT = 1 / 60;
  var TESTS = [];

  function addTest(name, bugRef, fn) {
    TESTS.push({ name: name, bugRef: bugRef, fn: fn });
  }
  // fn(done) calls done({ pass, detail }) later. These run one at a time, after the others.
  function addAsyncTest(name, bugRef, fn) {
    TESTS.push({ name: name, bugRef: bugRef, fn: fn, async: true });
  }

  function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }

  // World point of a hinge's bodyA side (bodyA === null: fixed world pin).
  function worldHingePointA(hinge, bodies) {
    if (hinge.bodyA === null) return { x: hinge.localAnchorA.x, y: hinge.localAnchorA.y };
    var bodyA = bodies[hinge.bodyA];
    var rA = PhysicsEngine.rotateVec(hinge.localAnchorA, bodyA.angle);
    return { x: bodyA.x + rA.x, y: bodyA.y + rA.y };
  }

  function jointGap(hinge, bodies) {
    var wa = worldHingePointA(hinge, bodies);
    var wb = PhysicsEngine.getHingeWorldPoint(hinge, bodies);
    return dist(wa.x, wa.y, wb.x, wb.y);
  }

  function runJS(scene, steps, opts) {
    for (var i = 0; i < steps; i++) PhysicsEngine.step(scene, DT, opts);
    return scene;
  }

  // ---- 0. A JSON-round-tripped scene has no mass fields ----
  addTest(
    "A JSON-round-tripped scene needs computeMass before it can be stepped",
    "PhysicsEngine.cloneScene doesn't compute mass; serializeScene() doesn't include it",
    function () {
      // Needs a hinge: only the hinge solver multiplies invMass/invInertia.
      var authored = {
        bodies: [{ type: "circle", x: 500, y: 300, angle: 0, isAnchored: false, radius: 50, vx: 0, vy: 0, w: 0 }],
        hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 500, y: 300 }, localAnchorB: { x: 0, y: 0 } }],
      };
      var scene = JSON.parse(JSON.stringify(authored)); // simulates serializeScene() -> JSON -> JSON.parse
      var missingMassFields = scene.bodies[0].invMass === undefined;

      var beforeFix = PhysicsEngine.cloneScene(scene);
      PhysicsEngine.step(beforeFix, DT);
      var wentToNaN = isNaN(beforeFix.bodies[0].y);

      var afterFix = PhysicsEngine.cloneScene(scene);
      afterFix.bodies.forEach(PhysicsEngine.computeMass);
      PhysicsEngine.step(afterFix, DT);
      var staysFinite = isFinite(afterFix.bodies[0].y);

      var detail = "round-tripped body missing invMass: " + missingMassFields +
        "; stepping without computeMass -> y=" + beforeFix.bodies[0].y + " (NaN, as expected without the fix)" +
        "; stepping WITH computeMass -> y=" + afterFix.bodies[0].y.toFixed(3) + " (finite, correct)";
      return { pass: missingMassFields && wentToNaN && staysFinite, detail: detail };
    }
  );

  // ---- 1. Tunneling: a fast fall must not pass clean through a thin line ----
  addTest(
    "Fast fall doesn't tunnel through a thin line",
    "MAX_SPEED cap + LINE_THICKNESS bump",
    function () {
      // Falls at the speed cap, so each step covers more than the line is thick.
      var ball = PhysicsEngine.createCircle(400, -400, 20, false);
      ball.vy = PhysicsEngine.MAX_SPEED;
      var scene = {
        bodies: [
          PhysicsEngine.createLine(400, 600, 700, 0, true),
          ball,
        ],
        hinges: [],
      };
      var deepestY = -Infinity;
      for (var i = 0; i < 400; i++) {
        PhysicsEngine.step(scene, DT);
        deepestY = Math.max(deepestY, scene.bodies[1].y);
      }
      var surfaceY = 600 - PhysicsEngine.LINE_THICKNESS / 2 - ball.radius;
      var stepTravel = PhysicsEngine.MAX_SPEED * DT;
      var detail = "at " + stepTravel.toFixed(1) + "px per step against a " + PhysicsEngine.LINE_THICKNESS +
        "px-thick line: deepest y=" + deepestY.toFixed(2) + ", surface contact at y=" + surfaceY.toFixed(2) +
        " (a tunnel would carry it past y=600)";
      return { pass: deepestY < surfaceY + 3 && deepestY > surfaceY - 2 * stepTravel, detail: detail };
    }
  );

  addTest(
    "Anchoring a body clears its starting velocity, so nothing bounces off it like a moving wall",
    "computeMass left vx/vy/w on a body anchored after Set Velocity; velocityAt still read them in the contact solver",
    function () {
      // Velocity first, then anchor: the order the builder produces.
      var line = PhysicsEngine.createLine(400, 600, 700, 0, false);
      line.vx = 300; line.vy = -PhysicsEngine.MAX_SPEED; line.w = 2;
      line.isAnchored = true;
      PhysicsEngine.computeMass(line);
      var cleared = line.vx === 0 && line.vy === 0 && line.w === 0;

      // Off a truly static wall the ball can never rise above where it started.
      var startY = 400;
      var ball = PhysicsEngine.createCircle(400, startY, 20, false);
      var scene = { bodies: [line, ball], hinges: [] };
      var highestY = Infinity;
      for (var i = 0; i < 400; i++) {
        PhysicsEngine.step(scene, DT);
        highestY = Math.min(highestY, ball.y);
      }
      var detail = "after anchoring: vx=" + line.vx + " vy=" + line.vy + " w=" + line.w +
        "; ball dropped from y=" + startY + " rose back to y=" + highestY.toFixed(2) + " at highest";
      return { pass: cleared && highestY >= startY - 1, detail: detail };
    }
  );

  addTest(
    "A fast circle no longer tunnels through a smaller circle it's aimed straight at",
    "collideCircleCircle had no continuous collision detection: a same-step start/end sample (dist=10, then dist=6.67) can both read as 'not touching' (rsum=6) even though the straight path passes through dist=0 in between",
    function () {
      var scene = {
        bodies: [
          PhysicsEngine.createCircle(0, 300, 3, false),
          PhysicsEngine.createCircle(10, 300, 3, true),
        ],
        hinges: [],
      };
      scene.bodies[0].vx = 1000; // 1000/60 = 16.67px this step, well past the 4px gap between the two rims
      PhysicsEngine.step(scene, DT);
      var ball = scene.bodies[0];
      var bounced = ball.vx < 0 && ball.x < 10;
      var detail = "after 1 step: x=" + ball.x.toFixed(3) + ", vx=" + ball.vx.toFixed(3) + " (want vx<0 and x<10: bounced back, didn't pass through to x=16.67 with vx still 1000)";
      return { pass: bounced, detail: detail };
    }
  );

  addTest(
    "GPU compiler agrees with JS for the same tunneling case",
    "collideCircleCircle's continuous collision detection (GLSL port)",
    function () {
      var scene = {
        bodies: [
          PhysicsEngine.createCircle(0, 300, 3, false),
          PhysicsEngine.createCircle(10, 300, 3, true),
        ],
        hinges: [],
      };
      scene.bodies[0].vx = 1000;
      var jsScene = PhysicsEngine.cloneScene(scene);
      jsScene.bodies.forEach(PhysicsEngine.computeMass);
      PhysicsEngine.step(jsScene, DT);
      var traj = PhysicsGPU.runSceneOnGPU(scene, 1);
      var err = dist(jsScene.bodies[0].x, jsScene.bodies[0].y, traj[0][0].x, traj[0][0].y);
      var detail = "js x=" + jsScene.bodies[0].x.toFixed(4) + ", gpu x=" + traj[0][0].x.toFixed(4) + ", position error=" + err.toFixed(5) + "px";
      return { pass: err < 0.01, detail: detail };
    }
  );

  addTest(
    "CCD: sweeping a grazing circle-circle collision's starting position no longer jumps",
    "collideCircleCircle: which discrete step first noticed contact used to flip abruptly as starting X swept past ~442.35, producing a ~267px discontinuity in the resulting bounce (a real user-reported scene: a ball falling onto an anchored circle)",
    function () {
      function finalXAt(startX) {
        var scene = {
          bodies: [
            PhysicsEngine.createCircle(startX, 100, 20, false),
            PhysicsEngine.createCircle(500, 400, 40, true),
          ],
          hinges: [],
        };
        runJS(scene, 200);
        return scene.bodies[0].x;
      }
      // Exactly the 442.0-442.6 window of the original report: a wider sweep would
      // also hit RESTITUTION_THRESHOLD's own (unrelated, still-unfixed) discontinuity.
      var xs = [];
      for (var x = 442.0; x <= 442.6; x += 0.1) xs.push(Math.round(x * 10) / 10);
      var maxJump = 0, jumpAt = null;
      var prev = finalXAt(xs[0]);
      for (var i = 1; i < xs.length; i++) {
        var cur = finalXAt(xs[i]);
        var jump = Math.abs(cur - prev);
        if (jump > maxJump) { maxJump = jump; jumpAt = xs[i]; }
        prev = cur;
      }
      var detail = "max adjacent-sample (0.1px apart) change across x=442.0-442.6=" + maxJump.toFixed(2) +
        "px at x=" + jumpAt + " (want <20px, before this fix, x=442.3->442.4 alone jumped ~267px)";
      return { pass: maxJump < 20, detail: detail };
    }
  );

  // ---- 2. Line-line contact: a flat rod must land on both ends at once ----
  addTest(
    "A rod dropped flat onto flat ground bounces without starting to spin",
    "2-point contact for near-parallel lines",
    function () {
      var scene = {
        bodies: [
          PhysicsEngine.createLine(400, 600, 700, 0, true),
          PhysicsEngine.createLine(400, 550, 300, 0, false),
        ],
        hinges: [],
      };
      // Contacts are elastic so the rod keeps bouncing; it must land on both ends
      // at once, since a single off-center contact impulse is what spun rods.
      var maxAngle = 0, maxW = 0;
      for (var i = 0; i < 900; i++) {
        PhysicsEngine.step(scene, DT);
        maxAngle = Math.max(maxAngle, Math.abs(scene.bodies[1].angle));
        maxW = Math.max(maxW, Math.abs(scene.bodies[1].w));
      }
      var maxAngleDeg = maxAngle * 180 / Math.PI;
      var detail = "over 900 steps: max angle=" + maxAngleDeg.toFixed(3) + "deg, max angular vel=" + maxW.toFixed(4) + "rad/s";
      return { pass: maxAngleDeg < 2 && maxW < 0.1, detail: detail };
    }
  );

  // ---- 2b. Line-line contacts are swept: no sinking in, no passing through ----
  // A row's position at the run's own precision: a df row carries its lower word.
  function rowY(r) { return r.y + (r.yLo ? r.yLo[0] : 0); }
  function rowX(r) { return r.x + (r.xLo ? r.xLo[0] : 0); }
  // Signed distance of a body's center past a line body's center line (positive on the side its normal
  // points to), and how far along it.
  function lineSide(line, x, y) {
    var c = Math.cos(line.angle), s = Math.sin(line.angle), dx = x - line.x, dy = y - line.y;
    return { n: -s * dx + c * dy, t: c * dx + s * dy };
  }

  addTest(
    "A rod dropped onto a floor bounces back to the same height every time, as a ball does (JS, float32, double-float)",
    "line-line contact is swept to the first touch within the step, as the ball's is, so a falling rod is caught on the floor's surface rather than sunk into it and pushed out higher: 20 bounces stay at the drop height in JS and on the GPU",
    function () {
      function scene() {
        return { bodies: [PhysicsEngine.createLine(500, 600, 150, 0, false), PhysicsEngine.createLine(500, 750, 980, 0, true), PhysicsEngine.createCircle(150, 600, 30, false)], hinges: [], edgeMode: "infinite" };
      }
      // Heights of the local tops of body b's path above where it touches the floor.
      function apexes(rows, b, touchY) {
        var out = [];
        for (var i = 1; i + 1 < rows.length && out.length < 20; i++) {
          var y = rowY(rows[i][b]);
          if (y < rowY(rows[i - 1][b]) && y <= rowY(rows[i + 1][b])) out.push(touchY - y);
        }
        return out;
      }
      var STEPS = 1500, runs = { js: PhysicsEngine.runTrajectory(scene(), STEPS, DT), f32: PhysicsGPU.runSceneOnGPU(scene(), STEPS, "f32"), df: PhysicsGPU.runSceneOnGPU(scene(), STEPS, "df") };
      var detail = [], pass = true, js = null;
      Object.keys(runs).forEach(function (k) {
        var rod = apexes(runs[k], 0, 730), ball = apexes(runs[k], 2, 710);
        var lo = Math.min.apply(null, rod), hi = Math.max.apply(null, rod);
        var ok = rod.length === 20 && lo > 130 * 0.97 && hi < 130 * 1.03;
        if (k === "js") js = rod;
        else if (k === "df") ok = ok && rod.every(function (a, i) { return Math.abs(a - js[i]) < 1e-6; });
        pass = pass && ok;
        detail.push(k + ": 20 rod apexes " + lo.toFixed(2) + ".." + hi.toFixed(2) + "px (ball " + Math.min.apply(null, ball).toFixed(2) + ".." + Math.max.apply(null, ball).toFixed(2) + ")");
      });
      return { pass: pass, detail: "dropped 130px above the touch, want every apex within 3%; double-float within 1e-6px of JS. " + detail.join("; ") };
    }
  );

  addTest(
    "A rod at the speed cap, or spinning, never passes through a line (JS, float32, double-float)",
    "a capsule only overlaps another inside 20px, which a rod at the cap covers in under a step: the first touch is swept with the rod's turn as a chord, a fast second touch while touching is solved in the same step, and lines found crossed are pushed out the shorter way, so none of 300 random cap-speed drops ends past the floor",
    function () {
      function pair(tilt, y, vy, w, len, planet) {
        var rod = PhysicsEngine.createLine(400, y, len || 140, tilt, false);
        rod.vy = vy; rod.w = w;
        return { bodies: [PhysicsEngine.createLine(400, 600, 600, 0, true), rod], hinges: [], edgeMode: "infinite", mutualGravity: !!planet };
      }
      // Deepest the rod's center gets past the floor's center line while over it (negative: never).
      function deepest(scene, rows) {
        var floor = scene.bodies[0], worst = -Infinity;
        rows.forEach(function (row) {
          var sd = lineSide(floor, rowX(row[1]), rowY(row[1]));
          if (Math.abs(sd.t) < floor.length / 2) worst = Math.max(worst, sd.n);
        });
        return worst;
      }
      // JS: many starts, tilts and floor angles at the cap and with a fast spin.
      var seed = 12345;
      function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      function drop(minSpeed, maxSpeed, planet) {
        var floorTilt = (rnd() - 0.5) * 1.2, len = 20 + rnd() * 300, speed = minSpeed + rnd() * (maxSpeed - minSpeed);
        var floor = PhysicsEngine.createLine(0, 0, 200 + rnd() * 600, floorTilt, true);
        var nx = -Math.sin(floorTilt), ny = Math.cos(floorTilt), along = (rnd() - 0.5) * floor.length * 0.8, off = 60 + len / 2 + rnd() * 100;
        var rod = PhysicsEngine.createLine(Math.cos(floorTilt) * along - nx * off, Math.sin(floorTilt) * along - ny * off, len, rnd() * Math.PI, false);
        rod.vx = nx * speed; rod.vy = ny * speed; rod.w = (rnd() - 0.5) * 60;
        var sc = { bodies: [floor, rod], hinges: [], edgeMode: "infinite", mutualGravity: planet };
        return deepest(sc, PhysicsEngine.runTrajectory(sc, 90, DT));
      }
      var through = 0, TRIALS = 300;
      for (var i = 0; i < TRIALS; i++) if (drop(200, 2000, false) > 0) through++;
      // From 2000 to the cap, a short rod's first hit can spin it past 3 rad a step and carry its far end
      // over in the same step, so a few of these may end more than a thickness past.
      seed = 777;
      var planetThrough = 0, PLANET_TRIALS = 200;
      for (i = 0; i < PLANET_TRIALS; i++) if (drop(2000, PhysicsEngine.MAX_SPEED, true) > 20) planetThrough++;
      // The GPU runs the hard cases: a rod at the cap landing on one end, one spinning at 30 rad/s, and
      // two at the cap in Planet Mode.
      var cases = [pair(0.1, 300, PhysicsEngine.MAX_SPEED, 0), pair(0.4, 420, 600, 30), pair(0.4, 300, PhysicsEngine.MAX_SPEED, 30, 140, true), pair(0.05, 300, PhysicsEngine.MAX_SPEED, 0, 300, true)];
      var names = ["at the cap", "spinning", "at the cap in Planet Mode, spinning", "at the cap in Planet Mode, 300px"], detail = [], pass = through === 0 && planetThrough <= 2;
      cases.forEach(function (sc, ci) {
        var js = PhysicsEngine.runTrajectory(sc, 120, DT), f32 = PhysicsGPU.runSceneOnGPU(sc, 120, "f32"), df = PhysicsGPU.runSceneOnGPU(sc, 120, "df");
        var gap = 0;
        for (var s = 0; s < 120; s++) gap = Math.max(gap, Math.abs(rowX(df[s][1]) - js[s][1].x), Math.abs(rowY(df[s][1]) - js[s][1].y));
        var d = [deepest(sc, js), deepest(sc, f32), deepest(sc, df)];
        pass = pass && d.every(function (v) { return v < 0; }) && gap < 1e-6;
        detail.push(names[ci] + ": deepest past the line JS " + d[0].toFixed(1) + ", f32 " + d[1].toFixed(1) + ", df " + d[2].toFixed(1) + "px; df within " + gap.toExponential(1) + "px of JS");
      });
      return {
        pass: pass,
        detail: through + " of " + TRIALS + " random fast rods went through in JS; under Planet Mode at 2000-5000px/s " + planetThrough + " of " + PLANET_TRIALS +
          " ended more than 20px past (want at most 2); " + detail.join("; "),
      };
    }
  );

  // Reported from the map: a falling ball clipped by the spinning tip of a hinged pair of lines.
  function spinningTipScene() {
    var authored = ShareUrl.decode("#map/v:1.0,body:ci:95.5796:320.414:0:9.8768;ln:54.7817:-225.4363:-.1363:378.6051;ln:202.5307:-287.3698:-2.4916:100.2303;ci:-134.0107:-197.8589:0:115.8931,hnge:w:1:-22.2542:-215.8099:-77.6294:-.9304;1:2:187.79:-3.1432:-50.304:-3.5916;1:3:-192.6964:2.4718:-1.781:1.0547,xinp:0.x,yinp:1.ang,outp:0.y,edge:infi,step:115,frmw:1487,frmh:1080").scene;
    var scene = PhysicsCoords.toEngineJSON(authored, authored);
    scene.bodies.forEach(PhysicsEngine.computeMass);
    return scene;
  }

  addTest(
    "A spinning line's circle contacts sweep its turn, so a tip's hit makes no jump where it moves to the next step (JS, float32, double-float)",
    "reported as a 190px jump along an Inspect line: the circle sweep held the line's angle, so a tip turning at 290px/s was only found overlapping at a step's start",
    function () {
      var scene = spinningTipScene(), A = [-108.939, -227.971], B = [-102.722, -229.553], N = 400, STEPS = 115;
      function start(t) { return PhysicsGridCodegen.computeOffsetSceneNumeric(scene, A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t); }
      var ys = [], hit = 0, worst = 0;
      for (var k = 0; k < N; k++) {
        var s = start(k / (N - 1));
        for (var i = 0; i < STEPS; i++) PhysicsEngine.step(s, DT);
        ys.push(s.bodies[0].y);
        if (s.bodies[0].vx < -1000) hit++;
        if (k > 0) worst = Math.max(worst, Math.abs(ys[k] - ys[k - 1]));
      }
      var js = PhysicsEngine.runTrajectory(start(0.48), STEPS, DT);
      var f32 = maxTrajectoryError(js, PhysicsGPU.runSceneOnGPU(start(0.48), STEPS, "f32"), STEPS);
      var df = maxTrajectoryError(js, PhysicsGPU.runSceneOnGPU(start(0.48), STEPS, "df"), STEPS);
      return {
        pass: hit === N && worst < 3 && f32 < 0.5 && df < 1e-3,
        detail: hit + " of " + N + " starts hit by the tip, largest change between neighbors " + worst.toFixed(2) + "px (was 190px); through the hit float32 within " +
          f32.toExponential(1) + "px of JS, double-float " + df.toExponential(1) + "px",
      };
    }
  );

  addTest(
    "Two lines found crossed are pushed apart the shorter way, toward where each one mostly lies (JS, float32, double-float)",
    "crossed segments have no closest-point direction, so the push is out the shorter way toward the side each line mostly lies on: a rod whose end has dipped 15px past a floor's center line goes back up 15px plus a line's thickness, in either body order",
    function () {
      // The rod's lower end is 15px past the floor's center line; the rest of it is above.
      function scene(rodFirst) {
        var floor = PhysicsEngine.createLine(400, 600, 600, 0, true), rod = PhysicsEngine.createLine(400, 615 - 70 * Math.sin(0.5), 140, 0.5, false);
        return { bodies: rodFirst ? [rod, floor] : [floor, rod], hinges: [], edgeMode: "infinite" };
      }
      var results = [false, true].map(function (rodFirst) {
        var sc = scene(rodFirst), c = PhysicsEngine.collidePair(sc.bodies[0], sc.bodies[1], DT)[0];
        var up = rodFirst ? c.normal.y > 0.99 : c.normal.y < -0.99;
        return { up: up, pen: c.penetration, end: PhysicsEngine.runTrajectory(scene(rodFirst), 30, DT)[29][rodFirst ? 0 : 1].y };
      });
      var gpu = ["f32", "df"].map(function (precision) { return rowY(PhysicsGPU.runSceneOnGPU(scene(false), 30, precision)[29][1]); });
      var want = 15 + PhysicsEngine.LINE_THICKNESS;
      var pass = results.every(function (r) { return r.up && Math.abs(r.pen - want) < 1e-9 && r.end < 600; }) && gpu.every(function (y) { return y < 600; }) && Math.abs(gpu[1] - results[0].end) < 1e-6;
      return {
        pass: pass,
        detail: "floor first / rod first: pushed up " + results[0].up + " / " + results[1].up + " by " + results[0].pen.toFixed(2) + "px (want " + want + "); rod center 30 steps later at y=" +
          results[0].end.toFixed(2) + " / " + results[1].end.toFixed(2) + " (the floor's line is 600); on the GPU f32 " + gpu[0].toFixed(2) + ", df " + gpu[1].toFixed(2),
      };
    }
  );

  addTest(
    "A rod near a long floor is never pushed through it, tilted or flat (JS, float32, double-float)",
    "near-parallel lines are touching only where their ends are within a thickness, each end with the floor's normal and its own depth: a rod tilted a few hundredths of a radian 15px clear of a 2000px floor has no contact, one touching has two pushing it up, and random drops onto long floors never end past them",
    function () {
      var floor = PhysicsEngine.createLine(500, 750, 2000, 0, true), T = PhysicsEngine.LINE_THICKNESS;
      // Low ends 15px clear of the floor and 6.1px into it.
      var clear = PhysicsEngine.createLine(900, 732 - T, 140, -0.04, false), touch = PhysicsEngine.createLine(900, 754 - T, 140, -0.03, false);
      var cleared = !PhysicsEngine.collidePair(clear, floor, DT) && !PhysicsEngine.collidePair(floor, clear, DT);
      var cs = PhysicsEngine.collidePair(touch, floor, DT) || [];
      // Its low end is 6.1px in; the other, 4.2px higher, 1.9px.
      var depths = cs.map(function (c) { return c.penetration; }).sort(function (a, b) { return b - a; });
      var touched = cs.length === 2 && cs.every(function (c) { return c.normal.y > 0.99; }) && Math.abs(depths[0] - 6.1) < 0.05 && Math.abs(depths[1] - 1.9) < 0.05;
      // A tilted, turning rod dropped onto a 2090px floor.
      function scene() {
        var rod = PhysicsEngine.createLine(829.566, 476.095, 279.897, -0.7725, false);
        rod.w = 1.5618;
        return { bodies: [rod, PhysicsEngine.createLine(500, 750, 2090.51, 0, true)], hinges: [], edgeMode: "infinite" };
      }
      // Deepest body 0 gets past floor body 1's center line while over it (negative: never).
      function deepest(rows, fl) {
        var worst = -Infinity;
        rows.forEach(function (row) {
          var sd = lineSide(fl, rowX(row[0]), rowY(row[0]));
          if (Math.abs(sd.t) < fl.length / 2) worst = Math.max(worst, sd.n);
        });
        return worst;
      }
      var fl = scene().bodies[1], STEPS = 600;
      var js = PhysicsEngine.runTrajectory(scene(), STEPS, DT), f32 = PhysicsGPU.runSceneOnGPU(scene(), STEPS, "f32"), df = PhysicsGPU.runSceneOnGPU(scene(), STEPS, "df");
      var gap = 0;
      for (var s = 0; s < 300; s++) gap = Math.max(gap, Math.abs(rowX(df[s][0]) - js[s][0].x), Math.abs(rowY(df[s][0]) - js[s][0].y));
      var d = [deepest(js, fl), deepest(f32, fl), deepest(df, fl)];
      // Random rods dropped onto 600-2400px floors, flat and tilted, for 20s in JS and 10s in float32.
      var seed = 777;
      function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      function randomDrop() {
        var len = 600 + rnd() * 1800, tilt = (rnd() - 0.5) * 0.6, rodLen = 60 + rnd() * 240, h = 80 + rnd() * 300;
        var f = PhysicsEngine.createLine(500, 750, len, tilt, true);
        var rod = PhysicsEngine.createLine(500 + (rnd() - 0.5) * len * 0.5, 750 - h - rodLen / 2 - len / 4 * Math.abs(Math.sin(tilt)), rodLen, (rnd() - 0.5) * 3, false);
        rod.w = (rnd() - 0.5) * 8;
        return { bodies: [rod, f], hinges: [], edgeMode: "infinite" };
      }
      var jsThrough = 0, gpuThrough = 0, TRIALS = 150, GPU_TRIALS = 6;
      for (var i = 0; i < TRIALS; i++) {
        var sc = randomDrop();
        if (deepest(PhysicsEngine.runTrajectory(sc, 1200, DT), sc.bodies[1]) > 0) jsThrough++;
        if (i < GPU_TRIALS && deepest(PhysicsGPU.runSceneOnGPU(sc, 600, "f32"), sc.bodies[1]) > 0) gpuThrough++;
      }
      var pass = cleared && touched && d.every(function (v) { return v < 0; }) && gap < 1e-6 && jsThrough === 0 && gpuThrough === 0;
      return {
        pass: pass,
        detail: "15px clear: no contact " + cleared + "; touching: " + cs.length + " contacts, normal into the floor and 6.1 and 1.9px deep " + touched +
          "; the tilted drop over " + STEPS + " steps, deepest past the floor JS " + d[0].toFixed(1) + ", f32 " + d[1].toFixed(1) + ", df " + d[2].toFixed(1) +
          "px, df within " + gap.toExponential(1) + "px of JS over 300 steps; random drops through long floors: JS " + jsThrough + " of " + TRIALS + ", float32 " + gpuThrough + " of " + GPU_TRIALS,
      };
    }
  );

  // ---- 3. Hinge exclusion: double pendulum swings freely, joints don't drift (JS and GPU) ----
  function buildDoublePendulum() {
    return {
      bodies: [
        PhysicsEngine.createLine(475, 300, 150, 0, false),
        PhysicsEngine.createLine(625, 300, 150, 0, false),
      ],
      hinges: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -75, y: 0 } },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 75, y: 0 }, localAnchorB: { x: -75, y: 0 } },
      ],
    };
  }

  addTest(
    "Double pendulum: JS joints stay together over a long, chaotic run",
    "hinge-connected bodies excluded from normal collision",
    function () {
      var scene = buildDoublePendulum();
      var early = null, late = null;
      for (var i = 1; i <= 1200; i++) {
        PhysicsEngine.step(scene, DT);
        if (i === 100) early = { x: scene.bodies[1].x, y: scene.bodies[1].y };
        if (i === 1200) late = { x: scene.bodies[1].x, y: scene.bodies[1].y };
      }
      var gap0 = jointGap(scene.hinges[0], scene.bodies);
      var gap1 = jointGap(scene.hinges[1], scene.bodies);
      var moved = dist(early.x, early.y, late.x, late.y);
      var detail = "joint gaps=" + gap0.toFixed(4) + "px/" + gap1.toFixed(4) + "px, body1 moved " + moved.toFixed(1) + "px between step 100 and 1200";
      return { pass: gap0 < 1 && gap1 < 1 && moved > 15, detail: detail };
    }
  );

  addTest(
    "Double pendulum: GPU joints stay together over a long, chaotic run",
    "hinge-connected bodies excluded from normal collision (GLSL)",
    function () {
      var scene = buildDoublePendulum();
      var traj = PhysicsGPU.runSceneOnGPU(scene, 1200);
      var early = traj[99][1], late = traj[1199][1];
      var gap0 = jointGap(scene.hinges[0], traj[1199]);
      var gap1 = jointGap(scene.hinges[1], traj[1199]);
      var moved = dist(early.x, early.y, late.x, late.y);
      var detail = "joint gaps=" + gap0.toFixed(4) + "px/" + gap1.toFixed(4) + "px, body1 moved " + moved.toFixed(1) + "px between step 100 and 1200";
      return { pass: gap0 < 1 && gap1 < 1 && moved > 15, detail: detail };
    }
  );

  addTest(
    "A rod lying on a floor or on a free plank stays where it is and lies flat, whichever body comes first (JS, float32, double-float)",
    "near-parallel lines touch at each end of their overlap with the normal of the side that end lies on and its own depth, the two contacts are solved together, and their push turns the line whose end it is: at friction 0.3 a level 150px rod dropped 2px onto a 3000px floor rests without moving sideways in either body order, one resting on an end at a slight tilt levels out, a 600px rod dropped on a 200px line stays centered on it, and a rod resting 20px off center on a free 300px plank leaves the plank level in either order. A rod dropped 2px at a 0.01 tilt rocks on its ends, since friction does not slow spin, but does not drift and its ends slow down every 5 s",
    function () {
      function line(x, y, len, tilt, anchored) { return PhysicsEngine.createLine(x, y, len, tilt, anchored); }
      var T = PhysicsEngine.LINE_THICKNESS;
      function onFloor(len, tilt, lift, floorLen) {
        return function () { return [line(600, 600 - T - Math.sin(Math.abs(tilt)) * len / 2 - lift, len, tilt, false), line(600, 600, floorLen, 0, true)]; };
      }
      function onPlank() { return [line(620, 600 - 2 * T, 150, 0, false), line(600, 600 - T, 300, 0, false), line(600, 600, 2000, 0, true)]; }
      // Name, the bodies with the rod first, listed the other way round, settles flat (else rocks down).
      var cases = [["level, rod first", onFloor(150, 0, 2, 3000), false, true], ["level, floor first", onFloor(150, 0, 2, 3000), true, true],
        ["tilted 0.004 on its low end", onFloor(150, 0.004, 0, 3000), false, true], ["600px rod on a 200px line", onFloor(600, 0, 2, 200), false, true],
        ["on a plank, rod first", onPlank, false, true], ["on a plank, floor first", onPlank, true, true],
        ["dropped at a 0.01 tilt", onFloor(150, 0.01, 2, 3000), false, false]];
      var STEPS = 1800, GPU_STEPS = 600, pass = true, detail = [];
      cases.forEach(function (c) {
        function scene() {
          var bodies = c[1]();
          return { bodies: c[2] ? bodies.reverse() : bodies, hinges: [], springs: [], edgeMode: "infinite", friction: 0.3 };
        }
        var n = c[1]().length, ri = c[2] ? n - 1 : 0, x0 = c[1]()[0].x, js = PhysicsEngine.runTrajectory(scene(), STEPS, DT);
        var drift = 0, tilt = 0, yMin = Infinity, yMax = -Infinity, speeds = [];
        js.forEach(function (row, i) {
          var r = row[ri];
          drift = Math.max(drift, Math.abs(r.x - x0));
          if (i) {
            var w = Math.floor(i / 300), p = js[i - 1][ri];
            speeds[w] = Math.max(speeds[w] || 0, Math.hypot(r.x - p.x, r.y - p.y) / DT + Math.abs(r.angle - p.angle) / DT * 75);
          }
          if (i < STEPS - 300) return;
          for (var b = 0; b < n - 1; b++) tilt = Math.max(tilt, Math.abs(row[c[2] ? n - 1 - b : b].angle));
          yMin = Math.min(yMin, r.y); yMax = Math.max(yMax, r.y);
        });
        var gap = {};
        ["f32", "df"].forEach(function (precision) {
          var rows = PhysicsGPU.runSceneOnGPU(scene(), GPU_STEPS, precision);
          gap[precision] = 0;
          for (var s = 0; s < GPU_STEPS; s++) for (var b = 0; b < n; b++) gap[precision] = Math.max(gap[precision], Math.abs(rowX(rows[s][b]) - js[s][b].x), Math.abs(rowY(rows[s][b]) - js[s][b].y));
        });
        var slowing = speeds.every(function (v, w) { return !w || v < speeds[w - 1]; }) && speeds[speeds.length - 1] < speeds[0] / 2;
        pass = pass && drift < 0.05 && gap.df < 1e-6 && gap.f32 < 0.05 && (c[3] ? tilt < 1e-6 && yMax - yMin < 1e-3 : slowing);
        detail.push(c[0] + ": sideways " + drift.toExponential(1) + "px over 30 s, " + (c[3] ? "last 5 s tilt " + tilt.toExponential(1) + " rad and height range " + (yMax - yMin).toExponential(1) + "px" :
          "fastest end speed per 5 s " + speeds.map(function (v) { return v.toFixed(0); }).join("/") + "px/s") + "; f32 within " + gap.f32.toExponential(1) + "px and df " + gap.df.toExponential(1) + "px of JS over " + GPU_STEPS + " steps");
      });
      return { pass: pass, detail: "want under 0.05px sideways, flat and still at the end or slowing down: " + detail.join("; ") };
    }
  );

  addTest(
    "A fully fixed hinge listed first leaves the next hinge's GPU solve on its own anchors (float32 and double-float)",
    "generateStepOnceGLSL skips hinges whose two sides are both fixed and named the rest's HINGEn parameters by their place in what was left, so anchoring a pendulum's upper rod hung the lower rod from the world pin's numbers",
    function () {
      // The upper rod is anchored, so its world pin comes first with nothing left to move.
      function anchoredTop() {
        return {
          bodies: [PhysicsEngine.createLine(475, 300, 150, 0, true), PhysicsEngine.createLine(625, 300, 150, 0, false)],
          hinges: [
            { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -75, y: 0 } },
            { bodyA: 0, bodyB: 1, localAnchorA: { x: 75, y: 0 }, localAnchorB: { x: -75, y: 0 } },
          ],
          springs: [], frameWidth: 1200, frameHeight: 800, edgeMode: "infinite",
        };
      }
      function anchoredChain() {
        var s = anchoredTop();
        s.bodies.push(PhysicsEngine.createLine(775, 300, 150, 0, false));
        s.hinges.push({ bodyA: 1, bodyB: 2, localAnchorA: { x: 75, y: 0 }, localAnchorB: { x: -75, y: 0 } });
        s.edgeMode = "wrap";
        return s;
      }
      var js = PhysicsEngine.runTrajectory(anchoredTop(), 300, DT), chainJs = PhysicsEngine.runTrajectory(anchoredChain(), 60, DT);
      var swing = 0;
      js.forEach(function (row) { swing = Math.max(swing, dist(625, 300, row[1].x, row[1].y)); });
      var f32 = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(anchoredTop(), 60), 60, 2);
      var df = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(anchoredTop(), 300, "df"), 300, 2);
      var chain = worstTrajectoryGap(chainJs, PhysicsGPU.runSceneOnGPU(anchoredChain(), 60), 60, 3);
      // The Inspect tab's own program, at an offset point.
      var hover = anchoredTop();
      hover.xInput = { body: 0, property: "angle" };
      hover.yInput = { body: 1, property: "angle" };
      hover.output = { body: 1, property: "angle" };
      var hoverJs = PhysicsEngine.runTrajectory(PhysicsGridCodegen.computeOffsetSceneNumeric(hover, 0.3, -0.2), 60, DT);
      var inspect = worstTrajectoryGap(hoverJs, PhysicsGPU.runCompiledTrajectoryOnGPU(PhysicsGridCodegen.compileHoverTrajectoryGLSL(hover, 0.3, -0.2, 60), 60), 60, 2);
      return {
        pass: swing > 50 && f32 < 0.01 && df < 0.001 && chain < 0.01 && inspect < 0.01,
        detail: "lower rod swings up to " + swing.toFixed(1) + "px; worst gap from the JS engine: float32 " + f32.toExponential(2) +
          "px over 60 steps, double-float " + df.toExponential(2) + "px over 300, three-rod chain float32 " + chain.toExponential(2) +
          "px over 60, Inspect point float32 " + inspect.toExponential(2) + "px over 60",
      };
    }
  );

  // ---- 4. Generated GLSL must compile across a range of scene shapes ----
  addTest(
    "A hinged pendulum keeps its energy, in a chain too",
    "a hinge used to move its body for the whole step and only then pin it: the pin's torque landed a step late and the velocity solve threw away the radial speed the straight move had made, a built-in damping of about (2 pi)^2 / steps-per-period of the energy per swing (26% for this rod) that had a pendulum hanging dead still in 40 s at friction 0, on the GPU exactly as in JS. The hinge impulse is now sized before the move so the anchors meet after it (PhysicsEngine.shakeHinges), which leaves a bounded wobble of a couple of percent and no drift, and lands the joints closed without the projection",
    function () {
      var G = PhysicsEngine.GRAVITY;
      function rod() {
        return {
          bodies: [PhysicsEngine.createLine(133.4023, 189.2422, 140, 0, false)],
          hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 60.582, y: 188.5352 }, localAnchorB: { x: -72.8203, y: -0.707 } }],
          frameWidth: 1210, frameHeight: 944, edgeMode: "wrap",
        };
      }
      function energy(scene) {
        var e = 0;
        scene.bodies.forEach(function (b) { e += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy) + 0.5 * b.inertia * b.w * b.w - b.mass * G * b.y; });
        return e;
      }
      // Loss as a share of the energy above hanging at rest; the band over the run, and the worst joint gap.
      function audit(scene, steps, restY) {
        var e0 = energy(scene), eRest = 0;
        scene.bodies.forEach(function (b, i) { eRest -= b.mass * G * restY[i]; });
        var lo = 0, hi = 0, gap = 0;
        for (var i = 0; i < steps; i++) {
          PhysicsEngine.step(scene, DT);
          var loss = 100 * (e0 - energy(scene)) / (e0 - eRest);
          lo = Math.min(lo, loss); hi = Math.max(hi, loss);
          scene.hinges.forEach(function (h) { gap = Math.max(gap, jointGap(h, scene.bodies)); });
        }
        return { lo: lo, hi: hi, gap: gap };
      }
      var single = audit(rod(), 4800, [188.5352 + Math.hypot(72.8203, 0.707)]);
      var chain = audit(buildDoublePendulum(), 1200, [375, 525]);
      return {
        pass: single.lo > -3 && single.hi < 3 && single.gap < 1e-9 && chain.lo > -3 && chain.hi < 3 && chain.gap < 1e-9,
        detail: "rod released horizontal, 80 s: energy within " + single.lo.toFixed(2) + "% .. " + single.hi.toFixed(2) + "% of the swing's (it used to be gone), joint gap " +
          single.gap.toExponential(1) + "px; double pendulum, 20 s: " + chain.lo.toFixed(2) + "% .. " + chain.hi.toFixed(2) + "%, gap " + chain.gap.toExponential(1) + "px",
      };
    }
  );

  addTest(
    "Generated GLSL compiles for varied scene shapes",
    "missing #version/precision/fragColor; illegal global initializers",
    function () {
      var scenes = [
        {
          name: "3 bodies, all colliding, no hinges",
          scene: {
            bodies: [
              PhysicsEngine.createLine(400, 560, 700, 0, true),
              PhysicsEngine.createCircle(270, 150, 30, false),
              PhysicsEngine.createLine(530, 150, 140, 0.3, false),
            ],
            hinges: [],
          },
        },
        {
          name: "6 bodies (MAX_BODIES), mixed world + body hinges",
          scene: {
            bodies: [
              PhysicsEngine.createLine(400, 300, 150, 0, false),
              PhysicsEngine.createCircle(600, 300, 30, false),
              PhysicsEngine.createLine(400, 500, 100, 0, true),
              PhysicsEngine.createCircle(200, 200, 20, false),
              PhysicsEngine.createCircle(700, 500, 25, false),
              PhysicsEngine.createCircle(650, 300, 20, false),
            ],
            hinges: [
              { bodyA: null, bodyB: 0, localAnchorA: { x: 325, y: 300 }, localAnchorB: { x: -75, y: 0 } },
              { bodyA: 0, bodyB: 1, localAnchorA: { x: 75, y: 0 }, localAnchorB: { x: 0, y: 0 } },
              { bodyA: 1, bodyB: 5, localAnchorA: { x: 30, y: 0 }, localAnchorB: { x: -20, y: 0 } },
            ],
          },
        },
        {
          name: "3-body hinge chain, zero collision pairs",
          scene: {
            bodies: [
              PhysicsEngine.createCircle(400, 300, 20, false),
              PhysicsEngine.createCircle(450, 300, 20, false),
              PhysicsEngine.createCircle(500, 300, 20, false),
            ],
            hinges: [
              { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: 0, y: 0 } },
              { bodyA: 0, bodyB: 1, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 } },
              { bodyA: 1, bodyB: 2, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 } },
            ],
          },
        },
      ];
      var details = [];
      var pass = true;
      scenes.forEach(function (s) {
        try {
          var traj = PhysicsGPU.runSceneOnGPU(s.scene, 5);
          var ok = traj.length === 5 && traj[0].length === s.scene.bodies.length &&
            traj.every(function (row) { return row.every(function (b) { return isFinite(b.x) && isFinite(b.y) && isFinite(b.angle); }); });
          if (!ok) pass = false;
          details.push(s.name + ": " + (ok ? "ok" : "bad trajectory shape"));
        } catch (err) {
          pass = false;
          details.push(s.name + ": THREW " + (err.message || err));
        }
      });
      return { pass: pass, detail: details.join("; ") };
    }
  );

  // ---- 5. Off-by-one in trajectory step indexing ----
  addTest(
    "GPU trajectory row 0 is the state after exactly 1 step",
    "stepTarget off-by-one",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(100, 100, 20, false)],
        hinges: [],
      };
      var N = 5;
      var traj = PhysicsGPU.runSceneOnGPU(scene, N);
      var y = 100, vy = 0;
      var expected = [];
      for (var s = 0; s < N; s++) { vy += PhysicsEngine.GRAVITY * DT; y += vy * DT; expected.push(y); }
      var maxErr = 0, xDrift = 0;
      for (var i = 0; i < N; i++) {
        maxErr = Math.max(maxErr, Math.abs(traj[i][0].y - expected[i]));
        xDrift = Math.max(xDrift, Math.abs(traj[i][0].x - 100));
      }
      var detail = "trajectory length=" + traj.length + " (expected " + N + "), max y error vs hand-derived=" + maxErr.toFixed(5) + "px, x drift=" + xDrift.toFixed(5) + "px";
      return { pass: traj.length === N && maxErr < 0.02 && xDrift < 0.001, detail: detail };
    }
  );

  // ---- 6. JS and GPU must agree on ordinary (non-chaotic) physics ----
  addTest(
    "JS engine and GPU compiler agree step-by-step",
    "keeps physics-engine.js and the GLSL port in lockstep",
    function () {
      function buildScene() {
        return {
          bodies: [
            PhysicsEngine.createLine(400, 560, 700, 0, true),
            PhysicsEngine.createCircle(270, 150, 30, false),
            PhysicsEngine.createLine(530, 150, 140, 0.3, false),
          ],
          hinges: [],
        };
      }
      var jsScene = buildScene();
      var gpuScene = buildScene();
      var checkpoints = [1, 10, 40, 100];
      var maxSteps = checkpoints[checkpoints.length - 1];
      var traj = PhysicsGPU.runSceneOnGPU(gpuScene, maxSteps);

      var maxPosErr = 0, maxAngleErr = 0;
      var stepped = 0;
      checkpoints.forEach(function (target) {
        while (stepped < target) { PhysicsEngine.step(jsScene, DT); stepped++; }
        var row = traj[target - 1];
        for (var b = 0; b < jsScene.bodies.length; b++) {
          maxPosErr = Math.max(maxPosErr, Math.abs(jsScene.bodies[b].x - row[b].x), Math.abs(jsScene.bodies[b].y - row[b].y));
          maxAngleErr = Math.max(maxAngleErr, Math.abs(jsScene.bodies[b].angle - row[b].angle));
        }
      });
      var detail = "checked steps " + checkpoints.join(",") + " - max position error=" + maxPosErr.toFixed(4) + "px, max angle error=" + maxAngleErr.toFixed(5) + "rad";
      return { pass: maxPosErr < 0.2 && maxAngleErr < 0.01, detail: detail };
    }
  );

  // ---- 7. Heavy/large hinged body must not free-fall (degenerate 2x2 matrix) ----
  function buildHeavyHingedCircle() {
    return {
      bodies: [PhysicsEngine.createCircle(500, 300, 130, false)],
      hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 499, y: 299 }, localAnchorB: { x: -1, y: -1 } }],
    };
  }

  addTest(
    "Heavy circle hinged near its center holds (JS)",
    "solve2x2 absolute-epsilon-on-determinant bug",
    function () {
      var scene = buildHeavyHingedCircle();
      var startPoint = worldHingePointA(scene.hinges[0], scene.bodies);
      runJS(scene, 1500);
      var gap = jointGap(scene.hinges[0], scene.bodies);
      var detail = "hinge-point gap after 1500 steps=" + gap.toFixed(4) + "px (pivot=" + startPoint.x + "," + startPoint.y + ")";
      return { pass: gap < 2, detail: detail };
    }
  );

  addTest(
    "Heavy circle hinged near its center holds (GPU)",
    "solve2x2 absolute-epsilon-on-determinant bug (GLSL)",
    function () {
      var scene = buildHeavyHingedCircle();
      var traj = PhysicsGPU.runSceneOnGPU(scene, 1500);
      var gap = jointGap(scene.hinges[0], traj[1499]);
      var detail = "hinge-point gap after 1500 steps=" + gap.toFixed(4) + "px";
      return { pass: gap < 2, detail: detail };
    }
  );

  // ---- Milestone 2: physics-grid-codegen.js (per-pixel offset+cascade in GLSL) ----
  // Every scene reuses a scenario verified against PhysicsHingeGeometry directly.

  // Compiles the codegen's declaration lines into a one-sample debug shader and
  // reads back every body's (x, y, angle) at a fixed (worldX, worldY).
  function runGridCodegenAtPoint(scene, worldX, worldY) {
    var result = PhysicsGridCodegen.generateGridInitialStateGLSL(scene);
    var n = result.n;
    var outputs = [];
    for (var i = 0; i < n; i++) {
      outputs.push((i === 0 ? "  if" : "  else if") + " (idx == " + i + ") outVal = vec3(" +
        result.bodyState[i].x + ", " + result.bodyState[i].y + ", " + result.bodyState[i].angle + ");");
    }
    var fs = [
      "#version 300 es",
      "precision highp float;",
      "out vec4 fragColor;",
      "",
      PhysicsGPU.libraryGLSL("f32", PhysicsEngine.frictionRate(scene)),
      "",
      "void main() {",
      "  float worldX = " + PhysicsGPU.fnum(worldX) + ";",
      "  float worldY = " + PhysicsGPU.fnum(worldY) + ";",
      result.declarationLines.map(function (l) { return "  " + l; }).join("\n"),
      "  int idx = int(gl_FragCoord.x);",
      "  vec3 outVal = vec3(0.0);",
      outputs.join("\n"),
      "  fragColor = vec4(outVal, 1.0);",
      "}",
    ].join("\n");

    var canvas = new OffscreenCanvas(n, 1);
    var gl = canvas.getContext("webgl2");
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("EXT_color_buffer_float unavailable");
    var vs = PhysicsGPU.compileShader(gl, gl.VERTEX_SHADER, PhysicsGPU.VERTEX_SOURCE);
    var fsCompiled = PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, fs);
    var program = PhysicsGPU.linkProgram(gl, vs, fsCompiled);
    gl.useProgram(program);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    var posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, n, 1, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, n, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    var pixels = new Float32Array(n * 4);
    gl.readPixels(0, 0, n, 1, gl.RGBA, gl.FLOAT, pixels);

    var loseCtx = gl.getExtension("WEBGL_lose_context");
    if (loseCtx) loseCtx.loseContext();

    var bodies = [];
    for (var b = 0; b < n; b++) bodies.push({ x: pixels[b * 4], y: pixels[b * 4 + 1], angle: pixels[b * 4 + 2] });
    return bodies;
  }

  // Like runGridCodegenAtPoint but also runs the shared stepOnce loop `steps`
  // times first: fractal-grid.js's actual shader shape.
  function runGridSimulationAtPoint(scene, steps, worldX, worldY) {
    var initial = PhysicsGridCodegen.generateGridInitialStateGLSL(scene);
    var n = initial.n;
    var stepOnceSrc = PhysicsGPU.generateStepOnceGLSL(n, initial.consts, initial.pairs, initial.hingeAnchors, undefined, "f32",
      scene.mutualGravity, PhysicsEngine.collisionsEnabled(scene), initial.springs);
    var stepCall = "stepOnce(" + PhysicsGPU.stepOnceCallArgs(n, initial.hingeAnchors, "f32", initial.springs) + ");";
    var outputs = [];
    for (var i = 0; i < n; i++) {
      outputs.push((i === 0 ? "  if" : "  else if") + " (idx == " + i + ") outVal = vec3(body" + i + ".x, body" + i + ".y, body" + i + ".angle);");
    }
    var fs = [
      "#version 300 es", "precision highp float;", "out vec4 fragColor;", "",
      PhysicsGPU.libraryGLSL("f32", PhysicsEngine.frictionRate(scene)), "",
      stepOnceSrc, "",
      "void main() {",
      "  float worldX = " + PhysicsGPU.fnum(worldX) + ";",
      "  float worldY = " + PhysicsGPU.fnum(worldY) + ";",
      initial.declarationLines.map(function (l) { return "  " + l; }).join("\n"),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors).split("\n").join("\n  "),
      "  for (int i = 0; i < " + steps + "; i++) { " + stepCall + " }",
      "  int idx = int(gl_FragCoord.x);",
      "  vec3 outVal = vec3(0.0);",
      outputs.join("\n"),
      "  fragColor = vec4(outVal, 1.0);",
      "}",
    ].join("\n");

    var canvas = new OffscreenCanvas(n, 1);
    var gl = canvas.getContext("webgl2");
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("EXT_color_buffer_float unavailable");
    var vs = PhysicsGPU.compileShader(gl, gl.VERTEX_SHADER, PhysicsGPU.VERTEX_SOURCE);
    var fsCompiled = PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, fs);
    var program = PhysicsGPU.linkProgram(gl, vs, fsCompiled);
    gl.useProgram(program);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    var posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, n, 1, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, n, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    var pixels = new Float32Array(n * 4);
    gl.readPixels(0, 0, n, 1, gl.RGBA, gl.FLOAT, pixels);

    var loseCtx = gl.getExtension("WEBGL_lose_context");
    if (loseCtx) loseCtx.loseContext();

    var bodies = [];
    for (var b = 0; b < n; b++) bodies.push({ x: pixels[b * 4], y: pixels[b * 4 + 1], angle: pixels[b * 4 + 2] });
    return bodies;
  }

  addTest(
    "Grid codegen + step loop matches the JS reference (early steps)",
    "fractal-grid.js's shader shape: offset -> canonical Body structs -> stepOnce loop",
    function () {
      // Early steps only: a hinged body's ANGLE drifts out of phase between JS
      // (float64) and GPU (float32) long before its position does. The hinge
      // over a full run is checked by joint gap in the next test.
      var scene = {
        bodies: [PhysicsEngine.createCircle(500, 300, 50, false)],
        hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 502, y: 300 }, localAnchorB: { x: 2, y: 0 } }],
        xInput: { body: 0, property: "radius" },
        yInput: null,
        output: { body: 0, property: "angle" },
      };
      var STEPS = 5, WORLD_X = 20;
      var jsScene = PhysicsEngine.cloneScene(scene);
      // Hinge-preserving resize (radius 50->70 rescales the anchor 2->2.8, then
      // recenter on the pivot): otherwise the JS reference starts constraint-violating.
      jsScene.bodies[0].radius = 70;
      PhysicsEngine.computeMass(jsScene.bodies[0]);
      jsScene.bodies[0].x = 502 - 2.8;
      jsScene.bodies[0].y = 300;
      jsScene.hinges[0].localAnchorB.x = 2.8; // the rescaled anchor itself, not just the body position it implies
      for (var i = 0; i < STEPS; i++) PhysicsEngine.step(jsScene, PhysicsGPU.FIXED_DT);

      var gpuBodies = runGridSimulationAtPoint(scene, STEPS, WORLD_X, 0);
      var posErr = Math.max(Math.abs(gpuBodies[0].x - jsScene.bodies[0].x), Math.abs(gpuBodies[0].y - jsScene.bodies[0].y));
      var angleErr = Math.abs(gpuBodies[0].angle - jsScene.bodies[0].angle);
      var detail = "after " + STEPS + " steps: position error=" + posErr.toFixed(4) + "px, angle error=" + angleErr.toFixed(5) + "rad " +
        "(js angle=" + jsScene.bodies[0].angle.toFixed(4) + ", gpu angle=" + gpuBodies[0].angle.toFixed(4) + ")";
      return { pass: posErr < 0.01 && angleErr < 0.001, detail: detail };
    }
  );

  addTest(
    "Grid codegen + step loop: hinge stays satisfied over a full 500-step run",
    "fractal-grid.js's shader shape: self-consistency, not cross-implementation phase",
    function () {
      var hinge = { bodyA: null, bodyB: 0, localAnchorA: { x: 502, y: 300 }, localAnchorB: { x: 2, y: 0 } };
      var scene = {
        bodies: [PhysicsEngine.createCircle(500, 300, 50, false)],
        hinges: [hinge],
        xInput: { body: 0, property: "radius" },
        yInput: null,
        output: { body: 0, property: "angle" },
      };
      var STEPS = 500;
      var bodies = runGridSimulationAtPoint(scene, STEPS, 20, 0);
      // The anchor rescales with the resize (2 -> 2.8), so the gap check needs it too.
      var rescaledHinge = { bodyA: null, bodyB: 0, localAnchorA: hinge.localAnchorA, localAnchorB: { x: 2.8, y: 0 } };
      var gap = jointGap(rescaledHinge, bodies);
      var detail = "hinge gap after " + STEPS + " steps=" + gap.toFixed(3) + "px (final angle=" + bodies[0].angle.toFixed(2) + "rad, proving real motion occurred)";
      return { pass: gap < 1, detail: detail };
    }
  );

  addTest(
    "Grid codegen: numeric offset scene (instant JS preview) matches the GLSL path",
    "physics-grid-codegen.js computeOffsetSceneNumeric vs. generateGridInitialStateGLSL: a third independent path to the same answer",
    function () {
      // Same scenario as the "resize-link cascade" test: three routes to one answer.
      var scene = {
        bodies: [
          PhysicsEngine.createLine(500, 300, 200, 0, false),
          PhysicsEngine.createCircle(650, 300, 30, false),
        ],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } },
        ],
        xInput: { body: 0, property: "length" },
        yInput: null,
      };
      var result = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, 200, 0);
      var body0Ok = Math.abs(result.bodies[0].x - 600) < 1e-9 && Math.abs(result.bodies[0].y - 300) < 1e-9;
      var body1Ok = Math.abs(result.bodies[1].x - 850) < 1e-9 && Math.abs(result.bodies[1].y - 300) < 1e-9;
      var detail = "body0=" + result.bodies[0].x + "," + result.bodies[0].y + " (want 600,300); body1=" +
        result.bodies[1].x + "," + result.bodies[1].y + " (want 850,300)";
      return { pass: body0Ok && body1Ok, detail: detail };
    }
  );

  addTest(
    "Hover-replay compiler: logged trajectory matches the JS reference",
    "physics-grid-codegen.js compileHoverTrajectoryGLSL: the same offset math as the grid, but with per-step logging on",
    function () {
      // Same scenario as the plain grid codegen test, so any mismatch is the logging.
      var hinge0 = { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } };
      var hinge1 = { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } };
      var scene = {
        bodies: [
          PhysicsEngine.createLine(500, 300, 200, 0, false),
          PhysicsEngine.createCircle(650, 300, 30, false),
        ],
        hinges: [hinge0, hinge1],
        xInput: { body: 0, property: "length" },
        yInput: null,
        output: { body: 0, property: "angle" },
      };
      var N = 5;
      var compiled = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, 200, 0, N);
      var trajectory = PhysicsGPU.runCompiledTrajectoryOnGPU(compiled, N);

      // Length 200 -> 400 (worldX=200), recentered.
      var jsScene = PhysicsEngine.cloneScene(scene);
      jsScene.bodies[0].length = 400;
      PhysicsEngine.computeMass(jsScene.bodies[0]);
      jsScene.bodies[0].x = 600;
      jsScene.bodies[0].y = 300;
      jsScene.hinges[0].localAnchorB.x = -200;
      jsScene.hinges[1].localAnchorA.x = 200;
      jsScene.bodies[1].x = 850;
      jsScene.bodies[1].y = 300;

      var maxErr = 0;
      var perStepDetail = [];
      for (var s = 1; s <= N; s++) {
        PhysicsEngine.step(jsScene, DT);
        var row = trajectory[s - 1];
        var err = Math.max(
          Math.abs(row[0].x - jsScene.bodies[0].x), Math.abs(row[0].y - jsScene.bodies[0].y),
          Math.abs(row[1].x - jsScene.bodies[1].x), Math.abs(row[1].y - jsScene.bodies[1].y)
        );
        maxErr = Math.max(maxErr, err);
        perStepDetail.push("step" + s + "=" + err.toFixed(4));
      }
      var detail = "trajectory length=" + trajectory.length + " (want " + N + "), max position error across all " + N + " logged rows=" + maxErr.toFixed(4) + "px [" + perStepDetail.join(", ") + "]";
      return { pass: trajectory.length === N && maxErr < 0.01, detail: detail };
    }
  );

  addTest(
    "Grid codegen: resize-link cascade matches the editor exactly",
    "physics-grid-codegen.js port of applyBodyEditPreservingHinge",
    function () {
      var scene = {
        bodies: [
          PhysicsEngine.createLine(500, 300, 200, 0, false),
          PhysicsEngine.createCircle(650, 300, 30, false),
        ],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } },
        ],
        xInput: { body: 0, property: "length" },
        yInput: null,
      };
      // Same edit as the "Resizing a hinged body..." test; expect the same positions.
      var bodies = runGridCodegenAtPoint(scene, 200, 0);
      var body0Ok = Math.abs(bodies[0].x - 600) < 1e-3 && Math.abs(bodies[0].y - 300) < 1e-3;
      var body1Ok = Math.abs(bodies[1].x - 850) < 1e-3 && Math.abs(bodies[1].y - 300) < 1e-3;
      var detail = "body0=" + bodies[0].x.toFixed(3) + "," + bodies[0].y.toFixed(3) + " (want 600,300); body1=" +
        bodies[1].x.toFixed(3) + "," + bodies[1].y.toFixed(3) + " (want 850,300)";
      return { pass: body0Ok && body1Ok, detail: detail };
    }
  );

  addTest(
    "Grid codegen: rotation-link cascade keeps the pin fixed",
    "physics-grid-codegen.js port of applyBodyEditPreservingHinge (isResize=false)",
    function () {
      var hinge0 = { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } };
      var hinge1 = { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } };
      var scene = {
        bodies: [
          PhysicsEngine.createLine(500, 300, 200, 0, false),
          PhysicsEngine.createCircle(600, 300, 30, false),
        ],
        hinges: [hinge0, hinge1],
        xInput: { body: 0, property: "angle" },
        yInput: null,
      };
      // *360: angle-linked inputs are scaled by ANGLE_INPUT_SCALE (physics-grid-codegen.js).
      var bodies = runGridCodegenAtPoint(scene, (Math.PI / 2) * 360, 0);
      var gap0 = jointGap(hinge0, bodies);
      var gap1 = jointGap(hinge1, bodies);
      var angleOk = Math.abs(bodies[0].angle - Math.PI / 2) < 1e-3;
      var detail = "angle=" + bodies[0].angle.toFixed(4) + " (want " + (Math.PI / 2).toFixed(4) + "), pivot gap=" +
        gap0.toFixed(4) + "px, child-hinge gap=" + gap1.toFixed(4) + "px";
      return { pass: angleOk && gap0 < 1e-2 && gap1 < 1e-2, detail: detail };
    }
  );

  addTest(
    "Grid codegen: a child hinged to another body (not world) is recentered too, matching the JS reference",
    "physics-grid-codegen.js's applyResizeRotateTarget only ever recentered around a WORLD hinge, the exact same gap as applyBodyEditPreservingHinge: reported via this exact double-pendulum scene, whose yInput links the CHILD body's own angle",
    function () {
      var scene = {
        bodies: [
          { type: "line", x: 492, y: 330, angle: 0, isAnchored: false, length: 140, vx: 0, vy: 0, w: 0 },
          { type: "line", x: 632, y: 328, angle: 0, isAnchored: false, length: 140, vx: 0, vy: 0, w: 0 },
        ],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 427, y: 336 }, localAnchorB: { x: -65, y: 6 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 71, y: -7 }, localAnchorB: { x: -69, y: -5 } },
        ],
        xInput: { body: 0, property: "angle" },
        yInput: { body: 1, property: "angle" },
        output: { body: 1, property: "y" },
        frameWidth: 1198, frameHeight: 1128,
      };
      var worldX = 0.6, worldY = -0.4;
      var gpuBodies = runGridCodegenAtPoint(scene, worldX, worldY);
      var jsScene = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldX, worldY);
      var gpuGap = jointGap(scene.hinges[1], gpuBodies);
      var jsGap = jointGap(scene.hinges[1], jsScene.bodies);
      var posErr = dist(gpuBodies[1].x, gpuBodies[1].y, jsScene.bodies[1].x, jsScene.bodies[1].y);
      var detail = "gpu child-hinge gap=" + gpuGap.toFixed(5) + "px, js child-hinge gap=" + jsGap.toFixed(8) +
        "px, gpu-vs-js body1 position error=" + posErr.toFixed(5) + "px";
      return { pass: gpuGap < 1e-3 && jsGap < 1e-6 && posErr < 1e-3, detail: detail };
    }
  );

  addTest(
    "Grid codegen: Y-input is negated so 'up' in the grid means 'up' in the scene",
    "physics-grid-codegen.js Y-axis convention flip",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(500, 300, 50, false)],
        hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 500, y: 300 }, localAnchorB: { x: 0, y: 0 } }],
        xInput: null,
        yInput: { body: 0, property: "y" },
      };
      var bodies = runGridCodegenAtPoint(scene, 0, 50);
      var ok = Math.abs(bodies[0].x - 500) < 1e-3 && Math.abs(bodies[0].y - 250) < 1e-3;
      var detail = "at worldY=+50: body0=" + bodies[0].x.toFixed(3) + "," + bodies[0].y.toFixed(3) +
        " (want 500,250, moving 'up' in the grid should move the body up, i.e. smaller physics-y)";
      return { pass: ok, detail: detail };
    }
  );

  addTest(
    "Grid codegen: a static body's mass stays exactly zero when its size is linked",
    "physics-grid-codegen.js isAnchored guard on the ported mass formula",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(500, 300, 50, true)],
        hinges: [],
        xInput: { body: 0, property: "radius" },
        yInput: null,
      };
      var result = PhysicsGridCodegen.generateGridInitialStateGLSL(scene);
      var s = result.shapeState[0];
      var ok = s.invMass === "0.0" && s.invInertia === "0.0" && s.half !== "50.0";
      var detail = "half=" + s.half + " (changed, correct), invMass=" + s.invMass + ", invInertia=" + s.invInertia + " (want literal 0.0, left unrecomputed)";
      return { pass: ok, detail: detail };
    }
  );

  addTest(
    "Grid codegen: X and Y linked to the same property add",
    "physics-grid-codegen.js resolveOffsetTargets",
    function () {
      var targets = PhysicsGridCodegen.resolveOffsetTargets({ body: 0, property: "radius" }, { body: 0, property: "radius" });
      var ok = targets.length === 1 && targets[0].body === 0 && targets[0].property === "radius" && targets[0].expr === "worldX + worldY";
      return { pass: ok, detail: "resolved to: " + JSON.stringify(targets) };
    }
  );

  addTest(
    "Grid codegen: Invert Y Input flips the Y term in both spellings",
    "physics-grid-codegen.js resolveOffsetTargets invertY",
    function () {
      var x = { body: 0, property: "vx" }, y = { body: 0, property: "vy" };
      var plain = PhysicsGridCodegen.resolveOffsetTargets(x, y, undefined, false);
      var flipped = PhysicsGridCodegen.resolveOffsetTargets(x, y, undefined, true);
      var scene = { bodies: [{ type: "circle", x: 0, y: 0, angle: 0, radius: 20, vx: 10, vy: 10, w: 0 }], hinges: [], xInput: x, yInput: y };
      var a = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, 3, 5).bodies[0];
      scene.invertYInput = true;
      var b = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, 3, 5).bodies[0];
      var ok = plain[1].expr === "-worldY" && flipped[1].expr === "worldY" && a.vy === 5 && b.vy === 15 && a.vx === 13 && b.vx === 13;
      return { pass: ok, detail: plain[1].expr + " / " + flipped[1].expr + ", vy " + a.vy + " / " + b.vy };
    }
  );

  addTest(
    "Grid codegen: a position link and a shape link on the same body compose",
    "physics-grid-codegen.js resize-then-translate ordering",
    function () {
      // X resizes body0 (ratio 1.6), Y then translates it; recenter (absolute) runs
      // first, translate (+=) second. Hand-derived: (503,300)/(567,300).
      var hinge0 = { bodyA: null, bodyB: 0, localAnchorA: { x: 520, y: 300 }, localAnchorB: { x: 20, y: 0 } };
      var hinge1 = { bodyA: 0, bodyB: 1, localAnchorA: { x: 40, y: 0 }, localAnchorB: { x: 0, y: 0 } };
      var scene = {
        bodies: [
          PhysicsEngine.createCircle(500, 300, 50, false),
          PhysicsEngine.createCircle(540, 300, 10, false),
        ],
        hinges: [hinge0, hinge1],
        xInput: { body: 0, property: "radius" },
        yInput: { body: 0, property: "x" },
      };
      var bodies = runGridCodegenAtPoint(scene, 30, 15);
      var radius0 = 50 + 30; // no direct readback of shape state at a point; re-derived from the known input
      var pivotBody = { x: bodies[0].x, y: bodies[0].y, angle: bodies[0].angle };
      var rescaledAnchorB = { x: 20 * (radius0 / 50), y: 0 };
      var pin = PhysicsEngine.getHingeWorldPoint({ bodyB: 0, localAnchorB: rescaledAnchorB }, [pivotBody]);
      var pinOk = Math.abs(pin.x - 535) < 1e-3 && Math.abs(pin.y - 300) < 1e-3;
      var body0Ok = Math.abs(bodies[0].x - 503) < 1e-3 && Math.abs(bodies[0].y - 300) < 1e-3;
      var body1Ok = Math.abs(bodies[1].x - 567) < 1e-3 && Math.abs(bodies[1].y - 300) < 1e-3;
      var detail = "body0=" + bodies[0].x.toFixed(3) + "," + bodies[0].y.toFixed(3) + " (want 503,300); body1=" +
        bodies[1].x.toFixed(3) + "," + bodies[1].y.toFixed(3) + " (want 567,300); dragged pin=" +
        pin.x.toFixed(3) + "," + pin.y.toFixed(3) + " (want 535,300)";
      return { pass: pinOk && body0Ok && body1Ok, detail: detail };
    }
  );

  addTest(
    "A scene's frame takes the builder area's shape, its short side 1080",
    "PhysicsEngine.frameFor: the builder's frame is the shape of its canvas area on screen but not its size in pixels, so the same shape gives the same frame on any screen, and the shorter side is always FRAME_SHORT_SIDE",
    function () {
      var cases = [[1600, 900, 1920, 1080], [1190, 861, 1493, 1080], [2380, 1722, 1493, 1080], [800, 800, 1080, 1080], [412, 600, 1080, 1573], [206, 300, 1080, 1573]];
      var wrong = cases.filter(function (c) {
        var f = PhysicsEngine.frameFor(c[0], c[1]);
        return f.frameWidth !== c[2] || f.frameHeight !== c[3];
      });
      return {
        pass: wrong.length === 0 && PhysicsEngine.FRAME_SHORT_SIDE === 1080,
        detail: cases.map(function (c) { var f = PhysicsEngine.frameFor(c[0], c[1]); return c[0] + "x" + c[1] + " -> " + f.frameWidth + "x" + f.frameHeight; }).join("; ") +
          (wrong.length ? "; WRONG for " + wrong.length : ""),
      };
    }
  );

  // ---- Pac-Man frame wrapping (opt-in via scene.frameWidth/frameHeight) ----
  addTest(
    "Pac-Man wrap: a body crossing any edge reappears on the opposite side, velocity unchanged",
    "PhysicsEngine.step's frame-wrap: the whole point of this feature",
    function () {
      function run(edgeMode) {
        var scene = {
          bodies: [
            PhysicsEngine.createCircle(190, 100, 10, false), // -> right edge
            PhysicsEngine.createCircle(10, 100, 10, false),  // -> left edge
            PhysicsEngine.createCircle(100, 190, 10, false), // -> bottom edge
            PhysicsEngine.createCircle(100, 10, 10, false),  // -> top edge
          ],
          hinges: [],
          frameWidth: 200, frameHeight: 200, edgeMode: edgeMode,
        };
        scene.bodies[0].vx = 500;
        scene.bodies[1].vx = -500;
        scene.bodies[2].vy = 500;
        scene.bodies[3].vy = -500;
        for (var i = 0; i < 2; i++) PhysicsEngine.step(scene, DT);
        return scene;
      }
      // Reference: the same two steps with no edges. A wrap must shift exactly one
      // frame length on the crossed axis and change nothing else.
      var wrapped = run("wrap"), free = run("infinite");
      var checks = [
        { axis: "x", shift: -200, otherAxis: "y" },
        { axis: "x", shift: 200, otherAxis: "y" },
        { axis: "y", shift: -200, otherAxis: "x" },
        { axis: "y", shift: 200, otherAxis: "x" },
      ];
      var pass = true;
      var details = [];
      checks.forEach(function (c, idx) {
        var got = wrapped.bodies[idx], ref = free.bodies[idx];
        var want = ref[c.axis] + c.shift;
        var inRange = got[c.axis] >= 0 && got[c.axis] < 200;
        var ok = Math.abs(got[c.axis] - want) < 1e-6 && Math.abs(got[c.otherAxis] - ref[c.otherAxis]) < 1e-6 && inRange;
        if (!ok) pass = false;
        details.push("body" + idx + "." + c.axis + "=" + got[c.axis].toFixed(4) + " (want " + want.toFixed(4) + ")");
      });
      var velOk = wrapped.bodies.every(function (b, i) {
        return b.vx === free.bodies[i].vx && b.vy === free.bodies[i].vy;
      });
      return { pass: pass && velOk, detail: details.join("; ") + "; velocities unchanged=" + velOk };
    }
  );

  addTest(
    "Pac-Man wrap: a static body left outside the frame never moves",
    "PhysicsEngine.step's frame-wrap must skip static bodies (they don't fall, so they shouldn't warp either)",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(300, 100, 10, true)], // x=300 is outside a 200-wide frame
        hinges: [],
        frameWidth: 200, frameHeight: 200,
      };
      for (var i = 0; i < 30; i++) PhysicsEngine.step(scene, DT);
      var body = scene.bodies[0];
      var pass = body.x === 300 && body.y === 100;
      return { pass: pass, detail: "static body at x=" + body.x + ", y=" + body.y + " (want unchanged 300,100: static bodies are exempt from wrapping)" };
    }
  );

  addTest(
    "Pac-Man wrap: JS engine and GPU compiler agree, including across a wrap",
    "PhysicsGPU.generateStepOnceGLSL's frame-wrap port",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(190, 100, 10, false)],
        hinges: [],
        frameWidth: 200, frameHeight: 200,
      };
      scene.bodies[0].vx = 500;
      var STEPS = 2;

      var jsScene = PhysicsEngine.cloneScene(scene);
      for (var i = 0; i < STEPS; i++) PhysicsEngine.step(jsScene, DT);

      var trajectory = PhysicsGPU.runSceneOnGPU(scene, STEPS);
      var gpuBody = trajectory[STEPS - 1][0];
      var posErr = Math.max(Math.abs(gpuBody.x - jsScene.bodies[0].x), Math.abs(gpuBody.y - jsScene.bodies[0].y));
      var bothWrapped = jsScene.bodies[0].x < 190 && gpuBody.x < 190; // both should have wrapped back near 0, not kept climbing past 200
      var detail = "js x=" + jsScene.bodies[0].x.toFixed(4) + ", gpu x=" + gpuBody.x.toFixed(4) + " (both should be ~6.67, not ~206.67), error=" + posErr.toFixed(5) + "px";
      return { pass: posErr < 0.01 && bothWrapped, detail: detail };
    }
  );

  addTest(
    "Pac-Man wrap: a world-hinged body's PIN decides the wrap, not its own swinging center",
    "PhysicsEngine.step's wrap used to teleport a hinged body's center independently of its pin, tearing the joint (a real repro: a pendulum released horizontal, whose pin sits nowhere near an edge, spun wildly off-screen once its swinging center crossed x=0)",
    function () {
      // The reported scene: the center swings past x=0 while the pin (x=77) stays
      // well inside a 1198-wide frame.
      var scene = {
        bodies: [PhysicsEngine.createLine(336.15, 568, 511, 0, false)],
        hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 77, y: 568 }, localAnchorB: { x: -259.15, y: 0 } }],
        frameWidth: 1198, frameHeight: 1128,
      };
      var maxGap = 0, minCenterX = Infinity;
      for (var i = 0; i < 1000; i++) {
        PhysicsEngine.step(scene, DT);
        var b = scene.bodies[0], h = scene.hinges[0];
        minCenterX = Math.min(minCenterX, b.x);
        var rB = PhysicsEngine.rotateVec(h.localAnchorB, b.angle);
        var gap = Math.hypot(b.x + rB.x - h.localAnchorA.x, b.y + rB.y - h.localAnchorA.y);
        maxGap = Math.max(maxGap, gap);
      }
      var pinUntouched = scene.hinges[0].localAnchorA.x === 77 && scene.hinges[0].localAnchorA.y === 568;
      var centerActuallySwungOutOfFrame = minCenterX < 0; // proves this scenario really exercises the bug, not just a scene that never leaves the frame anyway
      var pass = maxGap < 0.01 && pinUntouched && centerActuallySwungOutOfFrame;
      var detail = "max joint gap over 1000 steps=" + maxGap.toExponential(2) + "px, min center x reached=" + minCenterX.toFixed(2) +
        " (negative = did swing outside the frame), pin untouched=" + pinUntouched + " (want true: it never needed to move)";
      return { pass: pass, detail: detail };
    }
  );

  addTest(
    "Pac-Man wrap: GPU compiler agrees with the JS reference for a world-hinged pendulum",
    "PhysicsGPU.generateStepOnceGLSL's port of the pin-decides-the-wrap rule, including the new inout HINGEn_A plumbing",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createLine(336.15, 568, 511, 0, false)],
        hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 77, y: 568 }, localAnchorB: { x: -259.15, y: 0 } }],
        frameWidth: 1198, frameHeight: 1128,
      };
      var STEPS = 200;
      var jsScene = PhysicsEngine.cloneScene(scene);
      for (var i = 0; i < STEPS; i++) PhysicsEngine.step(jsScene, PhysicsGPU.FIXED_DT);
      var trajectory = PhysicsGPU.runSceneOnGPU(scene, STEPS);
      var gpuBody = trajectory[STEPS - 1][0];
      var posErr = Math.max(Math.abs(gpuBody.x - jsScene.bodies[0].x), Math.abs(gpuBody.y - jsScene.bodies[0].y));
      var angleErr = Math.abs(gpuBody.angle - jsScene.bodies[0].angle);
      var detail = "after " + STEPS + " steps: js x=" + jsScene.bodies[0].x.toFixed(4) + ", gpu x=" + gpuBody.x.toFixed(4) +
        ", position error=" + posErr.toFixed(5) + "px, angle error=" + angleErr.toExponential(2) + "rad";
      return { pass: posErr < 0.01 && angleErr < 0.001, detail: detail };
    }
  );

  addTest(
    "Pac-Man wrap: a free root's wrap carries its hinge child; a pinned chain authored past an edge stays where it is",
    "PhysicsEngine.step's wrap for a body hinged to another body: it must never wrap on its own, only move as its assembly's wrap carries it along; an assembly pinned to the background never wraps",
    function () {
      function build(pinned) {
        var scene = {
          bodies: [PhysicsEngine.createLine(1050, 300, 200, 0, false), PhysicsEngine.createCircle(1150, 300, 20, false)],
          hinges: [{ bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } }],
          frameWidth: 1000, frameHeight: 800,
        };
        if (pinned) scene.hinges.unshift({ bodyA: null, bodyB: 0, localAnchorA: { x: 1050, y: 300 }, localAnchorB: { x: 0, y: 0 } });
        return scene;
      }
      var free = runJS(build(false), 1), pinned = runJS(build(true), 1);
      var freeWrapped = Math.abs(free.bodies[0].x - 50) < 0.01 && Math.abs(free.bodies[1].x - 150) < 0.01;
      var pinKept = pinned.hinges[0].localAnchorA.x === 1050 && Math.abs(pinned.bodies[1].x - 1150) < 0.01;
      var gaps = Math.max(worstJointGap(free), worstJointGap(pinned));
      var pass = freeWrapped && pinKept && gaps < 1e-6;
      var detail = "free: body0=" + free.bodies[0].x.toFixed(4) + " (want ~50), body1=" + free.bodies[1].x.toFixed(4) + " (want ~150, same -1000 delta); pinned: pin=" +
        pinned.hinges[0].localAnchorA.x + " (want 1050), body1=" + pinned.bodies[1].x.toFixed(4) + " (want ~1150); worst joint gap=" + gaps.toExponential(2) + "px";
      return { pass: pass, detail: detail };
    }
  );

  // ---- Stop-on-wrap: findWrapStopStep must be CONTINUOUS (it colors a fractal grid) ----

  function runWrapStopStepAtPoint(scene, worldX, worldY, steps) {
    var offset = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldX, worldY);
    var initialBody = { x: offset.bodies[0].x, y: offset.bodies[0].y, angle: offset.bodies[0].angle };
    offset.bodies.forEach(PhysicsEngine.computeMass);
    return PhysicsHingeGeometry.findWrapStopStep(PhysicsEngine.runTrajectory(offset, steps, DT), [0], 0, scene.frameWidth, scene.frameHeight, [initialBody], DT);
  }

  addTest(
    "findWrapStopStep: no longer jumps as starting position sweeps across a step boundary",
    "the OLD behavior (return the raw logged sample before the wrap) made the answer a function of WHICH DISCRETE STEP first noticed the crossing - an integer that changes by 1 exactly when a sweep crosses a step boundary, producing a real jump with zero collisions involved (confirmed on a lone free-falling circle: a clean jump of about one step's fall distance, at regular intervals matching it)",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(600, 1120, 20, false)],
        hinges: [], xInput: null, yInput: { body: 0, property: "y" },
        frameWidth: 1198, frameHeight: 1128,
      };
      var results = [];
      // worldY is negated for a y-property link, so [-2, 0] sweeps y from 1120 to
      // 1122: hand-verified to straddle several step boundaries.
      for (var y = -2.0; y <= 0; y += 0.1) results.push(runWrapStopStepAtPoint(scene, 0, y, 500));
      var steps = results.map(function (r) { return r.step; });
      var maxJump = 0;
      for (var i = 1; i < results.length; i++) maxJump = Math.max(maxJump, Math.abs(results[i].y - results[i - 1].y));
      var distinctSteps = steps.filter(function (v, i) { return steps.indexOf(v) === i; }).length;
      var detail = "swept 21 points 0.1px apart, spanning " + distinctSteps + " distinct step values (" + Math.min.apply(null, steps) + "-" + Math.max.apply(null, steps) +
        "); max adjacent-sample change in the interpolated y=" + maxJump.toFixed(4) + "px (want <1px, and >1 distinct step to prove this actually exercised a step-boundary crossing)";
      return { pass: maxJump < 1 && distinctSteps > 1, detail: detail };
    }
  );

  addTest(
    "findWrapStopStep: interpolated value matches hand-derived kinematics exactly",
    "sanity check on the actual formula, not just 'is it smooth', a circle coasting at constant speed has a closed-form answer: it stops with its center on the edge, at the instant distance / speed, independent of exactly which step notices",
    function () {
      // A lone body in Planet Mode feels no pull, and under the speed cap's knee keeps its speed.
      var speed = 3000;
      var scene = {
        bodies: [PhysicsEngine.createCircle(600, 50, 20, false)],
        hinges: [], xInput: null, yInput: { body: 0, property: "y" },
        frameWidth: 1198, frameHeight: 1128, mutualGravity: true,
      };
      scene.bodies[0].vy = speed;
      var result = runWrapStopStepAtPoint(scene, 0, 0, 500);
      var err = Math.abs(result.y - 1128);
      var steps = result.step + result.tFrac / DT, expectedSteps = (1128 - 50) / (speed * DT);
      var detail = "interpolated y=" + result.y.toFixed(4) + " (want the edge, 1128), error=" + err.toFixed(6) + "px; crossing at " + steps.toFixed(4) +
        " steps, hand-derived " + expectedSteps.toFixed(4);
      return { pass: err < 1e-6 && Math.abs(steps - expectedSteps) < 1e-6, detail: detail };
    }
  );

  addTest(
    "findWrapStopStep: a corner exit stops at whichever edge the center really reaches first",
    "reported from the map (Contours drew a staircase near a corner): when both edges were crossed in one step, the stop always took the x edge, so a ball that had already left by the bottom reported a Y past the frame, and the output jumped where the step boundaries fell",
    function () {
      var W = 1418, H = 1080;
      var ball = PhysicsEngine.createCircle(356, 766.93, 34.68, false);
      ball.vx = -407.4174; ball.vy = 1.5897;
      var base = { bodies: [ball], hinges: [], springs: [], frameWidth: W, frameHeight: H, edgeMode: "sticky", mutualGravity: false };
      var edges = {}, maxJump = 0, worstX = 0, worstY = H, prev = null;
      // Sweeps 12px of start (almost two steps of sideways travel) across the line between left and bottom exits.
      for (var dx = 0; dx <= 12; dx += 0.05) {
        var s = PhysicsEngine.cloneScene(base);
        s.bodies[0].x += dx;
        s.bodies.forEach(PhysicsEngine.computeMass);
        var initial = [{ x: s.bodies[0].x, y: s.bodies[0].y, angle: s.bodies[0].angle }];
        var stop = PhysicsHingeGeometry.findWrapStopStep(PhysicsEngine.runTrajectory(s, 200, DT), [0], 0, W, H, initial, DT);
        edges[Math.abs(stop.x) < 1e-6 ? "left" : Math.abs(stop.y - H) < 1e-6 ? "bottom" : "other"] = true;
        worstX = Math.min(worstX, stop.x);
        worstY = Math.max(worstY, stop.y);
        if (prev) maxJump = Math.max(maxJump, Math.hypot(stop.x - prev.x, stop.y - prev.y));
        prev = stop;
      }
      var detail = "exits seen: " + Object.keys(edges).join(", ") + "; furthest past the edges: x " + worstX.toFixed(6) + ", y " + worstY.toFixed(6) +
        " (frame " + W + " x " + H + "); largest change between starts 0.05px apart " + maxJump.toFixed(4) + "px";
      return { pass: edges.left && edges.bottom && !edges.other && worstX > -1e-6 && worstY < H + 1e-6 && maxJump < 0.5, detail: detail };
    }
  );

  addTest(
    "findWrapStopStep: GPU grid shader's inline wrap-stop agrees with the JS reference",
    "fractal-grid.js's step loop ports this same at-the-crossing interpolation into the per-pixel GLSL loop: from the last in-frame state to the step's own, with the wrap undone",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(600, 1120, 20, false)],
        hinges: [], xInput: null, yInput: { body: 0, property: "y" },
        frameWidth: 1198, frameHeight: 1128,
      };
      function runGpuStickyEdgesAtPoint(worldX, worldY) {
        var consts = scene.bodies.map(PhysicsGPU.bodyConst);
        var frame = { width: scene.frameWidth, height: scene.frameHeight };
        var stepOnceCall = "stepOnce(" + PhysicsGPU.stepOnceCallArgs(1, []) + ");";
        var fullW = PhysicsGPU.fnum(frame.width), fullH = PhysicsGPU.fnum(frame.height);
        var fs = [
          "#version 300 es", "precision highp float;", "out vec4 fragColor;", "",
          PhysicsGPU.libraryGLSL("f32", PhysicsEngine.frictionRate(scene)), "",
          PhysicsGPU.generateStepOnceGLSL(1, consts, [], [], frame), "",
          "void main() {",
          "  Body body0 = Body(" + PhysicsGPU.fnum(consts[0].x + worldX) + ", " + PhysicsGPU.fnum(consts[0].y + worldY) + ", " + PhysicsGPU.fnum(consts[0].angle) + ", 0.0, 0.0, 0.0);",
          "  float BODY0_INV_MASS = " + PhysicsGPU.fnum(consts[0].invMass) + ";",
          "  float BODY0_INV_INERTIA = " + PhysicsGPU.fnum(consts[0].invInertia) + ";",
          "  float BODY0_HALF = " + PhysicsGPU.fnum(PhysicsGPU.shapeHalf(consts, 0)) + ";",
          "  float frozenX = body0.x; float frozenY = body0.y; float frozenAngle = body0.angle;",
          "  bool wrapStopped = false;",
          "  for (int i = 0; i < 500; i++) {",
          "    if (wrapStopped) break;",
          "    " + stepOnceCall,
          "    if (g_wrapDx0 != 0.0 || g_wrapDy0 != 0.0) {",
          "      float frac = 2.0;",
          "      if (g_wrapDx0 != 0.0) frac = clamp(((g_wrapDx0 < 0.0 ? " + fullW + " : 0.0) - frozenX) / (body0.x - g_wrapDx0 - frozenX), 0.0, 1.0);",
          "      if (g_wrapDy0 != 0.0) frac = min(frac, clamp(((g_wrapDy0 < 0.0 ? " + fullH + " : 0.0) - frozenY) / (body0.y - g_wrapDy0 - frozenY), 0.0, 1.0));",
          "      body0.x = frozenX + frac * (body0.x - g_wrapDx0 - frozenX);",
          "      body0.y = frozenY + frac * (body0.y - g_wrapDy0 - frozenY);",
          "      body0.angle = frozenAngle + frac * (body0.angle - frozenAngle);",
          "      wrapStopped = true;",
          "    } else {",
          "      frozenX = body0.x; frozenY = body0.y; frozenAngle = body0.angle;",
          "    }",
          "  }",
          "  fragColor = vec4(body0.x, body0.y, body0.angle, 1.0);",
          "}",
        ].join("\n");
        var canvas = new OffscreenCanvas(1, 1);
        var gl = canvas.getContext("webgl2");
        gl.getExtension("EXT_color_buffer_float");
        var vs = PhysicsGPU.compileShader(gl, gl.VERTEX_SHADER, PhysicsGPU.VERTEX_SOURCE);
        var fsCompiled = PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, fs);
        var program = PhysicsGPU.linkProgram(gl, vs, fsCompiled);
        gl.useProgram(program);
        var buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
        var posLoc = gl.getAttribLocation(program, "a_position");
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
        var tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        var fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.viewport(0, 0, 1, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        var pixels = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixels);
        var loseCtx = gl.getExtension("WEBGL_lose_context");
        if (loseCtx) loseCtx.loseContext();
        return { x: pixels[0], y: pixels[1], angle: pixels[2] };
      }
      // Not computeOffsetSceneNumeric: that negates worldY for y links, which the
      // GLSL harness above doesn't. Both sides use plain base + worldY here.
      function runJsStickyEdgesAtPoint(worldX, worldY, steps) {
        var s = PhysicsEngine.cloneScene(scene);
        var initialBody = { x: s.bodies[0].x + worldX, y: s.bodies[0].y + worldY, angle: s.bodies[0].angle };
        s.bodies[0].x = initialBody.x; s.bodies[0].y = initialBody.y;
        s.bodies.forEach(PhysicsEngine.computeMass);
        return PhysicsHingeGeometry.findWrapStopStep(PhysicsEngine.runTrajectory(s, steps, DT), [0], 0, s.frameWidth, s.frameHeight, [initialBody], DT);
      }
      var maxErr = 0;
      var detail = [];
      [0, 1.5, 1.7, 1.8, 2.0].forEach(function (worldY) {
        var js = runJsStickyEdgesAtPoint(0, worldY, 500);
        var gpu = runGpuStickyEdgesAtPoint(0, worldY);
        var err = dist(js.x, js.y, gpu.x, gpu.y);
        maxErr = Math.max(maxErr, err);
        detail.push("worldY=" + worldY + ": js=" + js.y.toFixed(3) + " gpu=" + gpu.y.toFixed(3));
      });
      return { pass: maxErr < 0.01, detail: detail.join(", ") + " - max position error=" + maxErr.toFixed(5) + "px" };
    }
  );

  addTest(
    "CCD position sub-stepping: no sharp one-step jump in trajectory separation at the moment of first contact",
    "collideCircleCircle's CCD fixed the contact NORMAL/velocity at the exact sub-step instant but still integrated POSITION for the whole step at the post-bounce velocity from the pre-bounce point. Invisible for one isolated bounce, but this scene rides the anchored circle's curved surface under gravity for ~130 consecutive steps of contact - long enough that this one-time positional error used to compound into a DISCONTINUOUS jump (real user-reported scene, via #grid-view tracking body0.y with stickyEdges: a ball at (449,111) grazing a static anchored circle at (676,577)). Two starting points 0.01px apart (worldX 277.75/277.76) used to stay 0.01px apart through step 61, then jump to 14.69px apart at step 62 the instant CCD caught the contact - a ~1470x one-step blowup. This scene's sustained sliding contact is itself genuinely chaotic (confirmed separately: the eventual divergence between two close starting points shrinks smoothly, not to a floor, as the starting gap shrinks - sensitive dependence, not a bug) so gradual growth over many steps is expected and NOT what this test checks; it only checks that no single step still multiplies the separation by an outsized factor the way the old unconditional 'move the whole step at the post-bounce velocity' logic did",
    function () {
      function traceAt(worldX) {
        var scene = {
          bodies: [
            PhysicsEngine.createCircle(449 + worldX, 111, 30, false),
            PhysicsEngine.createCircle(676, 577, 30, true),
          ],
          hinges: [],
        };
        scene.bodies.forEach(PhysicsEngine.computeMass);
        var log = [];
        for (var i = 0; i < 70; i++) {
          PhysicsEngine.step(scene, DT);
          log.push({ x: scene.bodies[0].x, y: scene.bodies[0].y });
        }
        return log;
      }
      var a = traceAt(277.75), b = traceAt(277.76);
      var gaps = a.map(function (r, i) { return dist(r.x, r.y, b[i].x, b[i].y); });
      var maxRatio = 0, ratioAtStep = null;
      for (var i = 1; i < gaps.length; i++) {
        if (gaps[i - 1] < 1e-6) continue;
        var ratio = gaps[i] / gaps[i - 1];
        if (ratio > maxRatio) { maxRatio = ratio; ratioAtStep = i + 1; }
      }
      var detail = "worldX=277.75 vs 277.76 (0.01px apart), steps 1-70: max one-step separation-growth ratio=" +
        maxRatio.toFixed(2) + "x at step " + ratioAtStep + " (want <50x, before this fix, step 62 alone jumped 0.01px->14.69px, a ~1470x ratio)";
      return { pass: maxRatio < 50, detail: detail };
    }
  );

  addTest(
    "cloneScene preserves xInput/yInput/output/frameWidth/frameHeight",
    "PhysicsEngine.cloneScene silently dropped these, so a Play -> Reset cycle in physics-ui.js wiped every mapping and un-locked the wrap frame",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(100, 100, 10, false), PhysicsEngine.createCircle(200, 100, 10, false)],
        hinges: [],
        xInput: { body: 0, property: "x" },
        yInput: { body: 1, property: "y" },
        output: { body: 0, property: "angle" },
        frameWidth: 900, frameHeight: 600,
      };
      var clone = PhysicsEngine.cloneScene(scene);
      var pass = clone.xInput && clone.xInput.body === 0 && clone.xInput.property === "x" &&
        clone.yInput && clone.yInput.body === 1 && clone.yInput.property === "y" &&
        clone.output && clone.output.body === 0 && clone.output.property === "angle" &&
        clone.frameWidth === 900 && clone.frameHeight === 600;
      var detail = "xInput=" + JSON.stringify(clone.xInput) + ", yInput=" + JSON.stringify(clone.yInput) +
        ", output=" + JSON.stringify(clone.output) + ", frame=" + clone.frameWidth + "x" + clone.frameHeight;
      return { pass: pass, detail: detail };
    }
  );

  // ---- Settling a STARTING position into the frame (not the per-step wrap) ----
  // A typed coordinate or huge grid offset can land many frames away at once; uses mod().

  addTest(
    "frameWrapDelta: a non-anchored body's center wraps by any distance in one shot",
    "PhysicsHingeGeometry.frameWrapDelta: mod(), not a single frame-width subtract, is what makes an arbitrarily large starting offset safe",
    function () {
      var body = { x: 5190.5, y: -3050.25, isAnchored: false };
      var d = PhysicsHingeGeometry.frameWrapDelta(body, 200, 400);
      var cx = body.x + d.dx, cy = body.y + d.dy;
      var pass = Math.abs(cx - 190.5) < 1e-9 && Math.abs(cy - 149.75) < 1e-9 && cx >= 0 && cx < 200 && cy >= 0 && cy < 400;
      return { pass: pass, detail: "corrected=(" + cx + "," + cy + ") (want 190.5,149.75: both many frame-lengths from where they started)" };
    }
  );

  addTest(
    "frameWrapDelta: an anchored circle only wraps once its WHOLE shape clears the edge",
    "PhysicsHingeGeometry.frameWrapDelta's isAnchored branch: a merely-overhanging anchored body must not move",
    function () {
      var partiallyOut = { type: "circle", x: 195, y: 100, radius: 10, isAnchored: true }; // right edge at 205 > 200, but center (and most of the shape) is still inside
      var fullyOut = { type: "circle", x: 215, y: 100, radius: 10, isAnchored: true }; // left edge at 205 > 200 -> the whole circle has cleared it
      var d1 = PhysicsHingeGeometry.frameWrapDelta(partiallyOut, 200, 200);
      var d2 = PhysicsHingeGeometry.frameWrapDelta(fullyOut, 200, 200);
      var pass = d1.dx === 0 && d1.dy === 0 && d2.dx === -200 && d2.dy === 0;
      return { pass: pass, detail: "partially-out delta=(" + d1.dx + "," + d1.dy + ") (want 0,0 - left alone); fully-out delta=(" + d2.dx + "," + d2.dy + ") (want -200,0)" };
    }
  );

  addTest(
    "frameWrapDelta: an anchored line's bounding box accounts for its angle",
    "PhysicsHingeGeometry.frameHalfExtent's trig for a rotated line",
    function () {
      // length 40 at 45deg -> half-extent 14.142, so the left edge clears x=200.
      var line = { type: "line", x: 250, y: 100, length: 40, angle: Math.PI / 4, isAnchored: true };
      var d = PhysicsHingeGeometry.frameWrapDelta(line, 200, 200);
      var pass = d.dx === -200 && d.dy === 0;
      return { pass: pass, detail: "delta=(" + d.dx + "," + d.dy + ") (want -200,0)" };
    }
  );

  addTest(
    "normalizeAllBodiesIntoFrame never wraps a hinge CHILD directly, only cascades to it",
    "PhysicsHingeGeometry.isHingeChild, wrapping a child's own position independently of its parent tears the joint",
    function () {
      // body0: world-hinged, 5000 outside a 200-wide frame. body1: hinged to it,
      // also far outside, but rigidly so (must NOT be wrapped on its own).
      var scene = {
        bodies: [PhysicsEngine.createLine(5100, 300, 200, 0, false), PhysicsEngine.createCircle(5200, 300, 20, false)],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 5000, y: 300 }, localAnchorB: { x: -100, y: 0 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } },
        ],
        frameWidth: 200, frameHeight: 400,
      };
      PhysicsHingeGeometry.normalizeAllBodiesIntoFrame(scene);
      var rB = PhysicsEngine.rotateVec({ x: 100, y: 0 }, scene.bodies[0].angle);
      var jointWorld = { x: scene.bodies[0].x + rB.x, y: scene.bodies[0].y + rB.y };
      var gap = Math.hypot(jointWorld.x - scene.bodies[1].x, jointWorld.y - scene.bodies[1].y);
      var body0InRange = scene.bodies[0].x >= 0 && scene.bodies[0].x < 200;
      var pass = gap < 1e-9 && body0InRange && Math.abs(scene.bodies[0].x - 100) < 1e-9;
      var detail = "body0=" + scene.bodies[0].x.toFixed(3) + " (want 100, in range); body1=" + scene.bodies[1].x.toFixed(3) +
        " (want 200 - still outside [0,200), correctly, since it's rigidly attached there); joint gap=" + gap.toFixed(6) + "px";
      return { pass: pass, detail: detail };
    }
  );

  addTest(
    "Grid codegen: starting-state frame settling matches the JS reference (non-anchored and anchored)",
    "physics-grid-codegen.js's GLSL port of PhysicsHingeGeometry.frameWrapDelta inside generateGridInitialStateGLSL",
    function () {
      var nonAnchored = {
        bodies: [{ type: "circle", x: 100, y: 100, angle: 0, isAnchored: false, radius: 10, vx: 0, vy: 0, w: 0 }],
        hinges: [], xInput: { body: 0, property: "x" }, yInput: null, output: { body: 0, property: "x" },
        frameWidth: 200, frameHeight: 200,
      };
      var anchoredFullyOut = {
        bodies: [{ type: "circle", x: 100, y: 100, angle: 0, isAnchored: true, radius: 10, vx: 0, vy: 0, w: 0 }],
        hinges: [], xInput: { body: 0, property: "x" }, yInput: null, output: { body: 0, property: "x" },
        frameWidth: 200, frameHeight: 200,
      };
      var r1js = PhysicsGridCodegen.computeOffsetSceneNumeric(nonAnchored, 5000, 0);
      var r1gpu = PhysicsGPU.runCompiledTrajectoryOnGPU(PhysicsGridCodegen.compileHoverTrajectoryGLSL(nonAnchored, 5000, 0, 1), 1);
      var r2js = PhysicsGridCodegen.computeOffsetSceneNumeric(anchoredFullyOut, 130, 0);
      var r2gpu = PhysicsGPU.runCompiledTrajectoryOnGPU(PhysicsGridCodegen.compileHoverTrajectoryGLSL(anchoredFullyOut, 130, 0, 1), 1);
      var err1 = Math.abs(r1js.bodies[0].x - r1gpu[0][0].x);
      var err2 = Math.abs(r2js.bodies[0].x - r2gpu[0][0].x);
      var pass = err1 < 1e-4 && err2 < 1e-4 && Math.abs(r1js.bodies[0].x - 100) < 1e-9 && Math.abs(r2js.bodies[0].x - 30) < 1e-9;
      var detail = "non-anchored: js=" + r1js.bodies[0].x + ", gpu=" + r1gpu[0][0].x + " (want 100); anchored fully-out: js=" +
        r2js.bodies[0].x + ", gpu=" + r2gpu[0][0].x + " (want 30)";
      return { pass: pass, detail: detail };
    }
  );

  // ---- 8 & 9: hinge-preserving edits (physics-hinge-geometry.js) ----
  addTest(
      "Resizing a hinged body keeps its pin fixed and drags descendants",
      "applyBodyEditPreservingHinge (radius/length/rotation)",
      function () {
        var scene = {
          bodies: [
            PhysicsEngine.createLine(500, 300, 200, 0, false),
            PhysicsEngine.createCircle(650, 300, 30, false),
          ],
          hinges: [
            { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } },
            { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } },
          ],
        };
        PhysicsHingeGeometry.applyBodyEditPreservingHinge(scene, 0, true, function () {
          scene.bodies[0].length = 400;
          PhysicsEngine.computeMass(scene.bodies[0]);
        });
        var body0 = scene.bodies[0], body1 = scene.bodies[1];
        var pivot = worldHingePointA(scene.hinges[0], scene.bodies);
        var pivotOk = Math.abs(pivot.x - 400) < 1e-6 && Math.abs(pivot.y - 300) < 1e-6;
        var body0Ok = Math.abs(body0.x - 600) < 1e-6 && Math.abs(body0.y - 300) < 1e-6;
        var body1Ok = Math.abs(body1.x - 850) < 1e-6 && Math.abs(body1.y - 300) < 1e-6;
        var detail = "pivot=" + pivot.x.toFixed(3) + "," + pivot.y.toFixed(3) + " (want 400,300); body0=" +
          body0.x.toFixed(3) + "," + body0.y.toFixed(3) + " (want 600,300); body1=" +
          body1.x.toFixed(3) + "," + body1.y.toFixed(3) + " (want 850,300)";
        return { pass: pivotOk && body0Ok && body1Ok, detail: detail };
      }
    );

  addTest(
      "Directly moving a hinged body drags its pin and descendants along",
      "translateBodyPreservingHinges (Center X/Y edit + drag)",
      function () {
        var scene = {
          bodies: [
            PhysicsEngine.createCircle(500, 300, 50, false),
            PhysicsEngine.createCircle(600, 300, 20, false),
          ],
          hinges: [
            { bodyA: null, bodyB: 0, localAnchorA: { x: 503, y: 301 }, localAnchorB: { x: 3, y: 1 } },
            { bodyA: 0, bodyB: 1, localAnchorA: { x: 50, y: 0 }, localAnchorB: { x: 0, y: 0 } },
          ],
        };
        PhysicsHingeGeometry.translateBodyPreservingHinges(scene, 0, 40, -25);
        var body0 = scene.bodies[0], body1 = scene.bodies[1];
        var pinWorld = PhysicsEngine.getHingeWorldPoint(scene.hinges[0], scene.bodies);
        var pinOk = Math.abs(pinWorld.x - 543) < 1e-6 && Math.abs(pinWorld.y - 276) < 1e-6;
        var body0Ok = Math.abs(body0.x - 540) < 1e-6 && Math.abs(body0.y - 275) < 1e-6;
        var body1Ok = Math.abs(body1.x - 640) < 1e-6 && Math.abs(body1.y - 275) < 1e-6;
        var detail = "pin=" + pinWorld.x.toFixed(3) + "," + pinWorld.y.toFixed(3) + " (want 543,276); body0=" +
          body0.x.toFixed(3) + "," + body0.y.toFixed(3) + " (want 540,275); body1=" +
          body1.x.toFixed(3) + "," + body1.y.toFixed(3) + " (want 640,275)";
        return { pass: pinOk && body0Ok && body1Ok, detail: detail };
      }
    );

  // Rotation (isResize=false) is only reached via an angle-linked grid input.
  // Checks the invariant (pin fixed, cascade reaches descendants) via trusted primitives.
  addTest(
      "Rotating a world-hinged line keeps its pin fixed and drags its child",
      "applyBodyEditPreservingHinge (isResize=false, previously untested)",
      function () {
        var scene = {
          bodies: [
            PhysicsEngine.createLine(500, 300, 200, 0, false),
            PhysicsEngine.createCircle(600, 300, 30, false),
          ],
          hinges: [
            { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } },
            { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 0, y: 0 } },
          ],
        };
        var body1Before = { x: scene.bodies[1].x, y: scene.bodies[1].y };
        PhysicsHingeGeometry.applyBodyEditPreservingHinge(scene, 0, false, function () {
          scene.bodies[0].angle = Math.PI / 2;
        });
        var body0 = scene.bodies[0], body1 = scene.bodies[1];
        var angleOk = Math.abs(body0.angle - Math.PI / 2) < 1e-9;
        var gap0 = jointGap(scene.hinges[0], scene.bodies);
        var gap1 = jointGap(scene.hinges[1], scene.bodies);
        var body1Moved = dist(body1Before.x, body1Before.y, body1.x, body1.y);
        var detail = "angle=" + body0.angle.toFixed(4) + " (want " + (Math.PI / 2).toFixed(4) + "), pivot gap=" + gap0.toFixed(6) +
          "px, child-hinge gap=" + gap1.toFixed(6) + "px, child moved " + body1Moved.toFixed(2) + "px";
        return { pass: angleOk && gap0 < 1e-6 && gap1 < 1e-6 && body1Moved > 1, detail: detail };
      }
    );

  addTest(
      "Rotating a world-hinged circle keeps its pin fixed and drags its child",
      "applyBodyEditPreservingHinge (isResize=false, previously untested)",
      function () {
        var scene = {
          bodies: [
            PhysicsEngine.createCircle(500, 300, 50, false),
            PhysicsEngine.createLine(500, 340, 60, 0, false),
          ],
          hinges: [
            { bodyA: null, bodyB: 0, localAnchorA: { x: 520, y: 300 }, localAnchorB: { x: 20, y: 0 } },
            // localAnchorA (30,40) sits exactly on the radius-50 circle's rim.
            { bodyA: 0, bodyB: 1, localAnchorA: { x: -30, y: 40 }, localAnchorB: { x: -30, y: 0 } },
          ],
        };
        var body1Before = { x: scene.bodies[1].x, y: scene.bodies[1].y };
        PhysicsHingeGeometry.applyBodyEditPreservingHinge(scene, 0, false, function () {
          scene.bodies[0].angle = Math.PI / 2;
        });
        var body0 = scene.bodies[0], body1 = scene.bodies[1];
        var angleOk = Math.abs(body0.angle - Math.PI / 2) < 1e-9;
        var gap0 = jointGap(scene.hinges[0], scene.bodies);
        var gap1 = jointGap(scene.hinges[1], scene.bodies);
        var body1Moved = dist(body1Before.x, body1Before.y, body1.x, body1.y);
        var detail = "angle=" + body0.angle.toFixed(4) + " (want " + (Math.PI / 2).toFixed(4) + "), pivot gap=" + gap0.toFixed(6) +
          "px, child-hinge gap=" + gap1.toFixed(6) + "px, child moved " + body1Moved.toFixed(2) + "px";
        return { pass: angleOk && gap0 < 1e-6 && gap1 < 1e-6 && body1Moved > 1, detail: detail };
      }
    );

  addTest(
      "Rotating a body hinged to ANOTHER body (not world) keeps that hinge satisfied",
      "applyBodyEditPreservingHinge only ever recentered around a WORLD hinge; a body hinged to a non-world parent was mutated in place with no recenter at all, tearing the joint (reported via a double-pendulum scene whose yInput links the CHILD body's own angle)",
      function () {
        var scene = {
          bodies: [
            PhysicsEngine.createLine(500, 300, 200, 0, false),
            PhysicsEngine.createLine(675, 300, 150, 0, false),
            PhysicsEngine.createCircle(750, 300, 25, false),
          ],
          hinges: [
            { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } },
            { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: -75, y: 0 } },
            { bodyA: 1, bodyB: 2, localAnchorA: { x: 75, y: 0 }, localAnchorB: { x: 0, y: 0 } },
          ],
        };
        var body0Before = { x: scene.bodies[0].x, y: scene.bodies[0].y, angle: scene.bodies[0].angle };
        var body2Before = { x: scene.bodies[2].x, y: scene.bodies[2].y };
        PhysicsHingeGeometry.applyBodyEditPreservingHinge(scene, 1, false, function () {
          scene.bodies[1].angle = Math.PI / 2;
        });
        var angleOk = Math.abs(scene.bodies[1].angle - Math.PI / 2) < 1e-9;
        var body0Untouched = scene.bodies[0].x === body0Before.x && scene.bodies[0].y === body0Before.y &&
          scene.bodies[0].angle === body0Before.angle;
        var gapWorld = jointGap(scene.hinges[0], scene.bodies);
        var gapToParent = jointGap(scene.hinges[1], scene.bodies);
        var gapToChild = jointGap(scene.hinges[2], scene.bodies);
        var body2Moved = dist(body2Before.x, body2Before.y, scene.bodies[2].x, scene.bodies[2].y);
        var detail = "angle=" + scene.bodies[1].angle.toFixed(4) + " (want " + (Math.PI / 2).toFixed(4) +
          "), gap-to-world=" + gapWorld.toFixed(6) + "px, gap-to-parent=" + gapToParent.toFixed(6) +
          "px, gap-to-child=" + gapToChild.toFixed(6) + "px, parent untouched=" + body0Untouched +
          ", child moved " + body2Moved.toFixed(2) + "px";
        return {
          pass: angleOk && body0Untouched && gapWorld < 1e-6 && gapToParent < 1e-6 && gapToChild < 1e-6 && body2Moved > 1,
          detail: detail,
        };
      }
    );

  // Asymmetry: applyBodyEditPreservingHinge only cascades when the edited body
  // has its own hinge; translateBodyPreservingHinges always moves the whole assembly.
  addTest(
      "Resize vs. direct-move cascade asymmetry on a non-world-hinged parent",
      "applyBodyEditPreservingHinge vs. translateBodyPreservingHinges",
      function () {
        function buildScene() {
          return {
            bodies: [
              PhysicsEngine.createLine(500, 300, 100, 0, false),
              PhysicsEngine.createCircle(550, 300, 20, false),
            ],
            hinges: [{ bodyA: 0, bodyB: 1, localAnchorA: { x: 50, y: 0 }, localAnchorB: { x: 0, y: 0 } }],
          };
        }

        var resizeScene = buildScene();
        PhysicsHingeGeometry.applyBodyEditPreservingHinge(resizeScene, 0, true, function () {
          resizeScene.bodies[0].length = 200;
          PhysicsEngine.computeMass(resizeScene.bodies[0]);
        });
        var noCascade = resizeScene.bodies[0].length === 200 &&
          resizeScene.bodies[0].x === 500 && resizeScene.bodies[0].y === 300 &&
          resizeScene.bodies[1].x === 550 && resizeScene.bodies[1].y === 300;

        var moveScene = buildScene();
        PhysicsHingeGeometry.translateBodyPreservingHinges(moveScene, 0, 30, -15);
        var body0 = moveScene.bodies[0], body1 = moveScene.bodies[1];
        var cascadeOk = Math.abs(body0.x - 530) < 1e-9 && Math.abs(body0.y - 285) < 1e-9 &&
          Math.abs(body1.x - 580) < 1e-9 && Math.abs(body1.y - 285) < 1e-9;

        var detail = "resize (no world hinge): body1 stayed at " + resizeScene.bodies[1].x + "," + resizeScene.bodies[1].y +
          " (no cascade, correct); direct move: body0=" + body0.x + "," + body0.y + " body1=" + body1.x + "," + body1.y + " (both shift +30,-15, cascade, correct)";
        return { pass: noCascade && cascadeOk, detail: detail };
      }
    );

  // ---- Dragging a hinged body moves its whole assembly (translateBodyPreservingHinges) ----
  // Closed joints: a world-pinned vertical rod (pin at its top) and a horizontal rod off its bottom.
  function buildClosedDoublePendulum(dx, dy) {
    return {
      bodies: [
        PhysicsEngine.createLine(500 + dx, 370 + dy, 140, Math.PI / 2, false),
        PhysicsEngine.createLine(570 + dx, 440 + dy, 140, 0, false),
      ],
      hinges: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 500 + dx, y: 300 + dy }, localAnchorB: { x: -70, y: 0 } },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -70, y: 0 } },
      ],
      frameWidth: 1200, frameHeight: 900,
    };
  }

  // Two world-pinned rails; the rung is hinged to both (bodyB of two hinges).
  function buildLadder(dx, dy) {
    return {
      bodies: [
        PhysicsEngine.createLine(400 + dx, 400 + dy, 200, Math.PI / 2, false),
        PhysicsEngine.createLine(600 + dx, 400 + dy, 200, Math.PI / 2, false),
        PhysicsEngine.createLine(500 + dx, 500 + dy, 200, 0, false),
      ],
      hinges: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 400 + dx, y: 300 + dy }, localAnchorB: { x: -100, y: 0 } },
        { bodyA: null, bodyB: 1, localAnchorA: { x: 600 + dx, y: 300 + dy }, localAnchorB: { x: -100, y: 0 } },
        { bodyA: 0, bodyB: 2, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: -100, y: 0 } },
        { bodyA: 1, bodyB: 2, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: 100, y: 0 } },
      ],
      frameWidth: 1000, frameHeight: 800,
    };
  }

  // Largest body or world-pin distance between two scenes of the same shape.
  function sceneDistance(a, b) {
    var worst = 0;
    a.bodies.forEach(function (body, i) { worst = Math.max(worst, dist(body.x, body.y, b.bodies[i].x, b.bodies[i].y)); });
    a.hinges.forEach(function (h, i) {
      if (h.bodyA === null) worst = Math.max(worst, dist(h.localAnchorA.x, h.localAnchorA.y, b.hinges[i].localAnchorA.x, b.hinges[i].localAnchorA.y));
    });
    return worst;
  }

  function worstJointGap(scene) {
    return scene.hinges.reduce(function (worst, h) { return Math.max(worst, jointGap(h, scene.bodies)); }, 0);
  }

  // How far any body moves in the first step from rest: a torn joint snaps shut here.
  function firstStepJump(scene) {
    var s = PhysicsEngine.cloneScene(scene);
    s.bodies.forEach(PhysicsEngine.computeMass);
    var before = s.bodies.map(function (b) { return { x: b.x, y: b.y }; });
    PhysicsEngine.step(s, DT);
    return s.bodies.reduce(function (worst, b, i) { return Math.max(worst, dist(before[i].x, before[i].y, b.x, b.y)); }, 0);
  }

  addTest(
    "Dragging a double pendulum's lower rod moves the whole pendulum, so Play starts without a snap",
    "translateBodyPreservingHinges moved the dragged body and its descendants only: dragging the lower rod opened its joint to the upper one and Play snapped it shut",
    function () {
      var dragged = buildClosedDoublePendulum(0, 0);
      PhysicsHingeGeometry.translateBodyPreservingHinges(dragged, 1, 60, -40);
      var drawnThere = buildClosedDoublePendulum(60, -40);
      var gap = worstJointGap(dragged);
      var offFromDrawn = sceneDistance(dragged, drawnThere);
      var jump = firstStepJump(dragged);
      var a = runJS(PhysicsEngine.cloneScene(dragged), 60), b = runJS(PhysicsEngine.cloneScene(drawnThere), 60);
      var afterPlay = sceneDistance(a, b);
      // Dragged past the right edge: the editor's wrap moves the pendulum as one too.
      var wrapped = buildClosedDoublePendulum(0, 0);
      PhysicsHingeGeometry.translateBodyPreservingHinges(wrapped, 1, 750, 0);
      PhysicsHingeGeometry.normalizeAllBodiesIntoFrame(wrapped);
      var wrapGap = worstJointGap(wrapped), wrapOff = sceneDistance(wrapped, buildClosedDoublePendulum(750 - 1200, 0));
      // Springs stay elastic: a background end stays put, one between the rods rides along.
      var sprung = buildClosedDoublePendulum(0, 0);
      sprung.springs = [
        { bodyA: null, bodyB: 1, localAnchorA: { x: 800, y: 440 }, localAnchorB: { x: 0, y: 0 }, stiffness: 20000, restLength: 230 },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 70, y: 0 }, stiffness: 20000, restLength: 160 },
      ];
      PhysicsHingeGeometry.translateBodyPreservingHinges(sprung, 1, 60, -40);
      var springsOk = sprung.springs[0].localAnchorA.x === 800 && sprung.springs[0].localAnchorA.y === 440 &&
        sprung.springs[1].localAnchorA.x === 0 && sprung.springs[1].localAnchorB.x === 70;
      var detail = "after the drag: worst joint gap=" + gap.toExponential(2) + "px, distance from the same pendulum drawn there=" +
        offFromDrawn.toExponential(2) + "px; first step from rest moves a body " + jump.toFixed(3) + "px; after 60 steps the two differ by " +
        afterPlay.toExponential(2) + "px; dragged past the edge and wrapped: gap=" + wrapGap.toExponential(2) + "px, off by " + wrapOff.toExponential(2) +
        "px; springs' background end kept and body ends unchanged=" + springsOk;
      return { pass: gap < 1e-9 && offFromDrawn < 1e-9 && jump < 0.5 && afterPlay < 1e-9 && wrapGap < 1e-9 && wrapOff < 1e-9 && springsOk, detail: detail };
    }
  );

  addTest(
    "Dragging either rod of a chain moves a child's own background pin too",
    "translateBodyPreservingHinges shifted only the dragged body's own world pin: a child pinned to the background as well kept its pin behind and Play yanked the chain back",
    function () {
      // The lower rod hangs off the upper one and is also pinned to the background at its right end.
      function build() {
        var s = buildClosedDoublePendulum(0, 0);
        s.hinges.push({ bodyA: null, bodyB: 1, localAnchorA: { x: 640, y: 440 }, localAnchorB: { x: 70, y: 0 } });
        return s;
      }
      var parts = [], pass = true;
      [[0, 30, 20], [1, -50, 10]].forEach(function (drag) {
        var s = build();
        PhysicsHingeGeometry.translateBodyPreservingHinges(s, drag[0], drag[1], drag[2]);
        var want = build();
        want.bodies.forEach(function (b) { b.x += drag[1]; b.y += drag[2]; });
        want.hinges.forEach(function (h) { if (h.bodyA === null) h.localAnchorA = { x: h.localAnchorA.x + drag[1], y: h.localAnchorA.y + drag[2] }; });
        var gap = worstJointGap(s), off = sceneDistance(s, want), jump = firstStepJump(s);
        if (!(gap < 1e-9 && off < 1e-9 && jump < 0.5)) pass = false;
        parts.push("rod " + drag[0] + " dragged by (" + drag[1] + "," + drag[2] + "): gap=" + gap.toExponential(2) + "px, child's pin at (" +
          s.hinges[2].localAnchorA.x + "," + s.hinges[2].localAnchorA.y + "), off by " + off.toExponential(2) + "px, first step " + jump.toFixed(3) + "px");
      });
      return { pass: pass, detail: parts.join("; ") };
    }
  );

  addTest(
    "A rung hinged to two rails stays closed whichever body is dragged, and wraps with them as one",
    "a body hinged to two parents tore: a drag moved the rung alone or one rail with it, and each rail's own wrap moved the rung again",
    function () {
      var parts = [], pass = true;
      [0, 1, 2].forEach(function (index) {
        var s = buildLadder(0, 0);
        PhysicsHingeGeometry.translateBodyPreservingHinges(s, index, 35, -25);
        var gap = worstJointGap(s), off = sceneDistance(s, buildLadder(35, -25)), jump = firstStepJump(s);
        if (!(gap < 1e-9 && off < 1e-9 && jump < 0.5)) pass = false;
        parts.push("body " + index + ": gap=" + gap.toExponential(2) + "px, off " + off.toExponential(2) + "px, first step " + jump.toFixed(3) + "px");
      });
      // Both rails past the right edge: one wrap for the whole ladder, and a second settle changes nothing.
      var w = buildLadder(0, 0);
      PhysicsHingeGeometry.translateBodyPreservingHinges(w, 2, 650, 0);
      PhysicsHingeGeometry.normalizeAllBodiesIntoFrame(w);
      var once = sceneDistance(w, buildLadder(650 - 1000, 0)), wrapGap = worstJointGap(w);
      var again = PhysicsEngine.cloneScene(w);
      PhysicsHingeGeometry.normalizeAllBodiesIntoFrame(again);
      var settled = sceneDistance(again, w);
      if (!(once < 1e-9 && wrapGap < 1e-9 && settled === 0)) pass = false;
      parts.push("wrapped past the edge: off " + once.toExponential(2) + "px, gap " + wrapGap.toExponential(2) + "px, second settle moved it " + settled + "px");
      return { pass: pass, detail: parts.join("; ") };
    }
  );

  // ---- A hinge assembly at the frame's edges: one rule in the editor, the map and the engine ----
  function buildFreeLadder(dx, dy) {
    var s = buildLadder(dx, dy);
    s.hinges = s.hinges.filter(function (h) { return h.bodyA !== null; });
    return s;
  }

  // The editor's drop: the drag's move, then the settle its next render runs.
  function dropAt(scene, bodyIndex, dx, dy) {
    PhysicsHingeGeometry.translateBodyPreservingHinges(scene, bodyIndex, dx, dy);
    PhysicsHingeGeometry.normalizeAllBodiesIntoFrame(scene);
    return scene;
  }

  // Worst joint gap of a trajectory row, against the scene's own pins.
  function rowJointGap(scene, row) {
    var s = PhysicsEngine.cloneScene(scene);
    s.bodies.forEach(function (b, i) { b.x = row[i].x; b.y = row[i].y; b.angle = row[i].angle; });
    return worstJointGap(s);
  }

  function rowsApart(a, b) {
    return a.reduce(function (worst, body, i) { return Math.max(worst, dist(body.x, body.y, b[i].x, b[i].y)); }, 0);
  }

  function anyWrapFlag(row) {
    return row.some(function (b) { return b.wrapX || b.wrapY; });
  }

  addTest(
    "A ladder dropped across any edge, in any edge mode, plays from where it lands with its joints closed (JS and GPU)",
    "the editor settled a hinge assembly by its leader while the engine wrapped each root with its own subtree and left a child's own pin behind: a ladder dropped across an edge tore apart on the first step of Play",
    function () {
      var drops = { right: [450, 0], left: [-450, 0], bottom: [0, 350], top: [0, -450] };
      var parts = [], pass = true, worst = { gap1: 0, gap50: 0, jump: 0, parity: 0 };
      ["pinned", "free"].forEach(function (kind) {
        ["sticky", "wrap", "infinite"].forEach(function (mode) {
          Object.keys(drops).forEach(function (edge) {
            var s = kind === "pinned" ? buildLadder(0, 0) : buildFreeLadder(0, 0);
            s.edgeMode = mode;
            dropAt(s, 2, drops[edge][0], drops[edge][1]);
            var again = dropAt(PhysicsEngine.cloneScene(s), 2, 0, 0);
            var straddles = s.bodies.some(function (b) { return b.x < 0 || b.x > s.frameWidth || b.y < 0 || b.y > s.frameHeight; });
            var js = PhysicsEngine.runTrajectory(s, 50, DT), gpu = PhysicsGPU.runSceneOnGPU(s, 50);
            var gap1 = Math.max(rowJointGap(s, js[0]), rowJointGap(s, gpu[0]));
            var gap50 = Math.max(rowJointGap(s, js[49]), rowJointGap(s, gpu[49]));
            var jump = firstStepJump(s), parity = rowsApart(js[49], gpu[49]);
            var ok = straddles && sceneDistance(again, s) === 0 && gap1 < 1e-3 && gap50 < 0.02 && jump < 1 && parity < 0.05 && !anyWrapFlag(js[0]) && !anyWrapFlag(gpu[0]);
            worst.gap1 = Math.max(worst.gap1, gap1); worst.gap50 = Math.max(worst.gap50, gap50);
            worst.jump = Math.max(worst.jump, jump); worst.parity = Math.max(worst.parity, parity);
            if (!ok) { pass = false; parts.push(kind + " " + mode + " " + edge + ": straddles=" + straddles + ", gaps " + gap1.toExponential(1) + "/" + gap50.toExponential(1) + "px, first step " + jump.toFixed(3) + "px, gpu-js " + parity.toExponential(1) + "px, wrapped at step 1=" + (anyWrapFlag(js[0]) || anyWrapFlag(gpu[0]))); }
          });
        });
      });
      parts.unshift("24 drops (pinned and free, 3 edge modes, 4 edges): worst joint gap " + worst.gap1.toExponential(1) + "px at step 1, " + worst.gap50.toExponential(1) +
        "px at step 50; worst first step " + worst.jump.toFixed(3) + "px; GPU vs JS at step 50 " + worst.parity.toExponential(1) + "px");
      return { pass: pass, detail: parts.join("; ") };
    }
  );

  addTest(
    "A free ladder falling through an edge in Pac-Man Warp wraps as one, its leader carrying the flag (JS, float32, double-float)",
    "PhysicsEngine.step wrapped each root with its own hinge subtree: the two rails of a falling ladder crossed the edge on different steps and the rung was carried by both",
    function () {
      var s = buildFreeLadder(0, 300);
      s.edgeMode = "wrap";
      var STEPS = 90;
      var js = PhysicsEngine.runTrajectory(s, STEPS, DT), f32 = PhysicsGPU.runSceneOnGPU(s, STEPS, "f32"), df = PhysicsGPU.runSceneOnGPU(s, STEPS, "df");
      var worstGap = 0, wrapStep = -1, followerFlag = false, together = true;
      js.forEach(function (row, i) {
        worstGap = Math.max(worstGap, rowJointGap(s, row), rowJointGap(s, f32[i]), rowJointGap(s, df[i]));
        if (row[0].wrapY && wrapStep === -1) wrapStep = i;
        if (row[1].wrapX || row[1].wrapY || row[2].wrapX || row[2].wrapY) followerFlag = true;
        var prev = i ? js[i - 1] : s.bodies;
        var moved = row.map(function (b, k) { return b.y - prev[k].y; });
        if (Math.max.apply(null, moved) - Math.min.apply(null, moved) > 100) together = false;
      });
      var f32Off = rowsApart(js[STEPS - 1], f32[STEPS - 1]), dfOff = rowsApart(js[STEPS - 1], df[STEPS - 1]);
      var flagsAgree = js.every(function (row, i) { return row.every(function (b, k) { return b.wrapY === f32[i][k].wrapY && b.wrapY === df[i][k].wrapY; }); });
      var watched = PhysicsHingeGeometry.wrapWatchedBodyIndices(s).join(",");
      var sticky = PhysicsEngine.cloneScene(s);
      sticky.edgeMode = "sticky";
      var stop = PhysicsHingeGeometry.findWrapStopStep(PhysicsEngine.runTrajectory(sticky, STEPS, DT), PhysicsHingeGeometry.wrapWatchedBodyIndices(sticky), null, s.frameWidth, s.frameHeight, s.bodies, DT);
      var pass = wrapStep > 0 && !followerFlag && together && worstGap < 0.02 && f32Off < 0.05 && dfOff < 1e-6 && flagsAgree && watched === "0" && stop && stop.step === wrapStep;
      var detail = "leader wrapped at step " + (wrapStep + 1) + ", other members flagged=" + followerFlag + ", every body moved by the same wrap=" + together +
        "; worst joint gap " + worstGap.toExponential(1) + "px (JS, f32, df); at step " + STEPS + " f32 " + f32Off.toExponential(1) + "px and df " + dfOff.toExponential(1) +
        "px from JS; wrap flags agree=" + flagsAgree + "; watched for Sticky=[" + watched + "], Sticky stops after step " + (stop ? stop.step : "none");
      return { pass: pass, detail: detail };
    }
  );

  // samples/double_pendulum.json in engine coordinates: rods above a pin at the bottom.
  function buildSamplePendulum(dx, dy) {
    return {
      bodies: [PhysicsEngine.createLine(409 + dx, 288 + dy, 140, -1.5708, false), PhysicsEngine.createLine(480 + dx, 217 + dy, 140, 0, false)],
      hinges: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 408 + dx, y: 358 + dy }, localAnchorB: { x: -70, y: -1 } },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -71, y: -1 } },
      ],
      frameWidth: 1192, frameHeight: 819,
    };
  }

  addTest(
    "A pendulum dropped with its pin past an edge plays from there: no jump on the first step, no Sticky stop",
    "the editor settled a world-pinned pendulum by its rod's center and the engine wrapped it by its pin, so a drop with the pin just past an edge moved the whole pendulum a frame on the first step (Sticky stopped there)",
    function () {
      var parts = [], pass = true;
      // The sample's lower rod dragged until its pin is 19px below the frame, or its upper rod until the pin is 20px
      // past the left; a hanging pendulum dragged until its pin is 20px above. Part of each stays in the frame.
      [["pin below", buildSamplePendulum, 1, 0, 480], ["pin left", buildSamplePendulum, 0, -428, 0], ["pin above", buildClosedDoublePendulum, 1, 0, -320]].forEach(function (c) {
        ["sticky", "wrap"].forEach(function (mode) {
          var s = c[1](0, 0);
          s.edgeMode = mode;
          dropAt(s, c[2], c[3], c[4]);
          var kept = sceneDistance(s, c[1](c[3], c[4]));
          var pin = s.hinges[0].localAnchorA, pinOut = pin.x < 0 || pin.y < 0 || pin.y > s.frameHeight;
          var js = PhysicsEngine.runTrajectory(s, 20, DT), gpu = PhysicsGPU.runSceneOnGPU(s, 20);
          var jump = Math.max(rowsApart(s.bodies, js[0]), rowsApart(s.bodies, gpu[0]));
          var stop = PhysicsHingeGeometry.findWrapStopStep(js, PhysicsHingeGeometry.wrapWatchedBodyIndices(s), 1, s.frameWidth, s.frameHeight, s.bodies, DT);
          var gap = Math.max(rowJointGap(s, js[19]), rowJointGap(s, gpu[19]));
          var ok = kept < 1e-9 && pinOut && jump < 1 && !stop && !anyWrapFlag(js[0]) && !anyWrapFlag(gpu[0]) && gap < 0.01;
          if (!ok) pass = false;
          parts.push(c[0] + " (" + mode + "): kept where dropped=" + (kept < 1e-9) + ", pin outside=" + pinOut + ", first step " + jump.toFixed(3) +
            "px, Sticky stop=" + (stop ? "after step " + stop.step : "none") + ", gap at step 20 " + gap.toExponential(1) + "px");
        });
      });
      return { pass: pass, detail: parts.join("; ") };
    }
  );

  addTest(
    "Dragging a pinned pendulum toward an edge keeps the grabbed rod where it is put while any of it is in the frame",
    "the editor wrapped a hinge assembly as soon as its leader's center crossed an edge: dragging the lower rod left flipped the whole pendulum to the right side while the rod under the pointer was still inside the frame",
    function () {
      function drag(build, grabbed, stepX, stepY, count) {
        var s = build(0, 0), start = { x: s.bodies[grabbed].x, y: s.bodies[grabbed].y }, worst = 0, cameRoundAt = -1;
        for (var k = 1; k <= count; k++) {
          var want = { x: start.x + k * stepX, y: start.y + k * stepY };
          // Like pointermove: move the grabbed body to the pointer, then render's settle.
          dropAt(s, grabbed, want.x - s.bodies[grabbed].x, want.y - s.bodies[grabbed].y);
          var b = s.bodies[grabbed];
          if (want.x > 0 && want.x < s.frameWidth && want.y > 0 && want.y < s.frameHeight) worst = Math.max(worst, dist(b.x, b.y, want.x, want.y));
          else if (cameRoundAt === -1 && dist(b.x, b.y, want.x, want.y) > 1) cameRoundAt = k;
        }
        return { s: s, worst: worst, cameRoundAt: cameRoundAt };
      }
      var left = drag(buildSamplePendulum, 1, -20, 0, 40), down = drag(buildSamplePendulum, 1, 0, 20, 40);
      // Only once none of it is in the frame does it come round, its joints as drawn (the sample's second is 2px open).
      var drawn = worstJointGap(buildSamplePendulum(0, 0));
      var gaps = Math.max(Math.abs(worstJointGap(left.s) - drawn), Math.abs(worstJointGap(down.s) - drawn));
      var pass = left.worst < 1e-9 && down.worst < 1e-9 && left.cameRoundAt > 0 && down.cameRoundAt > 0 && gaps < 1e-9;
      var detail = "left: grabbed rod off the pointer by " + left.worst.toExponential(1) + "px while inside, came round at step " + left.cameRoundAt +
        "; down: " + down.worst.toExponential(1) + "px, came round at step " + down.cameRoundAt + "; joint gaps changed by " + gaps.toExponential(1) + "px";
      return { pass: pass, detail: detail };
    }
  );

  // ---- Double-float (df) precision path ----
  // Extended-precision failure is SILENT: a reassociating driver zeroes every
  // error term and the shader still runs. See physics-df.js and df-probe.html.

  // Runs a bespoke fragment shader over a `width` x 1 RGBA32F target and
  // returns the raw floats. Keep df tests SHORT: a df step is ~10x a float32
  // one, and tripping the GPU watchdog makes every later draw return zeros.
  // ONE context for the whole run: browsers cap live WebGL contexts and drop
  // the oldest silently (readPixels then returns zeros with no error).
  var sharedFloatContext = null;
  function floatContext() {
    if (sharedFloatContext && !sharedFloatContext.gl.isContextLost()) return sharedFloatContext;
    var canvas = new OffscreenCanvas(1, 1);
    var gl = canvas.getContext("webgl2");
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("EXT_color_buffer_float unavailable");
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    sharedFloatContext = { gl: gl, vs: PhysicsGPU.compileShader(gl, gl.VERTEX_SHADER, PhysicsGPU.VERTEX_SOURCE), quad: buf };
    return sharedFloatContext;
  }

  function runFloatShader(fragmentSource, width) {
    var ctx = floatContext(), gl = ctx.gl;
    var fs = PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    var program;
    try {
      program = PhysicsGPU.linkProgram(gl, ctx.vs, fs);
    } finally {
      gl.deleteShader(fs);
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, ctx.quad);
    var posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, 1, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, width, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    var pixels = new Float32Array(width * 4);
    gl.readPixels(0, 0, width, 1, gl.RGBA, gl.FLOAT, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    gl.deleteProgram(program);
    return pixels;
  }

  // Reads back a body's position as a RESIDUAL against `ref`, subtracted in the
  // shader: RGBA32F quantizes an absolute ~700 coordinate at ~6e-5, the error size.
  function gridResidualAtPoint(scene, steps, worldX, worldY, precision, bodyIndex, ref) {
    var B = PhysicsGridCodegen.backendFor(precision);
    var initial = PhysicsGridCodegen.generateGridInitialStateGLSL(scene, precision);
    var frame = PhysicsEngine.wrapsAtEdges(scene) ? { width: scene.frameWidth, height: scene.frameHeight } : undefined;
    var dv = PhysicsDF.isExtended(precision) ? "dbody" : "body";
    function residual(axis, value) {
      var v = dv + bodyIndex + "." + axis;
      return PhysicsDF.isExtended(precision)
        ? "dfToFloat(dfSub(" + v + ", " + PhysicsDF.num(value) + "))"
        : "(" + v + " - " + PhysicsGPU.fnum(Math.fround(value)) + ")";
    }
    var src = [
      "#version 300 es", "precision highp float;", "out vec4 fragColor;", "",
      // Speed cap and gravity mode are per-scene; forward them.
      PhysicsGPU.libraryGLSL(precision, PhysicsEngine.frictionRate(scene)), "",
      "const " + B.scalar + " worldX = " + B.lit(worldX) + ";",
      "const " + B.scalar + " worldY = " + B.lit(worldY) + ";", "",
      PhysicsGPU.generateStepOnceGLSL(initial.n, initial.consts, initial.pairs, initial.hingeAnchors, frame, precision, scene.mutualGravity, PhysicsEngine.collisionsEnabled(scene), initial.springs), "",
      "void main() {",
      "  " + initial.declarationLines.join("\n  "),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
      "  for (int i = 0; i < " + steps + "; i++) { stepOnce(" +
        PhysicsGPU.stepOnceCallArgs(initial.n, initial.hingeAnchors, precision, initial.springs) + "); }",
      "  fragColor = vec4(" + residual("x", ref.x) + ", " + residual("y", ref.y) + ", " +
        residual("angle", ref.angle) + ", 1.0);",
      "}",
    ].join("\n");
    var px = runFloatShader(src, 1);
    return { dx: px[0], dy: px[1], da: px[2], err: Math.hypot(px[0], px[1]) };
  }

  // Same measurement for a whole ROW: texel k simulates worldX = x0 + k*dx (df),
  // one shader compile and one context however many points.
  function gridResidualRow(scene, steps, x0, dx, count, worldY, bodyIndex, ref) {
    var B = PhysicsGridCodegen.backendFor("df");
    var initial = PhysicsGridCodegen.generateGridInitialStateGLSL(scene, "df");
    var frame = PhysicsEngine.wrapsAtEdges(scene) ? { width: scene.frameWidth, height: scene.frameHeight } : undefined;
    function residual(axis, value) {
      return "dfToFloat(dfSub(dbody" + bodyIndex + "." + axis + ", " + PhysicsDF.num(value) + "))";
    }
    var src = [
      "#version 300 es", "precision highp float;", "out vec4 fragColor;", "",
      PhysicsGPU.libraryGLSL("df", PhysicsEngine.frictionRate(scene)), "",
      PhysicsGPU.generateStepOnceGLSL(initial.n, initial.consts, initial.pairs, initial.hingeAnchors, frame, "df", scene.mutualGravity, PhysicsEngine.collisionsEnabled(scene), initial.springs), "",
      "void main() {",
      // k*dx may be float32; the ADD onto x0 is what needs df, as in the grid shader.
      "  vec2 worldX = dfAddFloat(" + B.lit(x0) + ", (gl_FragCoord.x - 0.5) * " + PhysicsGPU.fnum(dx) + ");",
      "  vec2 worldY = " + B.lit(worldY) + ";",
      "  " + initial.declarationLines.join("\n  "),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, "df").split("\n").join("\n  "),
      "  for (int i = 0; i < " + steps + "; i++) { stepOnce(" +
        PhysicsGPU.stepOnceCallArgs(initial.n, initial.hingeAnchors, "df", initial.springs) + "); }",
      "  fragColor = vec4(" + residual("x", ref.x) + ", " + residual("y", ref.y) + ", " +
        residual("angle", ref.angle) + ", 1.0);",
      "}",
    ].join("\n");
    var px = runFloatShader(src, count);
    var rows = [];
    for (var k = 0; k < count; k++) rows.push({ dx: px[k * 4], dy: px[k * 4 + 1], da: px[k * 4 + 2] });
    return rows;
  }

  // gridResidualAtPoint for every body at once: texel i is body i's position residual against refs[i].
  function gridResidualsAtPoint(scene, steps, worldX, worldY, precision, refs) {
    var B = PhysicsGridCodegen.backendFor(precision);
    var df = PhysicsDF.isExtended(precision);
    var initial = PhysicsGridCodegen.generateGridInitialStateGLSL(scene, precision);
    var frame = PhysicsEngine.wrapsAtEdges(scene) ? { width: scene.frameWidth, height: scene.frameHeight } : undefined;
    function residual(i, axis, value) {
      var v = (df ? "dbody" : "body") + i + "." + axis;
      return df ? "dfToFloat(dfSub(" + v + ", " + PhysicsDF.num(value) + "))" : "(" + v + " - " + PhysicsGPU.fnum(Math.fround(value)) + ")";
    }
    var src = [
      "#version 300 es", "precision highp float;", "out vec4 fragColor;", "",
      PhysicsGPU.libraryGLSL(precision, PhysicsEngine.frictionRate(scene)), "",
      "const " + B.scalar + " worldX = " + B.lit(worldX) + ";",
      "const " + B.scalar + " worldY = " + B.lit(worldY) + ";", "",
      PhysicsGPU.generateStepOnceGLSL(initial.n, initial.consts, initial.pairs, initial.hingeAnchors, frame, precision, scene.mutualGravity, PhysicsEngine.collisionsEnabled(scene), initial.springs), "",
      "void main() {",
      "  " + initial.declarationLines.join("\n  "),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
      "  for (int i = 0; i < " + steps + "; i++) { stepOnce(" +
        PhysicsGPU.stepOnceCallArgs(initial.n, initial.hingeAnchors, precision, initial.springs) + "); }",
      "  int idx = int(gl_FragCoord.x);",
      "  fragColor = vec4(0.0);",
      refs.map(function (ref, i) {
        return "  " + (i ? "else " : "") + "if (idx == " + i + ") fragColor = vec4(" + residual(i, "x", ref.x) + ", " + residual(i, "y", ref.y) + ", 0.0, 1.0);";
      }).join("\n"),
      "}",
    ].join("\n");
    var px = runFloatShader(src, refs.length);
    return refs.map(function (ref, i) { return Math.hypot(px[i * 4], px[i * 4 + 1]); });
  }

  addTest(
    "A map X/Y Input on a hinged body starts its whole assembly shifted, on the GPU (f32 and df) as in JS",
    "the codegen's Translate block moved the linked body, its descendants and its own pin: a position link on a pendulum's lower rod started every pixel with that joint open, and a ladder's rung was left behind",
    function () {
      var pendulum = buildClosedDoublePendulum(0, 0);
      pendulum.xInput = { body: 1, property: "x" };
      pendulum.yInput = { body: 1, property: "y" };
      var ladder = buildLadder(0, 0);
      ladder.xInput = { body: 2, property: "x" };
      ladder.yInput = null;
      var STEPS = 30, pass = true, parts = [];
      // World Y is up: worldY 40 moves the rod 40px up the screen. The ladder's 1030 settles back to +30.
      [["pendulum", pendulum, 60, 40, buildClosedDoublePendulum(60, -40)], ["ladder", ladder, 1030, 0, buildLadder(30, 0)]].forEach(function (c) {
        var start = PhysicsGridCodegen.computeOffsetSceneNumeric(c[1], c[2], c[3]);
        var startOff = sceneDistance(start, c[4]), gap = worstJointGap(start), jump = firstStepJump(start);
        var stepped = runJS(PhysicsEngine.cloneScene(start), STEPS);
        if (!(startOff < 1e-9 && gap < 1e-9 && jump < 0.5)) pass = false;
        var line = c[0] + ": js start off " + startOff.toExponential(1) + "px, gap " + gap.toExponential(1) + "px, first step " + jump.toFixed(3) + "px";
        ["f32", "df"].forEach(function (precision) {
          var at0 = Math.max.apply(null, gridResidualsAtPoint(c[1], 0, c[2], c[3], precision, start.bodies));
          var atN = Math.max.apply(null, gridResidualsAtPoint(c[1], STEPS, c[2], c[3], precision, stepped.bodies));
          var tol = precision === "df" ? [1e-6, 1e-5] : [1e-3, 2e-2];
          if (!(at0 < tol[0] && atN < tol[1])) pass = false;
          line += "; " + precision + " vs js: step 0 " + at0.toExponential(1) + "px, step " + STEPS + " " + atN.toExponential(1) + "px";
        });
        parts.push(line);
      });
      return { pass: pass, detail: parts.join(" | ") };
    }
  );

  addTest(
    "The map starts an assembly straddling an edge where the editor would drop it, on the GPU (f32 and df) as in JS",
    "the map's start state settled a hinge assembly by its leader's center while the engine wrapped a pinned one by its pin and each root on its own: pixels near an edge started torn or a frame away from where the editor puts the same drop",
    function () {
      function linked(scene, body, both) {
        scene.xInput = { body: body, property: "x" };
        scene.yInput = both ? { body: body, property: "y" } : null;
        return scene;
      }
      // [name, scene, worldX, worldY, the editor's drop of the same move]. World Y is up.
      var cases = [
        ["free ladder, leader inside", linked(buildFreeLadder(0, 0), 2), 450, 0, buildFreeLadder(450, 0)],
        ["free ladder, leader outside", linked(buildFreeLadder(0, 0), 2), -450, 0, buildFreeLadder(550, 0)],
        ["pinned ladder across the left edge", linked(buildLadder(0, 0), 2), -450, 0, buildLadder(-450, 0)],
        ["pinned ladder all past the right edge", linked(buildLadder(0, 0), 2), 1650, 0, buildLadder(-350, 0)],
        ["pendulum, pin below the frame", linked(buildSamplePendulum(0, 0), 1, true), 0, -480, buildSamplePendulum(0, 480)],
        // Out of sight off the top-left corner: comes round along x, where its leader's own shape is past.
        ["pendulum hidden off a corner", linked(buildSamplePendulum(0, 0), 1, true), -430, 330, buildSamplePendulum(762, -330)],
      ];
      var STEPS = 30, pass = true, parts = [];
      cases.forEach(function (c) {
        var start = PhysicsGridCodegen.computeOffsetSceneNumeric(c[1], c[2], c[3]);
        var dropped = PhysicsEngine.cloneScene(c[1]);
        dropAt(dropped, c[1].xInput.body, c[2], -c[3]);
        // The sample's own second joint is 2px open as drawn.
        var off = Math.max(sceneDistance(start, c[4]), sceneDistance(dropped, c[4])), gap = Math.abs(worstJointGap(start) - worstJointGap(c[4]));
        var jump = firstStepJump(start);
        var stepped = runJS(PhysicsEngine.cloneScene(start), STEPS);
        if (!(off < 1e-9 && gap < 1e-9 && jump < 1)) pass = false;
        var line = c[0] + ": js and editor off " + off.toExponential(1) + "px, gaps changed " + gap.toExponential(1) + "px, first step " + jump.toFixed(3) + "px";
        ["f32", "df"].forEach(function (precision) {
          var at0 = Math.max.apply(null, gridResidualsAtPoint(c[1], 0, c[2], c[3], precision, start.bodies));
          var atN = Math.max.apply(null, gridResidualsAtPoint(c[1], STEPS, c[2], c[3], precision, stepped.bodies));
          var tol = precision === "df" ? [1e-6, 1e-5] : [1e-3, 2e-2];
          if (!(at0 < tol[0] && atN < tol[1])) pass = false;
          line += "; " + precision + " vs js: step 0 " + at0.toExponential(1) + "px, step " + STEPS + " " + atN.toExponential(1) + "px";
        });
        parts.push(line);
      });
      return { pass: pass, detail: parts.join(" | ") };
    }
  );

  addTest(
    "A pinned pendulum sprung to a free ball never wraps: dropped with its pin past an edge, Play and the map start where it lands (JS, float32, double-float)",
    "a background pin did not tether a spring group: the editor left a pinned pendulum sprung to a ball where it was dropped while the engine wrapped the group by its pin and the map settled it by its leader, so Play jumped a frame on the first step and the map started a frame away; a ball thrown out of the frame carried the pinned pendulum and its pin a frame",
    function () {
      function sprung(dx, dy) {
        var s = buildSamplePendulum(dx, dy);
        s.bodies.push(PhysicsEngine.createCircle(700, 400, 20, false));
        s.springs = [{ bodyA: 1, bodyB: 2, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 20000, restLength: 250 }];
        s.xInput = { body: 1, property: "x" };
        s.yInput = { body: 1, property: "y" };
        return s;
      }
      var STEPS = 30, pass = true, parts = [];
      // Lower rod dragged down until the pin (500) or also the leader's center (570) is past the bottom; both rods stay in sight.
      [500, 570].forEach(function (dy) {
        var s = dropAt(sprung(0, 0), 1, 0, dy);
        var kept = sceneDistance(s, sprung(0, dy)), mapOff = sceneDistance(PhysicsGridCodegen.computeOffsetSceneNumeric(s, 0, 0), s);
        var pixel = sceneDistance(PhysicsGridCodegen.computeOffsetSceneNumeric(sprung(0, 0), 0, -dy), s);
        var line = "drop " + dy + "px down: kept=" + (kept < 1e-9) + ", map center pixel off " + mapOff.toExponential(1) + "px, map pixel of the same move off " + pixel.toExponential(1) + "px";
        var ok = kept < 1e-9 && mapOff < 1e-9 && pixel < 1e-9;
        ["sticky", "wrap"].forEach(function (mode) {
          var m = PhysicsEngine.cloneScene(s);
          m.edgeMode = mode;
          var js = PhysicsEngine.runTrajectory(m, STEPS, DT), f32 = PhysicsGPU.runSceneOnGPU(m, STEPS, "f32"), df = PhysicsGPU.runSceneOnGPU(m, STEPS, "df");
          var jump = Math.max(rowsApart(m.bodies, js[0]), rowsApart(m.bodies, f32[0]), rowsApart(m.bodies, df[0]));
          var flagged = js.concat(f32, df).some(anyWrapFlag);
          var stop = PhysicsHingeGeometry.findWrapStopStep(js, PhysicsHingeGeometry.wrapWatchedBodyIndices(m), 1, m.frameWidth, m.frameHeight, m.bodies, DT);
          var f32Off = rowsApart(js[STEPS - 1], f32[STEPS - 1]), dfOff = rowsApart(js[STEPS - 1], df[STEPS - 1]);
          // The trajectory readback is float32 in both spellings; the map check below compares df in full.
          if (!(jump < 5 && !flagged && !stop && f32Off < 0.05 && dfOff < 1e-3)) ok = false;
          line += "; " + mode + ": first step " + jump.toFixed(3) + "px, wrapped=" + flagged + ", Sticky stop=" + (stop ? "after step " + stop.step : "none") +
            ", at step " + STEPS + " f32 " + f32Off.toExponential(1) + "px and df " + dfOff.toExponential(1) + "px from JS";
        });
        ["f32", "df"].forEach(function (precision) {
          var stepped = runJS(PhysicsEngine.cloneScene(s), STEPS);
          var at0 = Math.max.apply(null, gridResidualsAtPoint(sprung(0, 0), 0, 0, -dy, precision, s.bodies));
          var atN = Math.max.apply(null, gridResidualsAtPoint(sprung(0, 0), STEPS, 0, -dy, precision, stepped.bodies));
          var tol = precision === "df" ? [1e-6, 1e-5] : [1e-3, 5e-2];
          if (!(at0 < tol[0] && atN < tol[1])) ok = false;
          line += "; map " + precision + " vs js: step 0 " + at0.toExponential(1) + "px, step " + STEPS + " " + atN.toExponential(1) + "px";
        });
        if (!ok) pass = false;
        parts.push(line);
      });
      // The ball, first in the scene so it would lead the group, thrown out through the right edge in Pac-Man Warp.
      var p = buildSamplePendulum(0, 0);
      var thrown = {
        bodies: [PhysicsEngine.createCircle(1100, 500, 20, false)].concat(p.bodies),
        hinges: [
          { bodyA: null, bodyB: 1, localAnchorA: { x: 408, y: 358 }, localAnchorB: { x: -70, y: -1 } },
          { bodyA: 1, bodyB: 2, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -71, y: -1 } },
        ],
        springs: [{ bodyA: 2, bodyB: 0, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 20000, restLength: 650 }],
        frameWidth: p.frameWidth, frameHeight: p.frameHeight, edgeMode: "wrap",
      };
      thrown.bodies[0].vx = 1500;
      var RUN = 40, js = PhysicsEngine.runTrajectory(thrown, RUN, DT), f32 = PhysicsGPU.runSceneOnGPU(thrown, RUN, "f32"), df = PhysicsGPU.runSceneOnGPU(thrown, RUN, "df");
      var out = js.some(function (row) { return row[0].x > thrown.frameWidth; }), flagged = js.concat(f32, df).some(anyWrapFlag);
      var pendulumJump = 0;
      js.forEach(function (row, i) { var prev = i ? js[i - 1] : thrown.bodies; pendulumJump = Math.max(pendulumJump, dist(row[1].x, row[1].y, prev[1].x, prev[1].y)); });
      var f32Off = rowsApart(js[RUN - 1], f32[RUN - 1]), dfOff = rowsApart(js[RUN - 1], df[RUN - 1]);
      if (!(out && !flagged && pendulumJump < 50 && f32Off < 0.05 && dfOff < 1e-3)) pass = false;
      parts.push("thrown ball: left the frame=" + out + ", wrapped=" + flagged + ", largest pendulum step " + pendulumJump.toFixed(1) + "px; at step " + RUN +
        " f32 " + f32Off.toExponential(1) + "px and df " + dfOff.toExponential(1) + "px from JS");
      return { pass: pass, detail: parts.join(" | ") };
    }
  );

  // Relative error of df's response to a starting nudge `dx` vs the float64
  // engine's: ~0 resolved it, ~1 never saw it (a float32 stage in the chain).
  function dfResponseError(scene, steps, x0, dx, worldY, bodyIndex) {
    var ref = cpuStateAt(scene, x0, worldY, steps, bodyIndex);
    var moved = cpuStateAt(scene, x0 + dx, worldY, steps, bodyIndex);
    var want = { x: moved.x - ref.x, y: moved.y - ref.y };
    var row = gridResidualRow(scene, steps, x0, dx, 2, worldY, bodyIndex, ref);
    var got = { x: row[1].dx - row[0].dx, y: row[1].dy - row[0].dy };
    var scale = Math.hypot(want.x, want.y);
    return {
      relErr: scale > 0 ? Math.hypot(got.x - want.x, got.y - want.y) / scale : NaN,
      want: scale,
      got: Math.hypot(got.x, got.y),
      offset: Math.hypot(row[0].dx, row[0].dy),
    };
  }

  // Ball dropped between two static walls.
  function buildDeepZoomScene() {
    return {
      bodies: [
        PhysicsEngine.createCircle(673.9, 46.1, 30, false),
        PhysicsEngine.createLine(323, 468, 300, 0.35, true),
        PhysicsEngine.createLine(903, 475, 300, -0.4, true),
      ],
      hinges: [],
      xInput: { body: 0, property: "x" },
      yInput: { body: 0, property: "y" },
      output: { body: 0, property: "y" },
      frameWidth: 1192, frameHeight: 819,
    };
  }

  function cpuStateAt(scene, worldX, worldY, steps, bodyIndex) {
    var s = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, worldX, worldY);
    for (var i = 0; i < steps; i++) PhysicsEngine.step(s, DT);
    return s.bodies[bodyIndex];
  }

  // ---- df.1 The compiler must not fold the compensation away ----
  addTest(
    "The shader compiler doesn't optimize double-float's error terms to zero",
    "ANGLE's Metal backend reassociates float math; (a+b)-a returns b, so every unveiled EFT yields 0.0",
    function () {
      // Operands must be opaque or the front end constant-folds in higher
      // precision: u_zeroF is a never-assigned uniform (0 by spec), dfv()'s own trick.
      var A = 1000000.0, B = 1e-7; // fl(A+B) == A exactly, so (A+B)-A must be 0
      var src = [
        "#version 300 es", "precision highp float;", "out vec4 fragColor;",
        PhysicsDF.UNIFORM_DECL,
        "uniform float u_zeroF;",
        "float dfv(float x) { return uintBitsToFloat(floatBitsToUint(x) ^ u_dfVeil); }",
        "void main() {",
        "  float a = " + PhysicsGPU.fnum(A) + " + u_zeroF;",
        "  float b = " + PhysicsGPU.fnum(B) + " + u_zeroF;",
        "  fragColor = vec4((a + b) - a, dfv(dfv(a + b) - a), 0.0, 1.0);",
        "}",
      ].join("\n");
      var px = runFloatShader(src, 1);
      var reassociates = px[0] !== 0;
      var veilHolds = px[1] === 0;
      return {
        // The bare result may go either way; only the veiled one must be right.
        pass: veilHolds,
        detail: "bare (a+b)-a = " + px[0] + (reassociates ? " (driver reassociates)" : " (driver is IEEE-conservative)") +
          "; veiled = " + px[1] + " (must be 0)",
      };
    }
  );

  // ---- df.2 The arithmetic itself ----
  addTest(
    "physics-df.js reaches ~15 decimal digits where float32 reaches ~7",
    "a df library whose low word is always 0 still compiles and runs, just without any of the extra precision",
    function () {
      PhysicsDF.usePrecision("df");
      var CENTER = 1234.5678901234, TINY = 3.7e-10;
      var cases = [
        { name: "dfAddFloat(center, 3.7e-10)", glsl: "dfAddFloat(" + PhysicsDF.num(CENTER) + ", " + PhysicsGPU.fnum(TINY) + ")", exact: CENTER + TINY },
        { name: "dfMul(2pi, 1e5)", glsl: "dfMul(DF_TWO_PI, vec2(100000.0, 0.0))", exact: 2 * Math.PI * 1e5 },
        { name: "dfDiv(1, 3)", glsl: "dfDiv(vec2(1.0, 0.0), vec2(3.0, 0.0))", exact: 1 / 3 },
        { name: "dfCos(1e4)", glsl: "dfCos(" + PhysicsDF.num(10000.000000001) + ")", exact: Math.cos(10000.000000001) },
        { name: "dfSin(-3218)", glsl: "dfSin(" + PhysicsDF.num(-3217.9876543) + ")", exact: Math.sin(-3217.9876543) },
        { name: "dfMod(1234.57, 800)", glsl: "dfMod(" + PhysicsDF.num(CENTER) + ", 800.0)", exact: CENTER % 800 },
      ];
      var lines = ["#version 300 es", "precision highp float;", PhysicsDF.UNIFORM_DECL, "out vec4 fragColor;", "",
        PhysicsDF.GLSL_LIBRARY, "", "void main() {", "  int i = int(gl_FragCoord.x);", "  vec2 v = vec2(0.0);"];
      cases.forEach(function (c, i) {
        lines.push("  " + (i === 0 ? "if" : "else if") + " (i == " + i + ") v = " + c.glsl + ";");
      });
      lines.push("  fragColor = vec4(v.x, v.y, 0.0, 1.0);", "}");
      var px = runFloatShader(lines.join("\n"), cases.length);
      var worst = 0, worstName = "";
      cases.forEach(function (c, i) {
        var got = px[i * 4] + px[i * 4 + 1];
        var rel = Math.abs(got - c.exact) / (Math.abs(c.exact) || 1);
        if (rel > worst) { worst = rel; worstName = c.name; }
      });
      // float32 alone is ~6e-8 relative; df's real figure is ~1e-15.
      return { pass: worst < 1e-12, detail: "worst relative error " + worst.toExponential(2) + " (" + worstName + "); float32 alone would be ~6e-8" };
    }
  );

  // ---- df.2b The same, for three and four words ----
  // float64 can't referee 72/96-bit values: BigInt fixed-point (FP_BITS) references, subtracted in-shader.
  var FP_BITS = 300;
  function fpShift() { return BigInt(FP_BITS); }
  function fpOne() { return BigInt(1) << fpShift(); }
  function fpFromDecimal(str) {
    var neg = str[0] === "-";
    if (neg) str = str.slice(1);
    var parts = str.split(".");
    var v = (BigInt(parts[0] + (parts[1] || "")) << fpShift()) / (BigInt(10) ** BigInt((parts[1] || "").length));
    return neg ? -v : v;
  }
  function fpMul(a, b) { return (a * b) >> fpShift(); }
  function fpDiv(a, b) { return (a << fpShift()) / b; }
  function fpSqrt(a) {
    var n = a << fpShift();
    var x = BigInt(1) << BigInt((n.toString(2).length + 1) >> 1);
    for (;;) { var y = (x + n / x) >> BigInt(1); if (y >= x) return x; x = y; }
  }
  function fpAbs(a) { return a < BigInt(0) ? -a : a; }
  var FP_PI = fpFromDecimal("3.14159265358979323846264338327950288419716939937510582097494459230781640628620899862803482534211706798");
  // sin/cos of a fixed-point angle: quarter-turn reduction, then Taylor to convergence.
  function fpSinCos(x) {
    var halfPi = FP_PI >> BigInt(1);
    var k = (x + (halfPi >> BigInt(1))) / halfPi;
    if ((x + (halfPi >> BigInt(1))) < BigInt(0) && (x + (halfPi >> BigInt(1))) % halfPi !== BigInt(0)) k -= BigInt(1);
    var r = x - k * halfPi, r2 = fpMul(r, r);
    var sn = BigInt(0), cs = BigInt(0), term = fpOne();
    for (var n = 0; n < 200 && term !== BigInt(0); n++) {
      if (n % 2 === 0) cs += (n % 4 === 0 ? term : -term);
      else sn += (n % 4 === 1 ? term : -term);
      term = fpMul(term, r) / BigInt(n + 1);
    }
    var q = Number(((k % BigInt(4)) + BigInt(4)) % BigInt(4));
    if (q === 0) return { sin: sn, cos: cs };
    if (q === 1) return { sin: cs, cos: -sn };
    if (q === 2) return { sin: -sn, cos: -cs };
    return { sin: -cs, cos: sn };
  }
  function fpToNumber(v) { return Number(v >> BigInt(FP_BITS - 60)) / Math.pow(2, 60); }

  addTest(
    "Triple- and quad-float arithmetic reach ~21 and ~28 digits",
    "past two words nothing about the arithmetic is hand-written, physics-df.js generates the add/mul/div/sqrt cascades and their constants, and the failure mode is the usual one for this file: a kernel that drops a carry, or a constant that only had a float64's 53 bits to begin with, still compiles and runs, and is simply a few words less precise than it claims",
    function () {
      if (!PhysicsDF.isSupported("qf")) return { pass: true, detail: "no BigInt in this browser: the multi-word precisions are unavailable here, so there is nothing to check" };
      var A = fpFromDecimal("1234.56789012345678901234567890123456789");
      var B = fpFromDecimal("0.00000000000000000000370000000001234567890123");
      var C = fpFromDecimal("3.1415926535897932384626433832795028841971");
      var D = fpFromDecimal("10000.0000000010000000001230000000045");
      var trig = fpSinCos(D);
      var report = [], ok = true;
      ["tf", "qf"].forEach(function (precision) {
        var N = PhysicsDF.usePrecision(precision);
        function lit(v) { return PhysicsDF.literal(PhysicsDF.rationalWords(v, fpOne(), N)); }
        var cases = [
          { name: "add", glsl: "dfAdd(" + lit(A) + ", " + lit(B) + ")", exact: A + B },
          { name: "sub", glsl: "dfSub(" + lit(A) + ", " + lit(C) + ")", exact: A - C },
          { name: "mul", glsl: "dfMul(" + lit(A) + ", " + lit(C) + ")", exact: fpMul(A, C) },
          { name: "sqr", glsl: "dfSqr(" + lit(A) + ")", exact: fpMul(A, A) },
          { name: "div", glsl: "dfDiv(" + lit(A) + ", " + lit(C) + ")", exact: fpDiv(A, C) },
          { name: "sqrt", glsl: "dfSqrt(" + lit(A) + ")", exact: fpSqrt(A) },
          { name: "mulFloat", glsl: "dfMulFloat(" + lit(C) + ", 1234.5)", exact: fpMul(C, fpFromDecimal("1234.5")) },
          { name: "addFloat", glsl: "dfAddFloat(" + lit(A) + ", 0.015625)", exact: A + fpFromDecimal("0.015625") },
          { name: "sin", glsl: "dfSin(" + lit(D) + ")", exact: trig.sin },
          { name: "cos", glsl: "dfCos(" + lit(D) + ")", exact: trig.cos },
          { name: "mod", glsl: "dfMod(" + lit(A) + ", 800.0)", exact: A - fpFromDecimal("800") },
        ];
        var lines = ["#version 300 es", "precision highp float;", PhysicsDF.UNIFORM_DECL, "out vec4 fragColor;", "",
          PhysicsDF.GLSL_LIBRARY, "", "void main() {", "  int i = int(gl_FragCoord.x);", "  float residual = 0.0;"];
        cases.forEach(function (c, i) {
          lines.push("  " + (i === 0 ? "if" : "else if") + " (i == " + i + ") residual = dfToFloat(dfSub(" + c.glsl + ", " + lit(c.exact) + "));");
        });
        lines.push("  fragColor = vec4(residual, 0.0, 0.0, 1.0);", "}");
        var px = runFloatShader(lines.join("\n"), cases.length);
        var worst = 0, worstName = "";
        cases.forEach(function (c, i) {
          var rel = Math.abs(px[i * 4]) / Math.abs(fpToNumber(c.exact));
          if (!(rel <= worst)) { worst = rel; worstName = c.name; }
        });
        // 24 bits a word less what the sloppy cascades give up; a df in disguise would show ~2^-47.
        var bar = Math.pow(2, -(24 * N - 10));
        if (!(worst < bar)) ok = false;
        report.push(precision + ": worst relative error " + worst.toExponential(2) + " (" + worstName + "), bar " + bar.toExponential(1));
      });
      PhysicsDF.usePrecision("df");
      return { pass: ok, detail: report.join("; ") };
    }
  );

  // ---- df.3 The whole per-pixel pipeline, against the float64 engine ----
  addTest(
    "The df step loop tracks the float64 JS engine ~100x closer than float32 does",
    "df accumulators that are wired up wrong (low word dropped on write-back) look exactly like the f32 path",
    function () {
      var scene = buildDeepZoomScene();
      var WORLD_X = 13.7, WORLD_Y = -42.3, STEPS = 10; // contact-free: this measures integration, not collision
      var ref = cpuStateAt(scene, WORLD_X, WORLD_Y, STEPS, 0);
      var f32 = gridResidualAtPoint(scene, STEPS, WORLD_X, WORLD_Y, "f32", 0, ref);
      var df = gridResidualAtPoint(scene, STEPS, WORLD_X, WORLD_Y, "df", 0, ref);
      // f32's floor is one ULP (~7.6e-6); 20x is loose for a path measuring ~1000x.
      return {
        pass: df.err * 20 < f32.err,
        detail: "after " + STEPS + " steps: float32 off by " + f32.err.toExponential(2) +
          " world units, df off by " + df.err.toExponential(2),
      };
    }
  );

  // ---- df.4 The thing the whole feature is for ----
  addTest(
    "Two pixels 1e-9 apart get different starting scenes under df, identical ones under float32",
    "the 32-bit wall: worldX + an authored coordinate of order 1e3 rounds a whole block of pixels onto one starting scene",
    function () {
      var scene = buildDeepZoomScene();
      // Far below float32's ULP here (~6e-5), far above df's (~3e-13).
      var X0 = 13.7, DX = 1e-9, STEPS = 25;
      var ref = cpuStateAt(scene, X0, 0, STEPS, 0);
      function spread(precision) {
        var a = gridResidualAtPoint(scene, STEPS, X0, 0, precision, 0, ref);
        var b = gridResidualAtPoint(scene, STEPS, X0 + DX, 0, precision, 0, ref);
        return Math.hypot(a.dx - b.dx, a.dy - b.dy);
      }
      var f32Spread = spread("f32"), dfSpread = spread("df");
      // Proves the input-side distinction survives, NOT that df resolves it
      // correctly: that is the fidelity test below.
      return {
        pass: f32Spread === 0 && dfSpread > 0,
        detail: "starting positions " + DX + " apart -> outcomes differ by " +
          dfSpread.toExponential(2) + " under df, " + f32Spread.toExponential(2) +
          " under float32 (float32 must be exactly 0: that IS the wall)",
      };
    }
  );

  // ---- df.4b The same question, asked of the FORCE rather than the state ----
  addTest(
    "Mutual Gravity under df answers a 1e-8 nudge in proportion, like the float64 engine",
    "the df pass used to collapse each pairwise separation to float32 and run the force math there, 'because only the accumulators need the digits'. A float32 separation cannot see a nudge smaller than its own ULP (~1e-5px here), so every pixel in that block got an identical acceleration: the nudge was carried along faithfully and never amplified, which is the one thing a chaotic picture is made of. With the force in df the shader's response to the nudge matches the float64 engine's; with a float32 force it comes out several times too small",
    function () {
      var scene = {
        mutualGravity: true,
        bodies: [
          PhysicsEngine.createCircle(400, 300, 30, false),
          PhysicsEngine.createCircle(760, 380, 30, false),
          PhysicsEngine.createCircle(400, 140, 5, false),
        ],
        hinges: [],
        xInput: { body: 2, property: "x" }, yInput: { body: 2, property: "y" },
        output: { body: 2, property: "y" },
        frameWidth: 1192, frameHeight: 809, edgeMode: "infinite",
      };
      scene.bodies[2].vx = 150;
      var STEPS = 60, DX = 1e-8;
      var r = dfResponseError(scene, STEPS, 3.3, DX, -2.1, 2);
      // The tidal field grows a separation ~1.5x per second; an unamplified
      // nudge reads as ~0.3 relative error. The second condition guards retuning.
      return {
        pass: r.relErr < 0.05 && r.want > DX * 1.25,
        detail: "a " + DX + "px nudge grows to " + r.want.toExponential(3) + "px in the float64 engine over " + STEPS +
          " steps and " + r.got.toExponential(3) + "px in the df shader (relative error " + r.relErr.toExponential(2) +
          "; the two engines' common offset is " + r.offset.toExponential(2) + "px)",
      };
    }
  );

  // ---- mf.2 The rungs above df: is the precision there at the END of a run? ----
  // Texel k starts at x0 + NUDGES[k]; positions come back WORD BY WORD (exact
  // in RGBA32F), so texel differences are exact in float64. The slope per
  // nudge is compared to the float64 engine's slope from a 1e-7 nudge.
  // Returns per-nudge relative slope error: ~1e-6 carried, ~1 never seen.
  function ladderSlopeErrors(scene, steps, x0, y0, precision, nudges, bodyIndex) {
    var words = PhysicsDF.wordsFor(precision);
    var B = PhysicsGridCodegen.backendFor(precision);
    var initial = PhysicsGridCodegen.generateGridInitialStateGLSL(scene, precision);
    var frame = PhysicsEngine.wrapsAtEdges(scene) ? { width: scene.frameWidth, height: scene.frameHeight } : undefined;
    var count = nudges.length + 1;
    function wordsOf(expr) {
      var c = [];
      for (var w = 0; w < 4; w++) c.push(w < words ? expr + "." + "xyzw"[w] : "0.0");
      return "vec4(" + c.join(", ") + ")";
    }
    var nudgeLines = nudges.map(function (dx, k) { return "  if (k == " + (k + 1) + ") nudge = " + PhysicsGPU.fnum(dx) + ";"; });
    var src = [
      "#version 300 es", "precision highp float;", "out vec4 fragColor;", "",
      PhysicsGPU.libraryGLSL(precision, PhysicsEngine.frictionRate(scene)), "",
      PhysicsGPU.generateStepOnceGLSL(initial.n, initial.consts, initial.pairs, initial.hingeAnchors, frame, precision, scene.mutualGravity, PhysicsEngine.collisionsEnabled(scene), initial.springs), "",
      "void main() {",
      "  int texel = int(gl_FragCoord.x); int k = texel % " + count + "; bool wantY = texel >= " + count + ";",
      "  float nudge = 0.0;",
    ].concat(nudgeLines, [
      "  " + B.scalar + " worldX = dfAddFloat(" + B.lit(x0) + ", nudge);",
      "  " + B.scalar + " worldY = " + B.lit(y0) + ";",
      "  " + initial.declarationLines.join("\n  "),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
      "  for (int i = 0; i < " + steps + "; i++) { stepOnce(" +
        PhysicsGPU.stepOnceCallArgs(initial.n, initial.hingeAnchors, precision, initial.springs) + "); }",
      "  fragColor = wantY ? " + wordsOf("dbody" + bodyIndex + ".y") + " : " + wordsOf("dbody" + bodyIndex + ".x") + ";",
      "}",
    ]).join("\n");
    var px = runFloatShader(src, 2 * count);
    // Smallest words first, so the sum loses nothing to the largest.
    function difference(a, b) {
      var sum = 0;
      for (var w = 3; w >= 0; w--) sum += px[b * 4 + w] - px[a * 4 + w];
      return sum;
    }
    var REF_DX = 1e-7;
    var ref = cpuStateAt(scene, x0, y0, steps, bodyIndex), moved = cpuStateAt(scene, x0 + REF_DX, y0, steps, bodyIndex);
    var slope = { x: (moved.x - ref.x) / REF_DX, y: (moved.y - ref.y) / REF_DX };
    var size = Math.hypot(slope.x, slope.y);
    return {
      slope: slope,
      errors: nudges.map(function (dx, k) {
        var got = { x: difference(0, k + 1) / dx, y: difference(count, count + k + 1) / dx };
        return Math.hypot(got.x - slope.x, got.y - slope.y) / size;
      }),
    };
  }

  // Three scenes, one per kind of machinery, each with a slope that is NOT
  // (1, 0), which would test nothing but addition.
  function ladderScenes() {
    // samples/double_pendulum.json and samples/binary_star.json, hardcoded.
    var pendulum = {
      bodies: [
        PhysicsEngine.createLine(409, 288, 140, -1.5708, false),
        PhysicsEngine.createLine(480, 217, 140, 0, false),
      ],
      hinges: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 408, y: 358 }, localAnchorB: { x: -70, y: -1 } },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -71, y: -1 } },
      ],
      xInput: { body: 0, property: "angle" }, yInput: { body: 1, property: "angle" },
      output: { body: 1, property: "angle" },
      frameWidth: 1192, frameHeight: 819,
    };
    var stars = {
      mutualGravity: true,
      bodies: [
        PhysicsEngine.createCircle(651, 318, 30, false),
        PhysicsEngine.createCircle(489, 521, 30, false),
        PhysicsEngine.createCircle(202, 165, 5, false),
      ],
      hinges: [],
      xInput: { body: 2, property: "x" }, yInput: { body: 2, property: "y" },
      output: { body: 2, property: "y" },
      frameWidth: 1192, frameHeight: 809, edgeMode: "infinite",
    };
    [[87, 49], [-87, -57], [34, -28]].forEach(function (v, i) { stars.bodies[i].vx = v[0]; stars.bodies[i].vy = v[1]; });
    return [
      // Two bounces inside 150 steps: the right wall at step 59, the left by 140.
      { name: "two wall bounces", scene: buildDeepZoomScene(), steps: 150, x0: 229.13, y0: -0.21 },
      { name: "hinged double pendulum", scene: pendulum, steps: 24, x0: 0.37, y0: -0.21 },
      { name: "mutual gravity", scene: stars, steps: 100, x0: 0.37, y0: -0.21 },
    ];
  }

  addTest(
    "Triple-float still resolves, at the END of a run, a nudge double-float cannot see (collisions, hinges, gravity)",
    "the point of a third word. A 1e-15 nudge moves a ~500px coordinate by a few hundred times less than double-float can resolve there (2^-48 x 500 is about 2e-12), so df's answer to it is noise - which this checks too, since a harness that df could pass would be measuring nothing. Triple-float has to return the float64 engine's slope",
    function () {
      var NUDGE = 1e-15, details = [], pass = true;
      ladderScenes().forEach(function (c) {
        var body = c.scene.output.body;
        var tf = ladderSlopeErrors(c.scene, c.steps, c.x0, c.y0, "tf", [NUDGE], body);
        var df = ladderSlopeErrors(c.scene, c.steps, c.x0, c.y0, "df", [NUDGE], body);
        var moved = Math.hypot(tf.slope.x - 1, tf.slope.y) > 0.05;
        // A resolving rung measures 1e-3 or better; one that cannot, ~1.
        if (!(tf.errors[0] < 0.05 && df.errors[0] > 0.5 && moved)) pass = false;
        details.push(c.name + " (" + c.steps + " steps, slope " + tf.slope.x.toFixed(3) + ", " + tf.slope.y.toFixed(3) + "): tf error " +
          tf.errors[0].toExponential(1) + ", df error " + df.errors[0].toExponential(1));
      });
      return { pass: pass, detail: "answering a " + NUDGE + "px nudge - " + details.join(" | ") + " (want tf < 0.05, and df > 0.5 as the control)" };
    }
  );

  addTest(
    "Quad-float still resolves, at the END of a run, a nudge triple-float cannot see (collisions, hinges, gravity)",
    "the point of a fourth word, by the same method one rung up: a 1e-21 nudge is a hundred times below triple-float's resolution of a ~500px coordinate (2^-72 x 500 is about 1e-19), so tf is the control here and quad-float has to return the float64 engine's slope",
    function () {
      var NUDGE = 1e-21, details = [], pass = true;
      ladderScenes().forEach(function (c) {
        var body = c.scene.output.body;
        var qf = ladderSlopeErrors(c.scene, c.steps, c.x0, c.y0, "qf", [NUDGE], body);
        var tf = ladderSlopeErrors(c.scene, c.steps, c.x0, c.y0, "tf", [NUDGE], body);
        if (!(qf.errors[0] < 0.05 && tf.errors[0] > 0.5)) pass = false;
        details.push(c.name + ": qf error " + qf.errors[0].toExponential(1) + ", tf error " + tf.errors[0].toExponential(1));
      });
      return { pass: pass, detail: "answering a " + NUDGE + "px nudge - " + details.join(" | ") + " (want qf < 0.05, and tf > 0.5 as the control)" };
    }
  );

  // ---- df.5 The two shaders must be the same physics ----
  addTest(
    "The df and float32 shaders agree wherever float32 is still valid",
    "a df path that silently diverges is worse than none: the grid switches between them mid-zoom",
    function () {
      var scene = buildDeepZoomScene();
      // Short enough that chaos hasn't amplified the ~1e-7 path difference.
      var STEPS = 30;
      var worst = 0, worstPoint = null;
      [[0, 0], [13.7, -42.3], [-88.125, 17.5], [301.5, -120.25]].forEach(function (p) {
        var ref = cpuStateAt(scene, p[0], p[1], STEPS, 0);
        var a = gridResidualAtPoint(scene, STEPS, p[0], p[1], "f32", 0, ref);
        var b = gridResidualAtPoint(scene, STEPS, p[0], p[1], "df", 0, ref);
        var d = Math.hypot(a.dx - b.dx, a.dy - b.dy);
        if (d > worst) { worst = d; worstPoint = p; }
      });
      // A few float32 ULPs (~6e-5) is all they may differ by.
      return {
        pass: worst < 1e-3,
        detail: "largest disagreement after " + STEPS + " steps: " + worst.toExponential(2) +
          " world units at (" + worstPoint + ")",
      };
    }
  );

  // ---- df.6 Frame wrapping crossed the seam correctly ----
  addTest(
    "Frame wrapping in df puts a body in the same place float32 wrapping does",
    "the wrap moved out of the float32 leg and onto the df accumulators; an off-by-one-period bug there is invisible until a body crosses",
    function () {
      var scene = buildDeepZoomScene();
      // Long enough to fall out the bottom and wrap to the top at least once.
      var STEPS = 120, WORLD_X = 5.5, WORLD_Y = 0;
      var ref = cpuStateAt(scene, WORLD_X, WORLD_Y, STEPS, 0);
      var f32 = gridResidualAtPoint(scene, STEPS, WORLD_X, WORLD_Y, "f32", 0, ref);
      var df = gridResidualAtPoint(scene, STEPS, WORLD_X, WORLD_Y, "df", 0, ref);
      var inFrame = Math.abs(ref.y) < scene.frameHeight && ref.y >= 0;
      // A mis-wrap is off by a whole frameHeight (819), not by rounding.
      return {
        pass: inFrame && f32.err < 1 && df.err < 1,
        detail: "after " + STEPS + " steps JS has y=" + ref.y.toFixed(3) + "; float32 off by " +
          f32.err.toExponential(2) + ", df off by " + df.err.toExponential(2),
      };
    }
  );

  // ---- df.7 Hinges and rotation go through the df cascade too ----
  addTest(
    "A hinged, rotating scene survives the df cascade (dfRotate / dfReduceAngle)",
    "the offset cascade rotates hinge anchors about a df angle; df trig with a bad range reduction only shows up after many turns",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createLine(409, 288, 140, 0, false), PhysicsEngine.createLine(480, 217, 142, 0, false)],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 408, y: 358 }, localAnchorB: { x: -70, y: -1 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -71, y: -1 } },
        ],
        xInput: { body: 0, property: "angle" },
        yInput: { body: 1, property: "angle" },
        output: { body: 1, property: "angle" },
        frameWidth: 1192, frameHeight: 819,
      };
      // *360: ANGLE_INPUT_SCALE (physics-grid-codegen.js); keeps the 0.35/-0.2 rad offsets.
      var STEPS = 20, WORLD_X = 0.35 * 360, WORLD_Y = -0.2 * 360;
      var ref = cpuStateAt(scene, WORLD_X, WORLD_Y, STEPS, 1);
      var f32 = gridResidualAtPoint(scene, STEPS, WORLD_X, WORLD_Y, "f32", 1, ref);
      var df = gridResidualAtPoint(scene, STEPS, WORLD_X, WORLD_Y, "df", 1, ref);
      // float32's readout is quantized to its own ulp (6e-5 px at x = 590), so it is shown, not compared.
      return {
        pass: df.err < 1e-9,
        detail: "double pendulum, angle-linked inputs, " + STEPS + " steps: df off by " + df.err.toExponential(2) +
          "px (want under 1e-9); float32 off by " + f32.err.toExponential(2) + "px at float32's own resolution",
      };
    }
  );

  addTest(
    "A starting velocity survives into the fractal grid's own shader",
    "generateCanonicalBodyDeclarationsGLSL hardcoded all three velocity accumulators to zero: correct back when nothing could give a body a starting velocity, silently wrong once the Set Velocity tool could. The JS mirror (computeOffsetSceneNumeric, via cloneScene) kept the velocity all along, so the grid ran a different scene than its own hover preview claimed",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(300, 250, 28, false)],
        hinges: [],
        xInput: { body: 0, property: "x" },
        yInput: null,
        output: { body: 0, property: "y" },
      };
      scene.bodies[0].vx = 393;
      scene.bodies[0].vy = -282;

      var N = 6, WORLD_X = 40;
      var compiled = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, WORLD_X, 0, N);
      var trajectory = PhysicsGPU.runCompiledTrajectoryOnGPU(compiled, N);

      // The same offset scene stepped by the JS engine, which always kept vx/vy.
      var jsScene = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, WORLD_X, 0);
      var maxErr = 0;
      for (var i = 0; i < N; i++) {
        PhysicsEngine.step(jsScene, PhysicsGPU.FIXED_DT);
        maxErr = Math.max(maxErr,
          Math.abs(jsScene.bodies[0].x - trajectory[i][0].x),
          Math.abs(jsScene.bodies[0].y - trajectory[i][0].y));
      }

      // With the bug the GPU body started at rest and just fell.
      var traveledSideways = Math.abs(trajectory[N - 1][0].x - (300 + WORLD_X));
      return {
        pass: maxErr < 0.01 && traveledSideways > 20,
        detail: "GPU vs JS over " + N + " steps: max error=" + maxErr.toFixed(5) +
          "px; GPU body carried " + traveledSideways.toFixed(1) +
          "px sideways from its start (0 would mean the velocity was dropped again)",
      };
    }
  );

  addTest(
    "Mutual Gravity: JS engine and GPU compiler agree step-by-step",
    "the n-body attraction is a second hand-synced pair of implementations (PhysicsEngine.computeAccelerations and its GLSL port in generateStepOnceGLSL): exactly the kind of split that has drifted before. Checked over two regimes on purpose: several mutually-attracting bodies IS the n-body problem, i.e. genuinely chaotic, so there the two are compared only over the horizon where float32-vs-float64 rounding hasn't yet been amplified into visibility (measured: they agree to ~3e-5px at step 1 and the gap then grows about 10x per 20 steps, which is the physics, not a porting error). A two-body orbit is integrable rather than chaotic, so that one is held to the same tight bound for 300 steps and catches any slow, systematic disagreement the short run would miss.",
    function () {
      function maxErrAt(jsScene, traj, target, stepped) {
        while (stepped.n < target) { PhysicsEngine.step(jsScene, DT); stepped.n++; }
        var row = traj[target - 1], e = 0;
        for (var b = 0; b < jsScene.bodies.length; b++) {
          e = Math.max(e, Math.abs(jsScene.bodies[b].x - row[b].x), Math.abs(jsScene.bodies[b].y - row[b].y));
        }
        return e;
      }

      // Regime 1: four mutually-attracting bodies, short horizon.
      function chaotic() {
        return {
          mutualGravity: true,
          bodies: [
            PhysicsEngine.createCircle(300, 300, 40, false),
            PhysicsEngine.createCircle(700, 320, 25, false),
            PhysicsEngine.createCircle(500, 640, 60, true),
            PhysicsEngine.createLine(760, 620, 120, 0.4, false),
          ],
          hinges: [],
        };
      }
      // An early tight bound (before chaos amplifies rounding) tests fidelity; the late loose one catches gross
      // divergence (a real mismatch showed ~100px; float32 is a few tenths of a pixel off by step 40, its rounding
      // amplified by the bounces from step 14 on). Double-float is held to the tight bound throughout.
      var cScene = chaotic(), cTraj = PhysicsGPU.runSceneOnGPU(chaotic(), 40), cStepped = { n: 0 };
      var cEarlyErr = 0, cErr = 0;
      [1, 5].forEach(function (t) { cEarlyErr = Math.max(cEarlyErr, maxErrAt(cScene, cTraj, t, cStepped)); });
      cErr = cEarlyErr;
      [20, 40].forEach(function (t) { cErr = Math.max(cErr, maxErrAt(cScene, cTraj, t, cStepped)); });
      var cMoved = Math.abs(cScene.bodies[0].x - 300) + Math.abs(cScene.bodies[1].x - 700);
      var dScene = chaotic(), dTraj = PhysicsGPU.runSceneOnGPU(chaotic(), 40, "df"), dStepped = { n: 0 }, dErr = 0;
      [1, 5, 20, 40].forEach(function (t) { dErr = Math.max(dErr, maxErrAt(dScene, dTraj, t, dStepped)); });

      // Regime 2: one free body orbiting one anchored one, long horizon. A WIDE
      // orbit (closest ~234px vs 39px contact): bodies in contact exert no mutual
      // gravity, so a grazing orbit flips that switch on the last bit of a float.
      function orbit() {
        var s = {
          mutualGravity: true,
          bodies: [
            PhysicsEngine.createCircle(1000, 400, 9, false),
            PhysicsEngine.createCircle(500, 400, 30, true),
          ],
          hinges: [],
        };
        s.bodies[0].vy = 300; // tangential, so it swings around rather than falling straight in
        return s;
      }
      var oScene = orbit(), oTraj = PhysicsGPU.runSceneOnGPU(orbit(), 300), oStepped = { n: 0 };
      var oErr = 0;
      [1, 50, 150, 300].forEach(function (t) { oErr = Math.max(oErr, maxErrAt(oScene, oTraj, t, oStepped)); });
      // Both must have gone somewhere, so "agrees nothing happened" can't pass.
      var oMoved = Math.abs(oScene.bodies[0].x - 500) + Math.abs(oScene.bodies[0].y - 300);

      // Orbit bound 0.5px, not 0.01px: it runs uncapped at ~1500px/s (the old
      // MAX_SPEED clamp hid the float32/float64 gap) and drifts to ~2e-1 by step 200.
      return {
        pass: cEarlyErr < 1e-4 && cErr < 2 && dErr < 1e-4 && cMoved > 5 && oErr < 0.5 && oMoved > 100,
        detail: "4-body (chaotic): max error=" + cEarlyErr.toExponential(2) + "px over the first 5 steps, " +
          cErr.toExponential(2) + "px by step 40 (double-float " + dErr.toExponential(2) + "px throughout), after moving " + cMoved.toFixed(1) +
          "px; 2-body orbit, steps 1-300: max error=" + oErr.toExponential(2) +
          "px after traveling " + oMoved.toFixed(1) + "px",
      };
    }
  );

  addTest(
    "Mutual Gravity: an anchored body pulls at its anchored density and never gets pulled",
    "the one rule that isn't plain Newton: anchored bodies have mass 0 in the solver (that IS how 'immovable' is spelled), so gravitational mass has to come from the shape instead, with ANCHORED_GRAVITY_DENSITY applied",
    function () {
      function pullOn0(secondAnchored) {
        var scene = {
          mutualGravity: true,
          bodies: [
            PhysicsEngine.createCircle(300, 300, 30, false),
            PhysicsEngine.createCircle(700, 300, 30, secondAnchored),
          ],
          hinges: [],
        };
        return PhysicsEngine.computeAccelerations(scene)[0].x;
      }
      var free = pullOn0(false), anchored = pullOn0(true);
      var ratio = anchored / free, want = PhysicsEngine.ANCHORED_GRAVITY_DENSITY;

      // And it must stay put while doing it.
      var scene = {
        mutualGravity: true,
        bodies: [
          PhysicsEngine.createCircle(300, 300, 30, false),
          PhysicsEngine.createCircle(700, 300, 30, true),
        ],
        hinges: [],
      };
      for (var i = 0; i < 60; i++) PhysicsEngine.step(scene, DT);
      var anchorDrift = Math.abs(scene.bodies[1].x - 700) + Math.abs(scene.bodies[1].y - 300);
      var pulledIn = 700 - scene.bodies[0].x > 5;

      return {
        pass: Math.abs(ratio - want) < 1e-9 && anchorDrift === 0 && pulledIn,
        detail: "identical neighbor pulls " + free.toFixed(3) + " free vs " + anchored.toFixed(3) +
          " anchored (ratio " + ratio.toFixed(6) + ", want " + want + "); anchor drifted " + anchorDrift.toFixed(6) +
          "px over 60 steps; free body was drawn toward it=" + pulledIn,
      };
    }
  );

  // A pass that covers its closest distance in a step or two, at 3000px/s.
  function fastPass(offset, collisions) {
    var p = PhysicsEngine.createCircle(-1500 + offset, 0.5, 30, false), c = PhysicsEngine.createCircle(0, 0, 30, true);
    p.vx = 3000;
    return { bodies: [p, c], hinges: [], springs: [], frameWidth: 1000, frameHeight: 1000, edgeMode: "infinite",
      mutualGravity: true, collisionsEnabled: collisions, friction: 0 };
  }
  function maxTrajectoryError(cpu, gpu, steps) {
    var e = 0;
    for (var i = 0; i < steps; i++) {
      for (var b = 0; b < cpu[i].length; b++) e = Math.max(e, Math.abs(gpu[i][b].x - cpu[i][b].x), Math.abs(gpu[i][b].y - cpu[i][b].y));
    }
    return e;
  }

  addTest(
    "Mutual Gravity: JS engine and GPU compiler agree on a fast pass and a three-body bounce with friction",
    "the pull, the bounce's three-point pull and the hit moved onto the step's parabola are hand-synced in physics-engine.js and both spellings of generateStepOnceGLSL",
    function () {
      function bounce() {
        var p = PhysicsEngine.createCircle(-30, -400, 20, false), c = PhysicsEngine.createCircle(0, 0, 60, true), q = PhysicsEngine.createCircle(200, -300, 15, false);
        p.vx = 150; q.vx = -100;
        return { bodies: [p, q, c], hinges: [], springs: [], frameWidth: 1000, frameHeight: 1000, edgeMode: "infinite",
          mutualGravity: true, collisionsEnabled: true, friction: 0.15 };
      }
      var errs = {};
      [["pass", function () { return fastPass(0, false); }], ["bounce", bounce]].forEach(function (c) {
        var cpu = PhysicsEngine.runTrajectory(c[1](), 120, DT);
        ["f32", "df"].forEach(function (prec) {
          errs[c[0] + " " + prec] = maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(c[1](), 120, prec), 120);
        });
      });
      return {
        pass: errs["pass df"] < 1e-3 && errs["bounce df"] < 1e-3 && errs["pass f32"] < 0.5 && errs["bounce f32"] < 0.5,
        detail: Object.keys(errs).map(function (k) { return k + " " + errs[k].toExponential(1) + "px"; }).join(", ") + " over 120 steps",
      };
    }
  );

  // A ball falling ~560px onto a large anchored planet. t in [0, 1] walks the start 6px, through every phase of the
  // hit within a step.
  function planetDropScene(t) {
    var b = PhysicsEngine.createCircle(667.0 + 0.16 * t, -14.9 + 6.29 * t, 45, false), p = PhysicsEngine.createCircle(690.2, 551.7, 82, true);
    return { bodies: [b, p], hinges: [], springs: [], frameWidth: 1476, frameHeight: 1080, edgeMode: "infinite",
      mutualGravity: true, collisionsEnabled: true, friction: 0 };
  }

  addTest(
    "Mutual Gravity: a bounce on a dense planet lands near the fine-step answer, whatever the hit's phase in the step",
    "reported as a sine wave along an Inspect line over a ball dropped on a planet: the bounce's error rose and fell with where in the step the hit fell (15px mean, 36px worst with the old substeps; 58px and 86px without). The pull is now taken at the step's start, the contact and the step's end, linear between, and the hit is found on the step's parabola instead of the chord",
    function () {
      function finalY(t, sub) {
        var sc = planetDropScene(t);
        for (var i = 0; i < 147 * sub; i++) PhysicsEngine.step(sc, DT / sub);
        return sc.bodies[0].y;
      }
      var worst = 0, sum = 0, N = 30;
      for (var k = 0; k < N; k++) {
        var e = Math.abs(finalY(k / (N - 1), 1) - finalY(k / (N - 1), 64));
        worst = Math.max(worst, e); sum += e / N;
      }
      return {
        pass: worst < 3,
        detail: "30 starts across 6px: off 64x finer steps by " + sum.toFixed(2) + "px mean, " + worst.toFixed(2) + "px worst after 147 steps",
      };
    }
  );

  addTest(
    "Mutual Gravity: a small ball on a dense planet neither settles nor escapes",
    "first-order bounces lost or gained energy by where the hit fell: a radius-20 ball on a dense radius-60 planet settled within seconds, or with the old substeps off climbed until it escaped. An elastic bounce keeps its height",
    function () {
      var p = PhysicsEngine.createCircle(0, -420, 20, false), c = PhysicsEngine.createCircle(0, 0, 60, true);
      var sc = { bodies: [p, c], hinges: [], springs: [], frameWidth: 1000, frameHeight: 1000, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: true, friction: 0 };
      var apexes = [], prev = null;
      for (var i = 0; i < 7200; i++) {
        PhysicsEngine.step(sc, DT);
        var r = Math.hypot(p.x, p.y), vr = (p.x * p.vx + p.y * p.vy) / r;
        if (prev !== null && prev > 0 && vr <= 0) apexes.push(r);
        prev = vr;
      }
      var lo = Math.min.apply(null, apexes), hi = Math.max.apply(null, apexes);
      return {
        pass: apexes.length > 50 && lo > 0.85 * 420 && hi < 1.1 * 420,
        detail: apexes.length + " bounces over 2 minutes from a 420px drop, apexes between " + lo.toFixed(0) + " and " + hi.toFixed(0) + "px",
      };
    }
  );

  // A ball falling onto an anchored line, collisions on; the free short line falls toward it too, so both ends of a
  // pair can move.
  function lineZoneScene(dy, withFreeLine) {
    var b = PhysicsEngine.createCircle(470, 100 + dy, 45, false), l = PhysicsEngine.createLine(500, 560, 532, 0.0045, true);
    var bodies = [b, l];
    if (withFreeLine) {
      var s = PhysicsEngine.createLine(1150, 250, 120, 0.6, false);
      s.vx = -60;
      bodies.push(s);
    }
    return { bodies: bodies, hinges: [], springs: [], frameWidth: 1400, frameHeight: 1100, edgeMode: "infinite",
      mutualGravity: true, collisionsEnabled: true, friction: 0 };
  }

  addTest(
    "Mutual Gravity: a ball falling onto a line comes out continuous in where it starts",
    "reported as a 40px jump along an Inspect line over a line: the line stopped pulling inside a disk of its radius plus half length, on whole steps. A line now pulls along its whole length until the ball touches it",
    function () {
      var ys = [];
      for (var k = 0; k < 400; k++) {
        var sc = lineZoneScene(20 * k / 400);
        for (var i = 0; i < 150; i++) PhysicsEngine.step(sc, DT);
        ys.push(sc.bodies[0].y);
      }
      var steps = [];
      for (k = 1; k < ys.length; k++) steps.push(Math.abs(ys[k] - ys[k - 1]));
      var sorted = steps.slice().sort(function (a, b) { return a - b; }), worst = sorted[sorted.length - 1], median = sorted[sorted.length >> 1];
      return {
        pass: worst < 4 * median,
        detail: "largest change between neighboring starts " + worst.toFixed(3) + "px vs the median " + median.toFixed(3) + "px (a lost step of pull is about 26px here)",
      };
    }
  );

  addTest(
    "Mutual Gravity: JS engine and GPU compiler agree on a line's pull",
    "the exact pull of a segment, its twist on a free one and the Gauss points between two lines are hand-synced in physics-engine.js and both spellings of generateStepOnceGLSL",
    function () {
      var errs = {}, cpu = PhysicsEngine.runTrajectory(lineZoneScene(7, true), 150, DT);
      ["f32", "df"].forEach(function (prec) {
        errs[prec] = maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(lineZoneScene(7, true), 150, prec), 150);
      });
      return {
        pass: errs.df < 1e-3 && errs.f32 < 0.5,
        detail: "f32 " + errs.f32.toExponential(1) + "px, df " + errs.df.toExponential(1) + "px over 150 steps",
      };
    }
  );

  addTest(
    "Mutual Gravity: a line pulls along its whole length",
    "a line pulled as a point at its center and not at all inside a disk of a ball's radius plus half its length, so a ball 200px above a long line floated. The pull is now the exact sum over the segment",
    function () {
      var G = PhysicsEngine.MUTUAL_GRAVITY_CONSTANT, L = 400, ang = 0.3, line = PhysicsEngine.createLine(500, 500, L, ang, true);
      var M = PhysicsEngine.gravitationalMass(line), worst = 0;
      [[500, 300], [800, 600], [760, 579], [690, 520], [520, 470], [400, 550], [900, 620], [200, 400]].forEach(function (q) {
        var a = PhysicsEngine.computeAccelerations({ bodies: [PhysicsEngine.createCircle(q[0], q[1], 1, false), line], hinges: [], springs: [],
          mutualGravity: true, collisionsEnabled: false })[0];
        var bx = 0, by = 0, N = 4000;
        for (var k = 0; k < N; k++) {
          var t = (k + 0.5) / N - 0.5, dx = 500 + Math.cos(ang) * L * t - q[0], dy = 500 + Math.sin(ang) * L * t - q[1], r = Math.hypot(dx, dy);
          bx += G * (M / N) * dx / (r * r * r); by += G * (M / N) * dy / (r * r * r);
        }
        worst = Math.max(worst, Math.hypot(a.x - bx, a.y - by) / Math.hypot(bx, by));
      });
      // The reported ball: 203px above a 546px line, inside the old disk.
      var hover = PhysicsEngine.computeAccelerations({ bodies: [PhysicsEngine.createCircle(664.4, 369, 45, false),
        PhysicsEngine.createLine(696.4, 631.9, 545.625, 0, true)], hinges: [], springs: [], mutualGravity: true, collisionsEnabled: true })[0];
      return {
        pass: worst < 1e-5 && hover.y > 100,
        detail: "against a 4000-piece sum, worst relative difference " + worst.toExponential(1) + "; the reported ball is pulled " + hover.y.toFixed(0) + "px/s^2 toward the line",
      };
    }
  );

  addTest(
    "Mutual Gravity: a free line and a ball keep their momentum and angular momentum while the line is twisted",
    "a pull along a segment acts off its center, so a free line turns; the pull between them is equal and opposite and so is its moment, so neither total changes",
    function () {
      var l = PhysicsEngine.createLine(500, 500, 300, 0.2, false), c = PhysicsEngine.createCircle(500, 200, 30, false);
      c.vx = 120;
      var sc = { bodies: [c, l], hinges: [], springs: [], frameWidth: 2000, frameHeight: 2000, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: false };
      function totals() {
        var px = 0, py = 0, lz = 0;
        sc.bodies.forEach(function (b) { px += b.mass * b.vx; py += b.mass * b.vy; lz += b.mass * (b.x * b.vy - b.y * b.vx) + b.inertia * b.w; });
        return [px, py, lz];
      }
      var t0 = totals();
      for (var i = 0; i < 300; i++) PhysicsEngine.step(sc, DT);
      var t1 = totals(), dp = Math.hypot(t1[0] - t0[0], t1[1] - t0[1]) / Math.hypot(t0[0], t0[1]), dl = Math.abs(t1[2] - t0[2]) / Math.abs(t0[2]);
      return {
        pass: dp < 1e-9 && dl < 1e-9 && Math.abs(l.w) > 0.05,
        detail: "momentum changed by " + dp.toExponential(1) + ", angular momentum by " + dl.toExponential(1) + " over 300 steps; the line spins at " + l.w.toFixed(3) + " rad/s",
      };
    }
  );

  addTest(
    "Mutual Gravity: JS engine and GPU compiler agree on two free lines and a ball passing through each other",
    "collisions off: the segment pull softened inside a body's reach, two lines by Gauss points, both twisted",
    function () {
      function scene() {
        var a = PhysicsEngine.createLine(500, 500, 300, 0.2, false), b = PhysicsEngine.createLine(560, 380, 200, -0.7, false), c = PhysicsEngine.createCircle(420, 300, 25, false);
        c.vx = 90; b.vx = -30;
        return { bodies: [c, a, b], hinges: [], springs: [], frameWidth: 2000, frameHeight: 2000, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: false };
      }
      var errs = {}, cpu = PhysicsEngine.runTrajectory(scene(), 150, DT);
      ["f32", "df"].forEach(function (prec) { errs[prec] = maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(scene(), 150, prec), 150); });
      return {
        pass: errs.df < 1e-3 && errs.f32 < 0.5,
        detail: "f32 " + errs.f32.toExponential(1) + "px, df " + errs.df.toExponential(1) + "px over 150 steps",
      };
    }
  );

  // The reported scene: a free 140px line dropped tumbling onto an anchored 546px line.
  function tumblingLineScene() {
    var a = PhysicsEngine.createLine(696.4375, 631.875, 545.625, 0, true), f = PhysicsEngine.createLine(620.5142, 214.3958, 140.4735, 1.0594, false);
    return { bodies: [a, f], hinges: [], springs: [], frameWidth: 1476, frameHeight: 1080, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: true };
  }

  addTest(
    "Mutual Gravity: a line spun round by a bounce on a line does not pick up energy from its twist",
    "reported as a tumbling line that gained energy at a bounce and flew off: the line's twist from gravity was taken at the step's start and kept for the whole step, so once the bounce reversed the spin the same twist sped it up, and its far end swung 18px into the other line. The twist is now taken at the start, the contact and the end, like the pull",
    function () {
      var sc = tumblingLineScene(), a = sc.bodies[0], f = sc.bodies[1], G = PhysicsEngine.MUTUAL_GRAVITY_CONSTANT;
      var lam = PhysicsEngine.gravitationalMass(a) / a.length, mf = PhysicsEngine.gravitationalMass(f), nodes = [-Math.sqrt(0.6), 0, Math.sqrt(0.6)], wts = [5 / 18, 8 / 18, 5 / 18];
      function energy() {
        var u = 0, hx = Math.cos(f.angle) * f.length / 2, hy = Math.sin(f.angle) * f.length / 2;
        for (var g = 0; g < 3; g++) {
          var px = f.x + hx * nodes[g] - a.x, py = f.y + hy * nodes[g] - a.y, h = a.length / 2, u1 = -h - px, u2 = h - px;
          u += wts[g] * mf * -G * lam * Math.log((u2 + Math.hypot(u2, py)) / (u1 + Math.hypot(u1, py)));
        }
        var acc = PhysicsEngine.computeAccelerations(sc)[1], vx = f.vx + acc.x * DT / 2, vy = f.vy + acc.y * DT / 2, w = f.w + acc.w * DT / 2;
        return 0.5 * f.mass * (vx * vx + vy * vy) + 0.5 * f.inertia * w * w + u;
      }
      var e0 = energy(), highest = -Infinity, deepest = 0;
      for (var i = 0; i < 400; i++) {
        PhysicsEngine.step(sc, DT);
        var hx = Math.cos(f.angle) * f.length / 2, hy = Math.sin(f.angle) * f.length / 2;
        [[f.x - hx, f.y - hy], [f.x + hx, f.y + hy]].forEach(function (p) {
          if (Math.abs(p[0] - a.x) <= a.length / 2) deepest = Math.max(deepest, 30 - Math.abs(p[1] - a.y));
        });
        // Read clear of the line, where the half-step velocity reads true.
        if (a.y - f.y > 200) highest = Math.max(highest, (energy() - e0) / Math.abs(e0));
      }
      return {
        pass: deepest < 6 && highest < 0.1,
        detail: "deepest an end got inside the anchored line " + deepest.toFixed(1) + "px (was 18px); energy clear of the line at most " +
          (100 * highest).toFixed(1) + "% above the start (was 126%)",
      };
    }
  );

  addTest(
    "Mutual Gravity: JS engine and GPU compiler agree on a line tumbling onto a line",
    "the twist at the contact and the end of a bounce step is hand-synced in physics-engine.js and both spellings of generateStepOnceGLSL",
    function () {
      var cpu = PhysicsEngine.runTrajectory(tumblingLineScene(), 230, DT);
      var f32 = maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(tumblingLineScene(), 230, "f32"), 120);
      var dfe = maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(tumblingLineScene(), 230, "df"), 230);
      return {
        pass: dfe < 1e-3 && f32 < 0.5,
        detail: "df " + dfe.toExponential(1) + "px over 230 steps (bounces at 57, 144, 210 and 213), f32 " + f32.toExponential(1) + "px over the first 120",
      };
    }
  );

  // A ball that falls through a small planet's core 16-21 times in 10 s, collisions off, a big planet further off.
  function corePassScene(dx, on, collisions) {
    var b = PhysicsEngine.createCircle(625.2817 + dx, 219.4547, 53.3607, false);
    var small = PhysicsEngine.createCircle(742.6897, 111.6717, 30, true), big = PhysicsEngine.createCircle(285.1027, 728.7439, 100.9426, true);
    return { bodies: [b, small, big], hinges: [], springs: [], frameWidth: 1153, frameHeight: 1080, edgeMode: "infinite", mutualGravity: true,
      collisionsEnabled: !!collisions, adaptiveSubsteps: on };
  }

  addTest(
    "Adaptive Substeps: a ball falling through a planet's core again and again follows a 64x finer step",
    "reported as an intricate deep-zoom map that was the 1/60 step's error at each core pass. The reference starts half a 1/60 step on, as the engine reads a start velocity",
    function () {
      var worst = 0, offWorst = 0;
      [-0.6, -0.3, 0, 0.3, 0.6].forEach(function (dx) {
        var on = corePassScene(dx, true), off = corePassScene(dx, false), ref = corePassScene(dx, false);
        var a0 = PhysicsEngine.computeAccelerations(ref)[0];
        ref.bodies[0].vx += a0.x * (DT / 2 - DT / 128);
        ref.bodies[0].vy += a0.y * (DT / 2 - DT / 128);
        for (var i = 0; i < 600; i++) {
          PhysicsEngine.step(on, DT);
          PhysicsEngine.step(off, DT);
          for (var k = 0; k < 64; k++) PhysicsEngine.step(ref, DT / 64);
        }
        var r = ref.bodies[0];
        worst = Math.max(worst, Math.hypot(on.bodies[0].x - r.x, on.bodies[0].y - r.y));
        offWorst = Math.max(offWorst, Math.hypot(off.bodies[0].x - r.x, off.bodies[0].y - r.y));
      });
      return {
        pass: worst < 2,
        detail: "after 600 steps, 5 starts 0.3px apart: worst " + worst.toFixed(2) + "px off the finer step with substeps (" + offWorst.toFixed(0) + "px without)",
      };
    }
  );

  addTest(
    "Adaptive Substeps: JS engine and GPU compiler agree",
    "the substep count, the Yoshida substeps and both pull rules are hand-synced in physics-engine.js and both spellings of generateStepOnceGLSL",
    function () {
      var line = corePassScene(0, true);
      line.bodies.push(PhysicsEngine.createLine(875, 100, 140, 0.4, false));
      var cases = [["collisions off", corePassScene(0, true)], ["collisions on", corePassScene(0, true, true)], ["a free line", line]];
      var worstDf = 0, worstF32 = 0;
      cases.forEach(function (c) {
        var cpu = PhysicsEngine.runTrajectory(c[1], 200, DT);
        worstDf = Math.max(worstDf, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(c[1], 200, "df"), 200));
        worstF32 = Math.max(worstF32, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(c[1], 200, "f32"), 100));
      });
      return {
        pass: worstDf < 1e-3 && worstF32 < 0.5,
        detail: "df " + worstDf.toExponential(1) + "px over 200 steps, f32 " + worstF32.toExponential(1) + "px over the first 100 (" + cases.map(function (c) { return c[0]; }).join(", ") + ")",
      };
    }
  );

  addTest(
    "Adaptive Substeps: JS engine and GPU compiler agree at counts other than 32",
    "the most substeps per step is the scene's number in physics-engine.js and a uniform in both spellings of generateStepOnceGLSL",
    function () {
      var worstDf = 0, worstF32 = 0;
      [8, 128].forEach(function (n) {
        [corePassScene(0, n), corePassScene(0, n, true)].forEach(function (scene) {
          var cpu = PhysicsEngine.runTrajectory(scene, 200, DT);
          worstDf = Math.max(worstDf, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(scene, 200, "df"), 200));
          worstF32 = Math.max(worstF32, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(scene, 200, "f32"), 100));
        });
      });
      return {
        pass: worstDf < 1e-3 && worstF32 < 0.5,
        detail: "at 8 and 128, collisions off and on: df " + worstDf.toExponential(1) + "px over 200 steps, f32 " + worstF32.toExponential(1) + "px over the first 100",
      };
    }
  );

  addTest(
    "Adaptive Substeps: a higher count comes closer to a much finer step",
    "the Settings slider is raised until the picture stops changing, so each notch has to be nearer the true run than the one before",
    function () {
      var worst = { 16: 0, 32: 0, 128: 0 };
      [-0.6, 0, 0.6].forEach(function (dx) {
        // The reference: an eighth of the step at the top count, starting half a step on as the engine reads a start velocity.
        var ref = corePassScene(dx, 256), a0 = PhysicsEngine.computeAccelerations(ref)[0];
        ref.bodies[0].vx += a0.x * (DT / 2 - DT / 16);
        ref.bodies[0].vy += a0.y * (DT / 2 - DT / 16);
        var runs = Object.keys(worst).map(function (n) { return corePassScene(dx, Number(n)); });
        for (var i = 0; i < 600; i++) {
          for (var k = 0; k < 8; k++) PhysicsEngine.step(ref, DT / 8);
          runs.forEach(function (run) { PhysicsEngine.step(run, DT); });
        }
        runs.forEach(function (run) {
          var n = run.adaptiveSubsteps;
          worst[n] = Math.max(worst[n], Math.hypot(run.bodies[0].x - ref.bodies[0].x, run.bodies[0].y - ref.bodies[0].y));
        });
      });
      return {
        pass: worst[32] < worst[16] / 20 && worst[128] < worst[32] / 20 && worst[128] < 1e-4,
        detail: "after 600 steps, 3 starts, worst off the finer step: " + [16, 32, 128].map(function (n) { return worst[n].toExponential(1) + "px at " + n; }).join(", "),
      };
    }
  );

  addTest(
    "Adaptive Substeps: the count survives a clone and a link, and links from the on/off switch still open",
    "scene.adaptiveSubsteps was true or false; it is the most substeps per step, and a link says asub:<count>",
    function () {
      function scene(n) { var s = corePassScene(0, n); s.xInput = { body: 0, property: "x" }; s.yInput = { body: 0, property: "y" }; s.output = { body: 0, property: "y" }; return s; }
      function fields(s) { return ShareUrl.encodeScene(s).join(","); }
      function opened(asub) { return ShareUrl.decode("#map/v:1.0," + fields(scene(0)) + (asub ? ",asub:" + asub : "")).scene.adaptiveSubsteps; }
      var cloned = PhysicsEngine.cloneScene(scene(64)).adaptiveSubsteps === 64 && PhysicsEngine.cloneScene(scene(true)).adaptiveSubsteps === 32 &&
        PhysicsEngine.cloneScene(scene(false)).adaptiveSubsteps === 0 && PhysicsEngine.substepsOf({ adaptiveSubsteps: "64" }) === 0;
      var link = fields(scene(64));
      var there = link.indexOf("asub:64") !== -1 && fields(scene(0)).indexOf("asub") === -1 && fields(scene(true)).indexOf("asub:32") !== -1;
      var back = ShareUrl.decode("#map/v:1.0," + link).scene.adaptiveSubsteps === 64 && opened("256") === 256 && opened("8") === 8;
      var old = opened("t") === 32 && opened("f") === 0 && opened(null) === undefined;
      var refused = ["5", "0", "512", "on", "64.0"].filter(function (bad) {
        try { opened(bad); } catch (err) { return true; }
        return false;
      }).length === 5;
      // A scene substeps do nothing for says nothing about them.
      var idle = scene(64);
      idle.mutualGravity = false;
      var quiet = fields(idle).indexOf("asub") === -1;
      return {
        pass: cloned && there && back && old && refused && quiet,
        detail: "clone " + cloned + ", written " + there + ", read back " + back + ", t and f " + old + ", other values refused " + refused + ", left out where unused " + quiet,
      };
    }
  );

  // Worst distance of each body from a 64x finer run after `steps`, the reference starting half a step on.
  function substepError(scene, steps) {
    var ref = JSON.parse(JSON.stringify(scene)), probe = JSON.parse(JSON.stringify(scene)), h = 1e-7;
    ref.adaptiveSubsteps = false;
    PhysicsEngine.step(probe, h);
    ref.bodies.forEach(function (b, i) {
      if (b.isAnchored) return;
      b.vx += (probe.bodies[i].vx - b.vx) / h * (DT / 2 - DT / 128);
      b.vy += (probe.bodies[i].vy - b.vy) / h * (DT / 2 - DT / 128);
    });
    var run = JSON.parse(JSON.stringify(scene));
    for (var i = 0; i < steps; i++) {
      PhysicsEngine.step(run, DT);
      for (var k = 0; k < 64; k++) PhysicsEngine.step(ref, DT / 64);
    }
    return Math.max.apply(null, run.bodies.map(function (b, m) { return Math.hypot(b.x - ref.bodies[m].x, b.y - ref.bodies[m].y); }));
  }

  addTest(
    "Adaptive Substeps: springs are substepped too, following a 64x finer step, the same in JS and on the GPU",
    "a pass through a spring's zero length flips its push within the step, worst with smooth spring force off. The substep count follows each spring's closing speed and frequency, and the spring is evaluated at every substep's poses in physics-engine.js and both spellings of generateStepOnceGLSL",
    function () {
      function scene(dx, hooke, on) {
        var s = buildPassThroughScene(dx); s.hookeSprings = hooke; s.adaptiveSubsteps = on; return s;
      }
      var hookeOn = 0, hookeOff = 0, smoothOn = 0, smoothOff = 0;
      [-20, -10, 0, 10, 20].forEach(function (dx) {
        hookeOn = Math.max(hookeOn, substepError(scene(dx, true, true), 120));
        hookeOff = Math.max(hookeOff, substepError(scene(dx, true, false), 120));
        smoothOn = Math.max(smoothOn, substepError(scene(dx, false, true), 120));
        smoothOff = Math.max(smoothOff, substepError(scene(dx, false, false), 120));
      });
      var a = PhysicsEngine.createCircle(100, 300, 25, false), b = PhysicsEngine.createCircle(700, 320, 25, false);
      a.vx = 50; b.vx = -50;
      var uniform = { mutualGravity: false, collisionsEnabled: false, edgeMode: "infinite", hinges: [], bodies: [a, b], hookeSprings: true, adaptiveSubsteps: true,
        springs: [{ bodyA: 0, bodyB: 1, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 60000, restLength: 300 }] };
      var f32 = 0, df = 0;
      [scene(0, true, true), scene(0, false, true), uniform].forEach(function (s) {
        var cpu = PhysicsEngine.runTrajectory(s, 120, DT);
        f32 = Math.max(f32, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(s, 60, "f32"), 60));
        df = Math.max(df, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(s, 120, "df"), 120));
      });
      return {
        pass: hookeOn < 3 && hookeOff > 5 * hookeOn && smoothOn < 0.05 && smoothOff > 0.3 && f32 < 0.05 && df < 1e-3,
        detail: "after 120 steps, 5 starts 10px apart, worst off the finer step: smooth force off " + hookeOn.toFixed(2) + "px with substeps (" + hookeOff.toFixed(1) +
          "px without), smooth on " + smoothOn.toFixed(3) + "px (" + smoothOff.toFixed(2) + "px without); GPU vs JS f32 " + f32.toExponential(1) + "px over 60 steps, df " + df.toExponential(1) + "px over 120",
      };
    }
  );

  addTest(
    "Adaptive Substeps: Planet Mode bounces stay as accurate as without substeps",
    "substeps follow a path with no contact on it, and the bounce's own timing only cancels its error when the approach and the rebound are stepped alike, so bodies within a few steps of touching take plain steps (PhysicsEngine.nearContact). Before that, a three-body bounce came out 3px off the finer step where plain steps were 0.1px off",
    function () {
      function scene(dx, dy, on) {
        var a = PhysicsEngine.createCircle(300, 300, 40, false), b = PhysicsEngine.createCircle(700 + dx, 330 + dy, 30, false), c = PhysicsEngine.createCircle(500, 700, 25, false);
        a.vx = 200; b.vx = -150;
        return { mutualGravity: true, collisionsEnabled: true, edgeMode: "infinite", hinges: [], springs: [], bodies: [a, b, c], adaptiveSubsteps: on };
      }
      var on = [], off = [];
      [-20, 0, 20].forEach(function (dx) {
        [-20, 0, 20].forEach(function (dy) { on.push(substepError(scene(dx, dy, true), 120)); off.push(substepError(scene(dx, dy, false), 120)); });
      });
      function median(v) { return v.slice().sort(function (x, y) { return x - y; })[v.length >> 1]; }
      return {
        pass: median(on) < 0.5 && Math.max.apply(null, on) < 1.5,
        detail: "9 starts, 120 steps: median " + median(on).toFixed(2) + "px off the finer step with substeps (" + median(off).toFixed(2) + "px without), worst " +
          Math.max.apply(null, on).toFixed(2) + "px (" + Math.max.apply(null, off).toFixed(2) + "px without)",
      };
    }
  );

  // A pendulum of `count` 140px rods hanging from a pin at the origin, the first two at th1 and th2.
  function pendulumScene(count, on, th1, th2, extra) {
    var L = 140, angles = [th1, th2, 0.3], bodies = [], hinges = [], x = 0, y = 0;
    for (var i = 0; i < count; i++) {
      bodies.push(PhysicsEngine.createLine(x + Math.cos(angles[i]) * L / 2, y + Math.sin(angles[i]) * L / 2, L, angles[i], false));
      hinges.push(i === 0 ? { bodyA: null, bodyB: 0, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: -L / 2, y: 0 } }
        : { bodyA: i - 1, bodyB: i, localAnchorA: { x: L / 2, y: 0 }, localAnchorB: { x: -L / 2, y: 0 } });
      x += Math.cos(angles[i]) * L;
      y += Math.sin(angles[i]) * L;
    }
    var scene = { bodies: bodies, hinges: hinges, springs: [], frameWidth: 2000, frameHeight: 2000, edgeMode: "infinite",
      mutualGravity: false, collisionsEnabled: false, adaptiveSubsteps: on };
    Object.keys(extra || {}).forEach(function (k) { scene[k] = extra[k]; });
    return scene;
  }
  function lastBodyApart(a, b) {
    var k = a.bodies.length - 1;
    return Math.hypot(a.bodies[k].x - b.bodies[k].x, a.bodies[k].y - b.bodies[k].y);
  }
  function hingeGap(scene) {
    return Math.max.apply(null, scene.hinges.map(function (h) {
      var b = PhysicsEngine.getHingeWorldPoint(h, scene.bodies), a = h.localAnchorA;
      if (h.bodyA !== null) {
        var body = scene.bodies[h.bodyA], r = PhysicsEngine.rotateVec(h.localAnchorA, body.angle);
        a = { x: body.x + r.x, y: body.y + r.y };
      }
      return Math.hypot(b.x - a.x, b.y - a.y);
    }));
  }

  addTest(
    "Adaptive Substeps: a double pendulum comes closer to a much finer step with each count",
    "a hinged body's swing is one hinge impulse and one move per step, so a fast pendulum leaves its true path. With the slider on the hinged bodies take the substeps too (PhysicsEngine.hingeSubsteps), a hinge impulse before every move",
    function () {
      var worst = { 0: 0, 16: 0, 32: 0, 128: 0 }, gap = 0;
      [[0.1, 0.2], [1.2, 2.0], [2.6, -1.0]].forEach(function (start) {
        // The reference: an eighth of the step at the top count, starting half a step on as the engine reads a start velocity.
        var ref = pendulumScene(2, 256, start[0], start[1]);
        ref.bodies.forEach(function (b) { b.vy += PhysicsEngine.GRAVITY * (DT / 2 - DT / 16); });
        var runs = Object.keys(worst).map(function (n) { return pendulumScene(2, Number(n), start[0], start[1]); });
        for (var i = 0; i < 600; i++) {
          for (var k = 0; k < 8; k++) PhysicsEngine.step(ref, DT / 8);
          runs.forEach(function (run) { PhysicsEngine.step(run, DT); });
        }
        runs.forEach(function (run) {
          worst[run.adaptiveSubsteps] = Math.max(worst[run.adaptiveSubsteps], lastBodyApart(run, ref));
          if (run.adaptiveSubsteps) gap = Math.max(gap, hingeGap(run));
        });
      });
      return {
        pass: worst[32] < worst[16] / 3 && worst[128] < worst[32] / 50 && worst[128] < 1e-3 && worst[0] > 1000 * worst[32] && gap < 1e-9,
        detail: "after 600 steps, 3 starts, worst off the finer step: " + worst[0].toFixed(0) + "px with the slider off, " +
          [16, 32, 128].map(function (n) { return worst[n].toExponential(1) + "px at " + n; }).join(", ") + "; joints apart by at most " + gap.toExponential(1) + "px",
      };
    }
  );

  addTest(
    "Adaptive Substeps: friction on a pendulum converges too",
    "friction slows a body's velocity and not its spin, which a hinge then has to share out. A plain damped kick made the hinged substeps no better with a higher count; PhysicsEngine.hingedKick's two halves mirror each other, each followed by the hinges' own impulses",
    function () {
      var ends = [16, 32, 64, 128].map(function (n) {
        var s = pendulumScene(2, n, 2.6, -1.0, { friction: 0.2 });
        for (var i = 0; i < 300; i++) PhysicsEngine.step(s, DT);
        return s;
      });
      var d = [lastBodyApart(ends[0], ends[1]), lastBodyApart(ends[1], ends[2]), lastBodyApart(ends[2], ends[3])];
      // Where a plain run at a 256th of the step ends up, from the same start velocity half a step on.
      var fine = pendulumScene(2, 0, 2.6, -1.0, { friction: 0.2 });
      fine.bodies.forEach(function (b) { b.vy += PhysicsEngine.GRAVITY * (DT / 2 - DT / 512); });
      for (var k = 0; k < 300 * 256; k++) PhysicsEngine.step(fine, DT / 256);
      var off = lastBodyApart(ends[3], fine);
      return {
        pass: d[1] < d[0] / 4 && d[2] < d[1] / 4 && d[2] < 1e-3 && off < 0.01,
        detail: "20% friction, 300 steps: the far rod moves " + d.map(function (x) { return x.toExponential(1); }).join(", ") +
          "px from 16 to 32, 32 to 64 and 64 to 128, and ends " + off.toExponential(1) + "px from a plain run at a 256th of the step",
      };
    }
  );

  addTest(
    "Adaptive Substeps: hinged bodies agree between the JS engine and the GPU compiler",
    "the hinged substeps, their friction and the fall back to a plain step when a body turns too far in a leg are hand-synced in physics-engine.js and both spellings of generateStepOnceGLSL",
    function () {
      var post = pendulumScene(2, 8, 1.2, 2.0, { collisionsEnabled: true });
      post.bodies.push(PhysicsEngine.createCircle(60, 250, 30, true));
      var rim = pendulumScene(1, 16, 0.3, 0);
      rim.bodies[0].x += 50;
      rim.bodies.push(PhysicsEngine.createCircle(0, 0, 50, true));
      rim.hinges[0] = { bodyA: 1, bodyB: 0, localAnchorA: { x: 50, y: 0 }, localAnchorB: { x: -70, y: 0 } };
      var spun = pendulumScene(1, 8, 1.0, 0);
      spun.bodies[0].w = 600;
      var scenes = [pendulumScene(2, 8, 2.6, -1.0), pendulumScene(2, 16, 2.6, -1.0), pendulumScene(2, 16, 2.6, -1.0, { friction: 0.2 }), post, rim, spun];
      // A GPU too slow for a count lowers it, and then the two are not running the same thing.
      var lowered = 0;
      PhysicsGPU.setSubstepLimitHook(function () { lowered++; });
      var worstDf = 0, worstF32 = 0;
      scenes.forEach(function (scene) {
        var cpu = PhysicsEngine.runTrajectory(scene, 200, DT);
        worstDf = Math.max(worstDf, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(scene, 200, "df"), 200));
        worstF32 = Math.max(worstF32, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(scene, 200, "f32"), 100));
      });
      PhysicsGPU.setSubstepLimitHook(null);
      return {
        pass: lowered > 0 || (worstDf < 1e-3 && worstF32 < 0.5),
        detail: lowered ? "not compared: this GPU lowered the count " + lowered + " times"
          : "6 scenes at 8 and 16 (two rods, with friction, hitting a post, on an anchored rim, spinning past the limit): df " + worstDf.toExponential(1) +
            "px over 200 steps, f32 " + worstF32.toExponential(1) + "px over the first 100",
      };
    }
  );

  addTest(
    "Adaptive Substeps: which hinged scenes take them, and the slider off changes nothing",
    "hinged bodies in Planet Mode or on a spring keep their plain steps, so those scenes must not report the slider as useful for their hinges",
    function () {
      var plain = pendulumScene(2, 32, 1.2, 2.0);
      var planet = pendulumScene(1, 32, 1.2, 0, { mutualGravity: true });
      var sprung = pendulumScene(1, 32, 1.2, 0);
      sprung.bodies.push(PhysicsEngine.createCircle(300, 0, 25, false));
      sprung.springs = [{ bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 40000, restLength: 150 }];
      var fixed = pendulumScene(1, 32, 1.2, 0);
      fixed.bodies[0].isAnchored = true;
      PhysicsEngine.computeMass(fixed.bodies[0]);
      var takes = [plain, planet, sprung, fixed].map(function (s) { return !!PhysicsEngine.hingeSubsteps(s); });
      var applies = [plain, planet, sprung, fixed].map(function (s) { return PhysicsEngine.substepsApply(s); });
      // With the slider at 0 a hinged scene must step as it did before hinges took substeps.
      var a = pendulumScene(3, 0, 1.2, 2.0, { collisionsEnabled: true }), b = pendulumScene(3, 0, 1.2, 2.0, { collisionsEnabled: true });
      delete b.adaptiveSubsteps;
      for (var i = 0; i < 300; i++) { PhysicsEngine.step(a, DT); PhysicsEngine.step(b, DT); }
      var same = a.bodies.every(function (body, k) { return body.x === b.bodies[k].x && body.y === b.bodies[k].y && body.angle === b.bodies[k].angle; });
      return {
        pass: takes.join() === "true,false,false,false" && applies.join() === "true,true,true,false" && same,
        detail: "hinged bodies take substeps: pendulum " + takes[0] + ", in Planet Mode " + takes[1] + ", on a spring " + takes[2] + ", anchored " + takes[3] +
          "; the slider applies: " + applies.join(", ") + "; a triple pendulum at 0 and with no setting end " + (same ? "on the same bits" : "apart"),
      };
    }
  );

  // A two-rod pendulum swinging into an anchored post.
  function postScene(first, on, friction) {
    var s = pendulumScene(2, on, first, 2.0, { collisionsEnabled: true, friction: friction });
    s.bodies.push(PhysicsEngine.createCircle(60, 250, 30, true));
    return s;
  }
  function contactSteps(scene, steps) {
    var s = PhysicsEngine.cloneScene(scene), flags = [], hits = [];
    for (var i = 0; i < steps; i++) {
      PhysicsEngine.step(s, DT, { contactFlags: flags });
      if (flags.some(Boolean)) hits.push(i);
    }
    return hits;
  }

  addTest(
    "A hinged chain that hits something ends the same whichever step the hit falls in",
    "a hit stops the whole chain at the hit time (PhysicsEngine.step's hitChains). With only the hit body stopped, two starts either side of the angle where the hit moves a step ended 0.3px apart, an edge in the map",
    function () {
      var worst = 0, gap = 0, neighbours = true, d = 1e-10;
      [[0, 0], [0, 0.2], [32, 0], [32, 0.2]].forEach(function (c) {
        function hitStep(first) { return contactSteps(postScene(first, c[0], c[1]), 60)[0]; }
        var lo = 1.2, hi = 1.2, at = hitStep(lo);
        while (hitStep(hi) === at && hi < 2) hi += 0.01;
        for (var k = 0; k < 45; k++) {
          var mid = (lo + hi) / 2;
          if (hitStep(mid) === at) lo = mid; else hi = mid;
        }
        if (hitStep(lo - d) !== at || hitStep(hi + d) !== at + 1) neighbours = false;
        var a = postScene(lo - d, c[0], c[1]), b = postScene(hi + d, c[0], c[1]);
        for (var i = 0; i < at + 12; i++) { PhysicsEngine.step(a, DT); PhysicsEngine.step(b, DT); }
        worst = Math.max(worst, Math.hypot(a.bodies[1].x - b.bodies[1].x, a.bodies[1].y - b.bodies[1].y));
        gap = Math.max(gap, hingeGap(a), hingeGap(b));
      });
      return {
        pass: neighbours && worst < 1e-5 && gap < 1e-9,
        detail: "two rods on a post, slider off and at 32, with and without friction: 10 steps after the hit the far rod is " + worst.toExponential(1) +
          "px apart between starts 2e-10rad apart, either side of the angle where the hit moves a step" + (neighbours ? "" : " (the hit did not move by one step)") +
          "; joints apart by at most " + gap.toExponential(1) + "px",
      };
    }
  );

  addTest(
    "A hinged chain's hit agrees between the JS engine and the GPU compiler",
    "the chain's one hit time, its share of the step's hinge impulse before the hit and the impulse after it are hand-synced in physics-engine.js and both spellings of generateStepOnceGLSL",
    function () {
      var lone = pendulumScene(1, 0, 1.0, 0, { collisionsEnabled: true, friction: 0.3 });
      lone.bodies.push(PhysicsEngine.createCircle(-60, 165, 30, true));
      var free = pendulumScene(2, 0, 0.5, 1.4, { collisionsEnabled: true });
      free.hinges.shift();
      free.bodies.push(PhysicsEngine.createLine(100, 420, 900, 0.1, true));
      var three = pendulumScene(3, 0, 1.2, 2.0, { collisionsEnabled: true });
      three.bodies.push(PhysicsEngine.createCircle(60, 250, 30, true));
      var scenes = [postScene(1.2, 0, 0), postScene(1.2, 0, 0.2), postScene(1.2, 16, 0.2), lone, free, three];
      var hit = scenes.every(function (scene) { return contactSteps(scene, 150).length > 0; });
      var lowered = 0;
      PhysicsGPU.setSubstepLimitHook(function () { lowered++; });
      var worstDf = 0, worstF32 = 0;
      scenes.forEach(function (scene) {
        var cpu = PhysicsEngine.runTrajectory(scene, 150, DT);
        worstDf = Math.max(worstDf, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(scene, 150, "df"), 150));
        worstF32 = Math.max(worstF32, maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(scene, 150, "f32"), 100));
      });
      PhysicsGPU.setSubstepLimitHook(null);
      return {
        pass: hit && (lowered > 0 || (worstDf < 1e-3 && worstF32 < 0.5)),
        detail: !hit ? "a scene never touched anything" : lowered ? "not compared: this GPU lowered the count " + lowered + " times"
          : "6 scenes (two rods on a post, with friction, with friction at 16, one rod with friction, a free pair on a line, three rods): df " +
            worstDf.toExponential(1) + "px over 150 steps, f32 " + worstF32.toExponential(1) + "px over the first 100",
      };
    }
  );

  // A ball dropped onto an anchored planet of its own size, hitting at ~1500px/s into a ~19,600px/s^2 pull.
  function planetBounceScene(dy) {
    var b = PhysicsEngine.createCircle(734.3, -64 + dy, 45, false), p = PhysicsEngine.createCircle(690.2, 551.7, 45, true);
    return { bodies: [b, p], hinges: [], springs: [], frameWidth: 1476, frameHeight: 1080, edgeMode: "infinite",
      mutualGravity: true, collisionsEnabled: true, friction: 0 };
  }

  addTest(
    "Mutual Gravity: a bounce no longer makes a jump in the map where its hit moves to the next step",
    "reported as a jump along an Inspect line over two circles: the bounce's kick ran on the step's start-of-step pull past the step's own half step, so moving the hit to the next step swapped a far pull for a near one (370px apart after 147 steps)",
    function () {
      var ys = [];
      for (var k = 0; k < 1200; k++) {
        var sc = planetBounceScene(12 * k / 1200);
        for (var i = 0; i < 147; i++) PhysicsEngine.step(sc, DT);
        ys.push(sc.bodies[0].y);
      }
      var d = [];
      for (k = 1; k < ys.length; k++) d.push(Math.abs(ys[k] - ys[k - 1]));
      var med = d.slice().sort(function (a, b) { return a - b; })[d.length >> 1], jumps = 0, worst = 0;
      for (k = 1; k + 1 < d.length; k++) {
        var ratio = d[k] / Math.max(d[k - 1], d[k + 1]);
        worst = Math.max(worst, ratio);
        if (ratio > 4 && d[k] > 3 * med) jumps++;
      }
      return {
        pass: jumps === 0,
        detail: "1200 starts across two hit steps: " + jumps + " jumps; largest change vs its neighbors " + worst.toFixed(2) + "x",
      };
    }
  );

  addTest(
    "Mutual Gravity: JS engine and GPU compiler agree through a bounce on a planet",
    "the three-point pull and the hit on the step's parabola are hand-synced in physics-engine.js and both spellings of generateStepOnceGLSL. The straight drop bounces eight times, where a float32 slip in the pull after the hit once grew to 15px while double-float stayed exact",
    function () {
      // Dropped from nearly straight above the planet: it bounces on the top eight times in 147 steps.
      function straightDrop() {
        var sc = planetBounceScene(0);
        sc.bodies[0] = PhysicsEngine.createCircle(687.4, 382.1, 45, false);
        return sc;
      }
      var errs = {};
      [["bounce", function () { return planetBounceScene(5); }], ["drop", straightDrop], ["fall", function () { return planetDropScene(0.4); }]].forEach(function (c) {
        var cpu = PhysicsEngine.runTrajectory(c[1](), 147, DT);
        ["f32", "df"].forEach(function (prec) {
          errs[c[0] + " " + prec] = maxTrajectoryError(cpu, PhysicsGPU.runSceneOnGPU(c[1](), 147, prec), 147);
        });
      });
      var ok = Object.keys(errs).every(function (k) { return errs[k] < (/ df/.test(k) ? 1e-3 : 0.5); });
      return {
        pass: ok,
        detail: Object.keys(errs).map(function (k) { return k + " " + errs[k].toExponential(1) + "px"; }).join(", ") + " over 147 steps",
      };
    }
  );

  addTest(
    "Mutual Gravity off leaves the old constant-gravity behavior exactly as it was",
    "computeAccelerations replaced a hardcoded downward scalar for EVERY scene, so the default path had to come out bit-for-bit unchanged",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(400, 100, 30, false)],
        hinges: [],
      };
      var STEPS = 10;
      for (var i = 0; i < STEPS; i++) PhysicsEngine.step(scene, DT);
      // Free fall from rest, with no sideways component.
      var wantVy = 0;
      for (var k = 0; k < STEPS; k++) wantVy += PhysicsEngine.GRAVITY * DT;
      return {
        pass: Math.abs(scene.bodies[0].vy - wantVy) < 1e-9 && scene.bodies[0].vx === 0 && scene.bodies[0].x === 400,
        detail: "after " + STEPS + " steps: vy=" + scene.bodies[0].vy.toFixed(6) + " (want " + wantVy.toFixed(6) +
          "), vx=" + scene.bodies[0].vx + ", x=" + scene.bodies[0].x + " (want unmoved sideways)",
      };
    }
  );

  addTest(
    "Mutual Gravity: bodies that collide bounce, nothing welds them together",
    "Mutual Gravity used to weld touching bodies into one (merge-on-contact). That feature was retired: a collision under Mutual Gravity is now the same impulse bounce it is everywhere else, and Collisions=off is the recommended way to avoid contact altogether. This pins the retirement on the JS side: a leftover weld would hold the pair at contact forever",
    function () {
      function c(x) {
        return { type: "circle", x: x, y: 300, angle: 0, radius: 30, vx: 0, vy: 0, w: 0, isAnchored: false };
      }
      var scene = {
        mutualGravity: true,
        bodies: [c(350), c(650)], hinges: [],
      };
      scene.bodies.forEach(PhysicsEngine.computeMass);
      var a = scene.bodies[0], b = scene.bodies[1];
      var contact = a.radius + b.radius;

      var flags = [], touchedAt = null, maxSepAfterTouch = 0;
      for (var i = 0; i < 400; i++) {
        PhysicsEngine.step(scene, DT, { contactFlags: flags });
        if (touchedAt === null && flags[0]) touchedAt = i;
        if (touchedAt !== null && i > touchedAt) {
          maxSepAfterTouch = Math.max(maxSepAfterTouch, Math.hypot(b.x - a.x, b.y - a.y));
        }
      }
      // They meet at ~270px/s each, above the restitution threshold: elastic bounce.
      return {
        pass: touchedAt !== null && maxSepAfterTouch > contact + 20,
        detail: "first contact at step " + touchedAt + "; afterward they parted by up to " +
          maxSepAfterTouch.toFixed(2) + "px (they touch at " + contact + " - a weld would have held them there)",
      };
    }
  );

  addTest(
    "Mutual Gravity: a collision conserves momentum",
    "between two free bodies the pull is equal and opposite and so is the contact impulse, so a bounce under Mutual Gravity must leave the pair's total momentum where it was, and must actually be a bounce, not the perfectly inelastic weld this engine used to apply",
    function () {
      // Small fast body into a big stationary one, frame off so nothing wraps.
      var scene = {
        mutualGravity: true,
        bodies: [
          PhysicsEngine.createCircle(0, 0, 15, false),
          PhysicsEngine.createCircle(200, 0, 45, false),
        ],
        hinges: [],
      };
      var a = scene.bodies[0], b = scene.bodies[1];
      a.vx = 400;
      var pBefore = a.mass * a.vx + b.mass * b.vx;
      var flags = [], touched = false, relSpeedAfter = 0;
      for (var i = 0; i < 60; i++) {
        PhysicsEngine.step(scene, DT, { contactFlags: flags });
        if (flags[0]) touched = true;
        else if (touched && relSpeedAfter === 0) relSpeedAfter = Math.hypot(b.vx - a.vx, b.vy - a.vy);
      }
      var pAfter = a.mass * a.vx + b.mass * b.vx;
      return {
        pass: touched && Math.abs(pAfter - pBefore) / Math.abs(pBefore) < 1e-8 && relSpeedAfter > 100,
        detail: "momentum " + pBefore.toExponential(6) + " -> " + pAfter.toExponential(6) +
          "; relative speed once they parted=" + relSpeedAfter.toFixed(1) + "px/s (a weld would leave 0)",
      };
    }
  );

  addTest(
    "Mutual Gravity leaves hinged assemblies free to move",
    "a hinged pair overlaps at its shared pivot permanently, so anything that treats overlap as contact (the retired merge-on-contact did, and had to skip hinge-joined pairs to avoid it) would freeze every pendulum solid the moment Mutual Gravity was switched on",
    function () {
      // Needs a third body: two hinged links alone attract only along the hinge,
      // which the hinge cancels, so the pendulum would sit still legitimately.
      var scene = {
        mutualGravity: true,
        bodies: [
          PhysicsEngine.createLine(500, 300, 200, 0, false),
          PhysicsEngine.createLine(700, 300, 200, 0, false),
          PhysicsEngine.createCircle(500, 900, 60, true),
        ],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: -100, y: 0 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 100, y: 0 }, localAnchorB: { x: -100, y: 0 } },
        ],
      };
      // Freezing would destroy the links' RELATIVE motion; the assembly could still swing.
      var startAngleGap = scene.bodies[1].angle - scene.bodies[0].angle;
      var maxAngleChange = 0;
      for (var i = 0; i < 300; i++) {
        PhysicsEngine.step(scene, DT);
        maxAngleChange = Math.max(maxAngleChange,
          Math.abs((scene.bodies[1].angle - scene.bodies[0].angle) - startAngleGap));
      }
      return {
        pass: maxAngleChange > 0.1,
        detail: "the angle between the two links changed by up to " +
          maxAngleChange.toFixed(3) + " rad over 300 steps (a frozen assembly would hold it at 0)",
      };
    }
  );

  addTest(
    "One soft speed cap, with or without Mutual Gravity",
    "reported as an orbit dropping to a lower one on its first pass and then looking correct forever after: a close perihelion legitimately needs ~2000px/s, and a hard clamp at 1000 deleted that energy once. The cap is soft and the same for every scene: a speed under its knee is untouched and an absurd one is braked to near the cap in one step",
    function () {
      function stepAt(vy, planet) {
        var s = { mutualGravity: planet, bodies: [PhysicsEngine.createCircle(500, 0, 20, false)], hinges: [] };
        s.bodies[0].vy = vy;
        PhysicsEngine.step(s, DT);
        return Math.hypot(s.bodies[0].vx, s.bodies[0].vy);
      }
      var knee = PhysicsEngine.softSpeedCap(PhysicsEngine.MAX_SPEED).knee;
      var plainFast = stepAt(100000, false), planetFast = stepAt(100000, true), planetSlow = stepAt(3000, true);
      // Ordinary gravity adds g*dt to a speed under the knee.
      var plainSlow = stepAt(3000, false), plainGain = plainSlow - (3000 + PhysicsEngine.GRAVITY * DT);
      return {
        pass: PhysicsEngine.MAX_SPEED === 5000 && knee === 4000 && planetFast > 5000 && planetFast < 6000 &&
          Math.abs(plainFast - planetFast) < 20 && planetSlow === 3000 && Math.abs(plainGain) < 1e-9,
        detail: "brakes past " + knee + ": 100000 came out at " + plainFast.toFixed(1) + " with ordinary gravity and " + planetFast.toFixed(1) +
          " in Planet Mode; 3000 came out at " + plainSlow.toFixed(3) + " and " + planetSlow,
      };
    }
  );

  addTest(
    "Mutual Gravity: an orbit clear of the surface is a closed Kepler ellipse",
    "reported as an orbit coming out 'a very different shape' from what Kepler predicts. Widening MUTUAL_GRAVITY_SOFTENING for the bounce had put a flattened, non-inverse-square region around every body, and an orbit dipping into one precesses instead of closing: 177 degrees per lap on the reported scene. This pins the property that matters: an orbit that stays clear of the bodies themselves must close, lap after lap, at the distance Kepler says",
    function () {
      // 500px out at 0.8 of the circular speed: a wide ellipse clear of both surfaces.
      var scene = {
        mutualGravity: true,
        bodies: [
          PhysicsEngine.createCircle(1000, 400, 9, false),
          PhysicsEngine.createCircle(500, 400, 30, true),
        ],
        hinges: [],
      };

      // Closed form from the engine's own constants: compares against Kepler.
      var mu = PhysicsEngine.MUTUAL_GRAVITY_CONSTANT * PhysicsEngine.gravitationalMass(scene.bodies[1]);
      var r0 = 500, v0 = 0.8 * Math.sqrt(mu / r0), L = r0 * v0;
      scene.bodies[0].vy = v0;
      var E = v0 * v0 / 2 - mu / r0;
      var semiMajor = -mu / (2 * E);
      var ecc = Math.sqrt(Math.max(0, 1 + 2 * E * L * L / (mu * mu)));
      var keplerPeri = semiMajor * (1 - ecc);

      // Record each perihelion's distance and direction: a closed ellipse repeats
      // both, a rosette walks the direction round.
      var peris = [], prevR = null, prevPrev = null;
      for (var i = 0; i < 25 * 60; i++) {
        PhysicsEngine.step(scene, DT);
        var dx = scene.bodies[0].x - scene.bodies[1].x, dy = scene.bodies[0].y - scene.bodies[1].y;
        var r = Math.hypot(dx, dy);
        if (prevPrev !== null && prevR < prevPrev && prevR <= r) {
          peris.push({ r: prevR, ang: Math.atan2(dy, dx) * 180 / Math.PI });
        }
        prevPrev = prevR; prevR = r;
      }
      var precession = null;
      if (peris.length > 1) {
        precession = peris[1].ang - peris[0].ang;
        while (precession > 180) precession -= 360;
        while (precession < -180) precession += 360;
      }
      var distanceErr = peris.length ? Math.abs(peris[0].r - keplerPeri) : Infinity;
      return {
        pass: peris.length >= 2 && distanceErr < 5 && Math.abs(precession) < 3,
        detail: "perihelion " + (peris.length ? peris[0].r.toFixed(0) : "-") + "px against Kepler's " +
          keplerPeri.toFixed(0) + "px (off by " + distanceErr.toFixed(1) + "), precessing " +
          (precession === null ? "n/a" : precession.toFixed(1) + "° per lap") +
          " - a rosette would walk it round tens of degrees a lap",
      };
    }
  );

  addTest(
    "Mutual Gravity's softening leaves orbital distances on an exact inverse square",
    "the softening that fixed the bounce works by flattening the force near contact, so it has to be checked that it flattens ONLY there: a scene whose bodies orbit rather than collide must be completely unaffected by it",
    function () {
      function pullAt(sep) {
        function c(x) {
          return { type: "circle", x: x, y: 0, angle: 0, radius: 30, vx: 0, vy: 0, w: 0, isAnchored: false };
        }
        var scene = { mutualGravity: true,
                      bodies: [c(0), c(sep)], hinges: [] };
        scene.bodies.forEach(PhysicsEngine.computeMass);
        return PhysicsEngine.computeAccelerations(scene)[0].x;
      }
      // Halving the distance must quadruple the pull wherever they're not touching.
      var worst = 0;
      [61, 80, 150, 200, 300, 500].forEach(function (r) {
        worst = Math.max(worst, Math.abs(pullAt(r) / pullAt(r * 2) - 4));
      });
      var justClear = pullAt(60.001), justTouching = pullAt(59.999);
      return {
        pass: worst < 1e-9 && justClear > 0 && justTouching === 0,
        detail: "inverse square exact from the moment they part (worst deviation " + worst.toExponential(1) +
          ") - pull is " + justClear.toFixed(0) + " a hair clear of contact and exactly " + justTouching +
          " a hair inside it",
      };
    }
  );

  addTest(
    "Mutual Gravity never invents energy against a body it is resting on",
    "reported as a ball that bounced, stopped, and then whipped round the anchored body at rising speed. A body at rest sits a fraction of a pixel inside the surface, and the contact solver's positional correction pushes it out WITHOUT changing its velocity: free work, done in a field of ~19,600px/s^2 right at contact. Gravity turned it back into speed, the body drove deeper, the correction pushed harder: energy climbed on 401 of 900 steps. Bodies in contact now exert no mutual gravity, which is also the honest reading (the contact normal force is what answers the attraction, and the solver already supplies it)",
    function () {
      // The reported scene: a free circle falls onto an anchored one and settles.
      var scene = {
        mutualGravity: true,
        bodies: [
          PhysicsEngine.createCircle(538, 427, 30, true),
          PhysicsEngine.createCircle(907, 221, 30, false),
        ],
        hinges: [], frameWidth: 1192, frameHeight: 809,
      };
      var anchor = scene.bodies[0], ball = scene.bodies[1];
      var G = PhysicsEngine.MUTUAL_GRAVITY_CONSTANT;
      function totalEnergy() {
        var r = Math.hypot(ball.x - anchor.x, ball.y - anchor.y);
        var contact = anchor.radius + ball.radius;
        var k = G * PhysicsEngine.gravitationalMass(anchor) * ball.mass;
        // Potential matching the force law: 1/r apart, flat once touching.
        var u = r >= contact ? -k / r : -k / contact;
        return 0.5 * ball.mass * (ball.vx * ball.vx + ball.vy * ball.vy) + u;
      }
      // It must not wind up: over five minutes every bounce tops out near the first one.
      var apexes = [], prev = null, closest = Infinity;
      for (var i = 0; i < 18000; i++) {
        PhysicsEngine.step(scene, DT);
        var dx = ball.x - anchor.x, dy = ball.y - anchor.y, r = Math.hypot(dx, dy), vr = (dx * ball.vx + dy * ball.vy) / r;
        closest = Math.min(closest, r);
        if (prev !== null && prev > 0 && vr <= 0) apexes.push(r);
        prev = vr;
      }
      var lo = Math.min.apply(null, apexes), hi = Math.max.apply(null, apexes), first = apexes[0];
      // Before the fix: lodged 57.4px inside the 60px contact at 1110px/s and climbing.
      return {
        pass: closest >= 59 && apexes.length > 50 && lo > 0.8 * first && hi < 1.2 * first,
        detail: "over 5 minutes: closest " + closest.toFixed(1) + "px apart (they touch at 60); " + apexes.length + " bounces topping out between " +
          lo.toFixed(0) + " and " + hi.toFixed(0) + "px, the first at " + first.toFixed(0) + "px (it used to end lodged at 57.4px doing 1110px/s and rising)",
      };
    }
  );

  addTest(
    "Bounce Count counts contact episodes, not steps spent in contact",
    "PhysicsEngine.runBounceCounts: a body resting or sliding on a surface is touching for hundreds of consecutive steps, which a naive per-step tally would report as hundreds of bounces for what is visibly one",
    function () {
      // Set down already sliding: frictionless, it never leaves the surface.
      var scene = {
        bodies: [
          { type: "circle", x: 150, y: 570, angle: 0, isAnchored: false, radius: 20, vx: 60, vy: 0, w: 0 },
          { type: "line", x: 400, y: 600, angle: 0, isAnchored: true, length: 700, vx: 0, vy: 0, w: 0 },
        ],
        hinges: [], frameWidth: 1200, frameHeight: 800,
      };
      var STEPS = 500;
      var counts = PhysicsEngine.runBounceCounts(scene, 0, STEPS, PhysicsGPU.FIXED_DT);

      // The same run, tallied the naive way, for the contrast this is about.
      var sim = PhysicsEngine.cloneScene(scene);
      sim.bodies.forEach(PhysicsEngine.computeMass);
      var flags = [], touchingSteps = 0;
      for (var i = 0; i < STEPS; i++) {
        PhysicsEngine.step(sim, PhysicsGPU.FIXED_DT, { contactFlags: flags });
        if (flags[0]) touchingSteps++;
      }

      // Monotonic and never running ahead of the steps that have happened.
      var monotonic = true;
      for (var k = 1; k < counts.length; k++) {
        if (counts[k] < counts[k - 1] || counts[k] > k + 1) monotonic = false;
      }
      var total = counts[STEPS - 1];
      return {
        pass: monotonic && total >= 1 && total <= 5 && touchingSteps > 100,
        detail: "ball sliding along a floor: " + touchingSteps + " of " + STEPS +
          " steps in contact, reported as " + total + " bounce(s) (want a handful, not ~" + touchingSteps +
          "); running totals monotonic=" + monotonic,
      };
    }
  );

  addTest(
    "A body with nothing to collide with never registers a bounce",
    "PhysicsEngine.step's contactFlags must be rewritten each step, not accumulated: a stale true would make every later step read as still-touching",
    function () {
      var scene = {
        bodies: [{ type: "circle", x: 400, y: 200, angle: 0, isAnchored: false, radius: 20, vx: 0, vy: 0, w: 0 }],
        hinges: [], frameWidth: 1200, frameHeight: 800,
      };
      var counts = PhysicsEngine.runBounceCounts(scene, 0, 300, PhysicsGPU.FIXED_DT);
      return {
        pass: counts[299] === 0,
        detail: "lone falling circle after 300 steps: " + counts[299] + " bounces (want 0)",
      };
    }
  );

  addTest(
    "Bounce sounds and Bounce Count read off the GPU run match the JS engine's",
    "Inspect took them from a second, float64 run: past float64's resolution (tf/qf zoom) it played the bounces over a second early",
    function () {
      // Collisions on: the log's contact bits. Mutual Gravity: overlap read off the logged positions.
      function bouncing() {
        var ball = PhysicsEngine.createCircle(380, 380, 20, false);
        ball.vx = 70;
        return {
          bodies: [ball, PhysicsEngine.createLine(600, 600, 900, 0.06, true), PhysicsEngine.createLine(720, 420, 140, -0.5, false)],
          hinges: [], frameWidth: 1200, frameHeight: 800, edgeMode: "wrap",
        };
      }
      // Through the star and back; float32 and float64 drift a step apart after about 90 steps. In the bouncing
      // scene float32 parts from float64 within a few bounces, so it is compared over 150 steps and df over 300.
      function falling() {
        var probe = PhysicsEngine.createCircle(600, 250, 15, false);
        return {
          bodies: [probe, PhysicsEngine.createCircle(600, 400, 73, true)],
          hinges: [], frameWidth: 1200, frameHeight: 800, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: false,
        };
      }
      var pass = true, parts = [];
      function compare(label, start, rows) {
        var steps = rows.length;
        var events = PhysicsEngine.bounceEventsFromTrajectory(start, rows), jsEvents = PhysicsEngine.runBounceEvents(start, steps, DT);
        var counts = start.bodies.map(function (_, b) { return PhysicsEngine.bounceCountsFromTrajectory(rows, b)[steps - 1]; });
        var jsCounts = start.bodies.map(function (_, b) { return PhysicsEngine.runBounceCounts(start, b, steps, DT)[steps - 1]; });
        var same = events.join() === jsEvents.join() && counts.join() === jsCounts.join();
        if (!same || events.length < 4) pass = false;
        parts.push(label + " [" + events.join(",") + "] counts " + counts.join("/") + (same ? " = JS" : " vs JS [" + jsEvents.join(",") + "] counts " + jsCounts.join("/")));
      }
      [["bouncing", bouncing(), { f32: 150, df: 300 }], ["falling", falling(), { f32: 90, df: 90 }]].forEach(function (run) {
        ["f32", "df"].forEach(function (precision) {
          compare(run[0] + " " + precision, run[1], PhysicsGPU.runSceneOnGPU(run[1], run[2][precision], precision));
        });
      });
      // The Inspect tab's own program, at an offset point.
      var hover = bouncing();
      hover.xInput = { body: 0, property: "x" };
      hover.yInput = { body: 0, property: "y" };
      hover.output = { body: 0, property: "y" };
      var hoverRows = PhysicsGPU.runCompiledTrajectoryOnGPU(PhysicsGridCodegen.compileHoverTrajectoryGLSL(hover, 25, -15, 300), 300);
      compare("Inspect point", PhysicsGridCodegen.computeOffsetSceneNumeric(hover, 25, -15), hoverRows);
      return { pass: pass, detail: "events (steps) and final bounce counts: " + parts.join("; ") };
    }
  );

  addTest(
    "With Planet Mode and Collisions on, bounce sounds follow the real contacts",
    "bounceEventsFromTrajectory read every Planet Mode scene by bounding-circle overlap at the step's end: a swept bounce has the bodies apart again by then, so the Binary Star sample's hits were silent, and a line counted as a circle clicked on a pass that never touched",
    function () {
      function landing(collisions) {
        return {
          bodies: [PhysicsEngine.createCircle(600, 250, 15, false), PhysicsEngine.createCircle(600, 400, 40, true)],
          hinges: [], springs: [], frameWidth: 1200, frameHeight: 800, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: collisions,
        };
      }
      // Passes 87.6px clear of the line, inside the line's half-length circle.
      function flyby() {
        var ball = PhysicsEngine.createCircle(100, 150, 10, false);
        ball.vx = 4000;
        return {
          bodies: [PhysicsEngine.createLine(400, 300, 400, 0, true), ball],
          hinges: [], springs: [], frameWidth: 1200, frameHeight: 800, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: true,
        };
      }
      // Steps where some pair's contact bit turns on.
      function contactStarts(rows) {
        var events = [], was = {};
        rows.forEach(function (row, i) {
          var now = {}, fresh = false;
          for (var a = 0; a < row.length; a++) {
            for (var b = a + 1; b < row.length; b++) {
              if (!(row[a].contacts & (1 << b))) continue;
              now[a + "," + b] = true;
              if (!was[a + "," + b]) fresh = true;
            }
          }
          if (fresh) events.push(i);
          was = now;
        });
        return events;
      }
      var hitRows = PhysicsEngine.runTrajectory(landing(true), 200, DT), gpuRows = PhysicsGPU.runSceneOnGPU(landing(true), 200);
      var hits = PhysicsEngine.bounceEventsFromTrajectory(landing(true), hitRows);
      var gpuHits = PhysicsEngine.bounceEventsFromTrajectory(landing(true), gpuRows);
      var passRows = PhysicsEngine.runTrajectory(flyby(), 30, DT);
      var passEvents = PhysicsEngine.bounceEventsFromTrajectory(flyby(), passRows);
      // Collisions off: no contacts, so overlap of the logged positions still sounds.
      var ghostRows = PhysicsEngine.runTrajectory(landing(false), 200, DT);
      var ghost = PhysicsEngine.bounceEventsFromTrajectory(landing(false), ghostRows);
      function apart(i) { return i < 0 ? 150 : dist(ghostRows[i][0].x, ghostRows[i][0].y, ghostRows[i][1].x, ghostRows[i][1].y); }
      var ghostOnOverlap = ghost.every(function (e) { return apart(e) <= 55 && apart(e - 1) > 55; });
      var pass = hits.length > 0 && hits.join() === contactStarts(hitRows).join() &&
        gpuHits.length > 0 && gpuHits.join() === contactStarts(gpuRows).join() &&
        passEvents.length === 0 && contactStarts(passRows).length === 0 &&
        ghost.length > 0 && ghostOnOverlap && contactStarts(ghostRows).length === 0;
      return {
        pass: pass,
        detail: "landing, collisions on: " + hits.length + " sounds (first " + hits.slice(0, 4).join(",") + "), contacts start at " + contactStarts(hitRows).slice(0, 4).join(",") +
          "; GPU rows " + gpuHits.length + " sounds vs " + contactStarts(gpuRows).length + " contact starts; flyby past a line: " + passEvents.length +
          " sounds (want 0); collisions off: " + ghost.length + " sounds, all on overlap starts: " + ghostOnOverlap,
      };
    }
  );

  // ---- df.8 The honest version of "does df buy resolution" ----
  addTest(
    "Where float32 renders one flat color, df still tracks the float64 engine",
    "measuring the gain as \"do neighboring pixels differ\" counts quantization noise as detail: it overstated this by ~3 decades",
    function () {
      // Metric: agreement with the float64 engine, not whether adjacent pixels
      // differ (noise decorrelates from truth). samples/double_pendulum.json, hardcoded.
      var scene = {
        bodies: [
          PhysicsEngine.createLine(409, 288, 140, -1.5708, false),
          PhysicsEngine.createLine(480, 217, 140, 0, false),
        ],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 408, y: 358 }, localAnchorB: { x: -70, y: -1 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -71, y: -1 } },
        ],
        xInput: { body: 0, property: "angle" },
        yInput: { body: 1, property: "angle" },
        output: { body: 1, property: "angle" },
        frameWidth: 1192, frameHeight: 819,
      };
      var N = 6, STEPS = 150, X0 = 0.7, Y0 = -0.3, BODY = 1;
      var ref = cpuStateAt(scene, X0, Y0, STEPS, BODY);
      function rowAt(width, precision) {
        var out = [];
        for (var i = 0; i < N; i++) {
          var x = X0 + (i / (N - 1) - 0.5) * width;
          out.push(precision === "cpu"
            ? cpuStateAt(scene, x, Y0, STEPS, BODY).angle
            : gridResidualAtPoint(scene, STEPS, x, Y0, precision, BODY, ref).da);
        }
        return out;
      }
      function distinct(values) {
        var seen = {}, n = 0;
        values.forEach(function (v) { if (!(v in seen)) { seen[v] = 1; n++; } });
        return n;
      }
      function correlation(a, b) {
        var n = a.length, ma = 0, mb = 0, i;
        for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
        ma /= n; mb /= n;
        var num = 0, da = 0, db = 0;
        for (i = 0; i < n; i++) {
          var x = a[i] - ma, y = b[i] - mb;
          num += x * y; da += x * x; db += y * y;
        }
        return (da > 0 && db > 0) ? num / Math.sqrt(da * db) : NaN;
      }
      // Searched, not hardcoded: where float32 gives out depends on the scene.
      var collapsedWidth = null;
      var widths = [3e-5, 1e-5, 3e-6];
      for (var w = 0; w < widths.length && collapsedWidth === null; w++) {
        if (distinct(rowAt(widths[w], "f32")) === 1) collapsedWidth = widths[w];
      }
      if (collapsedWidth === null) {
        return { pass: false, detail: "float32 never collapsed to a single value across " + widths.join(", ") + " - this test can no longer tell the two apart" };
      }
      var dfCorr = correlation(rowAt(collapsedWidth, "df"), rowAt(collapsedWidth, "cpu"));
      // 0.5 is the floor; df reaches 1.000 here. A finer sweep costs ~30 more
      // shader compiles, too close to the WebGL context ceiling (see runFloatShader).
      return {
        pass: dfCorr > 0.5,
        detail: "across a " + collapsedWidth.toExponential(0) + "-wide row float32 has collapsed to one value; " +
          "df correlates " + dfCorr.toFixed(3) + " with the float64 engine (must be > 0.5)",
      };
    }
  );

  addTest(
    "Infinite Space lets bodies leave the frame, where the other two edge modes wrap",
    "the third edge mode. Sticky and Pac-Man both rely on PhysicsEngine.step's frame wrap happening and differ only in how the result is READ; Infinite Space is the one that turns the wrap off, in the JS engine and in the generated GLSL alike (the shader is handed no frame at all, so it emits no wrap)",
    function () {
      function fallFor(mode) {
        var scene = {
          edgeMode: mode,
          bodies: [PhysicsEngine.createCircle(500, 400, 20, false)],
          hinges: [], frameWidth: 900, frameHeight: 600,
        };
        for (var i = 0; i < 200; i++) PhysicsEngine.step(scene, DT);
        return scene.bodies[0].y;
      }
      var sticky = fallFor("sticky"), wrap = fallFor("wrap"), infinite = fallFor("infinite");
      return {
        pass: sticky < 600 && wrap < 600 && infinite > 600 && Math.abs(sticky - wrap) < 1e-9,
        detail: "after 200 steps of free fall in a 600-tall frame: sticky y=" + sticky.toFixed(1) +
          ", wrap y=" + wrap.toFixed(1) + " (both wrapped back inside), infinite y=" + infinite.toFixed(1) +
          " (kept going)",
      };
    }
  );

  addTest(
    "Infinite Space: JS engine and GPU compiler agree",
    "turning the wrap off is a change in the generated shader as well as the engine: the GPU path stops being handed a frame, so this checks the two still walk together once bodies are far outside it",
    function () {
      function build() {
        var s = {
          edgeMode: "infinite",
          bodies: [
            PhysicsEngine.createCircle(500, 400, 20, false),
            PhysicsEngine.createCircle(300, 200, 25, false),
          ],
          hinges: [], frameWidth: 900, frameHeight: 600,
        };
        s.bodies[1].vx = 240;
        return s;
      }
      var js = build(), traj = PhysicsGPU.runSceneOnGPU(build(), 150), err = 0;
      for (var i = 0; i < 150; i++) {
        PhysicsEngine.step(js, DT);
        for (var b = 0; b < js.bodies.length; b++) {
          err = Math.max(err, Math.abs(js.bodies[b].x - traj[i][b].x), Math.abs(js.bodies[b].y - traj[i][b].y));
        }
      }
      // Must actually have left the frame, or this would pass vacuously.
      var leftFrame = js.bodies[0].y > 600;
      return {
        pass: err < 0.05 && leftFrame,
        detail: "max JS-vs-GPU error " + err.toExponential(2) + "px over 150 steps, ending at y=" +
          js.bodies[0].y.toFixed(0) + " in a 600-tall frame",
      };
    }
  );

  addTest(
    "Infinite Space lets a pixel's offset start a body outside the frame",
    "the other two edge modes settle a body's STARTING position back into the frame with a mod(), so sweeping the X/Y Input far enough cycles it through the frame over and over. Infinite Space has no frame to settle into, so the mapping is linear instead, and the two implementations of that settle (generateGridInitialStateGLSL's GLSL and computeOffsetSceneNumeric's JS) have to skip it together, or the hover preview would show a different starting scene from the pixel it is previewing",
    function () {
      function base(mode) {
        return {
          mutualGravity: false,
          bodies: [PhysicsEngine.createCircle(500, 400, 20, false)], hinges: [],
          xInput: { body: 0, property: "x" }, yInput: { body: 0, property: "y" },
          output: { body: 0, property: "y" }, frameWidth: 900, frameHeight: 600,
          edgeMode: mode,
        };
      }
      var OFFSET = 2500; // several frame-widths out
      var sticky = PhysicsGridCodegen.computeOffsetSceneNumeric(base("sticky"), OFFSET, 0).bodies[0].x;
      var wrap = PhysicsGridCodegen.computeOffsetSceneNumeric(base("wrap"), OFFSET, 0).bodies[0].x;
      var infinite = PhysicsGridCodegen.computeOffsetSceneNumeric(base("infinite"), OFFSET, 0).bodies[0].x;

      // The GPU's own start for the same pixel; gravity is y-only, so step 0's x is the start.
      var compiled = PhysicsGridCodegen.compileHoverTrajectoryGLSL(base("infinite"), OFFSET, 0, 2, "f32");
      var gpuStart = PhysicsGPU.runCompiledTrajectoryOnGPU(compiled, 2)[0][0].x;

      return {
        pass: Math.abs(infinite - 3000) < 1e-6 && sticky < 900 && wrap < 900 &&
          Math.abs(sticky - wrap) < 1e-9 && Math.abs(gpuStart - infinite) < 0.01,
        detail: "authored x=500 offset by +" + OFFSET + ": infinite starts at " + infinite.toFixed(1) +
          " (outside the 900-wide frame, as asked), sticky and wrap both at " + sticky.toFixed(1) +
          " (mod'd back inside); the GPU puts the infinite one at " + gpuStart.toFixed(1),
      };
    }
  );

  addTest(
    "Infinite Space's output curve keeps every distance inside the color range",
    "with nothing wrapping a coordinate back into the frame there is no range to divide it into: mod() would report a body two frames out as barely off-center, and a plain divide would run past 1 and off the end of the colors. The sigmoid squashes the whole infinite line into [0,1]",
    function () {
      var f = PhysicsEngine.frameSigmoid;
      // Worked example: v=2 (body at y=200 in a 100-tall scene) must give ~0.9995, not 2.
      var worked = f(200 / 100);
      var center = f(0.5), top = f(0), bottom = f(1);
      var monotonic = true, bounded = true, prev = -Infinity;
      for (var v = -50; v <= 50; v += 0.25) {
        var y = f(v);
        if (y < prev) monotonic = false;
        if (!(y >= 0 && y <= 1)) bounded = false;
        prev = y;
      }
      return {
        pass: Math.abs(worked - 0.9995) < 5e-4 && Math.abs(center - 0.5) < 1e-12 &&
          monotonic && bounded && top > 0 && bottom < 1,
        detail: "two frames out -> " + worked.toFixed(4) + " (spec said ~0.9995); frame center -> " +
          center.toFixed(4) + ", its edges -> " + top.toFixed(4) + " and " + bottom.toFixed(4) +
          "; monotonic and inside [0,1] across ±50 frames=" + (monotonic && bounded),
      };
    }
  );

  addTest(
    "Off-screen pointers sit on the frame edge and fade to nothing at it",
    "PhysicsHingeGeometry.offscreenPointer, where the arrow marking a body that has left the view goes, shared by the editor's playback and the fractal grid's replay panel. Two properties matter: the tip is exactly where the line from the frame's center crosses the edge, and the length reaches zero as the body arrives at that edge, so the arrow shrinks away instead of popping out of existence when the body comes back on screen",
    function () {
      var W = 900, H = 600, MAX = 70;
      function p(x, y) { return PhysicsHingeGeometry.offscreenPointer(x, y, W, H, MAX); }

      // Nothing to point at while the body is inside, including on the edge.
      var inside = p(450, 300) === null && p(899, 599) === null && p(0, 0) === null;

      // Tips land ON the boundary, on the side facing the body.
      var right = p(5000, 300), up = p(450, -400), corner = p(1350, 900);
      var onEdge = Math.abs(right.tipX - W) < 1e-9 && Math.abs(right.tipY - H / 2) < 1e-9 &&
        Math.abs(up.tipY - 0) < 1e-9 && Math.abs(up.tipX - W / 2) < 1e-9 &&
        Math.abs(corner.tipX - W) < 1e-9 && Math.abs(corner.tipY - H) < 1e-9;

      // Length: zero at the edge, monotonic, bounded however far out.
      var justOut = p(900.0001, 300).length;
      var monotonic = p(1000, 300).length < p(2000, 300).length &&
        p(2000, 300).length < p(50000, 300).length;
      var bounded = p(5e5, 300).length < MAX && p(5e9, 300).length < MAX;

      return {
        pass: inside && onEdge && justOut < 0.01 && monotonic && bounded,
        detail: "inside the frame gives no arrow=" + inside + "; tips on the edge=" + onEdge +
          "; a body 0.0001px out gives length " + justOut.toExponential(1) +
          ", 4100px out gives " + p(5000, 300).length.toFixed(1) +
          ", 500,000px out gives " + p(5e5, 300).length.toFixed(2) + " (never reaching " + MAX + ")",
      };
    }
  );

    // ---- Portals: what enters the front of one leaves the other, continuous in every state ----

  // The orange one faces up at (400, 400), the green one faces down at (400, 700) unless `down` says otherwise; both anchored.
  function portalScene(bodies, down) {
    down = down || {};
    return {
      mutualGravity: false,
      bodies: [
        PhysicsEngine.createPortal(400, 400, 200, 0, "orange", true),
        PhysicsEngine.createPortal(down.x === undefined ? 400 : down.x, down.y === undefined ? 700 : down.y,
          down.length || 200, down.angle === undefined ? Math.PI : down.angle, "green", true),
      ].concat(bodies),
      hinges: [], springs: [], frameWidth: 1200, frameHeight: 900, edgeMode: "infinite",
    };
  }
  function plainScene(bodies) {
    return { mutualGravity: false, bodies: bodies, hinges: [], springs: [], frameWidth: 1200, frameHeight: 900, edgeMode: "infinite" };
  }

  addTest(
    "A portal pair is transparent: a ball that enters one comes out of the other on the path it was on",
    "the orange one faces up at (400, 400), the green one down at (400, 700): a ball through both is a ball that skipped 300px. The crossing point, the overshoot past the center line and the velocity all carry over, so from the crossing step on the run equals a port-hole-free fall shifted by (0, 300), to rounding",
    function () {
      function ball() { var b = PhysicsEngine.createCircle(410, 200, 10, false); b.vx = 3; return b; }
      var withPort = portalScene([ball()]), without = plainScene([ball()]);
      var crossedAt = -1, worst = 0, speedErr = 0;
      for (var i = 0; i < 90; i++) {
        PhysicsEngine.step(withPort, DT);
        PhysicsEngine.step(without, DT);
        var a = withPort.bodies[2], b = without.bodies[0];
        if (crossedAt < 0 && a.y > 600) crossedAt = i;
        worst = Math.max(worst, Math.abs(a.x - b.x), Math.abs(a.y - (b.y + (crossedAt >= 0 ? 300 : 0))));
        speedErr = Math.max(speedErr, Math.abs(a.vx - b.vx), Math.abs(a.vy - b.vy));
      }
      return {
        pass: crossedAt > 0 && worst < 1e-6 && speedErr < 1e-6,
        detail: "came out of the green portal at step " + crossedAt + "; worst position difference from the shifted plain fall " +
          worst.toExponential(2) + "px, velocity " + speedErr.toExponential(2) + "px/s",
      };
    }
  );

  addTest(
    "A portal turns what passes it: in straight down, out straight right, the offset and overshoot kept in the exit's frame",
    "the velocity is re-expressed relative to the exit portal, so a ball falling into an up-facing one leaves a right-facing one moving right at the speed it had when it crossed. The crossing point maps along the exit's line (20px right of center in becomes 20px toward its start end, the turn being rigid), the overshoot past the center line comes out in front of it, and the share of the step spent past the crossing gets its gravity on the exit side: that share of a step's fall, straight down again, plus the travel it drove. With friction on, that share is the exit leg's own decayed gain, worked out apart from the entry leg's",
    function () {
      function at(friction) {
        var scene = portalScene([PhysicsEngine.createCircle(420, 200, 10, false)], { x: 800, y: 300, angle: Math.PI / 2 });
        var plain = plainScene([PhysicsEngine.createCircle(420, 200, 10, false)]);
        scene.friction = friction; plain.friction = friction;
        var ball = scene.bodies[2], after = null, fall = null, before = null;
        for (var i = 0; i < 90 && !after; i++) {
          before = ball.y;
          PhysicsEngine.step(scene, DT);
          PhysicsEngine.step(plain, DT);
          if (ball.x > 600) { after = { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy }; fall = plain.bodies[0]; }
        }
        if (!after) return { pass: false, detail: "the ball never came out of the right-facing portal" };
        // The plain fall is the entry-side step: the crossing instant, the overshoot past the line, and the end velocity.
        var tau = DT * (1 - (400 - before) / (fall.y - before)), over = fall.y - 400, k = PhysicsEngine.frictionRate(scene);
        // The exit leg's own gain, decayed over its own share of the step.
        var share = PhysicsEngine.GRAVITY * tau * (k > 0 ? -Math.expm1(-k * tau) / (k * tau) : 1);
        var want = { x: 800 + over - share * tau, y: 280 + share * tau, vx: fall.vy - share, vy: share };
        var err = Math.max(Math.abs(after.x - want.x), Math.abs(after.y - want.y), Math.abs(after.vx - want.vx), Math.abs(after.vy - want.vy));
        return {
          pass: err < 1e-9 && tau > 0 && tau < DT,
          detail: "friction " + friction + ": out at (" + after.x.toFixed(4) + ", " + after.y.toFixed(4) + ") moving (" + after.vx.toFixed(4) + ", " + after.vy.toFixed(4) +
            "); from the plain fall's step, " + (tau * 1000).toFixed(2) + "ms of it past the crossing: want (" + want.x.toFixed(4) + ", " + want.y.toFixed(4) +
            ") moving (" + want.vx.toFixed(4) + ", " + want.vy.toFixed(4) + "), worst difference " + err.toExponential(2),
        };
      }
      var none = at(0), some = at(0.3);
      return { pass: none.pass && some.pass, detail: none.detail + "; " + some.detail };
    }
  );

  // Bisects the start height of the ball at bodies[2] to the boundary where its crossing moves a step, and
  // compares the two sides after N steps.
  function portalTooth(name, build, N) {
    function run(startY) {
      var scene = build(startY), ball = scene.bodies[2], out = -1;
      for (var i = 0; i < N; i++) {
        PhysicsEngine.step(scene, DT);
        if (out < 0 && ball.x > 800) out = i;
      }
      return { out: out, x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy };
    }
    // Lower start (larger y) crosses earlier; find a start height either side of which the crossing step differs.
    var lo = 150, hi = 260, outLo = run(lo).out, outHi = run(hi).out;
    if (outLo < 0 || outHi < 0 || outLo === outHi) return { name: name, detail: "no tooth between the two starts (steps " + outLo + " and " + outHi + ")", pass: false };
    for (var k = 0; k < 50; k++) {
      var mid = (lo + hi) / 2;
      if (run(mid).out === outLo) lo = mid; else hi = mid;
    }
    var a = run(lo - 1e-7), b = run(hi + 1e-7);
    var dp = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)), dv = Math.max(Math.abs(a.vx - b.vx), Math.abs(a.vy - b.vy));
    return { name: name, pass: a.out !== b.out && dp < 1e-4 && dv < 1e-3, detail: name + ": tooth between steps " + a.out + " and " + b.out + " at y=" + lo.toFixed(6) + ", the two sides differ by " + dp.toExponential(2) + "px and " + dv.toExponential(2) + "px/s" };
  }

  addTest(
    "A portal pass is continuous where the crossing moves from one step to the next",
    "reported from the map as a sawtooth: the crossing step's travel was integrated whole on the entry side and then turned, so the exit side's gravity began at the next step boundary, up to a step late by an amount that grew as the start moved and reset when the crossing jumped a step. Each scene bisects the start height to the exact tooth, then compares the two sides of it after the same number of steps: under gravity, under Mutual Gravity (the outside pull taken from each side of the warp), and for a sprung pair (its own force turned with it)",
    function () {
      var exit = { x: 800, y: 300, angle: Math.PI / 2 };
      var results = [
        portalTooth("gravity", function (y) { return portalScene([PhysicsEngine.createCircle(420, y, 10, false)], exit); }, 60),
        portalTooth("mutual gravity", function (y) {
          var s = portalScene([PhysicsEngine.createCircle(420, y, 10, false)], exit);
          s.mutualGravity = true;
          return s;
        }, 90),
        portalTooth("sprung pair", function (y) {
          var s = portalScene([PhysicsEngine.createCircle(420, y, 10, false), PhysicsEngine.createCircle(420, y - 90, 10, false)], exit);
          s.springs.push({ bodyA: 2, bodyB: 3, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 5000, restLength: 90 });
          return s;
        }, 60),
      ];
      return { pass: results.every(function (r) { return r.pass; }), detail: results.map(function (r) { return r.detail; }).join("; ") };
    }
  );

  addTest(
    "Portal Warp Count and Cumulative Rotation read off a run count each pass and leave out the portals' own turn",
    "a spinning ball dropped through a pair turned a quarter apart keeps its spin, so its rotation is spin times time; the logged angle also jumps by the turn between the two portals, which is where it came out, not rotation. The GPU log carries the warp bits the map and Inspect read",
    function () {
      var spin = 3, steps = 150;
      function scene() {
        var ball = PhysicsEngine.createCircle(420, 250, 10, false);
        ball.w = spin;
        return portalScene([ball], { x: 800, y: 300, angle: Math.PI / 2 });
      }
      var want = spin * steps * DT, pass = true, parts = [];
      function check(label, rows) {
        var warps = PhysicsEngine.warpCountsFromTrajectory(rows, 2)[steps - 1];
        var turned = PhysicsEngine.rotationsFromTrajectory(scene(), rows, 2)[steps - 1];
        var raw = rows[steps - 1][2].angle - scene().bodies[2].angle;
        var ok = warps === 1 && Math.abs(turned - want) < 1e-3;
        if (!ok) pass = false;
        parts.push(label + ": " + warps + " warp(s), rotation " + turned.toFixed(4) + " (want " + want.toFixed(4) + ", the raw angle moved " + raw.toFixed(4) + ")");
        return rows.map(function (row) { return row[2].warped ? 1 : 0; }).join("");
      }
      var js = check("JS", PhysicsEngine.runTrajectory(scene(), steps, DT));
      ["f32", "df"].forEach(function (precision) {
        if (check(precision, PhysicsGPU.runSceneOnGPU(scene(), steps, precision)) !== js) {
          pass = false;
          parts.push(precision + " warped on different steps from JS");
        }
      });
      return { pass: pass, detail: parts.join("; ") };
    }
  );

  addTest(
    "The whole front face lets a ball through, the thin ends included; the back and a lone portal bounce",
    "the front half of the oval, nothing less: a ball meeting the front near a tip goes through like one meeting the middle, a ball that clears the tip entirely touches nothing, a ball onto the back bounces, and so does one onto the only portal in the scene",
    function () {
      function drop(scene, ballIndex) {
        var lowest = -Infinity, bounced = false, warped = false, prevVy = 0, prevY = scene.bodies[ballIndex].y;
        for (var i = 0; i < 90; i++) {
          PhysicsEngine.step(scene, DT);
          var b = scene.bodies[ballIndex];
          lowest = Math.max(lowest, b.y);
          if (prevVy > 50 && b.vy < 0) bounced = true;
          if (Math.abs(b.y - prevY) > 100) warped = true;
          prevVy = b.vy; prevY = b.y;
        }
        return { stayedAbove: lowest < 400, bounced: bounced, warped: warped };
      }
      var back = portalScene([PhysicsEngine.createCircle(400, 200, 10, false)]);
      back.bodies[0].angle = Math.PI; // faces down: the ball from above meets its back
      var onBack = drop(back, 2);
      // 112px off center: past the 110px tip, but the ball's own 10px reaches the tip's front.
      var onEnd = drop(portalScene([PhysicsEngine.createCircle(512, 200, 10, false)]), 2);
      // 125px: past all of that, touching nothing.
      var clear = drop(portalScene([PhysicsEngine.createCircle(525, 200, 10, false)]), 2);
      var lone = portalScene([PhysicsEngine.createCircle(400, 200, 10, false)]);
      lone.bodies.splice(1, 1);
      var alone = drop(lone, 1);
      var ok = onBack.stayedAbove && onBack.bounced && !onBack.warped && onEnd.warped && !onEnd.bounced &&
        !clear.warped && !clear.bounced && !clear.stayedAbove && alone.stayedAbove && alone.bounced;
      return {
        pass: ok,
        detail: "onto the back: bounced=" + onBack.bounced + " warped=" + onBack.warped + "; onto a rounded end's front: warped=" + onEnd.warped +
          " bounced=" + onEnd.bounced + "; clear of the end: warped=" + clear.warped + " bounced=" + clear.bounced + " fell past=" + !clear.stayedAbove +
          "; lone portal: bounced=" + alone.bounced,
      };
    }
  );

  addTest(
    "A portal's outline is its oval: a ball or a line meets the drawn shape, not a capsule",
    "the outline is two big arcs and two tip circles of half the thickness (PhysicsEngine.portalOval), within a pixel of the approved ellipse: over the thin part near an end a ball touches nothing where a capsule would have held it, a ball onto the arc gets the arc's normal, a ball at a tip the tip's, a line across the back rests on the arc, a sweep lands on the arc at the crossing instant, and a moving portal sees the same contact in its own frame",
    function () {
      function ph(angle, anchored) { var p = PhysicsEngine.createPortal(400, 400, 200, angle, "orange", anchored === undefined ? true : anchored); PhysicsEngine.computeMass(p); return p; }
      function ball(x, y, r, vx, vy) { var b = PhysicsEngine.createCircle(x, y, r, false); b.vx = vx || 0; b.vy = vy || 0; PhysicsEngine.computeMass(b); return b; }
      function line(x, y, len, angle) { var l = PhysicsEngine.createLine(x, y, len, angle, false); PhysicsEngine.computeMass(l); return l; }
      function near(a, b, tol) { return Math.abs(a - b) <= tol; }
      var o = PhysicsEngine.portalOval(200);
      var backAt95 = -o.cy + Math.sqrt(o.R * o.R - 95 * 95);
      var clear = PhysicsEngine.collidePair(ph(0), ball(495, 414, 5), DT);
      var onArc = PhysicsEngine.collidePair(ph(0), ball(495, 409, 5), DT);
      var onTip = PhysicsEngine.collidePair(ph(0), ball(513, 400, 5), DT);
      var swept = PhysicsEngine.collidePair(ph(0), ball(400, 460, 10, 0, -3000), DT);
      var halfT = PhysicsEngine.LINE_THICKNESS / 2;
      var lineOff = PhysicsEngine.collidePair(ph(0), line(400, 415 + halfT, 100, 0), DT);
      var lineOn = PhysicsEngine.collidePair(ph(0), line(400, 408 + halfT, 100, 0), DT);
      var moving = ph(0, false); moving.vx = 500;
      var inFrame = PhysicsEngine.collidePair(moving, ball(400, 419, 10, 500, 0), DT);
      var arcLen = Math.sqrt(95 * 95 + (9 + o.cy) * (9 + o.cy));
      var arcOk = !!onArc && near(onArc[0].normal.x, 95 / arcLen, 1e-9) && near(onArc[0].normal.y, (9 + o.cy) / arcLen, 1e-9) && near(onArc[0].penetration, o.R + 5 - arcLen, 1e-9);
      var tipOk = !!onTip && near(onTip[0].normal.x, 1, 1e-9) && near(onTip[0].normal.y, 0, 1e-9) && near(onTip[0].penetration, 2, 1e-9);
      var sweptOk = !!swept && near(swept[0].tHit, 40 / 3000, 1e-9) && near(swept[0].normal.y, 1, 1e-9) && near(swept[0].point.y, 410, 1e-9);
      var lineOk = !lineOff && !!lineOn && near(lineOn[0].normal.y, 1, 1e-9) && near(lineOn[0].penetration, 2, 1e-9) && near(lineOn[0].point.y, 409, 1e-9);
      var frameOk = !!inFrame && near(inFrame[0].normal.y, 1, 1e-9) && near(inFrame[0].penetration, 1, 1e-9) && near(inFrame[0].point.x, 400, 1e-9);
      var ok = backAt95 > 4 && backAt95 < 7 && !clear && arcOk && tipOk && sweptOk && lineOk && frameOk;
      return {
        pass: ok,
        detail: "back arc 95px along sits " + backAt95.toFixed(2) + "px behind the center line; ball over the thin end: " + (clear ? "HELD" : "free") +
          "; onto the arc: " + arcOk + "; at the tip: " + tipOk + "; swept: " + sweptOk + "; line across the back: " + lineOk + "; moving portal: " + frameOk,
      };
    }
  );

  addTest(
    "JS engine and GPU compiler agree on a bounce off a portal's back, in float32 and double-float",
    "the oval is written three times (physics-engine.js, and the float32 and multi-float spellings): a ball onto the back arc near an end, where the oval sits 5px lower than a capsule would, and a line dropped across the other portal's back exercise the swept circle test and the segment test in each",
    function () {
      function scene() {
        var s = portalScene([PhysicsEngine.createCircle(485, 300, 10, false), PhysicsEngine.createLine(430, 640, 80, 0, false)]);
        s.bodies[0].angle = Math.PI; // faces down: the ball from above meets its back
        s.xInput = null; s.yInput = null; s.output = { body: 2, property: "y" };
        return s;
      }
      var STEPS = 70;
      var js = PhysicsEngine.cloneScene(scene());
      js.bodies.forEach(PhysicsEngine.computeMass);
      var traj = PhysicsGPU.runSceneOnGPU(scene(), STEPS);
      var worst = 0, bounced = false, prevVy = 0;
      for (var i = 0; i < STEPS; i++) {
        PhysicsEngine.step(js, DT);
        if (prevVy > 50 && js.bodies[2].vy < 0) bounced = true;
        prevVy = js.bodies[2].vy;
        for (var b = 0; b < js.bodies.length; b++) worst = Math.max(worst, dist(js.bodies[b].x, js.bodies[b].y, traj[i][b].x, traj[i][b].y));
      }
      var ref = cpuStateAt(scene(), 0, 0, STEPS, 2);
      var dfErr = gridResidualAtPoint(scene(), STEPS, 0, 0, "df", 2, ref).err;
      var f32Err = gridResidualAtPoint(scene(), STEPS, 0, 0, "f32", 2, ref).err;
      return {
        pass: bounced && worst < 0.01 && dfErr < 1e-6 && dfErr * 20 < f32Err,
        detail: "ball bounced off the back=" + bounced + "; float32 trajectory within " + worst.toFixed(5) + "px of JS over " + STEPS +
          " steps; the grid shader's end state: df off by " + dfErr.toExponential(2) + "px, float32 by " + f32Err.toExponential(2) + "px",
      };
    }
  );

  addTest(
    "A fast rod meeting a lone portal bounces off it, front or back (JS, float32, double-float)",
    "a line not yet touching a portal gets a contact when its nearest point, carried along by its motion, reaches the oval within the step: 2000px/s rods hitting the front (spinning at 25 rad/s) and the back stop short of the center line in all three spellings, and of 200 random rods at 200-2000px/s, spinning up to 10 rad/s, at most 15 end past the far face (a rod that turns another part in first, or that a hit spins hard, can still get through)",
    function () {
      function ph() { return PhysicsEngine.createPortal(400, 400, 200, 0, "orange", true); }
      function scene() {
        var a = PhysicsEngine.createLine(400, 150, 120, 0.3, false), b = PhysicsEngine.createLine(400, 650, 120, -0.2, false);
        a.vy = PhysicsEngine.MAX_SPEED; a.w = 25; b.vy = -PhysicsEngine.MAX_SPEED;
        return { bodies: [ph(), a, b], hinges: [], edgeMode: "infinite" };
      }
      // Deepest past the center line, toward the far face, while over the portal: the front rod (1)
      // came from above, the back rod (2) from below.
      function deepest(rows) {
        var p = ph(), worst = -Infinity;
        rows.forEach(function (row) {
          [[1, 1], [2, -1]].forEach(function (rs) {
            var sd = lineSide(p, rowX(row[rs[0]]), rowY(row[rs[0]]));
            if (Math.abs(sd.t) < 100) worst = Math.max(worst, sd.n * rs[1]);
          });
        });
        return worst;
      }
      var seed = 4242;
      function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      var through = 0, TRIALS = 200;
      for (var i = 0; i < TRIALS; i++) {
        var tilt = (rnd() - 0.5) * 6, len = 20 + rnd() * 300, speed = 200 + rnd() * 1800, hole = PhysicsEngine.createPortal(0, 0, 150 + rnd() * 300, tilt, "orange", true);
        var nx = -Math.sin(tilt), ny = Math.cos(tilt), along = (rnd() - 0.5) * hole.length * 0.8, off = 60 + len / 2 + rnd() * 100, from = rnd() < 0.5 ? 1 : -1;
        var rod = PhysicsEngine.createLine(Math.cos(tilt) * along - nx * off * from, Math.sin(tilt) * along - ny * off * from, len, rnd() * Math.PI, false);
        rod.vx = nx * speed * from; rod.vy = ny * speed * from; rod.w = (rnd() - 0.5) * 20;
        var rows = PhysicsEngine.runTrajectory({ bodies: [hole, rod], hinges: [], edgeMode: "infinite" }, 90, DT), past = false;
        rows.forEach(function (row) { var sd = lineSide(hole, row[1].x, row[1].y); if (Math.abs(sd.t) < hole.length / 2 - 5 && sd.n * from > 0) past = true; });
        if (past) through++;
      }
      var js = PhysicsEngine.runTrajectory(scene(), 150, DT), f32 = PhysicsGPU.runSceneOnGPU(scene(), 150, "f32"), df = PhysicsGPU.runSceneOnGPU(scene(), 150, "df");
      var gap = 0;
      for (var s = 0; s < 150; s++) for (var b = 1; b < 3; b++) gap = Math.max(gap, Math.abs(rowX(df[s][b]) - js[s][b].x), Math.abs(rowY(df[s][b]) - js[s][b].y));
      var d = [deepest(js), deepest(f32), deepest(df)];
      return {
        pass: through <= 15 && d.every(function (v) { return v < 0; }) && gap < 1e-6,
        detail: through + " of " + TRIALS + " random fast rods ended past the far face in JS (want at most 15); front and back at the cap: deepest past the center JS " +
          d[0].toFixed(1) + ", f32 " + d[1].toFixed(1) + ", df " + d[2].toFixed(1) + "px, df within " + gap.toExponential(1) + "px of JS",
      };
    }
  );

  addTest(
    "A line going through a portal pair keeps its offset and comes out the other one (JS, float32, double-float)",
    "a leader partway through the orange portal's front has no contact with it, so four rods (140 to 300px, tilted up to 0.3 rad, up to 60px off center) warp on the same step in all three spellings, drift under 1px before it, and come out of the green one at their own offset",
    function () {
      function scene(len, tilt, off) {
        var o = PhysicsEngine.createPortal(400, 400, 200, 0, "orange", true), g = PhysicsEngine.createPortal(1200, 300, 200, Math.PI, "green", true);
        var rod = PhysicsEngine.createLine(400 + off, 360 - len / 2 * Math.cos(tilt), len, Math.PI / 2 + tilt, false);
        rod.vy = 600;
        return { bodies: [o, g, rod], hinges: [], edgeMode: "infinite" };
      }
      // Length, tilt from upright and offset along the portal; each lands on the front.
      var cases = [[140, 0.1, 60], [200, -0.25, -30], [300, 0.3, 40], [300, 0, 0]], detail = [], pass = true;
      cases.forEach(function (c) {
        var runs = { js: PhysicsEngine.runTrajectory(scene(c[0], c[1], c[2]), 40, DT), f32: PhysicsGPU.runSceneOnGPU(scene(c[0], c[1], c[2]), 40, "f32"), df: PhysicsGPU.runSceneOnGPU(scene(c[0], c[1], c[2]), 40, "df") };
        var out = Object.keys(runs).map(function (k) {
          var rows = runs[k], w = -1;
          for (var i = 0; i < rows.length && w < 0; i++) if (rows[i][2].warped) w = i;
          // Sideways drift before the warp, and the offset from the green one's center it comes out at.
          return w < 1 ? null : { step: w, shove: rowX(rows[w - 1][2]) - (400 + c[2]), out: rowX(rows[w][2]) - 1200 };
        });
        var gap = 0;
        for (var s = 0; s < 40; s++) gap = Math.max(gap, Math.abs(rowX(runs.df[s][2]) - runs.js[s][2].x), Math.abs(rowY(runs.df[s][2]) - runs.js[s][2].y));
        var ok = out.every(function (r) { return r && r.step === out[0].step && Math.abs(r.shove) < 1 && Math.abs(r.out - c[2]) < 1; }) && gap < 1e-6;
        pass = pass && ok;
        detail.push(c[0] + "px at " + c[1] + " rad, " + c[2] + "px off: " + (out[0] ? "warped at step " + out.map(function (r) { return r ? r.step : "-"; }).join("/") + ", drift " +
          out.map(function (r) { return r ? r.shove.toFixed(2) : "-"; }).join("/") + "px, out " + out.map(function (r) { return r ? r.out.toFixed(2) : "-"; }).join("/") + "px" : "no warp in JS") + ", df within " + gap.toExponential(1) + "px");
      });
      return { pass: pass, detail: "JS/f32/df, want the same warp step, under 1px of drift and the offset kept: " + detail.join("; ") };
    }
  );

  addTest(
    "A rod coming out beside the exit portal's tip meets the same contacts in JS, float32 and double-float",
    "portal-line contact is the same nearest-point test and predicted touch in all three spellings: a 160px rod dropped 105px off the orange one's center comes out by the green one's tip partly behind its center line, and for three such drops the path after the pass matches JS within 1e-6px in double-float and 0.05px in float32",
    function () {
      var drops = ["105:158", "92.7059:156.6176", "-108.6765:141.9118"], STEPS = 90, pass = true, detail = [];
      drops.forEach(function (at) {
        var authored = ShareUrl.decode("#bldr/v:1.0,body:po:0:-150:0:200!;pg:350:250:3.1416:200!;ln:" + at + ":1.4:160,edge:infi,step:90,frmw:1080,frmh:913").scene;
        var scene = PhysicsCoords.toEngineJSON(authored, authored);
        var js = PhysicsEngine.runTrajectory(scene, STEPS, DT), f32 = PhysicsGPU.runSceneOnGPU(scene, STEPS, "f32"), df = PhysicsGPU.runSceneOnGPU(scene, STEPS, "df");
        var gap = { f32: 0, df: 0 }, warp = -1;
        for (var s = 0; s < STEPS; s++) {
          if (warp < 0 && js[s][2].warped) warp = s;
          gap.f32 = Math.max(gap.f32, Math.abs(f32[s][2].x - js[s][2].x), Math.abs(f32[s][2].y - js[s][2].y));
          gap.df = Math.max(gap.df, Math.abs(rowX(df[s][2]) - js[s][2].x), Math.abs(rowY(df[s][2]) - js[s][2].y));
        }
        pass = pass && warp > 0 && gap.df < 1e-6 && gap.f32 < 0.05;
        detail.push("dropped at " + at + ": through at step " + warp + ", x at the end JS " + js[STEPS - 1][2].x.toFixed(2) + ", f32 within " + gap.f32.toExponential(1) + "px, df within " + gap.df.toExponential(1) + "px");
      });
      return { pass: pass, detail: detail.join("; ") };
    }
  );

  addTest(
    "A rod passing close by a lone portal without touching it keeps its path (JS, float32, double-float)",
    "a line not yet touching a portal gets a contact only when its nearest point, carried along by its motion, reaches the oval within the step: seven rods at 600px/s to the cap, four of them spinning at 5.5 to 9.3 rad/s, that clear the oval by 3 to 12.5px fly on as they do with collisions off, with no contact in any spelling",
    function () {
      // Portal angle; rod length, angle and spin; velocity; position.
      var passes = [[0.00671, 104.24, 2.93899, 0, -569.62, 221.68, 491.876, 201.054], [1.61291, 65.243, 1.82952, 0, -775.81, 13.958, 678.046, 497.383],
        [2.11329, 155.67, 2.0789, 0, -803.08, -66.685, 672.73, 528.29], [2.84855, 71.719, 0.68877, -5.5287, -1019.28, 2065.96, 806.267, -212.013],
        [1.75454, 80.023, 0.12291, -8.5112, 1823.44, -644.109, -182.593, 399.58], [2.39571, 120.67, 2.09145, 6.0473, -1476.35, 1696.19, 919.14, -87.183],
        [2.4737, 147.51, 1.15089, -9.2878, -1176.97, -2062.81, 625.65, 1067.162]];
      var STEPS = 40, pass = true, detail = [];
      passes.forEach(function (p) {
        function scene(collide) {
          var ph = PhysicsEngine.createPortal(400, 400, 200, p[0], "orange", true), rod = PhysicsEngine.createLine(p[6], p[7], p[1], p[2], false);
          rod.w = p[3]; rod.vx = p[4]; rod.vy = p[5];
          return { bodies: [ph, rod], hinges: [], springs: [], edgeMode: "infinite", collisionsEnabled: collide };
        }
        var free = PhysicsEngine.runTrajectory(scene(false), STEPS, DT);
        // Its clearance on that free path, sampled along the rod and through each step.
        var o = PhysicsEngine.portalOval(200), cs = Math.cos(p[0]), sn = Math.sin(p[0]), clear = Infinity;
        for (var s = 0; s < STEPS; s++) {
          var a = s ? free[s - 1][1] : { x: p[6], y: p[7], angle: p[2] }, b = free[s][1];
          for (var q = 0; q < 20; q++) for (var u = 0; u <= 20; u++) {
            var f = q / 20, ang = a.angle + (b.angle - a.angle) * f, l = (u / 20 - 0.5) * p[1];
            var wx = a.x + (b.x - a.x) * f + Math.cos(ang) * l - 400, wy = a.y + (b.y - a.y) * f + Math.sin(ang) * l - 400;
            clear = Math.min(clear, PhysicsEngine.portalFeature(o, wx * cs + wy * sn, wy * cs - wx * sn).d - PhysicsEngine.LINE_THICKNESS / 2);
          }
        }
        var runs = { js: PhysicsEngine.runTrajectory(scene(true), STEPS, DT), f32: PhysicsGPU.runSceneOnGPU(scene(true), STEPS, "f32"), df: PhysicsGPU.runSceneOnGPU(scene(true), STEPS, "df") };
        var off = {}, touched = false;
        Object.keys(runs).forEach(function (k) {
          off[k] = 0;
          runs[k].forEach(function (row, s) {
            if (row[1].contacts) touched = true;
            off[k] = Math.max(off[k], Math.abs(rowX(row[1]) - free[s][1].x), Math.abs(rowY(row[1]) - free[s][1].y));
          });
        });
        pass = pass && clear > 1 && !touched && off.js === 0 && off.df < 1e-6 && off.f32 < 0.05;
        detail.push(clear.toFixed(1) + "px clear: " + (touched ? "a contact" : "no contact") + ", off the free path JS " + off.js.toExponential(1) + ", f32 " + off.f32.toExponential(1) + ", df " + off.df.toExponential(1) + "px");
      });
      return { pass: pass, detail: detail.join("; ") };
    }
  );

  addTest(
    "A wider exit portal spreads the crossing point by the length ratio, and leaves the speed alone",
    "20px off center into a 200px portal comes out 40px off center of a 400px one, on the far side of its center (the turn is rigid); the overshoot past the line and the velocity are carried over unscaled",
    function () {
      var scene = portalScene([PhysicsEngine.createCircle(420, 200, 10, false)], { length: 400 });
      var plain = plainScene([PhysicsEngine.createCircle(420, 200, 10, false)]);
      var ball = scene.bodies[2], after = null, fall = null;
      for (var i = 0; i < 90 && !after; i++) {
        PhysicsEngine.step(scene, DT);
        PhysicsEngine.step(plain, DT);
        if (ball.y > 600) { after = { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy }; fall = plain.bodies[0]; }
      }
      if (!after) return { pass: false, detail: "the ball never came out" };
      var ok = Math.abs(after.x - 440) < 1e-9 && Math.abs(after.y - (fall.y + 300)) < 1e-9 && Math.abs(after.vx) < 1e-9 && Math.abs(after.vy - fall.vy) < 1e-9;
      return {
        pass: ok,
        detail: "out at (" + after.x.toFixed(3) + ", " + after.y.toFixed(3) + ") at vy=" + after.vy.toFixed(3) + ": want x=440, y=" + (fall.y + 300).toFixed(3) +
          " (the plain fall's overshoot) and vy=" + fall.vy.toFixed(3),
      };
    }
  );

  addTest(
    "A chain tied to the background bounces off the front; a free chain goes through whole, led by its first body",
    "a portal takes a body only when nothing holds it to the background: a world hinge or spring anywhere in its chain, or an anchored member, keeps it out. A free chain follows its leader, the lowest member that is no hinge child, and is carried as one piece; a trailing member reaching the front on its own bounces like anything else",
    function () {
      // A ball sprung to a point above it, dropped onto the front: tethered, so the front is a wall.
      var tied = portalScene([PhysicsEngine.createCircle(400, 300, 10, false)]);
      tied.springs.push({ bodyA: null, bodyB: 2, localAnchorA: { x: 400, y: 100 }, localAnchorB: { x: 0, y: 0 }, stiffness: 5000, restLength: 300 });
      var tiedLowest = -Infinity;
      for (var i = 0; i < 120; i++) { PhysicsEngine.step(tied, DT); tiedLowest = Math.max(tiedLowest, tied.bodies[2].y); }
      // Two balls joined by a spring, the leader (the lower index) below: it crosses and takes the other along.
      function pair() { return [PhysicsEngine.createCircle(400, 300, 10, false), PhysicsEngine.createCircle(400, 200, 10, false)]; }
      var spring = { bodyA: 0, bodyB: 1, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 5000, restLength: 100 };
      var free = portalScene(pair()), plain = plainScene(pair());
      free.springs.push({ bodyA: 2, bodyB: 3, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 5000, restLength: 100 });
      plain.springs.push(spring);
      var carried = null;
      for (var j = 0; j < 120 && !carried; j++) {
        PhysicsEngine.step(free, DT);
        PhysicsEngine.step(plain, DT);
        if (free.bodies[2].y > 600) {
          carried = 0;
          [2, 3].forEach(function (b) {
            var got = free.bodies[b], want = plain.bodies[b - 2];
            carried = Math.max(carried, Math.abs(got.x - want.x), Math.abs(got.y - (want.y + 300)), Math.abs(got.vx - want.vx), Math.abs(got.vy - want.vy));
          });
        }
      }
      // The same pair the other way up: the trailing member meets the front first and bounces.
      var trailing = portalScene([PhysicsEngine.createCircle(400, 200, 10, false), PhysicsEngine.createCircle(400, 300, 10, false)]);
      trailing.springs.push({ bodyA: 2, bodyB: 3, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 5000, restLength: 100 });
      var trailingLowest = -Infinity;
      for (var k = 0; k < 36; k++) { PhysicsEngine.step(trailing, DT); trailingLowest = Math.max(trailingLowest, trailing.bodies[3].y); }
      var ok = tiedLowest < 400 && carried !== null && carried < 1e-6 && trailingLowest < 400;
      return {
        pass: ok,
        detail: "tethered ball's lowest y=" + tiedLowest.toFixed(1) + " (want above 400); free pair carried together: " +
          (carried === null ? "never came out" : "worst difference from the shifted plain pair " + carried.toExponential(2)) +
          "; trailing member's lowest y=" + trailingLowest.toFixed(1) + " (want above 400)",
      };
    }
  );

  addTest(
    "JS engine and GPU compiler agree on a portal pass, in float32 and double-float",
    "the front test, the crossing test and the exit mapping are written three times (physics-engine.js, and the float32 and multi-float spellings in generateStepOnceGLSL): a turn through a right-facing exit exercises every term of the mapping, and a float32 stage left in the df chain shows up as an error ~1000x larger",
    function () {
      function scene() {
        var s = portalScene([PhysicsEngine.createCircle(420, 200, 10, false)], { x: 800, y: 300, angle: Math.PI / 2 });
        s.xInput = null; s.yInput = null; s.output = { body: 2, property: "y" };
        return s;
      }
      var STEPS = 70;
      var js = PhysicsEngine.cloneScene(scene());
      js.bodies.forEach(PhysicsEngine.computeMass);
      var traj = PhysicsGPU.runSceneOnGPU(scene(), STEPS);
      var worst = 0;
      for (var i = 0; i < STEPS; i++) {
        PhysicsEngine.step(js, DT);
        for (var b = 0; b < js.bodies.length; b++) worst = Math.max(worst, dist(js.bodies[b].x, js.bodies[b].y, traj[i][b].x, traj[i][b].y));
      }
      var ref = cpuStateAt(scene(), 0, 0, STEPS, 2);
      var dfErr = gridResidualAtPoint(scene(), STEPS, 0, 0, "df", 2, ref).err;
      var f32Err = gridResidualAtPoint(scene(), STEPS, 0, 0, "f32", 2, ref).err;
      var cameOut = js.bodies[2].x > 800;
      return {
        pass: cameOut && worst < 0.01 && dfErr < 1e-6 && dfErr * 20 < f32Err,
        detail: "ball out of the right-facing portal=" + cameOut + "; float32 trajectory within " + worst.toFixed(5) + "px of JS over " + STEPS +
          " steps; the grid shader's end state: df off by " + dfErr.toExponential(2) + "px, float32 by " + f32Err.toExponential(2) + "px",
      };
    }
  );

  addTest(
    "JS engine and GPU compiler agree on a portal pass under Mutual Gravity, with a sprung pair",
    "the exit-side re-integration tells a chain's own forces (turned with it) from the outside pull (taken at each side of the warp, from every body outside the chain): the shader builds that pull from its own Mutual Gravity terms, so a sprung pair drawn into an anchored portal has to come out where the JS engine puts it, in float32 and double-float",
    function () {
      function scene() {
        var s = portalScene([PhysicsEngine.createCircle(420, 230, 10, false), PhysicsEngine.createCircle(420, 150, 10, false)], { x: 800, y: 300, angle: Math.PI / 2 });
        s.mutualGravity = true;
        s.springs.push({ bodyA: 2, bodyB: 3, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 5000, restLength: 80 });
        s.xInput = null; s.yInput = null; s.output = { body: 2, property: "y" };
        return s;
      }
      var STEPS = 70;
      var js = PhysicsEngine.cloneScene(scene());
      js.bodies.forEach(PhysicsEngine.computeMass);
      var traj = PhysicsGPU.runSceneOnGPU(scene(), STEPS);
      var worst = 0, outAt = -1;
      for (var i = 0; i < STEPS; i++) {
        PhysicsEngine.step(js, DT);
        if (outAt < 0 && js.bodies[2].x > 800) outAt = i;
        for (var b = 2; b < 4; b++) worst = Math.max(worst, dist(js.bodies[b].x, js.bodies[b].y, traj[i][b].x, traj[i][b].y));
      }
      var ref = cpuStateAt(scene(), 0, 0, STEPS, 2);
      var dfErr = gridResidualAtPoint(scene(), STEPS, 0, 0, "df", 2, ref).err;
      return {
        pass: outAt >= 0 && worst < 0.02 && dfErr < 1e-6,
        detail: "leader out of the exit at step " + outAt + "; float32 trajectory within " + worst.toFixed(5) + "px of JS over " + STEPS +
          " steps; the grid shader's end state in df off by " + dfErr.toExponential(2) + "px",
      };
    }
  );

  // A portal turning in place: hinged to the background at its center, set spinning.
  function spinPortal(scene, index, angle, w) {
    var p = scene.bodies[index];
    p.isAnchored = false; p.angle = angle; p.w = w;
    scene.hinges.push({ bodyA: null, bodyB: index, localAnchorA: { x: p.x, y: p.y }, localAnchorB: { x: 0, y: 0 } });
    scene.bodies.forEach(PhysicsEngine.computeMass);
    return scene;
  }

  addTest(
    "A moving exit portal hands over its own motion: what leaves it carries the spot's velocity, and its spin",
    "velocity and spin are kept relative to the portals as they stood at the crossing instant, so a spinning exit (hinged at its center, turning at 3 rad/s) adds the velocity of the spot the ball leaves from, w x r, to what a still exit standing at that instant's angle gives, moves the landing by that velocity over the rest of the step, and hands the ball its spin. A still pair adds nothing, so every earlier scene is untouched",
    function () {
      var OMEGA = 3, STEPS = 60;
      function scene(angle, spinning) {
        var s = portalScene([PhysicsEngine.createCircle(420, 200, 10, false)], { x: 800, y: 300, angle: angle });
        if (spinning) spinPortal(s, 1, angle, OMEGA);
        s.bodies.forEach(PhysicsEngine.computeMass);
        return s;
      }
      var spin = scene(Math.PI / 2, true), Q = spin.bodies[1], passAt = -1, before = null;
      for (var i = 0; i < STEPS && passAt < 0; i++) {
        before = { y: spin.bodies[2].y, angle: Q.angle, vx: Q.vx, vy: Q.vy, w: Q.w };
        PhysicsEngine.step(spin, DT);
        if (spin.bodies[2].x > 600) passAt = i + 1;
      }
      if (passAt < 0) return { pass: false, detail: "the ball never came out of the spinning exit" };
      var ball = spin.bodies[2];
      // The crossing fraction, from the ball's plain fall over that step: the pass only changed where it landed.
      var fall = plainScene([PhysicsEngine.createCircle(420, 200, 10, false)]);
      fall.bodies.forEach(PhysicsEngine.computeMass);
      for (var j = 0; j < passAt; j++) PhysicsEngine.step(fall, DT);
      var f0 = 400 - before.y, f1 = 400 - fall.bodies[0].y, lambda = f0 / (f0 - f1), tau = (1 - lambda) * DT;
      var angleAt = before.angle + (Q.angle - before.angle) * lambda, wAt = before.w + (Q.w - before.w) * lambda;
      // The ball fell 20px right of the orange's center, so it left the green 20px from its center: w x r there.
      var rx = -20 * Math.cos(angleAt), ry = -20 * Math.sin(angleAt);
      var spotVx = before.vx + (Q.vx - before.vx) * lambda - wAt * ry, spotVy = before.vy + (Q.vy - before.vy) * lambda + wAt * rx;
      // The still twin: the green anchored where the spinner stood at the crossing instant.
      var still = scene(angleAt, false);
      for (var k = 0; k < passAt; k++) PhysicsEngine.step(still, DT);
      var twin = still.bodies[2];
      var dvx = ball.vx - twin.vx, dvy = ball.vy - twin.vy;
      var velocityOk = Math.abs(dvx - spotVx) < 0.02 && Math.abs(dvy - spotVy) < 0.02;
      var placeErr = dist(ball.x, ball.y, twin.x + spotVx * tau, twin.y + spotVy * tau), placeOk = placeErr < 1e-3;
      var spinOk = Math.abs(ball.w - wAt) < 1e-9 && twin.w === 0;
      return {
        pass: wAt > 2 && lambda > 0 && lambda < 1 && velocityOk && placeOk && spinOk,
        detail: "pass at step " + passAt + ", " + (lambda * 100).toFixed(1) + "% into it, the exit turning at " + wAt.toFixed(3) + " rad/s; the ball left " + Math.hypot(spotVx, spotVy).toFixed(2) +
          "px/s faster than from the still twin, (" + dvx.toFixed(3) + ", " + dvy.toFixed(3) + ") against the spot's (" + spotVx.toFixed(3) + ", " + spotVy.toFixed(3) +
          "), landing that much further on over the rest of the step to " + placeErr.toExponential(1) + "px, spinning at " + ball.w.toFixed(3) + " (twin " + twin.w + ")",
      };
    }
  );

  addTest(
    "A portal that sweeps over a resting ball throws it out of the other at the sweep's speed, spinning the other way",
    "the entry side of the same rule: what comes out is the ball's velocity relative to the spot that crossed it. Reported from a map with a swinging portal: a ball it swept up came out of the still one at its own near-zero speed, pointing back into the face it had just left, and the pair traded it back and forth for twenty steps",
    function () {
      var OMEGA = 3, STEPS = 30;
      var s = spinPortal(portalScene([PhysicsEngine.createCircle(480, 400, 10, false)]), 0, 0.9 * Math.PI, OMEGA);
      var ball = s.bodies[2], green = s.bodies[1], passAt = -1, outward = 0, awayAfter = true, lastF = 0;
      for (var i = 0; i < STEPS; i++) {
        var bx = ball.x, by = ball.y;
        PhysicsEngine.step(s, DT);
        var f = (ball.y - green.y) * -Math.cos(green.angle) + (ball.x - green.x) * Math.sin(green.angle);
        if (passAt < 0 && dist(bx, by, ball.x, ball.y) > 100) { passAt = i + 1; outward = ball.vy; lastF = f; }
        else if (passAt > 0 && i + 1 <= passAt + 5) { if (f <= lastF) awayAfter = false; lastF = f; }
      }
      // The face swept down through the ball at 3 rad/s x ~80px while the ball fell at ~80px/s: ~160px/s between them.
      return {
        pass: passAt > 0 && outward > 100 && awayAfter && Math.abs(ball.w + OMEGA) < 0.01,
        detail: "swept up at step " + passAt + ", out of the still exit at " + outward.toFixed(1) + "px/s (want over 100; its own fall was ~80), moving away from it through the next 5 steps=" +
          awayAfter + ", spinning at " + ball.w.toFixed(3) + " (want " + (-OMEGA) + ")",
      };
    }
  );

  addTest(
    "JS engine and GPU compiler agree on a pass through a moving portal, in float32 and double-float",
    "the portals' own velocity at the crossing spots, and the spin handed over, are written three times as well: a spinning entry and a spinning exit, each hinged at its center, exercise the subtraction and the addition in both shader spellings",
    function () {
      var OMEGA = 3;
      function exitSpins() {
        var s = spinPortal(portalScene([PhysicsEngine.createCircle(420, 200, 10, false)], { x: 800, y: 300, angle: Math.PI / 2 }), 1, Math.PI / 2, OMEGA);
        s.xInput = null; s.yInput = null; s.output = { body: 2, property: "y" };
        return s;
      }
      function entrySpins() {
        var s = spinPortal(portalScene([PhysicsEngine.createCircle(480, 400, 10, false)]), 0, 0.9 * Math.PI, OMEGA);
        s.xInput = null; s.yInput = null; s.output = { body: 2, property: "y" };
        return s;
      }
      function check(make, steps) {
        var js = PhysicsEngine.cloneScene(make());
        js.bodies.forEach(PhysicsEngine.computeMass);
        var traj = PhysicsGPU.runSceneOnGPU(make(), steps);
        var worst = 0, passAt = -1;
        for (var i = 0; i < steps; i++) {
          var bx = js.bodies[2].x, by = js.bodies[2].y;
          PhysicsEngine.step(js, DT);
          if (passAt < 0 && dist(bx, by, js.bodies[2].x, js.bodies[2].y) > 100) passAt = i + 1;
          for (var b = 0; b < js.bodies.length; b++) worst = Math.max(worst, dist(js.bodies[b].x, js.bodies[b].y, traj[i][b].x, traj[i][b].y));
        }
        var ref = cpuStateAt(make(), 0, 0, steps, 2);
        return { passAt: passAt, worst: worst, dfErr: gridResidualAtPoint(make(), steps, 0, 0, "df", 2, ref).err };
      }
      var out = check(exitSpins, 55), into = check(entrySpins, 30);
      return {
        pass: out.passAt > 0 && into.passAt > 0 && out.worst < 0.05 && into.worst < 0.05 && out.dfErr < 1e-5 && into.dfErr < 1e-5,
        detail: "spinning exit: pass at step " + out.passAt + ", float32 within " + out.worst.toFixed(5) + "px of JS over 55 steps, df end state off by " + out.dfErr.toExponential(2) +
          "px; spinning entry: pass at step " + into.passAt + ", float32 within " + into.worst.toFixed(5) + "px over 30 steps, df off by " + into.dfErr.toExponential(2) + "px",
      };
    }
  );

  // Reported from the map: two free portals sprung together, spinning and accelerating, and a fast ball.
  function sprungPortalScene(mutualGravity) {
    var authored = ShareUrl.decode("#map/v:1.0,body:ci:-188.9961:222.414:0:30;po:-292.1328:-62.0696:-.028:131.4327;pg:187.1642:309.2142:-.0684:133.4833,sprg:1:2:66.2561:-.4076:-64.1772:.052:5300:140,xinp:0.vx,yinp:0.vy,outp:0.y,edge:infi,mgrv:t,coll:f,step:50,frmw:1003,frmh:1092").scene;
    var scene = PhysicsCoords.toEngineJSON(authored, authored);
    scene.bodies.forEach(PhysicsEngine.computeMass);
    scene.mutualGravity = mutualGravity;
    return scene;
  }

  // Bisects along a map segment to the boundary where the pass moves a step, and compares the two sides.
  function movingPortalSides(scene) {
    var STEPS = 50, A = [1382.46685, 534.076349], B = [2055.203987, 528.069767];
    function run(t) {
      var s = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t), ball = s.bodies[0], passStep = -1;
      for (var i = 0; i < STEPS; i++) {
        var px = ball.x, py = ball.y;
        PhysicsEngine.step(s, DT);
        if (passStep < 0 && dist(px, py, ball.x, ball.y) > 150) passStep = i + 1;
      }
      return { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy, passStep: passStep };
    }
    var lo = 0, hi = 0.2, loStep = run(lo).passStep, hiStep = run(hi).passStep;
    if (loStep < 0 || hiStep < 0 || loStep === hiStep) return null;
    for (var it = 0; it < 60; it++) { var mid = (lo + hi) / 2; if (run(mid).passStep === loStep) lo = mid; else hi = mid; }
    var a = run(lo), b = run(hi);
    return { steps: loStep + "->" + hiStep, dp: dist(a.x, a.y, b.x, b.y), dv: Math.hypot(b.vx - a.vx, b.vy - a.vy) };
  }

  addTest(
    "A pass through a moving portal is continuous where the crossing moves from one step to the next",
    "reported from the map as a sawtooth 50px tall after 50 steps: the hand-over took the portals' velocity, spin and turn from the end of the step, while they spin at 6 rad/s and gain 20px/s a step from their spring, so the handed-over velocity was off by the time left after the crossing, resetting at each step. Both portals are now taken as they stood at the crossing instant and what passes flies from its exit spot for the rest of the step. Bisected to the boundary where the pass moves a step, the two sides must agree to rounding with the spring alone. Under Mutual Gravity the ball's own pull on the portals is still taken from where it started the step, which leaves a small mismatch",
    function () {
      var spring = movingPortalSides(sprungPortalScene(false)), mutual = movingPortalSides(sprungPortalScene(true));
      function show(r) { return r ? "pass " + r.steps + ": the sides differ by " + r.dp.toExponential(2) + "px and " + r.dv.toExponential(2) + "px/s" : "no boundary found"; }
      return {
        pass: !!spring && !!mutual && spring.dp < 1e-6 && spring.dv < 1e-6 && mutual.dp < 1.5,
        detail: "spring alone, " + show(spring) + " (want rounding; was 29px); under Mutual Gravity, " + show(mutual) + " (want under 1.5px; was 47px)",
      };
    }
  );

  addTest(
    "JS engine and GPU compiler agree on a pass between two moving portals, in float32 and double-float",
    "the crossing-instant state of both portals (pose, velocity and spin interpolated through the step, the turn between them, the exit spot) and the flight from that spot are in both shader spellings as well: the reported sprung pair under Mutual Gravity, collisions off, followed through the pass at one map point",
    function () {
      var STEPS = 25, WX = 1700, WY = 530;
      var scene = sprungPortalScene(true);
      var js = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, WX, WY);
      var traj = PhysicsGPU.runCompiledTrajectoryOnGPU(PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, WX, WY, STEPS, "f32"), STEPS);
      var worst = 0, passAt = -1;
      for (var i = 0; i < STEPS; i++) {
        var px = js.bodies[0].x, py = js.bodies[0].y;
        PhysicsEngine.step(js, DT);
        if (passAt < 0 && dist(px, py, js.bodies[0].x, js.bodies[0].y) > 150) passAt = i + 1;
        for (var b = 0; b < 3; b++) worst = Math.max(worst, dist(js.bodies[b].x, js.bodies[b].y, traj[i][b].x, traj[i][b].y));
      }
      var ref = cpuStateAt(scene, WX, WY, STEPS, 0);
      var dfErr = gridResidualAtPoint(scene, STEPS, WX, WY, "df", 0, ref).err;
      return {
        pass: passAt > 0 && worst < 0.05 && dfErr < 1e-5,
        detail: "pass at step " + passAt + "; float32 within " + worst.toFixed(5) + "px of JS over " + STEPS + " steps, the df end state off by " + dfErr.toExponential(2) + "px",
      };
    }
  );

  // ---- Friction: a share of speed lost per second, continuous through every leg of a step ----

  addTest(
    "Friction takes the slider's share of speed each second, settles toward a terminal speed under gravity, and at 0 is the engine with no field at all",
    "scene.friction is the share of speed lost per second: a body coasting at 1000px/s for 60 steps at 50% keeps 500px/s to rounding, its fall approaches a terminal speed by the same exponential, and 0 steps bit for bit like a scene with no friction key through a bounce and a portal pass. The engine clamps the field and reads garbage as 0",
    function () {
      var f = 0.5, k = -Math.log(1 - f), E = Math.exp(-k * DT), phi = -Math.expm1(-k * DT) / (k * DT);
      var coast = plainScene([PhysicsEngine.createCircle(100, 100, 10, false)]);
      coast.friction = f; coast.bodies[0].vx = 1000;
      for (var i = 0; i < 60; i++) PhysicsEngine.step(coast, DT);
      var wantVx = 1000, wantVy = 0;
      for (var n = 0; n < 60; n++) { wantVx = wantVx * E; wantVy = wantVy * E + PhysicsEngine.GRAVITY * DT * phi; }
      function build(withKey) {
        var s = portalScene([PhysicsEngine.createCircle(420, 200, 10, false), PhysicsEngine.createCircle(300, 100, 12, false), PhysicsEngine.createLine(300, 500, 300, 0.1, true)], { x: 800, y: 300, angle: Math.PI / 2 });
        if (withKey) s.friction = 0;
        return s;
      }
      var a = build(true), b = build(false), same = true, passed = false;
      for (var j = 0; j < 300; j++) {
        PhysicsEngine.step(a, DT); PhysicsEngine.step(b, DT);
        if (a.bodies[2].x > 800) passed = true;
        for (var q = 0; q < a.bodies.length; q++) {
          if (a.bodies[q].x !== b.bodies[q].x || a.bodies[q].y !== b.bodies[q].y || a.bodies[q].vx !== b.bodies[q].vx || a.bodies[q].vy !== b.bodies[q].vy || a.bodies[q].w !== b.bodies[q].w) same = false;
        }
      }
      var clamped = PhysicsEngine.frictionOf({ friction: 5 }) === PhysicsEngine.FRICTION_MAX && PhysicsEngine.frictionOf({ friction: -1 }) === 0 &&
        PhysicsEngine.frictionOf({ friction: "x" }) === 0 && PhysicsEngine.frictionOf({}) === 0 && PhysicsEngine.frictionRate({}) === 0;
      return {
        pass: Math.abs(coast.bodies[0].vx - wantVx) < 1e-9 && Math.abs(coast.bodies[0].vy - wantVy) < 1e-9 && same && passed && clamped,
        detail: "after 1s at 50%: vx=" + coast.bodies[0].vx.toFixed(9) + " (want " + wantVx.toFixed(9) + "), vy=" + coast.bodies[0].vy.toFixed(6) + " (want " + wantVy.toFixed(6) +
          "); friction 0 against no key over 300 steps with a bounce and a pass (passed=" + passed + "): identical=" + same + "; clamps and garbage=" + clamped,
      };
    }
  );

  addTest(
    "A friction leg composes: a step split anywhere gives the whole step, a leg run backwards undoes it, and a zero-length leg is the identity",
    "the leg is the exact solution of dv/dt = a - k v, so the two legs either side of a contact, or the entry and exit legs of a portal pass, add up to one leg below the speed cap, and a hit body's second leg, which runs backwards once the hit is past mid-step, must undo exactly what the first overran. tRest is 0 for every untouched body every step, so dt = 0 must hand the velocity back untouched, not NaN",
    function () {
      var seed = 7, worst = 0, worstBack = 0, identity = true;
      function rnd() { seed = (seed * 48271) % 2147483647; return seed / 2147483647; }
      function adv(x, y, dt, ax, ay, k) { return PhysicsEngine.advanceVelocity(x, y, dt, ax, ay, 1e9, k); }
      for (var i = 0; i < 2000; i++) {
        var vx = (rnd() - 0.5) * 3000, vy = (rnd() - 0.5) * 3000, ax = (rnd() - 0.5) * 20000, ay = (rnd() - 0.5) * 20000, k = rnd() * 4.7, t1 = rnd() * DT;
        var one = adv(vx, vy, DT, ax, ay, k), mid = adv(vx, vy, t1, ax, ay, k), two = adv(mid.x, mid.y, DT - t1, ax, ay, k);
        worst = Math.max(worst, Math.hypot(two.x - one.x, two.y - one.y) / Math.max(1, Math.hypot(one.x, one.y)));
        var back = adv(mid.x, mid.y, -t1, ax, ay, k);
        worstBack = Math.max(worstBack, Math.hypot(back.x - vx, back.y - vy) / Math.max(1, Math.hypot(vx, vy)));
        var same = adv(vx, vy, 0, ax, ay, k);
        if (same.x !== vx || same.y !== vy) identity = false;
      }
      return { pass: worst < 1e-12 && worstBack < 1e-12 && identity, detail: "2000 random splits: worst relative difference " + worst.toExponential(2) + "; run back to the start, worst " + worstBack.toExponential(2) + "; dt = 0 returns the input bit for bit=" + identity };
    }
  );

  addTest(
    "Friction reaches every shader build and every copy of a scene, and at 0 leaves the shader text without it",
    "the rate is threaded by hand into each libraryGLSL call (the builder's Play trajectory, the map's grid preamble, the hover and Inspect trajectory); a missed one compiles and runs frictionless, so Play, the map and Inspect would quietly disagree. cloneScene, the share link and the authored JSON must keep the field as well, since the bounce tally and the sounds step a clone",
    function () {
      var scene = portalScene([PhysicsEngine.createCircle(420, 200, 10, false)], { x: 800, y: 300, angle: Math.PI / 2 });
      scene.xInput = { body: 2, property: "x" }; scene.yInput = { body: 2, property: "y" }; scene.output = { body: 2, property: "y" };
      var bare = PhysicsEngine.cloneScene(scene);
      delete bare.friction;
      scene.friction = 0.25;
      var k = PhysicsEngine.frictionRate(scene);
      function has(src) { return src.indexOf("const float FRICTION = " + PhysicsGPU.fnum(k) + ";") !== -1; }
      var traj32 = PhysicsGPU.compileSceneToTrajectoryGLSL(scene, 10, "f32").fragmentSource, trajDf = PhysicsGPU.compileSceneToTrajectoryGLSL(scene, 10, "df").fragmentSource;
      var hover32 = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, 0, 0, 10, "f32").fragmentSource, hoverDf = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, 0, 0, 10, "df").fragmentSource;
      var grid = PhysicsGPU.libraryGLSL("df", PhysicsEngine.frictionRate(scene));
      function hasDf(src) { return /const MF DF_FRICTION = /.test(src) && /DF_FRICTION_STEP_DECAY/.test(src) && /dfFrictionPhi/.test(src); }
      var reach = has(traj32) && hasDf(trajDf) && has(hover32) && hasDf(hoverDf) && has(grid) && hasDf(grid);
      // The whole-step factors at three and four words come from an exact rational series: their words must sum to exp(-x).
      var x = k * DT, words = ["tf", "qf"].every(function (p) {
        if (!PhysicsDF.isSupported(p)) return true;
        PhysicsDF.usePrecision(p);
        var decls = PhysicsGPUDF.frictionDecls(k), sum = {};
        decls.split("\n").forEach(function (l) { var m = /DF_FRICTION_STEP_(\w+) = vec\d\(([^)]*)\)/.exec(l); if (m) sum[m[1]] = m[2].split(",").map(Number).reduce(function (a, b) { return a + b; }, 0); });
        return Math.abs(sum.DECAY - Math.exp(-x)) < 5e-16 && Math.abs(sum.PHI + Math.expm1(-x) / x) < 5e-16;
      });
      PhysicsDF.usePrecision("df");
      var zero32 = PhysicsGPU.compileSceneToTrajectoryGLSL(bare, 10, "f32").fragmentSource, zeroDf = PhysicsGPU.compileSceneToTrajectoryGLSL(bare, 10, "df").fragmentSource;
      bare.friction = 0;
      var clean = !/FRICTION|frictionPhi/.test(zero32) && !/FRICTION|dfFriction/.test(zeroDf) &&
        PhysicsGPU.compileSceneToTrajectoryGLSL(bare, 10, "f32").fragmentSource === zero32 && PhysicsGPU.compileSceneToTrajectoryGLSL(bare, 10, "df").fragmentSource === zeroDf;
      var clone = PhysicsEngine.cloneScene(scene).friction === 0.25 && PhysicsGridCodegen.computeOffsetSceneNumeric(scene, 0, 0).friction === 0.25;
      var link = ShareUrl.encodeScene(scene).join(","), back = ShareUrl.decode("#map/v:1.0," + link).scene;
      var linkOk = /(^|,)fric:\.25(,|$)/.test(link) && back.friction === 0.25 &&
        ShareUrl.decode("#map/v:1.0," + ShareUrl.encodeScene(bare).join(",")).scene.friction === 0 && ShareUrl.encodeScene(bare).join(",").indexOf("fric") === -1;
      var refused = false;
      try { ShareUrl.decode("#map/v:1.0," + link.replace("fric:.25", "fric:lots")); } catch (e) { refused = true; }
      return {
        pass: reach && words && clean && clone && linkOk && refused,
        detail: "FRICTION in the Play, hover and grid preambles, f32 and df=" + reach + "; tf and qf whole-step factors sum to exp(-x)=" + words + "; friction 0 and no key compile to the same text with no friction in it=" + clean +
          "; cloneScene and the offset scene keep it=" + clone + "; the link carries fric: and omits it at 0=" + linkOk + "; a non-number is refused=" + refused,
      };
    }
  );

  addTest(
    "JS engine and GPU compiler agree with friction on: a bounce, and a pass between two moving portals, in float32 and double-float",
    "the leg is spelled three times (physics-engine.js, and the float32 and multi-float advanceVelocity): a ball bouncing on a tilted line exercises the split legs, and the reported sprung pair the entry and exit legs of a transport whose velocity map is affine; the multi-float series and its precomputed whole-step factors must land where Math.expm1 puts the JS engine",
    function () {
      function bounce() {
        var s = plainScene([PhysicsEngine.createLine(400, 600, 700, 0.15, true), PhysicsEngine.createCircle(380, 300, 20, false)]);
        s.friction = 0.3; s.xInput = null; s.yInput = null; s.output = { body: 1, property: "y" };
        return s;
      }
      var STEPS = 90, js = PhysicsEngine.cloneScene(bounce());
      js.bodies.forEach(PhysicsEngine.computeMass);
      var traj = PhysicsGPU.runSceneOnGPU(bounce(), STEPS), worst = 0, bounced = false;
      for (var i = 0; i < STEPS; i++) {
        var vyBefore = js.bodies[1].vy;
        PhysicsEngine.step(js, DT);
        if (vyBefore > 0 && js.bodies[1].vy < 0) bounced = true;
        worst = Math.max(worst, dist(js.bodies[1].x, js.bodies[1].y, traj[i][1].x, traj[i][1].y));
      }
      var dfErr = gridResidualAtPoint(bounce(), STEPS, 0, 0, "df", 1, cpuStateAt(bounce(), 0, 0, STEPS, 1)).err;
      var scene = sprungPortalScene(false);
      scene.friction = 0.3;
      var S2 = 25, WX = 1700, WY = 530, js2 = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, WX, WY);
      var traj2 = PhysicsGPU.runCompiledTrajectoryOnGPU(PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, WX, WY, S2, "f32"), S2), worst2 = 0, passAt = -1;
      for (var j = 0; j < S2; j++) {
        var px = js2.bodies[0].x, py = js2.bodies[0].y;
        PhysicsEngine.step(js2, DT);
        if (passAt < 0 && dist(px, py, js2.bodies[0].x, js2.bodies[0].y) > 150) passAt = j + 1;
        for (var b = 0; b < 3; b++) worst2 = Math.max(worst2, dist(js2.bodies[b].x, js2.bodies[b].y, traj2[j][b].x, traj2[j][b].y));
      }
      var dfErr2 = gridResidualAtPoint(scene, S2, WX, WY, "df", 0, cpuStateAt(scene, WX, WY, S2, 0)).err;
      return {
        pass: bounced && worst < 0.01 && dfErr < 1e-6 && passAt > 0 && worst2 < 0.05 && dfErr2 < 1e-5,
        detail: "bounce (happened=" + bounced + "): float32 within " + worst.toFixed(5) + "px of JS over " + STEPS + " steps, the df end state off by " + dfErr.toExponential(2) +
          "px; moving portals: pass at step " + passAt + ", float32 within " + worst2.toFixed(5) + "px over " + S2 + " steps, df off by " + dfErr2.toExponential(2) + "px",
      };
    }
  );

  addTest(
    "In double-float, friction costs a paired body nothing a free one does not see: the whole-step and zero-length legs skip the series bit for bit",
    "dfFrictionLeg hands the whole-step leg a precomputed pair and a zero leg the identity, so a body in a collision pair that never touches (vPre at the whole step, vPost at none of it) lands on the same bits as the same scene with collisions off, where only vFull runs. Two circles far apart, friction 0.5, 60 steps, compared bitwise in df and to a few ulps in float32",
    function () {
      function scene(collisions) {
        var s = plainScene([PhysicsEngine.createCircle(300, 200, 20, false), PhysicsEngine.createCircle(900, 200, 20, false)]);
        s.friction = 0.5; s.collisionsEnabled = collisions; s.bodies[0].vx = 40; s.bodies[1].vx = -40;
        s.xInput = null; s.yInput = null; s.output = { body: 0, property: "y" };
        return s;
      }
      var STEPS = 60, dfOn = PhysicsGPU.runSceneOnGPU(scene(true), STEPS, "df"), dfOff = PhysicsGPU.runSceneOnGPU(scene(false), STEPS, "df");
      var f32On = PhysicsGPU.runSceneOnGPU(scene(true), STEPS, "f32"), f32Off = PhysicsGPU.runSceneOnGPU(scene(false), STEPS, "f32");
      var dfSame = true, f32Worst = 0, moved = false;
      for (var i = 0; i < STEPS; i++) {
        for (var b = 0; b < 2; b++) {
          if (dfOn[i][b].x !== dfOff[i][b].x || dfOn[i][b].y !== dfOff[i][b].y) dfSame = false;
          f32Worst = Math.max(f32Worst, Math.abs(f32On[i][b].x - f32Off[i][b].x), Math.abs(f32On[i][b].y - f32Off[i][b].y));
        }
        if (dfOn[i][0].y > 300) moved = true;
      }
      // Three words: the whole-step factors come from the exact rational series, and the longer series runs on the GPU.
      // The trajectory reads back in float32, so the JS comparison goes through the grid shader's own residual.
      var tfSame = true, tfErr = 0, tfNote = "tf not supported here";
      if (PhysicsDF.isSupported("tf")) {
        var tfOn = PhysicsGPU.runSceneOnGPU(scene(true), STEPS, "tf"), tfOff = PhysicsGPU.runSceneOnGPU(scene(false), STEPS, "tf");
        for (var j = 0; j < STEPS; j++) {
          for (var c = 0; c < 2; c++) if (tfOn[j][c].x !== tfOff[j][c].x || tfOn[j][c].y !== tfOff[j][c].y) tfSame = false;
        }
        tfErr = gridResidualAtPoint(scene(true), STEPS, 0, 0, "tf", 0, cpuStateAt(scene(true), 0, 0, STEPS, 0)).err;
        tfNote = "tf identical on and off=" + tfSame + ", the grid shader's end state off by " + tfErr.toExponential(2) + "px from JS";
      }
      return {
        pass: moved && dfSame && f32Worst < 1e-3 && tfSame && tfErr < 1e-9,
        detail: "df trajectories with collisions on and off identical over " + STEPS + " steps=" + dfSame + "; float32 differ by at most " + f32Worst.toExponential(2) + "px; " + tfNote + "; the balls fell=" + moved,
      };
    }
  );

  addTest(
    "With friction on, a portal pass is still continuous where the crossing moves from one step to the next",
    "the speed lost is worked out for the share of the step before the crossing and the share after, each on its own side's velocity, the way gravity already is; bisected to the boundary under gravity, under Mutual Gravity, for a sprung pair and through the reported moving pair, the two sides agree as closely as they do without friction",
    function () {
      var F = 0.3, exit = { x: 800, y: 300, angle: Math.PI / 2 };
      function withFriction(s) { s.friction = F; return s; }
      var results = [
        portalTooth("gravity", function (y) { return withFriction(portalScene([PhysicsEngine.createCircle(420, y, 10, false)], exit)); }, 70),
        portalTooth("mutual gravity", function (y) {
          var s = withFriction(portalScene([PhysicsEngine.createCircle(420, y, 10, false)], exit));
          s.mutualGravity = true;
          return s;
        }, 120),
        portalTooth("sprung pair", function (y) {
          var s = withFriction(portalScene([PhysicsEngine.createCircle(420, y, 10, false), PhysicsEngine.createCircle(420, y - 90, 10, false)], exit));
          s.springs.push({ bodyA: 2, bodyB: 3, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 5000, restLength: 90 });
          return s;
        }, 70),
      ];
      var moving = movingPortalSides(withFriction(sprungPortalScene(false)));
      var movingOk = !!moving && moving.dp < 1e-6 && moving.dv < 1e-6;
      return {
        pass: results.every(function (r) { return r.pass; }) && movingOk,
        detail: results.map(function (r) { return r.detail; }).join("; ") + "; moving sprung pair " +
          (moving ? "pass " + moving.steps + ": the sides differ by " + moving.dp.toExponential(2) + "px and " + moving.dv.toExponential(2) + "px/s" : "no boundary found"),
      };
    }
  );

  addTest(
    "A movie's friction uniform runs the same physics as the friction constant, in float32 and double-float",
    "a movie whose keyframes differ in friction compiles it as uniforms (libraryGLSL's frictionUniform, the multi-float series sized for the largest rate) so one program serves every frame. Fed a scene's friction it must step like the constant it replaces: bit for bit on whole steps in double-float, where both read the same whole-step factors, to the last bit through a bounce's split legs, and at 0 like the text with no friction in it; a compile that doesn't ask keeps the constants",
    function () {
      var N = 90;
      function contactFree(f) {
        var s = plainScene([PhysicsEngine.createCircle(300, 200, 20, false), PhysicsEngine.createCircle(900, 200, 20, false)]);
        s.friction = f; s.collisionsEnabled = false; s.bodies[0].vx = 40; s.bodies[1].vx = -40;
        s.xInput = null; s.yInput = null; s.output = { body: 0, property: "y" };
        return s;
      }
      function bounce(f) {
        var s = plainScene([PhysicsEngine.createLine(400, 600, 700, 0.15, true), PhysicsEngine.createCircle(380, 300, 20, false)]);
        s.friction = f; s.xInput = null; s.yInput = null; s.output = { body: 1, property: "y" };
        return s;
      }
      function compile(build, f, p, uniform) {
        return uniform ? PhysicsGPU.compileSceneToTrajectoryGLSL(build(f), N, p, { frictionUniform: true }) : PhysicsGPU.compileSceneToTrajectoryGLSL(build(f), N, p);
      }
      // The trajectory reads back in float32, so a last-bit change in df can show as one float32 step.
      function f32Step(v) { return Math.pow(2, Math.floor(Math.log2(Math.max(Math.abs(v), 1e-30))) - 23); }
      function compare(a, b) {
        var out = { worst: 0, steps: 0, same: true, finite: true };
        for (var i = 0; i < N; i++) {
          for (var j = 0; j < a[i].length; j++) {
            ["x", "y", "angle"].forEach(function (c) {
              var u = a[i][j][c], v = b[i][j][c];
              if (!isFinite(u) || !isFinite(v)) out.finite = false;
              if (u !== v) out.same = false;
              out.worst = Math.max(out.worst, Math.abs(u - v));
              out.steps = Math.max(out.steps, Math.abs(u - v) / f32Step(u));
            });
          }
        }
        return out;
      }
      function close(r, extended) { return r.finite && (extended ? r.worst < 1e-6 || r.steps <= 1 : r.worst < 1e-3); }
      function gap(r) { return r.same ? "bitwise" : "off by " + r.worst.toExponential(2) + "px"; }
      var precisions = ["f32", "df"].concat(PhysicsDF.isSupported("tf") ? ["tf"] : []);
      var kinds = [{ name: "contact-free", build: contactFree, f: 0.5 }, { name: "bounce", build: bounce, f: 0.3 }];
      var ok = true, notes = [];
      try {
        precisions.forEach(function (p) {
          var extended = p !== "f32", parts = [];
          kinds.forEach(function (kind) {
            var constant = compile(kind.build, kind.f, p, false), uniform = compile(kind.build, kind.f, p, true);
            var src = constant.fragmentSource, usrc = uniform.fragmentSource;
            var keepsConstants = (extended ? /const MF DF_FRICTION = /.test(src) : src.indexOf("const float FRICTION") !== -1) &&
              !/uniform (float FRICTION|MF DF_FRICTION)/.test(src) && !("uniforms" in constant) &&
              PhysicsGPU.compileSceneToTrajectoryGLSL(kind.build(kind.f), N, p, { frictionUniform: false }).fragmentSource === src;
            var oneProgram = usrc.indexOf(extended ? "uniform MF DF_FRICTION;" : "uniform float FRICTION;") !== -1 && !/const (float FRICTION|MF DF_FRICTION)/.test(usrc) &&
              [0, 0.3, 0.5].every(function (f) { return compile(kind.build, f, p, true).fragmentSource === usrc; }) &&
              canonicalJSON(uniform.uniforms) === canonicalJSON(PhysicsGPU.frictionUniforms(p, kind.f));
            var withConstant = PhysicsGPU.runCompiledTrajectoryOnGPU(constant, N), withUniform = PhysicsGPU.runCompiledTrajectoryOnGPU(uniform, N);
            uniform.uniforms = PhysicsGPU.frictionUniforms(p, 0);
            var uniformAtZero = PhysicsGPU.runCompiledTrajectoryOnGPU(uniform, N), constantAtZero = PhysicsGPU.runSceneOnGPU(kind.build(0), N, p);
            var same = compare(withConstant, withUniform), zero = compare(constantAtZero, uniformAtZero), took = compare(withUniform, uniformAtZero).worst > 1;
            var match = kind.name === "contact-free" && extended ? same.same && same.finite : close(same, extended);
            var turned = kind.name !== "bounce";
            for (var i = 1; i < N && !turned; i++) if (withConstant[i][1].y < withConstant[i - 1][1].y) turned = true;
            if (!(keepsConstants && oneProgram && match && close(zero, extended) && took && turned)) ok = false;
            parts.push(kind.name + " " + gap(same) + ", at 0 " + gap(zero) + (took ? "" : ", no effect from the uniform") + (turned ? "" : ", never bounced") +
              (keepsConstants ? "" : ", the default compile lost its constants") + (oneProgram ? "" : ", the uniform text varies with friction or its uniforms are wrong"));
          });
          notes.push(p + ": " + parts.join("; "));
        });
      } finally {
        PhysicsDF.usePrecision("df");
      }
      return { pass: ok, detail: notes.join(" | ") + " (uniform against constant over " + N + " steps, every body's x, y and angle)" };
    }
  );

  addTest(
    "The fractal grid's per-pixel codegen carries a free hinged chain through a portal as one piece",
    "the grid builds each pixel's scene symbolically (generateGridInitialStateGLSL) and steps it with the shared loop, with the chain's transport emitted per member: a hinged pair of lines, the parent leading and the child trailing above it, has to be carried through the turned exit as one piece and match the JS engine for that pixel. Compared through the steps around the pass: a trailing member lands behind the exit and meets its back, and the hinge solver's reply to that is not what this test is about",
    function () {
      var STEPS = 80, WORLD_X = 9, AFTER = 8;
      var scene = portalScene([
        PhysicsEngine.createLine(400, 200, 60, 0, false),
        PhysicsEngine.createLine(400, 140, 60, 0, false),
      ], { x: 800, y: 300, angle: Math.PI / 2 });
      // The parent's pin sits 60px above its center, on the child's center: the child trails the fall.
      scene.hinges.push({ bodyA: 2, bodyB: 3, localAnchorA: { x: 0, y: -60 }, localAnchorB: { x: 0, y: 0 } });
      scene.xInput = { body: 2, property: "x" }; scene.yInput = null; scene.output = { body: 2, property: "y" };
      var compiled = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, WORLD_X, 0, STEPS, "f32");
      var traj = PhysicsGPU.runCompiledTrajectoryOnGPU(compiled, STEPS);
      var js = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, WORLD_X, 0);
      var worst = 0, outAt = -1, parentAt = null, childAt = null, angleTurn = null;
      for (var i = 0; i < STEPS && (outAt < 0 || i <= outAt + AFTER); i++) {
        PhysicsEngine.step(js, PhysicsGPU.FIXED_DT);
        for (var b = 2; b < 4; b++) worst = Math.max(worst, dist(js.bodies[b].x, js.bodies[b].y, traj[i][b].x, traj[i][b].y));
        if (outAt < 0 && js.bodies[2].x > 800) {
          outAt = i;
          parentAt = { x: js.bodies[2].x, y: js.bodies[2].y };
          childAt = { x: js.bodies[3].x, y: js.bodies[3].y };
          angleTurn = js.bodies[3].angle;
        }
      }
      // The child was 60px above the parent; the turn through the right-facing exit (by its angle less the
      // entry's, plus pi: 3pi/2 here) puts it 60px behind, at the parent's height.
      var carried = childAt !== null && Math.abs(childAt.x - (parentAt.x - 60)) < 1e-6 && Math.abs(childAt.y - parentAt.y) < 1e-6;
      return {
        pass: outAt >= 0 && carried && worst < 0.05 && Math.abs(angleTurn - 3 * Math.PI / 2) < 1e-6,
        detail: "parent out of the exit at step " + outAt + ", child carried along=" + carried + " (parent at " +
          (parentAt ? parentAt.x.toFixed(2) + ", " + parentAt.y.toFixed(2) : "n/a") + ", child at " +
          (childAt ? childAt.x.toFixed(2) + ", " + childAt.y.toFixed(2) : "n/a") + "), both turned by " + (angleTurn === null ? "n/a" : angleTurn.toFixed(4)) +
          " (want 3pi/2); worst JS/GPU disagreement " + worst.toFixed(5) + "px through " + AFTER + " steps past the pass, at worldX=" + WORLD_X,
      };
    }
  );

  addTest(
    "A portal pass is not an edge: Sticky Edges play on through it, and still stop at a real edge later",
    "reported from the map: a replay froze at the pass. The sticky stop, in the grid shader and in findWrapStopStep alike, took any jump of over half the frame in one step for an edge wrap, and a portal moves a body that far. Both now read the step's own wrap flags (PhysicsEngine.step's wrapFlags, the shader's g_wrapDx/Dy, carried in the trajectory's sentinel column), so a pass is a pass and the run goes on until the ball really leaves the frame",
    function () {
      // The reported scene: the pass jumps 554px across an 1104px frame; the ball then drifts off the left edge.
      var scene = {
        mutualGravity: false, edgeMode: "sticky", frameWidth: 1104, frameHeight: 862,
        bodies: [
          PhysicsEngine.createCircle(279.19, 240.21, 30, false),
          PhysicsEngine.createPortal(429.38, 644.51, 262.1112, 0.2538, "orange", true),
          PhysicsEngine.createPortal(808.16, 562.04, 79.2456, 5.3053, "green", true),
        ],
        hinges: [], springs: [], xInput: null, yInput: null, output: { body: 0, property: "y" },
      };
      var STEPS = 200;
      var initial = scene.bodies.map(function (b) { return { x: b.x, y: b.y, angle: b.angle }; });
      var watched = PhysicsHingeGeometry.wrapWatchedBodyIndices(scene);
      // The first big jump the step did not flag as a wrap is the pass; the first flagged step is the real exit.
      function passStep(rows) {
        for (var i = 1; i < rows.length; i++) {
          var a = rows[i][0], b = rows[i - 1][0], jump = dist(a.x, a.y, b.x, b.y);
          if (!a.wrapX && !a.wrapY && jump > 100) return { step: i + 1, jump: jump };
        }
        return null;
      }
      function exitStep(rows) {
        for (var i = 0; i < rows.length; i++) if (rows[i][0].wrapX || rows[i][0].wrapY) return i + 1;
        return -1;
      }
      var js = PhysicsEngine.runTrajectory(scene, STEPS, DT), gpu = PhysicsGPU.runSceneOnGPU(scene, STEPS);
      var jsStop = PhysicsHingeGeometry.findWrapStopStep(js, watched, 0, scene.frameWidth, scene.frameHeight, initial, DT);
      var gpuStop = PhysicsHingeGeometry.findWrapStopStep(gpu, watched, 0, scene.frameWidth, scene.frameHeight, initial, DT);
      var jsPass = passStep(js), gpuPass = passStep(gpu), leftAt = exitStep(js), gpuLeftAt = exitStep(gpu);
      var ok = jsPass && gpuPass && jsPass.step === gpuPass.step && jsPass.jump > scene.frameWidth / 2 && leftAt > jsPass.step + 20 && gpuLeftAt === leftAt &&
        jsStop && gpuStop && jsStop.step === leftAt - 1 && gpuStop.step === jsStop.step;
      return {
        pass: ok,
        detail: "pass at step " + (jsPass ? jsPass.step + ", a " + jsPass.jump.toFixed(0) + "px jump" : "none") + " (GPU " + (gpuPass ? gpuPass.step : "none") +
          "), unflagged; the ball leaves the frame at step " + leftAt + " (GPU " + gpuLeftAt + "), and the stop lands at " + (jsStop ? jsStop.step : "none") +
          " (GPU " + (gpuStop ? gpuStop.step : "none") + ")",
      };
    }
  );

  addTest(
    "A shared link carries both portals with their colors, and refuses a second of either",
    "share-url.js: a portal's shape code is its color (po, pg), so the editor can tell which one is missing; two of a color would leave the pair undefined",
    function () {
      var scene = portalScene([PhysicsEngine.createCircle(420, 200, 10, false)]);
      scene.xInput = null; scene.yInput = null; scene.output = null;
      var back = ShareUrl.decode("#" + ShareUrl.encode({ page: "bldr", scene: scene })).scene;
      var ports = back.bodies.filter(function (b) { return b.type === "portal"; });
      var colors = ports.map(function (b) { return b.color; }).join(",");
      var sameShape = ports.every(function (b) { return b.length === 200 && b.isAnchored; });
      var refused = null;
      try { ShareUrl.decode("#bldr/v:1.0,body:po:0:0:0:200!;po:0:300:3.1416:200!,frmw:900,frmh:600"); } catch (err) { refused = err.message; }
      return {
        pass: colors === "orange,green" && sameShape && /second/.test(refused || ""),
        detail: "portals came back as " + colors + " with their length and anchoring=" + sameShape + "; two orange ones: " + (refused ? "refused (" + refused + ")" : "ACCEPTED"),
      };
    }
  );

    // ---- Pair Outputs: average of two bodies, and distance between them (PhysicsEngine.computeOutputValue) ----

  function twoBallScene(edgeMode, ax, ay, bx, by) {
    var scene = {
      edgeMode: edgeMode,
      frameWidth: 800, frameHeight: 600, hinges: [],
      bodies: [PhysicsEngine.createCircle(ax, ay, 10, false), PhysicsEngine.createCircle(bx, by, 10, false)],
    };
    scene.bodies.forEach(PhysicsEngine.computeMass);
    return scene;
  }

  addTest(
    "A two-body Output averages the pair, and a one-body Output still reads exactly what it always did",
    "PhysicsEngine.computeOutputValue is the single definition of what an Output means: physics-ui.js's playback color, fractal-grid.js's instant preview and the grid shader's GLSL are all written against it, so the one-body case has to come through it completely unchanged or every existing scene shifts color",
    function () {
      var scene = twoBallScene("wrap", 100, 200, 700, 500);
      var cases = [
        ["one body, y", { body: 0, bodyB: null, property: "y" }, 200],
        ["one body, x", { body: 0, bodyB: null, property: "x" }, 100],
        ["pair, avg y", { body: 0, bodyB: 1, property: "y" }, 350],
        ["pair, avg x", { body: 0, bodyB: 1, property: "x" }, 400],
        // Pairing a body with itself is just that body, not a double count.
        ["self-paired", { body: 0, bodyB: 0, property: "y" }, 200],
      ];
      var bad = cases.filter(function (c) {
        return Math.abs(PhysicsEngine.computeOutputValue(scene, c[1]) - c[2]) > 1e-9;
      });
      var detail = cases.map(function (c) {
        return c[0] + "=" + PhysicsEngine.computeOutputValue(scene, c[1]).toFixed(1) + " (want " + c[2] + ")";
      }).join("; ");
      return { pass: bad.length === 0, detail: detail };
    }
  );

  addTest(
    "Distance Apart takes the short way round when the frame wraps",
    "without this, a Pac-Man scene's distance Output jumps the width of the frame the instant either body crosses an edge: for a pair that never actually moved apart. That is a discontinuity in the exact quantity the grid is a picture of, and on a toroidal world the shortest separation IS the distance. Infinite Space has no edges to go round, so there it stays the plain one.",
    function () {
      // 100 and 700 on an 800-wide frame: 600 apart the long way, 200 the short way.
      var wrapped = PhysicsEngine.computeOutputValue(twoBallScene("wrap", 100, 300, 700, 300), { body: 0, bodyB: 1, property: "distance" });
      var sticky = PhysicsEngine.computeOutputValue(twoBallScene("sticky", 100, 300, 700, 300), { body: 0, bodyB: 1, property: "distance" });
      var infinite = PhysicsEngine.computeOutputValue(twoBallScene("infinite", 100, 300, 700, 300), { body: 0, bodyB: 1, property: "distance" });
      // A plain 3-4-5, nowhere near an edge, must be untouched by any of it.
      var plain = PhysicsEngine.computeOutputValue(twoBallScene("infinite", 100, 200, 400, 600), { body: 0, bodyB: 1, property: "distance" });
      // The color range: the antipode on a torus is HALF a frame per axis.
      var maxWrap = PhysicsEngine.outputDistanceMax(twoBallScene("wrap", 0, 0, 0, 0));
      var maxInf = PhysicsEngine.outputDistanceMax(twoBallScene("infinite", 0, 0, 0, 0));
      var ok = Math.abs(wrapped - 200) < 1e-9 && Math.abs(sticky - 200) < 1e-9 &&
        Math.abs(infinite - 600) < 1e-9 && Math.abs(plain - 500) < 1e-9 &&
        Math.abs(maxWrap - 500) < 1e-9 && Math.abs(maxInf - 1000) < 1e-9;
      var detail = "same pair: wrap=" + wrapped + ", sticky=" + sticky + ", infinite=" + infinite +
        " (want 200/200/600); 3-4-5 pair=" + plain + " (want 500); range max wrap=" + maxWrap +
        " (want 500, the half-frame diagonal), infinite=" + maxInf + " (want 1000, the full one)";
      return { pass: ok, detail: detail };
    }
  );

  addTest(
    "Closest Basin reads the nearest basin, the short way round only under Pac-Man Warp, and keeps its basins through a link and a Play/Reset",
    "basins are fixed points in scene.basins; the Output is the index of the nearest one, which the grid shader repeats in GLSL",
    function () {
      var scene = twoBallScene("sticky", 100, 300, 700, 300);
      scene.basins = [{ x: 750, y: 300, color: 0 }, { x: 300, y: 300, color: 1 }];
      scene.xInput = { body: 1, property: "x" }; scene.yInput = { body: 1, property: "y" };
      scene.output = { body: 0, bodyB: null, property: "basin" };
      var sticky = PhysicsEngine.computeOutputValue(scene, scene.output);
      // 100 is 200 from 300, and 150 from 750 the short way round an 800-wide frame.
      scene.edgeMode = "wrap";
      var wrapped = PhysicsEngine.computeOutputValue(scene, scene.output);
      var none = PhysicsEngine.closestBasin({ bodies: [] }, 0, 0);
      var authored = PhysicsCoords.toAuthoredJSON(scene);
      var linked = PhysicsCoords.toEngineJSON(ShareUrl.decode("#" + ShareUrl.encode({ page: "bldr", scene: authored })).scene, scene);
      var cloned = PhysicsEngine.cloneScene(scene);
      function same(list) {
        return JSON.stringify((list || []).map(function (b) { return [b.x, b.y, b.color]; })) === JSON.stringify([[750, 300, 0], [300, 300, 1]]);
      }
      var plain = ShareUrl.encode({ page: "bldr", scene: PhysicsCoords.toAuthoredJSON(twoBallScene("sticky", 100, 300, 700, 300)) });
      return {
        pass: sticky === 1 && wrapped === 0 && none === -1 && same(linked.basins) && linked.output.property === "basin" &&
          same(cloned.basins) && plain.indexOf("basn") === -1,
        detail: "sticky=" + sticky + " (want 1), wrap=" + wrapped + " (want 0), no basins=" + none + " (want -1); link basins " +
          JSON.stringify(linked.basins) + " output " + linked.output.property + "; clone " + JSON.stringify(cloned.basins) +
          "; a scene without basins links without a basn field: " + (plain.indexOf("basn") === -1),
      };
    }
  );

  addTest(
    "Output survives a Play/Reset round trip with its second body intact",
    "PhysicsEngine.cloneScene is what physics-ui.js round-trips the live scene through on every Play and Reset: an omitted field there silently resets mid-edit, which is how simulationSteps and edgeMode each got lost once, and a dropped bodyB would quietly turn a pair Output back into a one-body one",
    function () {
      var scene = twoBallScene("wrap", 100, 200, 700, 500);
      scene.output = { body: 0, bodyB: 1, property: "distance" };
      scene.xInput = null; scene.yInput = null;
      var round = PhysicsEngine.cloneScene(scene);
      var kept = round.output && round.output.bodyB === 1 && round.output.property === "distance";
      // A one-body Output must round-trip as one-body, not as a pair with a coerced 0.
      var single = PhysicsEngine.cloneScene(Object.assign({}, scene, { output: { body: 1, property: "y" } }));
      var stillSingle = !PhysicsEngine.isPairOutput(single.output);
      return {
        pass: kept && stillSingle,
        detail: "pair round-tripped as " + JSON.stringify(round.output) + "; a one-body Output came back as " +
          JSON.stringify(single.output) + " (isPair=" + PhysicsEngine.isPairOutput(single.output) + ")",
      };
    }
  );

  addTest(
    "Only the three real Output shapes validate, and each bad one says what's actually wrong",
    "Scene Lifespan is `{ body: null, property: \"lifespan\" }` and \"lifespan\" is deliberately in neither body-property list, so a guard that re-picked an out-of-list property rewrote it to \"x\" while body stayed null, leaving a mapping naming no body AND no run tally. The fractal page could only report that as \"missing an Output mapping\" even though one was plainly there, which is how picking Scene Lifespan broke that page.",
    function () {
      var E = PhysicsEngine, N = 3;
      var good = [
        ["scene lifespan", { body: null, bodyB: null, property: "lifespan" }],
        ["lifespan, no bodyB key at all", { body: null, property: "lifespan" }],
        ["one body", { body: 1, bodyB: null, property: "y" }],
        ["one body, no bodyB key at all", { body: 1, property: "y" }],
        ["bounce count", { body: 2, bodyB: null, property: "bounces" }],
        ["cumulative rotation", { body: 2, bodyB: null, property: "totalRotation" }],
        ["portal warps", { body: 2, property: "warps" }],
        ["closest basin", { body: 2, bodyB: null, property: "basin" }],
        ["pair average", { body: 0, bodyB: 2, property: "x" }],
        ["distance", { body: 0, bodyB: 2, property: "distance" }],
      ];
      var bad = [
        ["THE BUG: no body, not a run tally", { body: null, bodyB: null, property: "x" }],
        ["lifespan with a body set", { body: 0, property: "lifespan" }],
        ["distance without a pair", { body: 0, bodyB: null, property: "distance" }],
        ["bounces with a pair", { body: 0, bodyB: 1, property: "bounces" }],
        ["cumulative rotation with a pair", { body: 0, bodyB: 1, property: "totalRotation" }],
        ["warps with a pair", { body: 0, bodyB: 1, property: "warps" }],
        ["closest basin with a pair", { body: 0, bodyB: 1, property: "basin" }],
        ["body out of range", { body: 9, bodyB: null, property: "y" }],
        ["bodyB out of range", { body: 0, bodyB: 9, property: "x" }],
        ["no mapping at all", null],
      ];
      var wronglyRejected = good.filter(function (c) { return E.outputMappingError(c[1], N) !== null; });
      var wronglyAccepted = bad.filter(function (c) { return E.outputMappingError(c[1], N) === null; });
      var detail = wronglyRejected.length || wronglyAccepted.length
        ? "wrongly rejected: " + wronglyRejected.map(function (c) { return c[0] + " (" + E.outputMappingError(c[1], N) + ")"; }).join(", ") +
          "; wrongly accepted: " + wronglyAccepted.map(function (c) { return c[0]; }).join(", ")
        : good.length + " valid shapes accepted; " + bad.length + " invalid ones rejected, e.g. \"" +
          E.outputMappingError(bad[0][1], N) + "\" for the one that broke the page";
      return { pass: wronglyRejected.length === 0 && wronglyAccepted.length === 0, detail: detail };
    }
  );

    // ---- df.N The double-float pass must actually BUY its extra digits ----
    // Measured as: two neighboring pixels at a given zoom must end up somewhere different.
    // Measured walls at 500 steps: float32 stops resolving neighbors between 1e5 and 1e6, df past 1e12;
    // the assertions sit well inside both so this can't go flaky.
  addTest(
    "Double-float resolves pixels float32 cannot (guards against a f32 collapse in the df chain)",
    "precision is set by the weakest link: one float32 op anywhere in the df step would cost most of df's ~7 extra digits while every other df test still passed",
    function () {
      function scene() {
        return {
          bodies: [
            PhysicsEngine.createCircle(673.9, 46.1, 30, false),
            PhysicsEngine.createLine(323, 468, 300, 0.35, true),
            PhysicsEngine.createLine(903, 475, 300, -0.4, true),
            PhysicsEngine.createLine(600, 800, 900, 0, true),
          ],
          hinges: [],
          xInput: { body: 0, property: "x" }, yInput: { body: 0, property: "y" },
          output: { body: 0, property: "y" }, frameWidth: 1192, frameHeight: 819,
        };
      }
      var STEPS = 500, WX = 0.37, WY = 0.11;
      var ref = cpuStateAt(scene(), WX, WY, STEPS, 0);
      // One pixel of world distance at `oom` orders of zoom, as the grid's own scale/resolution gives it.
      function neighborSeparation(precision, oom) {
        var pixel = (900 / Math.pow(10, oom)) / 200;
        var a = gridResidualAtPoint(scene(), STEPS, WX, WY, precision, 0, ref);
        var b = gridResidualAtPoint(scene(), STEPS, WX + pixel, WY, precision, 0, ref);
        return Math.hypot(a.dx - b.dx, a.dy - b.dy);
      }
      var f32At1e6 = neighborSeparation("f32", 6);
      var dfAt1e10 = neighborSeparation("df", 10);
      var detail = "at 1e6 zoom float32 separates neighbors by " + f32At1e6.toExponential(2) +
        " (0 = cannot tell them apart, its wall is ~1e5); at 1e10 zoom df separates them by " +
        dfAt1e10.toExponential(2) + " (df's own wall measured past 1e12)";
      return { pass: f32At1e6 === 0 && dfAt1e10 > 0, detail: detail };
    }
  );

  addTest(
    "vx/vy Input offsets the body's starting velocity directly, with the same Y-axis flip x/y position get",
    "resolveOffsetTargetsNumeric's isYAxisProperty must catch \"vy\" the same way it already catches \"y\", or panning the world view \"up\" would feel backwards for a velocity link while feeling right for a position link",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(500, 300, 20, false)],
        hinges: [],
        xInput: { body: 0, property: "vx" },
        yInput: { body: 0, property: "vy" },
        output: null,
      };
      scene.bodies[0].vx = 10; scene.bodies[0].vy = -5;
      var offset = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, 100, 40);
      var b = offset.bodies[0];
      // vx: plain offset, no flip -> 10 + 100. vy: Y-axis flip -> -5 + (-40).
      var vxOk = Math.abs(b.vx - 110) < 1e-9;
      var vyOk = Math.abs(b.vy - (-45)) < 1e-9;
      // Position/angle/radius are untouched by a velocity link.
      var restUntouched = b.x === 500 && b.y === 300 && b.angle === 0 && b.radius === 20;
      var detail = "vx=" + b.vx + " (want 110), vy=" + b.vy + " (want -45), position/angle/radius unchanged=" + restUntouched;
      return { pass: vxOk && vyOk && restUntouched, detail: detail };
    }
  );

  addTest(
    "Grid codegen + step loop: a vx/vy Input offset reaches the GPU shader, not just the JS mirror",
    "vx/vy used to be baked as a compile-time literal in generateCanonicalBodyDeclarationsGLSL: a Input link to them would silently do nothing on the actual grid/Play GPU path while still working in computeOffsetSceneNumeric's JS-only hover preview",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createCircle(500, 300, 20, false)],
        hinges: [],
        xInput: { body: 0, property: "vx" },
        yInput: { body: 0, property: "vy" },
        output: null,
      };
      scene.bodies[0].vx = 5; scene.bodies[0].vy = -10;
      var STEPS = 30, WORLD_X = 150, WORLD_Y = 60;
      var jsScene = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, WORLD_X, WORLD_Y);
      for (var i = 0; i < STEPS; i++) PhysicsEngine.step(jsScene, PhysicsGPU.FIXED_DT);
      var gpuBodies = runGridSimulationAtPoint(scene, STEPS, WORLD_X, WORLD_Y);
      var posErr = Math.max(Math.abs(gpuBodies[0].x - jsScene.bodies[0].x), Math.abs(gpuBodies[0].y - jsScene.bodies[0].y));
      // No vx/vy Input at all: the offset must be exactly zero, landing on the authored (5, -10).
      var noInputScene = { bodies: [PhysicsEngine.createCircle(500, 300, 20, false)], hinges: [], xInput: null, yInput: null, output: null };
      noInputScene.bodies[0].vx = 5; noInputScene.bodies[0].vy = -10;
      var jsNoInput = PhysicsEngine.cloneScene(noInputScene);
      PhysicsEngine.computeMass(jsNoInput.bodies[0]);
      for (var j = 0; j < STEPS; j++) PhysicsEngine.step(jsNoInput, PhysicsGPU.FIXED_DT);
      var gpuNoInput = runGridSimulationAtPoint(noInputScene, STEPS, WORLD_X, WORLD_Y);
      var noInputErr = Math.max(Math.abs(gpuNoInput[0].x - jsNoInput.bodies[0].x), Math.abs(gpuNoInput[0].y - jsNoInput.bodies[0].y));
      var detail = "with vx/vy Input, after " + STEPS + " steps: position error=" + posErr.toFixed(4) +
        "px; with NO vx/vy Input (authored velocity only): position error=" + noInputErr.toFixed(4) + "px";
      return { pass: posErr < 0.05 && noInputErr < 0.05, detail: detail };
    }
  );

  addTest(
    "collisionsEnabled:false lets a body pass straight through a wall it would otherwise bounce off",
    "the Collisions toggle: step()'s detection loop is gated on PhysicsEngine.collisionsEnabled",
    function () {
      function scene(collisionsEnabled) {
        var s = {
          mutualGravity: false,
          bodies: [
            PhysicsEngine.createCircle(500, 100, 20, false),
            PhysicsEngine.createLine(500, 500, 400, 0, true),
          ],
          hinges: [],
        };
        if (collisionsEnabled !== undefined) s.collisionsEnabled = collisionsEnabled;
        return s;
      }
      var withC = scene(true), without = scene(false);
      var maxYWith = -Infinity;
      for (var i = 0; i < 120; i++) {
        PhysicsEngine.step(withC, DT);
        PhysicsEngine.step(without, DT);
        maxYWith = Math.max(maxYWith, withC.bodies[0].y);
      }
      var bouncedOff = maxYWith < 500; // never crosses the line's own y
      var passedThrough = without.bodies[0].y > 700; // well past the line, still falling freely
      var defaultIsOn = PhysicsEngine.collisionsEnabled(scene());
      var detail = "with collisions: max y reached=" + maxYWith.toFixed(1) + " (line at y=500, want bounded under it); " +
        "without: final y=" + without.bodies[0].y.toFixed(1) + " (want > 700, i.e. fell straight through); " +
        "default (field omitted)=" + (defaultIsOn ? "on" : "off");
      return { pass: bouncedOff && passedThrough && defaultIsOn, detail: detail };
    }
  );

  addTest(
    "JS engine and GPU compiler agree with collisions off (including a body that starts already overlapping)",
    "physics-gpu.js's fix is passing collisionPairs an empty array rather than a flag threaded through generateStepOnceGLSL: this proves that actually reaches the compiled shader, not just the JS engine",
    function () {
      function buildScene() {
        return {
          mutualGravity: false, collisionsEnabled: false,
          bodies: [
            PhysicsEngine.createLine(400, 560, 700, 0, true),
            PhysicsEngine.createCircle(400, 400, 30, false), // already overlapping the line at step 0
            PhysicsEngine.createLine(530, 150, 140, 0.3, false),
          ],
          hinges: [],
        };
      }
      var jsScene = buildScene();
      var gpuScene = buildScene();
      var STEPS = 100;
      var traj = PhysicsGPU.runSceneOnGPU(gpuScene, STEPS);
      for (var i = 0; i < STEPS; i++) PhysicsEngine.step(jsScene, DT);
      var row = traj[STEPS - 1];
      var maxErr = 0;
      for (var b = 0; b < jsScene.bodies.length; b++) {
        maxErr = Math.max(maxErr, Math.abs(jsScene.bodies[b].x - row[b].x), Math.abs(jsScene.bodies[b].y - row[b].y));
      }
      var fellThrough = jsScene.bodies[1].y > 700;
      var detail = "after " + STEPS + " steps: max JS/GPU position error=" + maxErr.toFixed(4) +
        "px, ball y=" + jsScene.bodies[1].y.toFixed(1) + " (started overlapping a line at y=560; want it to have fallen straight through, not stuck or bounced)";
      return { pass: maxErr < 0.01 && fellThrough, detail: detail };
    }
  );

  addTest(
    "Mutual Gravity with collisions off: the pull is continuous across the contact shell, and smooth inside it",
    "the touching-bodies rule switched the pull from ~1963px/s^2 to exactly 0 at r=contact. With collisions on that's fine (the contact solver answers for it, and the overlap lasts a step) but with collisions off nothing answers for it and bodies coast through, making the shell a step discontinuity in the field itself. Its first replacement, the uniform-density ramp G*m*r/contact^3, was continuous but turned sharply from rising to falling at the shell: a corner the fixed step catches at a different phase for every starting state, which came out as a sawtooth across neighboring pixels. The interior now meets G*m/r^2 at the shell in value, slope and curvature",
    function () {
      function pullAt(r, collisions) {
        var scene = {
          mutualGravity: true, collisionsEnabled: collisions,
          bodies: [PhysicsEngine.createCircle(0, 0, 30, false), PhysicsEngine.createCircle(r, 0, 30, false)],
          hinges: [],
        };
        PhysicsEngine.computeMass(scene);
        var acc = PhysicsEngine.computeAccelerations(scene);
        return Math.abs(acc[0].x);
      }
      var C = 60; // both radii 30
      var outside = pullAt(C + 1e-6, false);
      var inside = pullAt(C - 1e-6, false);
      var onInside = pullAt(C - 1e-6, true);
      // Continuity at the shell (the residual is the 1e-6 probe offset on the 1/r^2 curve).
      var jump = Math.abs(outside - inside);
      // Slope and curvature from one-sided differences, each side on its own branch.
      var h = 1e-3;
      var slopeOut = (pullAt(C + 2 * h, false) - pullAt(C + h, false)) / h;
      var slopeIn = (pullAt(C - h, false) - pullAt(C - 2 * h, false)) / h;
      var slopeErr = Math.abs(slopeOut - slopeIn) / Math.abs(slopeOut);
      var H = 1e-2;
      var bendOut = (pullAt(C + 3 * H, false) - 2 * pullAt(C + 2 * H, false) + pullAt(C + H, false)) / (H * H);
      var bendIn = (pullAt(C - H, false) - 2 * pullAt(C - 2 * H, false) + pullAt(C - 3 * H, false)) / (H * H);
      var bendErr = Math.abs(bendOut - bendIn) / Math.abs(bendOut);
      // The interior law itself, against its closed form at two radii.
      var GM = PhysicsEngine.MUTUAL_GRAVITY_CONSTANT *
        PhysicsEngine.gravitationalMass(PhysicsEngine.createCircle(0, 0, 30, false));
      function expected(r) {
        var u2 = (r / C) * (r / C);
        return GM * r / (C * C * C) * (15 / 4 - 27 / 8 * u2 + 5 / 8 * u2 * u2 * u2);
      }
      var lawErr = Math.max(Math.abs(pullAt(C / 2, false) / expected(C / 2) - 1),
                            Math.abs(pullAt(C / 4, false) / expected(C / 4) - 1));
      var atOrigin = pullAt(1e-9, false); // reaches zero, so no singularity
      var detail = "collisions off: pull just outside=" + outside.toFixed(4) +
        ", just inside=" + inside.toFixed(4) + " (jump=" + jump.toExponential(2) +
        "px/s^2, was ~1963 - the whole bug); slope " + slopeOut.toFixed(3) + " outside vs " +
        slopeIn.toFixed(3) + " inside (rel err=" + slopeErr.toExponential(2) + "); curvature " +
        bendOut.toFixed(4) + " vs " + bendIn.toFixed(4) + " (rel err=" + bendErr.toExponential(2) +
        "); interior law vs closed form rel err=" + lawErr.toExponential(2) +
        "; a(1e-9px)=" + atOrigin.toExponential(2) + " (no singularity); collisions ON just inside=" +
        onInside.toFixed(4) + " (want exactly 0, unchanged)";
      return {
        pass: jump < 1e-3 && slopeErr < 1e-3 && bendErr < 2e-2 && lawErr < 1e-12 && atOrigin < 1e-6 && onInside === 0,
        detail: detail,
      };
    }
  );

  addTest(
    "Mutual Gravity with collisions off: neighboring starting states no longer come out a fixed distance apart",
    "reported as 'non-continuousness' on a two-circle scene: two starts 4.7e-5px apart came out 133.9px apart, and bringing them 7 decades closer together did not shrink that gap at all - the signature of a discontinuity rather than chaos. Cause was the contact-shell cutoff above; this pins the outcome rather than the mechanism, so it fails if any future change reintroduces a branch anywhere in this path",
    function () {
      var SCENE = {
        mutualGravity: true, collisionsEnabled: false,
        bodies: [
          { type: "circle", x: 695.1829, y: 424.083, angle: 0, isAnchored: false, radius: 30, vx: -82, vy: 133, w: 0 },
          { type: "circle", x: 335.4948, y: 446.0356, angle: 0, isAnchored: false, radius: 30, vx: 126, vy: -2, w: 0 },
        ],
        hinges: [], xInput: { body: 1, property: "x" }, yInput: { body: 0, property: "y" },
        output: { body: 0, property: "y" }, frameWidth: 1099, frameHeight: 1147, edgeMode: "infinite",
      };
      var A = [-57.621353, 86.656494], B = [-57.621189, 86.656541];
      var BORDER = 0.4603957024236781; // where the old cutoff-entry step flipped, bisected
      function outputAt(t) {
        var wx = A[0] + t * (B[0] - A[0]), wy = A[1] + t * (B[1] - A[1]);
        var s = PhysicsGridCodegen.computeOffsetSceneNumeric(SCENE, wx, wy);
        PhysicsEngine.computeMass(s);
        for (var k = 0; k < 400; k++) PhysicsEngine.step(s, DT);
        return s.bodies[0].y;
      }
      var reportedGap = Math.abs(outputAt(0) - outputAt(1));
      // Refining the pair 100x closer must shrink the gap ~100x. A discontinuity holds it constant.
      function gapAt(d) { return Math.abs(outputAt(BORDER + d) - outputAt(BORDER - d)); }
      var coarse = gapAt(1e-2), fine = gapAt(1e-4), finest = gapAt(1e-6);
      var ratio1 = coarse / fine, ratio2 = fine / finest;
      var detail = "the two reported starts now land " + reportedGap.toExponential(3) +
        "px apart (was 133.9px); refining across the old border: " + coarse.toExponential(2) + " -> " +
        fine.toExponential(2) + " -> " + finest.toExponential(2) +
        "px, shrinking " + ratio1.toFixed(0) + "x then " + ratio2.toFixed(0) + "x per 100x refinement (want ~100x each; a discontinuity gives 1x)";
      return { pass: reportedGap < 0.01 && ratio1 > 50 && ratio2 > 50, detail: detail };
    }
  );

  addTest(
    "Mutual Gravity with collisions off: a pass through another body no longer turns a smooth sweep into a sawtooth",
    "reported on a scene where a 6.18px circle passes through a free 30px one: 30 samples along a 10px line came out as a sawtooth, falling for ~5 samples, then jumping back up by as much as 67px, every ~6 samples. Not a discontinuity (the jumps shrank under refinement) and not chaos (a 1/128th-size step gave a smooth line): the old interior ramp met 1/r^2 at the contact shell with a sharp corner, and each start caught that corner at a different step phase. This pins the sweep itself: no slope reversals, no sharp bends",
    function () {
      // The reported scene, in engine space (authored in a 1044x862 frame).
      var SCENE = {
        mutualGravity: true, collisionsEnabled: false,
        bodies: [
          { type: "circle", x: 480, y: 431, angle: 0, isAnchored: false, radius: 30, vx: 0, vy: 0, w: 0 },
          { type: "circle", x: 181, y: 105, angle: 0, isAnchored: false, radius: 6.1838, vx: -46, vy: 38, w: 0 },
        ],
        hinges: [], xInput: { body: 1, property: "x" }, yInput: { body: 1, property: "y" },
        output: { body: 1, property: "y" }, frameWidth: 1044, frameHeight: 862, edgeMode: "infinite",
      };
      var A = [486.519103, -395.488076], B = [495.396947, -400.099254], N = 30;
      var ys = [], closest = Infinity;
      for (var i = 0; i < N; i++) {
        var t = i / (N - 1);
        var s = PhysicsGridCodegen.computeOffsetSceneNumeric(SCENE, A[0] + t * (B[0] - A[0]), A[1] + t * (B[1] - A[1]));
        for (var k = 0; k < 200; k++) {
          PhysicsEngine.step(s, DT);
          closest = Math.min(closest, Math.hypot(s.bodies[1].x - s.bodies[0].x, s.bodies[1].y - s.bodies[0].y));
        }
        ys.push(s.bodies[1].y);
      }
      var reversals = 0, worstBend = 0;
      for (var j = 2; j < N; j++) {
        var d1 = ys[j - 1] - ys[j - 2], d2 = ys[j] - ys[j - 1];
        if ((d1 > 0) !== (d2 > 0)) reversals++;
        worstBend = Math.max(worstBend, Math.abs(d2 - d1));
      }
      // Guards the test itself: the pass must actually reach inside the shell.
      var wentInside = closest < 30 + 6.1838;
      var detail = "closest approach " + closest.toFixed(1) + "px (shell at 36.2px, so the interior was exercised=" +
        wentInside + "); across 30 samples the output's slope reversed " + reversals +
        " times (was 10) and the sharpest bend between neighbors was " + worstBend.toFixed(2) + "px (was 91.7)";
      return { pass: wentInside && reversals === 0 && worstBend < 5, detail: detail };
    }
  );

  addTest(
    "Mutual Gravity with collisions off: JS engine and GPU compiler agree through an overlapping pass",
    "the interior law is a second hand-synced pair of implementations (PhysicsEngine.computeAccelerations and its GLSL port in generateStepOnceGLSL). generateStepOnceGLSL learns collisions are off from a new argument rather than from `pairs` being empty, since the Mutual Gravity accel loop walks every body rather than the pair list: this proves that argument is actually threaded through from every caller",
    function () {
      function buildScene() {
        return {
          mutualGravity: true, collisionsEnabled: false,
          bodies: [
            PhysicsEngine.createCircle(400, 300, 30, false),
            PhysicsEngine.createCircle(600, 300, 30, false),
          ],
          hinges: [],
        };
      }
      // Aimed straight at each other so they pass well inside contact (60px) and spend steps on the interior law.
      var jsScene = buildScene(); jsScene.bodies[0].vx = 140; jsScene.bodies[1].vx = -140;
      var gpuScene = buildScene(); gpuScene.bodies[0].vx = 140; gpuScene.bodies[1].vx = -140;
      var STEPS = 90;
      var traj = PhysicsGPU.runSceneOnGPU(gpuScene, STEPS);
      var minSep = 1e9;
      for (var i = 0; i < STEPS; i++) {
        PhysicsEngine.step(jsScene, DT);
        minSep = Math.min(minSep, Math.abs(jsScene.bodies[1].x - jsScene.bodies[0].x));
      }
      var row = traj[STEPS - 1];
      var maxErr = 0;
      for (var b = 0; b < jsScene.bodies.length; b++) {
        maxErr = Math.max(maxErr, Math.abs(jsScene.bodies[b].x - row[b].x), Math.abs(jsScene.bodies[b].y - row[b].y));
      }
      var wentInside = minSep < 60;
      var detail = "closest center separation=" + minSep.toFixed(2) + "px (contact is 60px, so the interior law was exercised=" +
        wentInside + "); max JS/GPU position error after " + STEPS + " steps=" + maxErr.toFixed(4) + "px";
      return { pass: wentInside && maxErr < 0.05, detail: detail };
    }
  );

    // ---- Global Stats analysis math (fractal-stats.js) ----
    // These pin the analysis math to pictures with known answers (ramps, stripes, noise, a wrap sweep)
    // rather than reproducing shipped bugs. FractalStats is DOM- and WebGL-free so it loads here.

    // Runs a job to completion; the real caller spreads the same steps across idle callbacks.
  function runStatsJob(spec) {
    var job = FractalStats.createJob(spec);
    var guard = 0;
    while (job.step()) {
      if (++guard > 100000) throw new Error("stats job never finished");
    }
    return job.result;
  }

  var ALL_STAT_GROUPS = { extremes: true, distribution: true, orientation: true, features: true };

  function statsField(w, h, fn) {
    var t = new Float32Array(w * h);
    for (var r = 0; r < h; r++) {
      for (var c = 0; c < w; c++) t[r * w + c] = fn(c, r);
    }
    return { width: w, height: h, t: t };
  }

    // mulberry32: a real generator, because the white-noise test needs input that is actually white.
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  addTest(
    "A plain left-to-right ramp reads as one vertical-lined, perfectly coherent plane",
    "Structure tensor, extrema and curvature all have exact answers here",
    function () {
      var W = 64, H = 64;
      var f = statsField(W, H, function (c) { return c / (W - 1); });
      var res = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: ALL_STAT_GROUPS });
      var ex = res.groups.extremes, or = res.groups.orientation;
      // The rose's total weight is the summed Sobel |grad| over the (W-2)(H-2) interior samples.
      var slope = 1 / (W - 1);
      var checks = [
        ["min at the left edge", ex.min.col === 0 && ex.min.t === 0],
        ["max at the right edge", ex.max.col === W - 1 && Math.abs(ex.max.t - 1) < 1e-6],
        ["range = 1", Math.abs(ex.range - 1) < 1e-6],
        ["mean Sobel gradient = 1/(W-1)", Math.abs(or.totalWeight / or.samples - slope) < 1e-7],
        // The gradient points along +x, so the EDGES run at 90 degrees (the easiest mistake in the rose).
        ["edges read as vertical (90 degrees)", Math.abs(or.dominantEdgeDegrees - 90) < 0.01],
        ["coherence = 1", Math.abs(or.coherence - 1) < 1e-6],
        // A ramp has zero curvature, so Topography calls all of it flat.
        ["curves nowhere", res.groups.features.flatFraction === 1],
      ];
      var failed = checks.filter(function (c) { return !c[1]; });
      return {
        pass: failed.length === 0,
        detail: failed.length ? "failed: " + failed.map(function (c) { return c[0]; }).join(", ")
          : "gradient=" + (or.totalWeight / or.samples).toFixed(6) + ", edge angle=" + or.dominantEdgeDegrees.toFixed(2) + " degrees",
      };
    }
  );

  addTest(
    "Stripes are found at the angle they were drawn at",
    "The rose and the structure tensor must agree with each other and with the picture",
    function () {
      // Row 0 is the BOTTOM row, so lines of constant (c + r) run up to the LEFT: 135 degrees, not 45.
      var cases = [
        { name: "horizontal", fn: function (c, r) { return (r % 8 < 4) ? 0.2 : 0.8; }, degrees: 0 },
        { name: "vertical", fn: function (c) { return (c % 8 < 4) ? 0.2 : 0.8; }, degrees: 90 },
        { name: "diagonal", fn: function (c, r) { return ((c + r) % 8 < 4) ? 0.2 : 0.8; }, degrees: 135 },
      ];
      var W = 64, H = 64, problems = [], detail = [];
      cases.forEach(function (one) {
        var f = statsField(W, H, one.fn);
        var res = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: { orientation: true } });
        var o = res.groups.orientation;
        // 0 degrees and 180 degrees are the same heading.
        var off = Math.min(Math.abs(o.peakBinDegrees - one.degrees), 180 - Math.abs(o.peakBinDegrees - one.degrees));
        if (off > 1.5) problems.push(one.name + " rose peak " + o.peakBinDegrees.toFixed(1));
        if (o.coherence < 0.95) problems.push(one.name + " coherence " + o.coherence.toFixed(3));
        detail.push(one.name + ": " + o.peakBinDegrees.toFixed(1) + " degrees");
      });
      return { pass: problems.length === 0, detail: problems.length ? problems.join("; ") : detail.join("; ") };
    }
  );

  addTest(
    "White noise reads as structureless",
    "Every 'how structured is this' number must sit at its own zero for an unstructured picture",
    function () {
      var W = 96, H = 96, rnd = mulberry32(1);
      var f = statsField(W, H, function () { return rnd(); });
      var res = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: ALL_STAT_GROUPS });
      var d = res.groups.distribution, o = res.groups.orientation;
      var checks = [
        ["coherence near 0", o.coherence < 0.1],
        // A uniform distribution's exact moments: this tests the moment code, not the generator.
        ["mean ~ 0.5", Math.abs(d.mean - 0.5) < 0.02],
        ["std ~ 1/sqrt(12)", Math.abs(d.std - Math.sqrt(1 / 12)) < 0.01],
        ["excess kurtosis ~ -1.2", Math.abs(d.kurtosisExcess + 1.2) < 0.1],
        ["entropy near 100%", d.entropyNormalized > 0.99],
      ];
      var failed = checks.filter(function (x) { return !x[1]; });
      return {
        pass: failed.length === 0,
        detail: failed.length ? "failed: " + failed.map(function (x) { return x[0]; }).join(", ")
          : "coherence=" + o.coherence.toFixed(3) + ", kurtosis=" + d.kurtosisExcess.toFixed(2),
      };
    }
  );

  addTest(
    "A wrapping Output's seam is not mistaken for an edge",
    "mod() cutting the color wheel would otherwise read as the sharpest feature in the view",
    function () {
      // A smooth ramp wrapping 1 -> 0 twice: the true slope is 2/W everywhere; a naive difference sees
      // a near-1.0 cliff at each wrap, which would read as an edge and as curvature.
      var W = 64, H = 64;
      var f = statsField(W, H, function (c) { return (0.4 + 2 * c / W) % 1; });
      var wrapped = runStatsJob({ width: W, height: H, t: f.t, circular: true, groups: { orientation: true, features: true } });
      var naive = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: { orientation: true, features: true } });
      var trueSlope = 2 / W;
      var wrappedMean = wrapped.groups.orientation.totalWeight / wrapped.groups.orientation.samples;
      var naiveMean = naive.groups.orientation.totalWeight / naive.groups.orientation.samples;
      var ok = Math.abs(wrappedMean - trueSlope) < 1e-5 &&
        naiveMean > 1.5 * trueSlope &&
        wrapped.groups.features.flatFraction === 1 &&
        naive.groups.features.flatFraction < 1;
      return {
        pass: ok,
        detail: "circular mean gradient=" + wrappedMean.toFixed(6) +
          " (true slope " + trueSlope.toFixed(6) + "), same data read linearly=" +
          naiveMean.toFixed(4) + "; flat share circular=" + wrapped.groups.features.flatFraction.toFixed(3) +
          ", linear=" + naive.groups.features.flatFraction.toFixed(3),
      };
    }
  );

  addTest(
    "A wrapping Output averages round the wheel, not across it",
    "The mean of 0.98 and 0.02 is 0, not 0.5: a plain average lands on the opposite side",
    function () {
      var W = 8, H = 8;
      var f = statsField(W, H, function (c, r) { return ((c + r) % 2 === 0) ? 0.98 : 0.02; });
      var res = runStatsJob({ width: W, height: H, t: f.t, circular: true, groups: { distribution: true } });
      var distanceFromZero = Math.min(res.circularMean, 1 - res.circularMean);
      return {
        pass: distanceFromZero < 0.01 && res.resultantLength > 0.99 && res.groups.distribution.circularSpread < 0.05,
        detail: "circular mean=" + res.circularMean.toFixed(4) + " (should be ~0 or ~1), concentration=" +
          res.resultantLength.toFixed(4) + ", spread=" + res.groups.distribution.circularSpread.toFixed(4),
      };
    }
  );

  addTest(
    "A masked input seam contributes no gradient at all",
    "Where X/Y Input wraps back into the frame there is a straight false edge, and it is axis-aligned",
    function () {
      // Two flat halves with one step, marked as a seam; masked, the step must count for nothing.
      var W = 32, H = 16;
      var f = statsField(W, H, function (c) { return c < 16 ? 0.1 : 0.9; });
      var colSeam = new Uint8Array(W - 1);
      colSeam[15] = 1;
      var masked = runStatsJob({ width: W, height: H, t: f.t, circular: false, colSeam: colSeam, groups: { orientation: true } }).groups.orientation;
      var unmasked = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: { orientation: true } }).groups.orientation;
      // Unmasked, the two columns either side of the step carry Sobel gx of 0.8 * 4 / 8 on every interior row.
      var wantUnmasked = 2 * (H - 2) * 0.4;
      return {
        pass: masked.totalWeight < 1e-9 && Math.abs(unmasked.totalWeight - wantUnmasked) < 1e-5 &&
          Math.abs(unmasked.peakBinDegrees - 90) < 1.5,
        detail: "masked rose weight=" + masked.totalWeight.toExponential(2) +
          ", unmasked=" + unmasked.totalWeight.toFixed(4) + " (expected " + wantUnmasked.toFixed(4) +
          ") at " + unmasked.peakBinDegrees.toFixed(1) + " degrees",
      };
    }
  );

  addTest(
    "A simulation that produced NaN is excluded rather than averaged in",
    "One non-finite sample would otherwise make every mean, min and max on the card NaN",
    function () {
      var W = 16, H = 16;
      var f = statsField(W, H, function () { return 0.5; });
      f.t[0] = NaN;
      f.t[5] = Infinity;
      var res = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: { extremes: true, distribution: true } });
      return {
        pass: res.invalidCount === 2 && res.validCount === W * H - 2 &&
          Math.abs(res.groups.distribution.mean - 0.5) < 1e-7 &&
          Math.abs(res.groups.extremes.max.t - 0.5) < 1e-7,
        detail: "valid=" + res.validCount + ", invalid=" + res.invalidCount +
          ", mean=" + res.groups.distribution.mean + ", max=" + res.groups.extremes.max.t,
      };
    }
  );

  addTest(
    "A block too tall for one step is still counted exactly once, all of it",
    "Every pass is split by rows so a full-resolution block never hitches a frame: a split that skipped or repeated a row would be invisible in the numbers",
    function () {
      // Tall enough to force the row splitting (see SAMPLES_PER_STEP); distinct row values expose a dropped or doubled row.
      var W = 64, H = 2000;
      var f = statsField(W, H, function (c, r) { return r / (H - 1); });
      var res = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: ALL_STAT_GROUPS });
      var d = res.groups.distribution, ex = res.groups.extremes;
      var checks = [
        ["every sample counted", res.validCount === W * H],
        ["mean is the ramp's own midpoint", Math.abs(d.mean - 0.5) < 1e-6],
        ["min on the bottom row", ex.min.row === 0 && ex.min.t === 0],
        ["max on the top row", ex.max.row === H - 1 && Math.abs(ex.max.t - 1) < 1e-6],
        // A ramp up the screen has horizontal edges: 0 degrees.
        ["edges read as horizontal", Math.abs(res.groups.orientation.dominantEdgeDegrees % 180) < 0.01],
        ["the pass really was split", res.width * res.height > 60000],
      ];
      var failed = checks.filter(function (c) { return !c[1]; });
      return {
        pass: failed.length === 0,
        detail: failed.length ? "failed: " + failed.map(function (c) { return c[0]; }).join(", ")
          : W + "x" + H + " counted " + res.validCount + " samples, mean=" + d.mean.toFixed(6),
      };
    }
  );

  addTest(
    "The longest ridge and the longest valley are found, and measured along themselves",
    "Topography reports these in screens, and the map overlay draws the very paths measured",
    function () {
      // A separable field whose ridge and valley lines are known exactly:
      //   t = 0.5 + 0.3 cos(pi c / 2) + 0.2 cos(pi r / H)
      // Columns c = 0 (mod 4) are crests, c = 2 (mod 4) troughs, each running the full interior height
      // (rows 1 to 62: 62 samples, 61 unit steps); the gentle tilt along r stays inside the "level" allowance.
      var W = 64, H = 64;
      var f = statsField(W, H, function (c, r) {
        return 0.5 + 0.3 * Math.cos(Math.PI * c / 2) + 0.2 * Math.cos(Math.PI * r / H);
      });
      var g = runStatsJob({ width: W, height: H, t: f.t, circular: false, groups: { features: true } }).groups.features;
      var diag = Math.sqrt(W * W + H * H);
      var problems = [];
      function check(name, got, want) {
        if (Math.abs(got - want) > 1e-9) problems.push(name + "=" + got + " (expected " + want + ")");
      }
      if (!g.longestRidge) problems.push("no ridge found at all");
      if (!g.longestValley) problems.push("no valley found at all");
      if (g.longestRidge && g.longestValley) {
        // Every step is one row, so the length is a plain count.
        check("ridge length", g.longestRidge.length, 61);
        check("valley length", g.longestValley.length, 61);
        check("ridge in of the diagonal", g.longestRidgeDiagonals, 61 / diag);
        check("valley in of the diagonal", g.longestValleyDiagonals, 61 / diag);
        check("diagonal", g.diagonalSamples, diag);
        // The path is what the overlay draws, so its shape matters: one column (0 mod 4 for ridges,
        // 2 mod 4 for valleys), every row in it, no repeats.
        [["ridge", g.longestRidge, 0, 1, 62], ["valley", g.longestValley, 2, 1, 62]].forEach(function (one) {
          var name = one[0], path = one[1].path, rows = {};
          var col = path[0], minR = 1e9, maxR = -1e9, straight = true;
          for (var i = 0; i < path.length; i += 2) {
            if (path[i] !== col) straight = false;
            rows[path[i + 1]] = (rows[path[i + 1]] || 0) + 1;
            minR = Math.min(minR, path[i + 1]);
            maxR = Math.max(maxR, path[i + 1]);
          }
          if (!straight) problems.push(name + " path wanders across columns");
          if ((col % 4) !== one[2]) problems.push(name + " path column " + col + " is not " + one[2] + " (mod 4)");
          if (minR !== one[3] || maxR !== one[4]) problems.push(name + " path spans rows " + minR + ".." + maxR + " (expected " + one[3] + ".." + one[4] + ")");
          for (var k in rows) if (rows[k] !== 1) problems.push(name + " path visits row " + k + " " + rows[k] + " times");
        });
      }

      // A flat view has neither, and says so rather than reporting a
      // zero-length one.
      var flat = statsField(W, H, function () { return 0.42; });
      var fg = runStatsJob({ width: W, height: H, t: flat.t, circular: false, groups: { features: true } }).groups.features;
      if (fg.longestRidge !== null || fg.longestValley !== null) problems.push("a flat field reported a longest feature");
      if (fg.longestRidgeDiagonals !== 0 || fg.longestValleyDiagonals !== 0) problems.push("a flat field reported a non-zero length");

      return {
        pass: problems.length === 0,
        detail: problems.length ? problems.join("; ")
          : "ridge " + g.longestRidge.length + " samples (" + g.longestRidgeDiagonals.toFixed(4) +
            " of the diagonal), valley " + g.longestValley.length + " samples (" + g.longestValleyDiagonals.toFixed(4) + ")",
      };
    }
  );

  addTest(
    "A ridge line is followed the whole way across the view, and noise has no long one",
    "The point of the measurement: the crest of a range that crosses the screen reads as about one screen, and a chaotic speckle reads as nothing",
    function () {
      var W = 64, H = 64, diag = Math.sqrt(W * W + H * H), problems = [], detail = [];
      // Diagonal bands: crests along c + r = 64 (and every 32 either side). The middle one crosses
      // corner to corner: 61 samples, 60 root-two steps. Then upside down, so the trough crosses the middle.
      var want = 60 * Math.SQRT2 / diag;
      [1, -1].forEach(function (sign) {
        var bands = statsField(W, H, function (c, r) { return 0.5 + sign * 0.5 * Math.cos(2 * Math.PI * (c + r) / 32); });
        var g = runStatsJob({ width: W, height: H, t: bands.t, circular: false, groups: { features: true } }).groups.features;
        var name = sign > 0 ? "diagonal crest" : "diagonal trough";
        var got = sign > 0 ? g.longestRidgeDiagonals : g.longestValleyDiagonals;
        var found = sign > 0 ? g.longestRidge : g.longestValley;
        if (!found || Math.abs(got - want) > 0.03) {
          problems.push(name + " " + (found ? got.toFixed(3) : "missing") + " of the diagonal (expected " + want.toFixed(3) + ")");
        }
        detail.push(name + " " + (found ? got.toFixed(3) : "-") + " of the diagonal");
      });

      // Horizontal bands: the crest is a row, 62 samples and 61 unit steps
      // - the interior width over the diagonal.
      var rows = statsField(W, H, function (c, r) { return 0.5 + 0.5 * Math.cos(2 * Math.PI * r / 16); });
      var h = runStatsJob({ width: W, height: H, t: rows.t, circular: false, groups: { features: true } }).groups.features;
      if (!h.longestRidge || Math.abs(h.longestRidgeDiagonals - 61 / diag) > 1e-9) {
        problems.push("horizontal crest " + (h.longestRidge ? h.longestRidgeDiagonals.toFixed(3) : "missing") + " of the diagonal (expected " + (61 / diag).toFixed(3) + ")");
      }
      detail.push("horizontal crest " + (h.longestRidge ? h.longestRidgeDiagonals.toFixed(3) : "-"));

      // White noise: bumps everywhere, but no ridge may chain across the view. Two seeds.
      var worst = 0;
      [3, 5].forEach(function (seed) {
        var rnd = mulberry32(seed), N = 128;
        var noise = statsField(N, N, function () { return rnd(); });
        var ng = runStatsJob({ width: N, height: N, t: noise.t, circular: false, groups: { features: true } }).groups.features;
        worst = Math.max(worst, ng.longestRidgeDiagonals, ng.longestValleyDiagonals);
        if (ng.longestRidgeDiagonals > 0.15 || ng.longestValleyDiagonals > 0.15) {
          problems.push("noise (seed " + seed + ") ridge " + ng.longestRidgeDiagonals.toFixed(3) + ", valley " + ng.longestValleyDiagonals.toFixed(3) + " of the diagonal");
        }
      });
      detail.push("longest line in noise " + worst.toFixed(3) + " of the diagonal");

      // A float32 plateau rounds to a staircase of one-bit steps, and a one-bit groove is a perfect valley
      // by every geometric test; it must still report no valley at all.
      var plateau = statsField(W, H, function (c) { return 0.9 + (c % 2 ? 0 : 1e-7); });
      var pg = runStatsJob({ width: W, height: H, t: plateau.t, circular: false, groups: { features: true } }).groups.features;
      if (pg.longestValley || pg.longestRidge) {
        problems.push("rounding grooves on a plateau read as a " + (pg.longestValley ? "valley " + pg.longestValley.length : "ridge " + pg.longestRidge.length) + " samples long");
      }
      detail.push("plateau rounding ignored");
      return { pass: problems.length === 0, detail: problems.length ? problems.join("; ") : detail.join(", ") };
    }
  );

  addTest(
    "An edge is a step that holds its new level, followed the whole way along, and speckle is not one",
    "Longest Edge is a Canny edge with a plateau test and a direction test; each of those has a picture it exists for",
    function () {
      var W = 64, H = 64, diag = Math.sqrt(W * W + H * H), problems = [], detail = [];
      function edgeOf(fn, w, h) {
        return runStatsJob({ width: w || W, height: h || H, t: statsField(w || W, h || H, fn).t, circular: false, groups: { features: true } }).groups.features;
      }
      // A vertical step: one column, every interior row, 61 unit steps.
      var v = edgeOf(function (c) { return c < 32 ? 0.2 : 0.8; });
      if (!v.longestEdge || Math.abs(v.longestEdgeDiagonals - 61 / diag) > 1e-9) {
        problems.push("vertical step: " + (v.longestEdge ? v.longestEdgeDiagonals.toFixed(3) : "missing") + " of the diagonal (expected " + (61 / diag).toFixed(3) + ")");
      }
      // A diagonal step, corner to corner: the hard case for direction snapping. About 94% of the diagonal.
      var d = edgeOf(function (c, r) { return c + r < 64 ? 0.2 : 0.8; });
      var wantDiag = 60 * Math.SQRT2 / diag;
      if (!d.longestEdge || Math.abs(d.longestEdgeDiagonals - wantDiag) > 0.04) {
        problems.push("diagonal step: " + (d.longestEdge ? d.longestEdgeDiagonals.toFixed(3) : "missing") + " of the diagonal (expected " + wantDiag.toFixed(3) + ")");
      }
      detail.push("vertical " + v.longestEdgeDiagonals.toFixed(3) + ", diagonal " + (d.longestEdge ? d.longestEdgeDiagonals.toFixed(3) : "-") + " of the diagonal");
      // A one-sample line is a ridge, not an edge: its flanks don't hold their level (the plateau test).
      var line = edgeOf(function (c) { return c === 32 ? 0.9 : 0.2; });
      if (line.longestEdge) problems.push("a one-sample line read as an edge " + line.longestEdge.length + " samples long");
      if (!line.longestRidge || line.longestRidge.length !== 61) problems.push("the same line was not found as a 61-sample ridge");
      // A smooth ramp steps 2/63 per sample: over the follow threshold, under the seed one, so no edge (hysteresis).
      var ramp = edgeOf(function (c) { return c / (W - 1); });
      if (ramp.longestEdge) problems.push("a smooth ramp read as an edge");
      // A step fading from 0.6 to 0.04 (under the seed, over the follow threshold): one edge the full
      // height, followed through the faint rows, which is what the second threshold is for.
      var fading = edgeOf(function (c, r) { return c < 32 ? 0.2 : 0.2 + 0.6 * (1 - (r / (H - 1)) * (14 / 15)); });
      if (!fading.longestEdge || fading.longestEdge.length !== 61) {
        problems.push("a fading edge came out " + (fading.longestEdge ? fading.longestEdge.length : 0) + " samples (expected 61)");
      }
      // Speckle: steps everywhere; the direction test keeps them from chaining.
      var worst = 0;
      [3, 5].forEach(function (seed) {
        var rnd = mulberry32(seed), N = 128;
        var ng = edgeOf(function () { return rnd(); }, N, N);
        worst = Math.max(worst, ng.longestEdgeDiagonals);
        if (ng.longestEdgeDiagonals > 0.15) problems.push("noise (seed " + seed + ") edge " + ng.longestEdgeDiagonals.toFixed(3) + " of the diagonal");
      });
      detail.push("longest edge in noise " + worst.toFixed(3) + " of the diagonal");
      return { pass: problems.length === 0, detail: problems.length ? problems.join("; ") : detail.join(", ") };
    }
  );

  addTest(
    "Contours and catchments each find the picture they were built for",
    "Topography's remaining rows: exact level sets (closed and open, median, return level) and the watershed",
    function () {
      var W = 64, H = 64, diag = Math.sqrt(W * W + H * H), problems = [], detail = [];
      function feat(fn, opts) {
        var spec = { width: W, height: H, t: statsField(W, H, fn).t, circular: false, groups: { features: true } };
        if (opts) for (var k in opts) spec[k] = opts[k];
        return runStatsJob(spec).groups.features;
      }
      // A round bump on a flat floor: every contour is a loop, and the 0.7 return level is a circle of
      // radius sqrt(200 ln 2) = 11.8 samples, about 74 round.
      var bump = feat(function (c, r) { return 0.5 + 0.4 * Math.exp(-((c - 32) * (c - 32) + (r - 32) * (r - 32)) / 200); }, { returnT: 0.7 });
      if (bump.longestOpenContour) problems.push("bump: an open contour " + bump.longestOpenContour.length.toFixed(1) + " long on a picture with none");
      if (!bump.returnContour || Math.abs(bump.returnContour.length - 2 * Math.PI * Math.sqrt(200 * Math.LN2)) > 3) {
        problems.push("bump: return line " + (bump.returnContour ? bump.returnContour.length.toFixed(1) : "missing") + " (expected " + (2 * Math.PI * Math.sqrt(200 * Math.LN2)).toFixed(1) + ")");
      }
      if (bump.returnContour && bump.returnContour.path && bump.returnContour.path.length < 40) problems.push("bump: return line path has only " + bump.returnContour.path.length / 2 + " points");
      detail.push("bump return line " + (bump.returnContour ? bump.returnContour.length.toFixed(1) : "-") + " samples round");
      // The same bump with a NaN column cut through it: every ring is severed, so the longest open contour
      // is a ring walked from one side of the cut round to the other (a contour ending at a hole is open).
      var cut = feat(function (c, r) { return c === 40 ? NaN : 0.5 + 0.4 * Math.exp(-((c - 32) * (c - 32) + (r - 32) * (r - 32)) / 200); });
      if (!cut.longestOpenContour || !cut.longestOpenContour.path) problems.push("cut bump: no open contour");
      else {
        var cp = cut.longestOpenContour.path;
        var endsAtCut = Math.abs(cp[0] - 40) <= 1.5 && Math.abs(cp[cp.length - 2] - 40) <= 1.5;
        if (!endsAtCut) problems.push("cut bump: the open contour runs from x=" + cp[0].toFixed(1) + " to x=" + cp[cp.length - 2].toFixed(1) + " (expected both ends at the cut, x=40)");
        // The outer ring (radius 30.4) keeps the 211 degrees left of the cut: about 112 samples.
        if (Math.abs(cut.longestOpenContour.length - 112) > 8) problems.push("cut bump: the open contour is " + cut.longestOpenContour.length.toFixed(0) + " long (expected about 112)");
      }
      detail.push("cut bump open contour " + (cut.longestOpenContour ? cut.longestOpenContour.length.toFixed(0) : "-") + " long");
      // A ramp: every contour is a straight column, 63 samples, none a loop; the median contour is the middle column.
      var ramp = feat(function (c) { return c / (W - 1); });
      if (!ramp.longestOpenContour || Math.abs(ramp.longestOpenContour.length - (H - 1)) > 1e-6) {
        problems.push("ramp: open contour " + (ramp.longestOpenContour ? ramp.longestOpenContour.length.toFixed(3) : "missing") + " (expected " + (H - 1) + ")");
      }
      if (!ramp.medianContour || Math.abs(ramp.medianContour.length - (H - 1)) > 1e-6 || Math.abs(ramp.medianContour.level - 0.5) > 0.01) {
        problems.push("ramp: median contour " + (ramp.medianContour ? ramp.medianContour.length.toFixed(3) + " at " + ramp.medianContour.level.toFixed(3) : "missing"));
      }
      if (ramp.returnContour !== undefined) problems.push("ramp: a return line with no return level given");
      // A thin ridge ending inside the block: every contour round it is a closed hairpin, so no open
      // contour, and the 0.5 return level is one such hairpin.
      var S = 256;
      function pow8(x) { x = x * x; x = x * x; return x * x; }
      var spike = runStatsJob({ width: S, height: S, circular: false, groups: { features: true }, returnT: 0.5,
        t: statsField(S, S, function (c, r) {
          return 0.2 + 0.7 * Math.exp(-pow8((c - 128) / 1.2)) * Math.exp(-pow8((r - 128) / 80));
        }).t }).groups.features;
      if (spike.longestOpenContour) problems.push("spike: an open contour on a picture whose contours all close");
      if (!spike.returnContour || !spike.returnContour.closed) problems.push("spike: the return line " + (spike.returnContour ? "is not the closed hairpin" : "is missing"));
      detail.push("spike return hairpin " + (spike.returnContour ? spike.returnContour.length.toFixed(0) : "-") + " long");
      // Two wells: exactly two catchments, divided along the middle column.
      var wells = feat(function (c, r) {
        var d1 = (c - 16) * (c - 16) + (r - 32) * (r - 32), d2 = (c - 48) * (c - 48) + (r - 32) * (r - 32);
        return 1 - 0.4 * Math.exp(-d1 / 400) - 0.4 * Math.exp(-d2 / 400);
      });
      if (!wells.watershed || wells.watershed.basins !== 2) problems.push("wells: " + (wells.watershed ? wells.watershed.basins : "no") + " catchments (expected 2)");
      if (wells.watershed && wells.watershed.mask) {
        var onMiddle = 0, elsewhere = 0;
        for (var r2 = 0; r2 < H; r2++) for (var c2 = 0; c2 < W; c2++) {
          if (!wells.watershed.mask[r2 * W + c2]) continue;
          if (Math.abs(c2 - 31.5) <= 1.5) onMiddle++; else elsewhere++;
        }
        if (onMiddle < H - 2 || elsewhere > 0) problems.push("wells: divides " + onMiddle + " on the middle column, " + elsewhere + " elsewhere");
      }
      detail.push("wells " + (wells.watershed ? wells.watershed.basins : "-") + " basins");
      // A wrapping Output gets no median contour and no catchments.
      var wrapped = runStatsJob({ width: W, height: H, t: statsField(W, H, function (c) { return c / (W - 1); }).t, circular: true, groups: { features: true } }).groups.features;
      if (wrapped.medianContour !== undefined || wrapped.watershed) problems.push("a wrapping Output reported a median contour or catchments");
      return { pass: problems.length === 0, detail: problems.length ? problems.join("; ") : detail.join(", ") };
    }
  );

    // ---- Grid playback: a pixel's simulation survives a trip through its state textures ----
    // Playback keeps each pixel's state in RGBA32F layers between draws (playbackStateVariables). A lossy
    // round trip and a dropped state variable look the same from here, so: run a strip straight through,
    // run it again in `legs` (each resuming from the save before it), compare every float bit for bit.
    // One program for both runs (two may round differently); layersPerGroup below MAX_DRAW_BUFFERS forces
    // the state across several draws, the path a big scene takes.
  function runPlaybackStateLegs(scene, precision, legs, layersPerGroup, width) {
    var B = PhysicsGridCodegen.backendFor(precision);
    var initial = PhysicsGridCodegen.generateGridInitialStateGLSL(scene, precision);
    var frame = PhysicsEngine.wrapsAtEdges(scene) ? { width: scene.frameWidth, height: scene.frameHeight } : undefined;
    var vars = PhysicsGridCodegen.playbackStateVariables(initial);
    var layers = PhysicsGridCodegen.playbackStateLayerCount(vars);
    var groups = Math.ceil(layers / layersPerGroup);
    var indent = function (lines) { return lines.map(function (l) { return "    " + l; }).join("\n"); };
    var src = [
      "#version 300 es", "precision highp float;",
      "uniform highp sampler2DArray u_state;",
      "uniform bool u_init;", "uniform int u_steps;", "uniform int u_group;",
      PhysicsGridCodegen.generatePlaybackStateOutputsGLSL(layersPerGroup).join("\n"), "",
      PhysicsGPU.libraryGLSL(precision, PhysicsEngine.frictionRate(scene)), "",
      PhysicsGPU.generateStepOnceGLSL(initial.n, initial.consts, initial.pairs, initial.hingeAnchors, frame, precision,
        scene.mutualGravity, PhysicsEngine.collisionsEnabled(scene), initial.springs), "",
      "void main() {",
      // A different start per texel, so state crossing between texels shows up too.
      "  " + B.scalar + " worldX = " + B.fromFloat("(gl_FragCoord.x - 0.5) * 7.0") + ";",
      "  " + B.scalar + " worldY = " + B.fromFloat("3.0") + ";",
      "  " + initial.declarationLines.join("\n  "),
      "  " + PhysicsGridCodegen.generateCanonicalBodyDeclarationsGLSL(initial).split("\n").join("\n  "),
      "  " + PhysicsGPU.generateHingeAnchorLocalsGLSL(initial.hingeAnchors, precision).split("\n").join("\n  "),
      "  if (!u_init) {",
      indent(PhysicsGridCodegen.generatePlaybackStateLoadGLSL(vars, "u_state", "ivec2(gl_FragCoord.xy)")),
      "  }",
      "  for (int i = 0; i < u_steps; i++) { stepOnce(" +
        PhysicsGPU.stepOnceCallArgs(initial.n, initial.hingeAnchors, precision, initial.springs) + "); }",
      indent(PhysicsGridCodegen.generatePlaybackStateStoreGLSL(vars, "u_group", layersPerGroup)),
      "}",
    ].join("\n");

    var canvas = new OffscreenCanvas(width, 1);
    var gl = canvas.getContext("webgl2");
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("EXT_color_buffer_float unavailable");
    var program = PhysicsGPU.linkProgram(gl,
      PhysicsGPU.compileShader(gl, gl.VERTEX_SHADER, PhysicsGPU.VERTEX_SOURCE),
      PhysicsGPU.compileShader(gl, gl.FRAGMENT_SHADER, src));
    gl.useProgram(program);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    var posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    var textures = [0, 1].map(function () {
      var t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA32F, width, 1, layers);
      // A float texture isn't filterable: a filtering sampler reads back all zeros, even via texelFetch.
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    });
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, width, 1);
    gl.uniform1i(gl.getUniformLocation(program, "u_state"), 0);
    var current = 0;
    legs.forEach(function (steps, legIndex) {
      var target = textures[1 - current];
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, textures[current]);
      gl.uniform1i(gl.getUniformLocation(program, "u_init"), legIndex === 0 ? 1 : 0);
      gl.uniform1i(gl.getUniformLocation(program, "u_steps"), steps);
      for (var g = 0; g < groups; g++) {
        var attachments = [];
        for (var k = 0; k < layersPerGroup; k++) {
          var layer = g * layersPerGroup + k;
          if (layer < layers) {
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, target, 0, layer);
            attachments.push(gl.COLOR_ATTACHMENT0 + k);
          } else {
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, null, 0, 0);
          }
        }
        gl.drawBuffers(attachments);
        var status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error("state framebuffer incomplete (" + status + ")");
        gl.uniform1i(gl.getUniformLocation(program, "u_group"), g);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      current = 1 - current;
    });

    for (var d = 1; d < layersPerGroup; d++) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + d, null, 0, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    var state = new Float32Array(width * layers * 4);
    for (var l = 0; l < layers; l++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, textures[current], 0, l);
      gl.readPixels(0, 0, width, 1, gl.RGBA, gl.FLOAT, state.subarray(l * width * 4, (l + 1) * width * 4));
    }
    var loseCtx = gl.getExtension("WEBGL_lose_context");
    if (loseCtx) loseCtx.loseContext();
    return { state: state, layers: layers, groups: groups, floats: vars.length };
  }

    // Compared as raw bits, so -0.0 vs 0.0 or two different NaNs count as mismatches.
  function comparePlaybackLegs(scene, precision, straight, legs, layersPerGroup) {
    var WIDTH = 6;
    var a = runPlaybackStateLegs(scene, precision, [straight], layersPerGroup, WIDTH);
    var b = runPlaybackStateLegs(scene, precision, legs, layersPerGroup, WIDTH);
    var bitsA = new Uint32Array(a.state.buffer), bitsB = new Uint32Array(b.state.buffer);
    var mismatches = 0, first = null, moved = 0;
    var start = runPlaybackStateLegs(scene, precision, [0], layersPerGroup, WIDTH);
    var bitsStart = new Uint32Array(start.state.buffer);
    for (var i = 0; i < bitsA.length; i++) {
      if (bitsA[i] !== bitsB[i]) {
        mismatches++;
        if (!first) first = "layer " + Math.floor(i / (WIDTH * 4)) + ", texel " + (Math.floor(i / 4) % WIDTH) + ": " + a.state[i] + " vs " + b.state[i];
      }
      if (bitsA[i] !== bitsStart[i]) moved++;
    }
    return {
      // `moved` guards against passing vacuously on a scene that never left its start.
      pass: mismatches === 0 && moved > 0,
      detail: a.layers + " layers in " + a.groups + " draw(s); " + straight + " steps straight vs legs " + legs.join("+") +
        ": " + mismatches + " of " + bitsA.length + " floats differ" + (first ? " (first: " + first + ")" : "") +
        "; " + moved + " floats changed from the starting state",
    };
  }

  addTest(
    "Grid playback: a hinged pendulum's state survives being saved and reloaded between steps",
    "Playback carries each pixel's simulation in float textures between frames - a lossy round trip or a missing state variable (here: the world hinge's own anchor) would drift from an uninterrupted run",
    function () {
      var scene = {
        bodies: [PhysicsEngine.createLine(600, 300, 160, 0, false), PhysicsEngine.createLine(760, 300, 160, 0, false)],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 520, y: 300 }, localAnchorB: { x: -80, y: 0 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 80, y: 0 }, localAnchorB: { x: -80, y: 0 } },
        ],
        xInput: { body: 0, property: "angle" },
        yInput: { body: 1, property: "angle" },
        output: { body: 1, property: "angle" },
        frameWidth: 1192, frameHeight: 819, edgeMode: "wrap",
      };
      return comparePlaybackLegs(scene, "f32", 120, [1, 37, 50, 32], 8);
    }
  );

  addTest(
    "Grid playback: pinball's state round trip is exact in both precisions, written across several draws",
    "Anchored walls are deliberately NOT carried in the state (stepOnce never writes them), if that ever stops being true, this is where it shows",
    function () {
      var scene = buildDeepZoomScene();
      scene.edgeMode = "wrap";
      var f32 = comparePlaybackLegs(scene, "f32", 150, [60, 1, 89], 1);
      var df = comparePlaybackLegs(scene, "df", 150, [75, 75], 2);
      return { pass: f32.pass && df.pass, detail: "float32: " + f32.detail + " | double-float: " + df.detail };
    }
  );

  addTest(
    "Grid playback: a portal scene's state round trip is exact",
    "a pass through a portal rewrites positions, angles and velocities from the step's own start positions: none of it needs carrying between draws, and a saved-and-reloaded run must land on the same bits",
    function () {
      var scene = portalScene([PhysicsEngine.createCircle(420, 200, 10, false)], { x: 800, y: 300, angle: Math.PI / 2 });
      scene.xInput = { body: 2, property: "x" }; scene.yInput = null; scene.output = { body: 2, property: "y" };
      return comparePlaybackLegs(scene, "f32", 90, [20, 30, 40], 8);
    }
  );

  addTest(
    "Grid playback: mutual gravity's state round trip is exact",
    "Mutual Gravity's pull is recomputed from the positions every step: stateless by design, so nothing beyond the six accumulators should need carrying",
    function () {
      var scene = {
        mutualGravity: true,
        bodies: [
          PhysicsEngine.createCircle(500, 400, 40, false),
          PhysicsEngine.createCircle(700, 400, 20, false),
          PhysicsEngine.createCircle(600, 250, 10, false),
        ],
        hinges: [],
        xInput: { body: 2, property: "x" },
        yInput: { body: 2, property: "y" },
        output: { body: 2, property: "y" },
        frameWidth: 1192, frameHeight: 809, edgeMode: "infinite",
      };
      scene.bodies[1].vy = 180;
      scene.bodies[2].vx = -120;
      return comparePlaybackLegs(scene, "f32", 200, [99, 101], 8);
    }
  );

    // ---- Shared links (share-url.js): a link must say exactly what it was written from, and
    // survive arriving damaged ----

  // Key order is the writer's business, not part of what a scene says.
  function canonicalJSON(value) {
    return JSON.stringify(value, function (key, v) {
      if (!v || typeof v !== "object" || Array.isArray(v)) return v;
      var sorted = {};
      Object.keys(v).sort().forEach(function (k) { sorted[k] = v[k]; });
      return sorted;
    });
  }

    // One of everything a scene can hold: every shape, anchors, velocities, both hinge kinds,
    // both spring kinds, a pair Output, and every setting off its default.
  function everythingScene() {
    return {
      mutualGravity: true, collisionsEnabled: false, simulationSteps: 2300,
      bodies: [
        { type: "circle", x: -132.1042, y: 321.4385, angle: 0.0021, isAnchored: false, radius: 30, vx: 0, vy: 0, w: 0 },
        { type: "line", x: -334, y: -173.5, angle: -0.7679, isAnchored: true, length: 479, vx: 0, vy: 0, w: 0 },
        { type: "line", x: 0, y: 0, angle: 3.1416, isAnchored: false, length: 95.5, vx: 12.5, vy: 0, w: 0 },
        { type: "circle", x: 410.0625, y: 288.125, angle: 0, isAnchored: false, radius: 18.5, vx: 0, vy: 44, w: -0.12 },
        { type: "portal", color: "orange", x: 120, y: -40, angle: 0, isAnchored: true, length: 220, vx: 0, vy: 0, w: 0 },
        { type: "portal", color: "green", x: -300, y: 180, angle: 2.2, isAnchored: false, length: 160, vx: 0, vy: 0, w: 0.2 },
      ],
      hinges: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: -188, y: 51.5 }, localAnchorB: { x: -70, y: 1 } },
        { bodyA: 0, bodyB: 3, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -71.25, y: 1 } },
      ],
      springs: [
        { bodyA: null, bodyB: 2, localAnchorA: { x: 40.5, y: 220 }, localAnchorB: { x: 0, y: 0 }, stiffness: 112000, restLength: 187.25 },
        { bodyA: 2, bodyB: 3, localAnchorA: { x: -12, y: 8.5 }, localAnchorB: { x: 0, y: -18.5 }, stiffness: 2530, restLength: 0 },
      ],
      xInput: { body: 0, property: "vx" }, yInput: { body: 3, property: "radius" },
      output: { body: 0, bodyB: 3, property: "distance" },
      frameWidth: 1192, frameHeight: 809, edgeMode: "infinite", friction: 0.1235,
    };
  }

  addTest(
    "A shared link says exactly the scene it was written from, and says it again unchanged",
    "share-url.js: the scene is the address bar now, so anything the link drops or rounds differently from serializeScene is a scene that silently changes when it is shared. Re-encoding what was decoded must give the same text, or the address would rewrite itself under a page that had only just loaded it",
    function () {
      var scene = everythingScene();
      var fragment = ShareUrl.encode({ page: "bldr", scene: scene });
      var back = ShareUrl.decode("#" + fragment);
      var same = canonicalJSON(back.scene) === canonicalJSON(scene);
      var stable = ShareUrl.encode({ page: "bldr", scene: back.scene }) === fragment;
      // Scene Lifespan belongs to no body: the one mapping with a shape of its own.
      var lifespan = everythingScene();
      lifespan.output = { body: null, bodyB: null, property: "lifespan" };
      var lifespanBack = ShareUrl.decode(ShareUrl.encode({ page: "bldr", scene: lifespan })).scene.output;
      return {
        pass: same && stable && back.page === "bldr" && back.view === null && canonicalJSON(lifespanBack) === canonicalJSON(lifespan.output),
        detail: (same ? "round trip exact" : "ROUND TRIP DIFFERS: " + canonicalJSON(back.scene)) + "; re-encodes identically=" + stable +
          "; " + (fragment.length + 1) + " characters: #" + fragment,
      };
    }
  );

  addTest(
    "An absent field means the FORMAT's default, not whatever the editor starts a scene with today",
    "share-url.js's wire defaults: a field at its default is left out of a link, so what 'left out' means is fixed by every link already shared. decode() fills each one in explicitly so that nothing downstream can substitute a newer default of its own",
    function () {
      var decoded = ShareUrl.decode("#bldr/v:1.0,body:ci:0:0:0:30,frmw:900,frmh:600").scene;
      var want = { mutualGravity: false, collisionsEnabled: true, simulationSteps: 1000, edgeMode: "sticky", friction: 0 };
      var wrong = Object.keys(want).filter(function (k) { return decoded[k] !== want[k]; });
      var body = decoded.bodies[0];
      var restOk = body.vx === 0 && body.vy === 0 && body.w === 0 && body.isAnchored === false &&
        decoded.hinges.length === 0 && decoded.springs.length === 0 && decoded.xInput === null && decoded.yInput === null && decoded.output === null;
      return {
        pass: wrong.length === 0 && restOk,
        detail: wrong.length ? "wrong defaults for: " + wrong.join(", ") : "all five settings, the three velocities, anchoring and the mappings come back explicit",
      };
    }
  );

  addTest(
    "A link's view center keeps every digit the zoom can use, from 1x to 1e26x",
    "share-url.js's formatDD/parseDD - the map holds its center as a double-double because one float64 cannot tell neighboring pixels apart past ~1e13x, and a link that carried only the float64 would reopen a deep view somewhere else entirely. The center travels as one decimal with zoom-dependent places; this checks it lands within a millionth of a pixel at every depth, by exact integer arithmetic rather than by the floating point under test",
    function () {
      if (typeof BigInt !== "function") return { pass: true, detail: "no BigInt in this browser: centers keep float64 precision, which is as deep as it can render" };
      function exact(x) { // x === m * 2^e
        var view = new DataView(new ArrayBuffer(8));
        view.setFloat64(0, x);
        var top = view.getUint32(0), low = view.getUint32(4), ex = (top >>> 20) & 0x7FF;
        var m = BigInt(top & 0xFFFFF) * BigInt(4294967296) + BigInt(low);
        if (ex) m += BigInt(4503599627370496);
        return { m: (top >>> 31) ? -m : m, e: ex ? ex - 1075 : -1074 };
      }
      function ddDistance(a, b) { // |(a0 + a1) - (b0 + b1)|, exactly, then as a float
        var parts = [exact(a[0]), exact(a[1]), exact(-b[0]), exact(-b[1])];
        var e = Math.min.apply(null, parts.map(function (p) { return p.e; }));
        var sum = BigInt(0);
        parts.forEach(function (p) { sum += p.m << BigInt(p.e - e); });
        if (sum < BigInt(0)) sum = -sum;
        return Number(sum) * Math.pow(2, e);
      }
      var seed = 20260920;
      function random() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
      var worst = 0, worstAt = "", unstable = 0;
      for (var i = 0; i < 1500; i++) {
        var hi = (random() - 0.5) * Math.pow(10, Math.floor(random() * 5));
        var sum = PhysicsDF.twoSum64(hi, (random() - 0.5) * Math.abs(hi) * Math.pow(2, -52));
        var scale = (200 / 0.17) / Math.pow(10, random() * 26);
        var places = ShareUrl.centerDecimals(scale);
        var text = ShareUrl.formatDD(sum[0], sum[1], places);
        var back = ShareUrl.parseDD(text, "center");
        var viewHeights = ddDistance(sum, back) / scale;
        if (viewHeights > worst) { worst = viewHeights; worstAt = text + " at " + ((200 / 0.17) / scale).toExponential(1) + "x"; }
        if (ShareUrl.formatDD(back[0], back[1], places) !== text) unstable++;
      }
      // A millionth of a pixel on a thousand-pixel-high view.
      return {
        pass: worst <= 1e-9 && unstable === 0 && ShareUrl.centerDecimals((200 / 0.17) / 1e26) === 32,
        detail: "worst of 1500 random centers and zooms: " + worst.toExponential(2) + " view heights (" + worstAt +
          "); " + unstable + " re-encoded differently; " + ShareUrl.centerDecimals((200 / 0.17) / 1e26) + " decimal places at the deepest zoom",
      };
    }
  );

  addTest(
    "A map link carries its view, and nothing at all for a view left at its defaults",
    "share-url.js's view fields: zoom, display mode (Color Zoom counted as one), Low Saturation, precision, speed, volume and the three kinds of inspection, each written only when it differs from its default so an untouched map's link is just its scene",
    function () {
      var scene = everythingScene();
      var center = PhysicsDF.twoSum64(213.41826094537, 3.1e-15);
      // A world point (u, v) view heights from the center; 14 places is this view's own.
      function at(u, v) {
        var x = PhysicsDF.twoSum64(center[0], center[1] + u * 1e-5), y = PhysicsDF.twoSum64(-88.0421795513, v * 1e-5);
        return { x: x[0], xLo: x[1], y: y[0], yLo: y[1] };
      }
      var view = {
        center: { x: center[0], xLo: center[1], y: -88.0421795513, yLo: 0 }, scale: 1e-5, zoom: (200 / 0.17) / 1e-5,
        display: "colorzoom", lowSaturation: true, precision: "tf", speed: 4, volume: 0.35,
        inspect: [
          { type: "point", a: at(0.0115, -0.0075), places: 14 },
          { type: "line", a: at(-0.2875, -0.1018), b: at(0.2973, 0.143), count: 45, places: 14 },
          { type: "contour", a: at(-0.3691, -0.1426), b: at(0.3925, 0.2246), points: [at(-0.3691, -0.1426), at(0.01, 0.05), at(0.3925, 0.2246)], places: 20 },
          { type: "contour", a: at(0.1, 0.1), b: at(0.2, 0.2), points: [at(0.1, 0.1), at(0.2, 0.2)], places: 14 },
        ],
      };
      function near(p, q, places) {
        var tolerance = Math.pow(10, -places);
        return !!q && Math.abs((q.x - p.x) + (q.xLo - p.xLo)) <= tolerance && Math.abs((q.y - p.y) + (q.yLo - p.yLo)) <= tolerance;
      }
      function sameGroup(group, i) {
        var got = back.inspect[i];
        return !!got && got.type === group.type && got.places === group.places && got.count === group.count &&
          near(group.a, got.a, group.places) && (!group.b || near(group.b, got.b, group.places)) &&
          (!group.points || (!!got.points && got.points.length === group.points.length &&
            group.points.every(function (p, k) { return near(p, got.points[k], group.places); })));
      }
      var fragment = ShareUrl.encode({ page: "map", scene: scene, view: view });
      var back = ShareUrl.decode(fragment).view;
      var viewOk = back.display === "colorzoom" && back.lowSaturation === true && back.precision === "tf" && back.speed === 4 && back.volume === 0.35 &&
        Math.abs(back.zoom / view.zoom - 1) < 1e-9 && back.center.y === view.center.y &&
        Math.abs((back.center.x - view.center.x) + (back.center.xLo - view.center.xLo)) < 1e-14 &&
        back.inspect.length === view.inspect.length && view.inspect.every(sameGroup);
      ShareUrl.setOmittedPrecision("auto");
      var untouched = ShareUrl.encode({
        page: "map", scene: scene,
        view: { center: { x: 0, xLo: 0, y: 0, yLo: 0 }, scale: 200 / 0.17, zoom: 1, display: "standard", lowSaturation: false, precision: "auto", speed: 1, volume: 0, inspect: [] },
      });
      ShareUrl.setOmittedPrecision(null);
      var bare = untouched === "map/v:" + ShareUrl.VERSION + "," + ShareUrl.encodeScene(scene).join(",");
      return {
        pass: viewOk && bare,
        detail: "view round trip " + (viewOk ? "exact" : "DIFFERS: " + canonicalJSON(back)) + "; untouched view adds nothing=" + bare +
          "; view fields: " + fragment.slice(fragment.indexOf("frmh:") + 9),
      };
    }
  );

  addTest(
    "A link without a precision, sound or speed leaves the viewer's own settings alone",
    "share-url.js reads a missing prec, snd or sped (or an unknown precision code) as undefined, which applyShareView leaves alone, so a phone on float32 stays on float32; the encoder leaves out the device's own default precision, muted and 1x, and writes anything else",
    function () {
      var scene = everythingScene();
      var bare = "map/v:" + ShareUrl.VERSION + "," + ShareUrl.encodeScene(scene).join(",");
      ShareUrl.setOmittedPrecision("auto");
      var quietDesktop = ShareUrl.encode({ page: "map", scene: scene, view: { precision: "auto", volume: 0, speed: 1 } }) === bare;
      var loud = ShareUrl.encode({ page: "map", scene: scene, view: { precision: "f32", volume: 0.5, speed: 2 } });
      ShareUrl.setOmittedPrecision("f32");
      var quietPhone = ShareUrl.encode({ page: "map", scene: scene, view: { precision: "f32" } }) === bare;
      var phoneAuto = /,prec:auto$/.test(ShareUrl.encode({ page: "map", scene: scene, view: { precision: "auto" } }));
      ShareUrl.setOmittedPrecision(null);
      var back = ShareUrl.decode(loud).view;
      var roundTrip = /,prec:f32,sped:2,snd:\.5$/.test(loud) && back.precision === "f32" && back.volume === 0.5 && back.speed === 2;
      var none = ShareUrl.decode("#" + bare).view;
      var unset = none.precision === undefined && none.volume === undefined && none.speed === undefined;
      var odd = ShareUrl.decode("#" + bare + ",prec:zz").view.precision === undefined;
      return {
        pass: quietDesktop && quietPhone && phoneAuto && roundTrip && unset && odd,
        detail: "own default adds nothing: desktop " + quietDesktop + ", phone " + quietPhone + "; Auto on a phone written=" + phoneAuto + "; " +
          loud.slice(loud.lastIndexOf("frmh:")) + " reads back " + back.precision + "/" + back.speed + "/" + back.volume +
          "; no fields read as " + none.precision + "/" + none.speed + "/" + none.volume + "; an unknown precision reads as unset=" + odd,
      };
    }
  );

  addTest(
    "Every link starts with its format version, a scene link without one is refused, and a newer one is flagged",
    "share-url.js writes v:1.0 (ShareUrl.VERSION) as the first field of every page's link. decode refuses a scene with no v (a bare #bldr/ needs none) or a v that isn't a version, and sets newerVersion past ShareUrl.VERSION; a newer link that can't be read says so in its error",
    function () {
      var scene = everythingScene(), head = "v:" + ShareUrl.VERSION + ",", tail = ",body:ci:0:0:0:30,frmw:900,frmh:600";
      function refusal(link) { try { ShareUrl.decode(link); return ""; } catch (err) { return err.message; } }
      var first = ["bldr", "map", "movi"].every(function (page) {
        return ShareUrl.encode({ page: page, scene: scene, view: { precision: "f32" } }).indexOf(page + "/" + head) === 0;
      });
      var own = ShareUrl.decode("#" + ShareUrl.encode({ page: "map", scene: scene, view: {} }));
      var read = own.version === ShareUrl.VERSION && own.newerVersion === false;
      var missing = refusal("#map/body:ci:0:0:0:30,frmw:900,frmh:600");
      var bare = ShareUrl.decode("#bldr/");
      var bareOk = !!bare && bare.scene === null && refusal("#bldr/") === "";
      var malformed = refusal("#map/v:one" + tail);
      var newer = ["1.1", "1.10", "2", "2.0"].filter(function (v) { return !ShareUrl.decode("#map/v:" + v + tail).newerVersion; });
      var notNewer = ["1.0", "1", "0.9"].filter(function (v) { return ShareUrl.decode("#map/v:" + v + tail).newerVersion; });
      var unreadable = refusal("#map/v:2.0,body:zz:1:2:3:4,frmw:900,frmh:600");
      var says = unreadable.indexOf(ShareUrl.NEWER_VERSION_MESSAGE) !== -1 && refusal("#map/v:1.0,body:zz:1:2:3:4").indexOf("newer") === -1;
      return {
        pass: first && read && missing !== "" && bareOk && malformed !== "" && !newer.length && !notNewer.length && says,
        detail: "v first on every page=" + first + "; read back=" + read + "; no v refused: " + (missing || "NO") + "; bare #bldr/ ok=" + bareOk +
          "; bad v refused: " + (malformed || "NO") + "; missed as newer: " + (newer.join(" ") || "none") + "; wrongly newer: " + (notNewer.join(" ") || "none") +
          "; newer unreadable link says so=" + says,
      };
    }
  );

  addTest(
    "A link's Inspect points or keyframes that can't be read are reported, not just dropped",
    "share-url.js's decodeView falls back to a field's default when it can't be read, and lists the field in view.unread, which is how the map knows to say that a link's Inspect points or movie keyframes were lost (one bad entry drops its whole list) and the player to say why it has no movie",
    function () {
      var scene = everythingScene();
      var base = "#map/v:1.0," + ShareUrl.encodeScene(scene).join(",");
      var bad = ShareUrl.decode(base + ",zoom:3,insp:p:.1:.1;p:abc:0,kfrm:0:0:1:1000;0:0:1").view;
      var badOk = bad.inspect.length === 0 && bad.movie.keyframes.length === 0 && bad.zoom === 3 &&
        bad.unread.indexOf("insp") !== -1 && bad.unread.indexOf("kfrm") !== -1 && bad.unread.length === 2;
      var good = ShareUrl.decode(base + ",zoom:3,insp:p:.1:.1;p:.2:.2,kfrm:0:0:1:1000;0:0:2:500").view;
      var goodOk = good.inspect.length === 2 && good.movie.keyframes.length === 2 && good.unread.length === 0;
      return {
        pass: badOk && goodOk,
        detail: "bad lists dropped and listed=" + badOk + " (unread " + JSON.stringify(bad.unread) + "); good lists kept with nothing unread=" + goodOk,
      };
    }
  );

  addTest(
    "An Inspect point in a link keeps the digits of the zoom it was picked at, however far out the view is",
    "share-url.js's insp field - a point is written as view heights from the link's center, which a view zoomed far out from where the point was picked can't hold in a float. The offsets are worked out exactly against the center and zoom as the link writes them, to the point's own places (written only when they differ from the view's), so it comes back within a millionth of its own pixel at every depth. Links from before places existed still read as they did",
    function () {
      if (typeof BigInt !== "function") return { pass: true, detail: "no BigInt in this browser: points keep float64 precision" };
      function exact(x) {
        var bitsView = new DataView(new ArrayBuffer(8));
        bitsView.setFloat64(0, x);
        var top = bitsView.getUint32(0), low = bitsView.getUint32(4), ex = (top >>> 20) & 0x7FF;
        var m = BigInt(top & 0xFFFFF) * BigInt(4294967296) + BigInt(low);
        if (ex) m += BigInt(4503599627370496);
        return { m: (top >>> 31) ? -m : m, e: ex ? ex - 1075 : -1074 };
      }
      function ddDistance(a0, a1, b0, b1) { // |(a0 + a1) - (b0 + b1)|, exactly, then as a float
        var parts = [exact(a0), exact(a1), exact(-b0), exact(-b1)].filter(function (p) { return p.m !== BigInt(0); });
        if (!parts.length) return 0;
        var e = Math.min.apply(null, parts.map(function (p) { return p.e; }));
        var sum = BigInt(0);
        parts.forEach(function (p) { sum += p.m << BigInt(p.e - e); });
        if (sum < BigInt(0)) sum = -sum;
        var cut = Math.max(0, sum.toString(2).length - 60);
        return Number(sum >> BigInt(cut)) * Math.pow(2, e + cut);
      }
      var seed = 20261012;
      function random() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
      var scene = everythingScene(), worst = 0, worstAt = "", wrongPlaces = 0, unstable = 0;
      for (var i = 0; i < 300; i++) {
        var pickZoom = Math.pow(10, random() * 26), pickScale = (200 / 0.17) / pickZoom;
        var cx = PhysicsDF.twoSum64((random() - 0.5) * 400, (random() - 0.5) * 1e-14), cy = PhysicsDF.twoSum64((random() - 0.5) * 400, (random() - 0.5) * 1e-14);
        var px = PhysicsDF.twoSum64(cx[0], cx[1] + (random() - 0.5) * pickScale), py = PhysicsDF.twoSum64(cy[0], cy[1] + (random() - 0.5) * pickScale);
        var point = { x: px[0], xLo: px[1], y: py[0], yLo: py[1] }, places = ShareUrl.centerDecimals(pickScale);
        // Shared from a view zoomed out by up to the whole range, centered somewhere else.
        var zoom = pickZoom / Math.pow(10, random() * Math.log10(pickZoom));
        var linkCenter = PhysicsDF.twoSum64(cx[0] + (random() - 0.5) * (200 / 0.17) / zoom, 0);
        var view = { center: { x: linkCenter[0], xLo: linkCenter[1], y: cy[0], yLo: cy[1] }, scale: (200 / 0.17) / zoom, zoom: zoom,
          inspect: [{ type: "point", a: point, places: places }] };
        var fragment = ShareUrl.encode({ page: "map", scene: scene, view: view });
        var got = ShareUrl.decode(fragment).view.inspect[0];
        var pixels = Math.max(ddDistance(got.a.x, got.a.xLo, point.x, point.xLo), ddDistance(got.a.y, got.a.yLo, point.y, point.yLo)) / (pickScale / 1000);
        if (pixels > worst) { worst = pixels; worstAt = "picked at " + pickZoom.toExponential(1) + "x, shared at " + zoom.toExponential(1) + "x"; }
        if (got.places !== places) wrongPlaces++;
        if (ShareUrl.encode(ShareUrl.decode(fragment)) !== fragment) unstable++;
      }
      var old = ShareUrl.decode("#map/v:1.0,body:ci:0:0:0:30,ctrx:-14.318359,ctry:57.44,zoom:3.2,insp:p:.0115:.0075;l:-.2875:-.1018:.2973:.143:30;p:1e-7:-2.5e-8").view;
      var oldScale = (200 / 0.17) / 3.2;
      function oldAt(p, u, v) {
        return Math.abs((p.x + p.xLo) - (-14.318359 + u * oldScale)) < 1e-12 && Math.abs((p.y + p.yLo) - (57.44 + v * oldScale)) < 1e-12;
      }
      var oldOk = old.inspect.length === 3 && oldAt(old.inspect[0].a, 0.0115, 0.0075) && oldAt(old.inspect[1].a, -0.2875, -0.1018) &&
        oldAt(old.inspect[1].b, 0.2973, 0.143) && old.inspect[1].count === 30 && oldAt(old.inspect[2].a, 1e-7, -2.5e-8) &&
        old.inspect.every(function (group) { return group.places === ShareUrl.centerDecimals(oldScale); });
      // A grid is its box's two corners.
      var gridState = ShareUrl.decode("#map/v:1.0,body:ci:0:0:0:30,ctrx:-14.318359,ctry:57.44,zoom:3.2,insp:g:-.25:-.1:.3:.15:9");
      var grid = gridState.view.inspect[0], again = ShareUrl.decode(ShareUrl.encode(gridState)).view.inspect[0];
      var gridOk = grid.type === "grid" && grid.size === 9 && oldAt(grid.a, -0.25, -0.1) && oldAt(grid.b, 0.3, 0.15) && again.type === "grid" && again.size === 9 &&
        again.a.x === grid.a.x && again.a.xLo === grid.a.xLo && again.b.y === grid.b.y && again.b.yLo === grid.b.yLo;
      return {
        pass: worst <= 1e-6 && wrongPlaces === 0 && unstable === 0 && oldOk && gridOk,
        detail: "worst of 300 points: " + worst.toExponential(2) + " of its own pixel (" + worstAt + "); places wrong " + wrongPlaces +
          "; re-encoded differently " + unstable + "; links from before places read as they did=" + oldOk + "; grid round trip=" + gridOk,
      };
    }
  );

  addTest(
    "Links survive how they actually arrive, and the ones that can't be read say why",
    "share-url.js's decode - chat apps drop a trailing '!' or ',' from the link they detect (so no link may end in one: the frame size follows the bodies for exactly this reason), some software percent-encodes the punctuation, and a link lifted out of a sentence brings the sentence's own full stop. A scene that can't be read must throw something showable rather than load as something else; a view field that can't be read is dropped, since the right map framed slightly wrong beats no map",
    function () {
      var scene = everythingScene();
      scene.bodies = [scene.bodies[1]]; // one anchored line: its "!" is the last character of the body list
      scene.hinges = []; scene.xInput = scene.yInput = scene.output = null;
      var fragment = ShareUrl.encode({ page: "bldr", scene: scene });
      var want = canonicalJSON(ShareUrl.decode(fragment));
      var endsClean = /[A-Za-z0-9]$/.test(fragment);
      var survives = [encodeURIComponent(fragment).replace(/%2F/g, "/"), fragment + ".", fragment + ").", fragment + ",futr:1:2:3"]
        .filter(function (mangled) { return canonicalJSON(ShareUrl.decode("#" + mangled)) !== want; });
      var ignored = ["", "#", "#editor", "#grid-view", "#maps/body:ci:0:0:0:30"].filter(function (other) { return ShareUrl.decode(other) !== null; });
      var unreadable = ["#bldr/v:1.0,body:zz:1:2:3:4", "#bldr/v:1.0,body:ci:1:2:3", "#bldr/v:1.0,body:ci:1:2:3:0", "#bldr/v:1.0,body:ci:1:0x10:3:4",
        "#bldr/v:1.0,body:ci:1:2:3:4,hnge:0:1:2", "#bldr/v:1.0,body:ci:1:2:3:4,outp:0.nope", "#bldr/v:1.0,body:ci:1:2:3:4,edge:nope", "#bldr/v:1.0,body:ci:1:2:3:4,coll:yes"];
      var accepted = unreadable.filter(function (bad) {
        try { ShareUrl.decode(bad); return true; } catch (err) { return !err.message; }
      });
      var lenient = ShareUrl.decode("#map/v:1.0,body:ci:1:2:3:4,zoom:banana,ctrx:12.5,disp:nope,insp:q:1:2").view;
      var lenientOk = lenient.zoom === 1 && lenient.center.x === 12.5 && lenient.display === "standard" && lenient.inspect.length === 0;
      return {
        pass: endsClean && survives.length === 0 && ignored.length === 0 && accepted.length === 0 && lenientOk,
        detail: "ends in a letter or digit=" + endsClean + "; mangled forms misread: " + (survives.length || "none") +
          "; other sites' anchors mistaken for links: " + (ignored.length || "none") + "; unreadable scenes accepted: " +
          (accepted.length ? accepted.join(" ") : "none of " + unreadable.length) + "; bad view fields dropped without losing the rest=" + lenientOk,
      };
    }
  );

  // ---- Movies (movie-path.js, and their fields in share-url.js) ----

  function movieKeyframe(x, y, scale, step, seconds, friction) {
    var key = { center: { x: x, xLo: 0, y: y, yLo: 0 }, scale: scale, step: step || 0, seconds: seconds === undefined ? null : seconds };
    if (friction !== undefined) key.friction = friction;
    return key;
  }
  function viewDistance(p, q) {
    return Math.hypot((p.x - q.x) + (p.xLo - q.xLo), (p.y - q.y) + (p.yLo - q.yLo));
  }

  addTest(
    "A movie's camera lands exactly on every keyframe, however far it pans while it zooms",
    "movie-path.js's path(): the textbook form of van Wijk & Nuij's zoom-and-pan path gives the position as a FRACTION of the whole pan, good to one part in 1e16, and subtracts two numbers that grow with the zoom ratio to get it. Both are harmless across a UI transition's 10x and ruinous across this map's 1e12x: on the move below the textbook form ends thousands of views from its keyframe. Each half of the path is measured from its own end instead, so both ends are exact and the halves have to meet in the middle",
    function () {
      var cases = [
        ["gentle", movieKeyframe(0, 0, 1000), movieKeyframe(900, -400, 300)],
        ["pure pan", movieKeyframe(0, 0, 500), movieKeyframe(800, 0, 500)],
        ["pure zoom 1e20", movieKeyframe(12.5, -3, 1000), movieKeyframe(12.5, -3, 1e-17)],
        ["pan 1000 views while zooming in 1e12", movieKeyframe(0, 0, 1), movieKeyframe(1000, 250, 1e-12)],
        ["zoom out 1e15 and pan", movieKeyframe(3.3333, 1.25, 1e-15), movieKeyframe(-40, 9, 1)],
      ];
      var worstEnd = 0, worstSeam = 0, worstHop = 0, bad = [];
      cases.forEach(function (c) {
        var from = c[1], to = c[2], route = MoviePath.path(from, to);
        var start = route.at(0), end = route.at(1);
        var endError = Math.max(viewDistance(start.center, from.center) / from.scale, viewDistance(end.center, to.center) / to.scale,
          Math.abs(start.scale / from.scale - 1), Math.abs(end.scale / to.scale - 1));
        var before = route.at(0.5 - 1e-12), after = route.at(0.5);
        var seam = Math.max(viewDistance(before.center, after.center) / after.scale, Math.abs(before.scale / after.scale - 1));
        var previous = start, hop = 0, finite = true;
        for (var k = 1; k <= 400; k++) {
          var v = route.at(k / 400);
          if (!(v.scale > 0) || !isFinite(v.center.x + v.center.y)) finite = false;
          hop = Math.max(hop, viewDistance(v.center, previous.center) / Math.max(v.scale, previous.scale));
          previous = v;
        }
        worstEnd = Math.max(worstEnd, endError); worstSeam = Math.max(worstSeam, seam); worstHop = Math.max(worstHop, hop);
        if (endError > 1e-9 || seam > 1e-6 || hop > 0.1 || !finite || !(route.length > 0)) bad.push(c[0]);
      });
      // Far apart, the path pulls back until both ends are in view.
      var far = MoviePath.path(movieKeyframe(0, 0, 10), movieKeyframe(5000, 0, 10)), peak = 0;
      for (var j = 0; j <= 100; j++) peak = Math.max(peak, far.at(j / 100).scale);
      return {
        pass: bad.length === 0 && peak > 1000,
        detail: (bad.length ? "FAILED: " + bad.join(", ") + "; " : "") + "across " + cases.length + " moves: worst miss at a keyframe " +
          worstEnd.toExponential(1) + " views, worst gap where the halves meet " + worstSeam.toExponential(1) +
          " views, biggest hop in 1/400 of a move " + worstHop.toFixed(3) + " views; a 500-view pan pulls back from scale 10 to " + peak.toFixed(0),
      };
    }
  );

  addTest(
    "A movie's frames: counted from its seconds, eased, looped without a jump, and the simulation rewinds as well as advances",
    "movie-path.js's frames() - a keyframe holds the Map Evolution frame as well as the view, so a move can run the physics backwards; a movie starts and ends at rest (and a keyframe with a hold beside it is at rest) so the camera never starts or stops with a jerk; and 'Return to First Keyframe' closes the movie with one more move so that played on a loop its last frame leads into its first",
    function () {
      var keys = [movieKeyframe(0, 0, 1000, 0), movieKeyframe(100, 50, 100, 500, 2), movieKeyframe(100, 50, 100, 200, 1)];
      var looped = MoviePath.frames(keys, true), open = MoviePath.frames(keys, false);
      var closing = MoviePath.autoSeconds(keys[2], keys[0]);
      var counts = looped.length === Math.round((2 + 1 + closing) * MoviePath.FPS) && open.length === (2 + 1) * MoviePath.FPS + 1;
      var last = open[open.length - 1];
      var endsOnKeyframe = last.center.x === 100 && last.scale === 100 && last.step === 200;
      var wraps = viewDistance(looped[looped.length - 1].center, looped[0].center) / looped[0].scale < 0.01;
      var rewinds = open[60].step === 500 && open[75].step < 500 && open[75].step > 200 &&
        open.every(function (f) { return f.step === Math.round(f.step); });
      var ease = MoviePath.ease, monotonic = true;
      for (var m = 1; m <= 1000; m++) if (ease(m / 1000) < ease((m - 1) / 1000)) monotonic = false;
      var eased = monotonic && ease(0) === 0 && ease(1) === 1 && ease(1e-3) < 1e-8 && 1 - ease(1 - 1e-3) < 1e-8;
      var smooth = 0;
      for (var n = 1; n < looped.length; n++) {
        smooth = Math.max(smooth, viewDistance(looped[n].center, looped[n - 1].center) / Math.min(looped[n].scale, looped[n - 1].scale));
      }
      var degenerate = MoviePath.frames([keys[0]], true).length === 1 && MoviePath.frames([], true).length === 0;
      return {
        pass: counts && endsOnKeyframe && wraps && rewinds && eased && smooth < 0.25 && degenerate,
        detail: looped.length + " frames looped (closing move worked out at " + closing + "s), " + open.length + " open; ends on its last keyframe=" +
          endsOnKeyframe + "; last frame leads into the first=" + wraps + "; simulation frame at the 2nd keyframe " + open[60].step +
          " then mid-rewind " + open[75].step + "; ease flat at both ends=" + eased + "; biggest frame-to-frame hop " + smooth.toFixed(3) + " views",
      };
    }
  );

  addTest(
    "A movie passes through a keyframe on its way at full speed, and comes to rest at one it turns round at",
    "movie-path.js's frames() - a movie that stopped dead at every keyframe would make 1x -> 100x -> 10000x a zoom in two lurches. Each keyframe is given the mean of the velocities arriving and leaving, axis by axis: on the way somewhere they agree and the camera sails through at speed, and on an axis where the camera turns round (in to 1e8x, back out to 1e4x) it eases to a halt. The first and last keyframes of a movie that doesn't loop are always at rest",
    function () {
      function zoomKeyframe(zoom) { return movieKeyframe(0, 0, 1 / zoom, 0); }
      // The zoom's slope, in decades per second, either side of each keyframe.
      function slopes(keys, loop) {
        var frames = MoviePath.frames(keys, loop), moves = MoviePath.moves(keys, loop);
        var z = frames.map(function (f) { return Math.log10(1 / f.scale); });
        var slope = function (i) { return (z[i + 1] - z[i]) * MoviePath.FPS; };
        var at = 0, out = [];
        moves.forEach(function (move) {
          out.push({ before: at > 0 ? slope(at - 1) : 0, after: slope(at) });
          at += Math.round(move.seconds * MoviePath.FPS);
        });
        out.push({ before: slope(z.length - 2), after: 0 });
        return out;
      }
      var through = slopes([zoomKeyframe(1), zoomKeyframe(100), zoomKeyframe(10000)], false);
      var turn = slopes([zoomKeyframe(1), zoomKeyframe(1e8), zoomKeyframe(1e4)], false);
      var loop = slopes([zoomKeyframe(1), zoomKeyframe(100), zoomKeyframe(10000)], true);
      var rest = function (s) { return Math.abs(s) < 0.01; };
      var sails = through[1].before > 0.3 && Math.abs(through[1].after - through[1].before) < 0.01;
      var endsAtRest = rest(through[0].after) && rest(through[2].before) && rest(turn[0].after) && rest(turn[2].before);
      var halts = rest(turn[1].before) && rest(turn[1].after);
      // Looped, the first keyframe is a turnaround too (out to 10000x, then back in to 1x) and rests; the middle one still sails.
      var loopRests = rest(loop[0].after) && rest(loop[2].before) && rest(loop[2].after) && loop[1].before > 0.3 && Math.abs(loop[1].after - loop[1].before) < 0.01;
      return {
        pass: sails && endsAtRest && halts && loopRests,
        detail: "1x->100x->10000x passes 100x at " + through[1].before.toFixed(2) + " -> " + through[1].after.toFixed(2) + " decades/s (ends " +
          through[0].after.toFixed(3) + ", " + through[2].before.toFixed(3) + "); 1x->1e8x->1e4x turns at 1e8x at " +
          turn[1].before.toFixed(3) + " -> " + turn[1].after.toFixed(3) + "; looped, the first keyframe rests=" + loopRests,
      };
    }
  );

  addTest(
    "A movie's link carries its keyframes, each with the digits its own zoom can use",
    "share-url.js's kfrm/size/aa/loop - the player renders from its address alone, so the keyframes are the movie, and how the map is drawn (display mode, Low Saturation) rides along with them. A keyframe's center is written to the precision of THAT keyframe's zoom, which is what keeps a movie that dives to 1e8x from costing thirty digits on its wide shots; a keyframe movie's link has no view of its own, so none of the map's view fields belong in it, while a movie of the Inspect tab (subj:insp) carries the view and points it films, and its look",
    function () {
      var deep = PhysicsDF.twoSum64(213.41826094537, 3.1e-15);
      var movie = { size: { width: 1080, height: 1920 }, antialias: false, loop: false, keyframes: [
        { center: { x: 0, xLo: 0, y: 0, yLo: 0 }, scale: 200 / 0.17, zoom: 1, step: 1000, seconds: null },
        { center: { x: deep[0], xLo: deep[1], y: -88.0421795513, yLo: 0 }, scale: 1e-5, zoom: (200 / 0.17) / 1e-5, step: 500, seconds: 4.26 },
      ] };
      var scene = everythingScene();
      var fragment = ShareUrl.encode({ page: "movi", scene: scene, view: { display: "laplacian", lowSaturation: true, precision: "auto", movie: movie } });
      var back = ShareUrl.decode(fragment);
      var k = back.view.movie.keyframes;
      var keyframesOk = k.length === 2 && k[0].zoom === 1 && k[0].step === 1000 && k[0].seconds === null &&
        k[1].step === 500 && k[1].seconds === 4.3 && Math.abs(k[1].zoom / movie.keyframes[1].zoom - 1) < 1e-9 &&
        Math.abs((k[1].center.x - deep[0]) + (k[1].center.xLo - deep[1])) < 1e-14;
      var settingsOk = back.page === "movi" && back.view.movie.size.width === 1080 && back.view.movie.size.height === 1920 &&
        back.view.movie.antialias === false && back.view.movie.loop === false &&
        back.view.display === "laplacian" && back.view.lowSaturation === true && back.view.precision === "auto" && canonicalJSON(back.scene) === canonicalJSON(scene);
      var noViewFields = !/ctrx|ctry|zoom:|insp/.test(fragment);
      // The map's own link keeps the keyframes, and says nothing about movies while there are none.
      var mapView = { center: { x: 0, xLo: 0, y: 0, yLo: 0 }, scale: 200 / 0.17, zoom: 1, movie: movie };
      var mapKeeps = ShareUrl.decode(ShareUrl.encode({ page: "map", scene: scene, view: mapView })).view.movie.keyframes.length === 2;
      mapView.movie = { keyframes: [], size: { width: 640, height: 360 }, antialias: false, loop: false };
      var silent = !/kfrm|size|aa:|loop/.test(ShareUrl.encode({ page: "map", scene: scene, view: mapView }));
      // A movie of the Inspect tab: the view, its points, the size and the look; and a map with points keeps the size.
      var inspectView = { center: { x: 1.5, xLo: 0, y: -2, yLo: 0 }, scale: 100, zoom: 3, speed: 2, volume: 0.5, inspect: [{ type: "point", a: { x: 6, xLo: 0, y: -4.9, yLo: 0 } }],
        movie: { keyframes: [], size: { width: 1000, height: 1000 }, antialias: true, loop: true, subject: "inspect", background: "plain", pace: 0.25, trail: "fade" } };
      var inspectBack = ShareUrl.decode(ShareUrl.encode({ page: "movi", scene: scene, view: inspectView })).view;
      var inspectOk = inspectBack.movie.subject === "inspect" && inspectBack.movie.background === "plain" && inspectBack.movie.pace === 0.25 && inspectBack.movie.trail === "fade" &&
        inspectBack.movie.size.width === 1000 && inspectBack.inspect.length === 1 && inspectBack.speed === 2 && inspectBack.volume === 0.5 && inspectBack.zoom === 3;
      inspectView.movie.subject = undefined;
      var mapWithPoints = ShareUrl.encode({ page: "map", scene: scene, view: inspectView });
      var mapLookOk = /size:1000x1000/.test(mapWithPoints) && !/subj|bkgd|fill|pace|trl/.test(mapWithPoints);
      var defaults = ShareUrl.decode("#map/v:1.0,body:ci:0:0:0:30").view.movie;
      var oddLook = ShareUrl.decode("#movi/v:1.0,body:ci:0:0:0:30,subj:zzz,bkgd:zzz").view.movie;
      var badSize = ShareUrl.decode("#map/v:1.0,body:ci:0:0:0:30,size:20000x10").view.movie.size;
      return {
        pass: keyframesOk && settingsOk && noViewFields && mapKeeps && silent && inspectOk && mapLookOk && defaults.size.width === 1280 && defaults.size.height === 720 &&
          defaults.antialias === true && defaults.loop === true && defaults.keyframes.length === 0 && badSize.width === 1280 && badSize.height === 720 &&
          defaults.subject === "map" && defaults.background === "grid" && defaults.pace === 1 && oddLook.subject === "map" && oddLook.background === "grid",
        detail: "keyframes " + (keyframesOk ? "exact" : "DIFFER: " + JSON.stringify(k)) + "; settings and scene=" + settingsOk +
          "; no map-view fields in a movie link=" + noViewFields + "; a map link keeps them=" + mapKeeps + " and is silent without any=" + silent +
          "; an Inspect movie round-trips=" + inspectOk + "; a map with points keeps the size and no look=" + mapLookOk +
          "; " + fragment.slice(fragment.indexOf("kfrm")),
      };
    }
  );

    addTest(
    "A movie keeps its velocity through a keyframe where it changes direction",
    "movie-path.js's frames() - each move is its own zoom-and-pan route, and two routes meet at a keyframe at an angle. Both moves leave and arrive with the keyframe's one velocity: the part along each route rides its ease, the rest is an offset that is zero at both keyframes. So the camera rounds a corner with no jump in pan or zoom, at any depth, and still lands on every keyframe",
    function () {
      // Pan in views and zoom in ln, per frame, from frame p to frame q.
      function velocity(p, q) {
        return [((q.center.x - p.center.x) + (q.center.xLo - p.center.xLo)) / q.scale,
          ((q.center.y - p.center.y) + (q.center.yLo - p.center.yLo)) / q.scale, Math.log(q.scale / p.scale)];
      }
      // Worst change of velocity across a keyframe, as a share of the speed there, and worst miss of one.
      function corners(keys, loop) {
        var frames = MoviePath.frames(keys, loop), moves = MoviePath.moves(keys, loop), n = frames.length;
        var at = 0, jump = 0, miss = 0;
        moves.forEach(function (move, j) {
          at += Math.round(move.seconds * MoviePath.FPS);
          if (!loop && j === moves.length - 1) return; // the movie's end, at rest
          var i = at % n, key = keys[(j + 1) % keys.length];
          var before = velocity(frames[(i + n - 1) % n], frames[i]), after = velocity(frames[i], frames[(i + 1) % n]);
          var speed = Math.max(Math.hypot.apply(null, before), Math.hypot.apply(null, after));
          jump = Math.max(jump, Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]) / speed);
          miss = Math.max(miss, viewDistance(frames[i].center, key.center) / key.scale, Math.abs(frames[i].scale / key.scale - 1));
        });
        return { jump: jump, miss: miss };
      }
      var cases = [
        ["5 views right, then 5 up", corners([movieKeyframe(0, 0, 100), movieKeyframe(500, 0, 100), movieKeyframe(500, 500, 100)], false)],
        ["in to 1e8x, then 5 views across", corners([movieKeyframe(0, 0, 1), movieKeyframe(0.3, 0.2, 1e-8), movieKeyframe(0.3 + 5e-8, 0.2, 1e-8)], false)],
        ["a square, looped", corners([movieKeyframe(0, 0, 100), movieKeyframe(500, 0, 100), movieKeyframe(500, 500, 100), movieKeyframe(0, 500, 100)], true)],
      ];
      var bad = cases.filter(function (c) { return !(c[1].jump < 0.05 && c[1].miss < 1e-9); });
      return {
        pass: bad.length === 0,
        detail: cases.map(function (c) { return c[0] + ": velocity change " + (100 * c[1].jump).toFixed(1) + "% of the speed, miss " + c[1].miss.toExponential(1) + " views"; }).join("; "),
      };
    }
  );

  addTest(
    "A movie's simulation frames move at whole rates between -2 and 2, held in runs, and meet every keyframe's step",
    "movie-path.js's frames() - a frame shows a whole simulation frame, so a smooth rate of 0.5 per frame rounded frame by frame comes out 0, 1, 0, 1: a stutter. Between -2 and 2 the rate is held at a whole number for runs (Viterbi, with a cost per switch); above 2 it may vary frame to frame. Every keyframe's step is still met",
    function () {
      function keyframe(step, seconds) { return movieKeyframe(0, 0, 100, step, seconds); }
      // Stutters (a rate under 2 either way held under 4 frames, not on its way from one rate to another) and keyframe steps met.
      function check(keys, loop) {
        var frames = MoviePath.frames(keys, loop), moves = MoviePath.moves(keys, loop);
        var at = 0, exact = frames[0].step === keys[0].step;
        moves.forEach(function (move, j) {
          at += Math.round(move.seconds * MoviePath.FPS);
          if (at < frames.length) exact = exact && frames[at].step === keys[(j + 1) % keys.length].step;
        });
        var runs = [];
        for (var k = 1; k < frames.length; k++) {
          var d = frames[k].step - frames[k - 1].step, last = runs[runs.length - 1];
          if (last && last.rate === d) last.length++; else runs.push({ rate: d, length: 1 });
        }
        var stutters = 0;
        for (var i = 1; i < runs.length - 1; i++) {
          var a = runs[i - 1].rate, b = runs[i].rate, c = runs[i + 1].rate;
          if (Math.abs(b) < 2 && runs[i].length < 4 && !((a < b && b < c) || (a > b && b > c))) stutters++;
        }
        return { exact: exact, stutters: stutters, runs: runs.length };
      }
      var rewind = [keyframe(600), keyframe(570, 2), keyframe(540, 2), keyframe(510, 2)];
      var cases = [
        ["rewind at about -0.5", check(rewind, false)],
        ["the same, looped", check(rewind, true)],
        ["speed up, then slow down", check([keyframe(0), keyframe(100, 3), keyframe(700, 3), keyframe(750, 3)], false)],
        ["forward, rewind, forward", check([keyframe(200), keyframe(400, 2), keyframe(300, 2), keyframe(330, 3)], false)],
        ["10 frames in 10 seconds", check([keyframe(1000), keyframe(1010, 10)], false)],
      ];
      var bad = cases.filter(function (c) { return !(c[1].exact && c[1].stutters === 0); });
      return {
        pass: bad.length === 0,
        detail: cases.map(function (c) { return c[0] + ": keyframes met=" + c[1].exact + ", " + c[1].runs + " runs, " + c[1].stutters + " stutters"; }).join("; "),
      };
    }
  );

  addTest(
    "A movie's friction eases from keyframe to keyframe, lands on each one, and holds where they agree",
    "movie-path.js's frames() - with the Settings toggle on, each keyframe has a friction and the player renders each frame at the one frames() gives it. It eases on the same quintic as the simulation frames, with the same keyframe rate (the mean of arriving and leaving, zero where they turn round), clamped to 0..0.99; a keyframe without one takes the scene's, and a movie where none has one gets frames with no friction at all, so it renders as it did",
    function () {
      function frictions(keys, loop, sceneFriction) { return MoviePath.frames(keys, loop, sceneFriction).map(function (f) { return f.friction; }); }
      function key(x, seconds, friction) { return movieKeyframe(x, 0, 100, 0, seconds, friction); }
      var rise = frictions([key(0, null, 0.1), key(50, 2, 0.6)], false), mid = rise[Math.floor(rise.length / 2)];
      var rises = rise[0] === 0.1 && rise[rise.length - 1] === 0.6 && mid > 0.1 && mid < 0.6 &&
        rise.every(function (f, i) { return i === 0 || f >= rise[i - 1]; });
      var loopKeys = [movieKeyframe(0, 0, 100, 0, 1, 0.2), movieKeyframe(60, 0, 100, 0, 1.5, 0.5), movieKeyframe(60, 40, 100, 0, 2, 0.05)];
      var looped = frictions(loopKeys, true), at = 0, lands = looped[0] === 0.2;
      MoviePath.moves(loopKeys, true).forEach(function (move, j) {
        at += Math.round(move.seconds * MoviePath.FPS);
        if (looped[at % looped.length] !== loopKeys[(j + 1) % loopKeys.length].friction) lands = false;
      });
      var inRange = looped.every(function (f) { return f >= 0 && f <= MoviePath.FRICTION_MAX; });
      // The rate either side of the middle keyframe, in friction per second.
      function slopes(keys) {
        var f = frictions(keys, false), i = Math.round(MoviePath.moves(keys, false)[0].seconds * MoviePath.FPS);
        return { before: (f[i] - f[i - 1]) * MoviePath.FPS, after: (f[i + 1] - f[i]) * MoviePath.FPS };
      }
      var through = slopes([key(0, null, 0), key(50, 2, 0.4), key(100, 2, 0.8)]), turn = slopes([key(0, null, 0), key(50, 2, 0.8), key(100, 2, 0.4)]);
      var sails = through.before > 0.1 && Math.abs(through.after - through.before) < 0.01;
      var rests = Math.abs(turn.before) < 0.01 && Math.abs(turn.after) < 0.01;
      var agree = [key(0, null, 0.25), key(50, 2, 0.25)];
      var holds = frictions(agree, false).concat(frictions(agree, true)).every(function (f) { return f === 0.25; });
      var plainKeys = [movieKeyframe(0, 0, 1000, 0), movieKeyframe(100, 50, 100, 500, 2), movieKeyframe(100, 50, 100, 200, 1)];
      var nullKeys = plainKeys.map(function (k) { return movieKeyframe(k.center.x, k.center.y, k.scale, k.step, k.seconds, null); });
      var bare = [true, false].every(function (loop) {
        var plain = MoviePath.frames(plainKeys, loop), nulls = MoviePath.frames(nullKeys, loop, 0.3);
        return JSON.stringify(nulls) === JSON.stringify(plain) && plain.concat(nulls).every(function (f) { return !("friction" in f); });
      });
      var mix = frictions([key(0, null, null), key(50, 2, 0.4)], false, 0.1);
      var mixOk = mix[0] === 0.1 && mix[mix.length - 1] === 0.4;
      var wild = frictions([key(0, null, 1.5), key(50, 2, -0.2)], false);
      var clamps = MoviePath.FRICTION_MAX === PhysicsEngine.FRICTION_MAX && wild[0] === MoviePath.FRICTION_MAX && wild[wild.length - 1] === 0 &&
        wild.every(function (f) { return f >= 0 && f <= MoviePath.FRICTION_MAX; });
      return {
        pass: rises && lands && inRange && sails && rests && holds && bare && mixOk && clamps,
        detail: "0.1 to 0.6: " + rise[0] + " to " + rise[rise.length - 1] + ", " + mid.toFixed(4) + " halfway, never falling=" + rises +
          "; looped 0.2, 0.5, 0.05 lands on each=" + lands + " and stays in 0..0.99=" + inRange + "; 0, 0.4, 0.8 passes the middle at " +
          through.before.toFixed(4) + " then " + through.after.toFixed(4) + "/s; 0, 0.8, 0.4 at " + turn.before.toFixed(4) + " then " + turn.after.toFixed(4) +
          "/s; equal keyframes hold=" + holds + "; no friction set gives the same frames with no friction key=" + bare + "; unset takes the scene's=" + mixOk + "; 1.5 and -0.2 clamp=" + clamps,
      };
    }
  );

  addTest(
    "A movie keyframe's friction rides in its link, and links from before it still read",
    "share-url.js's kfrm - a keyframe's friction is a sixth part, written only when set and after an empty seconds slot when only it is set, so a movie that never touched friction keeps the link it had and links from before read with no friction. A friction that can't be read drops the keyframe list like any other bad entry, and one over 99% reads as 99%",
    function () {
      var scene = everythingScene(), spec = [[null, 0.3], [4.26, 0.995], [2, null], [null, null], [3, 0]];
      // which: "set" takes spec's friction, "null" sets null on every keyframe, "none" leaves the field out.
      function keys(which) {
        return spec.map(function (s, i) {
          var k = { center: { x: i * 10.5, xLo: 0, y: -i * 3.25, yLo: 0 }, zoom: Math.pow(10, i), step: 1000 - 100 * i, seconds: s[0] };
          if (which !== "none") k.friction = which === "set" ? s[1] : null;
          return k;
        });
      }
      function link(keyframes) {
        return ShareUrl.encode({ page: "movi", scene: scene, view: { display: "standard", movie: { size: { width: 1280, height: 720 }, antialias: true, loop: true, keyframes: keyframes } } });
      }
      function kfrmOf(fragment) { return ShareUrl.readFields(fragment.slice(fragment.indexOf("/") + 1)).kfrm; }
      var fragment = link(keys("set")), back = ShareUrl.decode(fragment), k = back.view.movie.keyframes;
      var frictionsOk = JSON.stringify(k.map(function (x) { return x.friction; })) === JSON.stringify([0.3, 0.99, null, null, 0]);
      var secondsOk = JSON.stringify(k.map(function (x) { return x.seconds; })) === JSON.stringify([null, 4.3, 2, null, 3]);
      // The link keeps the .995 it was given; read back it is 0.99, and that is what a re-encode writes.
      var again = ShareUrl.encode(back);
      var stable = fragment.indexOf(":4.3:.995") !== -1 && again === fragment.replace(":4.3:.995", ":4.3:.99") && ShareUrl.encode(ShareUrl.decode(again)) === again;
      var entries = kfrmOf(fragment).split(";"), counts = entries.map(function (e) { return e.split(":").length; });
      var countsOk = counts.join(",") === "6,6,5,4,6" && /::\.3$/.test(entries[0]);
      var pristine = link(keys("none")), nulls = link(keys("null"));
      var pristineOk = nulls === pristine && kfrmOf(pristine).split(";").every(function (e) { var n = e.split(":").length; return n === 4 || n === 5; });
      var legacy = ShareUrl.decode("#movi/v:1.0,body:ci:0:0:0:30,kfrm:0:0:1:1000;-14.318359:57.44:3.2:500:4").view.movie.keyframes;
      var legacyOk = legacy.length === 2 && legacy[0].friction === null && legacy[1].friction === null && legacy[0].seconds === null && legacy[1].seconds === 4;
      var dropped = ["0:0:1:1000:2:.2:9", "0:0:1:1000:0:lots"].every(function (bad) {
        var view = ShareUrl.decode("#movi/v:1.0,body:ci:0:0:0:30,disp:lapl,kfrm:0:0:1:1000;" + bad + ",size:1000x1000").view;
        return view.movie.keyframes.length === 0 && view.display === "laplacian" && view.movie.size.width === 1000;
      });
      return {
        pass: frictionsOk && secondsOk && stable && countsOk && pristineOk && legacyOk && dropped,
        detail: "frictions " + JSON.stringify(k.map(function (x) { return x.friction; })) + ", seconds " + JSON.stringify(k.map(function (x) { return x.seconds; })) +
          "; re-encodes to itself once clamped=" + stable + "; parts " + counts.join(",") + "=" + countsOk + "; no friction set writes the old link=" + pristineOk +
          "; an old link reads with none=" + legacyOk + "; 7 parts or an unreadable friction drop the list and keep the rest=" + dropped + "; kfrm:" + kfrmOf(fragment),
      };
    }
  );

  // ---- Springs: the engine's only torque source, implemented in the JS engine, float32 GLSL and
    // multi-float GLSL (plus anchor-follows-resize in physics-hinge-geometry.js and physics-grid-codegen.js).
    // Each test holds one copy to another, or the engine to physics. ----

    // Kinetic + spring + uniform-gravity energy. `dt` because the stiffness actually in force can
    // depend on it: see PhysicsEngine.springEffectiveStiffness.
  function springSceneEnergy(scene, dt) {
    var e = PhysicsEngine.springPotentialEnergy(scene, dt);
    scene.bodies.forEach(function (b) {
      if (b.isAnchored) return;
      e += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy) + 0.5 * b.inertia * b.w * b.w - b.mass * PhysicsEngine.GRAVITY * b.y;
    });
    return e;
  }

    // Ball on a spring from the background, second ball on a spring from the first, both attached OFF-center.
  function buildSpringChain() {
    var a = PhysicsEngine.createCircle(300, 300, 30, false), b = PhysicsEngine.createCircle(520, 340, 20, false);
    a.vx = 50; b.vy = -80;
    return {
      bodies: [a, b], hinges: [], collisionsEnabled: false, edgeMode: "infinite",
      springs: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 300, y: 100 }, localAnchorB: { x: -12, y: 0 }, stiffness: 80000, restLength: 150 },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 10, y: 5 }, localAnchorB: { x: 0, y: -8 }, stiffness: 60000, restLength: 120 },
      ],
    };
  }

  addTest(
    "A spring conserves energy, and its torque is the torque of its force",
    "springs are the engine's only source of angular acceleration: a force and a torque that disagreed (a sign, a lever arm taken from the wrong end) would not crash anything - it would quietly pump energy in, and only an energy audit says so. Semi-implicit Euler makes the total wobble by an amount proportional to the step, so the wobble has to SHRINK with the step; an inconsistent force leaves a drift that does not",
    function () {
      function wobble(sub) {
        var dt = DT / sub, scene = buildSpringChain();
        var e0 = springSceneEnergy(scene, dt), scale = PhysicsEngine.springPotentialEnergy(scene, dt) + 1e7, worst = 0;
        for (var i = 0; i < 1500 * sub; i++) {
          PhysicsEngine.step(scene, dt);
          worst = Math.max(worst, Math.abs(springSceneEnergy(scene, dt) - e0) / scale);
        }
        return { worst: worst, spun: Math.abs(scene.bodies[1].w) > 0 };
      }
      var full = wobble(1), fine = wobble(8);
      return {
        pass: full.worst < 0.12 && fine.worst < full.worst / 4 && full.spun,
        detail: "energy wobble " + (full.worst * 100).toFixed(2) + "% at 1/60s, " + (fine.worst * 100).toFixed(2) + "% at 1/480s (must shrink with the step); the off-center ball was turned=" + full.spun,
      };
    }
  );

  addTest(
    "A two-body spring pushes both ends equally: momentum and angular momentum hold",
    "the force on end B must be exactly the opposite of the force on end A, lever arms included, or a pair of bodies joined by a spring drifts off (or spins up) by itself. Run under Mutual Gravity, whose pull between two free bodies is equal and opposite too: under ordinary gravity the pair free-falls into the speed cap, which rescales the whole velocity vector and so does not conserve anything",
    function () {
      var scene = buildSpringChain();
      scene.springs = [scene.springs[1]]; // just the body-to-body one: nothing acts from outside
      scene.mutualGravity = true;
      function momenta(s) {
        var px = 0, py = 0, L = 0;
        s.bodies.forEach(function (q) {
          px += q.mass * q.vx; py += q.mass * q.vy;
          L += q.mass * (q.x * q.vy - q.y * q.vx) + q.inertia * q.w;
        });
        return { px: px, py: py, L: L };
      }
      var before = momenta(scene), scale = 0;
      scene.bodies.forEach(function (q) { scale += q.mass * Math.hypot(q.vx, q.vy); });
      runJS(scene, 1500);
      var after = momenta(scene);
      var dp = Math.hypot(after.px - before.px, after.py - before.py) / scale;
      var dL = Math.abs(after.L - before.L) / Math.abs(before.L);
      return {
        pass: dp < 1e-9 && dL < 1e-9 && Math.abs(scene.bodies[1].w) > 0,
        detail: "linear momentum changed by " + dp.toExponential(2) + " of the bodies' own, angular momentum by " + dL.toExponential(2) +
          " of itself, over 1500 steps in which the small ball was spun to " + scene.bodies[1].w.toFixed(2) + " rad/s",
      };
    }
  );

    // Hinge + lever-arm background spring + body-to-body spring + a zero-rest-length spring at dead
    // center (the two compile-time special cases: no sqrt, no lever arm).
  function buildSpringLockstepScene() {
    var line = PhysicsEngine.createLine(500, 300, 240, 0, false);
    var ball = PhysicsEngine.createCircle(560, 480, 28, false);
    var top = PhysicsEngine.createCircle(760, 250, 22, false);
    return {
      bodies: [line, ball, top],
      hinges: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 380, y: 300 }, localAnchorB: { x: -120, y: 0 } }],
      springs: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 640, y: 120 }, localAnchorB: { x: 120, y: 0 }, stiffness: 90000, restLength: 150 },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 40, y: 0 }, localAnchorB: { x: 0, y: -20 }, stiffness: 120000, restLength: 110 },
        { bodyA: 1, bodyB: 2, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 50000, restLength: 0 },
      ],
      frameWidth: 1200, frameHeight: 800, edgeMode: "infinite",
    };
  }

  function worstTrajectoryGap(js, traj, steps, bodyCount) {
    var worst = 0;
    for (var i = 0; i < steps; i++) {
      for (var b = 0; b < bodyCount; b++) {
        worst = Math.max(worst, Math.abs(js[i][b].x - traj[i][b].x), Math.abs(js[i][b].y - traj[i][b].y), Math.abs(js[i][b].angle - traj[i][b].angle) * 50);
      }
    }
    return worst;
  }

  addTest(
    "JS engine and GPU compiler agree on springs (float32 and double-float)",
    "PhysicsEngine.addSpringAccelerations and its GLSL port in generateStepOnceGLSL are a hand-synced pair in each precision - force, torque, the stability limit on the stiffness, and the angular half of both integration legs. The double-float run is the real check: it tracks the float64 engine to a fraction of a thousandth of a pixel for hundreds of steps or it is not the same physics. float32 is held only over a short run, before its own rounding (this scene is chaotic) has had time to grow",
    function () {
      var js = PhysicsEngine.runTrajectory(buildSpringLockstepScene(), 300, DT);
      var f32 = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(buildSpringLockstepScene(), 60), 60, 3);
      var df = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(buildSpringLockstepScene(), 300, "df"), 300, 3);
      return {
        pass: f32 < 0.02 && df < 0.002,
        detail: "worst gap from the JS engine: float32 " + f32.toExponential(2) + "px over 60 steps, double-float " + df.toExponential(2) + "px over 300 (angles weighted as 50px per radian)",
      };
    }
  );

  addTest(
    "A spring too stiff for a small body is limited, not unstable: in JS and on the GPU alike",
    "the step is fixed, so past (omega*dt)^2 = 4 an oscillation's energy grows without limit, and ANGULAR speed has no cap to run into. Two things guard it, and the GLSL has to apply both identically from per-pixel masses: springEffectiveStiffness limits the stiffness to what the two ends can take, and springSpin integrates the spin implicitly once a body's swing about its own center - driven by the spring's TENSION, which no stiffness limit bounds - is too fast for the step. Unguarded, this exact scene spun its circle to 7,000 rad/s and multiplied its energy by 580",
    function () {
      // Smallest circle, stiffest spring, off-center, stretched so its swing is past what the step can follow.
      function build() {
        var tiny = PhysicsEngine.createCircle(476, 300, 5, false);
        tiny.vy = 120;
        return {
          bodies: [tiny], hinges: [], edgeMode: "infinite", mutualGravity: true,
          springs: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 300 }, localAnchorB: { x: 3, y: 0 }, stiffness: PhysicsEngine.SPRING_STIFFNESS_MAX, restLength: 60 }],
        };
      }
      var scene = build(), body = scene.bodies[0];
      var limit = PhysicsEngine.springEffectiveStiffness(scene.springs[0], scene.bodies, DT);
      var e0 = springSceneEnergy(scene, DT) + body.mass * PhysicsEngine.GRAVITY * body.y; // no gravity in this scene
      var peakEnergy = 0, peakSpin = 0, peakSwing = 0;
      for (var i = 0; i < 3000; i++) {
        PhysicsEngine.step(scene, DT);
        peakEnergy = Math.max(peakEnergy, (springSceneEnergy(scene, DT) + body.mass * PhysicsEngine.GRAVITY * body.y) / e0);
        peakSpin = Math.max(peakSpin, Math.abs(body.w));
        var p = PhysicsEngine.getSpringWorldPoints(scene.springs[0], scene.bodies);
        peakSwing = Math.max(peakSwing, limit * Math.abs(Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) - 60) * 3 * body.invInertia * DT * DT);
      }
      var finite = isFinite(body.x + body.y + body.angle + body.w);
      // 60 steps only: the scene is chaotic (a 1e-9px nudge is 0.2px by step 112). Energy may wobble
      // (omega*dt is 0.53 here); it must not CLIMB.
      var js = PhysicsEngine.runTrajectory(build(), 60, DT);
      var gap = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(build(), 60, "df"), 60, 1);
      return {
        pass: limit < PhysicsEngine.SPRING_STIFFNESS_MAX / 10 && peakSwing > PhysicsEngine.SPRING_STABILITY && finite && peakEnergy < 1.6 && peakSpin < 300 && gap < 0.002,
        detail: "asked for " + PhysicsEngine.SPRING_STIFFNESS_MAX + ", ran at " + Math.round(limit) + "; swing reached (omega*dt)^2=" + peakSwing.toFixed(2) +
          " (the guard engages past " + PhysicsEngine.SPRING_STABILITY + "); over 3000 steps finite=" + finite + ", energy never exceeded " + peakEnergy.toFixed(3) +
          "x what it started with, spin peaked at " + peakSpin.toFixed(0) + " rad/s; GPU (double-float) within " + gap.toExponential(2) + "px of JS over 60 steps",
      };
    }
  );

    // Two free circles under Mutual Gravity, collisions off, joined by a spring stretched to twice its
    // rest length, so they pass THROUGH each other. `t` slides body 0's start along the line of centers.
  function buildPassThroughScene(t) {
    var ux = -0.80421, uy = 0.59434; // from body 1 toward body 0, engine space
    return {
      mutualGravity: true, collisionsEnabled: false, edgeMode: "infinite", hinges: [],
      bodies: [PhysicsEngine.createCircle(-424.79 + ux * t, 845.4 + uy * t, 30, false), PhysicsEngine.createCircle(226, 364.44, 30, false)],
      springs: [{ bodyA: 1, bodyB: 0, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 56000, restLength: 406 }],
    };
  }

  addTest(
    "A spring whose ends pass through each other no longer puts ridges in the map",
    "a Hookean spring with a rest length pushes hardest at zero length, and as its ends pass through each other that push reverses in no distance at all, so each pass landed one 1/60s sample just before the flip or just after it, and starts a hair apart got a whole step of k*rest/m in opposite directions. Measured before the fix on this scene: neighbors 0.005px apart came out up to 261px apart, 124 such jumps in 2px of travel, and a gap that would not close under refinement (71px at 0.0005px). Inside an eighth of its rest length the law is now a smooth polynomial (PhysicsEngine.springForceFactor) meeting Hooke in value, slope and curvature",
    function () {
      function finalY(t, sub) {
        var scene = buildPassThroughScene(t), dt = DT / sub;
        for (var i = 0; i < 400 * sub; i++) PhysicsEngine.step(scene, dt);
        return scene.bodies[0].y;
      }
      // 1. The law itself joins Hooke smoothly at the core's rim and vanishes at zero length.
      var L0 = 406, c = PhysicsEngine.SPRING_CORE * L0, h = 1e-3;
      function q(r) { return PhysicsEngine.springForceFactor(r, L0); }
      function hooke(r) { return 1 - L0 / r; }
      var valueGap = Math.abs(q(c - 1e-9) - hooke(c));
      var slopeGap = Math.abs((q(c) - q(c - h)) / h - (hooke(c + h) - hooke(c)) / h) / (L0 / (c * c));
      var curveIn = (q(c - 2 * h) - 2 * q(c - h) + q(c)) / (h * h), curveOut = (hooke(c) - 2 * hooke(c + h) + hooke(c + 2 * h)) / (h * h);
      var curveGap = Math.abs(curveIn - curveOut) / Math.abs(curveOut);
      var linearSpring = PhysicsEngine.springForceFactor(0, 0) === 1 && PhysicsEngine.springForceFactor(123, 0) === 1;
      // 2. Neighboring starts give neighboring results, and the passes really happen.
      var worst = 0, prev = null;
      for (var i = 0; i <= 200; i++) { var y = finalY((i / 200 - 0.5) * 2, 1); if (prev !== null) worst = Math.max(worst, Math.abs(y - prev)); prev = y; }
      var probe = buildPassThroughScene(0), passes = 0, side = 1;
      for (i = 0; i < 400; i++) {
        PhysicsEngine.step(probe, DT);
        var along = (probe.bodies[0].x - probe.bodies[1].x) * -0.80421 + (probe.bodies[0].y - probe.bodies[1].y) * 0.59434;
        if ((along < 0 ? -1 : 1) !== side) { side = -side; passes++; }
      }
      // 3. And the 1/60s answer is the physics, not the step: it agrees with 1/960s.
      var stepGap = Math.abs(finalY(0, 1) - finalY(0, 16));
      return {
        pass: valueGap < 1e-9 && slopeGap < 1e-3 && curveGap < 1e-2 && q(0) * 0 === 0 && linearSpring && passes >= 6 && worst < 1 && stepGap < 40,
        detail: "at the core's rim the law meets Hooke to " + valueGap.toExponential(1) + " in value, " + slopeGap.toExponential(1) + " in slope, " + curveGap.toExponential(1) +
          " in curvature; rest length 0 stays exactly linear=" + linearSpring + "; the balls passed through each other " + passes + " times, and 201 starts across 2px never differed from a neighbor by more than " +
          worst.toFixed(3) + "px (was 261); 1/60s vs 1/960s differ by " + stepGap.toFixed(1) + "px (was ~350)",
      };
    }
  );

  addTest(
    "The spring's smooth core is the same law, with the same energy, in JS and on the GPU",
    "the core is a second branch of the spring law, written three times (springForceFactor, and the float32 and multi-float spellings in generateStepOnceGLSL) plus once more as its own integral in springPotentialEnergy. A pass through zero length exercises every one: if the GLSL branch disagreed the trajectories would part on the first pass, and if the potential were not the force's integral the energy audit would show a step at the core's rim",
    function () {
      var js = PhysicsEngine.runTrajectory(buildPassThroughScene(0), 120, DT);
      var f32 = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(buildPassThroughScene(0), 60), 60, 2);
      var df = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(buildPassThroughScene(0), 120, "df"), 120, 2);
      // Only the spring in the scene: one ball, released at twice the rest length, swinging through the anchor.
      function wobble(sub) {
        var ball = PhysicsEngine.createCircle(1000, 300, 30, false), dt = DT / sub;
        var scene = { mutualGravity: true, edgeMode: "infinite", bodies: [ball], hinges: [],
          springs: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 200, y: 300 }, localAnchorB: { x: 0, y: 0 }, stiffness: 110000, restLength: 406 }] };
        function energy() { return PhysicsEngine.springPotentialEnergy(scene, dt) + 0.5 * ball.mass * (ball.vx * ball.vx + ball.vy * ball.vy); }
        var e0 = energy(), lo = e0, hi = e0, farSide = false;
        for (var i = 0; i < 240 * sub; i++) { PhysicsEngine.step(scene, dt); var e = energy(); lo = Math.min(lo, e); hi = Math.max(hi, e); if (ball.x < 200 - 406 * PhysicsEngine.SPRING_CORE) farSide = true; }
        return { range: (hi - lo) / e0, farSide: farSide };
      }
      var coarse = wobble(1), fine = wobble(16);
      return {
        pass: f32 < 0.05 && df < 0.002 && coarse.farSide && coarse.range < 0.25 && fine.range < coarse.range / 8,
        detail: "through two passes: float32 within " + f32.toExponential(1) + "px of JS over 60 steps, double-float within " + df.toExponential(1) + "px over 120; a lone ball swung through its spring's attachment point and out the far side=" +
          coarse.farSide + ", its energy ranging over " + (coarse.range * 100).toFixed(2) + "% at 1/60s and " + (fine.range * 100).toFixed(3) + "% at 1/960s (a potential that was not the force's integral would leave a step at the core's rim that no step size removes)",
      };
    }
  );

  addTest(
    "With smooth spring force off, springs are plain Hooke to zero length, in JS, on the GPU and in links",
    "scene.hookeSprings drops the smooth core from springForceFactor, springPotentialEnergy and both GLSL spellings, and travels in links as hook:t",
    function () {
      function hookeScene() { var s = buildPassThroughScene(0); s.hookeSprings = true; return s; }
      var L0 = 406, r = 20, k = 56000;
      var lawOk = PhysicsEngine.springForceFactor(r, L0, true) === 1 - L0 / r && PhysicsEngine.springForceFactor(0, L0, true) === 0 &&
        PhysicsEngine.springForceFactor(r, L0) !== 1 - L0 / r;
      var lone = { bodies: [PhysicsEngine.createCircle(200 + r, 300, 30, false)], hinges: [], hookeSprings: true,
        springs: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 200, y: 300 }, localAnchorB: { x: 0, y: 0 }, stiffness: k, restLength: L0 }] };
      var energyGap = Math.abs(PhysicsEngine.springPotentialEnergy(lone, DT) / (0.5 * k * (r - L0) * (r - L0)) - 1);
      var js = PhysicsEngine.runTrajectory(hookeScene(), 120, DT);
      var f32 = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(hookeScene(), 60), 60, 2);
      var df = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(hookeScene(), 120, "df"), 120, 2);
      var apart = worstTrajectoryGap(js, PhysicsGPU.runSceneOnGPU(buildPassThroughScene(0), 120, "df"), 120, 2);
      var link = ShareUrl.encodeScene(hookeScene()).join(","), plain = ShareUrl.encodeScene(buildPassThroughScene(0)).join(",");
      var linkOk = link.indexOf("hook:t") !== -1 && plain.indexOf("hook") === -1 &&
        ShareUrl.decode("#map/v:1.0," + link).scene.hookeSprings === true && !ShareUrl.decode("#map/v:1.0," + plain).scene.hookeSprings;
      return {
        pass: lawOk && energyGap < 1e-12 && f32 < 0.05 && df < 0.002 && apart > 10 && linkOk,
        detail: "law is 1 - L0/r inside the core and 0 at zero length=" + lawOk + "; energy matches k(r-L0)^2/2 to " + energyGap.toExponential(1) +
          "; float32 within " + f32.toExponential(1) + "px of JS over 60 steps, double-float within " + df.toExponential(1) + "px over 120; the smooth GPU run ends up " +
          apart.toFixed(0) + "px away; link round trip=" + linkOk,
      };
    }
  );

  addTest(
    "Springs at the frame's edges: a tethered group never wraps, a free one wraps as one (JS and GPU)",
    "wrapping one end of a spring alone stretches it by a whole frame in a single step. PhysicsEngine.springGroups is the rule that prevents it, a group tied to the background never wraps, any other wraps together when its leader does, and generateStepOnceGLSL runs the same rule at codegen time. A member that merely follows must also stay OFF Sticky Edges' watch list, or findWrapStopStep solves for a crossing that never happened",
    function () {
      var W = 600, H = 400;
      function tethered() {
        var ball = PhysicsEngine.createCircle(560, 200, 20, false); ball.vx = 900;
        return { bodies: [ball], hinges: [], frameWidth: W, frameHeight: H, edgeMode: "wrap", mutualGravity: true,
          springs: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 300, y: 200 }, localAnchorB: { x: 0, y: 0 }, stiffness: 20000, restLength: 100 }] };
      }
      function pair() {
        // Body 0 leads (lowest index); body 1 trails it by 150px and follows it through the edge.
        var lead = PhysicsEngine.createCircle(560, 200, 20, false), trail = PhysicsEngine.createCircle(410, 200, 20, false);
        lead.vx = 600; trail.vx = 600;
        return { bodies: [lead, trail], hinges: [], frameWidth: W, frameHeight: H, edgeMode: "wrap", mutualGravity: true, collisionsEnabled: false,
          springs: [{ bodyA: 0, bodyB: 1, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 0, y: 0 }, stiffness: 30000, restLength: 150 }] };
      }
      // Tethered: flies out past the right edge and is pulled back, never teleported.
      var t = PhysicsEngine.runTrajectory(tethered(), 60, DT), tMax = 0, tJump = 0;
      for (var i = 0; i < t.length; i++) { tMax = Math.max(tMax, t[i][0].x); if (i) tJump = Math.max(tJump, Math.abs(t[i][0].x - t[i - 1][0].x)); }
      var tGpu = worstTrajectoryGap(t, PhysicsGPU.runSceneOnGPU(tethered(), 60), 60, 1);
      // Free pair: both shift by exactly one frame on the same step, so their separation never jumps.
      var p = PhysicsEngine.runTrajectory(pair(), 60, DT), wrapStep = -1, sepJump = 0, trailOutside = false;
      for (i = 1; i < p.length; i++) {
        if (wrapStep === -1 && p[i][0].x < p[i - 1][0].x - W / 2) { wrapStep = i; trailOutside = p[i][1].x < 0; }
        sepJump = Math.max(sepJump, Math.abs((p[i][0].x - p[i][1].x) - (p[i - 1][0].x - p[i - 1][1].x)));
      }
      var pGpu = worstTrajectoryGap(p, PhysicsGPU.runSceneOnGPU(pair(), 60), 60, 2);
      var watched = PhysicsHingeGeometry.wrapWatchedBodyIndices(pair()).join(",") + "|" + PhysicsHingeGeometry.wrapWatchedBodyIndices(tethered()).join(",");
      return {
        pass: tMax > W + 50 && tJump < 20 && tGpu < 0.02 && wrapStep > 0 && trailOutside && sepJump < 5 && pGpu < 0.02 && watched === "0|",
        detail: "tethered ball reached x=" + tMax.toFixed(0) + " (frame is " + W + ") with no jump over " + tJump.toFixed(1) + "px, GPU gap " + tGpu.toExponential(1) +
          "; free pair wrapped together at step " + wrapStep + " (trailing ball carried outside the frame=" + trailOutside + "), separation never jumped more than " + sepJump.toFixed(2) +
          "px, GPU gap " + pGpu.toExponential(1) + "; Sticky Edges watches [" + watched + "] (expected the pair's leader only, and nothing tethered)",
      };
    }
  );

  addTest(
    "The grid's per-pixel springs match the numeric mirror: anchors follow a linked size, groups settle as one",
    "physics-grid-codegen.js rescales a spring's anchor when X/Y Input resizes the body it sits on, and settles spring groups into the frame by their leader; PhysicsHingeGeometry (rescaleSpringAnchorsOnBody, normalizeAllBodiesIntoFrame's bySpringGroup) is the JS mirror the hover preview and the seam detection read. If the two disagree the preview shows a different scene from the pixel it is previewing",
    function () {
      function build(edge, xin, yin) {
        var line = PhysicsEngine.createLine(500, 300, 240, 0.2, false), ball = PhysicsEngine.createCircle(560, 480, 28, false), top = PhysicsEngine.createCircle(760, 250, 22, false);
        return {
          bodies: [line, ball, top], hinges: [],
          springs: [
            { bodyA: 0, bodyB: 1, localAnchorA: { x: 120, y: 0 }, localAnchorB: { x: 0, y: -20 }, stiffness: 120000, restLength: 110 },
            { bodyA: 1, bodyB: 2, localAnchorA: { x: 0, y: 0 }, localAnchorB: { x: 10, y: 0 }, stiffness: 50000, restLength: 60 },
          ],
          xInput: xin, yInput: yin, output: { body: 1, bodyB: null, property: "y" },
          frameWidth: 1200, frameHeight: 800, edgeMode: edge,
        };
      }
      function gap(scene, wx, wy, steps) {
        var compiled = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, wx, wy, steps, "df");
        var traj = PhysicsGPU.runCompiledTrajectoryOnGPU(compiled, steps);
        var start = PhysicsGridCodegen.computeOffsetSceneNumeric(scene, wx, wy);
        return { gap: worstTrajectoryGap(PhysicsEngine.runTrajectory(start, steps, DT), traj, steps, 3), start: start };
      }
      var resized = gap(build("infinite", { body: 0, property: "length" }, { body: 2, property: "radius" }), 37.5, -6.25, 100);
      var anchorA = resized.start.springs[0].localAnchorA.x, anchorB = resized.start.springs[1].localAnchorB.x;
      // Leader (body 0) pushed 2950.5px right: it settles to 1050.5 and BOTH others go with it, off-frame.
      var settled = gap(build("wrap", { body: 0, property: "x" }, null), 2950.5, 0, 100);
      var xs = settled.start.bodies.map(function (b) { return b.x; });
      // A non-leader pushed the same distance is left where its pixel put it: the spring just starts stretched.
      var follower = gap(build("wrap", { body: 2, property: "x" }, null), 2950.5, 0, 60);
      return {
        pass: Math.abs(anchorA - 138.75) < 1e-9 && Math.abs(anchorB - 10 * (22 - 6.25) / 22) < 1e-9 && resized.gap < 0.005 &&
          Math.abs(xs[0] - 1050.5) < 1e-9 && Math.abs(xs[1] - (560 - 2400)) < 1e-9 && Math.abs(xs[2] - (760 - 2400)) < 1e-9 && settled.gap < 0.005 &&
          Math.abs(follower.start.bodies[2].x - 3710.5) < 1e-9 && follower.gap < 0.05,
        detail: "length-linked line's anchor 120 -> " + anchorA + " (expected 138.75), radius-linked ball's 10 -> " + anchorB.toFixed(4) + ", GPU gap " + resized.gap.toExponential(1) +
          "; settled group at x=[" + xs.map(function (x) { return x.toFixed(1); }).join(", ") + "], GPU gap " + settled.gap.toExponential(1) +
          "; unsettled follower at x=" + follower.start.bodies[2].x + ", GPU gap " + follower.gap.toExponential(1),
      };
    }
  );

  addTest(
    "Springs survive every copy of a scene: clone, delete-and-reindex, authored JSON, and a share link",
    "a field one of these forgets is wiped silently: physics-ui.js clones the scene on Play and back on Reset, deleteBody renumbers everything after the deleted body, and a link or an exported file is the only copy of a scene someone else ever sees. A scene WITHOUT springs must also come through unchanged, so nothing written before they existed reads differently now",
    function () {
      var scene = buildSpringLockstepScene();
      var cloned = JSON.stringify(PhysicsEngine.cloneScene(scene).springs) === JSON.stringify(scene.springs);
      // Delete body 1 (the ball): both springs touching it go; the background spring on body 0 stays.
      var cut = PhysicsEngine.cloneScene(scene);
      PhysicsEngine.deleteBody(cut, 1);
      var cutOk = cut.springs.length === 1 && cut.springs[0].bodyA === null && cut.springs[0].bodyB === 0;
      // Delete body 0 instead: the 1-2 spring survives, renumbered 0-1.
      var shifted = PhysicsEngine.cloneScene(scene);
      PhysicsEngine.deleteBody(shifted, 0);
      var shiftedOk = shifted.springs.length === 1 && shifted.springs[0].bodyA === 0 && shifted.springs[0].bodyB === 1;
      // Authored space and back: a background end takes the full position map, a local anchor only flips y.
      var json = { bodies: [{ type: "circle", x: 300, y: 200, angle: 0, radius: 30 }], hinges: [], frameWidth: 1000, frameHeight: 600,
        springs: [{ bodyA: null, bodyB: 0, localAnchorA: { x: 250, y: 100 }, localAnchorB: { x: 5, y: -7 }, stiffness: 123000, restLength: 88 }] };
      var authored = PhysicsCoords.toAuthoredJSON(json);
      var a = authored.springs[0];
      var authoredOk = a.localAnchorA.x === -250 && a.localAnchorA.y === 200 && a.localAnchorB.x === 5 && a.localAnchorB.y === 7 && a.stiffness === 123000 && a.restLength === 88;
      var backOk = JSON.stringify(PhysicsCoords.toEngineJSON(authored, json).springs) === JSON.stringify(json.springs);
      var noSpringsUntouched = PhysicsCoords.toAuthoredJSON({ bodies: [], hinges: [] }).springs === undefined;
      // The link: "sprg", and absent entirely from a scene with none.
      authored.bodies[0].isAnchored = false; authored.bodies[0].vx = 0; authored.bodies[0].vy = 0; authored.bodies[0].w = 0;
      var fragment = ShareUrl.encode({ page: "bldr", scene: authored });
      var linkOk = JSON.stringify(ShareUrl.decode(fragment).scene.springs) === JSON.stringify(authored.springs);
      var silent = ShareUrl.encode({ page: "bldr", scene: { bodies: authored.bodies, hinges: [], frameWidth: 1000, frameHeight: 600 } }).indexOf("sprg") === -1;
      var oldLinkOk = ShareUrl.decode("#bldr/v:1.0,body:ci:0:0:0:30").scene.springs.length === 0;
      return {
        pass: cloned && cutOk && shiftedOk && authoredOk && backOk && noSpringsUntouched && linkOk && silent && oldLinkOk,
        detail: "clone=" + cloned + "; delete removes/renumbers=" + cutOk + "/" + shiftedOk + "; authored space=" + authoredOk + " and back=" + backOk +
          "; a spring-less scene gains no field=" + noSpringsUntouched + "; link round trip=" + linkOk + ", silent without springs=" + silent + ", a link from before springs reads as none=" + oldLinkOk +
          "; " + fragment.slice(fragment.indexOf("sprg")),
      };
    }
  );

  addTest(
    "A scene with no springs compiles to exactly the shader it always did",
    "every existing scene, sample and shared link has no springs. The spring codegen is written to emit nothing at all for them, no accumulator, no parameter, no angular term in either leg, so their shaders (and with them every picture already made) are untouched. An empty `springs` list and no list at all must both produce that same source",
    function () {
      function build(withField) {
        var scene = {
          bodies: [PhysicsEngine.createLine(400, 560, 700, 0, true), PhysicsEngine.createCircle(270, 150, 30, false), PhysicsEngine.createLine(530, 150, 140, 0.3, false)],
          hinges: [{ bodyA: null, bodyB: 2, localAnchorA: { x: 460, y: 150 }, localAnchorB: { x: -70, y: 0 } }],
          frameWidth: 1200, frameHeight: 800, edgeMode: "wrap",
        };
        if (withField) scene.springs = [];
        return scene;
      }
      var same = ["f32", "df"].every(function (precision) {
        return PhysicsGPU.compileSceneToTrajectoryGLSL(build(false), 10, precision).fragmentSource ===
          PhysicsGPU.compileSceneToTrajectoryGLSL(build(true), 10, precision).fragmentSource;
      });
      var source = PhysicsGPU.compileSceneToTrajectoryGLSL(build(true), 10, "f32").fragmentSource;
      var clean = !/spr[A-Z]|SPRING\d|accel\d/.test(source);
      // And the JS engine: identical bits with and without the field.
      var a = build(false), b = build(true);
      runJS(a, 200); runJS(b, 200);
      var bits = a.bodies.every(function (body, i) { return body.x === b.bodies[i].x && body.y === b.bodies[i].y && body.angle === b.bodies[i].angle; });
      return {
        pass: same && clean && bits,
        detail: "same source with and without an empty list=" + same + "; no spring code in it=" + clean + "; JS engine bit-identical over 200 steps=" + bits,
      };
    }
  );

  addTest(
    "A scene's shader carries only the physics it can reach",
    "every program was assembled from the whole float32 library, the whole multi-float library and every color mode, so a two-circle scene's shader was two thirds functions nothing called (the multi-float programs even carried the float32 physics). PhysicsGPU.pruneUnusedGLSL drops what main() never names, and stepOnce() emits its contact flags and solver loops only when something reads them",
    function () {
      function circles(collisions) {
        var scene = { bodies: [PhysicsEngine.createCircle(300, 200, 30, false), PhysicsEngine.createCircle(500, 250, 25, false)], hinges: [], frameWidth: 1200, frameHeight: 800, edgeMode: "wrap" };
        if (collisions === false) scene.collisionsEnabled = false;
        return scene;
      }
      var pendulum = {
        bodies: [PhysicsEngine.createLine(400, 300, 140, 1.5708, false), PhysicsEngine.createLine(470, 370, 140, 0, false)],
        hinges: [
          { bodyA: null, bodyB: 0, localAnchorA: { x: 400, y: 230 }, localAnchorB: { x: -70, y: 0 } },
          { bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -70, y: 0 } },
        ],
        frameWidth: 1200, frameHeight: 800, edgeMode: "wrap",
      };
      // Comments inside a kept function may still name a dropped one.
      function has(source, names) {
        var code = source.replace(/\/\/.*$/gm, "");
        return names.filter(function (name) { return new RegExp("\\b" + name + "\\b").test(code); });
      }
      var f32 = PhysicsGPU.compileSceneToTrajectoryGLSL(circles(), 10, "f32").fragmentSource;
      var df = PhysicsGPU.compileSceneToTrajectoryGLSL(circles(), 10, "df").fragmentSource;
      var hinged = PhysicsGPU.compileSceneToTrajectoryGLSL(pendulum, 10, "f32").fragmentSource;
      var free = PhysicsGPU.compileSceneToTrajectoryGLSL(circles(false), 10, "f32").fragmentSource;
      var f32Gone = ["collideLineCircle", "collideLineLine", "solveHingeVelocity", "solve2x2", "lineEndpoint0"];
      var f32Kept = ["collideCircleCircle", "solveContactVelocity", "solveContactPosition", "advanceVelocity"];
      var dfGone = ["struct Body", "collideCircleCircle", "dfCollideLineCircle", "dfSinCos", "dfSolveHingeVelocity", "dfMod"];
      var dfKept = ["dfCollideCircleCircle", "dfSolveContactVelocity", "dfAdvanceVelocityGravity"];
      var hingedGone = ["solveContactVelocity", "collideLineLine", "collideCircleCircle", "struct Contact"];
      var hingedKept = ["solveHingeVelocity", "solveHingePosition", "solve2x2"];
      var leftovers = has(f32, f32Gone).concat(has(df, dfGone), has(hinged, hingedGone));
      var missing = f32Kept.filter(function (n) { return has(f32, [n]).length === 0; })
        .concat(dfKept.filter(function (n) { return has(df, [n]).length === 0; }), hingedKept.filter(function (n) { return has(hinged, [n]).length === 0; }));
      // Contact flags only for a caller that asks: one body's (the map's Bounce Count), every pair's (the trajectory log).
      var consts = circles().bodies.map(PhysicsGPU.bodyConst);
      var pairs = PhysicsGPU.collisionPairs(2, consts, []);
      var silent = PhysicsGPU.generateStepOnceGLSL(2, consts, pairs, [], undefined, "f32", false, true, []);
      var flagged = PhysicsGPU.generateStepOnceGLSL(2, consts, pairs, [], undefined, "f32", false, true, [], { contactBody: 1 });
      var logged = PhysicsGPU.generateStepOnceGLSL(2, consts, pairs, [], undefined, "f32", false, true, [], { pairContacts: true });
      var flagsOk = !/g_contact/.test(silent) && /bool g_contact1/.test(flagged) && !/g_contact0/.test(flagged) &&
        !/g_pairContacts/.test(silent + flagged) && /g_pairContacts = /.test(logged);
      var noLoops = !/for \(int iter/.test(free);
      var runs = [circles(), circles(false), pendulum].every(function (scene) {
        var traj = PhysicsGPU.runSceneOnGPU(scene, 5);
        return traj.length === 5 && traj[4].every(function (b) { return isFinite(b.x) && isFinite(b.y); });
      });
      var detail = "two free circles: float32 shader " + f32.split("\n").length + " lines, double-float " + df.split("\n").length +
        "; hinged pendulum " + hinged.split("\n").length + "; unreachable code left in=" + (leftovers.length ? leftovers.join(",") : "none") +
        "; needed code missing=" + (missing.length ? missing.join(",") : "none") + "; contact flags only when asked=" + flagsOk +
        "; no solver loops without contacts or hinges=" + noLoops + "; the pruned shaders run=" + runs;
      return { pass: leftovers.length === 0 && missing.length === 0 && flagsOk && noLoops && runs, detail: detail };
    }
  );

  // ---- The Inspect separation plot at extended precision ----
  addTest(
    "An extended-precision trajectory log carries the lower words of every position",
    "the log kept only the float32 hi word, so two Inspect runs closer than about 3e-5 read as the same place and a qf-zoom separation plot sat at zero for the first half of the run",
    function () {
      function build() {
        var probe = PhysicsEngine.createCircle(600, 250, 15, false);
        return { bodies: [probe, PhysicsEngine.createCircle(600, 400, 40, true)], hinges: [], frameWidth: 1200, frameHeight: 800, edgeMode: "infinite", mutualGravity: true, collisionsEnabled: false };
      }
      var STEPS = 60;
      var js = PhysicsEngine.runTrajectory(build(), STEPS, DT);
      var f32 = PhysicsGPU.runSceneOnGPU(build(), STEPS, "f32");
      var df = PhysicsGPU.runSceneOnGPU(build(), STEPS, "df");
      var shape = !!(df[0][0].xLo && df[0][0].xLo.length === 1 && df[0][0].yLo && df[0][0].yLo.length === 1) && f32[0][0].xLo === undefined;
      var hiGap = 0, fullGap = 0;
      for (var s = 0; s < STEPS && shape; s++) {
        var r = df[s][0], ref = js[s][0];
        hiGap = Math.max(hiGap, Math.abs(r.x - ref.x), Math.abs(r.y - ref.y));
        fullGap = Math.max(fullGap, Math.abs(r.x + r.xLo[0] - ref.x), Math.abs(r.y + r.yLo[0] - ref.y));
      }
      var pass = shape && fullGap < 1e-7 && hiGap > 1e-6;
      return { pass: pass, detail: "df rows carry one lower word each and f32 rows none: " + shape + "; gap to the float64 engine over " + STEPS + " steps: hi word alone " + hiGap.toExponential(2) + ", hi + lo " + fullGap.toExponential(2) };
    }
  );

  // ---- Trajectory runs spread over tasks ----
  function samplePendulum() {
    return {
      bodies: [
        PhysicsEngine.createLine(409, 288, 140, -1.5708, false),
        PhysicsEngine.createLine(480, 217, 140, 0, false),
      ],
      hinges: [
        { bodyA: null, bodyB: 0, localAnchorA: { x: 408, y: 358 }, localAnchorB: { x: -70, y: -1 } },
        { bodyA: 0, bodyB: 1, localAnchorA: { x: 70, y: 0 }, localAnchorB: { x: -71, y: -1 } },
      ],
      xInput: { body: 0, property: "angle" },
      yInput: { body: 1, property: "angle" },
      output: { body: 1, property: "angle" },
      frameWidth: 1192, frameHeight: 819,
    };
  }
  // Every field of every row, lower words included; the first difference, or null.
  function trajectoryDifference(a, b) {
    if (a.length !== b.length) return "run count " + a.length + " vs " + b.length;
    for (var r = 0; r < a.length; r++) {
      if (a[r].length !== b[r].length) return "run " + r + " length " + a[r].length + " vs " + b[r].length;
      for (var s = 0; s < a[r].length; s++) {
        for (var i = 0; i < a[r][s].length; i++) {
          var p = a[r][s][i], q = b[r][s][i];
          var words = JSON.stringify([p.xLo, p.yLo]) === JSON.stringify([q.xLo, q.yLo]);
          if (p.x !== q.x || p.y !== q.y || p.angle !== q.angle || p.half !== q.half || p.contacts !== q.contacts ||
              p.wrapX !== q.wrapX || p.wrapY !== q.wrapY || p.warped !== q.warped || !words) {
            return "run " + r + " step " + s + " body " + i;
          }
        }
      }
    }
    return null;
  }

  addTest(
    "A trajectory run taken a chunk at a time matches one call, with another run and evictions in between",
    "Inspect (Line) locks ran every point in one task and froze the page for up to 45 s; split into slices, runs take turns on one context",
    function () {
      var scene = samplePendulum(), STEPS = 400;
      var f32 = PhysicsGridCodegen.compileHoverTrajectoryGLSL(scene, 0.7, -0.3, STEPS, "f32");
      var df = PhysicsGridCodegen.compileHoverBatchGLSL(scene, [{ x: 0.7, y: -0.3 }, { x: 0.71, y: -0.29 }, { x: -0.4, y: 0.2 }], STEPS, "df");
      var refF32 = PhysicsGPU.runCompiledTrajectoriesOnGPU(f32, STEPS), refDf = PhysicsGPU.runCompiledTrajectoriesOnGPU(df, STEPS);
      // A zero budget: one chunk, one readback or one run's rows a call, the two jobs taking turns.
      var a = PhysicsGPU.startTrajectoryRun(f32, STEPS), b = PhysicsGPU.startTrajectoryRun(df, STEPS);
      a.step(0);
      b.step(0);
      // Enough other programs to push both out of the runner's cache while they are still running.
      var lone = { bodies: [PhysicsEngine.createCircle(500, 300, 20, false)], hinges: [], xInput: { body: 0, property: "x" },
        yInput: { body: 0, property: "y" }, output: { body: 0, property: "x" }, frameWidth: 1000, frameHeight: 600 };
      var other = PhysicsGridCodegen.compileHoverTrajectoryGLSL(lone, 0, 0, 10, "f32");
      for (var k = 0; k < 7; k++) {
        PhysicsGPU.runCompiledTrajectoriesOnGPU(Object.assign({}, other, { fragmentSource: other.fragmentSource + "\n// " + k }), 10);
      }
      var calls = 2, aDone = false, bDone = false;
      while ((!aDone || !bDone) && calls < 20000) {
        if (!aDone) aDone = a.step(0);
        if (!bDone) bDone = b.step(0);
        calls++;
      }
      var diffA = aDone ? trajectoryDifference(a.trajectories, refF32) : "unfinished";
      var diffB = bDone ? trajectoryDifference(b.trajectories, refDf) : "unfinished";
      return {
        // Over 256 steps (the longest chunk) a run takes at least two chunks, a readback and its rows.
        pass: !diffA && !diffB && calls >= 4,
        detail: calls + " turns; float32 run: " + (diffA || "identical") + "; df batch of 3: " + (diffB || "identical"),
      };
    }
  );

  addTest(
    "A trajectory program built in the background runs the same as one built on the spot",
    "the first Double/Triple precision replay compiled its program synchronously and froze the page for 2 to 43 s",
    function () {
      var scene = samplePendulum(), STEPS = 300;
      var compiled = PhysicsGridCodegen.compileHoverBatchGLSL(scene, [{ x: 0.2, y: 0.1 }, { x: -0.3, y: 0.25 }], STEPS, "df");
      // The same program as new source text, so it can't be found cached.
      var twin = Object.assign({}, compiled, { fragmentSource: compiled.fragmentSource + "\n// built in the background" });
      var pendingFirst = PhysicsGPU.trajectoryProgramPending(twin);
      var ref = PhysicsGPU.runCompiledTrajectoriesOnGPU(compiled, STEPS);
      // A run that needs a program still building finishes it on the spot, warm draws and all.
      var viaBuild = PhysicsGPU.runCompiledTrajectoriesOnGPU(twin, STEPS);
      var pendingAfter = PhysicsGPU.trajectoryProgramPending(twin);
      var diff = trajectoryDifference(viaBuild, ref);
      return {
        pass: !diff && pendingAfter === false,
        detail: (pendingFirst ? "built in the background" : "no KHR_parallel_shader_compile: built on the spot") +
          "; rows " + (diff || "identical") + "; pending once run: " + pendingAfter,
      };
    }
  );

  addTest(
    "A run too wide for one batch hands over each batch's trajectories as it finishes",
    "above float32 an Inspect (Grid) of 176 points showed none of its points until all were done",
    function () {
      var scene = samplePendulum(), STEPS = 40, N = 130;
      var points = [];
      for (var i = 0; i < N; i++) points.push({ x: 0.2 + 0.001 * (i % 13), y: -0.1 + 0.001 * Math.floor(i / 13) });
      var compiled = PhysicsGridCodegen.compileHoverBatchGLSL(scene, points, STEPS, "df");
      var ref = PhysicsGPU.runCompiledTrajectoriesOnGPU(compiled, STEPS);
      var job = PhysicsGPU.startTrajectoryRun(compiled, STEPS), seen = [], calls = 0;
      while (!job.step(0) && calls++ < 20000) {
        if (seen[seen.length - 1] !== job.ready.length) seen.push(job.ready.length);
      }
      var early = seen.filter(function (n) { return n > 0 && n < N; });
      var diff = trajectoryDifference(job.trajectories, ref);
      return {
        pass: !diff && early.length > 0,
        detail: "ready counts before the end: " + seen.join(", ") + "; rows " + (diff || "identical"),
      };
    }
  );

  addAsyncTest(
    "Map: a float32 run too long for one draw still renders",
    "The map stayed on \"Preparing a heavy scene\" because nothing started the sliced programs' build.",
    function (done) {
      var frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;right:0;bottom:0;width:320px;height:240px;border:0;opacity:0.01;pointer-events:none";
      frame.src = "chaos.html?v=m340#map/v:1.0,body:ci:-190.6933:87.7317:0:45:100.7666:178.127;" +
        "ci:-26.39:-225.5231:0:45:-216.1915:-1.1083;ci:137.8631:88.2791:0:45:118.4853:-174.5924;ci:-28.7845:-24.259:0:5," +
        "xinp:3.vx,yinp:3.vy,outp:0.3.dist,edge:infi,mgrv:t,coll:f,asub:t,frmw:1487,frmh:1080,zoom:6.9";
      // Substeps are the tab's own choice, never a link's.
      sessionStorage.setItem("adaptiveSubsteps", "32");
      document.body.appendChild(frame);
      var startedAt = performance.now(), sawHeavy = false;
      var timer = setInterval(function () {
        var doc = frame.contentDocument;
        var status = doc && doc.getElementById("grid-status"), label = doc && doc.getElementById("render-progress-label");
        if (status && /heavy scene/.test(status.textContent)) sawHeavy = true;
        var text = label ? label.textContent : "no map";
        var drawn = /Antialiasing|Complete/.test(text), seconds = (performance.now() - startedAt) / 1000;
        if (!drawn && seconds < 40) return;
        clearInterval(timer);
        frame.remove();
        sessionStorage.removeItem("adaptiveSubsteps");
        sessionStorage.removeItem("adaptiveSubstepsBusy");
        done({ pass: drawn, detail: text + " after " + seconds.toFixed(1) + " s, " + (sawHeavy ? "sliced" : "not seen waiting for the sliced build") });
      }, 50);
    }
  );

  // ---- Runner / report rendering ----

  function renderRow(tbody, name, bugRef, outcome) {
    var row = document.createElement("tr");
    row.className = outcome.pass ? "row-pass" : "row-fail";
    var nameCell = document.createElement("td");
    nameCell.innerHTML = "<div>" + name + "</div><div class='bug-ref'>" + bugRef + "</div>";
    var statusCell = document.createElement("td");
    statusCell.textContent = outcome.pass ? "PASS" : "FAIL";
    statusCell.className = "status-cell";
    var detailCell = document.createElement("td");
    detailCell.textContent = outcome.detail;
    row.appendChild(nameCell);
    row.appendChild(statusCell);
    row.appendChild(detailCell);
    tbody.appendChild(row);
    return outcome.pass;
  }

  function updateSummary(passCount, total) {
    var el = document.getElementById("summary");
    el.textContent = passCount + " / " + total + " passed";
    el.className = passCount === total ? "summary-ok" : "summary-fail";
  }

    // `only` runs just the tests whose name contains it (case-insensitive): physics-tests.html?only=spring.
    // The summary says how many were left out, so a filtered pass can't pass for a clean bill.
  var runId = 0;
  function runAll(only) {
    var thisRun = ++runId;
    var tbody = document.querySelector("#results tbody");
    tbody.innerHTML = "";
    var passCount = 0;
    var needle = only ? String(only).toLowerCase() : "";
    var selected = TESTS.filter(function (t) { return !needle || t.name.toLowerCase().indexOf(needle) !== -1; });

    selected.filter(function (t) { return !t.async; }).forEach(function (t) {
      var outcome;
      try {
        outcome = t.fn();
      } catch (err) {
        outcome = { pass: false, detail: "Threw: " + (err && err.message || err) };
      }
      if (renderRow(tbody, t.name, t.bugRef, outcome)) passCount++;
    });

    var waiting = selected.filter(function (t) { return t.async; });
    function runNextAsync() {
      if (thisRun !== runId) return;
      var t = waiting.shift();
      if (!t) { finish(); return; }
      document.getElementById("summary").textContent = "Running: " + t.name;
      t.fn(function (outcome) {
        if (thisRun !== runId) return;
        if (renderRow(tbody, t.name, t.bugRef, outcome)) passCount++;
        runNextAsync();
      });
    }
    function finish() {
      updateSummary(passCount, selected.length);
      if (selected.length !== TESTS.length) {
        document.getElementById("summary").textContent += " (only \"" + only + "\": " + (TESTS.length - selected.length) + " not run)";
      }
    }
    runNextAsync();
  }

    // gridResidualAtPoint and cpuStateAt are exported because they are the only way to compare a shader
    // against the float64 engine without the float32 readback swallowing the answer.
  window.__physicsTests = {
    runAll: runAll,
    gridResidualAtPoint: gridResidualAtPoint,
    cpuStateAt: cpuStateAt,
  };
})();
