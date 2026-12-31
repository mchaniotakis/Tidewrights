// Tidewrights - the dice, thrown in 3D.
//
// The server decides what was rolled; this file only shows it. Each throw is
// first played out in a small physics world (cannon-es), start to finish,
// before anything is drawn. Whichever face of each die ends up on top, the
// die is then turned inside its own body so that face carries the number
// that was rolled. The recorded throw is then played back with three.js. The
// motion is real, and the result is always the one the server sent.
//
// Both libraries live in /vendor and are fetched only when a game is on
// screen. Until they arrive (or where WebGL is missing) the game falls back
// to its flat dice.
(function (root) {
  'use strict';

  const HALF = 0.5;          // a die is one unit across
  const STEP = 1 / 120;      // physics step; every second step is recorded
  const FPS = 60;
  const GRAVITY = 85;
  const MAX_TIME = 1.7;      // a throw that has not settled by now is thrown again
  const TRIES = 14;

  // A standard die in its own frame: opposite faces add up to 7.
  const FACE = { 1: [0, 1, 0], 6: [0, -1, 0], 2: [0, 0, 1], 5: [0, 0, -1], 3: [1, 0, 0], 4: [-1, 0, 0] };
  const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

  // ---------------------------------------------------------------- small quaternion kit ([x, y, z, w])

  function qMul(a, b) {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
  }
  function qRot(q, v) {
    const x = v[0], y = v[1], z = v[2], qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
    return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx];
  }
  function qNorm(q) {
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  }
  // The shortest turn that takes unit vector a onto unit vector b.
  function qBetween(a, b) {
    const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (d < -0.999999) {
      const p = Math.abs(a[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
      const ax = [a[1] * p[2] - a[2] * p[1], a[2] * p[0] - a[0] * p[2], a[0] * p[1] - a[1] * p[0]];
      const l = Math.hypot(ax[0], ax[1], ax[2]);
      return [ax[0] / l, ax[1] / l, ax[2] / l, 0];
    }
    return qNorm([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0], 1 + d]);
  }
  function qSlerp(a, b, t) {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const s = d < 0 ? -1 : 1;
    d = Math.abs(d);
    let ka = 1 - t, kb = t;
    if (d < 0.9995) {
      const th = Math.acos(d), sn = Math.sin(th);
      ka = Math.sin((1 - t) * th) / sn;
      kb = Math.sin(t * th) / sn;
    }
    kb *= s;
    return qNorm([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb, a[3] * ka + b[3] * kb]);
  }
  // Which of the die's own faces points up, for a body turned by q.
  function upFace(q) {
    let best = AXES[0], top = -2;
    for (const a of AXES) {
      const y = qRot(q, a)[1];
      if (y > top) { top = y; best = a; }
    }
    return { axis: best, y: top };
  }

  // ---------------------------------------------------------------- the throw, played out ahead of time

  // One throw of two dice inside a tray hx by hz (half sizes) around the
  // origin. dir is +1 when they come in from the near side (+z), -1 from the
  // far side. Returns null when the dice did not come to rest well.
  function attempt(C, o) {
    const rand = o.rand || Math.random;
    const span = (a, b) => a + (b - a) * rand();
    const world = new C.World({ gravity: new C.Vec3(0, -GRAVITY, 0) });
    world.allowSleep = false;
    world.solver.iterations = 12;
    const mDie = new C.Material('die'), mFloor = new C.Material('floor'), mWall = new C.Material('wall');
    world.addContactMaterial(new C.ContactMaterial(mDie, mFloor, { friction: 0.42, restitution: 0.3 }));
    world.addContactMaterial(new C.ContactMaterial(mDie, mDie, { friction: 0.2, restitution: 0.35 }));
    world.addContactMaterial(new C.ContactMaterial(mDie, mWall, { friction: 0.05, restitution: 0.45 }));

    const plane = (mat, pos, euler) => {
      const b = new C.Body({ mass: 0, material: mat, shape: new C.Plane() });
      b.position.set(pos[0], pos[1], pos[2]);
      b.quaternion.setFromEuler(euler[0], euler[1], euler[2]);
      world.addBody(b);
    };
    plane(mFloor, [0, 0, 0], [-Math.PI / 2, 0, 0]);
    plane(mWall, [-o.hx, 0, 0], [0, Math.PI / 2, 0]);
    plane(mWall, [o.hx, 0, 0], [0, -Math.PI / 2, 0]);
    // The side the dice come in from has its wall further back, out of sight.
    const zNear = o.dir > 0 ? o.hz + 4.5 : o.hz;
    const zFar = o.dir > 0 ? o.hz : o.hz + 4.5;
    plane(mWall, [0, 0, -zFar], [0, 0, 0]);
    plane(mWall, [0, 0, zNear], [0, Math.PI, 0]);

    const hits = [];
    let now = 0;
    const dice = [0, 1].map((i) => {
      const b = new C.Body({ mass: 1, material: mDie, shape: new C.Box(new C.Vec3(HALF, HALF, HALF)), linearDamping: 0.08, angularDamping: 0.12 });
      const side = i ? 1 : -1;
      b.position.set(side * span(0.55, 1.0) + span(-0.3, 0.3) * o.hx * 0.4, span(1.5, 2.3), o.dir * (o.hz + span(1.6, 2.4)));
      const speed = span(0.92, 1.12) * Math.sqrt(2 * 18 * (o.hz + 1.6));
      const aim = Math.atan2(-b.position.x * span(0.2, 1.1) + span(-0.5, 0.5), o.hz + 2);
      b.velocity.set(Math.sin(aim) * speed, span(-1, 3), -o.dir * Math.cos(aim) * speed);
      b.angularVelocity.set(span(-22, 22), span(-9, 9), span(-22, 22));
      b.quaternion.setFromEuler(span(0, 6.28), span(0, 6.28), span(0, 6.28));
      b.addEventListener('collide', (e) => {
        const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
        if (v > 1.2) hits.push({ t: now, v });
      });
      world.addBody(b);
      return b;
    });

    const frames = [[], []];
    const snap = () => dice.forEach((b, i) => frames[i].push([b.position.x, b.position.y, b.position.z, b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w]));
    snap();
    let calm = 0;
    const maxSteps = Math.round(MAX_TIME / STEP);
    let settled = false;
    for (let s = 1; s <= maxSteps; s++) {
      now = s * STEP;
      world.step(STEP);
      if (s % 2 === 0) snap();
      const still = dice.every((b) => b.velocity.length() < 0.12 && b.angularVelocity.length() < 0.25 && b.position.y < HALF + 0.03);
      calm = still ? calm + 1 : 0;
      if (calm >= 10 && s % 2 === 0) { settled = true; break; }
    }
    if (!settled) return null;

    const n = frames[0].length;
    const last = dice.map((b, i) => frames[i][n - 1]);
    for (const f of last) {
      // At rest inside the tray, lying flat.
      if (Math.abs(f[0]) > o.hx - HALF + 0.02 || Math.abs(f[2]) > o.hz - HALF + 0.02) return null;
      if (upFace(f.slice(3)).y < 0.999) return null;
    }
    if (Math.hypot(last[0][0] - last[1][0], last[0][2] - last[1][2]) < 1.02) return null;
    return { frames, n, hits };
  }

  // A recorded throw that ends showing values[0] and values[1].
  function simulate(C, values, o) {
    let rec = null;
    for (let i = 0; i < TRIES && !rec; i++) rec = attempt(C, o);
    if (!rec) return null;
    const dice = rec.frames.map((fr, i) => {
      // Turn the die inside its body so the rolled number is the face on top.
      const off = qBetween(FACE[values[i]], upFace(fr[rec.n - 1].slice(3)).axis);
      return fr.map((f) => ({ p: [f[0], f[1], f[2]], q: qNorm(qMul(f.slice(3), off)) }));
    });
    // Loud knocks first, then back in time order, so a long rattle keeps its big moments.
    const hits = rec.hits.sort((a, b) => b.v - a.v).slice(0, 9).sort((a, b) => a.t - b.t);
    return { dice, n: rec.n, time: (rec.n - 1) / FPS, hits };
  }
  // The number a recorded die shows on top in frame k (for the tests).
  function showing(die, k) {
    let best = 0, top = -2;
    for (const v of Object.keys(FACE)) {
      const y = qRot(die[k].q, FACE[v])[1];
      if (y > top) { top = y; best = Number(v); }
    }
    return { value: best, y: top };
  }

  // ---------------------------------------------------------------- drawing

  let T = null, C = null, loading = null, broken = false;
  let view = null; // renderer, scene, camera and the two dice, made on the first throw
  let run = null;  // the throw being shown

  function warm() {
    if (loading || typeof document === 'undefined') return loading;
    loading = Promise.all([import('./vendor/three-0.170.0.module.min.js'), import('./vendor/cannon-es-0.20.0.min.js')])
      .then((m) => { T = m[0]; C = m[1]; })
      .catch(() => { broken = true; });
    return loading;
  }
  function ready() { return !!T && !!C && !broken; }

  function faceTexture(n, body, ink) {
    const s = 160;
    const cv = document.createElement('canvas');
    cv.width = cv.height = s;
    const g = cv.getContext('2d');
    g.fillStyle = body;
    g.fillRect(0, 0, s, s);
    // A soft darkening towards the edges makes each face read as slightly domed.
    const shade = g.createRadialGradient(s / 2, s / 2, s * 0.2, s / 2, s / 2, s * 0.75);
    shade.addColorStop(0, 'rgba(255,255,255,.10)');
    shade.addColorStop(1, 'rgba(60,40,0,.16)');
    g.fillStyle = shade;
    g.fillRect(0, 0, s, s);
    const a = 0.27, m = 0.5, z = 0.73;
    const spots = { 1: [[m, m]], 2: [[a, a], [z, z]], 3: [[a, a], [m, m], [z, z]], 4: [[a, a], [z, a], [a, z], [z, z]], 5: [[a, a], [z, a], [m, m], [a, z], [z, z]], 6: [[a, a], [z, a], [a, m], [z, m], [a, z], [z, z]] }[n];
    const r = s * (n === 1 ? 0.125 : 0.098);
    for (const [x, y] of spots) {
      // Each pip is a shallow drilled dimple: dark, with a lit lower lip.
      g.beginPath(); g.arc(x * s, y * s + r * 0.14, r * 1.06, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.5)'; g.fill();
      const pip = g.createRadialGradient(x * s, y * s - r * 0.3, r * 0.1, x * s, y * s, r);
      pip.addColorStop(0, '#061a22');
      pip.addColorStop(1, ink);
      g.beginPath(); g.arc(x * s, y * s, r, 0, Math.PI * 2); g.fillStyle = pip; g.fill();
    }
    const tex = new T.CanvasTexture(cv);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  // A cube with rounded edges and corners, one material slot per face.
  function dieGeometry() {
    const r = 0.14, k = 4, mid = 4, n = k * 2 + mid;
    const at = [];
    for (let i = 0; i <= n; i++) {
      if (i <= k) at.push(-HALF + r * i / k);
      else if (i >= n - k) at.push(HALF - r * (n - i) / k);
      else at.push(-HALF + r + (1 - 2 * r) * (i - k) / mid);
    }
    // normal, then two directions across the face (a x b = normal), then the number on it
    const sides = [
      [[1, 0, 0], [0, 1, 0], [0, 0, 1], 3], [[-1, 0, 0], [0, 0, 1], [0, 1, 0], 4],
      [[0, 1, 0], [0, 0, 1], [1, 0, 0], 1], [[0, -1, 0], [1, 0, 0], [0, 0, 1], 6],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0], 2], [[0, 0, -1], [0, 1, 0], [1, 0, 0], 5],
    ];
    const pos = [], nor = [], uv = [], idx = [];
    const geo = new T.BufferGeometry();
    const inner = HALF - r;
    sides.forEach(([N, A, B], f) => {
      const base = pos.length / 3;
      for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++) {
          const p = [0, 1, 2].map((c) => N[c] * HALF + A[c] * at[i] + B[c] * at[j]);
          const core = p.map((c) => Math.max(-inner, Math.min(inner, c)));
          const d = [p[0] - core[0], p[1] - core[1], p[2] - core[2]];
          const l = Math.hypot(d[0], d[1], d[2]);
          pos.push(core[0] + d[0] / l * r, core[1] + d[1] / l * r, core[2] + d[2] / l * r);
          nor.push(d[0] / l, d[1] / l, d[2] / l);
          uv.push(at[i] + HALF, at[j] + HALF);
        }
      }
      const start = idx.length;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = base + j * (n + 1) + i, b = a + 1, c = b + n + 1, d = a + n + 1;
          idx.push(a, b, c, a, c, d);
        }
      }
      geo.addGroup(start, idx.length - start, f);
    });
    geo.setIndex(idx);
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    return { geo, numbers: sides.map((s) => s[3]) };
  }

  function build(canvas) {
    const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(30, 1, 0.5, 400);

    scene.add(new T.HemisphereLight(0xffffff, 0x5d7f8c, 0.9));
    const sun = new T.DirectionalLight(0xfff4dd, 2.2);
    sun.position.set(-5, 14, 4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    const sc = sun.shadow.camera;
    sc.left = -11; sc.right = 11; sc.top = 11; sc.bottom = -11; sc.near = 1; sc.far = 40;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 4;
    scene.add(sun);

    const floorMat = new T.ShadowMaterial({ opacity: 0.4 });
    const floor = new T.Mesh(new T.PlaneGeometry(80, 80), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const { geo, numbers } = dieGeometry();
    const looks = [['#f7f0dc', '#10303c'], ['#ffd98a', '#3a2606']];
    const dice = looks.map(([body, ink]) => {
      const mats = numbers.map((n) => new T.MeshStandardMaterial({ map: faceTexture(n, body, ink), roughness: 0.36, metalness: 0 }));
      const mesh = new T.Mesh(geo, mats);
      mesh.castShadow = true;
      scene.add(mesh);
      return mesh;
    });
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); broken = true; stop(); });
    return { canvas, renderer, scene, camera, dice, floorMat, ray: new T.Raycaster(), ground: new T.Plane(new T.Vector3(0, 1, 0), 0), px: 60 };
  }

  // Where a point of the canvas (in pixels) meets the table.
  function onTable(x, y) {
    const v = view;
    const ndc = new T.Vector2(x / v.w * 2 - 1, 1 - y / v.h * 2);
    v.ray.setFromCamera(ndc, v.camera);
    const out = new T.Vector3();
    return v.ray.ray.intersectPlane(v.ground, out) ? out : null;
  }

  // Fit the camera to the canvas so a die is always about the same size on screen.
  function layout() {
    const v = view;
    const w = v.canvas.clientWidth, h = v.canvas.clientHeight;
    if (!w || !h) return false;
    v.w = w; v.h = h;
    v.renderer.setPixelRatio(Math.min(root.devicePixelRatio || 1, 2));
    v.renderer.setSize(w, h, false);
    v.px = Math.max(44, Math.min(70, Math.min(w, h) * 0.125));
    const tilt = 0.4; // radians away from looking straight down
    const dist = (h / v.px) / (2 * Math.tan(v.camera.fov * Math.PI / 360));
    v.camera.aspect = w / h;
    v.camera.position.set(0, Math.cos(tilt) * dist, Math.sin(tilt) * dist);
    v.camera.lookAt(0, 0, 0);
    v.camera.updateProjectionMatrix();
    v.camera.updateMatrixWorld();
    // The tray: the part of the table in view, less a margin, and never huge.
    const edge = [onTable(0, h), onTable(w, h), onTable(0, 0), onTable(w, 0), onTable(w / 2, 0), onTable(w / 2, h)];
    if (edge.some((p) => !p)) return false;
    const halfX = Math.min(Math.abs(edge[0].x), Math.abs(edge[1].x), Math.abs(edge[2].x), Math.abs(edge[3].x));
    v.hx = Math.max(1.7, Math.min(4.6, halfX - 0.8));
    v.hz = Math.max(1.7, Math.min(3.4, Math.min(-edge[4].z, edge[5].z) - 0.9));
    return true;
  }

  function stop() {
    const done = run && run.onDone;
    if (run) cancelAnimationFrame(run.raf);
    run = null;
    if (view) { view.canvas.hidden = true; view.canvas.style.opacity = '0'; }
    if (done) { try { done(); } catch (e) { /* the caller's own tidying up */ } }
  }

  // Make the renderer and draw one tiny frame ahead of the first throw, so the
  // shaders are already built when the dice are thrown and that throw is smooth.
  function prepare(canvas) {
    if (!ready() || view || run || !canvas) return;
    try {
      view = build(canvas);
      view.renderer.setSize(16, 16, false);
      view.camera.position.set(0, 20, 8);
      view.camera.lookAt(0, 0, 0);
      view.renderer.render(view.scene, view.camera);
    } catch (e) { view = null; } // the throw itself will try again, and fall back to flat dice if it must
  }

  const HOLD = 0.8, FLY = 0.42;
  const ease = (t) => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

  function frame() {
    try { draw(); } catch (e) { stop(); }
  }
  function draw() {
    const r = run, v = view;
    if (!r || !v) return;
    const t = (performance.now() - r.t0) / 1000;
    while (r.hit < r.rec.hits.length && r.rec.hits[r.hit].t <= t) {
      if (r.onHit) { try { r.onHit(r.rec.hits[r.hit].v); } catch (e) { /* sound is optional */ } }
      r.hit++;
    }
    let fade = Math.min(1, t / 0.1);
    const k = Math.min(r.rec.n - 1, t * FPS);
    const k0 = Math.floor(k), k1 = Math.min(r.rec.n - 1, k0 + 1), f = k - k0;
    v.dice.forEach((mesh, i) => {
      const a = r.rec.dice[i][k0], b = r.rec.dice[i][k1];
      mesh.position.set(a.p[0] + (b.p[0] - a.p[0]) * f, a.p[1] + (b.p[1] - a.p[1]) * f, a.p[2] + (b.p[2] - a.p[2]) * f);
      const q = qSlerp(a.q, b.q, f);
      mesh.quaternion.set(q[0], q[1], q[2], q[3]);
      mesh.scale.setScalar(1);
    });
    const away = t - r.rec.time - HOLD;
    if (away > 0) {
      // Shown long enough: the dice lift off and shrink into their slots in the corner.
      if (!r.from) r.from = v.dice.map((mesh) => mesh.position.clone());
      // Where the slots are is looked up afresh each frame: the caller may be
      // moving or stretching the canvas (it follows the map under the dice).
      let spots = null;
      try { spots = r.target ? r.target() : null; } catch (e) { spots = null; }
      const box = v.canvas.getBoundingClientRect();
      const cs = box.width / v.w || 1;
      const u = Math.min(1, away / FLY), e = ease(u);
      v.dice.forEach((mesh, i) => {
        const s = spots && spots[i], from = r.from[i];
        const p = (s && onTable((s.x - box.left) / cs, (s.y - box.top) / cs)) || from;
        const end = s ? Math.max(0.2, Math.min(1.5, s.size / (v.px * cs))) : 0.4;
        const sc = 1 + (end - 1) * e;
        mesh.position.set(from.x + (p.x - from.x) * e, HALF * sc + Math.sin(u * Math.PI) * 1.1, from.z + (p.z - from.z) * e);
        mesh.scale.setScalar(sc);
      });
      fade = u < 0.7 ? 1 : 1 - (u - 0.7) / 0.3;
      v.floorMat.opacity = 0.4 * (1 - e);
      if (u >= 1) { stop(); return; }
    }
    v.canvas.style.opacity = String(fade);
    v.renderer.render(v.scene, v.camera);
    r.raf = requestAnimationFrame(frame);
  }

  // Throw the dice so they come to rest showing `values`. Returns how long
  // they take to land, in milliseconds, or null when 3D is not possible (the
  // caller then shows its flat dice at once).
  //   opt.canvas  the <canvas> laid over the board
  //   opt.mine    my own throw comes from my side of the table
  //   opt.onHit   called with a strength for each knock, to make a sound
  //   opt.target  returns [{x, y, size}] where each die should fly to afterwards
  //   opt.onDone  called when the dice have gone again
  function roll(values, opt) {
    if (!ready() || !opt || !opt.canvas) return null;
    try {
      if (!view || view.canvas !== opt.canvas) view = build(opt.canvas);
      stop();
      view.canvas.hidden = false;
      if (!layout()) { stop(); return null; }
      const rec = simulate(C, values, { hx: view.hx, hz: view.hz, dir: opt.mine ? 1 : -1 });
      if (!rec) { stop(); return null; }
      view.floorMat.opacity = 0.4;
      run = { rec, t0: performance.now(), hit: 0, onHit: opt.onHit, target: opt.target, onDone: opt.onDone, from: null, raf: 0 };
      frame();
      return { ms: Math.round(rec.time * 1000) };
    } catch (e) {
      broken = true;
      stop();
      return null;
    }
  }

  const api = { warm, ready, prepare, roll, stop, simulate, showing, FACE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Dice3D = api;
})(typeof window !== 'undefined' ? window : globalThis);
