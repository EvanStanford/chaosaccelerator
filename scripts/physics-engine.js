// CPAL-1.0 License. See chaosaccelerator.com/license.html

// Pure, DOM-free 2D rigid body engine: circles, capsule lines, portals, pin hinges,
// springs, anchors. A scene is plain data { bodies, hinges, springs, ... } and
// step(scene, dt) mutates it in place.
(function (global) {
  "use strict";

  var DENSITY = 1;
  var LINE_LINEAR_DENSITY = 8; // mass per unit length of a line body
  // Collision/click thickness of a line: not physical, so not in mass or inertia.
  var LINE_THICKNESS = 30;
  // A portal's oval is this thick; two portals still meet as lines.
  var PORTAL_THICKNESS = 20;

  // ---- Portals: a pair of lines whose fronts are joined. The front half of the oval lets a chain
  // leader through, and it leaves the other portal with its velocity and offset carried over into
  // that portal's frame. The back half, and a lone portal, bounce.
  var PORTAL_COLORS = ["orange", "green"];

  // Tangent along the line; the front normal points up the screen at angle 0.
  function portalAxes(angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return { tx: c, ty: s, nx: s, ny: -c };
  }

  // Speed cap. Tunneling is handled by the swept tests; this only trims energy above it.
  // A close perihelion pass legitimately reaches ~2000px/s; clamping it drops the orbit.
  var MAX_SPEED = 5000;

  // The cap is soft: speed e past the knee decays as de/dt = -SOFT_CAP_RATE e^3 / w^2, w the knee to the cap.
  // Null for an uncapped leg (maxSpeed Infinity). Must agree with the GLSL copies in physics-gpu.js and physics-gpu-df.js.
  var SOFT_CAP_KNEE = 0.8, SOFT_CAP_RATE = 10;
  function softSpeedCap(maxSpeed) {
    if (!isFinite(maxSpeed)) return null;
    var knee = SOFT_CAP_KNEE * maxSpeed, w = maxSpeed - knee;
    return { knee: knee, k2: 2 * SOFT_CAP_RATE / (w * w) };
  }
  // The soft cap's scale for a leg of length dt from velocity (vx, vy): the excess decay solved over the leg.
  function softCapScale(vx, vy, dt, maxSpeed) {
    var soft = softSpeedCap(maxSpeed), speedSq = vx * vx + vy * vy;
    if (!soft || !(dt > 0) || speedSq <= soft.knee * soft.knee) return 1;
    var speed = Math.sqrt(speedSq), e = speed - soft.knee;
    return (soft.knee + e / Math.sqrt(1 + soft.k2 * e * e * dt)) / speed;
  }
  // Downward pull when Mutual Gravity is off. Fixed; contacts are perfectly elastic.
  var GRAVITY = 800;
  // Below this closing speed restitution is 0, so a resting body settles instead of jittering.
  var RESTITUTION_THRESHOLD = 30;
  var VELOCITY_ITERATIONS = 8;
  var POSITION_ITERATIONS = 4;
  var POSITION_SLOP = 0.01;
  var POSITION_PERCENT = 0.2;

  var WORLD_BODY = {
    x: 0, y: 0, angle: 0, vx: 0, vy: 0, w: 0,
    isAnchored: true, invMass: 0, invInertia: 0,
  };

  function rotateVec(v, angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
  }

  function worldToLocal(dx, dy, angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return { x: dx * c + dy * s, y: -dx * s + dy * c };
  }

  function dot(a, b) { return a.x * b.x + a.y * b.y; }
  function clampNum(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function smoothstep(edge0, edge1, x) {
    var t = clampNum((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // Friction: scene.friction is the share of speed lost per second (0 = none, the default). As a rate
  // k = -ln(1 - f), a leg of length dt is the closed-form solution of dv/dt = a - k v, so legs compose (below
  // the speed cap), dt=0 is the identity and a negative leg undoes a positive one: v' = v e^-x + a dt phi(x),
  // x = k dt, phi = (1 - e^-x)/x. Spin is left alone.
  var FRICTION_MAX = 0.99;
  function frictionOf(scene) {
    var f = Number(scene.friction);
    return f > 0 ? Math.min(FRICTION_MAX, f) : 0;
  }
  function frictionRate(scene) {
    var f = frictionOf(scene);
    return f > 0 ? -Math.log(1 - f) : 0;
  }
  // Must agree with the GLSL copies in physics-gpu.js and physics-gpu-df.js.
  function advanceVelocity(vx, vy, dt, ax, ay, maxSpeed, friction) {
    var scale = softCapScale(vx, vy, dt, maxSpeed);
    if (friction > 0) {
      var x = friction * dt, phi = x !== 0 ? -Math.expm1(-x) / x : 1, decay = 1 - x * phi;
      vx = vx * decay + ax * dt * phi;
      vy = vy * decay + ay * dt * phi;
    } else {
      vx += ax * dt;
      vy += ay * dt;
    }
    return scale === 1 ? { x: vx, y: vy } : { x: vx * scale, y: vy * scale };
  }

  // ---- Mutual Gravity: every body attracts every other by inverse square. Gravitational mass
  // is NOT body.mass (anchors have invMass 0 but must pull): shape-derived, anchors 3x denser.
  var ANCHORED_GRAVITY_DENSITY = 3;
  // An anchored radius-30 circle pulls at about GRAVITY from 160px.
  var MUTUAL_GRAVITY_CONSTANT = 2500;

  function gravitationalMass(body) {
    var density = body.isAnchored ? ANCHORED_GRAVITY_DENSITY : 1;
    if (body.type === "circle") return density * DENSITY * Math.PI * body.radius * body.radius;
    return density * LINE_LINEAR_DENSITY * body.length;
  }

  // Reach from center (radius, half length): where inverse square stops.
  function halfExtent(body) {
    return body.type === "circle" ? body.radius : body.length / 2;
  }

  // Mutual Gravity's pull of circle bodyJ on circle bodyI sitting (dx, dy) short of it, as an acceleration:
  // G*m/r^2 (anchors pull, are never pulled). Touching circles (r < summed radii) get NO pull with collisions on
  // (null): position correction would pump energy, and the contact force answers the pull. With collisions off
  // they pass through, so inside the pull is a polynomial in r^2 matching G*m/r^2 at the rim in value, slope AND
  // curvature (less is a corner).
  function mutualPull(scene, bodyI, bodyJ, dx, dy) {
    var r2 = dx * dx + dy * dy;
    var contact = halfExtent(bodyI) + halfExtent(bodyJ);
    var pull;
    if (r2 >= contact * contact) {
      pull = MUTUAL_GRAVITY_CONSTANT * gravitationalMass(bodyJ) / (r2 * Math.sqrt(r2));
    } else if (collisionsEnabled(scene)) {
      return null;
    } else {
      var u2 = r2 / (contact * contact);
      pull = MUTUAL_GRAVITY_CONSTANT * gravitationalMass(bodyJ) / (contact * contact * contact) *
        (15 / 4 - 27 / 8 * u2 + 5 / 8 * u2 * u2 * u2);
    }
    return { x: pull * dx, y: pull * dy };
  }

  // ---- Lines and portals pull along their whole length. A circle feels the exact sum over the segment; two
  // segments meet as Gauss points on the first against the exact second. Each pull's twist turns a free segment.
  function isSegment(body) { return body.type !== "circle"; }
  function halfThickness(body) { return body.type === "portal" ? PORTAL_THICKNESS / 2 : LINE_THICKNESS / 2; }
  var GAUSS_NODES = [-Math.sqrt(0.6), 0, Math.sqrt(0.6)], GAUSS_WEIGHTS = [5 / 18, 8 / 18, 5 / 18];

  // The pull per unit mass at (px, py) from segment `seg` at pose `at` (x, y, angle). Over the segment and within
  // eps of it the distance is softened, C1 at eps, so an overlap stays finite; it fades out over eps past the ends.
  function segmentField(seg, at, px, py, eps) {
    var ex = Math.cos(at.angle), ey = Math.sin(at.angle), rx = px - at.x, ry = py - at.y;
    var along = rx * ex + ry * ey, d = ry * ex - rx * ey, half = seg.length / 2;
    var u1 = -half - along, u2 = half - along, d2 = d * d, soft = d2;
    if (d2 < eps * eps) {
      var over = Math.max(0, Math.min(1, 1 - (Math.abs(along) - half) / eps));
      soft = d2 + over * (eps * eps / 2 + d2 * d2 / (2 * eps * eps) - d2);
    }
    var r1 = Math.sqrt(u1 * u1 + soft), r2 = Math.sqrt(u2 * u2 + soft);
    var k = MUTUAL_GRAVITY_CONSTANT * gravitationalMass(seg) / seg.length;
    // Toward the far end, and toward the axis; both in forms that keep their digits off the axis's span.
    var fa = k * (u2 * u2 - u1 * u1) / (r1 * r2 * (r1 + r2));
    var fd = u1 * u2 > 0 ? k * d * (u2 * u2 - u1 * u1) / (r1 * r2 * (u2 * r1 + u1 * r2)) : k * d * (u2 / r2 - u1 / r1) / soft;
    return { x: fa * ex + fd * ey, y: fa * ey - fd * ex };
  }

  function segmentEnds(seg, at) {
    var hx = Math.cos(at.angle) * seg.length / 2, hy = Math.sin(at.angle) * seg.length / 2;
    return [{ x: at.x - hx, y: at.y - hy }, { x: at.x + hx, y: at.y + hy }];
  }
  function pointSegmentDistance(px, py, e) {
    var sx = e[1].x - e[0].x, sy = e[1].y - e[0].y, len2 = sx * sx + sy * sy;
    var t = len2 > 0 ? Math.max(0, Math.min(1, ((px - e[0].x) * sx + (py - e[0].y) * sy) / len2)) : 0;
    return Math.hypot(px - e[0].x - sx * t, py - e[0].y - sy * t);
  }
  function segmentsDistance(a, b) {
    function side(p, q, r) { return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x); }
    if (side(a[0], a[1], b[0]) * side(a[0], a[1], b[1]) < 0 && side(b[0], b[1], a[0]) * side(b[0], b[1], a[1]) < 0) return 0;
    return Math.min(pointSegmentDistance(a[0].x, a[0].y, b), pointSegmentDistance(a[1].x, a[1].y, b),
      pointSegmentDistance(b[0].x, b[0].y, a), pointSegmentDistance(b[1].x, b[1].y, a));
  }
  // Whether two bodies at these poses overlap: the shapes themselves, segments with their thickness.
  function shapesTouch(bi, pi, bj, pj) {
    if (!isSegment(bi) && !isSegment(bj)) {
      var c = bi.radius + bj.radius;
      return (pj.x - pi.x) * (pj.x - pi.x) + (pj.y - pi.y) * (pj.y - pi.y) < c * c;
    }
    if (!isSegment(bi)) return pointSegmentDistance(pi.x, pi.y, segmentEnds(bj, pj)) < bi.radius + halfThickness(bj);
    if (!isSegment(bj)) return pointSegmentDistance(pj.x, pj.y, segmentEnds(bi, pi)) < bj.radius + halfThickness(bi);
    return segmentsDistance(segmentEnds(bi, pi), segmentEnds(bj, pj)) < halfThickness(bi) + halfThickness(bj);
  }

  // The pull between bodies i and j at poses pi and pj ({x, y, angle}): { i: {x, y, w}, j: {x, y, w} }, accelerations
  // with w the angular one, or null for no pull. Touching shapes don't pull with collisions on unless `held`
  // (apart at the step's start), when circles pull from no nearer than contact distance.
  function pairPull(scene, bi, pi, bj, pj, held) {
    var dx = pj.x - pi.x, dy = pj.y - pi.y;
    if (!isSegment(bi) && !isSegment(bj)) {
      if (held) {
        var contact = bi.radius + bj.radius, r2 = Math.max(dx * dx + dy * dy, contact * contact), r3 = r2 * Math.sqrt(r2);
        var gi = MUTUAL_GRAVITY_CONSTANT * gravitationalMass(bj) / r3, gj = MUTUAL_GRAVITY_CONSTANT * gravitationalMass(bi) / r3;
        return { i: { x: gi * dx, y: gi * dy, w: 0 }, j: { x: -gj * dx, y: -gj * dy, w: 0 } };
      }
      var a = mutualPull(scene, bi, bj, dx, dy), b = mutualPull(scene, bj, bi, -dx, -dy);
      return a ? { i: { x: a.x, y: a.y, w: 0 }, j: { x: b.x, y: b.y, w: 0 } } : null;
    }
    if (!held && collisionsEnabled(scene) && shapesTouch(bi, pi, bj, pj)) return null;
    var mi = gravitationalMass(bi), mj = gravitationalMass(bj), out = { i: { x: 0, y: 0, w: 0 }, j: { x: 0, y: 0, w: 0 } };
    // The force on a point mass from a segment, and its reaction: equal and opposite, its twist -(arm x force).
    function pointOnSegment(point, m, seg, at, ms, eps, px, py) {
      var f = segmentField(seg, at, px, py, eps), fx = f.x * m, fy = f.y * m;
      point.x += fx / (point === out.i ? mi : mj); point.y += fy / (point === out.i ? mi : mj);
      var other = point === out.i ? out.j : out.i, inertia = seg.mass * seg.length * seg.length / 12 || ms * seg.length * seg.length / 12;
      other.x -= fx / ms; other.y -= fy / ms;
      other.w -= ((px - at.x) * fy - (py - at.y) * fx) / inertia;
      return { fx: fx, fy: fy };
    }
    if (!isSegment(bi)) { pointOnSegment(out.i, mi, bj, pj, mj, bi.radius + halfThickness(bj), pi.x, pi.y); return out; }
    if (!isSegment(bj)) { pointOnSegment(out.j, mj, bi, pi, mi, bj.radius + halfThickness(bi), pj.x, pj.y); return out; }
    var ex = Math.cos(pi.angle) * bi.length / 2, ey = Math.sin(pi.angle) * bi.length / 2, inertiaI = mi * bi.length * bi.length / 12;
    for (var g = 0; g < GAUSS_NODES.length; g++) {
      var qx = pi.x + ex * GAUSS_NODES[g], qy = pi.y + ey * GAUSS_NODES[g];
      var f = pointOnSegment(out.i, mi * GAUSS_WEIGHTS[g], bj, pj, mj, halfThickness(bi) + halfThickness(bj), qx, qy);
      out.i.w += ((qx - pi.x) * f.fy - (qy - pi.y) * f.fx) / inertiaI;
    }
    return out;
  }

  function poseOf(b) { return { x: b.x, y: b.y, angle: b.angle }; }

  // Per-body acceleration this step: (0, GRAVITY), or under Mutual Gravity every other body's pull, with w the
  // angular acceleration it gives a free segment. Once per pair; each body still sums in ascending index order.
  function computeAccelerations(scene) {
    var bodies = scene.bodies, n = bodies.length, i, acc = new Array(n);
    if (!scene.mutualGravity) {
      for (i = 0; i < n; i++) acc[i] = { x: 0, y: GRAVITY };
      return acc;
    }
    for (i = 0; i < n; i++) acc[i] = { x: 0, y: 0, w: 0 };
    for (i = 0; i < n; i++) {
      for (var j = i + 1; j < n; j++) {
        if (bodies[i].isAnchored && bodies[j].isAnchored) continue;
        var p = pairPull(scene, bodies[i], poseOf(bodies[i]), bodies[j], poseOf(bodies[j]), false);
        if (!p) continue;
        if (!bodies[i].isAnchored) { acc[i].x += p.i.x; acc[i].y += p.i.y; acc[i].w += p.i.w; }
        if (!bodies[j].isAnchored) { acc[j].x += p.j.x; acc[j].y += p.j.y; acc[j].w += p.j.w; }
      }
    }
    return acc;
  }

  // ---- Bounces under Mutual Gravity. Near a dense body the pull changes a lot within a step, so a hit body takes
  // it at three points: the step's start, the contact and the step's end, linear between them. The hit itself is
  // found on the step's parabola, not the chord detection sweeps.

  // The pull on free body k standing at (x, y), the others at `poses` ({x, y, angle}), with w the twist it gets;
  // bodies apart at the step's start pull through a touch.
  function bouncePull(scene, k, x, y, poses, apart, springPart) {
    var bodies = scene.bodies, bk = bodies[k], ax = springPart ? springPart[k].x : 0, ay = springPart ? springPart[k].y : 0, aw = 0;
    var at = { x: x, y: y, angle: poses[k].angle };
    for (var j = 0; j < bodies.length; j++) {
      if (j === k || !apart[k][j]) continue;
      var p = k < j ? pairPull(scene, bk, at, bodies[j], poses[j], true) : pairPull(scene, bodies[j], poses[j], bk, at, true);
      if (!p) continue;
      var side = k < j ? p.i : p.j;
      ax += side.x; ay += side.y; aw += side.w;
    }
    return { x: ax, y: ay, w: aw };
  }

  // The acceleration on portal chain member m at (x, y) from outside its chain, the part that does
  // not turn with it: gravity, or every body outside `members` pulling from its step-start pose.
  function outsideAcceleration(scene, m, members, x, y, poses) {
    if (!scene.mutualGravity) return { x: 0, y: GRAVITY };
    var bodies = scene.bodies, ax = 0, ay = 0;
    var at = { x: x, y: y, angle: poses[m].angle };
    for (var j = 0; j < bodies.length; j++) {
      if (members.indexOf(j) !== -1 || j === m) continue;
      var p = m < j ? pairPull(scene, bodies[m], at, bodies[j], poses[j], false) : pairPull(scene, bodies[j], poses[j], bodies[m], at, false);
      if (p) { ax += (m < j ? p.i : p.j).x; ay += (m < j ? p.i : p.j).y; }
    }
    return { x: ax, y: ay };
  }

  // ---- Adaptive Substeps (scene.adaptiveSubsteps = N, Planet Mode, springs or hinges): a step's pull is taken in K
  // substeps, K from the quickest pair, spring or hinged body and at most N, so a pass by a planet, through a
  // spring's zero length or around a hinge is followed within the step. Each substep is Yoshida's fourth-order
  // triple of kick-drift-kicks.
  var SUBSTEP_NOTCHES = [0, 8, 16, 32, 64, 128, 256];
  var MAX_SUBSTEPS = 256;
  var YOSHIDA_C = 1 / (2 - Math.cbrt(2)), SUBSTEP_LEGS = [YOSHIDA_C, 1 - 2 * YOSHIDA_C, YOSHIDA_C];
  // N as a whole number, 0 for off. A scene saved while the setting was a switch holds true: 32.
  function substepsOf(scene) {
    var n = scene.adaptiveSubsteps;
    if (n === true) return 32;
    return typeof n === "number" && n >= 1 ? Math.min(MAX_SUBSTEPS, Math.floor(n)) : 0;
  }
  function substepsApply(scene) { return !!scene.mutualGravity || sceneSprings(scene).length > 0 || !!hingeSubsteps(scene); }
  function adaptiveSubstepsOn(scene) { return substepsOf(scene) > 0 && substepsApply(scene); }
  // Plain Hooke's gap floor, as a share of the rest length.
  var SPRING_SUBSTEP_FLOOR = 1 / 1024;
  // In Planet Mode with collisions on, bodies this many steps' closing travel from touching take plain steps, before
  // and after a bounce alike.
  var SUBSTEP_CONTACT_WINDOW = 4;

  // Bodies whose bounding circles are within SUBSTEP_CONTACT_WINDOW steps of closing on another's.
  function nearContact(scene, dt) {
    var bodies = scene.bodies, near = bodies.map(function () { return false; });
    if (!collisionsEnabled(scene) || !scene.mutualGravity) return near;
    function bound(b) { return isSegment(b) ? b.length / 2 + halfThickness(b) : b.radius; }
    for (var i = 0; i < bodies.length; i++) {
      for (var j = i + 1; j < bodies.length; j++) {
        var a = bodies[i], b = bodies[j];
        if ((a.isAnchored && b.isAnchored) || hingeConnects(scene.hinges, i, j)) continue;
        var dvx = (b.isAnchored ? 0 : b.vx) - (a.isAnchored ? 0 : a.vx), dvy = (b.isAnchored ? 0 : b.vy) - (a.isAnchored ? 0 : a.vy);
        if (Math.hypot(b.x - a.x, b.y - a.y) - bound(a) - bound(b) < Math.hypot(dvx, dvy) * SUBSTEP_CONTACT_WINDOW * dt) near[i] = near[j] = true;
      }
    }
    return near;
  }

  // N substeps per pass time: the gap (centers less segment half lengths, no nearer than
  // touching) over the closing speed plus the orbital speed there; per spring, the closing speed over its length
  // (no shorter than the core) plus its frequency there; per hinged body, its spin plus the rate it would swing at
  // alone on that hinge. Must agree with the GLSL copy in physics-gpu.js.
  function adaptiveSubstepCount(scene, dt) { return substepCount(scene, dt, substepRate(scene, dt, null)); }
  function substepCount(scene, dt, rate) {
    var most = substepsOf(scene);
    return Math.max(1, Math.min(most, Math.ceil(rate * dt * most)));
  }
  function hingedSubstepRate(bodies, sd) {
    var b = bodies[sd.body], arm = Math.hypot(sd.local.x, sd.local.y);
    return Math.abs(b.w) + Math.sqrt(GRAVITY * arm / (b.invMass / b.invInertia + arm * arm));
  }
  // `skip`: a chain of hinged bodies to leave out.
  function substepRate(scene, dt, skip) {
    var bodies = scene.bodies, rate = 0;
    sceneSprings(scene).forEach(function (sp) { rate = Math.max(rate, springSubstepRate(scene, sp, dt)); });
    for (var i = 0; scene.mutualGravity && i < bodies.length; i++) {
      for (var j = i + 1; j < bodies.length; j++) {
        var a = bodies[i], b = bodies[j];
        if (a.isAnchored && b.isAnchored) continue;
        var reach = (isSegment(a) ? halfThickness(a) : a.radius) + (isSegment(b) ? halfThickness(b) : b.radius);
        var gap = Math.hypot(b.x - a.x, b.y - a.y) - (isSegment(a) ? a.length / 2 : 0) - (isSegment(b) ? b.length / 2 : 0);
        var s = Math.max(gap, reach);
        var dvx = (b.isAnchored ? 0 : b.vx) - (a.isAnchored ? 0 : a.vx), dvy = (b.isAnchored ? 0 : b.vy) - (a.isAnchored ? 0 : a.vy);
        var gm = MUTUAL_GRAVITY_CONSTANT * (gravitationalMass(a) + gravitationalMass(b));
        rate = Math.max(rate, (Math.hypot(dvx, dvy) + Math.sqrt(gm / s)) / s);
      }
    }
    var hinged = hingeSubsteps(scene);
    if (hinged) hinged.sides.forEach(function (pair, k) {
      if (skip && skip.hinges.indexOf(hinged.hinges[k]) !== -1) return;
      pair.forEach(function (sd) { if (!sd.fixed) rate = Math.max(rate, hingedSubstepRate(bodies, sd)); });
    });
    return rate;
  }

  function springSubstepRate(scene, sp, dt) {
    var bodies = scene.bodies, a = springBodyA(sp, bodies), b = bodies[sp.bodyB];
    if (a.isAnchored && b.isAnchored) return 0;
    var w = springEndWeight(a, sp.localAnchorA) + springEndWeight(b, sp.localAnchorB), k = springEffectiveStiffness(sp, bodies, dt);
    var L0 = sp.restLength, hooke = !!scene.hookeSprings;
    if (L0 === 0) return Math.sqrt(k * w);
    var p = getSpringWorldPoints(sp, bodies), r = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);
    var s = Math.max(r, (hooke ? SPRING_SUBSTEP_FLOOR : SPRING_CORE) * L0);
    var q = springForceFactor(hooke ? s : r, L0, hooke);
    var dvx = (b.isAnchored ? 0 : b.vx) - (a.isAnchored ? 0 : a.vx), dvy = (b.isAnchored ? 0 : b.vy) - (a.isAnchored ? 0 : a.vy);
    return Math.hypot(dvx, dvy) / s + Math.sqrt(k * w * Math.max(1, Math.abs(q)));
  }

  // Each body's spring pull with the bodies at `poses`, at the step's start angles, plus the uniform gravity
  // outside Planet Mode: the base of a substep's pull.
  function substepBasePull(scene, poses, dt) {
    var bodies = scene.bodies, hooke = !!scene.hookeSprings;
    var base = bodies.map(function () { return scene.mutualGravity ? { x: 0, y: 0 } : { x: 0, y: GRAVITY }; });
    sceneSprings(scene).forEach(function (sp) {
      var a = springBodyA(sp, bodies), b = bodies[sp.bodyB];
      if (a.isAnchored && b.isAnchored) return;
      var pa = sp.bodyA === null ? a : poses[sp.bodyA], pb = poses[sp.bodyB];
      var rA = rotateVec(sp.localAnchorA, a.angle), rB = rotateVec(sp.localAnchorB, b.angle);
      var dx = (pb.x + rB.x) - (pa.x + rA.x), dy = (pb.y + rB.y) - (pa.y + rA.y);
      var f = springEffectiveStiffness(sp, bodies, dt) * springForceFactor(Math.sqrt(dx * dx + dy * dy), sp.restLength, hooke);
      if (!a.isAnchored) { base[sp.bodyA].x += f * dx * a.invMass; base[sp.bodyA].y += f * dy * a.invMass; }
      if (!b.isAnchored) { base[sp.bodyB].x -= f * dx * b.invMass; base[sp.bodyB].y -= f * dy * b.invMass; }
    });
    return base;
  }

  // The pull on free body k at poses[k], the others at theirs. With collisions on, the bounce rule (bouncePull).
  function substepPull(scene, k, poses, apart, base) {
    if (!scene.mutualGravity) return { x: base[k].x, y: base[k].y };
    if (apart) return bouncePull(scene, k, poses[k].x, poses[k].y, poses, apart, base);
    var bodies = scene.bodies, ax = base[k].x, ay = base[k].y;
    for (var j = 0; j < bodies.length; j++) {
      if (j === k) continue;
      var p = k < j ? pairPull(scene, bodies[k], poses[k], bodies[j], poses[j], false) : pairPull(scene, bodies[j], poses[j], bodies[k], poses[k], false);
      if (p) { ax += (k < j ? p.i : p.j).x; ay += (k < j ? p.i : p.j).y; }
    }
    return { x: ax, y: ay };
  }

  // A hinged body's half kick in a substep leg. With friction the leg's first is implicit in the velocity and its
  // second explicit, so a leg taken backward undoes one taken forward, which Yoshida's triple relies on.
  function hingedKick(v, dt, a, maxSpeed, friction, first) {
    if (!(friction > 0)) return advanceVelocity(v.x, v.y, dt, a.x, a.y, maxSpeed, 0);
    var scale = softCapScale(v.x, v.y, dt, maxSpeed), x = friction * dt;
    var vx = first ? (v.x + a.x * dt) / (1 + x) : v.x * (1 - x) + a.x * dt;
    var vy = first ? (v.y + a.y * dt) / (1 + x) : v.y * (1 - x) + a.y * dt;
    return { x: vx * scale, y: vy * scale };
  }

  function projectHinged(hinged, bodies, trig, v, w, lin) {
    addHingeImpulses(hinged, hingeVelocityImpulses(hinged, bodies, trig, v, w, lin), v, w);
  }

  // k substeps over `span` for the bodies of `hinged`, in place: poses, synchronized velocities v, spins w and
  // trig, on the accelerations a. `over` stands in for span under the joints' gaps. False when one turns too far
  // in a leg.
  function hingedSubstepRun(hinged, bodies, k, span, over, poses, v, w, trig, a, maxSpeed, friction) {
    var rubbed = friction > 0;
    for (var s = 0; s < 3 * k; s++) {
      var h = span / k * SUBSTEP_LEGS[s % 3];
      hinged.moved.forEach(function (m) { v[m] = hingedKick(v[m], h / 2, a[m], maxSpeed, friction, true); });
      var dv = hingeImpulses(hinged, bodies, poses, v, w, h, trig, rubbed ? 1 / (1 + friction * h / 2) : 1, over / k * SUBSTEP_LEGS[s % 3]);
      if (!dv) return false;
      addHingeImpulses(hinged, dv, v, w);
      hinged.moved.forEach(function (m) {
        poses[m].x += v[m].x * h; poses[m].y += v[m].y * h; poses[m].angle += w[m] * h;
        v[m] = hingedKick(v[m], h / 2, a[m], maxSpeed, friction, false);
      });
      // Friction acts on the velocity and not the spin, so each kick with it is followed by the hinges' own.
      if (rubbed) projectHinged(hinged, bodies, trig, v, w, 1);
    }
    return true;
  }

  // Substeps for the free bodies on no hinge and not nearContact; the others move on at vFull. The stored velocity trails the position
  // by half a step on both ends, as a plain step's does. vFull becomes the chord and acc the constant acceleration
  // that ends on the same velocity, so the rest of the step runs as usual. Segments keep the step's start axis.
  // The bodies of `hinged` take the substeps too, turning, with a hinge impulse before each move. Returns what the
  // rest of the step adds to each as shakeHinges does: x, y, w to its velocity and spin, `turn` to the spin it
  // moves at, with v0, w0 and v1, w1 the synchronized velocity and spin the substeps start and end on. null with no
  // `hinged`, or when one turns too far in a leg.
  function adaptiveSubsteps(scene, k, acc, u, vFull, dt, maxSpeed, friction, hinged) {
    var bodies = scene.bodies, n = bodies.length, i, s, t = 0;
    // Outside Planet Mode a body on no spring has nothing but uniform gravity, which substeps leave as it is.
    var near = nearContact(scene, dt);
    var subs = bodies.map(function (b, m) {
      return !b.isAnchored && !near[m] && !scene.hinges.some(function (hg) { return hg.bodyA === m || hg.bodyB === m; }) &&
        (scene.mutualGravity || sceneSprings(scene).some(function (sp) { return sp.bodyA === m || sp.bodyB === m; }));
    });
    var apart = collisionsEnabled(scene) && scene.mutualGravity ? bodies.map(function (bi) {
      return bodies.map(function (bj) { return bi === bj || !shapesTouch(bi, poseOf(bi), bj, poseOf(bj)); });
    }) : null;
    var poses = bodies.map(poseOf), v = new Array(n), a = new Array(n), w = new Array(n);
    var turning = hinged ? hinged.moved : [], turns = [], trig = { sn: [], cs: [] }, rubbed = hinged && friction > 0;
    turning.forEach(function (m) { subs[m] = turns[m] = true; w[m] = bodies[m].w; trig.sn[m] = Math.sin(bodies[m].angle); trig.cs[m] = Math.cos(bodies[m].angle); });
    for (i = 0; i < n; i++) {
      if (!subs[i]) continue;
      a[i] = { x: acc[i].x, y: acc[i].y };
      // The half steps to and from the stored velocity skip the cap; the substeps take it.
      v[i] = turns[i] ? hingedKick(u[i], dt / 2, a[i], Infinity, friction, false)
        : advanceVelocity(u[i].x, u[i].y, dt / 2, a[i].x, a[i].y, Infinity, friction);
    }
    if (rubbed) projectHinged(hinged, bodies, trig, v, w, 1);
    var v0 = v.slice(), w0 = w.slice();
    // The hinged bodies feel nothing of the others, so their substeps run first, on their own.
    if (hinged && !hingedSubstepRun(hinged, bodies, k, dt, dt, poses, v, w, trig, a, maxSpeed, friction)) return null;
    for (s = 0; s < 3 * k; s++) {
      var h = dt / k * SUBSTEP_LEGS[s % 3];
      t += h;
      for (i = 0; i < n; i++) {
        if (subs[i] && !turns[i]) v[i] = advanceVelocity(v[i].x, v[i].y, h / 2, a[i].x, a[i].y, maxSpeed, friction);
      }
      for (i = 0; i < n; i++) {
        if (bodies[i].isAnchored || turns[i]) continue;
        if (!subs[i]) { poses[i].x = bodies[i].x + vFull[i].x * t; poses[i].y = bodies[i].y + vFull[i].y * t; continue; }
        poses[i].x += v[i].x * h;
        poses[i].y += v[i].y * h;
      }
      var base = substepBasePull(scene, poses, dt);
      for (i = 0; i < n; i++) if (subs[i] && !turns[i]) a[i] = substepPull(scene, i, poses, apart, base);
      for (i = 0; i < n; i++) {
        if (subs[i] && !turns[i]) v[i] = advanceVelocity(v[i].x, v[i].y, h / 2, a[i].x, a[i].y, maxSpeed, friction);
      }
    }
    // dt * phi: what a unit acceleration adds over the step, times the soft cap's scale on this body's leg.
    var unit = advanceVelocity(0, 0, dt, 1, 0, Infinity, friction).x;
    var ends = v.map(function (vi, m) {
      if (!subs[m]) return null;
      return turns[m] ? hingedKick(vi, -dt / 2, a[m], Infinity, friction, true) : advanceVelocity(vi.x, vi.y, -dt / 2, a[m].x, a[m].y, Infinity, friction);
    });
    var w1 = w.slice();
    if (hinged) projectHinged(hinged, bodies, trig, ends, w, rubbed ? 1 / (1 - friction * dt / 2) : 1);
    var impulses = hinged ? new Array(n) : null;
    for (i = 0; i < n; i++) {
      if (!subs[i]) continue;
      var chord = { x: (poses[i].x - bodies[i].x) / dt, y: (poses[i].y - bodies[i].y) / dt };
      if (turns[i]) {
        impulses[i] = { x: ends[i].x - vFull[i].x, y: ends[i].y - vFull[i].y, w: w[i] - bodies[i].w,
          turn: (poses[i].angle - bodies[i].angle) / dt - bodies[i].w, v0: v0[i], w0: w0[i], v1: v[i], w1: w1[i] };
      } else {
        var unitI = unit * softCapScale(u[i].x, u[i].y, dt, maxSpeed);
        acc[i].x += (ends[i].x - vFull[i].x) / unitI;
        acc[i].y += (ends[i].y - vFull[i].y) / unitI;
      }
      vFull[i] = chord;
    }
    return impulses;
  }

  // ---- Springs: a FORCE, not a constraint (massless, collides with nothing). Shape:
  // { bodyA: index | null, bodyB, localAnchorA, localAnchorB, stiffness, restLength }; bodyA
  // null means localAnchorA is a WORLD point. An off-center end is the engine's only source
  // of angular acceleration. Hooke's law outside a core of SPRING_CORE*restLength; inside, a
  // polynomial in r^2 matching Hooke at the rim (value, slope, curvature), 0 at r == 0; an eighth
  // keeps its push near zero above Mutual Gravity's interior pull. No damping, on purpose.
  // scene.hookeSprings drops the core: plain Hooke all the way to zero length.
  var SPRING_CORE = 0.125;
  // Stiffness slider range, in force per pixel; loaded scenes are clamped into it.
  var SPRING_STIFFNESS_MIN = 2000;
  var SPRING_STIFFNESS_MAX = 2000000;
  var SPRING_REST_LENGTH_MAX = 1000;
  // Semi-implicit Euler holds an oscillator only while (omega*dt)^2 < 4 and spin has no cap, so
  // stiffness is limited to k*dt^2*(wA + wB) <= SPRING_STABILITY, w = 1/mass + arm^2/inertia per
  // end (shape-only, so still conservative). Swing under tension is handled in springSpin.
  var SPRING_STABILITY = 0.5;

  function sceneSprings(scene) { return scene.springs || []; }

  function springBodyA(spring, bodies) {
    return spring.bodyA === null ? WORLD_BODY : bodies[spring.bodyA];
  }

  function springEndWeight(body, localAnchor) {
    if (body.isAnchored) return 0;
    return body.invMass + body.invInertia * (localAnchor.x * localAnchor.x + localAnchor.y * localAnchor.y);
  }

  // Stiffest this spring may be at this dt; Infinity when neither end can move.
  function springStableStiffness(spring, bodies, dt) {
    var wSum = springEndWeight(springBodyA(spring, bodies), spring.localAnchorA) +
      springEndWeight(bodies[spring.bodyB], spring.localAnchorB);
    return wSum > 0 ? SPRING_STABILITY / (wSum * dt * dt) : Infinity;
  }

  function springEffectiveStiffness(spring, bodies, dt) {
    return Math.min(spring.stiffness, springStableStiffness(spring, bodies, dt));
  }

  function getSpringWorldPoints(spring, bodies) {
    var bodyA = springBodyA(spring, bodies), bodyB = bodies[spring.bodyB];
    var rA = rotateVec(spring.localAnchorA, bodyA.angle);
    var rB = rotateVec(spring.localAnchorB, bodyB.angle);
    return { a: { x: bodyA.x + rA.x, y: bodyA.y + rA.y }, b: { x: bodyB.x + rB.x, y: bodyB.y + rB.y } };
  }

  // The spring law as f in F = f*d: Hooke outside the core, the polynomial inside. At zero length
  // plain Hooke has no direction, so it pushes nothing there.
  function springForceFactor(length, restLength, hooke) {
    if (restLength === 0) return 1;
    if (hooke) return length > 0 ? 1 - restLength / length : 0;
    var c = SPRING_CORE * restLength;
    if (length >= c) return 1 - restLength / length;
    var u = (length * length) / (c * c);
    return 1 - (restLength / c) * (15 / 8 - 5 / 4 * u + 3 / 8 * u * u);
  }

  function springArmLength(localAnchor) {
    return Math.sqrt(localAnchor.x * localAnchor.x + localAnchor.y * localAnchor.y);
  }

  // Spin after t seconds of torque. Explicit while swing*t^2 < SPRING_STABILITY (swing: summed
  // tension*arm/inertia); past it the excess goes backward-Euler: stable, dissipative, continuous in t.
  function springSpin(w, alpha, swing, t) {
    return (w + alpha * t) / (1 + Math.max(0, swing * t * t - SPRING_STABILITY));
  }

  // Adds spring pulls to acc, alpha (nothing else contributes) and swing, once per step.
  function addSpringAccelerations(scene, acc, alpha, swing, dt) {
    var bodies = scene.bodies, springs = sceneSprings(scene);
    for (var s = 0; s < springs.length; s++) {
      var spring = springs[s];
      var bodyA = springBodyA(spring, bodies), bodyB = bodies[spring.bodyB];
      if (bodyA.isAnchored && bodyB.isAnchored) continue; // nothing here can move
      var rA = rotateVec(spring.localAnchorA, bodyA.angle);
      var rB = rotateVec(spring.localAnchorB, bodyB.angle);
      var dx = (bodyB.x + rB.x) - (bodyA.x + rA.x);
      var dy = (bodyB.y + rB.y) - (bodyA.y + rA.y);
      var k = springEffectiveStiffness(spring, bodies, dt);
      var length = Math.sqrt(dx * dx + dy * dy);
      var f = k * springForceFactor(length, spring.restLength, !!scene.hookeSprings);
      var fx = f * dx, fy = f * dy;
      var tension = Math.abs(f) * length; // |F|
      if (!bodyA.isAnchored) {
        acc[spring.bodyA].x += fx * bodyA.invMass;
        acc[spring.bodyA].y += fy * bodyA.invMass;
        alpha[spring.bodyA] += (rA.x * fy - rA.y * fx) * bodyA.invInertia;
        swing[spring.bodyA] += tension * springArmLength(spring.localAnchorA) * bodyA.invInertia;
      }
      if (!bodyB.isAnchored) {
        acc[spring.bodyB].x -= fx * bodyB.invMass;
        acc[spring.bodyB].y -= fy * bodyB.invMass;
        alpha[spring.bodyB] -= (rB.x * fy - rB.y * fx) * bodyB.invInertia;
        swing[spring.bodyB] += tension * springArmLength(spring.localAnchorB) * bodyB.invInertia;
      }
    }
  }

  // Potential the force above is the gradient of, for energy audits.
  function springPotentialEnergy(scene, dt) {
    var total = 0, bodies = scene.bodies;
    sceneSprings(scene).forEach(function (spring) {
      var p = getSpringWorldPoints(spring, bodies);
      var dx = p.b.x - p.a.x, dy = p.b.y - p.a.y;
      var r = Math.sqrt(dx * dx + dy * dy), L0 = spring.restLength, c = SPRING_CORE * L0;
      var k = springEffectiveStiffness(spring, bodies, dt);
      if (L0 === 0 || scene.hookeSprings || r >= c) { total += 0.5 * k * (r - L0) * (r - L0); return; }
      // Inside the core: Hooke's energy at the rim plus the integral of f(r)*r from there in.
      function G(x) { var u = (x * x) / (c * c); return k * x * x * (0.5 - (L0 / c) * (15 / 16 - 5 / 16 * u + 1 / 16 * u * u)); }
      total += 0.5 * k * (c - L0) * (c - L0) + G(r) - G(c);
    });
    return total;
  }

  // Union-find over every hinge and spring (unless hingesOnly) joining two bodies; links to the background are left out.
  function linkedRoot(scene, hingesOnly) {
    var n = scene.bodies.length, parent = new Array(n), i;
    for (i = 0; i < n; i++) parent[i] = i;
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    function union(a, b) { a = find(a); b = find(b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); }
    if (!hingesOnly) sceneSprings(scene).forEach(function (s) { if (s.bodyA !== null) union(s.bodyA, s.bodyB); });
    scene.hinges.forEach(function (h) { if (h.bodyA !== null) union(h.bodyA, h.bodyB); });
    return find;
  }

  // ---- Springs and the frame's edges: a sprung set wraps together or not at all. GROUPS of
  // bodies joined by springs (directly or via hinges): `tethered` (a spring or pin to the background,
  // or an anchored member) never wraps; else it wraps with its `leader`, the lowest free non-hinge-child.
  function springGroups(scene) {
    var springs = sceneSprings(scene);
    if (!springs.length) return null;
    var n = scene.bodies.length, find = linkedRoot(scene), i;
    var sprung = {};
    springs.forEach(function (s) {
      sprung[s.bodyB] = true;
      if (s.bodyA !== null) sprung[s.bodyA] = true;
    });
    var isHingeChild = {};
    scene.hinges.forEach(function (h) { if (h.bodyA !== null) isHingeChild[h.bodyB] = true; });
    var byRoot = {}, groups = [], groupOf = new Array(n);
    for (i = 0; i < n; i++) groupOf[i] = null;
    for (i = 0; i < n; i++) if (sprung[i] && !byRoot[find(i)]) {
      byRoot[find(i)] = { members: [], tethered: false, leader: -1 };
      groups.push(byRoot[find(i)]);
    }
    for (i = 0; i < n; i++) {
      var g = byRoot[find(i)];
      if (!g) continue;
      groupOf[i] = g;
      g.members.push(i);
      if (scene.bodies[i].isAnchored) g.tethered = true;
      else if (g.leader === -1 && !isHingeChild[i]) g.leader = i;
    }
    springs.forEach(function (s) { if (s.bodyA === null) groupOf[s.bodyB].tethered = true; });
    scene.hinges.forEach(function (h) { if (h.bodyA === null && groupOf[h.bodyB]) groupOf[h.bodyB].tethered = true; });
    return { groups: groups, groupOf: groupOf };
  }

  // ---- Hinge twin of springGroups: bodies joined by body-to-body hinges wrap as one with their `leader`
  // (lowest non-hinge-child, else lowest); one `held` by a background pin or an anchored member never wraps.
  function hingeAssemblies(scene) {
    var n = scene.bodies.length, find = linkedRoot(scene, true), i;
    var pinned = {}, isHingeChild = {};
    scene.hinges.forEach(function (h) { if (h.bodyA === null) pinned[h.bodyB] = true; else isHingeChild[h.bodyB] = true; });
    var byRoot = {}, groups = [], groupOf = new Array(n);
    for (i = 0; i < n; i++) {
      var root = find(i), g = byRoot[root];
      if (!g) { g = byRoot[root] = { members: [], held: false, leader: -1 }; groups.push(g); }
      g.members.push(i);
      if (scene.bodies[i].isAnchored || pinned[i]) g.held = true;
      if (g.leader === -1 && !isHingeChild[i]) g.leader = i;
      groupOf[i] = g;
    }
    groups.forEach(function (g) { if (g.leader === -1) g.leader = g.members[0]; });
    return { groups: groups, groupOf: groupOf };
  }

  // ---- Portal chains: bodies joined by hinges or springs go through together, led by the lowest
  // free member that is no hinge child. A chain pinned or sprung to the background, or holding an
  // anchor or a portal, never goes through. Every body gets a group; a lone body leads its own.
  function portalGroups(scene) {
    var n = scene.bodies.length, find = linkedRoot(scene), i;
    var worldLinked = {}, isHingeChild = {};
    scene.hinges.forEach(function (h) { if (h.bodyA === null) worldLinked[h.bodyB] = true; else isHingeChild[h.bodyB] = true; });
    sceneSprings(scene).forEach(function (s) { if (s.bodyA === null) worldLinked[s.bodyB] = true; });
    var byRoot = {}, groupOf = new Array(n);
    for (i = 0; i < n; i++) {
      var root = find(i), g = byRoot[root];
      if (!g) g = byRoot[root] = { members: [], tethered: false, leader: -1 };
      g.members.push(i);
      if (scene.bodies[i].isAnchored || worldLinked[i] || scene.bodies[i].type === "portal") g.tethered = true;
      else if (g.leader === -1 && !isHingeChild[i]) g.leader = i;
      groupOf[i] = g;
    }
    return groupOf;
  }

  // The two portals' indices, or null: with one or none placed, a portal is a line.
  function portalPair(bodies) {
    var found = [];
    for (var i = 0; i < bodies.length; i++) if (bodies[i].type === "portal") found.push(i);
    return found.length === 2 ? found : null;
  }

  function computeMass(body) {
    if (body.isAnchored) {
      body.mass = 0; body.invMass = 0; body.inertia = 0; body.invInertia = 0;
      // The contact solver still reads an anchor's velocity; a stale one makes a moving wall.
      body.vx = 0; body.vy = 0; body.w = 0;
      return;
    }
    if (body.type === "circle") {
      var area = Math.PI * body.radius * body.radius;
      body.mass = DENSITY * area;
      body.inertia = body.mass * body.radius * body.radius / 2;
    } else {
      // Thin rod about its center: I = m*L^2/12.
      body.mass = LINE_LINEAR_DENSITY * body.length;
      body.inertia = body.mass * body.length * body.length / 12;
    }
    body.invMass = body.mass > 0 ? 1 / body.mass : 0;
    body.invInertia = body.inertia > 0 ? 1 / body.inertia : 0;
  }

  function createCircle(x, y, radius, isAnchored) {
    var b = { type: "circle", x: x, y: y, angle: 0, radius: radius, vx: 0, vy: 0, w: 0, isAnchored: !!isAnchored };
    computeMass(b);
    return b;
  }

  function createLine(x, y, length, angle, isAnchored) {
    var b = { type: "line", x: x, y: y, angle: angle || 0, length: length, vx: 0, vy: 0, w: 0, isAnchored: !!isAnchored };
    computeMass(b);
    return b;
  }

  function createPortal(x, y, length, angle, color, isAnchored) {
    var b = { type: "portal", color: color, x: x, y: y, angle: angle || 0, length: length, vx: 0, vy: 0, w: 0, isAnchored: !!isAnchored };
    computeMass(b);
    return b;
  }

  function getLineEndpoints(line) {
    var hx = Math.cos(line.angle) * line.length / 2;
    var hy = Math.sin(line.angle) * line.length / 2;
    return [{ x: line.x - hx, y: line.y - hy }, { x: line.x + hx, y: line.y + hy }];
  }

  function closestPointOnSegment(p1, p2, point) {
    var dx = p2.x - p1.x, dy = p2.y - p1.y;
    var lenSq = dx * dx + dy * dy;
    var t = lenSq > 1e-12 ? ((point.x - p1.x) * dx + (point.y - p1.y) * dy) / lenSq : 0;
    t = clampNum(t, 0, 1);
    return { x: p1.x + t * dx, y: p1.y + t * dy };
  }

  // Ericson, "Real-Time Collision Detection", ClosestPtSegmentSegment.
  function closestPointsSegmentSegment(p1, q1, p2, q2) {
    var d1 = { x: q1.x - p1.x, y: q1.y - p1.y };
    var d2 = { x: q2.x - p2.x, y: q2.y - p2.y };
    var r = { x: p1.x - p2.x, y: p1.y - p2.y };
    var a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
    var EPS = 1e-9;
    var s, t;
    if (a <= EPS && e <= EPS) {
      s = 0; t = 0;
    } else if (a <= EPS) {
      s = 0; t = clampNum(f / e, 0, 1);
    } else {
      var c = dot(d1, r);
      if (e <= EPS) {
        t = 0; s = clampNum(-c / a, 0, 1);
      } else {
        var b = dot(d1, d2);
        var denom = a * e - b * b;
        s = denom !== 0 ? clampNum((b * f - c * e) / denom, 0, 1) : 0;
        t = (b * s + f) / e;
        if (t < 0) { t = 0; s = clampNum(-c / a, 0, 1); }
        else if (t > 1) { t = 1; s = clampNum((b - c) / a, 0, 1); }
      }
    }
    return {
      c1: { x: p1.x + d1.x * s, y: p1.y + d1.y * s },
      c2: { x: p2.x + d2.x * t, y: p2.y + d2.y * t },
    };
  }

  function pointInBody(body, px, py) {
    if (body.type === "circle") {
      var dx = px - body.x, dy = py - body.y;
      return dx * dx + dy * dy <= body.radius * body.radius;
    }
    var r = LINE_THICKNESS / 2;
    var endpoints = getLineEndpoints(body);
    var closest = closestPointOnSegment(endpoints[0], endpoints[1], { x: px, y: py });
    var ddx = px - closest.x, ddy = py - closest.y;
    return ddx * ddx + ddy * ddy <= r * r;
  }

  // ---- Collision detection. Normals point A -> B (first argument to second); lines are capsules,
  // a portal is its oval (portalOval). ----

  // Sweep primitives: earliest t in [0,dt] at which a moving point reaches distance R, or -1.

  function sweepPointSphere(px, py, vx, vy, cx, cy, R, dt) {
    var dx = px - cx, dy = py - cy;
    var qc = dx * dx + dy * dy - R * R;
    if (qc <= 0) return 0;
    var qa = vx * vx + vy * vy;
    if (qa <= 1e-9) return -1;
    var qb = 2 * (dx * vx + dy * vy);
    var disc = qb * qb - 4 * qa * qc;
    if (disc < 0) return -1;
    var t = (-qb - Math.sqrt(disc)) / (2 * qa);
    if (t < 0 || t > dt) return -1;
    return t;
  }

  // Flat side of the capsule; outside the axial span [0,len] the caps own the contact (-1).
  function sweepPointSlab(px, py, vx, vy, e0x, e0y, dirx, diry, len, R, dt) {
    var perpx = -diry, perpy = dirx;
    var f0 = (px - e0x) * perpx + (py - e0y) * perpy;
    var fv = vx * perpx + vy * perpy;
    var t;
    if (Math.abs(f0) <= R) {
      t = 0;
    } else {
      var target = f0 > 0 ? R : -R;
      if (Math.abs(fv) <= 1e-9) return -1;
      t = (target - f0) / fv;
      if (t < 0 || t > dt) return -1;
    }
    var s = (px + vx * t - e0x) * dirx + (py + vy * t - e0y) * diry;
    if (s < 0 || s > len) return -1;
    return t;
  }

  function collideCircleCircle(a, b, dt) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var rsum = a.radius + b.radius;
    if (dist >= rsum) {
      // Solve the exact crossing time, so the contact is continuous in the starting conditions.
      var vrx = b.vx - a.vx, vry = b.vy - a.vy;
      var qa = vrx * vrx + vry * vry;
      var qb = 2 * (dx * vrx + dy * vry);
      var qc = dist * dist - rsum * rsum;
      var disc = qb * qb - 4 * qa * qc;
      if (qa <= 1e-9 || disc < 0) return null;
      var t = (-qb - Math.sqrt(disc)) / (2 * qa);
      if (t < 0 || t > dt) return null;
      var hitDx = dx + vrx * t, hitDy = dy + vry * t;
      var hitDist = Math.sqrt(hitDx * hitDx + hitDy * hitDy);
      var hnx = hitDist > 1e-9 ? hitDx / hitDist : 0;
      var hny = hitDist > 1e-9 ? hitDy / hitDist : 1;
      // Lever arms at the true contact instant, exactly +-n*radius; stale centers inject spin.
      var posAx = a.x + a.vx * t, posAy = a.y + a.vy * t;
      return [{
        normal: { x: hnx, y: hny },
        point: { x: posAx + hnx * a.radius, y: posAy + hny * a.radius },
        rA: { x: hnx * a.radius, y: hny * a.radius },
        rB: { x: -hnx * b.radius, y: -hny * b.radius },
        penetration: 0,
        tHit: t,
      }];
    }
    var nx = dist > 1e-9 ? dx / dist : 0;
    var ny = dist > 1e-9 ? dy / dist : 1;
    return [{
      normal: { x: nx, y: ny },
      point: { x: a.x + nx * a.radius, y: a.y + ny * a.radius },
      rA: { x: nx * a.radius, y: ny * a.radius },
      rB: { x: -nx * b.radius, y: -ny * b.radius },
      penetration: rsum - dist,
      tHit: 0,
    }];
  }

  // Swept capsule (e0-e1, moving at segVx/segVy, not turning) vs. circle: flat side plus a cap
  // each end, earliest t wins. refX/refY is the OWNING body's center, since rA is its lever arm.
  function sweptCapsuleCircleContact(e0, e1, segVx, segVy, refX, refY, circle, halfThickness, dt) {
    var p0x = circle.x, p0y = circle.y;
    var vrx = circle.vx - segVx, vry = circle.vy - segVy;
    var rsum = halfThickness + circle.radius;

    var closest0 = closestPointOnSegment(e0, e1, { x: p0x, y: p0y });
    var dist0x = p0x - closest0.x, dist0y = p0y - closest0.y;
    var dist0 = Math.sqrt(dist0x * dist0x + dist0y * dist0y);
    var tHit = 0;

    if (dist0 >= rsum) {
      var segx = e1.x - e0.x, segy = e1.y - e0.y;
      var segLen = Math.sqrt(segx * segx + segy * segy);
      var dirx = segLen > 1e-9 ? segx / segLen : 1;
      var diry = segLen > 1e-9 ? segy / segLen : 0;

      var best = -1;
      var tSlab = sweepPointSlab(p0x, p0y, vrx, vry, e0.x, e0.y, dirx, diry, segLen, rsum, dt);
      if (tSlab >= 0) best = tSlab;
      var tCap0 = sweepPointSphere(p0x, p0y, vrx, vry, e0.x, e0.y, rsum, dt);
      if (tCap0 >= 0 && (best < 0 || tCap0 < best)) best = tCap0;
      var tCap1 = sweepPointSphere(p0x, p0y, vrx, vry, e1.x, e1.y, rsum, dt);
      if (tCap1 >= 0 && (best < 0 || tCap1 < best)) best = tCap1;
      if (best < 0) return null;
      tHit = best;
    }

    var pHitx = p0x + vrx * tHit, pHity = p0y + vry * tHit;
    var closest = closestPointOnSegment(e0, e1, { x: pHitx, y: pHity });
    var dx = pHitx - closest.x, dy = pHity - closest.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var nx = dist > 1e-9 ? dx / dist : 0;
    var ny = dist > 1e-9 ? dy / dist : 1;

    // Computed in the segment's frame; its own translation over tHit cancels out of rA.
    var segOffsetX = segVx * tHit, segOffsetY = segVy * tHit;
    var px = closest.x + nx * halfThickness, py = closest.y + ny * halfThickness;

    return {
      normal: { x: nx, y: ny },
      point: { x: px + segOffsetX, y: py + segOffsetY },
      rA: { x: px - refX, y: py - refY },
      rB: { x: -nx * circle.radius, y: -ny * circle.radius },
      penetration: Math.max(rsum - dist, 0),
      tHit: tHit,
    };
  }

  // A spinning line's capsule vs. a circle apart at the start: its ends run their chords (lineSweep).
  function spinningCapsuleCircleContact(line, circle, half, dt) {
    var rsum = half + circle.radius, s = lineSweep(line, dt);
    var p = { x: circle.x, y: circle.y }, dp = { x: circle.vx * dt, y: circle.vy * dt };
    var f = sweepPointMovingSlab(p, dp, s.e0, s.d0, s.e1, s.d1, line.length, rsum);
    var f0 = sweepPointSphere(p.x, p.y, dp.x - s.d0.x, dp.y - s.d0.y, s.e0.x, s.e0.y, rsum, 1);
    if (f0 >= 0 && (f < 0 || f0 < f)) f = f0;
    var f1 = sweepPointSphere(p.x, p.y, dp.x - s.d1.x, dp.y - s.d1.y, s.e1.x, s.e1.y, rsum, 1);
    if (f1 >= 0 && (f < 0 || f1 < f)) f = f1;
    if (f < 0) return null;
    var pf = sweptPoint(p, dp, f);
    var closest = closestPointOnSegment(sweptPoint(s.e0, s.d0, f), sweptPoint(s.e1, s.d1, f), pf);
    var dx = pf.x - closest.x, dy = pf.y - closest.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var nx = dist > 1e-9 ? dx / dist : 0;
    var ny = dist > 1e-9 ? dy / dist : 1;
    var tHit = f * dt, px = closest.x + nx * half, py = closest.y + ny * half;
    return {
      normal: { x: nx, y: ny },
      point: { x: px, y: py },
      rA: { x: px - (line.x + line.vx * tHit), y: py - (line.y + line.vy * tHit) },
      rB: { x: -nx * circle.radius, y: -ny * circle.radius },
      penetration: Math.max(rsum - dist, 0),
      tHit: tHit,
    };
  }

  // line = A, circle = B; normal points line -> circle.
  function collideLineCircle(line, circle, dt) {
    var endpoints = getLineEndpoints(line), half = LINE_THICKNESS / 2, c;
    var closest = closestPointOnSegment(endpoints[0], endpoints[1], circle);
    if (line.w && Math.hypot(circle.x - closest.x, circle.y - closest.y) >= half + circle.radius) {
      c = spinningCapsuleCircleContact(line, circle, half, dt);
    } else {
      c = sweptCapsuleCircleContact(endpoints[0], endpoints[1], line.vx, line.vy, line.x, line.y, circle, half, dt);
    }
    return c ? [c] : null;
  }

  // Near-parallel lines get contact at BOTH ends of their overlap, or a flat rod spins away.
  var LINE_PARALLEL_EPS = 0.05; // ~3 degrees

  // Crossed segments, or null: out the shorter way, toward the side each center was on before b's move
  // against a (back); depth is that way's.
  function crossedSegments(a0, a1, b0, b1, back) {
    var ux = a1.x - a0.x, uy = a1.y - a0.y, ul = Math.sqrt(ux * ux + uy * uy) || 1;
    var vx = b1.x - b0.x, vy = b1.y - b0.y, vl = Math.sqrt(vx * vx + vy * vy) || 1;
    ux /= ul; uy /= ul; vx /= vl; vy /= vl;
    var sa0 = vx * (a0.y - b0.y) - vy * (a0.x - b0.x), sa1 = vx * (a1.y - b0.y) - vy * (a1.x - b0.x);
    var sb0 = ux * (b0.y - a0.y) - uy * (b0.x - a0.x), sb1 = ux * (b1.y - a0.y) - uy * (b1.x - a0.x);
    if (!(sa0 * sa1 < 0 && sb0 * sb1 < 0)) return null;
    var upA = (sb0 + sb1) / 2 - (ux * back.y - uy * back.x) > 0, upB = (sa0 + sa1) / 2 + (vx * back.y - vy * back.x) > 0;
    var depthA = upA ? -Math.min(sb0, sb1) : Math.max(sb0, sb1), depthB = upB ? -Math.min(sa0, sa1) : Math.max(sa0, sa1);
    var sideA = upA ? { x: -uy, y: ux } : { x: uy, y: -ux };
    var n = depthA <= depthB ? sideA : (upB ? { x: vy, y: -vx } : { x: -vy, y: vx });
    var k = sa0 / (sa0 - sa1);
    return {
      normal: n,
      point: { x: a0.x + (a1.x - a0.x) * k + n.x * LINE_THICKNESS / 2, y: a0.y + (a1.y - a0.y) * k + n.y * LINE_THICKNESS / 2 },
      depth: Math.min(depthA, depthB),
    };
  }

  // Near-parallel a and b overlapping along a: each end of the overlap is one line's end on the other's
  // flat side, so it takes that side's normal (a -> b) and its own gap. sgn: the side of a that b is on.
  function overlapEnds(a0, a1, b0, b1, sgn) {
    var ux = a1.x - a0.x, uy = a1.y - a0.y, lenA = Math.sqrt(ux * ux + uy * uy) || 1;
    var vx = b1.x - b0.x, vy = b1.y - b0.y, lenB = Math.sqrt(vx * vx + vy * vy) || 1;
    ux /= lenA; uy /= lenA; vx /= lenB; vy /= lenB;
    var t0 = (b0.x - a0.x) * ux + (b0.y - a0.y) * uy, t1 = (b1.x - a0.x) * ux + (b1.y - a0.y) * uy;
    var lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(lenA, Math.max(t0, t1));
    if (!(hi > lo)) return null;
    var nA = { x: -uy * sgn, y: ux * sgn }, flip = ux * vx + uy * vy < 0 ? -sgn : sgn, nB = { x: -vy * flip, y: vx * flip };
    function end(t, ownA, bi) {
      if (ownA) {
        var p = { x: a0.x + ux * t, y: a0.y + uy * t }, g = (b0.x - p.x) * nB.x + (b0.y - p.y) * nB.y;
        return { point: { x: p.x + nB.x * g / 2, y: p.y + nB.y * g / 2 }, normal: nB, gap: g, end: t > 0 ? 1 : 0, s: ((p.x - b0.x) * vx + (p.y - b0.y) * vy) / lenB };
      }
      var q = bi ? b1 : b0, h = (q.x - a0.x) * nA.x + (q.y - a0.y) * nA.y;
      return { point: { x: q.x - nA.x * h / 2, y: q.y - nA.y * h / 2 }, normal: nA, gap: h, end: bi + 2, s: t / lenA };
    }
    var ends = [end(lo, Math.min(t0, t1) <= 0, t0 <= t1 ? 0 : 1)];
    if (hi - lo > 1e-6) ends.push(end(hi, Math.max(t0, t1) >= lenA, t0 >= t1 ? 0 : 1));
    return ends;
  }

  // How far an overlap end closes on the other line over the whole step (sA, sB: lineSweep's).
  function endClosing(e, sA, sB) {
    var own = [sA.d0, sA.d1, sB.d0, sB.d1][e.end], sup = e.end < 2 ? sB : sA;
    var mx = own.x - sup.d0.x - (sup.d1.x - sup.d0.x) * e.s, my = own.y - sup.d0.y - (sup.d1.y - sup.d0.y) * e.s;
    return (e.end < 2 ? 1 : -1) * (mx * e.normal.x + my * e.normal.y);
  }

  // Touching at the step's start: the overlap as it stands, tHit 0. sA, sB: the lines' sweeps.
  function lineLineContacts(lineA, lineB, dt, sA, sB) {
    var eA = getLineEndpoints(lineA), eB = getLineEndpoints(lineB);
    var crossed = crossedSegments(eA[0], eA[1], eB[0], eB[1], { x: (lineB.vx - lineA.vx) * dt, y: (lineB.vy - lineA.vy) * dt });
    if (crossed) {
      var cp0 = crossed.point;
      return [{
        normal: crossed.normal,
        point: cp0,
        rA: { x: cp0.x - lineA.x, y: cp0.y - lineA.y },
        rB: { x: cp0.x - lineB.x, y: cp0.y - lineB.y },
        penetration: crossed.depth + LINE_THICKNESS,
        tHit: 0,
      }];
    }
    var dirA = { x: eA[1].x - eA[0].x, y: eA[1].y - eA[0].y };
    var lenA = Math.sqrt(dot(dirA, dirA)) || 1;
    dirA.x /= lenA; dirA.y /= lenA;
    var dirB = { x: eB[1].x - eB[0].x, y: eB[1].y - eB[0].y };
    var lenB = Math.sqrt(dot(dirB, dirB)) || 1;
    var cross = dirA.x * (dirB.y / lenB) - dirA.y * (dirB.x / lenB);

    var cp = closestPointsSegmentSegment(eA[0], eA[1], eB[0], eB[1]);
    var dx = cp.c2.x - cp.c1.x, dy = cp.c2.y - cp.c1.y;
    var dist2 = Math.sqrt(dx * dx + dy * dy);
    var rsum = LINE_THICKNESS;
    if (dist2 >= rsum) return null;

    if (Math.abs(cross) < LINE_PARALLEL_EPS) {
      var ends = overlapEnds(eA[0], eA[1], eB[0], eB[1], dx * -dirA.y + dy * dirA.x >= 0 ? 1 : -1);
      // An end within slop counts, and one closing slowly within the step with its gap as a negative
      // penetration (solveContactPairVelocity lets it close that far); a fast one is the sweep's.
      var near = ends ? ends.filter(function (e) {
        var gap = e.gap - LINE_THICKNESS, closing = gap > POSITION_SLOP ? endClosing(e, sA, sB) : 0;
        return gap <= POSITION_SLOP || (gap < closing && closing < RESTITUTION_THRESHOLD * dt);
      }) : [];
      if (near.length) {
        return near.map(function (e) {
          return {
            normal: e.normal,
            point: e.point,
            rA: { x: e.point.x - lineA.x, y: e.point.y - lineA.y },
            rB: { x: e.point.x - lineB.x, y: e.point.y - lineB.y },
            penetration: LINE_THICKNESS - e.gap,
            tHit: 0,
          };
        });
      }
    }

    var nx = dist2 > 1e-9 ? dx / dist2 : 0;
    var ny = dist2 > 1e-9 ? dy / dist2 : 1;
    var px2 = (cp.c1.x + cp.c2.x) / 2, py2 = (cp.c1.y + cp.c2.y) / 2;
    return [{
      normal: { x: nx, y: ny },
      point: { x: px2, y: py2 },
      rA: { x: px2 - lineA.x, y: py2 - lineA.y },
      rB: { x: px2 - lineB.x, y: py2 - lineB.y },
      penetration: rsum - dist2,
      tHit: 0,
    }];
  }

  // Do two bounding circles, reach apart when touching, meet while one moves by (mx, my) against the other?
  function sweptReachMeets(dx, dy, mx, my, reach) {
    var r2 = reach * reach;
    if (dx * dx + dy * dy <= r2) return true;
    var dm = dx * mx + dy * my;
    if (dm >= 0) return false;
    var mm = mx * mx + my * my;
    if (-dm >= mm) { var ex = dx + mx, ey = dy + my; return ex * ex + ey * ey <= r2; }
    var cr = dx * my - dy * mx;
    return cr * cr <= r2 * mm;
  }

  // Can capsules a and b touch within the step: their start distance against travel, the farthest any
  // point moves, plus twice the thickness for a turning chord's slack.
  function linesMayTouch(a0, a1, b0, b1, travel) {
    var cp = closestPointsSegmentSegment(a0, a1, b0, b1);
    var dx = cp.c2.x - cp.c1.x, dy = cp.c2.y - cp.c1.y, room = 2 * LINE_THICKNESS + travel;
    return dx * dx + dy * dy <= room * room;
  }

  // Smallest root in [0, 1] of a f^2 + b f + c with c > 0, or -1.
  function firstRoot(a, b, c) {
    var f;
    if (a === 0) {
      if (b >= 0) return -1;
      f = -c / b;
    } else {
      var disc = b * b - 4 * a * c;
      if (disc < 0) return -1;
      var q = -0.5 * (b < 0 ? b - Math.sqrt(disc) : b + Math.sqrt(disc));
      if (q === 0) return -1;
      var r1 = q / a, r2 = c / q;
      f = Math.min(r1, r2);
      if (f < 0) f = Math.max(r1, r2);
    }
    return f >= 0 && f <= 1 ? f : -1;
  }

  // Fraction of the step at which point p (moving by dp) comes within R of the flat side of segment
  // q0-q1 of length len (ends moving by dq0, dq1), or -1; starting inside is the caps' case.
  function sweepPointMovingSlab(p, dp, q0, dq0, q1, dq1, len, R) {
    var Dx = q1.x - q0.x, Dy = q1.y - q0.y, mDx = dq1.x - dq0.x, mDy = dq1.y - dq0.y;
    var Px = p.x - q0.x, Py = p.y - q0.y, mPx = dp.x - dq0.x, mPy = dp.y - dq0.y;
    var c0 = Dx * Py - Dy * Px;
    var side = c0 < 0 ? -1 : 1;
    var c = side * c0 - R * len;
    if (c <= 0) return -1;
    var f = firstRoot(side * (mDx * mPy - mDy * mPx), side * (Dx * mPy - Dy * mPx + mDx * Py - mDy * Px), c);
    if (f < 0) return -1;
    var dx = Dx + mDx * f, dy = Dy + mDy * f;
    var s = (Px + mPx * f) * dx + (Py + mPy * f) * dy;
    return s >= 0 && s <= dx * dx + dy * dy ? f : -1;
  }

  // A line's ends at the step's start and how far each moves over the step: the center at its
  // velocity, the turn at its spin, each end along its chord.
  function lineSweep(line, dt) {
    var h = line.length / 2, hx = Math.cos(line.angle) * h, hy = Math.sin(line.angle) * h;
    var mx = line.vx * dt, my = line.vy * dt, sx = 0, sy = 0;
    if (line.w !== 0) {
      var a = line.angle + line.w * dt;
      sx = Math.cos(a) * h - hx; sy = Math.sin(a) * h - hy;
    }
    return {
      e0: { x: line.x - hx, y: line.y - hy }, e1: { x: line.x + hx, y: line.y + hy },
      d0: { x: mx - sx, y: my - sy }, d1: { x: mx + sx, y: my + sy },
    };
  }

  function sweptPoint(p, d, f) { return { x: p.x + d.x * f, y: p.y + d.y * f }; }

  // First touch of two swept capsules within the step (an end onto the other's flat side, or two ends
  // meeting; ones touching at the start left out): the fraction f, normal (a -> b) and midpoint, or null.
  function lineLineFirstTouch(sA, lenA, sB, lenB) {
    var R = LINE_THICKNESS, best = null;
    // A touch at f from point p toward the other surface along (ux, uy); own is 1 for A's point, -1 for B's.
    function keep(f, p, ux, uy, own) { best = { f: f, p: p, ux: ux, uy: uy, own: own }; }
    function slab(p, dp, s, len, own) {
      var f = sweepPointMovingSlab(p, dp, s.e0, s.d0, s.e1, s.d1, len, R);
      if (f <= 0 || (best && f >= best.f)) return;
      var q0 = sweptPoint(s.e0, s.d0, f), q1 = sweptPoint(s.e1, s.d1, f), pf = sweptPoint(p, dp, f);
      var Dx = q1.x - q0.x, Dy = q1.y - q0.y;
      var k = Dx * (pf.y - q0.y) - Dy * (pf.x - q0.x) < 0 ? 1 : -1;
      keep(f, pf, -Dy * k, Dx * k, own);
    }
    function cap(a, da, b, db) {
      var f = sweepPointSphere(a.x, a.y, da.x - db.x, da.y - db.y, b.x, b.y, R, 1);
      if (f <= 0 || (best && f >= best.f)) return;
      var af = sweptPoint(a, da, f), bf = sweptPoint(b, db, f);
      keep(f, af, bf.x - af.x, bf.y - af.y, 1);
    }
    slab(sA.e0, sA.d0, sB, lenB, 1);
    slab(sA.e1, sA.d1, sB, lenB, 1);
    slab(sB.e0, sB.d0, sA, lenA, -1);
    slab(sB.e1, sB.d1, sA, lenA, -1);
    cap(sA.e0, sA.d0, sB.e0, sB.d0);
    cap(sA.e0, sA.d0, sB.e1, sB.d1);
    cap(sA.e1, sA.d1, sB.e0, sB.d0);
    cap(sA.e1, sA.d1, sB.e1, sB.d1);
    if (!best) return null;
    var ul = Math.sqrt(best.ux * best.ux + best.uy * best.uy) || 1, nx = best.ux / ul, ny = best.uy / ul;
    return { f: best.f, normal: { x: nx * best.own, y: ny * best.own }, point: { x: best.p.x + nx * R / 2, y: best.p.y + ny * R / 2 } };
  }

  // Does a contact close at least as fast as a bounce?
  function closesFast(c, lineA, lineB) {
    var vx = lineB.vx - lineB.w * c.rB.y - lineA.vx + lineA.w * c.rA.y, vy = lineB.vy + lineB.w * c.rB.x - lineA.vy - lineA.w * c.rA.x;
    return -(vx * c.normal.x + vy * c.normal.y) >= RESTITUTION_THRESHOLD;
  }

  // The contacts of that first touch: its own point, or (unless single) when near-parallel then, the
  // nearer end of the overlap and the other one if it closes within the step, its gap as a negative penetration.
  function lineLineSweptContacts(lineA, sA, lineB, sB, hit, dt, single) {
    var tHit = hit.f * dt;
    var cA = { x: lineA.x + lineA.vx * tHit, y: lineA.y + lineA.vy * tHit };
    var cB = { x: lineB.x + lineB.vx * tHit, y: lineB.y + lineB.vy * tHit };
    function contact(p, normal, gap) {
      return { normal: normal, point: p, rA: { x: p.x - cA.x, y: p.y - cA.y }, rB: { x: p.x - cB.x, y: p.y - cB.y }, penetration: -gap, tHit: tHit };
    }
    if (!single) {
      var a0 = sweptPoint(sA.e0, sA.d0, hit.f), a1 = sweptPoint(sA.e1, sA.d1, hit.f);
      var b0 = sweptPoint(sB.e0, sB.d0, hit.f), b1 = sweptPoint(sB.e1, sB.d1, hit.f);
      var dirA = { x: a1.x - a0.x, y: a1.y - a0.y }, lenA = Math.sqrt(dot(dirA, dirA)) || 1;
      var dirB = { x: b1.x - b0.x, y: b1.y - b0.y }, lenB = Math.sqrt(dot(dirB, dirB)) || 1;
      var cr = (dirA.x * dirB.y - dirA.y * dirB.x) / (lenA * lenB);
      var ends = Math.abs(cr) < LINE_PARALLEL_EPS ? overlapEnds(a0, a1, b0, b1, dirA.x * hit.normal.y - dirA.y * hit.normal.x < 0 ? -1 : 1) : null;
      if (ends) {
        var first = ends.length > 1 && ends[1].gap < ends[0].gap ? 1 : 0, out = [contact(ends[first].point, ends[first].normal, 0)];
        if (ends.length > 1) {
          var e = ends[1 - first], gap = Math.max(e.gap - LINE_THICKNESS, 0);
          if (gap <= POSITION_SLOP || gap < endClosing(e, sA, sB) * (1 - hit.f)) out.push(contact(e.point, e.normal, gap));
        }
        return out;
      }
    }
    return [contact(hit.point, hit.normal, 0)];
  }

  // Two capsules moving and turning over the step: the overlap at the start and the first touch within
  // the step anywhere else, at most two contacts. Bounding circles that never meet skip all of it.
  function collideLineLine(lineA, lineB, dt) {
    var reach = (lineA.length + lineB.length) / 2 + LINE_THICKNESS;
    var mx = (lineB.vx - lineA.vx) * dt, my = (lineB.vy - lineA.vy) * dt;
    if (!sweptReachMeets(lineB.x - lineA.x, lineB.y - lineA.y, mx, my, reach)) return null;
    var eA = getLineEndpoints(lineA), eB = getLineEndpoints(lineB);
    var travel = Math.sqrt(mx * mx + my * my) + (Math.abs(lineA.w) * lineA.length + Math.abs(lineB.w) * lineB.length) / 2 * dt;
    if (!linesMayTouch(eA[0], eA[1], eB[0], eB[1], travel)) return null;
    var sA = lineSweep(lineA, dt), sB = lineSweep(lineB, dt);
    var touching = lineLineContacts(lineA, lineB, dt, sA, sB);
    // Two already, or crossed: nothing further this step.
    if (touching && (touching.length > 1 || touching[0].penetration > LINE_THICKNESS)) return touching;
    var hit = lineLineFirstTouch(sA, lineA.length, sB, lineB.length);
    if (!hit) return touching;
    var swept = lineLineSweptContacts(lineA, sA, lineB, sB, hit, dt, !!touching);
    if (!touching) return swept;
    // A later touch closing slowly waits for the next step; a fast one goes alone at its own instant
    // unless the one already touching is closing fast too.
    if (!closesFast(swept[0], lineA, lineB)) return touching;
    return closesFast(touching[0], lineA, lineB) ? touching.concat(swept) : swept;
  }

  // ---- Portal outline: two big arcs and two tip circles, tangent where they meet. a is a tip's
  // reach (half-length + half-thickness), b the half-thickness; the arcs' radius R follows.
  var PORTAL_TIP_RADIUS = 5;
  function portalOval(length) {
    var b = PORTAL_THICKNESS / 2, r = PORTAL_TIP_RADIUS, a = length / 2 + b;
    var R = ((a - r) * (a - r) + b * b - r * r) / (2 * (b - r));
    return { a: a, b: b, r: r, R: R, cy: R - b, ax: a - r };
  }

  // Feature circles: 0 the back arc, 1 the front arc, 2 the left tip, 3 the right tip.
  function portalFeatureCircle(o, kind) {
    if (kind === 0) return { kind: 0, cx: 0, cy: -o.cy, radius: o.R };
    if (kind === 1) return { kind: 1, cx: 0, cy: o.cy, radius: o.R };
    if (kind === 2) return { kind: 2, cx: -o.ax, cy: 0, radius: o.r };
    return { kind: 3, cx: o.ax, cy: 0, radius: o.r };
  }

  // The feature owning a local point (x along the portal, y toward its back): a tip past the
  // junction rays, else the arc on the point's side. d is the signed distance to the outline.
  function portalFeature(o, px, py) {
    var f;
    if (Math.abs(px) * o.cy > o.ax * (Math.abs(py) + o.cy)) f = portalFeatureCircle(o, px < 0 ? 2 : 3);
    else f = portalFeatureCircle(o, py < 0 ? 1 : 0);
    var dx = px - f.cx, dy = py - f.cy;
    f.dist = Math.sqrt(dx * dx + dy * dy);
    f.d = f.dist - f.radius;
    return f;
  }

  // The portal's frame: x along it, y toward its back.
  function portalFrame(ph) {
    var cs = Math.cos(ph.angle), sn = Math.sin(ph.angle);
    return {
      toLocal: function (wx, wy) { return { x: wx * cs + wy * sn, y: wy * cs - wx * sn }; },
      toWorld: function (lx, ly) { return { x: lx * cs - ly * sn, y: lx * sn + ly * cs }; },
    };
  }

  // Portal = A (its oval, carried along at its velocity), circle = B. Swept in the portal's
  // frame: the earliest sweep onto a feature circle whose hit point that feature owns.
  function collidePortalCircle(ph, circle, dt) {
    var o = portalOval(ph.length), fr = portalFrame(ph);
    var p0 = fr.toLocal(circle.x - ph.x, circle.y - ph.y);
    var v = fr.toLocal(circle.vx - ph.vx, circle.vy - ph.vy);
    var tHit = 0;
    if (portalFeature(o, p0.x, p0.y).d >= circle.radius) {
      var best = -1;
      for (var kind = 0; kind < 4; kind++) {
        var fc = portalFeatureCircle(o, kind);
        var t = sweepPointSphere(p0.x, p0.y, v.x, v.y, fc.cx, fc.cy, fc.radius + circle.radius, dt);
        if (t < 0 || (best >= 0 && t >= best)) continue;
        if (portalFeature(o, p0.x + v.x * t, p0.y + v.y * t).kind === kind) best = t;
      }
      if (best < 0) return null;
      tHit = best;
    }
    var px = p0.x + v.x * tHit, py = p0.y + v.y * tHit;
    var f = portalFeature(o, px, py);
    var nx = f.dist > 1e-9 ? (px - f.cx) / f.dist : 0, ny = f.dist > 1e-9 ? (py - f.cy) / f.dist : 1;
    var n = fr.toWorld(nx, ny), s = fr.toWorld(f.cx + nx * f.radius, f.cy + ny * f.radius);
    return [{
      normal: { x: n.x, y: n.y },
      point: { x: ph.x + s.x + ph.vx * tHit, y: ph.y + s.y + ph.vy * tHit },
      rA: { x: s.x, y: s.y },
      rB: { x: -n.x * circle.radius, y: -n.y * circle.radius },
      penetration: Math.max(f.radius + circle.radius - f.dist, 0),
      tHit: tHit,
    }];
  }

  var PORTAL_LINE_STEPS = 2;

  // Portal = A (its oval), line = B (its capsule). The segment's nearest point to the oval is an
  // endpoint or the foot of a feature circle's center, when that feature owns the foot. One contact: touching,
  // or that point reaching the oval within the step, at that instant.
  function collidePortalLine(ph, line, dt) {
    var o = portalOval(ph.length), fr = portalFrame(ph);
    var ends = getLineEndpoints(line);
    var e0 = fr.toLocal(ends[0].x - ph.x, ends[0].y - ph.y), e1 = fr.toLocal(ends[1].x - ph.x, ends[1].y - ph.y);
    var bestQ = null, bestF = null;
    function consider(q, f) { if (!bestF || f.d < bestF.d) { bestQ = q; bestF = f; } }
    consider(e0, portalFeature(o, e0.x, e0.y));
    consider(e1, portalFeature(o, e1.x, e1.y));
    for (var kind = 0; kind < 4; kind++) {
      var fc = portalFeatureCircle(o, kind);
      var q = closestPointOnSegment(e0, e1, { x: fc.cx, y: fc.cy });
      var f = portalFeature(o, q.x, q.y);
      if (f.kind === kind) consider(q, f);
    }
    var half = LINE_THICKNESS / 2, tHit = 0, m;
    var nx = bestF.dist > 1e-9 ? (bestQ.x - bestF.cx) / bestF.dist : 0, ny = bestF.dist > 1e-9 ? (bestQ.y - bestF.cy) / bestF.dist : 1;
    if (bestF.d >= half) {
      var qw = fr.toWorld(bestQ.x, bestQ.y), rx = ph.x + qw.x - line.x, ry = ph.y + qw.y - line.y;
      var v = fr.toLocal(line.vx - line.w * ry - ph.vx + ph.w * qw.y, line.vy + line.w * rx - ph.vy - ph.w * qw.x);
      // Newton steps on that point's gap as it moves, from below since the oval is convex; a near miss
      // ends them moving away or past the step, with no contact.
      var q = bestQ, f = bestF;
      for (var it = 0; it < PORTAL_LINE_STEPS && f.d - half > POSITION_SLOP; it++) {
        var along = -(v.x * (q.x - f.cx) + v.y * (q.y - f.cy));
        if (!(along > 0)) return null;
        tHit += (f.d - half) * f.dist / along;
        if (!(tHit < dt)) return null;
        q = { x: bestQ.x + v.x * tHit, y: bestQ.y + v.y * tHit };
        f = portalFeature(o, q.x, q.y);
      }
      if (f.d - half > POSITION_SLOP) return null;
      nx = (q.x - f.cx) / f.dist; ny = (q.y - f.cy) / f.dist;
      m = fr.toWorld(f.cx + nx * f.radius, f.cy + ny * f.radius);
    } else {
      // Midway between the two surfaces, as collideLineLine puts it.
      m = fr.toWorld((bestF.cx + nx * bestF.radius + bestQ.x - nx * half) / 2, (bestF.cy + ny * bestF.radius + bestQ.y - ny * half) / 2);
    }
    var n = fr.toWorld(nx, ny);
    var px = ph.x + m.x + ph.vx * tHit, py = ph.y + m.y + ph.vy * tHit;
    return [{
      normal: { x: n.x, y: n.y },
      point: { x: px, y: py },
      rA: { x: m.x, y: m.y },
      rB: { x: px - line.x - line.vx * tHit, y: py - line.y - line.vy * tHit },
      penetration: Math.max(half - bestF.d, 0),
      tHit: tHit,
    }];
  }

  // Computed as (B, A): flip the normal and swap rA/rB back to the caller's order.
  function flipContacts(cs) {
    if (cs) for (var i = 0; i < cs.length; i++) {
      cs[i].normal.x *= -1; cs[i].normal.y *= -1;
      var tmp = cs[i].rA; cs[i].rA = cs[i].rB; cs[i].rB = tmp;
    }
    return cs;
  }

  // A and B are PROBE bodies (velocity advanced by this step's gravity: see step()); tHit in [0, dt].
  // A portal meets a circle or a line as its oval; two portals meet as capsules.
  function collidePair(A, B, dt) {
    var aRound = A.type === "circle", bRound = B.type === "circle";
    var aPort = A.type === "portal", bPort = B.type === "portal";
    if (aRound && bRound) return collideCircleCircle(A, B, dt);
    if (aPort && bRound) return collidePortalCircle(A, B, dt);
    if (bPort && aRound) return flipContacts(collidePortalCircle(B, A, dt));
    if (!aRound && bRound) return collideLineCircle(A, B, dt);
    if (aRound) return flipContacts(collideLineCircle(B, A, dt));
    if (aPort && !bPort) return collidePortalLine(A, B, dt);
    if (bPort && !aPort) return flipContacts(collidePortalLine(B, A, dt));
    return collideLineLine(A, B, dt);
  }

  // ---- Impulse solver ----

  function applyImpulse(body, ix, iy, r) {
    if (body.isAnchored) return;
    body.vx += ix * body.invMass;
    body.vy += iy * body.invMass;
    body.w += body.invInertia * (r.x * iy - r.y * ix);
  }

  function velocityAt(body, r) {
    return { x: body.vx - body.w * r.y, y: body.vy + body.w * r.x };
  }

  function solveContactVelocity(contact, bodyA, bodyB) {
    var n = contact.normal;
    // Lever arms from the contact instant, not (point - center): centers are mid-step.
    var rA = contact.rA, rB = contact.rB;

    var vA = velocityAt(bodyA, rA), vB = velocityAt(bodyB, rB);
    var rv = { x: vB.x - vA.x, y: vB.y - vA.y };
    var velAlongNormal = dot(rv, n);
    if (velAlongNormal > 0) return;

    var raCrossN = rA.x * n.y - rA.y * n.x;
    var rbCrossN = rB.x * n.y - rB.y * n.x;
    var invMassSum = bodyA.invMass + bodyB.invMass +
      raCrossN * raCrossN * bodyA.invInertia + rbCrossN * rbCrossN * bodyB.invInertia;
    if (invMassSum <= 0) return;

    // Smoothed restitution ramp: no cliff at rest, and a grazing hit stays continuous with a miss.
    var e = smoothstep(0.5 * RESTITUTION_THRESHOLD, RESTITUTION_THRESHOLD, -velAlongNormal);
    var j = -(1 + e) * velAlongNormal / invMassSum;
    applyImpulse(bodyA, -n.x * j, -n.y * j, rA);
    applyImpulse(bodyB, n.x * j, n.y * j, rB);
    // Frictionless. No position fixup here: step()'s two-leg integration handles the sub-step.
  }

  // The 2x2 effective mass of a line pair's two contacts, with g0, g1 their lever arms across the normal
  // on A and B; not ok when they act as one, which solves c0 alone.
  function pairMatrix(c0, c1, g0, g1, bodyA, bodyB) {
    var mSum = bodyA.invMass + bodyB.invMass, iA = bodyA.invInertia, iB = bodyB.invInertia;
    var k00 = mSum + g0[0] * g0[0] * iA + g0[1] * g0[1] * iB, k11 = mSum + g1[0] * g1[0] * iA + g1[1] * g1[1] * iB;
    var k01 = mSum * dot(c0.normal, c1.normal) + g0[0] * g1[0] * iA + g0[1] * g1[1] * iB;
    var det = k00 * k11 - k01 * k01;
    return { ok: k00 > 0 && k11 > 0 && det > 1e-9 * k00 * k11, k00: k00, k01: k01, k11: k11, det: det, g0: g0, g1: g1 };
  }
  function leverArms(c) {
    return [c.rA.x * c.normal.y - c.rA.y * c.normal.x, c.rB.x * c.normal.y - c.rB.y * c.normal.x];
  }

  // Before the velocity passes: the pair's matrix, and each contact's restitution off the speed ramp at the
  // rate it closes then.
  function contactPairMatrix(c0, c1, bodyA, bodyB) {
    var k = pairMatrix(c0, c1, leverArms(c0), leverArms(c1), bodyA, bodyB);
    function ramp(c) {
      var vA = velocityAt(bodyA, c.rA), vB = velocityAt(bodyB, c.rB);
      return smoothstep(0.5 * RESTITUTION_THRESHOLD, RESTITUTION_THRESHOLD, -((vB.x - vA.x) * c.normal.x + (vB.y - vA.y) * c.normal.y));
    }
    k.e0 = ramp(c0); k.e1 = ramp(c1);
    return k;
  }

  // Impulses j0, j1 >= 0 that bring each contact's closing rate to at least its target (a 2x2 LCP), or null.
  function pairImpulses(k, b0, b1) {
    var j0 = (k.k11 * b0 - k.k01 * b1) / k.det, j1 = (k.k00 * b1 - k.k01 * b0) / k.det;
    if (j0 >= 0 && j1 >= 0) return [j0, j1];
    j0 = b0 / k.k00;
    if (j0 > 0 && k.k01 * j0 >= b1) return [j0, 0];
    j1 = b1 / k.k11;
    if (j1 > 0 && k.k01 * j1 >= b0) return [0, j1];
    return null;
  }

  function applyPairImpulse(c0, c1, k, j, bodyA, bodyB) {
    var ix = c0.normal.x * j[0] + c1.normal.x * j[1], iy = c0.normal.y * j[0] + c1.normal.y * j[1];
    if (!bodyA.isAnchored) {
      bodyA.vx -= ix * bodyA.invMass; bodyA.vy -= iy * bodyA.invMass;
      bodyA.w -= bodyA.invInertia * (k.g0[0] * j[0] + k.g1[0] * j[1]);
    }
    if (!bodyB.isAnchored) {
      bodyB.vx += ix * bodyB.invMass; bodyB.vy += iy * bodyB.invMass;
      bodyB.w += bodyB.invInertia * (k.g0[1] * j[0] + k.g1[1] * j[1]);
    }
  }

  // A line pair's two contacts at once, so equal ends get equal impulses. A contact still gap away
  // (negative penetration) may close that far over a step, less as it bounces.
  function solveContactPairVelocity(c0, c1, k, bodyA, bodyB, dt) {
    if (!k.ok) { solveContactVelocity(c0, bodyA, bodyB); return; }
    function closing(c) {
      var vA = velocityAt(bodyA, c.rA), vB = velocityAt(bodyB, c.rB);
      return (vB.x - vA.x) * c.normal.x + (vB.y - vA.y) * c.normal.y;
    }
    function target(c, v, e) {
      return -e * v - (c.penetration < 0 ? (1 - e) * -c.penetration / dt : 0);
    }
    var v0 = closing(c0), v1 = closing(c1), b0 = target(c0, v0, k.e0) - v0, b1 = target(c1, v1, k.e1) - v1;
    if (b0 <= 0 && b1 <= 0) return;
    var j = pairImpulses(k, b0, b1);
    if (j) applyPairImpulse(c0, c1, k, j, bodyA, bodyB);
  }

  // A contact at one line's end and not the other's turns that line in the push and only moves the other,
  // unless it is fixed: a support under an off-center load then stays level. At an end, the lever arm
  // across the normal is all but the half-length.
  var LINE_END_SHARE = 0.99;
  function pushArms(c, bodyA, bodyB) {
    var g = leverArms(c);
    var endA = Math.abs(g[0]) >= LINE_END_SHARE * bodyA.length / 2, endB = Math.abs(g[1]) >= LINE_END_SHARE * bodyB.length / 2;
    if (endA && !endB && !bodyA.isAnchored) g[1] = 0;
    else if (endB && !endA && !bodyB.isAnchored) g[0] = 0;
    return g;
  }

  // Their push-out for one position pass, solved together so it turns the bodies too: a deeper end lifts more.
  // Returns each body's move and turn, or null.
  function contactPairPush(c0, c1, k, bodyA, bodyB) {
    if (!k.ok) {
      // solveContactPosition's push for c0 alone.
      var mSum = bodyA.invMass + bodyB.invMass, cor = mSum > 0 ? Math.max(c0.penetration - POSITION_SLOP, 0) / mSum * POSITION_PERCENT : 0;
      return { ax: -c0.normal.x * cor * bodyA.invMass, ay: -c0.normal.y * cor * bodyA.invMass, aw: 0, bx: c0.normal.x * cor * bodyB.invMass, by: c0.normal.y * cor * bodyB.invMass, bw: 0 };
    }
    var b0 = POSITION_PERCENT * (c0.penetration - POSITION_SLOP), b1 = POSITION_PERCENT * (c1.penetration - POSITION_SLOP);
    if (b0 <= 0 && b1 <= 0) return null;
    k = pairMatrix(c0, c1, pushArms(c0, bodyA, bodyB), pushArms(c1, bodyA, bodyB), bodyA, bodyB);
    var j = k.ok ? pairImpulses(k, b0, b1) : null;
    if (!j) return null;
    var x = c0.normal.x * j[0] + c1.normal.x * j[1], y = c0.normal.y * j[0] + c1.normal.y * j[1];
    return {
      ax: -x * bodyA.invMass, ay: -y * bodyA.invMass, aw: -bodyA.invInertia * (k.g0[0] * j[0] + k.g1[0] * j[1]),
      bx: x * bodyB.invMass, by: y * bodyB.invMass, bw: bodyB.invInertia * (k.g0[1] * j[0] + k.g1[1] * j[1]),
    };
  }

  function solveContactPosition(contact, bodyA, bodyB) {
    var invMassSum = bodyA.invMass + bodyB.invMass;
    if (invMassSum <= 0) return;
    var correction = Math.max(contact.penetration - POSITION_SLOP, 0) / invMassSum * POSITION_PERCENT;
    var n = contact.normal;
    if (!bodyA.isAnchored) { bodyA.x -= n.x * correction * bodyA.invMass; bodyA.y -= n.y * correction * bodyA.invMass; }
    if (!bodyB.isAnchored) { bodyB.x += n.x * correction * bodyB.invMass; bodyB.y += n.y * correction * bodyB.invMass; }
  }

  function hingeBodyA(hinge, bodies) {
    return hinge.bodyA === null ? WORLD_BODY : bodies[hinge.bodyA];
  }

  // Hinged bodies touch at the joint by design; colliding them there fights the joint solver.
  function hingeConnects(hinges, i, j) {
    for (var h = 0; h < hinges.length; h++) {
      var hinge = hinges[h];
      if ((hinge.bodyA === i && hinge.bodyB === j) || (hinge.bodyA === j && hinge.bodyB === i)) return true;
    }
    return false;
  }

  function solve2x2(bodyA, bodyB, rA, rB, rhsX, rhsY) {
    var mA = bodyA.invMass, mB = bodyB.invMass, iA = bodyA.invInertia, iB = bodyB.invInertia;
    // Positive definite whenever either body has mass; an epsilon on det fails for heavy bodies.
    if (mA + mB + iA + iB <= 0) return { x: 0, y: 0 };
    var k11 = mA + mB + iA * rA.y * rA.y + iB * rB.y * rB.y;
    var k12 = -iA * rA.x * rA.y - iB * rB.x * rB.y;
    var k22 = mA + mB + iA * rA.x * rA.x + iB * rB.x * rB.x;
    var det = k11 * k22 - k12 * k12;
    var invDet = 1 / det;
    return {
      x: invDet * (k22 * rhsX - k12 * rhsY),
      y: invDet * (k11 * rhsY - k12 * rhsX),
    };
  }

  function solveHingeVelocity(hinge, bodies) {
    var bodyA = hingeBodyA(hinge, bodies);
    var bodyB = bodies[hinge.bodyB];
    var rA = rotateVec(hinge.localAnchorA, bodyA.angle);
    var rB = rotateVec(hinge.localAnchorB, bodyB.angle);
    var vA = velocityAt(bodyA, rA), vB = velocityAt(bodyB, rB);
    var cdot = { x: vB.x - vA.x, y: vB.y - vA.y };
    var impulse = solve2x2(bodyA, bodyB, rA, rB, -cdot.x, -cdot.y);
    applyImpulse(bodyA, -impulse.x, -impulse.y, rA);
    applyImpulse(bodyB, impulse.x, impulse.y, rB);
  }

  function solveHingePosition(hinge, bodies) {
    var bodyA = hingeBodyA(hinge, bodies);
    var bodyB = bodies[hinge.bodyB];
    var rA = rotateVec(hinge.localAnchorA, bodyA.angle);
    var rB = rotateVec(hinge.localAnchorB, bodyB.angle);
    var worldA = { x: bodyA.x + rA.x, y: bodyA.y + rA.y };
    var worldB = { x: bodyB.x + rB.x, y: bodyB.y + rB.y };
    var c = { x: worldB.x - worldA.x, y: worldB.y - worldA.y };
    var impulse = solve2x2(bodyA, bodyB, rA, rB, -c.x, -c.y);
    if (!bodyA.isAnchored) {
      bodyA.x -= impulse.x * bodyA.invMass;
      bodyA.y -= impulse.y * bodyA.invMass;
      bodyA.angle -= bodyA.invInertia * (rA.x * impulse.y - rA.y * impulse.x);
    }
    if (!bodyB.isAnchored) {
      bodyB.x += impulse.x * bodyB.invMass;
      bodyB.y += impulse.y * bodyB.invMass;
      bodyB.angle += bodyB.invInertia * (rB.x * impulse.y - rB.y * impulse.x);
    }
  }

  function getHingeWorldPoint(hinge, bodies) {
    var bodyB = bodies[hinge.bodyB];
    var rB = rotateVec(hinge.localAnchorB, bodyB.angle);
    return { x: bodyB.x + rB.x, y: bodyB.y + rB.y };
  }

  // ---- Hinge impulses (RATTLE) ----
  function hingeShakeIterations(hingeCount) { return hingeCount === 1 ? 2 : 3; }
  // A substep's leg turns little, so two passes close its joints.
  var HINGE_SUBSTEP_ITERATIONS = 2;
  // Past a radian per move the predicted arms are meaningless and the Jacobian can lose its sign.
  var HINGE_SHAKE_SPIN_LIMIT = 1;
  // A hit splits a chain's step in two. A part shorter than this share of the step closes its joints' gaps as if
  // it were this long, so a hit at either end of a step divides by nothing small.
  var HINGE_SPLIT_FLOOR = 1 / 16;
  function rotateBy(v, sn, cs) { return { x: v.x * cs - v.y * sn, y: v.x * sn + v.y * cs }; }

  // The hinges with a side that can move, each side a fixed point or a free body with its sign and local anchor,
  // and the free bodies they move; null with none.
  function hingeSides(scene) {
    var bodies = scene.bodies, sides = [], moved = [], hinges = [];
    scene.hinges.forEach(function (hinge) {
      function side(idx, local, sign) {
        if (idx === null) return { fixed: local };
        var b = bodies[idx];
        if (b.isAnchored) { var r = rotateVec(local, b.angle); return { fixed: { x: b.x + r.x, y: b.y + r.y } }; }
        return { body: idx, sign: sign, local: local };
      }
      var pair = [side(hinge.bodyA, hinge.localAnchorA, -1), side(hinge.bodyB, hinge.localAnchorB, 1)];
      if (pair[0].fixed && pair[1].fixed) return;
      sides.push(pair);
      hinges.push(hinge);
      pair.forEach(function (sd) { if (!sd.fixed && moved.indexOf(sd.body) === -1) moved.push(sd.body); });
    });
    return sides.length ? { sides: sides, moved: moved, hinges: hinges } : null;
  }

  // `hinged` by chain: the bodies its hinges join, each chain with its own sides, bodies and hinges.
  function hingeChains(hinged) {
    var root = [], chains = [];
    function find(m) { return root[m] === m ? m : (root[m] = find(root[m])); }
    hinged.moved.forEach(function (m) { root[m] = m; });
    hinged.sides.forEach(function (pair) { if (!pair[0].fixed && !pair[1].fixed) root[find(pair[0].body)] = find(pair[1].body); });
    hinged.sides.forEach(function (pair, k) {
      var r = find((pair[0].fixed ? pair[1] : pair[0]).body);
      var chain = chains.filter(function (c) { return c.root === r; })[0];
      if (!chain) chains.push(chain = { root: r, sides: [], moved: [], hinges: [] });
      chain.sides.push(pair);
      chain.hinges.push(hinged.hinges[k]);
      pair.forEach(function (sd) { if (!sd.fixed && chain.moved.indexOf(sd.body) === -1) chain.moved.push(sd.body); });
    });
    return chains;
  }

  // The hinged bodies Adaptive Substeps take: all of them, outside Planet Mode, with no spring on any.
  function hingeSubsteps(scene) {
    var hinged = scene.mutualGravity ? null : hingeSides(scene);
    if (!hinged) return null;
    var sprung = sceneSprings(scene).some(function (sp) { return hinged.moved.indexOf(sp.bodyA) !== -1 || hinged.moved.indexOf(sp.bodyB) !== -1; });
    return sprung ? null : hinged;
  }

  // Each side's arm with its body at the angle whose sine and cosine are sn[body], cs[body]; null for a fixed side.
  function hingeArms(sides, sn, cs) {
    return sides.map(function (pair) {
      return pair.map(function (sd) { return sd.fixed ? null : rotateBy(sd.local, sn[sd.body], cs[sd.body]); });
    });
  }

  // Every hinge's impulse at once, rhs in and impulses out. Hinge k's impulse, through its arm r0, moves hinge h's
  // gap through its arm rn on each body they share: a dense 2H x 2H system, eliminated without pivoting in the
  // order the GLSL unrolls. `lin` scales what an impulse adds to a body's velocity, its spin not.
  function solveHinges(sides, bodies, rn, r0, rhs, lin) {
    var H = sides.length, N = 2 * H, J = new Array(N * N), h, k, i, j;
    for (i = 0; i < N * N; i++) J[i] = 0;
    for (h = 0; h < H; h++) {
      for (k = 0; k < H; k++) {
        for (var ph = 0; ph < 2; ph++) {
          var sh = sides[h][ph];
          if (sh.fixed) continue;
          for (var pk = 0; pk < 2; pk++) {
            var sk = sides[k][pk];
            if (sk.fixed || sk.body !== sh.body) continue;
            var b = bodies[sh.body], sg = sh.sign * sk.sign, n = rn[h][ph], o = r0[k][pk];
            J[(2 * h) * N + 2 * k] += sg * (b.invMass * lin + b.invInertia * n.y * o.y);
            J[(2 * h) * N + 2 * k + 1] += sg * (-b.invInertia * n.y * o.x);
            J[(2 * h + 1) * N + 2 * k] += sg * (-b.invInertia * n.x * o.y);
            J[(2 * h + 1) * N + 2 * k + 1] += sg * (b.invMass * lin + b.invInertia * n.x * o.x);
          }
        }
      }
    }
    for (i = 0; i < N; i++) {
      for (j = i + 1; j < N; j++) {
        var f = J[j * N + i] / J[i * N + i];
        for (k = i + 1; k < N; k++) J[j * N + k] -= f * J[i * N + k];
        rhs[j] -= f * rhs[i];
      }
    }
    for (i = N - 1; i >= 0; i--) {
      var sum = rhs[i];
      for (j = i + 1; j < N; j++) sum -= J[i * N + j] * rhs[j];
      rhs[i] = sum / J[i * N + i];
    }
    return rhs;
  }

  // Adds to dv ({x, y, w} per moved body) what the impulses P, through the arms r0, give each body.
  function gatherHingeImpulses(sides, bodies, r0, P, dv, lin) {
    sides.forEach(function (pair, h) {
      var Px = P[2 * h], Py = P[2 * h + 1];
      pair.forEach(function (sd, k) {
        if (sd.fixed) return;
        var b = bodies[sd.body], d = dv[sd.body], o = r0[h][k];
        d.x += sd.sign * Px * b.invMass * lin; d.y += sd.sign * Py * b.invMass * lin;
        d.w += sd.sign * b.invInertia * (o.x * Py - o.y * Px);
      });
    });
  }

  function addHingeImpulses(hinged, dv, v, w) {
    hinged.moved.forEach(function (m) {
      v[m] = { x: v[m].x + dv[m].x, y: v[m].y + dv[m].y };
      w[m] += dv[m].w;
    });
  }

  // RATTLE's position half. One impulse per hinge, through the arms at `poses`, sized so the two anchors meet
  // after the move x += (v + dv) h, angle += (w + dw) h. The gap is nonlinear in the impulse (the arms turn), so
  // Newton on every hinge at once. Returns {x, y, w} per moved body, or null when one turns too far in h.
  // A substep's leg passes `trig`, each body's sine and cosine at `poses`, and gets them back for the end pose.
  // `over`, when given, is the time the gap is closed over in place of h: longer closes a share of it.
  // Must agree with generateStepOnceGLSL's shake block.
  function hingeImpulses(hinged, bodies, poses, v, w, h, trig, lin, over) {
    var sides = hinged.sides, moved = hinged.moved, dv = [], sn = [], cs = [], last = [], i, it;
    for (i = 0; i < moved.length; i++) if (Math.abs(w[moved[i]]) * Math.abs(h) > HINGE_SHAKE_SPIN_LIMIT) return null;
    moved.forEach(function (m) {
      dv[m] = { x: 0, y: 0, w: 0 };
      sn[m] = trig ? trig.sn[m] : Math.sin(poses[m].angle);
      cs[m] = trig ? trig.cs[m] : Math.cos(poses[m].angle);
    });
    var r0 = hingeArms(sides, sn, cs), xE = [], yE = [], sE = [], cE = [], div = over === undefined ? h : over;
    var iterations = trig ? HINGE_SUBSTEP_ITERATIONS : hingeShakeIterations(sides.length);
    for (it = 0; it < iterations; it++) {
      moved.forEach(function (m) {
        last[m] = dv[m].w;
        var aE = poses[m].angle + (w[m] + dv[m].w) * h;
        sE[m] = Math.sin(aE); cE[m] = Math.cos(aE);
        xE[m] = poses[m].x + (v[m].x + dv[m].x) * h;
        yE[m] = poses[m].y + (v[m].y + dv[m].y) * h;
      });
      var rE = hingeArms(sides, sE, cE), rhs = [];
      sides.forEach(function (pair, hi) {
        var ends = pair.map(function (sd, k) { return sd.fixed || { x: xE[sd.body] + rE[hi][k].x, y: yE[sd.body] + rE[hi][k].y }; });
        rhs.push(-(ends[1].x - ends[0].x) / div, -(ends[1].y - ends[0].y) / div);
      });
      gatherHingeImpulses(sides, bodies, r0, solveHinges(sides, bodies, rE, r0, rhs, lin), dv, lin);
    }
    // The last pass's sine and cosine, turned on by the little its impulse added.
    if (trig) moved.forEach(function (m) {
      var d = (dv[m].w - last[m]) * h, d2 = d * d, s = d * (1 - d2 / 6), c = 1 - d2 / 2 + d2 * d2 / 24;
      trig.sn[m] = sE[m] * c + cE[m] * s;
      trig.cs[m] = cE[m] * c - sE[m] * s;
    });
    return dv;
  }

  // RATTLE's velocity half: the impulses that leave each hinge's two anchors moving together, through the arms
  // at the pose whose sines and cosines are in `trig`.
  function hingeVelocityImpulses(hinged, bodies, trig, v, w, lin) {
    var sides = hinged.sides, dv = [], rhs = [];
    hinged.moved.forEach(function (m) { dv[m] = { x: 0, y: 0, w: 0 }; });
    var r = hingeArms(sides, trig.sn, trig.cs);
    sides.forEach(function (pair, h) {
      var at = pair.map(function (sd, k) {
        return sd.fixed ? { x: 0, y: 0 } : { x: v[sd.body].x - w[sd.body] * r[h][k].y, y: v[sd.body].y + w[sd.body] * r[h][k].x };
      });
      rhs.push(-(at[1].x - at[0].x), -(at[1].y - at[0].y));
    });
    gatherHingeImpulses(sides, bodies, r, solveHinges(sides, bodies, r, r, rhs, lin), dv, lin);
    return dv;
  }

  // What a hinge impulse adds to the spin its body moves at this step: after substeps, the turn they made.
  function hingeTurn(sh) { return !sh ? 0 : sh.turn === undefined ? sh.w : sh.turn; }

  // The plain step's hinge impulses, at its start pose for its whole move, with dv already in vFull. null when
  // the scene has nothing to move or a hinged body turns too fast this step (the projection then closes the joints).
  function shakeHinges(scene, bodies, vFull, alpha, swing, dt) {
    var hinged = hingeSides(scene);
    if (!hinged) return null;
    var w0 = [];
    hinged.moved.forEach(function (m) { w0[m] = springSpin(bodies[m].w, alpha[m], swing[m], dt); });
    var dv = hingeImpulses(hinged, bodies, bodies, vFull, w0, dt, null, 1);
    if (dv) hinged.moved.forEach(function (m) { vFull[m] = { x: vFull[m].x + dv[m].x, y: vFull[m].y + dv[m].y }; });
    return dv;
  }

  // A pair the GPU would sweep: not both anchored, not hinge-joined. Decides the velocity pass count.
  function hasCollidablePairs(scene) {
    if (!collisionsEnabled(scene)) return false;
    var bodies = scene.bodies;
    for (var i = 0; i < bodies.length; i++) {
      for (var j = i + 1; j < bodies.length; j++) {
        if (bodies[i].isAnchored && bodies[j].isAnchored) continue;
        if (!hingeConnects(scene.hinges, i, j)) return true;
      }
    }
    return false;
  }

  // A scene built in a w x h screen area gets a frame of that shape whose short side is this long.
  var FRAME_SHORT_SIDE = 1080;
  function frameFor(w, h) {
    var aspect = w / h;
    return aspect >= 1
      ? { frameWidth: Math.round(FRAME_SHORT_SIDE * aspect), frameHeight: FRAME_SHORT_SIDE }
      : { frameWidth: FRAME_SHORT_SIDE, frameHeight: Math.round(FRAME_SHORT_SIDE / aspect) };
  }

  // ---- Edge modes (all share frameWidth/frameHeight):
  //   "sticky"   run ends at an edge (engine still wraps; PhysicsHingeGeometry.findWrapStopStep)
  //   "wrap"     Pac-Man: leaving one edge reappears at the opposite
  //   "infinite" no edges at all
  var EDGE_MODES = ["sticky", "wrap", "infinite"];
  var DEFAULT_EDGE_MODE = "sticky";

  function edgeModeOf(scene) {
    return EDGE_MODES.indexOf(scene.edgeMode) === -1 ? DEFAULT_EDGE_MODE : scene.edgeMode;
  }
  function wrapsAtEdges(scene) {
    return edgeModeOf(scene) !== "infinite" && !!(scene.frameWidth && scene.frameHeight);
  }

  // Opt-OUT: absent means enabled. The engine has no opinion about mutualGravity here.
  function collisionsEnabled(scene) {
    return scene.collisionsEnabled !== false;
  }

  // Squashes a frame-relative position (frame = 0..1) into (0, 1) for Infinite Space.
  var OUTPUT_SIGMOID_STEEPNESS = 5;
  function frameSigmoid(v) {
    return 1 / (1 + Math.exp(-OUTPUT_SIGMOID_STEEPNESS * (v - 0.5)));
  }

  // Outputs whose runs pile up at one end of the range: that end gets one color, fading to black over
  // the last OUTPUT_FADE_SPAN of the scale. The color scale runs purple (0) to red (1); counts pile up at 0.
  // Cumulative Rotation piles up at no turn, mid scale, and Center Y under Pac-Man Warp at the free fall's
  // end: black there, fading over OUTPUT_MID_FADE_SPAN each way.
  var OUTPUT_FADE_SPAN = 0.05;
  var OUTPUT_MID_FADE_SPAN = 0.025;
  var OUTPUT_COMMON_END_RED = false;
  // Must agree with PhysicsGPU.FIXED_DT.
  var OUTPUT_FALL_DT = 1 / 60;
  // { flip: draw 1 - t, fadeAt: the drawn t that fades to black, or -1 for none, fadeSpan: how far from it,
  // fadeWraps: measure the short way round }. steps: how far the runs have gone, all of simulationSteps if left out.
  function outputColorEnds(scene, steps) {
    var prop = scene.output && scene.output.property;
    if (prop === "totalRotation") return { flip: false, fadeAt: 0.5, fadeSpan: OUTPUT_MID_FADE_SPAN };
    var atZero = prop === "bounces" || prop === "warps";
    var edge = edgeModeOf(scene);
    if (prop === "y" && !scene.mutualGravity && edge === "wrap") {
      var fall = commonFallTs(scene);
      if (!fall) return { flip: false, fadeAt: -1, fadeSpan: OUTPUT_FADE_SPAN };
      var n = steps === undefined ? fall.length - 1 : clampNum(Math.round(steps), 0, fall.length - 1);
      return { flip: false, fadeAt: fall[n], fadeSpan: OUTPUT_MID_FADE_SPAN, fadeWraps: true };
    }
    var piles = atZero || prop === "lifespan" || prop === "distance" ||
      (prop === "y" && !scene.mutualGravity && (edge === "sticky" || edge === "infinite"));
    if (!piles) return { flip: false, fadeAt: -1, fadeSpan: OUTPUT_FADE_SPAN };
    return { flip: atZero === OUTPUT_COMMON_END_RED, fadeAt: OUTPUT_COMMON_END_RED ? 1 : 0, fadeSpan: OUTPUT_FADE_SPAN };
  }

  // Brightness at drawn t: 0 at fadeAt, 1 from fadeSpan away.
  function outputColorFade(ends, t) {
    if (ends.fadeAt < 0) return 1;
    var d = Math.abs(t - ends.fadeAt);
    if (ends.fadeWraps) d = Math.min(d, 1 - d);
    return Math.min(1, d / ends.fadeSpan);
  }

  // Runs whose Output body touches nothing all fall alike, so they share one t after each step.
  // t after 0..simulationSteps steps, or null when the Output body is held or its start is an Input.
  var fallCache = { key: null, ts: null };
  function commonFallTs(scene) {
    var out = scene.output, i = out.body, body = scene.bodies[i], h = scene.frameHeight;
    if (!body || body.isAnchored || isPairOutput(out) || !(h > 0)) return null;
    var held = scene.hinges.concat(sceneSprings(scene)).some(function (j) { return j.bodyA === i || j.bodyB === i; });
    var swept = [scene.xInput, scene.yInput].some(function (m) {
      return m && m.body === i && (m.property === "y" || m.property === "vx" || m.property === "vy");
    });
    if (held || swept) return null;
    var steps = Math.max(0, Math.round(scene.simulationSteps) || 0);
    var key = [body.y, body.vx, body.vy, frictionOf(scene), h, steps].join(" ");
    if (fallCache.key === key) return fallCache.ts;
    var sim = cloneScene(scene);
    sim.bodies = [sim.bodies[i]];
    sim.hinges = [];
    sim.springs = [];
    sim.output = sim.xInput = sim.yInput = null;
    delete sim.basins;
    var ts = [];
    for (var k = 0; k <= steps; k++) {
      if (k) step(sim, OUTPUT_FALL_DT);
      ts.push((sim.bodies[0].y % h + h) % h / h);
    }
    fallCache = { key: key, ts: ts };
    return ts;
  }

  function wrapCoord(v, span) {
    if (v > span) return v - span;
    if (v < 0) return v + span;
    return v;
  }

  // Moves a spring group or hinge assembly, with the background pins its members hang from, or a hinge tears.
  function translateSpringGroup(scene, group, dx, dy) {
    var isMember = {};
    group.members.forEach(function (m) {
      isMember[m] = true;
      scene.bodies[m].x += dx;
      scene.bodies[m].y += dy;
    });
    scene.hinges.forEach(function (h) {
      if (h.bodyA === null && isMember[h.bodyB]) h.localAnchorA = { x: h.localAnchorA.x + dx, y: h.localAnchorA.y + dy };
    });
  }

  // ---- Two-body Outputs { body, bodyB, property }: x/y/angle become the pair's mean; adds "distance".
  function outputBodyIndices(output) {
    if (!output || typeof output.body !== "number") return [];
    var indices = [output.body];
    if (typeof output.bodyB === "number" && output.bodyB !== output.body) indices.push(output.bodyB);
    return indices;
  }

  function isPairOutput(output) { return outputBodyIndices(output).length === 2; }

  // null when downstream can evaluate this mapping, else a readable reason.
  function outputMappingError(output, bodyCount) {
    if (!output) return "no Output mapping";
    function badIndex(i) {
      return bodyCount !== undefined && !(i >= 0 && i < bodyCount);
    }
    if (output.property === "lifespan") {
      if (output.body !== null && output.body !== undefined) return "Scene Lifespan reads no body, but body " + output.body + " is set";
      if (output.bodyB !== null && output.bodyB !== undefined) return "Scene Lifespan reads no body, but a second body is set";
      return null;
    }
    if (typeof output.body !== "number") {
      return 'Output property "' + output.property + '" reads a body, but none is set';
    }
    if (badIndex(output.body)) return "output.body index out of range";
    var hasB = output.bodyB !== null && output.bodyB !== undefined;
    if (hasB && typeof output.bodyB !== "number") return "output.bodyB must be a body index or null";
    if (hasB && badIndex(output.bodyB)) return "output.bodyB index out of range";
    if (output.property === "distance" && !isPairOutput(output)) {
      return "Distance Apart reads two bodies, but only one is set";
    }
    if (output.property === "bounces" && isPairOutput(output)) {
      return "Bounce Count reads one body, but a second is set";
    }
    if (output.property === "totalRotation" && isPairOutput(output)) {
      return "Cumulative Rotation reads one body, but a second is set";
    }
    if (output.property === "warps" && isPairOutput(output)) {
      return "Portal Warp Count reads one body, but a second is set";
    }
    if (output.property === "basin" && isPairOutput(output)) {
      return "Closest Basin reads one body, but a second is set";
    }
    return null;
  }

  // ---- Closest Basin: scene.basins [{ x, y, color }] are fixed points; the Output is the index of the nearest.
  var MAX_BASINS = 10;
  function sceneBasins(scene) {
    return Array.isArray(scene.basins) ? scene.basins : [];
  }
  // Squared distances, the short way round under Pac-Man Warp; ties go to the lower index. -1 with no basins.
  // fractal-grid.js repeats this in GLSL.
  function closestBasin(scene, x, y) {
    var basins = sceneBasins(scene), best = -1, bestD = Infinity;
    var w = scene.frameWidth, h = scene.frameHeight, wrap = edgeModeOf(scene) === "wrap" && w > 0 && h > 0;
    for (var i = 0; i < basins.length; i++) {
      var dx = x - basins[i].x, dy = y - basins[i].y;
      if (wrap) { dx -= w * Math.floor(dx / w + 0.5); dy -= h * Math.floor(dy / h + 0.5); }
      var d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  // Short way round on a wrapped frame, so a distance Output doesn't jump at an edge crossing.
  function shortestSeparation(scene, dx, dy) {
    if (!wrapsAtEdges(scene)) return { x: dx, y: dy };
    var w = scene.frameWidth, h = scene.frameHeight;
    return { x: dx - w * Math.round(dx / w), y: dy - h * Math.round(dy / h) };
  }

  // Largest distance value: the antipode on a torus; with no edges the diagonal, frameSigmoid's scale.
  function outputDistanceMax(scene) {
    var w = scene.frameWidth || 0, h = scene.frameHeight || 0;
    var f = wrapsAtEdges(scene) ? 0.5 : 1;
    return Math.sqrt(w * f * w * f + h * f * h * f) || 1;
  }

  // The one JS definition of the Output value; the grid shader's GLSL matches it term for term.
  function computeOutputValue(scene, output) {
    var indices = outputBodyIndices(output);
    if (!indices.length) return 0;
    var bodies = scene.bodies;
    if (output.property === "distance") {
      if (indices.length < 2) return 0;
      var a = bodies[indices[0]], b = bodies[indices[1]];
      var d = shortestSeparation(scene, b.x - a.x, b.y - a.y);
      return Math.sqrt(d.x * d.x + d.y * d.y);
    }
    // Run tallies start from nothing.
    if (output.property === "bounces" || output.property === "warps" || output.property === "totalRotation") return 0;
    if (output.property === "basin") {
      return Math.max(0, closestBasin(scene, bodies[indices[0]].x, bodies[indices[0]].y));
    }
    var sum = 0;
    for (var i = 0; i < indices.length; i++) sum += bodies[indices[i]][output.property];
    return sum / indices.length;
  }

  // A chain leader whose center was in front of a portal's center line at the step's start and
  // behind it at the end, crossing within its reach, leaves through the other one. The crossing point
  // scales with the length ratio; the rest of the step's travel past it is kept as is, and velocities
  // turn with the portals, so the exit continues the entry. The share of the step past the crossing
  // is then re-integrated on the exit side (outside forces from there, the chain's own turned with it),
  // or the exit's gravity would start up to a step late, by an amount that saws with the start.
  // A portal as it stood part-way through the step: pose, velocity and spin interpolated
  // between the step's start and end. An anchored one does not move.
  function portalStateAt(P, start, u, lambda) {
    if (P.isAnchored) return { x: P.x, y: P.y, angle: P.angle, vx: 0, vy: 0, w: 0 };
    return {
      x: start.x + (P.x - start.x) * lambda, y: start.y + (P.y - start.y) * lambda, angle: start.angle + (P.angle - start.angle) * lambda,
      vx: u.x + (P.vx - u.x) * lambda, vy: u.y + (P.vy - u.y) * lambda, w: start.w + (P.w - start.w) * lambda,
    };
  }
  // Its velocity at a point, from its own motion about its center.
  function frameVelocityAt(S, x, y) {
    return { x: S.vx - S.w * (y - S.y), y: S.vy + S.w * (x - S.x) };
  }

  function applyPortalTransports(scene, portals, groupOf, startPose, u, acc, dt, maxSpeed, friction, warpFlags) {
    var bodies = scene.bodies;
    for (var i = 0; i < bodies.length; i++) {
      var g = groupOf[i];
      if (g.leader !== i || g.tethered) continue;
      for (var k = 0; k < 2; k++) {
        var P = bodies[portals[k]], Q = bodies[portals[1 - k]], O = bodies[i];
        var startP = startPose[portals[k]], startO = startPose[i];
        var a0 = portalAxes(startP.angle), a1 = portalAxes(P.angle);
        var dx0 = startO.x - startP.x, dy0 = startO.y - startP.y, dx1 = O.x - P.x, dy1 = O.y - P.y;
        var f0 = dx0 * a0.nx + dy0 * a0.ny, f1 = dx1 * a1.nx + dy1 * a1.ny;
        if (!(f0 >= 0 && f1 < 0)) continue;
        var lambda = f0 / (f0 - f1);
        var s0 = dx0 * a0.tx + dy0 * a0.ty, s1 = dx1 * a1.tx + dy1 * a1.ty;
        var sCross = s0 + (s1 - s0) * lambda;
        // Anywhere the body could have touched the front: the capsule's reach plus the body's own.
        if (Math.abs(sCross) > P.length / 2 + PORTAL_THICKNESS / 2 + halfExtent(O)) continue;
        var tStar = lambda * dt, tau = dt - tStar;
        // Both portals as they stood at the crossing instant.
        var Ps = portalStateAt(P, startP, u[portals[k]], lambda), Qs = portalStateAt(Q, startPose[portals[1 - k]], u[portals[1 - k]], lambda);
        var ap = portalAxes(Ps.angle), aq = portalAxes(Qs.angle);
        // The crossing point on the exit side, and the turn taking P's inward normal onto Q's outward one.
        var crossX = Qs.x - sCross * Q.length / P.length * aq.tx, crossY = Qs.y - sCross * Q.length / P.length * aq.ty;
        var cs = -(aq.tx * ap.tx + aq.ty * ap.ty), sn = -(ap.tx * aq.ty - ap.ty * aq.tx);
        var phi = Qs.angle - Ps.angle + Math.PI;
        var leadStarX = startO.x + (O.x - startO.x) * lambda, leadStarY = startO.y + (O.y - startO.y) * lambda;
        g.members.forEach(function (m) {
          var b = bodies[m], s = startPose[m], a = acc[m];
          // Where this member was at the crossing instant, and where that lands on the exit side.
          var starX = s.x + (b.x - s.x) * lambda, starY = s.y + (b.y - s.y) * lambda;
          var rx = starX - leadStarX, ry = starY - leadStarY;
          var exitStarX = crossX + rx * cs - ry * sn, exitStarY = crossY + rx * sn + ry * cs;
          var extIn = outsideAcceleration(scene, m, g.members, s.x, s.y, startPose);
          var extOut = outsideAcceleration(scene, m, g.members, exitStarX, exitStarY, startPose);
          var inX = a.x - extIn.x, inY = a.y - extIn.y;
          var outX = inX * cs - inY * sn + extOut.x, outY = inX * sn + inY * cs + extOut.y;
          // Velocity and spin are kept relative to the portals' own motion at the member's spot.
          var fin = frameVelocityAt(Ps, starX, starY), fout = frameVelocityAt(Qs, exitStarX, exitStarY);
          // Two legs split at the crossing, turned there or not: their difference is what the step's
          // whole-step velocity got wrong.
          var pre = advanceVelocity(u[m].x, u[m].y, tStar, a.x, a.y, maxSpeed, friction);
          var preX = pre.x - fin.x, preY = pre.y - fin.y;
          var turned = advanceVelocity(preX * cs - preY * sn + fout.x, preX * sn + preY * cs + fout.y, tau, outX, outY, maxSpeed, friction);
          var straight = advanceVelocity(pre.x, pre.y, tau, a.x, a.y, maxSpeed, friction);
          var strX = straight.x - fin.x, strY = straight.y - fin.y;
          var dvx = turned.x - (strX * cs - strY * sn + fout.x), dvy = turned.y - (strX * sn + strY * cs + fout.y);
          var ox = b.x - leadStarX, oy = b.y - leadStarY, vx = b.vx - fin.x, vy = b.vy - fin.y;
          b.vx = vx * cs - vy * sn + fout.x + dvx;
          b.vy = vx * sn + vy * cs + fout.y + dvy;
          // The step's travel past the crossing, solver shoves included, carried into the exit's frame.
          b.x = crossX + ox * cs - oy * sn + (fout.x - (fin.x * cs - fin.y * sn) + dvx) * tau;
          b.y = crossY + ox * sn + oy * cs + (fout.y - (fin.x * sn + fin.y * cs) + dvy) * tau;
          var spin = Qs.w - Ps.w;
          b.w += spin;
          b.angle += phi + spin * tau;
          if (warpFlags) warpFlags[m] = true;
        });
        break;
      }
    }
  }

  function step(scene, dt, opts) {
    opts = opts || {};
    // One 2x2 solve is exact for a lone hinge, so a scene with nothing else to solve takes one pass.
    var velIter = opts.velocityIterations || (scene.hinges.length === 1 && !hasCollidablePairs(scene) ? 1 : VELOCITY_ITERATIONS);
    var posIter = opts.positionIterations || POSITION_ITERATIONS;
    var bodies = scene.bodies;
    var i, j;

    // Fixed for the whole step; both legs and the detection sweep must agree on them.
    var maxSpeed = MAX_SPEED, friction = frictionRate(scene);
    var acc = computeAccelerations(scene);
    // Springs add angular acceleration (alpha) and the swing tally; all zeros without springs.
    var alpha = new Array(bodies.length).fill(0), swing = new Array(bodies.length).fill(0);
    for (i = 0; i < bodies.length; i++) if (acc[i].w) alpha[i] = acc[i].w;
    var pullOnly = scene.mutualGravity && sceneSprings(scene).length ? acc.map(function (a) { return { x: a.x, y: a.y }; }) : null;
    if (sceneSprings(scene).length) addSpringAccelerations(scene, acc, alpha, swing, dt);
    var springPart = pullOnly && acc.map(function (a, k) { return { x: a.x - pullOnly[k].x, y: a.y - pullOnly[k].y }; });

    // u: entering velocity. vFull: whole-step velocity, used for BOTH detection and leg 1.
    var u = new Array(bodies.length), vFull = new Array(bodies.length);
    for (i = 0; i < bodies.length; i++) {
      if (bodies[i].isAnchored) continue;
      u[i] = { x: bodies[i].vx, y: bodies[i].vy };
      vFull[i] = advanceVelocity(u[i].x, u[i].y, dt, acc[i].x, acc[i].y, maxSpeed, friction);
    }
    var substepsOn = adaptiveSubstepsOn(scene), substeps = substepsOn ? adaptiveSubstepCount(scene, dt) : 1;
    var hinged = substepsOn ? hingeSubsteps(scene) : null, vPlain = vFull.slice();
    var shake = substeps > 1 || hinged ? adaptiveSubsteps(scene, substeps, acc, u, vFull, dt, maxSpeed, friction, hinged) : null;
    var substepped = !!shake;
    if (!shake && scene.hinges.length) shake = shakeHinges(scene, bodies, vFull, alpha, swing, dt);

    // Probes move and turn as leg 1 will: at vFull, and at the whole step's spin with any hinge impulse.
    var probes = new Array(bodies.length);
    for (i = 0; i < bodies.length; i++) {
      if (bodies[i].isAnchored) { probes[i] = bodies[i]; continue; }
      var spin = springSpin(bodies[i].w, alpha[i], swing[i], dt) + hingeTurn(shake && shake[i]);
      probes[i] = Object.assign({}, bodies[i], { vx: vFull[i].x, vy: vFull[i].y, w: spin });
    }

    // Portals: with both placed, a chain leader's center may pass the front of one and leave
    // through the other at the end of the step; its contacts on that front are dropped.
    var portals = portalPair(bodies);
    var passGroup = portals ? portalGroups(scene) : null;
    var startPose = portals ? bodies.map(function (b) { return { x: b.x, y: b.y, angle: b.angle, w: b.w }; }) : null;
    function onPortalFront(c) {
      var pi = bodies[c.a].type === "portal" ? c.a : (bodies[c.b].type === "portal" ? c.b : -1);
      if (pi === -1) return false;
      var oi = pi === c.a ? c.b : c.a;
      if (passGroup[oi].leader !== oi || passGroup[oi].tethered) return false;
      var r = pi === c.a ? c.rA : c.rB, axes = portalAxes(startPose[pi].angle);
      return r.x * axes.nx + r.y * axes.ny > 0;
    }

    // Contacts. Empty with collisions off; every consumer handles "no contacts".
    var contacts = [];
    if (collisionsEnabled(scene)) {
      for (i = 0; i < bodies.length; i++) {
        for (j = i + 1; j < bodies.length; j++) {
          var A = bodies[i], B = bodies[j];
          if (A.isAnchored && B.isAnchored) continue;
          if (hingeConnects(scene.hinges, i, j)) continue;
          var cs = collidePair(probes[i], probes[j], dt);
          if (cs) for (var k = 0; k < cs.length; k++) { cs[k].a = i; cs[k].b = j; contacts.push(cs[k]); }
        }
      }
    }
    if (portals && contacts.length) contacts = contacts.filter(function (c) { return !onPortalFront(c); });

    // Earliest contact instant per body; dt when none (leg 1 is the whole step, leg 2 a no-op).
    // Under Mutual Gravity a step moves on the parabola x0 + v0 t + a0 t^2 / 2, which sits a0 t (t - dt) / 2 off
    // the chord; one Newton step along the contact normal puts the hit on it.
    var bounces = scene.mutualGravity && contacts.length > 0;
    function bendAt(k, t) {
      return bodies[k].isAnchored ? { x: 0, y: 0 } : { x: acc[k].x * t * (t - dt) / 2, y: acc[k].y * t * (t - dt) / 2 };
    }
    var bodyTHit = new Array(bodies.length).fill(dt);
    for (i = 0; i < contacts.length; i++) {
      var c = contacts[i], tc = c.tHit;
      if (bounces && tc > 0) {
        var ba = bendAt(c.a, tc), bb = bendAt(c.b, tc);
        var va = bodies[c.a].isAnchored ? { x: 0, y: 0 } : vFull[c.a], vb = bodies[c.b].isAnchored ? { x: 0, y: 0 } : vFull[c.b];
        var closing = (vb.x - va.x) * c.normal.x + (vb.y - va.y) * c.normal.y;
        var off = (bb.x - ba.x) * c.normal.x + (bb.y - ba.y) * c.normal.y;
        if (closing < 0) tc = Math.min(dt, Math.max(0, tc - off / closing));
      }
      if (tc < bodyTHit[c.a]) bodyTHit[c.a] = tc;
      if (tc < bodyTHit[c.b]) bodyTHit[c.b] = tc;
    }
    // Outside Planet Mode a hinged chain stops as one, at its earliest hit. Without substeps the first part takes
    // its share of the step's hinge impulse; with them the hit is read off their path, a cubic through its two ends.
    var hitChains = [], onPath = [], kicked = [], splitFloor = dt * HINGE_SPLIT_FLOOR;
    if (shake && contacts.length && !scene.mutualGravity && (substepped || !hinged)) {
      hingeChains(hingeSides(scene)).forEach(function (chain) {
        var t = dt;
        chain.moved.forEach(function (m) { t = Math.min(t, bodyTHit[m]); });
        if (t >= dt) return;
        chain.moved.forEach(function (m) { bodyTHit[m] = t; });
        chain.t = t;
        hitChains.push(chain);
        if (!substepped) {
          var share = t / dt;
          chain.moved.forEach(function (m) {
            var sh = shake[m];
            shake[m] = { x: sh.x * share, y: sh.y * share, w: sh.w * share };
            vFull[m] = { x: vPlain[m].x + shake[m].x, y: vPlain[m].y + shake[m].y };
            // In the velocity the impulse takes the friction of the half step the kick runs past the hit.
            kicked[m] = advanceVelocity(shake[m].x, shake[m].y, dt / 2, 0, 0, Infinity, friction);
          });
          return;
        }
        chain.rateOut = substepRate(scene, dt, chain);
        var s = t / dt, f0 = s * (1 - s) * (1 - s) * dt, f1 = -s * s * (1 - s) * dt, g0 = 1 - 4 * s + 3 * s * s, g1 = 3 * s * s - 2 * s;
        chain.moved.forEach(function (m) {
          var r = shake[m], c = vFull[m], wa = r.w0, wb = r.w1, wc = bodies[m].w + r.turn;
          onPath[m] = {
            x: f0 * (r.v0.x - c.x) + f1 * (r.v1.x - c.x), y: f0 * (r.v0.y - c.y) + f1 * (r.v1.y - c.y),
            angle: f0 * (wa - wc) + f1 * (wb - wc),
            vx: c.x + g0 * (r.v0.x - c.x) + g1 * (r.v1.x - c.x), vy: c.y + g0 * (r.v0.y - c.y) + g1 * (r.v1.y - c.y),
            w: wc + g0 * (wa - wc) + g1 * (wb - wc),
          };
        });
      });
    }
    var apartStart = bounces ? bodies.map(function (bi) {
      return bodies.map(function (bj) { return bi === bj || !shapesTouch(bi, poseOf(bi), bj, poseOf(bj)); });
    }) : null;
    if (apartStart) apartStart.angles = bodies.map(function (b) { return b.angle; });

    // Opt-in per-body "touching this step" (Bounce Count's source; twin of the GPU's g_contactN).
    var contactFlags = opts.contactFlags;
    if (contactFlags) {
      for (i = 0; i < bodies.length; i++) contactFlags[i] = false;
      for (i = 0; i < contacts.length; i++) {
        contactFlags[contacts[i].a] = true;
        contactFlags[contacts[i].b] = true;
      }
    }
    // Opt-in per-body edge wrap this step: 1 along x, 2 along y (the trajectory's wrapX/wrapY).
    var wrapFlags = opts.wrapFlags;
    if (wrapFlags) for (i = 0; i < bodies.length; i++) wrapFlags[i] = 0;
    // Opt-in per-body "went through a portal this step" (the trajectory's warped).
    var warpFlags = opts.warpFlags;
    if (warpFlags) for (i = 0; i < bodies.length; i++) warpFlags[i] = false;
    // Opt-in raw pair list for runTrajectory's per-pair contacts. Refilled in place.
    var contactsOut = opts.contactsOut;
    if (contactsOut) {
      contactsOut.length = 0;
      for (i = 0; i < contacts.length; i++) contactsOut.push({ a: contacts[i].a, b: contacts[i].b });
    }

    // Leg 1: move at vFull for tHit (matching detection). A hit body's kick runs to tHit plus half a step
    // and leg 2 takes the rest: the stored velocity trails the position by that much.
    var bodyTKick = new Array(bodies.length), spinStart = bodies.map(function (b) { return b.w; });
    for (i = 0; i < bodies.length; i++) {
      var b1 = bodies[i];
      if (b1.isAnchored) continue;
      var th = bodyTHit[i];
      bodyTKick[i] = th < dt ? th + dt / 2 : dt;
      b1.x += vFull[i].x * th; b1.y += vFull[i].y * th;
      if (bounces && th < dt) { var bd = bendAt(i, th); b1.x += bd.x; b1.y += bd.y; }
      // Angular twin: turn at the whole step's spin, keep only the torque acted by tHit. A hinge impulse
      // (already in vFull) joins the spin and the velocity here.
      var sh = shake && shake[i], dw = sh ? sh.w : 0;
      b1.angle += (springSpin(b1.w, alpha[i], swing[i], dt) + hingeTurn(sh)) * th;
      b1.w = springSpin(b1.w, alpha[i], swing[i], th) + dw;
      var vPre = advanceVelocity(u[i].x, u[i].y, bodyTKick[i], acc[i].x, acc[i].y, maxSpeed, friction);
      var dv1 = kicked[i] || sh;
      b1.vx = vPre.x + (dv1 ? dv1.x : 0); b1.vy = vPre.y + (dv1 ? dv1.y : 0);
      var op = onPath[i];
      if (op) { b1.x += op.x; b1.y += op.y; b1.angle += op.angle; b1.vx = op.vx; b1.vy = op.vy; b1.w = op.w; }
    }
    // A bounce's kick in, once every body stands at its leg-1 pose: from the step's start velocity on the pull
    // there and at the contact, linear between.
    // Pulls within the step take each segment's axis from the step's start.
    var hitPoses = bounces ? bodies.map(function (b, k) { return { x: b.x, y: b.y, angle: apartStart.angles[k] }; }) : null, contactPull = [];
    for (i = 0; bounces && i < bodies.length; i++) {
      var bh = bodies[i], tHit = bodyTHit[i];
      if (bh.isAnchored || tHit >= dt) continue;
      var v0 = advanceVelocity(u[i].x, u[i].y, dt / 2, acc[i].x, acc[i].y, maxSpeed, friction);
      var ac = contactPull[i] = bouncePull(scene, i, bh.x, bh.y, hitPoses, apartStart, springPart);
      var vIn = advanceVelocity(v0.x, v0.y, tHit, (acc[i].x + ac.x) / 2, (acc[i].y + ac.y) / 2, maxSpeed, friction);
      var shb = shake && shake[i];
      bh.vx = vIn.x + (shb ? shb.x : 0); bh.vy = vIn.y + (shb ? shb.y : 0);
      // The twist the same way: from the step's start and at the contact, linear between.
      bh.w = springSpin(spinStart[i], alpha[i] + (ac.w - acc[i].w) / 2, swing[i], tHit) + (shb ? shb.w : 0);
    }

    // A hit chain enters the solve with its velocities agreeing at its hinges, so the bounce is the same whichever
    // step the hit falls in. Without substeps the impulses take the half step of friction the kick ran past the hit.
    var rub = friction > 0 && !substepped ? advanceVelocity(1, 0, dt / 2, 0, 0, Infinity, friction).x : 1;
    hitChains.forEach(function (chain) {
      // One pass is exact for a lone hinge.
      if (chain.hinges.length === 1 && rub === 1) { solveHingeVelocity(chain.hinges[0], bodies); return; }
      var trig = { sn: [], cs: [] }, v = [], w = [];
      chain.moved.forEach(function (m) {
        var b = bodies[m];
        trig.sn[m] = Math.sin(b.angle); trig.cs[m] = Math.cos(b.angle); v[m] = { x: b.vx, y: b.vy }; w[m] = b.w;
      });
      projectHinged(chain, bodies, trig, v, w, rub);
      chain.moved.forEach(function (m) { bodies[m].vx = v[m].x; bodies[m].vy = v[m].y; bodies[m].w = w[m]; });
    });

    // A pair's two contacts solve together (contactPairMatrix); pairs[i] is set on the first of them.
    var pairs = new Array(contacts.length);
    for (i = 0; i + 1 < contacts.length; i++) {
      var c0 = contacts[i], c1 = contacts[i + 1];
      if (c1.a !== c0.a || c1.b !== c0.b) continue;
      pairs[i++] = { k: contactPairMatrix(c0, c1, bodies[c0.a], bodies[c0.b]), push: null };
    }

    var iter;
    for (iter = 0; iter < velIter; iter++) {
      for (i = 0; i < scene.hinges.length; i++) solveHingeVelocity(scene.hinges[i], bodies);
      for (i = 0; i < contacts.length; i++) {
        var cv = contacts[i];
        if (pairs[i]) {
          solveContactPairVelocity(cv, contacts[i + 1], pairs[i].k, bodies[cv.a], bodies[cv.b], dt);
          i++;
        } else {
          solveContactVelocity(cv, bodies[cv.a], bodies[cv.b]);
        }
      }
    }

    // A bounce's way out: every hit body moves on its contact pull first, so the end pulls are taken between end poses.
    for (i = 0; bounces && i < bodies.length; i++) {
      var be = bodies[i], tOut = dt - bodyTHit[i];
      if (!contactPull[i]) continue;
      be.x += (be.vx + contactPull[i].x * tOut / 2) * tOut; be.y += (be.vy + contactPull[i].y * tOut / 2) * tOut;
    }
    var endPoses = bounces ? bodies.map(function (b, k) { return { x: b.x, y: b.y, angle: apartStart.angles[k] }; }) : null;

    // A hit chain's second part: one more hinge impulse for its length, or substeps over it from the count its
    // spins now ask for. A chain turning too fast for either takes the plain leg below.
    var closed = [];
    hitChains.forEach(function (chain) {
      var rest = dt - chain.t, over = Math.max(rest, splitFloor), poses = [], v = [], w = [];
      if (substepped) {
        var trig = { sn: [], cs: [] }, rate = chain.rateOut;
        chain.moved.forEach(function (m) {
          var b = bodies[m];
          poses[m] = poseOf(b); v[m] = { x: b.vx, y: b.vy }; w[m] = b.w;
          trig.sn[m] = Math.sin(b.angle); trig.cs[m] = Math.cos(b.angle);
        });
        chain.sides.forEach(function (pair) { pair.forEach(function (sd) { if (!sd.fixed) rate = Math.max(rate, hingedSubstepRate(bodies, sd)); }); });
        // At most half the slider's count, so a step with a hit costs no more than one and a half without.
        var count = Math.min(substepCount(scene, dt, rate), Math.ceil(substepsOf(scene) / 2));
        if (!hingedSubstepRun(chain, bodies, count, rest, over, poses, v, w, trig, acc, maxSpeed, friction)) return;
        chain.moved.forEach(function (m) { v[m] = hingedKick(v[m], -dt / 2, acc[m], Infinity, friction, true); });
        projectHinged(chain, bodies, trig, v, w, friction > 0 ? 1 / (1 - friction * dt / 2) : 1);
        chain.moved.forEach(function (m) {
          var b = bodies[m];
          b.x = poses[m].x; b.y = poses[m].y; b.angle = poses[m].angle; b.vx = v[m].x; b.vy = v[m].y; b.w = w[m];
          closed[m] = true;
        });
      } else {
        chain.moved.forEach(function (m) {
          var b = bodies[m];
          v[m] = advanceVelocity(b.vx, b.vy, dt - bodyTKick[m], acc[m].x, acc[m].y, maxSpeed, friction);
          w[m] = springSpin(b.w, alpha[m], swing[m], rest);
        });
        var l2 = hingeImpulses(chain, bodies, bodies, v, w, rest, null, 1, over);
        if (!l2) return;
        chain.moved.forEach(function (m) {
          var b = bodies[m];
          b.vx = v[m].x + l2[m].x; b.vy = v[m].y + l2[m].y; b.w = w[m] + l2[m].w;
          b.x += b.vx * rest; b.y += b.vy * rest; b.angle += b.w * rest;
          closed[m] = true;
        });
      }
      chain.closed = true;
    });

    // Leg 2: the rest of the step, and of the kick, on the POST-impulse velocity; identity if no contact.
    for (i = 0; i < bodies.length; i++) {
      var b2 = bodies[i];
      if (b2.isAnchored || closed[i]) continue;
      var tRest = dt - bodyTHit[i];
      if (contactPull[i]) {
        // The velocity from the contact on the pull there and at the end, linear between, stored half a step
        // behind as every other step leaves it.
        var acb = contactPull[i];
        var a1 = bouncePull(scene, i, b2.x, b2.y, endPoses, apartStart, springPart);
        var v1 = advanceVelocity(b2.vx, b2.vy, tRest, (acb.x + a1.x) / 2, (acb.y + a1.y) / 2, maxSpeed, friction);
        var vs = advanceVelocity(v1.x, v1.y, -dt / 2, a1.x, a1.y, maxSpeed, friction);
        b2.vx = vs.x; b2.vy = vs.y;
        b2.w = springSpin(b2.w, alpha[i] + (acb.w + a1.w) / 2 - acc[i].w, swing[i], tRest);
        b2.angle += b2.w * tRest;
        continue;
      }
      var vPost = advanceVelocity(b2.vx, b2.vy, dt - bodyTKick[i], acc[i].x, acc[i].y, maxSpeed, friction);
      b2.vx = vPost.x; b2.vy = vPost.y;
      b2.w = springSpin(b2.w, alpha[i], swing[i], tRest);
      b2.x += vPost.x * tRest; b2.y += vPost.y * tRest; b2.angle += b2.w * tRest;
    }

    // A chain that closed its second part ends as a step with no hit does, its velocities agreeing at the hinges.
    // Without substeps the passes count for the share of the step the second part took.
    hitChains.forEach(function (chain) {
      if (!chain.closed) return;
      var was = substepped ? null : chain.moved.map(function (m) { return { vx: bodies[m].vx, vy: bodies[m].vy, w: bodies[m].w }; });
      for (iter = 0; iter < velIter; iter++) chain.hinges.forEach(function (hg) { solveHingeVelocity(hg, bodies); });
      if (!was) return;
      var part = (dt - chain.t) / dt;
      chain.moved.forEach(function (m, k) {
        var b = bodies[m], o = was[k];
        b.vx = o.vx + (b.vx - o.vx) * part; b.vy = o.vy + (b.vy - o.vy) * part; b.w = o.w + (b.w - o.w) * part;
      });
    });

    // The shake lands the joints closed; the projection is for steps a contact or the spin guard spoiled.
    var projectHinges = scene.hinges.length && (contacts.length > 0 || !shake);
    // A pair's turns land before the passes, whole, so the hinge passes see them.
    for (i = 0; i < contacts.length; i++) {
      if (!pairs[i]) continue;
      var pt = pairs[i].push = contactPairPush(contacts[i], contacts[i + 1], pairs[i].k, bodies[contacts[i].a], bodies[contacts[i].b]);
      if (!pt) continue;
      if (!bodies[contacts[i].a].isAnchored) bodies[contacts[i].a].angle += pt.aw * posIter;
      if (!bodies[contacts[i].b].isAnchored) bodies[contacts[i].b].angle += pt.bw * posIter;
    }
    for (iter = 0; iter < posIter; iter++) {
      if (projectHinges) for (i = 0; i < scene.hinges.length; i++) solveHingePosition(scene.hinges[i], bodies);
      for (i = 0; i < contacts.length; i++) {
        var cq = contacts[i], bA = bodies[cq.a], bB = bodies[cq.b];
        if (!pairs[i]) { solveContactPosition(cq, bA, bB); continue; }
        var pu = pairs[i++].push;
        if (!pu) continue;
        if (!bA.isAnchored) { bA.x += pu.ax; bA.y += pu.ay; }
        if (!bB.isAnchored) { bB.x += pu.bx; bB.y += pu.by; }
      }
    }

    if (portals) applyPortalTransports(scene, portals, passGroup, startPose, u, acc, dt, maxSpeed, friction, warpFlags);

    // Edge wrapping, last (matches the GLSL). A spring group, else a hinge assembly, wraps as one by its
    // leader's center, unless it is tethered or held.
    if (wrapsAtEdges(scene)) {
      var sprung = springGroups(scene), assemblies = hingeAssemblies(scene);
      for (i = 0; i < bodies.length; i++) {
        var group = sprung ? sprung.groupOf[i] : null;
        var wrapGroup = group || assemblies.groupOf[i];
        if (group ? group.tethered || group.leader !== i : wrapGroup.held || wrapGroup.leader !== i) continue;
        var dx = wrapCoord(bodies[i].x, scene.frameWidth) - bodies[i].x;
        var dy = wrapCoord(bodies[i].y, scene.frameHeight) - bodies[i].y;
        if (wrapFlags) wrapFlags[i] = (dx !== 0 ? 1 : 0) | (dy !== 0 ? 2 : 0);
        if (dx === 0 && dy === 0) continue;
        translateSpringGroup(scene, wrapGroup, dx, dy);
      }
    }
  }

  function deleteBody(scene, index) {
    scene.bodies.splice(index, 1);
    scene.hinges = scene.hinges.filter(function (h) {
      return h.bodyA !== index && h.bodyB !== index;
    }).map(function (h) {
      return {
        bodyA: h.bodyA === null ? null : (h.bodyA > index ? h.bodyA - 1 : h.bodyA),
        bodyB: h.bodyB > index ? h.bodyB - 1 : h.bodyB,
        localAnchorA: h.localAnchorA,
        localAnchorB: h.localAnchorB,
      };
    });
    // A spring goes with either body it was tied to. (No field stays no field.)
    if (scene.springs) scene.springs = scene.springs.filter(function (s) {
      return s.bodyA !== index && s.bodyB !== index;
    }).map(function (s) {
      var copy = cloneSpring(s);
      if (copy.bodyA !== null && copy.bodyA > index) copy.bodyA -= 1;
      if (copy.bodyB > index) copy.bodyB -= 1;
      return copy;
    });
  }

  function cloneSpring(s) {
    return {
      bodyA: s.bodyA,
      bodyB: s.bodyB,
      localAnchorA: { x: s.localAnchorA.x, y: s.localAnchorA.y },
      localAnchorB: { x: s.localAnchorB.x, y: s.localAnchorB.y },
      stiffness: s.stiffness,
      restLength: s.restLength,
    };
  }

  function cloneScene(scene) {
    var copy = {
      // physics-ui.js clones the scene on Play and back on Reset: an omitted field is wiped by that.
      mutualGravity: !!scene.mutualGravity,
      collisionsEnabled: collisionsEnabled(scene),
      edgeMode: edgeModeOf(scene),
      friction: frictionOf(scene),
      simulationSteps: scene.simulationSteps,
      bodies: scene.bodies.map(function (b) {
        var copy = {};
        for (var key in b) if (Object.prototype.hasOwnProperty.call(b, key)) copy[key] = b[key];
        return copy;
      }),
      hinges: scene.hinges.map(function (h) {
        return {
          bodyA: h.bodyA,
          bodyB: h.bodyB,
          localAnchorA: { x: h.localAnchorA.x, y: h.localAnchorA.y },
          localAnchorB: { x: h.localAnchorB.x, y: h.localAnchorB.y },
        };
      }),
      springs: sceneSprings(scene).map(cloneSpring),
      xInput: scene.xInput ? { body: scene.xInput.body, property: scene.xInput.property } : null,
      yInput: scene.yInput ? { body: scene.yInput.body, property: scene.yInput.property } : null,
      invertYInput: !!scene.invertYInput,
      adaptiveSubsteps: substepsOf(scene),
      hookeSprings: !!scene.hookeSprings,
      output: scene.output ? { body: scene.output.body, bodyB: scene.output.bodyB === undefined ? null : scene.output.bodyB, property: scene.output.property } : null,
      frameWidth: scene.frameWidth,
      frameHeight: scene.frameHeight,
    };
    if (scene.basins) copy.basins = sceneBasins(scene).map(function (b) { return { x: b.x, y: b.y, color: b.color }; });
    return copy;
  }

  // runTrajectory: rows[i] is every body's {x, y, angle, wrapX, wrapY, warped, contacts} after i+1 steps, like
  // PhysicsGPU.runSceneOnGPU's: the wrap flags say the body crossed that frame edge in that step, warped that
  // it went through a portal, and contacts has bit j set when it touched body j in that step. Uses a private clone.
  function runTrajectory(scene, steps, dt) {
    var sim = cloneScene(scene);
    // A scene straight from JSON has no invMass/invInertia; stepping without them yields NaN.
    sim.bodies.forEach(computeMass);
    var rows = new Array(steps), flags = new Array(sim.bodies.length), warps = new Array(sim.bodies.length), contactsBuf = [];
    for (var i = 0; i < steps; i++) {
      step(sim, dt, { wrapFlags: flags, warpFlags: warps, contactsOut: contactsBuf });
      var row = sim.bodies.map(function (body, b) {
        return { x: body.x, y: body.y, angle: body.angle, wrapX: !!(flags[b] & 1), wrapY: !!(flags[b] & 2), warped: warps[b], contacts: 0 };
      });
      for (var k = 0; k < contactsBuf.length; k++) {
        row[contactsBuf[k].a].contacts |= 1 << contactsBuf[k].b;
        row[contactsBuf[k].b].contacts |= 1 << contactsBuf[k].a;
      }
      rows[i] = row;
    }
    return rows;
  }

  // counts[i] is the body's bounces by the end of step i+1 of a run's rows (runTrajectory's or the
  // GPU's); a bounce is the false->true edge of touching anything, not every step spent touching.
  function bounceCountsFromTrajectory(rows, bodyIndex) {
    var counts = new Array(rows.length);
    var count = 0, wasTouching = false;
    for (var i = 0; i < rows.length; i++) {
      var touching = rows[i][bodyIndex].contacts !== 0;
      if (touching && !wasTouching) count++;
      wasTouching = touching;
      counts[i] = count;
    }
    return counts;
  }

  function runBounceCounts(scene, bodyIndex, steps, dt) {
    return bounceCountsFromTrajectory(runTrajectory(scene, steps, dt), bodyIndex);
  }

  // counts[i] is how many times the body has gone through a portal by the end of step i+1.
  function warpCountsFromTrajectory(rows, bodyIndex) {
    var counts = new Array(rows.length), count = 0;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i][bodyIndex].warped) count++;
      counts[i] = count;
    }
    return counts;
  }

  // Steps (0-indexed) in which some body went through a portal: the warp sound's triggers.
  function warpEventsFromTrajectory(rows) {
    var events = [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].some(function (r) { return r.warped; })) events.push(i);
    }
    return events;
  }

  function wrapToPi(a) { return a - 2 * Math.PI * Math.floor(a / (2 * Math.PI) + 0.5); }

  // turns[i] is the body's rotation in radians from `scene` to the end of step i+1, less each warp's own
  // turn, which the rows give only at the step's end: the way through that leaves the smaller turn.
  function rotationsFromTrajectory(scene, rows, bodyIndex) {
    var portals = portalPair(scene.bodies);
    var turns = new Array(rows.length), total = 0, prev = scene.bodies[bodyIndex].angle;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i][bodyIndex], turn = r.angle - prev;
      if (r.warped && portals) {
        var p = rows[i][portals[0]].angle, q = rows[i][portals[1]].angle;
        var a = wrapToPi(turn - (q - p + Math.PI)), b = wrapToPi(turn - (p - q + Math.PI));
        turn = Math.abs(a) <= Math.abs(b) ? a : b;
      }
      total += turn;
      prev = r.angle;
      turns[i] = total;
    }
    return turns;
  }

  // Pairs overlapping geometrically (halfExtent sum), solver running or not; keys "i,j", i < j.
  // Shapes from scene.bodies, positions from `at` (scene.bodies or a trajectory row).
  function overlappingPairs(scene, at) {
    var bodies = scene.bodies, n = bodies.length, pairs = [];
    for (var i = 0; i < n; i++) {
      for (var j = i + 1; j < n; j++) {
        var a = bodies[i], b = bodies[j];
        if (a.isAnchored && b.isAnchored) continue;
        if (hingeConnects(scene.hinges, i, j)) continue;
        var dx = at[j].x - at[i].x, dy = at[j].y - at[i].y;
        var contact = halfExtent(a) + halfExtent(b);
        if (dx * dx + dy * dy <= contact * contact) pairs.push(i + "," + j);
      }
    }
    return pairs;
  }

  // Hinged pairs of two free lines (a double pendulum); the alignment event below is theirs.
  function hingedLinePairs(scene) {
    var pairs = [];
    for (var h = 0; h < scene.hinges.length; h++) {
      var hinge = scene.hinges[h];
      var a = scene.bodies[hinge.bodyA], b = scene.bodies[hinge.bodyB];
      if (!a || !b) continue; // hinge.bodyA can be null (pinned to a world point, not a body)
      if (a.type !== "line" || b.type !== "line") continue;
      if (a.isAnchored || b.isAnchored) continue;
      pairs.push({ hinge: hinge, i: hinge.bodyA, j: hinge.bodyB });
    }
    return pairs;
  }

  // `sign`: which side of ray 1 (hinge -> center A) ray 2 falls on; `dot` > 0: centers on one side.
  // A sign flip between steps is the event. `at`: positions and angles, as in overlappingPairs.
  function lineHingeCrossState(at, pair) {
    var hingePoint = getHingeWorldPoint(pair.hinge, at);
    var a = at[pair.i], b = at[pair.j];
    var v1x = a.x - hingePoint.x, v1y = a.y - hingePoint.y;
    var v2x = b.x - hingePoint.x, v2y = b.y - hingePoint.y;
    var cross = v1x * v2y - v1y * v2x;
    var dot = v1x * v2x + v1y * v2y;
    return { sign: cross > 0 ? 1 : (cross < 0 ? -1 : 0), dot: dot };
  }

  function hasBounceSounds(scene) {
    return !!scene.mutualGravity || collisionsEnabled(scene) || hingedLinePairs(scene).length > 0;
  }

  // Steps at which some pair STARTS touching: the bounce sound's event source, read off a run's rows
  // (runTrajectory's or the GPU's) that start from `scene`. Per-PAIR state ("a,b", a < b). Mutual
  // Gravity with collisions off has no contacts, so there overlap is geometric (overlappingPairs);
  // otherwise the rows' contacts. Hinged-line alignment also fires. One event a step.
  function bounceEventsFromTrajectory(scene, rows) {
    if (!hasBounceSounds(scene)) return [];
    var geometric = !!scene.mutualGravity && !collisionsEnabled(scene);
    var linePairs = hingedLinePairs(scene);
    var wasTouchingPairs = {};
    // Seed with pairs already overlapping, so pre-placed contact isn't a fresh bounce on step 0.
    var initialPairs = overlappingPairs(scene, scene.bodies);
    for (var q = 0; q < initialPairs.length; q++) wasTouchingPairs[initialPairs[q]] = true;
    var prevCrossSign = linePairs.map(function (lp) { return lineHingeCrossState(scene.bodies, lp).sign; });
    var events = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var nowTouchingPairs = {};
      var newEvent = false;
      if (geometric) {
        var pairs = overlappingPairs(scene, row);
        for (var p = 0; p < pairs.length; p++) {
          nowTouchingPairs[pairs[p]] = true;
          if (!wasTouchingPairs[pairs[p]]) newEvent = true;
        }
      } else {
        for (var a = 0; a < row.length; a++) {
          for (var b = a + 1; b < row.length; b++) {
            if (!(row[a].contacts & (1 << b))) continue;
            var key = a + "," + b;
            nowTouchingPairs[key] = true;
            if (!wasTouchingPairs[key]) newEvent = true;
          }
        }
      }
      for (var lp2 = 0; lp2 < linePairs.length; lp2++) {
        var state = lineHingeCrossState(row, linePairs[lp2]);
        // dot > 0: only the same-orientation alignment; the folded-apart flip isn't the sound's.
        if (state.sign !== 0 && prevCrossSign[lp2] !== 0 && state.sign !== prevCrossSign[lp2] && state.dot > 0) {
          newEvent = true;
        }
        if (state.sign !== 0) prevCrossSign[lp2] = state.sign;
      }
      if (newEvent) events.push(i);
      wasTouchingPairs = nowTouchingPairs;
    }
    return events;
  }

  function runBounceEvents(scene, steps, dt) {
    return hasBounceSounds(scene) ? bounceEventsFromTrajectory(scene, runTrajectory(scene, steps, dt)) : [];
  }

  global.PhysicsEngine = {
    DENSITY: DENSITY,
    LINE_LINEAR_DENSITY: LINE_LINEAR_DENSITY,
    // Exported so physics-gpu.js's GLSL bakes the same numbers.
    GRAVITY: GRAVITY,
    FRICTION_MAX: FRICTION_MAX,
    frictionOf: frictionOf,
    frictionRate: frictionRate,
    advanceVelocity: advanceVelocity,
    ANCHORED_GRAVITY_DENSITY: ANCHORED_GRAVITY_DENSITY,
    MUTUAL_GRAVITY_CONSTANT: MUTUAL_GRAVITY_CONSTANT,
    gravitationalMass: gravitationalMass,
    halfExtent: halfExtent,
    computeAccelerations: computeAccelerations,
    SUBSTEP_NOTCHES: SUBSTEP_NOTCHES,
    MAX_SUBSTEPS: MAX_SUBSTEPS,
    substepsOf: substepsOf,
    substepsApply: substepsApply,
    SUBSTEP_CONTACT_WINDOW: SUBSTEP_CONTACT_WINDOW,
    SPRING_SUBSTEP_FLOOR: SPRING_SUBSTEP_FLOOR,
    adaptiveSubstepsOn: adaptiveSubstepsOn,
    adaptiveSubstepCount: adaptiveSubstepCount,
    hingeSubsteps: hingeSubsteps,
    runBounceCounts: runBounceCounts,
    runBounceEvents: runBounceEvents,
    bounceCountsFromTrajectory: bounceCountsFromTrajectory,
    warpCountsFromTrajectory: warpCountsFromTrajectory,
    warpEventsFromTrajectory: warpEventsFromTrajectory,
    rotationsFromTrajectory: rotationsFromTrajectory,
    bounceEventsFromTrajectory: bounceEventsFromTrajectory,
    runTrajectory: runTrajectory,
    createCircle: createCircle,
    createLine: createLine,
    createPortal: createPortal,
    PORTAL_COLORS: PORTAL_COLORS,
    PORTAL_TIP_RADIUS: PORTAL_TIP_RADIUS,
    portalOval: portalOval,
    portalFeature: portalFeature,
    collidePair: collidePair,
    portalAxes: portalAxes,
    portalGroups: portalGroups,
    portalPair: portalPair,
    computeOutputValue: computeOutputValue,
    outputBodyIndices: outputBodyIndices,
    isPairOutput: isPairOutput,
    outputMappingError: outputMappingError,
    MAX_BASINS: MAX_BASINS,
    sceneBasins: sceneBasins,
    closestBasin: closestBasin,
    shortestSeparation: shortestSeparation,
    outputDistanceMax: outputDistanceMax,
    getLineEndpoints: getLineEndpoints,
    computeMass: computeMass,
    pointInBody: pointInBody,
    step: step,
    deleteBody: deleteBody,
    cloneScene: cloneScene,
    rotateVec: rotateVec,
    worldToLocal: worldToLocal,
    getHingeWorldPoint: getHingeWorldPoint,
    hingeConnects: hingeConnects,
    hasCollidablePairs: hasCollidablePairs,
    hingeShakeIterations: hingeShakeIterations,
    HINGE_SUBSTEP_ITERATIONS: HINGE_SUBSTEP_ITERATIONS,
    HINGE_SHAKE_SPIN_LIMIT: HINGE_SHAKE_SPIN_LIMIT,
    HINGE_SPLIT_FLOOR: HINGE_SPLIT_FLOOR,
    SPRING_CORE: SPRING_CORE,
    springForceFactor: springForceFactor,
    SPRING_STABILITY: SPRING_STABILITY,
    SPRING_STIFFNESS_MIN: SPRING_STIFFNESS_MIN,
    SPRING_STIFFNESS_MAX: SPRING_STIFFNESS_MAX,
    SPRING_REST_LENGTH_MAX: SPRING_REST_LENGTH_MAX,
    sceneSprings: sceneSprings,
    cloneSpring: cloneSpring,
    getSpringWorldPoints: getSpringWorldPoints,
    springStableStiffness: springStableStiffness,
    springEffectiveStiffness: springEffectiveStiffness,
    springPotentialEnergy: springPotentialEnergy,
    springGroups: springGroups,
    hingeAssemblies: hingeAssemblies,
    translateSpringGroup: translateSpringGroup,
    LINE_THICKNESS: LINE_THICKNESS,
    PORTAL_THICKNESS: PORTAL_THICKNESS,
    EDGE_MODES: EDGE_MODES,
    FRAME_SHORT_SIDE: FRAME_SHORT_SIDE,
    frameFor: frameFor,
    DEFAULT_EDGE_MODE: DEFAULT_EDGE_MODE,
    edgeModeOf: edgeModeOf,
    wrapsAtEdges: wrapsAtEdges,
    collisionsEnabled: collisionsEnabled,
    OUTPUT_SIGMOID_STEEPNESS: OUTPUT_SIGMOID_STEEPNESS,
    frameSigmoid: frameSigmoid,
    OUTPUT_FADE_SPAN: OUTPUT_FADE_SPAN,
    outputColorEnds: outputColorEnds,
    outputColorFade: outputColorFade,
    MAX_SPEED: MAX_SPEED,
    softSpeedCap: softSpeedCap,
  };
})(window);
