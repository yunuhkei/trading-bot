'use strict';
/* ===== the car menu: a showroom (the world stands still, the camera circles the car), the 30 cars, what each is like, and which are yours ===== */
/* HOW CARS ARE EARNED IS NOT DECIDED (like the money system): CAROWN says which cars you own, carUnlock(id) is the hook the game will call, ECON.carPrice(id) is null (not set), and the menu says so
   plainly. "UNLOCK ALL (testing)" in the menu lets you try every car now. Only the first car is owned. */
/* the paints of the car menu: the car's own, then colours that each come with a finish (fin: 0 solid, 1 metallic, 2 pearl with a second colour p2, 3 matte) */
const _PT = (c, fin, p2) => Object.assign(c, {fin: fin | 0, p2: p2 || null});
const CAR_PAINTS = [
  null,
  _PT([240, 240, 236], 0),
  _PT([14, 14, 18], 1),
  _PT([168, 172, 180], 1),
  _PT([24, 52, 150], 1),
  _PT([250, 196, 8], 0),
  _PT([240, 104, 16], 2, [255, 40, 90]),
  _PT([22, 96, 58], 1),
  _PT([196, 22, 32], 0),
  _PT([236, 238, 244], 2, [130, 180, 255]),
  _PT([64, 66, 70], 3)
];
/* FOR NOW EVERY CAR IS UNLOCKED (CAR_ALL_DEFAULT): the game starts with all 30 open. The earning system will switch this off and call carUnlock(id) as cars are earned. */
const CAR_ALL_DEFAULT = false; /* batch 10: cars are bought with money; the switch in the menu still opens them all, for testing */
const CAROWN = {owned: {cc_h_warden: true}, all: CAR_ALL_DEFAULT, color: {}, key: 'racer.cars'};
const MENU = {open: 0, i: 0, t: 0, btns: [], pi: 0};
function carLoad() {
  let j = null;
  try {
    j = JSON.parse(localStorage.getItem(CAROWN.key) || 'null');
  } catch (e) {}
  /* (batch 71) THE CAR LADDER: a save from before it is reset once to the Warden (it held the free Kestrel S, and cars bought at the old prices), with the test switch off */
  if (j) {
    const v2 = (j.prog | 0) >= 2 || !(j.owned && j.owned.k1);
    /* (batch 77) a save written in batches 71-76 had no prog mark either: it never owns the free Kestrel S, so it is kept (only a save from before the ladder is reset) */ if (
      v2 &&
      j.owned
    )
      Object.assign(CAROWN.owned, j.owned);
    CAROWN.all = v2 && 'allv2' in j ? !!j.allv2 : CAR_ALL_DEFAULT;
    if (j.color) Object.assign(CAROWN.color, j.color);
    if (v2 && j.curId && CAR_ROSTER.some(d => d.id === j.curId)) CARSEL.cur = carIndex(j.curId);
    if (!v2) CAROWN.reset = 1;
  }
  if (typeof window != 'undefined' && window.__testK1 && !j) {
    CAROWN.owned.k1 = true;
    CARSEL.cur = carIndex('k1');
  }
  if (typeof STORY != 'undefined' && typeof storyLoad == 'function' && !STORY.on && !STORY._ld) {
    STORY._ld = 1;
    storyLoad();
  }
  if (typeof STORY != 'undefined' && STORY.cars)
    for (const id in STORY.cars) if (CAR_ROSTER.some(d => d.id === id)) CAROWN.owned[id] = true;
  /* (batch 77) a save from before the fix kept the car you drove BEFORE your newest story car: you are put in the story car once (if it is the faster one) */
  if (j && !j.f77 && typeof STORY != 'undefined' && STORY.car && CAROWN.owned[STORY.car]) {
    const si = carIndex(STORY.car);
    if (CAR_ROSTER[si] && CAR_ROSTER[si].id == STORY.car && carRank(si) > carRank(CARSEL.cur)) CARSEL.cur = si;
  }
  if (!carOwned(CARSEL.cur)) CARSEL.cur = carIndex('cc_h_warden');
  carSave();
}
/* (batch 71) THE CAR LADDER: every car has a rank, slowest to fastest (top speed, nudged by 0-100 km/h). You may buy a car up to TWO rungs above the best car you own; the rest are LOCKED.
   (and no higher than two rungs per event you have won). Prices climb with the rank (2,500 + 18 x rank^2: about 4,500 for the 3rd car, 19,000 for the 30th, 59,000 for the fastest). Everything you are given counts the same way (the story's cars). */
