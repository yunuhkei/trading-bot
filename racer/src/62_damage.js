'use strict';
/* ===== damage: crash energy -> five zones (front, rear, left, right, roof) -> effects on the driving, dents in the real car mesh, a small health display ===== */
/* Every impact in IMP (40_car.js) carries its energy in joules and the zone that took it. A zone is destroyed by DZ_CAP joules (a sedan at 24 m/s into a parked car is 182 kJ, into a wall about 400 kJ).
   Effects (all are exactly 1 / 0 on an undamaged car, so the driving feel is untouched until you crash): front = less power and top speed, engine smoke, then fire; rear = nitro leak and a little power; left/right = the car pulls
   towards the damaged side; roof = a little top speed (body flex). Dents: the vertices of the car body near the contact are pushed in along the direction of the hit and crumpled (position, normal, colour) on the CPU, then the
   body buffer is uploaded (105 kB, only when something was hit). Repair puts the pristine buffer back. */
const DZ_CAP = [650e3, 520e3, 420e3, 420e3, 320e3];
const DZ_NAME = ['front', 'rear', 'left', 'right', 'roof'];
/* the HEALTH BAR is one pool of crash energy (2.2 MJ: ten 25 m/s hits into a parked car, four into a wall at 30 m/s, two at 60 m/s into a car); the five zones above only decide where the dents, the hanging parts and the smoke are. You are wrecked when the bar is empty, not when one zone is crushed. */
const DMG_POOL = 2.2e6,
  DMG_CRASH = 0.24;
const DMG = {
  lampD: new Float32Array(12),
  lampV: null,
  z: [0, 0, 0, 0, 0],
  hp: 1,
  wrecked: 0,
  spd: 1,
  acc: 1,
  pull: 0,
  leak: 0,
  cur: 0,
  scale: 1,
  minE: 8000,
  pend: [],
  pendT: 0,
  dentN: 0,
  pf16: null,
  pi8: null,
  pris: null,
  ready: 0,
  fire: 0,
  total: 0,
  lastHit: -9,
  dirty: 0
};
function dmgInit() {
  const B = CARM.body;
  if (!B || !B.ab) return;
  DMG.pris = new Uint8Array(B.ab.slice(0));
  DMG.pf16 = new Int16Array(DMG.pris.buffer);
  DMG.pi8 = new Int8Array(DMG.pris.buffer);
  B.f16 = new Int16Array(B.ab);
  B.i8 = new Int8Array(B.ab);
  B.u8 = new Uint8Array(B.ab);
  B.nv = B.ab.byteLength / 16;
  DMG.ready = 1;
  DMG.cur = IMP.n;
  /* the four lamps: the body vertex nearest each (their dent moves the glow with them) */
  const L = [
      [-CARL.hx, CARL.hy, CARL.hz],
      [CARL.hx, CARL.hy, CARL.hz],
      [-CARL.tx, CARL.ty, CARL.tz],
      [CARL.tx, CARL.ty, CARL.tz]
    ],
    pf = DMG.pf16;
  DMG.lampV = L.map(p => {
    let bi = 0,
      bd = 1e9;
    for (let v = 0; v < B.nv; v++) {
      const o = v * 8,
        dx = pf[o] / 8192 - p[0],
        dy = pf[o + 1] / 8192 - p[1],
        dz = pf[o + 2] / 8192 - p[2],
        d = dx * dx + dy * dy + dz * dz;
      if (d < bd) {
        bd = d;
        bi = v;
      }
    }
    return bi;
  });
  DMG.lampD.fill(0);
}
function dmgLamps() {
  const B = CARM.body;
  if (!DMG.lampV || !B || !B.f16) return;
  for (let i = 0; i < 4; i++) {
    const o = DMG.lampV[i] * 8;
    for (let a = 0; a < 3; a++) DMG.lampD[i * 3 + a] = (B.f16[o + a] - DMG.pf16[o + a]) / 8192;
  }
}
/* (batch 89) THREE DAMAGE STAGES, from the health bar: LIGHT (below 97 %: dents and scuffs, panels at most a little loose, no smoke), MEDIUM (below 60 %: the side that has taken
   the most is properly bent - a bumper or the bonnet hanging, cracked glass, a lamp can go out, grey steam from the engine), HEAVY (below 30 %: that side is smashed and the next one loose,
   the glass badly cracked, lamps out, thick dark smoke, a hanging bumper drags sparks, and a WEAK CAR warning). The looks follow the stage, whatever single hit got you there:
   a big first hit no longer leaves the bonnet flapping on a nearly healthy car, and a car worn down by many small hits looks like it. Driving is still never affected. */