let _CR = null;
function carRanks() {
  if (_CR && _CR.length == CAR_ROSTER.length) return _CR;
  const sc = d => d.real.top * (1 + 0.12 * (4 / d.real.t100 - 1));
  const idx = CAR_ROSTER.map((d, i) => i).sort((a, b) => sc(CAR_ROSTER[a]) - sc(CAR_ROSTER[b]) || a - b);
  _CR = new Array(CAR_ROSTER.length);
  idx.forEach((ci, r) => (_CR[ci] = r));
  return _CR;
}
const carRank = i => carRanks()[i];
function carBest() {
  let b = 0;
  CAR_ROSTER.forEach((d, i) => {
    if (CAROWN.owned[d.id]) b = Math.max(b, carRank(i));
  });
  return b;
}
/* and how high your wins let you go: two rungs for every event you have won (a race or a gold medal, an escape), so money alone cannot rush you up the ladder */
function carWins() {
  let n = 0;
  if (typeof EV != 'undefined' && EV.rec)
    for (const k in EV.rec) {
      if (k == 'street') continue;
      const r = EV.rec[k];
      if (r && ((r.m | 0) >= 3 || (r.done | 0) > 0)) n++;
    }
  return n;
}
const carCap = () => 2 * carWins();
/* (batch 74) THE STORY TIERS: the ladder is cut into five tiers, one per chapter. The best car of each tier is a STORY CAR: never for sale, it is the prize at the end of its chapter
   (1 Surge Sport, 2 Kestrel RS, 3 Nightshade Super, 4 Stag Zero, 5 Veyra, the best car in the game). The other cars of a tier can be bought once you have reached its chapter. */
const CAR_EXCL = {cc_n_nitro: 1, k3: 2, cc_h_widow: 3, s2: 4, h2: 5},
  CAR_TIER_TOP = [10, 21, 34, 45, 56];
function carChaptersDone() {
  if (typeof STORY == 'undefined') return 0;
  if (!STORY._ld && typeof storyLoad == 'function') {
    STORY._ld = 1;
    if (!STORY.on) storyLoad();
  }
  return Math.max(0, Math.min(5, STORY.ch - 1 + (STORY.done ? 1 : 0)));
}
const carTierCap = () => CAR_TIER_TOP[Math.min(4, carChaptersDone())];
const carReach = i =>
  CAROWN.all ||
  carOwned(i) ||
  (!CAR_EXCL[CAR_ROSTER[i].id] && carRank(i) <= carBest() + 2 && carRank(i) <= carCap() && carRank(i) <= carTierCap());