const DMG_ST = [0.97, 0.6, 0.3],
  DMG_SN = ['', 'LIGHT DAMAGE', 'MEDIUM DAMAGE', 'HEAVY DAMAGE'];
function dmgStage(hp) {
  hp = hp == null ? DMG.hp : hp;
  return hp > DMG_ST[0] ? 0 : hp > DMG_ST[1] ? 1 : hp > DMG_ST[2] ? 2 : 3;
}
function dmgZv() {
  const z = DMG.z;
  if (typeof CC != 'undefined' && CC.on) return z;
  const st = dmgStage(),
    zv = DMG.zv || (DMG.zv = [0, 0, 0, 0, 0]),
    cap = [0.1, 0.4, 0.72, 1][st];
  let w = 0,
    w2 = 1;
  for (let i = 0; i < 4; i++) if (z[i] > z[w]) w = i;
  w2 = w == 0 ? 1 : 0;
  for (let i = 0; i < 4; i++) if (i != w && z[i] > z[w2]) w2 = i;
  for (let i = 0; i < 5; i++) zv[i] = Math.min(z[i], cap);
  if (st == 2) zv[w] = Math.max(zv[w], 0.5);
  if (st == 3) {
    zv[w] = Math.max(zv[w], 0.85);
    zv[w2] = Math.max(zv[w2], 0.55);
  }
  return zv;
}
function dmgHp() {
  return Math.max(0, 1 - DMG.total / (DMG_POOL * (typeof UPG != 'undefined' ? UPG.arm : 1)));
} /* (batch 20: armour makes the pool bigger) */
/* damage is health and looks (dents, smoke) only: it NEVER changes how the car drives. The multipliers stay at 1 / 0 so the physics code does not have to know. */
function dmgEffects() {
  const z = DMG.z,
    f = z[0],
    r = z[1];
  DMG.hp = dmgHp();
  DMG.spd = 1;
  DMG.acc = 1;
  DMG.pull = 0;
  DMG.leak = 0;
  DMG.fire = DMG.hp < 0.3 ? 1 : 0;
  DMG.wrecked = DMG.hp <= 0.03 ? 1 : 0;
  /* (batch 89) dropping into heavy damage: the WEAK CAR warning (a banner for 3.5 s and two warning beeps) */
  {
    const st = dmgStage();
    if (st >= 3 && (DMG.stPrev | 0) < 3 && !DMG.wrecked && !(typeof CC != 'undefined' && CC.on)) {
      DMG.weakT = C.t;
      dmgBeep();
    }
    DMG.stPrev = st;
  }
}
function dmgBeep() {
  try {
    if (!AU.ready || !AU.master) return;
    const x = AU.ctx,
      t = x.currentTime;
    for (let i = 0; i < 2; i++) {
      const o = x.createOscillator(),
        g = x.createGain();
      o.type = 'square';
      o.frequency.value = 880;
      g.gain.setValueAtTime(0, t + i * 0.22);
      g.gain.linearRampToValueAtTime(0.12, t + i * 0.22 + 0.01);
      g.gain.setValueAtTime(0.12, t + i * 0.22 + 0.12);
      g.gain.linearRampToValueAtTime(0, t + i * 0.22 + 0.14);
      o.connect(g);
      g.connect(AU.master);
      o.start(t + i * 0.22);
      o.stop(t + i * 0.22 + 0.16);
    }
  } catch (e) {}
}
function dmgReset() {
  DMG.z.fill(0);
  DMG.pend.length = 0;
  DMG.cur = IMP.n;
  DMG.total = 0;
  DMG.crashE = 0;
  dmgEffects();
  DMG.wrecked = 0;
  if (typeof partsReset === 'function' && CARM.parts) partsReset();
  if (DMG.ready && DMG.dirty) {
    const B = CARM.body;
    new Uint8Array(B.ab).set(DMG.pris);
    dentUpload();
    DMG.dirty = 0;
  }
  DMG.lampD.fill(0);
}
/* read the new impacts and turn them into damage */
function dmgConsume() {
  if (IMP.n === DMG.cur) return;
  const q = IMP.q,
    k = Math.min(IMP.n - DMG.cur, q.length);
  for (let i = q.length - k; i < q.length; i++) dmgApply(q[i]);
  DMG.cur = IMP.n;
  dmgEffects();
}
function dmgApply(r) {
  let E = r.E * DMG.scale;
  if (r.src == 2) return;
  if (typeof CC != 'undefined' && CC.on)
    E *= 2.2; /* (batch 53) the crash movie is a wild crash: it hurts about twice as much */ /* (batch 18: landing a jump, however big, does no damage; landing on the roof or a side is a tumble, src 5) */
  else if (r.src != 4) {
    const k = r.src == 5 ? sstep(2.5, 7, r.vn) : r.src == 3 ? sstep(3, 10, r.vn) : sstep(4.5, 13, r.vn);
    E *= k * Math.sqrt(k);
    if (E < DMG.minE) return;
  } else if (E < DMG.minE)
    return; /* batch 5: a tap is not a crash. Into a wall or a post the damage fades in from 16 to 47 km/h (a car from 11 to 36 km/h): a 20 km/h nudge leaves almost nothing */ /* (src 4, a rail scrape, counts by its energy alone) */ /* scrapes do nothing; a landing only hurts above 11 m/s */
  const z = DMG.z;
  let zone = r.zone;
  if (r.src == 2) {
    /* the suspension bottoms out: the axles and the roof take it */ z[0] += (E * 0.3) / DZ_CAP[0];
    z[1] += (E * 0.3) / DZ_CAP[1];
    z[4] += (E * 0.4) / DZ_CAP[4];
    zone = 4;
  } else if (zone >= 0) {
    z[zone] += E / DZ_CAP[zone];
    /* a hit also shakes the neighbours */ const sp = E * 0.14;
    if (zone < 2) {
      z[2] += sp / DZ_CAP[2];
      z[3] += sp / DZ_CAP[3];
    } else {
      z[0] += sp / DZ_CAP[0];
      z[1] += sp / DZ_CAP[1];
    }
  }
  for (let i = 0; i < 5; i++) if (z[i] > 1) z[i] = 1;
  /* (batch 27) one crash (every hit within 2 s of the last, or the whole crash movie) takes at most DMG_CRASH of the health bar: you live through four bad crashes, the fifth wrecks you */
  if (!(typeof CC != 'undefined' && CC.on) && Math.abs(C.t - DMG.lastHit) > 2) DMG.crashE = 0;
  const lim = (typeof CC != 'undefined' && CC.on ? 0.5 : DMG_CRASH) * DMG_POOL * (typeof UPG != 'undefined' ? UPG.arm : 1),
    add = Math.max(0, Math.min(E, lim - (DMG.crashE || 0)));
  DMG.crashE = (DMG.crashE || 0) + E;
  DMG.total += add;
  DMG.lastHit = C.t;
  r.Ed = E;
  DMG.pend.push(r);
  if (DMG.pend.length > 12) DMG.pend.shift();
  partsHit(zone, E, r.src);
}
/* the dents are applied at once for a big hit and at most every 0.2 s for a run of small ones */
function dmgDents(dt) {
  if (!DMG.ready || !DMG.pend.length) return;
  DMG.pendT -= dt;
  let big = false;
  for (const r of DMG.pend) if (r.E > 25000) big = true;
  if (!big && DMG.pendT > 0) return;
  DMG.pendT = 0.2;
  for (const r of DMG.pend) dentFromImpact(r);
  DMG.pend.length = 0;
  dentUpload();
}
function dentFromImpact(r) {
  const sy = Math.sin(C.yaw),
    cy = Math.cos(C.yaw);
  let cx, cy2, cz, dx, dy, dz;
  if (r.src == 2) {
    cx = 0;
    cy2 = 1.2;
    cz = 0;
    dx = 0;
    dy = -1;
    dz = 0;
  } else if (r.src == 5 && r.b) {
    /* a tumble: the point of the body that hit the ground is pushed in towards the middle of the car (a roof point crushes the roof down) */ cx =
      r.b[0];
    cy2 = r.b[1];
    cz = r.b[2];
    const ex = -cx,
      ey = TUM_COM - cy2,
      ez = -cz,
      l = Math.hypot(ex, ey, ez) || 1;
    dx = ex / l;
    dy = ey / l;
    dz = ez / l;
    if (cy2 > 1) dy = -Math.max(0.6, Math.abs(dy));
  } else {
    /* crush direction = the way the other body pushed the car (the contact normal), in model coordinates (x right, z backwards) */
    const nf = r.nx * sy + r.nz * -cy,
      nr = r.nx * cy + r.nz * sy,
      l = Math.hypot(nf, nr) || 1;
    dx = nr / l;
    dy = 0;
    dz = -nf / l;
    /* where: the point on the car's box in the direction the other body came from */
    let lf, lr;
    if (r.src == 3) {
      const px = r.x - C.x,
        pz = r.z - C.z;
      lf = px * sy + pz * -cy;
      lr = px * cy + pz * sy;
    } else {
      lf = -(nf / l) * (CARM.hl || 2.2) * 1.4;
      lr = -(nr / l) * (CARM.hw || 0.95) * 3;
    }
    const k = Math.max(Math.abs(lr) / (CARM.hw || 0.95), Math.abs(lf) / (CARM.hl || 2.2), 1e-3);
    cx = lr / k;
    cz = -lf / k;
    cy2 = 0.55;
  }
  dentApply(cx, cy2, cz, dx, dy, dz, r.Ed || r.E * DMG.scale);
}
function dentApply(cx, cy, cz, dx, dy, dz, E) {
  const B = CARM.body,
    f = B.f16,
    i8 = B.i8,
    u8 = B.u8,
    pf = DMG.pf16,
    pn = DMG.pi8,
    nv = B.nv,
    sig = 0.32 + 0.5 * Math.min(1, Math.sqrt(E / 220e3)),
    s2 = 2 * sig * sig,
    R2 = 2.4 * sig * (2.4 * sig),
    ccD = typeof CC != 'undefined' && CC.on,
    depth = Math.min(ccD ? 0.5 : 0.36, (0.015 + 0.33 * Math.sqrt(E / 260e3)) * (ccD ? 1.6 : 1)),
    hit = ++DMG.dentN; /* (batch 24: deeper in the crash cam) */
  for (let v = 0; v < nv; v++) {
    const o = v * 8,
      px = pf[o] / 8192,
      py = pf[o + 1] / 8192,
      pz = pf[o + 2] / 8192,
      ex = px - cx,
      ey = py - cy,
      ez = pz - cz,
      d2 = ex * ex + ey * ey + ez * ez;
    if (d2 > R2) continue;
    const nb = v * 16 + 8,
      w = Math.exp(-d2 / s2),
      hv = trHash(((px * 911 + py * 577) * 128) | 0, ((pz * 733 * 128) | 0) + hit),
      amt =
        depth *
        w *
        (0.75 +
          0.5 *
            hv); /* a function of the vertex POSITION, so the duplicate vertices of a flat-shaded edge move together and no crack opens */
    let x = f[o] / 8192 + dx * amt,
      y = f[o + 1] / 8192 + dy * amt,
      z = f[o + 2] / 8192 + dz * amt;
    const cap = dmgCap(pz),
      mx = x - px,
      my = y - py,
      mz = z - pz,
      ml = Math.hypot(mx, my, mz);
    if (ml > cap) {
      const s = cap / ml;
      x = px + mx * s;
      y = py + my * s;
      z = pz + mz * s;
    }
    f[o] = Math.max(-32767, Math.min(32767, Math.round(x * 8192)));
    f[o + 1] = Math.max(-32767, Math.min(32767, Math.round(y * 8192)));
    f[o + 2] = Math.max(-32767, Math.min(32767, Math.round(z * 8192)));
    /* crumple: the normal is shaken (so the dent catches the light), the paint scuffs */
    const ccOn = typeof CC != 'undefined' && CC.on,
      cr = ccOn ? 0.8 : 0.28,
      a = trHash(v, hit * 3 + 1) - 0.5,
      b = trHash(v, hit * 3 + 2) - 0.5,
      c = trHash(v, hit * 3 + 3) - 0.5,
      k = Math.min(1, w * 1.4); /* (batch 23: on the road the creases are gentler) */
    let qx = i8[nb] / 127 + a * cr * k,
      qy = i8[nb + 1] / 127 + b * cr * k,
      qz = i8[nb + 2] / 127 + c * cr * k;
    const ql = Math.hypot(qx, qy, qz) || 1;
    i8[nb] = Math.round((qx / ql) * 127);
    i8[nb + 1] = Math.round((qy / ql) * 127);
    i8[nb + 2] = Math.round((qz / ql) * 127);
    const sc = Math.min(ccOn ? 0.7 : 0.3, w * (ccOn ? 0.8 : 0.4)),
      cb = v * 16 + 12;
    u8[cb] = u8[cb] * (1 - sc) + 52 * sc;
    u8[cb + 1] = u8[cb + 1] * (1 - sc) + 46 * sc;
    u8[cb + 2] = u8[cb + 2] * (1 - sc) + 42 * sc;
  }
  DMG.dirty = 1;
  dmgLamps();
}
/* (batch 23) how deep a dent may go at a point of the body: the car must always look drivable, except while the crash cam shows a crash
   (then anything goes); the front (the model's -z end) may crumple a little more than the sides and the roof */
function dmgCap(pz) {
  if (typeof CC != 'undefined' && CC.on) return 0.5;
  return pz < -(CARM.hl || 2.2) * 0.35 ? 0.1 : 0.065;
}
/* after the crash cam: the car comes back lightly knocked about: dents eased to scratches (1.5 cm at the front, 8 mm elsewhere; batch 27), the paint
   and the creases mostly back, every part back on, the doors left ajar and the bonnet a little up; the health stays as it was */
function dmgSoften() {
  if (DMG.ready && DMG.dirty) {
    const B = CARM.body,
      f = B.f16,
      i8 = B.i8,
      u8 = B.u8,
      pf = DMG.pf16,
      pn = DMG.pi8,
      pu = DMG.pris,
      nv = B.nv,
      hl = CARM.hl || 2.2;
    for (let v = 0; v < nv; v++) {
      const o = v * 8,
        px = pf[o],
        py = pf[o + 1],
        pz = pf[o + 2],
        mx = f[o] - px,
        my = f[o + 1] - py,
        mz = f[o + 2] - pz,
        ml = Math.hypot(mx, my, mz) / 8192;
      if (ml < 1e-4) continue;
      const cap = pz / 8192 < -hl * 0.35 ? 0.015 : 0.008;
      /* (batch 27: scratches, was 6 / 3 cm) */ if (ml > cap) {
        const s = cap / ml;
        f[o] = Math.round(px + mx * s);
        f[o + 1] = Math.round(py + my * s);
        f[o + 2] = Math.round(pz + mz * s);
      }
      const nb = v * 16 + 8,
        cb = v * 16 + 12;
      for (let a = 0; a < 3; a++) {
        i8[nb + a] = Math.round(i8[nb + a] * 0.12 + pn[nb + a] * 0.88);
        u8[cb + a] = Math.round(u8[cb + a] * 0.18 + pu[cb + a] * 0.82);
      }
    }
    dentUpload();
    dmgLamps();
  }
  if (typeof partsReset === 'function' && CARM.parts) {
    partsReset();
    const big = DMG.total > 250e3;
    if (PP[3] && PP[3].d) PP[3].min = big ? 0.2 : 0.12;
    if (PP[4] && PP[4].d) PP[4].min = big ? -0.2 : -0.12;
    if (PP[1] && PP[1].d) PP[1].min = 0.03;
  }
}
function dentUpload() {
  const B = CARM.body;
  if (!B || !B.vb) return;
  const gl = G.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, B.vb);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint8Array(B.ab));
}
/* ---- smoke and fire from the engine ---- */
let _dmgCool = 0;
function dmgFx(dt) {
  const st = dmgStage(),
    cc0 = typeof CC != 'undefined' && CC.on;
  dmgSparks(dt, st);
  if (st < 2 && !DMG.wrecked && !cc0) return;
  const f = cc0 ? Math.max(DMG.z[0] * 0.8, 1 - DMG.hp) : st == 2 ? 0.3 : Math.max(0.62, 1 - DMG.hp);
  if (f < 0.3 && !DMG.wrecked) return;
  _dmgCool -= dt;
  const rate = (DMG.fire || DMG.wrecked) && typeof CC != 'undefined' && CC.on ? 0.05 : f > 0.6 ? 0.11 : 0.16;
  while (_dmgCool <= 0) {
    _dmgCool += rate;
    const s = SMOKE[smokeHead++ % SMOKE.length],
      sy = Math.sin(C.yaw),
      cy = Math.cos(C.yaw);
    s.x = C.x + sy * 1.5 + cy * (Math.random() - 0.5) * 0.6;
    s.z = C.z - cy * 1.5 + sy * (Math.random() - 0.5) * 0.6;
    s.y = C.y + 0.8;
    s.vx = C.vx * 0.3 + (Math.random() - 0.5) * 0.8;
    s.vz = C.vz * 0.3 + (Math.random() - 0.5) * 0.8;
    s.vy = 1.6 + Math.random() * 1.4;
    s.age = 0;
    s.life = 0.9 + Math.random() * 0.7;
    const cc = typeof CC != 'undefined' && CC.on;
    s.k = 0;
    s.sz = (0.4 + f * 0.35) * (cc ? 1 : 0.75) * (st == 3 && !cc ? 1.25 : 1);
    s.a = (0.2 + f * 0.18) * (cc ? 1 : st == 3 ? 0.85 : 0.45);
    s.fire = cc && (DMG.fire || DMG.wrecked) && Math.random() < 0.4 ? 1 : 0;
    s.dark = cc || st >= 3 ? 1 : 0;
  }
} /* (batch 89) medium: light grey steam; heavy: thick dark smoke */
/* (batch 89) heavy damage: a bumper hanging low drags on the road and throws sparks */
function dmgSparks(dt, st) {
  if (st < 3 || !PP.length || !C.grounded || C.speed < 8 || (typeof CC != 'undefined' && CC.on)) return;
  for (const k of [5, 6]) {
    const P = PP[k];
    if (!P || !P.d || P.off || Math.abs(P.a) < 0.25) continue;
    if (Math.random() > dt * 30) continue;
    const fx = Math.sin(C.yaw),
      fz = -Math.cos(C.yaw),
      rx = Math.cos(C.yaw),
      rz = Math.sin(C.yaw),
      f = k == 5 ? (CARM.hl || 2.2) * 0.95 : -(CARM.hl || 2.2) * 0.95,
      sd = P.side * 0.7;
    sparkAt(C.x + fx * f + rx * sd, C.gs + 0.08, C.z + fz * f + rz * sd, -fx * 0.8, -fz * 0.8, 2, 3 + C.speed * 0.12);
  }
} /* (batch 23: fire only in the crash cam) */
/* ---- the health bar (one bar for the whole car; the five zones only decide where the dents go) ---- */
function dmgHud(c, x, y, w, u) {
  const h = u * 0.17,
    hp = Math.max(0, Math.min(1, DMG.hp)),
    col = hp > 0.5 ? '#4be07a' : hp > 0.25 ? '#ffc23d' : '#ff4a3a';
  c.save();
  c.fillStyle = 'rgba(0,0,0,.45)';
  c.fillRect(x - 2, y - 2, w + 4, h + 4);
  c.fillStyle = col;
  c.fillRect(x, y, w * hp, h);
  if (hp < 0.25 && ((C.t * 5) | 0) % 2 == 0) {
    c.strokeStyle = '#ff3b3b';
    c.lineWidth = 2;
    c.strokeRect(x - 3, y - 3, w + 6, h + 6);
  }
  c.textAlign = 'left';
  c.fillStyle = 'rgba(255,255,255,.75)';
  c.font = '700 ' + Math.round(u * 0.3) + 'px ' + UIF;
  c.fillText('HEALTH', x, y - 5);
  c.restore();
}