function carNextName() {
  const r = carRanks(),
    b = carBest();
  const i = r.indexOf(b + 1);
  return i >= 0 ? CAR_ROSTER[i].name : '';
}
function carSave() {
  try {
    localStorage.setItem(
      CAROWN.key,
      JSON.stringify({
        owned: CAROWN.owned,
        all: CAROWN.all,
        color: CAROWN.color,
        allv2: CAROWN.all,
        curId: (CAR_ROSTER[CARSEL.cur] || {}).id,
        f77: 1,
        prog: 2
      })
    ); /* (batch 77) prog:2 was never written, so every visit read the save as one from before the ladder and reset the garage to the Warden */
  } catch (e) {}
}
const carOwned = i => CAROWN.all || !!CAROWN.owned[CAR_ROSTER[i].id];
/* the hook for the earning system: call this when a car has been earned or bought */
function carUnlock(id) {
  if (CAR_ROSTER.some(d => d.id == id)) {
    CAROWN.owned[id] = true;
    carSave();
    if (ECON.onCarUnlock) ECON.onCarUnlock(id);
    return true;
  }
  return false;
}
const carPaintOf = i => {
  const k = CAROWN.color[CAR_ROSTER[i].id] | 0;
  return k > 0 ? CAR_PAINTS[k] : null;
};
/* the figures a car is described by, as 0..1 bars */
function carStats(d) {
  const r = upgReal(d),
    I = UNITS.imp;
  return [
    ['TOP SPEED', _cl((r.top - 240) / 200, 0.05, 1), fmtKmh(r.top)],
    ['ACCEL', _cl((4.9 - r.t100) / 2.8, 0.05, 1), I ? (r.t100 * 0.955).toFixed(1) + ' s to 60' : r.t100.toFixed(1) + ' s to 100'],
    ['GRIP', _cl((r.lat - 0.9) / 0.65, 0.05, 1), r.lat.toFixed(2) + ' g'],
    ['BRAKES', _cl((41 - r.brk) / 18, 0.05, 1), I ? Math.round(r.brk * 0.933 * 3.281) + ' ft from 60' : Math.round(r.brk) + ' m from 100'],
    ['LIGHTNESS', _cl((2000 - r.kg) / 1500, 0.05, 1), fmtMass(r.kg)]
  ];
} /* (batch 21: miles or kilometres) */
const DRV = {RR: 'rear-engine RWD', MR: 'mid-engine RWD', FR: 'front-engine RWD', AWD: 'AWD', RWD: 'RWD'};
function menuOpen() {
  if (MENU.open) return;
  MENU.open = 1;
  MENU.tab = 0;
  MENU.userCam = 0;
  MENU.camP = 0;
  MENU.camD = 8.4;
  MENU.prevEnv = ENV.name;
  envApply('studio');
  MENU.i = CARSEL.cur;
  MENU.t = 0;
  MENU.pi = CARSEL.cur;
  UI.stickT = null;
  IN.thr = IN.brk = IN.hand = IN.nitro = 0;
}
function menuPreview(i) {
  MENU.i = _cl(i, 0, CAR_ROSTER.length - 1);
  if (MENU.i != CARM.idx) {
    carInstall(CAR_ROSTER[MENU.i], carPaintOf(MENU.i));
    CARM.idx = MENU.i;
  }
}
function menuClose() {
  if (MENU.garage && MENU.open) {
    garageLeave();
    return;
  }
  menuCloseNow();
} /* (batch 19: out of the garage through the fade) */
function menuCloseNow() {
  if (!MENU.open) return;
  MENU.garage = null;
  MENU.open = 0;
  if (MENU.prevEnv) envApply(MENU.prevEnv);
  if (CARM.idx != CARSEL.cur) {
    carInstall(CAR_ROSTER[CARSEL.cur], carPaintOf(CARSEL.cur));
    CARM.idx = CARSEL.cur;
  }
}
function menuChoose() {
  const i = MENU.i;
  if (typeof storyGuided == 'function' && storyGuided() && !STORY.cars[CAR_ROSTER[i].id]) {
    safeToast('WIN YOUR FIRST RACE FIRST', 2.6);
    return;
  }
  /* (batch 58/63) */ if (!carOwned(i) && !carReach(i)) {
    const need = Math.ceil(carRank(i) / 2) - carWins(),
      ex = CAR_EXCL[CAR_ROSTER[i].id];
    if (ex) {
      safeToast('STORY CAR  ·  WIN IT AT THE END OF CHAPTER ' + ex, 3);
      return;
    }
    if (carRank(i) > carTierCap()) {
      const t = CAR_TIER_TOP.findIndex(v => carRank(i) <= v);
      safeToast('LOCKED  ·  REACH CHAPTER ' + (t + 1) + ' OF THE STORY TO BUY THIS', 3);
      return;
    }
    safeToast(
      carRank(i) > carCap()
        ? 'LOCKED  ·  WIN ' + need + ' MORE EVENT' + (need > 1 ? 'S' : '') + ' TO GET THIS HIGH'
        : 'LOCKED  ·  BUY YOUR WAY UP: NEXT IS THE ' + carNextName().toUpperCase(),
      3
    );
    return;
  }
  if (!carOwned(i)) {
    const id = CAR_ROSTER[i].id,
      p = ECON.carPrice(id);
    if (ECON.buyCar(id)) safeToast('BOUGHT  -' + evMoney(p), 2.6);
    else {
      safeToast('NEED ' + evMoney(p) + '  (you have ' + evMoney(ECON.money) + ')', 2.6);
      return;
    }
  }
  carSelect(i);
  CARM.idx = i;
  carInstall(CAR_ROSTER[i], carPaintOf(i));
  if (typeof STORY != 'undefined' && STORY.on) {
    STORY.freeCar = i;
    STORY.prevCar = null;
  }
  carSave();
  safeToast(CAR_ROSTER[i].name + ' selected', 2);
  menuClose();
}
function menuPaint(k) {
  const id = CAR_ROSTER[MENU.i].id;
  CAROWN.color[id] = k;
  carInstall(CAR_ROSTER[MENU.i], carPaintOf(MENU.i));
  CARM.idx = MENU.i;
  carSave();
}
function menuUnlockAll() {
  CAROWN.all = !CAROWN.all;
  carSave();
}
/* the camera: round the car, a little above */
/* (batch 21) it turns slowly round the car until you drag: then it goes where you drag it (round and up and down; the mouse wheel moves it in and out) */
function menuCam(dt) {
  MENU.t += dt;
  if (!MENU.userCam) MENU.camA = MENU.t * 0.42 + 0.7;
  const a = MENU.camA,
    p = MENU.camP || 0,
    d = MENU.camD || 8.4,
    x = C.x + Math.sin(a) * d * Math.cos(p),
    z = C.z + Math.cos(a) * d * Math.cos(p);
  CAM.x = x;
  CAM.z = z;
  CAM.y = C.y + 1.25 + Math.sin(p) * d;
  CAM.tx = C.x + Math.cos(a) * 2.5;
  CAM.tz = C.z - Math.sin(a) * 2.5;
  CAM.ty = C.y + 0.5;
  CAM.fov = 0.62;
}
/* layout and drawing share one function: it returns the buttons. Everything is placed top to bottom in units of u (the button size), so it fits a 375 px high phone. */
function menuLayout(W_, H_, u) {
  const b = [],
    m = u * 0.3,
    pw = Math.min(W_ * 0.47, u * 8.4),
    px = W_ - pw - m,
    py = m,
    ph = H_ - m * 2,
    add = (id, x, y, w, h, act) => b.push({id, x, y, w, h, act});
  add('prev', m, H_ * 0.5 - u * 0.45, u * 0.9, u * 0.9, () => menuPreview(MENU.i - 1));
  add('next', W_ - pw - m * 2 - u * 0.9, H_ * 0.5 - u * 0.45, u * 0.9, u * 0.9, () => menuPreview(MENU.i + 1));
  const x0 = px + m,
    iw = pw - m * 2;
  let y = py + u * 1.34;
  const L = {px, py, pw, ph, m, x0, iw};
  L.stats = y;
  y += u * 0.27 * 5 + u * 0.3;
  L.dotsLabel = y;
  y += u * 0.08;
  const gs = u * 0.26,
    gap = (iw - 15 * gs) / 14;
  L.gy = y;
  for (let k = 0; k < CAR_ROSTER.length; k++)
    add('dot' + k, x0 + (k % 15) * (gs + gap), y + ((k / 15) | 0) * (gs + u * 0.05), gs, gs, () => menuPreview(k));
  L.gs = gs;
  y += Math.ceil(CAR_ROSTER.length / 15) * (gs + u * 0.05) + u * 0.18;
  L.paintLabel = y;
  y += u * 0.08;
  L.sy = y;
  for (let k = 0; k < CAR_PAINTS.length; k++) add('paint' + k, x0 + k * (u * 0.385), y, u * 0.34, u * 0.34, () => menuPaint(k));
  y += u * 0.5;
  {
    const hw2 = (iw - m) / 2;
    add('all', x0, y, hw2, u * 0.34, () => menuUnlockAll());
    add('hnd', x0 + hw2 + m, y, hw2, u * 0.34, () => {
      physSetClassic(!PHYS.classic);
      safeToast('Handling: ' + (PHYS.classic ? 'CLASSIC (the old one)' : 'NEW'), 2.5);
    });
  }
  y += u * 0.42;
  L.by = y;
  if (MENU.garage) {
    const bw = (iw - m * 2) / 3;
    add('select', x0, y, bw, u * 0.5, () => menuChoose());
    add('upg', x0 + bw + m, y, bw, u * 0.5, () => {
      MENU.tab = 1;
    });
    add('close', x0 + (bw + m) * 2, y, bw, u * 0.5, () => menuClose());
  } /* (batch 20: UPGRADES, in a garage) */ else {
    const bw = (iw - m) / 2;
    add('select', x0, y, bw, u * 0.5, () => menuChoose());
    add('close', x0 + bw + m, y, bw, u * 0.5, () => menuClose());
  }
  L.b = b;
  return L;
}
function menuDraw(c, W_, H_, u) {
  if (MENU.tab == 1) {
    upgDraw(c, W_, H_, u);
    return;
  }
  const L = menuLayout(W_, H_, u),
    d = CAR_ROSTER[MENU.i],
    own = carOwned(MENU.i),
    cur = MENU.i == CARSEL.cur;
  MENU.btns = L.b;
  c.save();
  holoPanel(c, L.px, L.py, L.pw, L.ph, u * 0.24, 0.62);
  c.textAlign = 'left';
  if (MENU.garage) {
    c.font = dLcd(u * 0.3);
    const gt = MENU.garage.toUpperCase(),
      gw = c.measureText(gt).width + u * 0.6;
    dLcdBox(c, u * 0.3, u * 0.3, gw, u * 0.55, u * 0.08);
    dLcdText(c, gt, u * 0.6, u * 0.3 + u * 0.39, u * 0.3);
    c.font = dLcd(u * 0.26);
    const mt = evMoney(ECON.money),
      mw = c.measureText(mt).width + u * 0.5;
    dLcdBox(c, u * 0.3, u * 0.95, mw, u * 0.46, u * 0.07);
    dLcdText(c, mt, u * 0.55, u * 0.95 + u * 0.33, u * 0.26);
  } /* (batch 21: your money under the garage name) */
  const x0 = L.x0,
    fs = (f, w) => (w || 700) + ' ' + Math.round(u * f) + 'px ' + UIF;
  c.fillStyle = '#fff';
  c.font = fs(0.5, 800);
  {
    const wmax = L.iw - u * 1.5,
      wn = c.measureText(d.name).width;
    if (wn > wmax) c.font = fs((0.5 * wmax) / wn, 800);
  }
  c.fillText(d.name, x0, L.py + u * 0.62);
  /* a long name shrinks so it never runs into the OWNED label */ c.fillStyle = 'rgba(255,255,255,.65)';
  c.font = fs(0.21);
  c.fillText(d.cls, x0, L.py + u * 0.9);
  c.fillText(
    MENU.i + 1 + ' / ' + CAR_ROSTER.length + '   ·   ' + Math.round(d.real.hp) + ' hp  ·  ' + DRV[d.real.drive],
    x0,
    L.py + u * 1.16
  );
  c.textAlign = 'right';
  c.fillStyle = own ? (cur ? '#7dffb0' : '#9cc8ff') : '#ff9a4a';
  c.font = fs(0.26, 800);
  c.fillText(
    own
      ? cur
        ? 'YOUR CAR'
        : 'OWNED'
      : CAR_EXCL[d.id]
        ? 'STORY · CH ' + CAR_EXCL[d.id]
        : carReach(MENU.i)
          ? evMoney(ECON.carPrice(d.id))
          : 'LOCKED',
    L.px + L.pw - L.m,
    L.py + u * 0.62
  );
  c.textAlign = 'left';
  /* the figures */
  const st = carStats(d),
    bx = x0 + L.iw * 0.3,
    bw = L.iw * 0.3,
    tx = x0 + L.iw * 0.64;
  let y = L.stats + u * 0.14;
  for (const [n, v, t] of st) {
    c.fillStyle = 'rgba(255,255,255,.7)';
    c.font = fs(0.19);
    c.fillText(n, x0, y);
    c.fillStyle = 'rgba(255,255,255,.12)';
    rr(c, bx, y - u * 0.16, bw, u * 0.15, u * 0.05);
    c.fill();
    c.fillStyle = DASH.amber;
    rr(c, bx, y - u * 0.16, Math.max(u * 0.1, bw * v), u * 0.15, u * 0.05);
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.85)';
    c.font = fs(0.18);
    c.fillText(t, tx, y);
    y += u * 0.27;
  }
  c.fillStyle = 'rgba(255,255,255,.5)';
  c.font = fs(0.18);
  c.fillText('CARS  (green = yours)', x0, L.dotsLabel);
  for (let k = 0; k < CAR_ROSTER.length; k++) {
    const bt = L.b.find(q => q.id == 'dot' + k),
      o = carOwned(k);
    c.fillStyle = k == MENU.i ? '#fff' : o ? '#4be07a' : carReach(k) ? 'rgba(255,190,90,.75)' : 'rgba(255,255,255,.18)';
    c.beginPath();
    c.arc(bt.x + bt.w / 2, bt.y + bt.h / 2, k == MENU.i ? bt.w * 0.55 : bt.w * 0.38, 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(255,255,255,.5)';
  c.font = fs(0.18);
  {
    const kk = CAROWN.color[d.id] | 0,
      fn = CAR_FIN_NAME[kk > 0 ? CAR_PAINTS[kk].fin | 0 : d.fin | 0] || 'SOLID';
    c.fillText('PAINT  \u00b7  ' + fn, x0, L.paintLabel);
  }
  for (let k = 0; k < CAR_PAINTS.length; k++) {
    const bt = L.b.find(q => q.id == 'paint' + k),
      pc = CAR_PAINTS[k] || d.paint,
      sel = (CAROWN.color[d.id] | 0) == k;
    c.fillStyle = 'rgb(' + pc[0] + ',' + pc[1] + ',' + pc[2] + ')';
    c.beginPath();
    c.arc(bt.x + bt.w / 2, bt.y + bt.h / 2, bt.w / 2, 0, TAU);
    c.fill();
    c.strokeStyle = sel ? '#fff' : 'rgba(255,255,255,.35)';
    c.lineWidth = sel ? 2.5 : 1;
    c.stroke();
  }
  const sb = L.b.find(q => q.id == 'all');
  c.fillStyle = CAROWN.all ? '#4be07a' : 'rgba(255,255,255,.18)';
  rr(c, sb.x, sb.y, sb.w, sb.h, u * 0.1);
  c.fill();
  c.fillStyle = CAROWN.all ? '#102016' : 'rgba(255,255,255,.85)';
  c.font = fs(0.19, 700);
  c.textAlign = 'center';
  c.fillText(CAROWN.all ? 'ALL CARS UNLOCKED' : 'UNLOCK ALL CARS', sb.x + sb.w / 2, sb.y + sb.h * 0.68);
  {
    const hb = L.b.find(q => q.id == 'hnd');
    c.fillStyle = PHYS.classic ? DASH.amber : 'rgba(255,255,255,.18)';
    rr(c, hb.x, hb.y, hb.w, hb.h, u * 0.1);
    c.fill();
    c.fillStyle = PHYS.classic ? '#201408' : 'rgba(255,255,255,.85)';
    c.fillText('HANDLING: ' + (PHYS.classic ? 'CLASSIC' : 'NEW'), hb.x + hb.w / 2, hb.y + hb.h * 0.68);
  }
  for (const id of ['select', 'close']) {
    const bt = L.b.find(q => q.id == id),
      sel = id == 'select';
    const canB = carReach(MENU.i) && ECON.money >= ECON.carPrice(d.id);
    c.fillStyle = sel && (own || canB) ? DASH.amber : 'rgba(255,255,255,.18)';
    rr(c, bt.x, bt.y, bt.w, bt.h, u * 0.14);
    c.fill();
    c.fillStyle = sel && (own || canB) ? '#111' : '#fff';
    c.font = fs(0.26, 800);
    c.fillText(sel ? (own ? (cur ? 'DRIVE IT' : 'DRIVE THIS') : canB ? 'BUY' : 'LOCKED') : 'BACK', bt.x + bt.w / 2, bt.y + bt.h * 0.66);
  }
  {
    const bt = L.b.find(q => q.id == 'upg');
    if (bt) {
      const dd = dKey(c, bt.x, bt.y, bt.w, bt.h, u * 0.14, DASH.press.upg && performance.now() - DASH.press.upg < 160);
      c.fillStyle = own ? DASH.ink : '#6f6c66';
      c.font = fs(0.24, 800);
      c.textAlign = 'center';
      c.fillText('UPGRADES', bt.x + bt.w / 2, bt.y + bt.h * 0.66 + dd);
    }
  }
  if (!own) {
    c.fillStyle = '#ff9a4a';
    c.font = fs(0.18);
    c.fillText('You have ' + evMoney(ECON.money) + '  -  win events to earn more', L.px + L.pw / 2, L.by + u * 0.66);
  }
  /* the arrows next to the car */
  c.textAlign = 'center';
  for (const id of ['prev', 'next']) {
    const bt = L.b.find(q => q.id == id);
    c.fillStyle = 'rgba(8,10,16,.55)';
    c.beginPath();
    c.arc(bt.x + bt.w / 2, bt.y + bt.h / 2, bt.w / 2, 0, TAU);
    c.fill();
    c.fillStyle = '#fff';
    c.font = fs(0.55, 800);
    c.fillText(id == 'prev' ? '‹' : '›', bt.x + bt.w / 2, bt.y + bt.h * 0.72);
  }
  c.restore();
}
function menuTap(x, y) {
  for (let k = MENU.btns.length - 1; k >= 0; k--) {
    const b = MENU.btns[k];
    if (x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4) {
      DASH.press[b.id] = performance.now();
      b.act();
      return true;
    }
  }
  return false;
}
function menuKey(code) {
  if (code == 'Escape' || code == 'KeyC') menuClose();
  else if (code == 'ArrowLeft') menuPreview(MENU.i - 1);
  else if (code == 'ArrowRight') menuPreview(MENU.i + 1);
  else if (code == 'Enter' || code == 'Space') menuChoose();
}
