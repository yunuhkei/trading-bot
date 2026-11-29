'use strict';
/* ===== batch 10: events, records and money =====
   EVENTS start from markers on the map (drive into one and stop: a card offers it) or from a garage (park on your garage's pad: the card lists every event; choosing one takes you to its start).
   TIME TRIALS: a route between two places along the roads, checkpoints every 300 m (gates of light), the route drawn on the road and the minimap, a 3-2-1 start, bronze / silver / gold times,
     the ghost of your best run (the same car only), no police while it runs.
   TAKEDOWN (batch 27, was ROAD RAGE): a pack of racers sets off ahead of you; wreck as many as you can before they get away; +5 s a takedown; no police.
   ESCAPE THE COPS: you start with 2 to 5 stars and a clock; lose them (heat back to 0) before it runs out. Busted, wrecked or out of time: failed.
   MONEY (ECON in 63_safe.js): events pay (a medal pays its full prize the first time it is won, then the difference when you beat it, and a tenth of the prize for a repeat), it buys cars (the car menu) and
   garages (park on a locked garage's pad), and BUSTED costs 8 % of it (at most 10,000). Records (best times, medals, the ghost) are saved in localStorage. */
const EV = {list: [], run: null, card: null, btns: [], dismiss: null, rec: {}, key: 'racer.events', t: 0, res: null, pending: null};
const EV_DEF = [
  {id: 't_ring', diff: 2, type: 'trial', name: 'Ring Sprint', from: ['ring', 0.3], to: ['ring', 0.62]},
  {id: 't_desert', diff: 2, type: 'trial', name: 'Desert Dash', from: ['eh', 0.08], to: ['barp', 0.5]},
  {id: 't_canyon', diff: 3, type: 'trial', name: 'Canyon Climb', from: ['cyr', 0.04], to: ['rim', 0.5]},
  {id: 't_north', diff: 2, type: 'trial', name: 'Northern Line', from: ['nt1', 0.06], to: ['nt2', 0.94]},
  {id: 't_coast', diff: 3, type: 'trial', name: 'Coast Highway', from: ['cr', 0.08], to: ['btp', 0.5]},
  {id: 't_pass', diff: 1, type: 'trial', name: 'Mountain Pass', from: ['nh1', 0.08], to: ['bigp', 0.5]},
  {id: 't_vegas', diff: 1, type: 'trial', name: 'Vegas Run', from: ['sh3', 0.88], to: ['vegm', 0.99]},
  {id: 't_south', diff: 1, type: 'trial', name: 'Southern Cross', from: ['sh', 0.12], to: ['sh', 0.88]},
  /* (batch 27) longer clocks: getting away now means a mile between you and the nearest police car */
  {id: 'e_2', type: 'escape', name: 'Hot Pursuit', stars: 2, secs: 180, from: ['ring', 0.55]},
  {id: 'e_3', type: 'escape', name: 'Roadblocks', stars: 3, secs: 210, from: ['bv', 0.5]},
  {id: 'e_4', type: 'escape', name: 'Eye in the Sky', stars: 4, secs: 240, from: ['eh', 0.55]},
  {id: 'e_5', type: 'escape', name: 'Most Wanted', stars: 5, secs: 280, from: ['sfp', 0.3]},
  /* (batch 27) TAKEDOWN (type 'rage'; it replaced ROAD RAGE, which counted any traffic you wrecked): a pack of 6 AI racers sets off ahead of you along a route; wreck as many as you can
    before they reach the end of it or the clock runs out; every takedown adds 5 s; medals by the number taken down */
  {
    id: 'k_ring',
    diff: 3,
    type: 'rage',
    name: 'Takedown: The Ring',
    secs: 150,
    goals: [2, 4, 6],
    prize: 7000,
    n: 6,
    from: ['ring', 0.2],
    to: ['ring', 0.7]
  },
  {
    id: 'k_coast',
    diff: 2,
    type: 'rage',
    name: 'Takedown: Coast',
    secs: 150,
    goals: [2, 4, 6],
    prize: 7000,
    n: 6,
    from: ['cr', 0.1],
    to: ['btp', 0.5]
  },
  {
    id: 'k_south',
    diff: 1,
    type: 'rage',
    name: 'Takedown: Southern Cross',
    secs: 160,
    goals: [2, 4, 6],
    prize: 8000,
    n: 6,
    from: ['sh', 0.1],
    to: ['sh', 0.88]
  },
  /* batch 12: RACES against 4 AI racers (prizes for 1st / 2nd / 3rd) and DEATH RACES against 5 that ram you (points for every racer you wreck and for your place) */
  {id: 'x_coast', diff: 3, type: 'race', name: 'Coast Race', from: ['cr', 0.15], to: ['btp', 0.5], n: 4, prize: 9000},
  {id: 'x_desert', diff: 2, type: 'race', name: 'Desert Race', from: ['eh', 0.15], to: ['barp', 0.75], n: 4, prize: 8000},
  {id: 'x_north', diff: 1, type: 'race', name: 'Northern Race', from: ['nt1', 0.12], to: ['nt2', 0.94], n: 4, prize: 8000},
  {
    id: 'd_ring',
    diff: 3,
    type: 'death',
    name: 'Death Race: The Ring',
    from: ['ring', 0.36],
    to: ['ring', 0.66],
    n: 5,
    prize: 12000,
    goals: [1000, 2000, 3200]
  },
  {
    id: 'd_south',
    diff: 2,
    type: 'death',
    name: 'Death Race: Southern Cross',
    from: ['sh', 0.18],
    to: ['sh', 0.9],
    n: 5,
    prize: 10000,
    goals: [1000, 2000, 3200]
  }
];
/* (batch 54) MORE EVENTS, in every city and town and all over the east side: each starts in a town (on its main street) and runs to another */
{
  const P = n => (PLACES.find(q => q.name == n) || {}).road,
    UZ = {},
    FR = [0.5, 0.22, 0.78, 0.36, 0.64, 0.1, 0.9],
    E = (id, type, name, diff, a, b, x) => {
      const k = (UZ[a] = (UZ[a] || 0) + 1);
      EV_DEF.push(Object.assign({id, type, name, diff, from: [P(a), FR[(k - 1) % FR.length]], to: b ? [P(b), 0.5] : undefined}, x || {}));
    }; /* several events in one town start at different points along its main street */
  const RC = {n: 4},
    DR = {n: 5, goals: [1000, 2000, 3200]},
    TK = secs => ({secs, goals: [2, 4, 6], n: 6});
  /* races */
  E('x_vegas', 'race', 'Vegas Strip Circuit', 2, 'Las Vegas', 'Barstow', Object.assign({prize: 12000, laps: 4}, RC));
  E('x_mojave', 'race', 'Mojave Run', 1, 'Mojave Works', 'Indio', Object.assign({prize: 6000}, RC));
  E('x_hesp', 'race', 'Hesperia Dash', 2, 'Hesperia', 'Palm Springs', Object.assign({prize: 8500}, RC));
  E('x_bishop', 'race', 'Bishop Descent', 3, 'Bishop', 'Tahoe', Object.assign({prize: 12000}, RC));
  E('x_down', 'race', 'Downtown Grand Prix', 2, 'Downtown', 'San Jose', Object.assign({prize: 13000, laps: 3}, RC));
  E('x_harbor', 'race', 'Harbor Circuit', 1, 'Harbor', 'The Valley', Object.assign({prize: 8000, laps: 5}, RC));
  E('x_fresno', 'race', 'Fresno Express', 1, 'Fresno', 'Big Pines', Object.assign({prize: 6000}, RC));
  E('x_pacif', 'race', 'Pacifica Coast Run', 2, 'Pacifica', 'Gilroy', Object.assign({prize: 8000}, RC));
  E('x_sacra', 'race', 'Sacramento Night Run', 3, 'Sacramento', 'Hesperia', Object.assign({prize: 13000}, RC));
  E('x_palm', 'race', 'Palm Springs Loop', 1, 'Palm Springs', 'Harbor', Object.assign({prize: 8000, laps: 4}, RC));
  /* death races */
  E('d_vegas', 'death', 'Death Race: Vegas', 3, 'Las Vegas', 'Mojave Works', Object.assign({prize: 14000}, DR));
  E('d_barst', 'death', 'Death Race: Barstow', 2, 'Barstow', 'Hesperia', Object.assign({prize: 11000}, DR));
  E('d_down', 'death', 'Death Race: Downtown', 1, 'Downtown', 'Pacifica', Object.assign({prize: 8000}, DR));
  E('d_indio', 'death', 'Death Race: Indio', 2, 'Indio', 'Harbor', Object.assign({prize: 11000}, DR));
  E('d_sanj', 'death', 'Death Race: San Jose', 3, 'San Jose', 'Fresno', Object.assign({prize: 14000}, DR));
  /* takedowns */
  E('k_vegas', 'rage', 'Takedown: Las Vegas', 2, 'Las Vegas', 'Indio', Object.assign({prize: 8000}, TK(150)));
  E('k_barst', 'rage', 'Takedown: Barstow', 1, 'Barstow', 'Mojave Works', Object.assign({prize: 6000}, TK(150)));
  E('k_sanj', 'rage', 'Takedown: San Jose', 2, 'San Jose', 'Sacramento', Object.assign({prize: 8000}, TK(150)));
  E('k_gilroy', 'rage', 'Takedown: Gilroy', 1, 'Gilroy', 'Santa Cruz', Object.assign({prize: 6000}, TK(150)));
  E('k_tahoe', 'rage', 'Takedown: Tahoe', 3, 'Tahoe', 'Bishop', Object.assign({prize: 10000}, TK(160)));
  E('k_valley', 'rage', 'Takedown: The Valley', 2, 'The Valley', 'Palm Springs', Object.assign({prize: 8000}, TK(150)));
  /* time trials */
  E('t_strip', 'trial', 'Desert Loop', 2, 'Barstow', 'Las Vegas');
  E('t_valley', 'trial', 'Valley Sprint', 1, 'The Valley', 'Downtown');
  E('t_scruz', 'trial', 'Santa Cruz Climb', 1, 'Santa Cruz', 'Gilroy');
  E('t_bishop', 'trial', 'Bishop Pass', 3, 'Bishop', 'Sacramento');
  E('t_indio', 'trial', 'Indio Dash', 1, 'Indio', 'Hesperia');
  E('t_hesp', 'trial', 'Hesperia Hills', 2, 'Hesperia', 'Barstow');
  E('t_harbor', 'trial', 'Harbor Line', 2, 'Harbor', 'Mojave Works');
  /* escapes */
  E('e_vegas', 'escape', 'Vegas Heat', 3, 'Las Vegas', null, {stars: 4, secs: 240});
  E('e_barst', 'escape', 'Barstow Bust', 2, 'Barstow', null, {stars: 3, secs: 210});
  E('e_harbor', 'escape', 'Harbor Chase', 1, 'Harbor', null, {stars: 2, secs: 180});
  E('e_fresno', 'escape', 'Fresno Fugitive', 2, 'Fresno', null, {stars: 3, secs: 210});
  E('e_tahoe', 'escape', 'Tahoe Run', 1, 'Tahoe', null, {stars: 2, secs: 180});
  E('e_mojave', 'escape', 'Mojave Manhunt', 3, 'Mojave Works', null, {stars: 5, secs: 280});
}
const EV_FXC = {trial: [1, 0.75, 0.2], rage: [0.7, 0.3, 1], race: [0.2, 0.6, 1], death: [1, 0.3, 0.15], escape: [1, 0.2, 0.2]},
  EV_ESC_PAY = [0, 0, 4000, 8000, 15000, 25000],
  EV_MEDAL = ['', 'BRONZE', 'SILVER', 'GOLD'],
  EV_MCOL = ['#aaa', '#d08a4a', '#cfd6e0', '#ffd23a'];
function evLoad() {
  try {
    EV.rec = JSON.parse(localStorage.getItem(EV.key) || '{}') || {};
  } catch (e) {
    EV.rec = {};
  }
}
function evSave() {
  try {
    localStorage.setItem(EV.key, JSON.stringify(EV.rec));
  } catch (e) {}
}
const evFmt = t => {
  t = Math.max(0, t);
  const m = Math.floor(t / 60),
    s = t - m * 60;
  return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2);
};
const evMoney = n => '$' + Math.round(n).toLocaleString('en-US');
/* a point on a road (fraction f along it), the heading along it, a little to the right of the centre (the lane you drive in) */
function evAt(id, f) {
  const r = ROADS.find(q => q.id == id);
  if (!r) return null;
  const i = Math.max(2, Math.min(r.n - 3, Math.round(f * (r.closed ? r.n : r.n - 1)))),
    t = _tan(r, i),
    yaw = Math.atan2(t[0], -t[1]),
    o = r.style == 1 || r.style == 4 ? r.hw * 0.55 : r.hw * 0.4;
  return {x: r.X[i] + Math.cos(yaw) * o, z: r.Z[i] + Math.sin(yaw) * o, y: r.Y[i], yaw, ri: ROADS.indexOf(r), i};
}
/* a route along the roads from a start (position and heading) to a point */
function evRoute(s, gx, gz) {
  const sn = navSnap(s.x, s.z, 40);
  if (!sn) return null;
  const la = navLane(sn, s.x, s.z, Math.sin(s.yaw), -Math.cos(s.yaw));
  if (!la) return null;
  const g = navSnap(gx, gz, 80);
  if (!g) return null;
  const e = la.e,
    u0 = e.closed ? (la.u + 2) % e.n : Math.min(e.n - 1, la.u + 2),
    ch = navAStar(e, u0, {ri: g.ri, i: g.i, x: g.x, z: g.z}, 60000, 260);
  /* (batch 54) event routes avoid sharp junction turns: a 90-degree turn costs as much as ~290 m more road */ return ch
    ? navPolyline(ch)
    : null;
}
/* the medal times come from the route itself: the time of a good driver who takes every bend at 9.5 m/s2 of grip, never goes over 72 m/s, pulls away at 6 m/s2 and brakes at 11 */
function evRefTime(R, cap) {
  cap = cap || 72;
  const n = R.n,
    p = R.pts,
    v = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 4),
      b = Math.min(n - 1, i + 4),
      c = Math.min(n - 1, i + 8);
    const h1 = Math.atan2(p[b * 3] - p[a * 3], p[b * 3 + 2] - p[a * 3 + 2]),
      h2 = Math.atan2(p[c * 3] - p[b * 3], p[c * 3 + 2] - p[b * 3 + 2]),
      ds = Math.max(1, R.S[c] - R.S[a]),
      k = Math.abs(angd(h2, h1)) / ds;
    v[i] = Math.min(cap, k > 1e-4 ? Math.sqrt(9.5 / k) : cap);
  }
  v[0] = 0;
  for (let i = 1; i < n; i++) {
    const ds = R.S[i] - R.S[i - 1];
    v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * 6 * ds));
  }
  for (let i = n - 2; i >= 0; i--) {
    const ds = R.S[i + 1] - R.S[i];
    v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * 11 * ds));
  }
  let t = 0;
  for (let i = 1; i < n; i++) {
    const ds = R.S[i] - R.S[i - 1];
    t += ds / Math.max(2, (v[i] + v[i - 1]) / 2);
  }
  return t;
}
/* (batch 83) LONGER RACES. A lap race goes round a town's boulevard (a closed road) d.laps times, in the right-hand lane. A point-to-point race or death race shorter than 5.5 km
   carries on through another town further along (one or two more legs, each a new route from where the last ended), so a race lasts 2.5-4 minutes, long enough to fight the racers. */
function evLapRoute(d, s) {
  const r = ROADS.find(q => q.id == d.from[0]);
  if (!r || !r.closed) return null;
  let i0 = 0,
    bd = 1e18;
  for (let i = 0; i < r.n; i++) {
    const q = (r.X[i] - s.x) ** 2 + (r.Z[i] - s.z) ** 2;
    if (q < bd) {
      bd = q;
      i0 = i;
    }
  }
  const t0 = _tan(r, i0),
    dir = t0[0] * Math.sin(s.yaw) - t0[1] * Math.cos(s.yaw) >= 0 ? 1 : -1,
    off = r.hw * 0.45,
    P = [];
  for (let l = 0; l < d.laps; l++)
    for (let k = 0; k < r.n; k++) {
      const i = (((i0 + dir * k) % r.n) + r.n) % r.n,
        t = _tan(r, i),
        tx = t[0] * dir,
        tz = t[1] * dir;
      P.push(r.X[i] + -tz * off, r.Y[i], r.Z[i] + tx * off);
    }
  {
    const t = _tan(r, i0);
    P.push(r.X[i0] + -t[1] * dir * off, r.Y[i0], r.Z[i0] + t[0] * dir * off);
  }
  const n = P.length / 3,
    pts = new Float32Array(P),
    S = new Float32Array(n);
  for (let i = 1; i < n; i++) S[i] = S[i - 1] + Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 2] - pts[i * 3 - 1]);
  if (typeof groundAt == 'function')
    for (let i = 0; i < n; i++) {
      const y = pts[i * 3 + 1],
        g = groundAt(pts[i * 3], pts[i * 3 + 2], y + 1.2);
      if (g > y && g < y + 1.2) pts[i * 3 + 1] = g;
    }
  s.x = pts[0];
  s.z = pts[2];
  s.yaw = Math.atan2(pts[3] - pts[0], -(pts[5] - pts[2]));
  return {pts, n, S, len: S[n - 1], laps: d.laps, lapLen: S[n - 1] / d.laps};
}
function evJoin(A, B) {
  const n = A.n + B.n - 1,
    pts = new Float32Array(n * 3),
    S = new Float32Array(n);
  pts.set(A.pts, 0);
  pts.set(B.pts.subarray(3), A.n * 3);
  S.set(A.S, 0);
  for (let i = 1; i < B.n; i++) S[A.n - 1 + i] = A.len + B.S[i];
  return {pts, n, S, len: S[n - 1]};
}
function evExtend(d, s, R) {
  let legs = 0;
  const used = new Set([d.from && d.from[0], d.to && d.to[0]]);
  while (R && R.len < 5500 && legs < 2) {
    const p = R.pts,
      n = R.n,
      ex = p[n * 3 - 3],
      ez = p[n * 3 - 1],
      k = Math.max(0, n - 8),
      hx = ex - p[k * 3],
      hz = ez - p[k * 3 + 2],
      hl = Math.hypot(hx, hz) || 1;
    let best = null,
      bs = -1e9;
    for (const pl of PLACES) {
      const rd = ROADS.find(q => q.id == pl.road);
      if (!rd || used.has(rd.id)) continue;
      const m = roadPt(rd, 0.5),
        dx = m[0] - ex,
        dz = m[1] - ez,
        dl = Math.hypot(dx, dz);
      if (dl < 1200 || dl > 4500 || R.len + dl * 1.25 > 9000) continue;
      /* (batch 83) never past about 9 km (5.6 mi) in all */ const dot = (dx * hx + dz * hz) / (dl * hl);
      if (dot < 0.1) continue;
      const sc = dot * 2000 - Math.abs(dl - 2600);
      if (sc > bs) {
        bs = sc;
        best = {rd, x: m[0], z: m[1]};
      }
    }
    if (!best) break;
    const s2 = {x: ex, z: ez, yaw: Math.atan2(hx, -hz)},
      R2 = evRoute(s2, best.x, best.z);
    used.add(best.rd.id);
    legs++;
    if (!R2 || R2.len < 500) continue;
    R = evJoin(R, R2);
  }
  return R;
}
/* (batch 58) one event built from its definition (the map events, and the story's own events) */
function evBuild(d) {
  let s = d.at ? Object.assign({}, d.at) : evAt(d.from[0], d.from[1]);
  if (!d.at) {
    /* (batch 54) never on top of a garage pad or a repair shop (the marker used to hide the garage card): slide along the street */ const busy =
      q =>
        q &&
        ((SAFE.pads || []).some(p => Math.hypot(p.pad.x - q.x, p.pad.z - q.z) < 70) ||
          (typeof REPAIRS != 'undefined' && REPAIRS.some(p => Math.hypot(p.x - q.x, p.z - q.z) < 70)) ||
          (!d.story && EV.list.some(e => Math.hypot(e.s.x - q.x, e.s.z - q.z) < 40)));
    for (let k = 1; k < 12 && busy(s); k++) {
      const f = d.from[1] + (k & 1 ? 1 : -1) * Math.ceil(k / 2) * 0.07;
      if (f < 0.03 || f > 0.97) continue;
      const s2 = evAt(d.from[0], f);
      if (s2) s = s2;
    }
  }
  if (!s) return null;
  const ev = Object.assign({}, d, {s});
  if (d.type == 'trial' || d.type == 'race' || d.type == 'death' || d.type == 'rage') {
    let R = null;
    if (d.laps && !d.at) {
      R = evLapRoute(d, s);
      ev.s = s;
    }
    if (R) {
    } else {
      const t = evAt(d.to[0], d.to[1]);
      if (!t) return null;
      R = evRoute(s, t.x, t.z);
      {
        /* (batch 53) start facing whichever way along the road gives the shorter route: one event set off the wrong way and made a U-turn after 280 m */ const s2 =
            Object.assign({}, s, {yaw: s.yaw + Math.PI}),
          R2 = evRoute(s2, t.x, t.z);
        if (R2 && (!R || R2.len < R.len - 30)) {
          R = R2;
          s.yaw = s2.yaw;
          ev.s = s;
        }
      }
      if (R && (d.type == 'race' || d.type == 'death') && !d.short) R = evExtend(d, s, R);
      if (R && R.len < 4000 && (d.type == 'race' || d.type == 'death') && !d.story && !d.at) {
        /* (batch 83) nowhere further to go: laps of its own town instead */ const rd = ROADS.find(q => q.id == d.from[0]);
        if (rd && rd.closed) {
          const s3 = Object.assign({}, s),
            R3 = evLapRoute(Object.assign({}, d, {laps: Math.min(5, Math.max(3, Math.ceil(5500 / rd.len)))}), s3);
          if (R3) {
            R = R3;
            Object.assign(s, s3);
            ev.s = s;
          }
        }
      }
    }
    if (!R || R.len < (d.minLen || 500)) return null;
    if (R.laps) {
      ev.laps = R.laps;
      ev.lapLen = R.lapLen;
    }
    ev.len = R.len;
    ev.cps = [];
    const n = Math.max(2, Math.round(R.len / 300));
    for (let k = 1; k <= n; k++) {
      const S = (R.len * k) / n;
      let j = 0;
      while (j < R.n - 2 && R.S[j + 1] < S) j++;
      const a = Math.min(R.n - 2, j),
        x = R.pts[a * 3],
        y = R.pts[a * 3 + 1],
        z = R.pts[a * 3 + 2],
        dx = R.pts[a * 3 + 3] - x,
        dz = R.pts[a * 3 + 5] - z,
        l = Math.hypot(dx, dz) || 1;
      ev.cps.push({x, y, z, nx: -dz / l, nz: dx / l});
    }
    ev.ref = evRefTime(R, d.type == 'trial' ? EV_DCAP[evDiff(d)] : 72);
    ev.gold = ev.ref * 1.06 + 2;
    ev.silver = ev.ref * 1.2 + 3;
    ev.bronze = ev.ref * 1.4 + 4;
    ev.R = R;
    if (d.type == 'trial') ev.prize = Math.max(1500, Math.round(((ev.len / 1000) * 2600) / 100) * 100);
    ev.prize = Math.round((ev.prize * [1, 0.7, 1, 1.4][evDiff(d)]) / 100) * 100;
  } else if (d.type == 'escape') ev.prize = EV_ESC_PAY[d.stars];
  return ev;
}
function evInit() {
  EV.list.length = 0;
  evLoad();
  for (const d of EV_DEF) {
    const ev = evBuild(d);
    if (ev) EV.list.push(ev);
  }
}
const evMK = () => (typeof DIFF != 'undefined' ? DIFF.trial[DIFF.lv] : 1); /* (batch 63) the difficulty scales the medal times */
const evMedal = (ev, t) => {
  const k = evMK();
  return t <= ev.gold * k ? 3 : t <= ev.silver * k ? 2 : t <= ev.bronze * k ? 1 : 0;
};
/* ---- start, run, finish ---- */
function evStart(ev) {
  if (typeof railReset == 'function') railReset();
  IN.nitro = 0;
  C.boostK = 0;
  EV._starting = ev;
  EV.card = null;
  EV.res = null;
  navClear();
  GAME.state = 0;
  GAME.lock = 0;
  racerClear();
  const s = ev.s;
  for (const c of TR.cars) if (c.alive && Math.hypot(c.x - s.x, c.z - s.z) < 40 && c.kind !== 1) trKill(c, 0);
  copClear(true);
  for (const c of TR.cars) if (c.alive && c.kind == 1) trKill(c, 0);
  let sx = s.x,
    sz = s.z,
    sy = s.y,
    syaw = s.yaw;
  const racing = ev.type == 'race' || ev.type == 'death';
  if (racing) {
    /* the grid: you on the front row, on the right, 24 m along the route */ const R = ev.R;
    let j = 0;
    while (j < R.n - 2 && R.S[j + 1] < 24) j++;
    const dx = R.pts[j * 3 + 3] - R.pts[j * 3],
      dz = R.pts[j * 3 + 5] - R.pts[j * 3 + 2],
      l = Math.hypot(dx, dz) || 1;
    syaw = Math.atan2(dx / l, -dz / l);
    sx = R.pts[j * 3] + (-dz / l) * 3.4;
    sz = R.pts[j * 3 + 2] + (dx / l) * 3.4;
    sy = R.pts[j * 3 + 1];
    for (const c of TR.cars) if (c.alive && Math.hypot(c.x - sx, c.z - sz) < 80) trKill(c, 0);
  }
  carPlace(sx, sz, syaw, sy + 0.5);
  C.camYaw = syaw;
  camStep(0, true);
  dmgReset();
  C.nos = 1;
  EV.run = {
    ev,
    t: ev.type == 'rage' ? -0.6 : -3,
    cp: 0,
    ghost: [],
    gt: 0,
    copsWas: COP.on,
    best: (EV.rec[ev.id] || {}).t,
    lastBeep: 4,
    racers: racing ? racerGrid(ev.R, ev.n, ev.type == 'death') : ev.type == 'rage' ? racerPack(ev.R, 3, 190, 0) : [],
    ps: 0,
    fi: 0
  };
  if (ev.type != 'escape') {
    COP.on = false;
    if (ev.cps) navSetPt(ev.type == 'rage' ? ev.cps[ev.cps.length - 1] : ev.cps[0]);
  } else {
    COP.on = true;
  }
  EV.run.bonus = 0;
  EV.run.wrecks = 0;
  EV.run.pop = 0;
  evBeep(440, 0.12);
}
function navSetPt(p) {
  navSet(p.x, p.z);
}
function evRejoin(r) {
  const R = r.ev.R,
    p = R.pts,
    S = Math.max(5, (r.ps || 0) - 15);
  let j = 0;
  while (j < R.n - 2 && R.S[j + 1] < S) j++;
  const dx = p[j * 3 + 3] - p[j * 3],
    dz = p[j * 3 + 5] - p[j * 3 + 2],
    l = Math.hypot(dx, dz) || 1,
    yaw = Math.atan2(dx / l, -dz / l);
  for (const c of TR.cars) if (c.alive && c.kind == 0 && Math.hypot(c.x - p[j * 3], c.z - p[j * 3 + 2]) < 40) trKill(c, 0);
  if (typeof CC != 'undefined') {
    CC.on = 0;
    CC.scale = 1;
    CC.fade = 0;
    CC.fadeIn = 1;
  }
  carPlace(p[j * 3], p[j * 3 + 2], yaw, p[j * 3 + 1] + 0.5);
  C.camYaw = yaw;
  const v = 14;
  C.vx = Math.sin(yaw) * v;
  C.vz = -Math.cos(yaw) * v;
  camStep(0, true);
  IN.thr = IN.brk = IN.hand = IN.nitro = 0;
  dmgReset();
  GAME.state = 0;
  GAME.lock = 0;
  GAME.t = 0;
  C.shield = 2.5;
  C.flash = 1;
  r.fi = j;
  r.ps = R.S[j];
  evPullRacers(r);
  safeToast('BACK IN THE RACE', 1.6, 1);
}
/* (batch 53) after you crash in an event with racers, the ones that got away are brought back to within 60 m ahead of you; crash again before you have caught up and the gap doubles (120 m, 240 m ... at most 480 m) */
/* (batch 54) put the car on the event route at distance S, facing along it, at speed v */
function evPlaceAt(r, S, v) {
  const R = r.ev.R,
    p = R.pts;
  S = Math.max(5, S);
  let j = 0;
  while (j < R.n - 2 && R.S[j + 1] < S) j++;
  const dx = p[j * 3 + 3] - p[j * 3],
    dz = p[j * 3 + 5] - p[j * 3 + 2],
    l = Math.hypot(dx, dz) || 1,
    yaw = Math.atan2(dx / l, -dz / l);
  for (const c of TR.cars) if (c.alive && c.kind == 0 && Math.hypot(c.x - p[j * 3], c.z - p[j * 3 + 2]) < 40) trKill(c, 0);
  const t0 = C.t,
    n0 = C.nos;
  carPlace(p[j * 3], p[j * 3 + 2], yaw, p[j * 3 + 1] + 0.5);
  C.t = t0;
  C.nos = n0;
  C.camYaw = yaw;
  C.vx = Math.sin(yaw) * v;
  C.vz = -Math.cos(yaw) * v;
  C.speed = v;
  r.fi = j;
  r.ps = R.S[j];
} /* (the clock and the nitro carry on) */
/* (batch 54) when you crash in an event: where you were along the route and where every racer was, relative to you (from crashStart) */
function evCrashMark(r) {
  if (!r || !r.ev.R) return;
  r.crashPs = r.ps;
  r.crashGaps = new Map();
  for (const c of r.racers || []) if (c.alive && c.race && c.state == 3) r.crashGaps.set(c, c.race.s - r.ps);
}
/* (batch 54) after a crash the racers are put back round you IN THE ORDER THEY HAD when you crashed: the ones that were ahead are 30-80 m ahead (spread out, at least 22 m apart),
   the ones that were behind are 30-80 m behind (it used to put every racer ahead of you); crash again before you have caught up and the 80 m doubles (160, 320, at most 480) */
function evPullRacers(r) {
  if (!r || !r.racers || !r.racers.length || !r.ev.R) return;
  const R = r.ev.R,
    p = R.pts;
  if (r.crashPs == null) {
    let bi = 0,
      bd = 1e18;
    const k0 = R.laps ? Math.max(0, (r.fi || 0) - 150) : 0,
      k1 = R.laps ? Math.min(R.n, (r.fi || 0) + 400) : R.n;
    for (let k = k0; k < k1; k++) {
      /* (batch 83) on a lap route only near where you are (the same spot is on every lap) */ const d =
        (p[k * 3] - C.x) ** 2 + (p[k * 3 + 2] - C.z) ** 2;
      if (d < bd) {
        bd = d;
        bi = k;
      }
    }
    r.fi = bi;
    r.ps = R.S[bi];
  }
  r.crashN = (r.crashN || 0) + 1;
  const D = Math.min(480, 80 * Math.pow(2, r.crashN - 1)),
    G = r.crashGaps || new Map();
  const list = r.racers
    .filter(c => c.alive && c.race && c.state == 3 && c.race.done < 0)
    .map(c => {
      const g0 = G.has(c) ? G.get(c) : c.race.s - r.ps;
      return {c, g: g0 >= -45 ? Math.max(30, Math.min(D, Math.max(g0, 30))) : Math.min(-30, Math.max(-D, g0))};
    }); /* (batch 65) a racer that was close behind or beside you when you crashed (the one that took you down) got past while you were wrecked: it comes back ahead of you */
  const ah = list.filter(q => q.g >= 0).sort((a, b) => a.g - b.g),
    bh = list.filter(q => q.g < 0).sort((a, b) => b.g - a.g);
  for (let k = 1; k < ah.length; k++) ah[k].g = Math.max(ah[k].g, ah[k - 1].g + 22);
  for (let k = 1; k < bh.length; k++) bh[k].g = Math.min(bh[k].g, bh[k - 1].g - 22);
  let k = 0;
  for (const q of ah.concat(bh)) {
    const c = q.c,
      S = Math.max(10, Math.min(R.len - 40, r.ps + q.g)),
      lat = k & 1 ? -3.2 : 3.2;
    k++;
    let j = 0;
    while (j < R.n - 2 && R.S[j + 1] < S) j++;
    const dx = p[j * 3 + 3] - p[j * 3],
      dz = p[j * 3 + 5] - p[j * 3 + 2],
      l = Math.hypot(dx, dz) || 1,
      ux = dx / l,
      uz = dz / l,
      x = p[j * 3] - uz * lat,
      z = p[j * 3 + 2] + ux * lat;
    c.x = c.px = x;
    c.z = c.pz = z;
    c.y = c.py = groundAt(x, z, p[j * 3 + 1] + 1);
    c.yaw = c.pyaw = Math.atan2(ux, -uz);
    c.v = Math.max(15, C.speed);
    c.vx = ux * c.v;
    c.vz = uz * c.v;
    c.om = 0;
    c.rev = 0;
    c.stk = 0;
    c.kx = c.kz = c.ks = 0;
    c.loose = 0;
    c.air = 0;
    c.vy = 0;
    c.spinT = 0;
    c.race.fi = j;
    c.race.s = R.S[j];
    c.race.off = c.race.offT = lat;
    c.race.still = 0;
  }
  r.crashPs = null;
  r.crashGaps = null;
}
function evQuit() {
  const r = EV.run;
  if (!r) return;
  COP.on = r.copsWas;
  navClear();
  EV.run = null;
  racerClear();
  safeToast('EVENT ABANDONED', 2);
  if (r.ev.story && typeof storyEvDone == 'function') storyEvDone(r.ev, false, {why: 'QUIT'});
}
function evTick(dt) {
  EV.t += dt;
  const r = EV.run;
  if (!r) {
    if (EV.pending && !GAME.state) {
      EV.card = EV.pending;
      EV.pending = null;
    }
    evMarkers();
    return;
  }
  /* (batch 53) WRECKED in an event (not busted, not an escape): after the wreck screen you are put back on the route where you crashed, repaired, and the event goes on (it used to end it and send you to a garage) */
  /* (batch 54) wrecked completely (no health left): the event is over, you do not carry on (it used to put you back in the race) */
  if (GAME.state) {
    /* busted or wrecked: the event is lost */ COP.on = r.copsWas;
    navClear();
    EV.run = null;
    racerClear();
    EV.pending = evResultCard(r.ev, false, GAME.state == 2 ? 'BUSTED' : GAME.msg || 'WRECKED');
    if (r.ev.story && typeof storyEvDone == 'function') storyEvDone(r.ev, false, {why: GAME.state == 2 ? 'BUSTED' : 'WRECKED'});
    return;
  }
  const ev = r.ev;
  if (r.t < 0) {
    if (!r.hold) r.t += dt;
    C.vx = C.vz = 0;
    C.x = C.px = ev.s.x;
    C.z = C.pz = ev.s.z;
    C.yaw = C.pyaw = ev.s.yaw;
    C.wyaw = 0;
    const k = Math.ceil(-r.t);
    if (k < r.lastBeep && k > 0) {
      r.lastBeep = k;
      evBeep(440, 0.12);
    }
    if (r.t >= 0) {
      evBeep(880, 0.25);
      for (const c of r.racers) if (c.race) c.race.go = true;
      if (ev.type == 'escape') {
        const t = COP.D.thr,
          L = ev.stars;
        COP.w = t[L] + (L < 5 ? (t[L + 1] - t[L]) * 0.3 : 20);
        COP.heat = L;
        COP.heatT = 0;
        COP.sightT = 0;
        copCall();
        (COP.crimes || (COP.crimes = [])).push({t: +C.t.toFixed(1), why: 'event', level: L});
      }
    }
    return;
  }
  r.t += dt;
  if (r.crashN && r.racers && r.racers.some(c => c.alive && c.race && c.state == 3 && Math.abs(c.race.s - (r.ps || 0)) < 25))
    r.crashN = 0; /* caught up with a racer: the next crash starts from 60 m again */
  /* (batch 53) the GPS never drops out in an event: if the route to the next checkpoint (or the end) could not be found, or got lost, it is looked for again every half second */
  if (ev.cps && ev.type != 'escape') {
    r.navT = (r.navT || 0) - dt;
    if ((!NAV.wp || !NAV.route) && r.navT <= 0) {
      r.navT = 0.5;
      const q = ev.type == 'rage' ? ev.cps[ev.cps.length - 1] : ev.cps[Math.min(r.cp, ev.cps.length - 1)];
      if (q) navSetPt(q);
    }
  }
  if (ev.R) {
    /* your progress along the route (for the order, and for the guide painted on the road: (batch 54) every route event, time trials too, which never moved it, so their guide vanished behind you after the first checkpoint) */ const R =
        ev.R,
      p = R.pts;
    let bi = r.fi,
      bd = 1e18;
    for (let k = Math.max(0, bi - 4); k < Math.min(R.n, bi + 60); k++) {
      const d = (p[k * 3] - C.x) ** 2 + (p[k * 3 + 2] - C.z) ** 2;
      if (d < bd) {
        bd = d;
        bi = k;
      }
    }
    if (bd > 35 * 35) {
      /* lost (a respawn, a shortcut, a long slide): look along the whole route, preferring the stretch at or after the next checkpoint */ for (
        let k = R.laps ? Math.max(0, bi - 150) : 0;
        k < (R.laps ? Math.min(R.n, bi + Math.round((R.n / R.laps) * 0.6)) : R.n);
        k++
      ) {
        const d = (p[k * 3] - C.x) ** 2 + (p[k * 3 + 2] - C.z) ** 2 + (k < bi - 40 ? 2500 : 0);
        if (d < bd) {
          bd = d;
          bi = k;
        }
      }
    }
    r.fi = bi;
    r.ps = R.S[bi];
  }
  if (ev.type == 'race' || ev.type == 'death') {
    const p = ev.cps[r.cp],
      R = Math.max(14, (ROADS[navSnap(p.x, p.z, 40)?.ri] || {hw: 9}).hw + 5);
    if (Math.hypot(C.x - p.x, C.z - p.z) < R && Math.abs(C.y - p.y) < 6) {
      r.cp++;
      if (r.cp >= ev.cps.length) {
        evFinish(true);
        return;
      }
      evBeep(660, 0.08);
      navSetPt(ev.cps[r.cp]);
    }
    if (r.t > Math.max(ev.bronze * 2.4, ev.bronze + 150)) evFinishFail('TOO SLOW');
  } else if (ev.type == 'trial') {
    r.gt += dt;
    if (r.gt >= 0.1) {
      r.gt -= 0.1;
      r.ghost.push(+C.x.toFixed(1), +C.y.toFixed(2), +C.z.toFixed(1), +C.yaw.toFixed(3));
    }
    const p = ev.cps[r.cp],
      R = Math.max(14, (ROADS[navSnap(p.x, p.z, 40)?.ri] || {hw: 9}).hw + 5);
    if (Math.hypot(C.x - p.x, C.z - p.z) < R && Math.abs(C.y - p.y) < 6) {
      r.cp++;
      if (r.cp >= ev.cps.length) {
        evFinish(true);
        return;
      }
      evBeep(660, 0.08);
      navSetPt(ev.cps[r.cp]);
    }
    if (r.t > Math.max(ev.bronze * 2.2, ev.bronze + 120)) evFinishFail('TOO SLOW');
  } else if (ev.type == 'rage') {
    /* (batch 53) waves of three: over when the clock runs out, you reach the end of the route, or you have the gold number of takedowns; when none of the wave is left ahead of you (wrecked or passed) the next three appear 190 m further on */
    if (r.t >= ev.secs + r.bonus || r.ps >= ev.R.len - 45 || r.wrecks >= ev.goals[2]) {
      evFinish(true);
      return;
    }
    if (!r.racers.some(c => c.alive && c.race && c.state == 3 && c.race.done < 0 && c.race.s > r.ps - 40)) {
      r.waveT = (r.waveT || 0) + dt;
      if (r.waveT > 0.8) {
        r.waveT = 0;
        for (const c of r.racers)
          if (c.alive && c.race && c.state == 3) {
            c.race = null;
            trKill(c, 0);
          }
        r.wave = (r.wave || 0) + 1;
        const nw = racerPack(ev.R, 3, r.ps + 190, r.wave);
        for (const c of nw) {
          c.race.go = true;
          c.v = Math.max(20, C.speed * 0.8);
        }
        r.racers = r.racers.filter(c => c.alive).concat(nw);
        if (!nw.length) {
          evFinish(true);
          return;
        }
      }
    }
  } else {
    if (COP.heat == 0 && r.t > 1) {
      evFinish(true);
      return;
    }
    if (r.t >= ev.secs) evFinishFail('OUT OF TIME');
  }
}
/* a car you wrecked (from trPlayerCollide): in road rage it counts and adds 4 s */
function evTakedown(c) {
  const r = EV.run;
  if (!r || r.t < 0 || c.kind !== 2) return;
  if (r.ev.type == 'death') {
    r.wrecks++;
    r.pop = 1.2;
    evBeep(900, 0.15);
    safeToast('RACER WRECKED  +500', 1.5, 1);
    return;
  }
  if (r.ev.type != 'rage') return;
  r.wrecks++;
  r.bonus += 5;
  r.pop = 1.2;
  evBeep(700 + r.wrecks * 20, 0.1);
} /* (batch 27) only racers count: a takedown adds 5 s */
function evFinishFail(why) {
  const r = EV.run;
  COP.on = r.copsWas;
  navClear();
  EV.run = null;
  racerClear();
  copClear(true);
  EV.card = evResultCard(r.ev, false, why);
  if (r.ev.story && typeof storyEvDone == 'function') storyEvDone(r.ev, false, {why});
}
function evPlace(r) {
  return 1 + r.racers.filter(c => c.race && c.race.done >= 0 && !c.race.ally).length;
} /* (batch 73) a racer on your side (Jules in the finale) does not beat you */
function evFinish(ok) {
  const r = EV.run,
    ev = r.ev;
  COP.on = r.copsWas;
  navClear();
  EV.run = null;
  const place = r.racers && r.racers.length ? evPlace(r) : 0;
  racerClear();
  const rec = EV.rec[ev.id] || (EV.rec[ev.id] = {});
  let pay = 0,
    medal = 0,
    best = false;
  if (ev.type == 'trial') {
    medal = evMedal(ev, r.t);
    const was = rec.m | 0,
      val = m => (m == 3 ? ev.prize : m == 2 ? ev.prize * 0.6 : m == 1 ? ev.prize * 0.35 : 0);
    pay = Math.round(Math.max(val(medal) - val(was), medal ? val(medal) * 0.1 : 0) / 50) * 50;
    if (!rec.t || r.t < rec.t) {
      best = !!rec.t;
      rec.t = r.t;
      rec.ghost = {car: CARM.def.id, s: r.ghost};
    }
    if (medal > was) rec.m = medal;
  } else if (ev.type == 'race') {
    medal = place == 1 ? 3 : place == 2 ? 2 : place == 3 ? 1 : 0;
    const was = rec.m | 0,
      val = m => (m == 3 ? ev.prize : m == 2 ? ev.prize * 0.5 : m == 1 ? ev.prize * 0.25 : 0);
    pay = ev.street ? (place == 1 ? ev.prize : 0) : Math.round(Math.max(val(medal) - val(was), medal ? val(medal) * 0.1 : 0) / 50) * 50;
    if (!ev.street) {
      if (!rec.t || r.t < rec.t) {
        best = !!rec.t;
        rec.t = r.t;
      }
      if (medal > was) rec.m = medal;
    }
  } else if (ev.type == 'death') {
    const sc = r.wrecks * 500 + ([0, 1500, 1000, 500][place] || 0),
      g = ev.goals;
    r.score = sc;
    medal = sc >= g[2] ? 3 : sc >= g[1] ? 2 : sc >= g[0] ? 1 : 0;
    const was = rec.m | 0,
      val = m => (m == 3 ? ev.prize : m == 2 ? ev.prize * 0.6 : m == 1 ? ev.prize * 0.35 : 0);
    pay = Math.round(Math.max(val(medal) - val(was), medal ? val(medal) * 0.1 : 0) / 50) * 50;
    if (!rec.w || sc > rec.w) {
      best = !!rec.w;
      rec.w = sc;
    }
    if (medal > was) rec.m = medal;
  } else if (ev.type == 'rage') {
    const w = r.wrecks,
      g = ev.goals;
    medal = w >= g[2] ? 3 : w >= g[1] ? 2 : w >= g[0] ? 1 : 0;
    const was = rec.m | 0,
      val = m => (m == 3 ? ev.prize : m == 2 ? ev.prize * 0.6 : m == 1 ? ev.prize * 0.35 : 0);
    pay = Math.round(Math.max(val(medal) - val(was), medal ? val(medal) * 0.1 : 0) / 50) * 50;
    if (!rec.w || w > rec.w) {
      best = !!rec.w;
      rec.w = w;
    }
    if (medal > was) rec.m = medal;
  } else {
    medal = 3;
    pay = rec.done ? Math.round((ev.prize * 0.25) / 50) * 50 : ev.prize;
    rec.done = (rec.done | 0) + 1;
    if (!rec.t || r.t < rec.t) {
      best = !!rec.t;
      rec.t = r.t;
    }
    copClear(true);
  }
  rec.n = (rec.n | 0) + 1;
  evSave();
  if (pay > 0) ECON.add(pay);
  evBeep(990, 0.3);
  if (ev.street) {
    delete EV.rec.street;
    evSave();
  }
  EV.card = evResultCard(ev, true, null, {t: r.t, medal, pay, best, w: r.wrecks, place, n: (r.racers || []).length + 1, score: r.score});
  if (ev.story && typeof storyEvDone == 'function') storyEvDone(ev, true, {t: r.t, medal, place});
}
function evResultCard(ev, ok, why, o) {
  const lines = [];
  o = o || {};
  if (ok && ev.type == 'trial') {
    lines.push(['TIME ' + evFmt(o.t) + (o.best ? '   NEW BEST' : ''), '#fff']);
    lines.push([o.medal ? EV_MEDAL[o.medal] + ' MEDAL' : 'NO MEDAL  (bronze ' + evFmt(ev.bronze * evMK()) + ')', EV_MCOL[o.medal]]);
  } else if (ok && (ev.type == 'race' || ev.type == 'death')) {
    const ord = ['', '1ST', '2ND', '3RD', '4TH', '5TH', '6TH'];
    lines.push([ord[o.place] + ' OF ' + o.n + '   ·   ' + evFmt(o.t), o.place == 1 ? '#ffd23a' : '#fff']);
    if (ev.type == 'death')
      lines.push([o.w + ' RACERS WRECKED  ·  ' + o.score + ' POINTS  ·  ' + (o.medal ? EV_MEDAL[o.medal] : 'NO MEDAL'), EV_MCOL[o.medal]]);
  } else if (ok && ev.type == 'rage') {
    lines.push([o.w + ' OF ' + ev.n + ' RACERS TAKEN DOWN' + (o.best ? '   NEW BEST' : ''), '#fff']);
    lines.push([o.medal ? EV_MEDAL[o.medal] + ' MEDAL' : 'NO MEDAL  (bronze ' + ev.goals[0] + ')', EV_MCOL[o.medal]]);
  } else if (ok) {
    lines.push(['LOST THEM IN ' + evFmt(o.t), '#fff']);
  } else lines.push([why, '#ff7a5a']);
  if (ok) lines.push([o.pay > 0 ? '+' + evMoney(o.pay) : 'no prize this time', '#7dffb0']);
  const ok_ = [
    {
      label: 'OK',
      col: '#8a94a6',
      act: () => {
        EV.card = null;
      }
    }
  ];
  return {
    title: ok
      ? ev.type == 'trial' || ev.type == 'race' || ev.type == 'death'
        ? 'FINISHED'
        : ev.type == 'rage'
          ? 'TAKEDOWN OVER'
          : 'ESCAPED'
      : 'FAILED',
    sub: ev.name,
    lines,
    btns: ev.street ? ok_ : [{label: 'RETRY', col: '#ff7a1a', act: () => evStart(ev)}].concat(ok_)
  };
}
/* ---- markers on the map: stop in one and a card offers the event ---- */
function evMarkers() {
  if (GAME.state || MENU.open || (typeof storyGuided == 'function' && storyGuided())) return;
  let near = null;
  for (const ev of EV.list) {
    const d = Math.hypot(C.x - ev.s.x, C.z - ev.s.z);
    if (d < 10 && Math.abs(C.y - ev.s.y) < 5) {
      near = ev;
      break;
    }
  }
  if (EV.dismiss && (!near || near !== EV.dismiss)) EV.dismiss = null;
  if (near && C.speed < 6 && !EV.card && EV.dismiss !== near) EV.card = evOfferCard(near, false);
  if (EV.card && EV.card.offer && !near && !EV.card.garage) EV.card = null;
  /* a garage you own: the list of every event */
  if (!EV.card && SAFE.at && SAFE.owned[SAFE.at.id] && SAFE.visit === SAFE.at.id && C.speed < 2 && EV.dismiss !== SAFE.at)
    EV.card = evListCard();
  if (EV.card && EV.card.garage && !SAFE.at) EV.card = null;
}
/* (batch 54) DIFFICULTY: every event is EASY, MEDIUM or HARD. In races, death races and takedowns it picks the racers' cars (easy: the slow ones, up to 160 mph; medium: 160-200 mph; hard: 200 mph and up) and how hard they drive;
   in time trials it sets the car the medal times are made for (easy: a 124 mph car can take gold; hard: you need a 200 mph car); escapes go by their stars. Easy pays less, hard pays more. */
const EV_DIFF = ['', 'EASY', 'MEDIUM', 'HARD'],
  EV_DCOL = ['#fff', '#3ddc84', '#ffc23a', '#ff4a3a'],
  EV_DTOP = [
    [0, 999],
    [0, 260],
    [255, 325],
    [320, 999]
  ],
  EV_DCAP = [72, 55, 72, 90];
const evDiff = ev => ev.diff || (ev.stars ? (ev.stars <= 2 ? 1 : ev.stars == 3 ? 2 : 3) : 2);
function evDiffNote(ev) {
  const d = evDiff(ev);
  return (
    EV_DIFF[d] +
    '  ·  ' +
    (ev.type == 'trial'
      ? ['', 'medal times for a 124 mph car', 'medal times for a 160 mph car', 'medal times for a 200 mph car'][d]
      : ev.type == 'escape'
        ? ev.stars + ' stars of police'
        : ['', 'slower cars, up to 160 mph', 'cars from 160 to 200 mph', 'the fastest cars, 200 mph and up'][d])
  );
}
function evInfo(ev) {
  const rec = EV.rec[ev.id] || {};
  if (ev.type == 'trial')
    return [
      fmtLen(ev.len) + '  ·  gold ' + evFmt(ev.gold) + '  ·  prize ' + evMoney(ev.prize),
      rec.t ? 'best ' + evFmt(rec.t) + (rec.m ? '  ·  ' + EV_MEDAL[rec.m] : '') : 'not run yet'
    ];
  if (ev.type == 'race')
    return [
      (ev.laps ? ev.laps + ' laps, ' : '') + fmtLen(ev.len) + ' against ' + ev.n + ' racers  ·  1st wins ' + evMoney(ev.prize),
      rec.m ? 'best: ' + ['', '3rd', '2nd', '1st'][rec.m] : 'not raced yet'
    ];
  if (ev.type == 'death')
    return [
      fmtLen(ev.len) + ', ' + ev.n + ' racers who ram you  ·  500 a wreck  ·  gold ' + ev.goals[2] + ' pts  ·  prize ' + evMoney(ev.prize),
      rec.w ? 'best ' + rec.w + ' pts' + (rec.m ? '  ·  ' + EV_MEDAL[rec.m] : '') : 'not raced yet'
    ];
  if (ev.type == 'rage')
    return [
      'wreck the ' +
        ev.n +
        ' racers before they get away  ·  ' +
        Math.round(ev.secs) +
        ' s, +5 s a takedown  ·  bronze ' +
        ev.goals[0] +
        ' / silver ' +
        ev.goals[1] +
        ' / gold ' +
        ev.goals[2] +
        '  ·  prize ' +
        evMoney(ev.prize),
      rec.w ? 'best ' + rec.w + ' takedowns' + (rec.m ? '  ·  ' + EV_MEDAL[rec.m] : '') : 'not done yet'
    ];
  return [
    ev.stars + ' stars  ·  lose them within ' + evFmt(ev.secs).replace(/\.00$/, '') + '  ·  prize ' + evMoney(ev.prize),
    rec.done ? 'escaped ' + rec.done + 'x, best ' + evFmt(rec.t) : 'not done yet'
  ];
}
function evOfferCard(ev, fromGarage) {
  const inf = evInfo(ev);
  return {
    offer: 1,
    title:
      ({trial: 'TIME TRIAL', rage: 'TAKEDOWN', race: 'RACE', death: 'DEATH RACE'}[ev.type] || 'ESCAPE THE COPS') +
      '  ·  ' +
      EV_DIFF[evDiff(ev)],
    titleCol: EV_DCOL[evDiff(ev)],
    sub: ev.name,
    lines: [
      [evDiffNote(ev), EV_DCOL[evDiff(ev)]],
      [inf[0], '#fff'],
      [inf[1], '#9cc8ff']
    ],
    btns: [
      {label: 'START', col: '#ff7a1a', act: () => evStart(ev)},
      {
        label: fromGarage ? 'BACK' : 'NOT NOW',
        col: '#8a94a6',
        act: () => {
          if (fromGarage) EV.card = evEventsCard();
          else {
            EV.card = null;
            EV.dismiss = ev;
          }
        }
      }
    ]
  };
}
/* the garage card (batch 19): go inside, the events, or drive on */
function evListCard() {
  const nm = SAFE.at ? SAFE.at.name.toUpperCase() : 'GARAGE';
  return {
    garage: 1,
    title: nm,
    sub: 'Repaired and saved',
    lines: [['Cars are changed inside the garage.', 'rgba(233,230,220,.75)']],
    btns: [
      {label: 'ENTER GARAGE', col: '#ffad1f', act: () => garageEnter()},
      {
        label: 'EVENTS',
        col: '#8a94a6',
        act: () => {
          EV.card = evEventsCard();
        }
      },
      {
        label: 'DRIVE ON',
        col: '#8a94a6',
        act: () => {
          EV.card = null;
          EV.dismiss = SAFE.at;
        }
      }
    ]
  };
}
function evEventsCard() {
  const b = EV.list.map(ev => {
    const rec = EV.rec[ev.id] || {};
    return {
      label:
        EV_DIFF[evDiff(ev)] +
        '  ·  ' +
        ev.name.replace('Takedown: ', 'Takedown: ').replace('Death Race: ', 'Death: ') +
        (ev.type != 'escape' ? (rec.m ? '  ' + '★'.repeat(rec.m) : '') : '  ' + ev.stars + '★'),
      col: {trial: '#d9a020', rage: '#a050e0', race: '#2a9be0', death: '#e04a2a'}[ev.type] || '#d04848',
      act: () => {
        EV.card = Object.assign(evOfferCard(ev, true), {garage: 1});
      },
      small: 1
    };
  });
  b.push({
    label: 'BACK',
    col: '#8a94a6',
    act: () => {
      EV.card = evListCard();
    },
    small: 1
  });
  return {garage: 1, cols: 3, title: 'EVENTS', sub: 'your money: ' + evMoney(ECON.money), lines: [], btns: b, grid: 1};
}
/* ---- the card and the event HUD ---- */
function evHud(c, W_, H_, u) {
  const fs = (k, w) => (w || 700) + ' ' + Math.round(u * k) + 'px ' + UIF;
  c.save();
  /* (batch 53) the events near you are pinned on the screen: a coloured tag with the kind of event and how far it is (they were only lights on the ground) */
  if (!EV.run && !EV.card && !GAME.state && !MENU.open && !UI.paused && !CC.on) {
    const V = R.VP,
      NM = {trial: 'TIME TRIAL', rage: 'TAKEDOWN', race: 'RACE', death: 'DEATH RACE', escape: 'ESCAPE'},
      CL = {trial: '#ffb000', rage: '#b060ff', race: '#3ddc84', death: '#ff4a3a', escape: '#4a9dff'};
    let shown = 0;
    const near = EV.list
      .map(ev => [Math.hypot(ev.s.x - C.x, ev.s.z - C.z), ev])
      .filter(q => q[0] < 11)
      .sort((a, b) => a[0] - b[0]);
    for (const [d, ev] of near) {
      if (shown >= 3) break;
      const wy = ev.s.y + 3.2,
        w = V[3] * ev.s.x + V[7] * wy + V[11] * ev.s.z + V[15];
      if (w < 1) continue;
      const nx = (V[0] * ev.s.x + V[4] * wy + V[8] * ev.s.z + V[12]) / w,
        ny = (V[1] * ev.s.x + V[5] * wy + V[9] * ev.s.z + V[13]) / w;
      if (Math.abs(nx) > 0.9) continue;
      shown++;
      const px = (nx * 0.5 + 0.5) * W_,
        py = (1 - (ny * 0.5 + 0.5)) * H_,
        col = CL[ev.type] || '#fff',
        t = (NM[ev.type] || 'EVENT') + '  ·  ' + EV_DIFF[evDiff(ev)];
      c.save();
      c.translate(px, py);
      c.font = fs(0.2, 800);
      const tw = c.measureText(t).width + u * 0.3;
      c.shadowColor = 'rgba(0,0,0,.6)';
      c.shadowBlur = 5;
      c.fillStyle = col;
      rr(c, -tw / 2, -u * 0.2, tw, u * 0.34, u * 0.08);
      c.fill();
      c.beginPath();
      c.moveTo(-u * 0.1, u * 0.13);
      c.lineTo(u * 0.1, u * 0.13);
      c.lineTo(0, u * 0.3);
      c.closePath();
      c.fill();
      c.shadowBlur = 0;
      c.fillStyle = '#10141a';
      c.textAlign = 'center';
      c.fillText(t, 0, u * 0.05);
      c.fillStyle = '#fff';
      c.font = fs(0.17, 700);
      c.shadowColor = 'rgba(0,0,0,.8)';
      c.shadowBlur = 4;
      c.fillText(fmtLen(d), 0, -u * 0.27);
      c.restore();
    }
  }
  /* money, under the minimap */
  if (!MENU.open) {
    const t = evMoney(ECON.money);
    c.font = dLcd(u * 0.26);
    const tw = c.measureText(t).width + u * 0.4,
      bx = UI.mm.cx - tw / 2,
      by = UI.mm.cy + UI.mm.r + u * 0.42;
    dLcdBox(c, bx, by, tw, u * 0.42, u * 0.06);
    dLcdText(c, t, UI.mm.cx, by + u * 0.31, u * 0.26, 'center');
  } /* (batch 19: money on a small amber display under the map) */
  EV.btns.length = 0;
  const r = EV.run;
  if (r) {
    const ev = r.ev;
    c.textAlign = 'center';
    c.shadowColor = 'rgba(0,0,0,.75)';
    c.shadowBlur = 6;
    if (r.t < 0) {
      fxText(c, String(Math.ceil(-r.t)), W_ / 2, H_ * 0.42, u * 1.6, '#ffffff', 'center', 'rgba(255,255,255,.4)');
    } else if (r.t < 0.8) {
      fxText(c, 'GO!', W_ / 2, H_ * 0.42, u * 1.4, '#7dffb0', 'center', 'rgba(80,255,160,.6)');
    }
    c.font = fs(0.55, 800);
    c.fillStyle = '#fff';
    if (ev.type == 'race' || ev.type == 'death') {
      c.fillText(evFmt(Math.max(0, r.t)), W_ / 2, u * 1.35);
      const pos = 1 + r.racers.filter(q => q.race && (q.race.done >= 0 || q.race.s > r.ps)).length,
        n = r.racers.filter(q => q.race).length + 1;
      c.font = fs(0.42, 900);
      c.fillStyle = pos == 1 ? '#ffd23a' : '#fff';
      c.fillText(
        'POS ' +
          pos +
          ' / ' +
          n +
          (ev.laps ? '   LAP ' + Math.min(ev.laps, 1 + Math.floor(Math.max(0, r.ps || 0) / ev.lapLen)) + ' / ' + ev.laps : ''),
        W_ / 2,
        u * 1.82
      );
      c.font = fs(0.22, 700);
      c.fillStyle = 'rgba(255,255,255,.85)';
      c.fillText(
        EV_DIFF[evDiff(ev)] +
          '  ·  ' +
          ev.name +
          '  ·  checkpoint ' +
          Math.min(r.cp + 1, ev.cps.length) +
          ' / ' +
          ev.cps.length +
          (ev.type == 'death' ? '  ·  wrecked ' + r.wrecks : ''),
        W_ / 2,
        u * 2.1
      );
    } else if (ev.type == 'trial') {
      c.fillText(evFmt(Math.max(0, r.t)), W_ / 2, u * 1.35);
      c.font = fs(0.24, 700);
      c.fillStyle = 'rgba(255,255,255,.85)';
      c.fillText(
        EV_DIFF[evDiff(ev)] +
          '  ·  ' +
          ev.name +
          '  ·  checkpoint ' +
          Math.min(r.cp + 1, ev.cps.length) +
          ' / ' +
          ev.cps.length +
          (r.best ? '  ·  best ' + evFmt(r.best) : ''),
        W_ / 2,
        u * 1.7
      );
      const m = evMedal(ev, Math.max(0, r.t));
      c.fillStyle = EV_MCOL[m];
      c.fillText(m ? EV_MEDAL[m] + ' PACE' : 'NO MEDAL PACE', W_ / 2, u * 2.0);
    } else if (ev.type == 'rage') {
      const left = ev.secs + r.bonus - Math.max(0, r.t);
      c.fillStyle = left < 10 ? '#ff6a4a' : '#fff';
      c.fillText(evFmt(left), W_ / 2, u * 1.35);
      c.font = fs(0.36, 900);
      c.fillStyle = '#ffb04a';
      c.fillText('TAKEDOWNS ' + r.wrecks + ' / ' + ev.n, W_ / 2, u * 1.8);
      {
        const away = r.racers.filter(q => q.race && q.race.done >= 0).length;
        if (away) {
          c.font = fs(0.22, 700);
          c.fillStyle = 'rgba(255,255,255,.75)';
          c.fillText(away + ' GOT AWAY', W_ / 2, u * 2.12);
        }
      }
      if (r.pop > 0) {
        r.pop -= 1 / 60;
        c.font = fs(0.45, 900);
        c.fillStyle = '#7dffb0';
        c.globalAlpha = Math.min(1, r.pop);
        c.fillText('+5 s', W_ / 2 + u * 2.4, u * 1.35);
        c.globalAlpha = 1;
      }
    } else {
      const left = ev.secs - Math.max(0, r.t);
      c.fillStyle = left < 20 ? '#ff6a4a' : '#fff';
      c.fillText(evFmt(left), W_ / 2, u * 1.35);
      c.font = fs(0.24, 700);
      c.fillStyle = 'rgba(255,255,255,.85)';
      c.fillText(EV_DIFF[evDiff(ev)] + '  ·  ' + ev.name + '  ·  lose the police before the clock runs out', W_ / 2, u * 1.7);
    }
    c.shadowBlur = 0;
  } /* (batch 27) QUIT EVENT lives in the pause console now */
  const k = EV.card;
  if (k && !GAME.state) {
    const nc = k.cols || 2,
      cw = Math.min(W_ * (nc > 2 ? 0.86 : 0.62), u * (nc > 2 ? 13 : 9.5)),
      nb = k.btns.length,
      rows = k.grid ? Math.ceil(nb / nc) : 1,
      rh = nc > 2 ? 0.5 : 0.62,
      ch = u * (1.35 + k.lines.length * 0.42 + (k.grid ? rows * rh : 0.8)),
      cx = W_ / 2 - cw / 2,
      cy = Math.max(u * 0.6, H_ * 0.5 - ch / 2);
    holoPanel(c, cx, cy, cw, ch, u * 0.24, 0.62);
    c.textAlign = 'left';
    c.font = dLcd(u * 0.24);
    {
      const tw = c.measureText(k.title).width + u * 0.4;
      dLcdBox(c, cx + u * 0.25, cy + u * 0.17, tw, u * 0.4, u * 0.06);
      dLcdText(c, k.title, cx + u * 0.45, cy + u * 0.45, u * 0.24);
    }
    c.fillStyle = '#fff';
    c.font = fs(0.42, 900);
    c.fillText(k.sub, cx + u * 0.35, cy + u * 0.95);
    let y = cy + u * 1.38;
    for (const [t, col] of k.lines) {
      c.fillStyle = col;
      c.font = fs(0.24, 700);
      c.fillText(t, cx + u * 0.35, y);
      y += u * 0.42;
    }
    y += u * 0.05;
    if (k.grid) {
      const bw = (cw - u * 0.7 - u * 0.2 * (nc - 1)) / nc,
        bh = u * (nc > 2 ? 0.4 : 0.5);
      k.btns.forEach((b, i) => {
        const bx = cx + u * 0.35 + (i % nc) * (bw + u * 0.2),
          by = y + Math.floor(i / nc) * u * rh;
        dKey(c, bx, by, bw, bh, u * 0.1);
        c.fillStyle = b.col;
        c.fillRect(bx + u * 0.12, by + bh * 0.25, u * 0.07, bh * 0.5);
        c.fillStyle = DASH.ink;
        c.font = fs(0.2, 700);
        c.textAlign = 'center';
        c.fillText(b.label, bx + bw / 2 + u * 0.05, by + bh * 0.66);
        c.textAlign = 'left';
        EV.btns.push({x: bx, y: by, w: bw, h: bh, act: b.act});
      });
    } else {
      const bw = (cw - u * 0.9 - u * 0.2 * (nb - 1)) / nb,
        bh = u * 0.55;
      k.btns.forEach((b, i) => {
        const bx = cx + u * 0.35 + i * (bw + u * 0.2),
          hot = i == 0;
        dKey(c, bx, y, bw, bh, u * 0.12, false, hot ? '#ffb83a' : undefined, hot ? '#d98a10' : undefined);
        c.fillStyle = hot ? '#1b1406' : DASH.ink;
        c.font = fs(0.24, 800);
        c.textAlign = 'center';
        c.fillText(b.label, bx + bw / 2, y + bh * 0.66);
        c.textAlign = 'left';
        EV.btns.push({x: bx, y, w: bw, h: bh, act: b.act});
      });
    }
  }
  c.restore();
}
function evTap(x, y) {
  for (const b of EV.btns)
    if (x >= b.x - 6 && x <= b.x + b.w + 6 && y >= b.y - 6 && y <= b.y + b.h + 6) {
      b.act();
      return true;
    }
  return false;
}
/* ---- in the world: the start markers (a glowing ring and a tall beam), the checkpoint gates ---- */
function evFx(quad, flat, sprite, stage) {
  const r = EV.run;
  if (typeof storyGuided == 'function' && storyGuided() && !r) return;
  if (stage == 5) {
    if (!r)
      for (const ev of EV.list) {
        const d = Math.hypot(ev.s.x - C.x, ev.s.z - C.z);
        if (d > 700) continue;
        const c3 = EV_FXC[ev.type] || EV_FXC.escape;
        flat(ev.s.x, ev.s.y + 0.05, ev.s.z, 13, 13, c3[0], c3[1], c3[2], 0.22);
      }
    else if (r.ev.cps && r.t >= 0) {
      const p = r.ev.cps[r.cp];
      if (p) flat(p.x, p.y + 0.06, p.z, 9, 9, 0.3, 1, 0.6, 0.7);
    }
  } else if (stage == 4) {
    const pulse = 0.75 + 0.25 * Math.sin(EV.t * 4);
    if (!r)
      for (const ev of EV.list) {
        const d = Math.hypot(ev.s.x - C.x, ev.s.z - C.z);
        if (d > 900) continue;
        const c3 = EV_FXC[ev.type] || EV_FXC.escape;
        {
          /* (batch 53) a thin bright beam into the sky (220 m), a wider faint one round it, and a bright foot */
          for (let k = 0; k < 44; k++) {
            const y = ev.s.y + 5 + k * 5,
              f = 1 - k / 44;
            sprite(
              ev.s.x,
              y,
              ev.s.z,
              1.3 + d * 0.004,
              Math.min(1, c3[0] + 0.3),
              Math.min(1, c3[1] + 0.3),
              Math.min(1, c3[2] + 0.3),
              (0.22 + 0.3 * f) * pulse
            );
            if (k % 4 == 0) sprite(ev.s.x, y, ev.s.z, 4 + d * 0.01, c3[0], c3[1], c3[2], 0.1 * f);
          }
          sprite(ev.s.x, ev.s.y + 1.2, ev.s.z, 3.2, c3[0], c3[1], c3[2], 0.4);
        }
      }
    else if (r.ev.cps) {
      for (let q = r.cp; q < Math.min(r.cp + 2, r.ev.cps.length); q++) {
        const p = r.ev.cps[q],
          last = q == r.ev.cps.length - 1,
          w = Math.max(9, (ROADS[navSnap(p.x, p.z, 40)?.ri] || {hw: 9}).hw + 2.5),
          d = Math.hypot(p.x - C.x, p.z - C.z),
          al = q == r.cp ? pulse : 0.35;
        for (const sd of [-1, 1])
          for (let k = 0; k < 7; k++)
            sprite(
              p.x + p.nx * w * sd,
              p.y + 1 + k * 1.4,
              p.z + p.nz * w * sd,
              1.1 + d * 0.006,
              last ? 1 : 0.3,
              last ? 0.85 : 1,
              last ? 0.3 : 0.6,
              al
            );
        /* (batch 53) the gate is an arch: a bar of light across the road on top of the two pillars */
        for (let k = -6; k <= 6; k++)
          sprite(
            p.x + (p.nx * w * k) / 6,
            p.y + 9.6,
            p.z + (p.nz * w * k) / 6,
            1.0 + d * 0.006,
            last ? 1 : 0.3,
            last ? 0.85 : 1,
            last ? 0.3 : 0.6,
            al
          );
      }
    }
  }
}
/* the ghost of your best run (the same car only), drawn see-through */
const _gm = new Float32Array(16);
function evGhostDraw() {
  const r = EV.run;
  if (!r || r.ev.type != 'trial' || r.t < 0 || !CARM.body) return;
  const g = (EV.rec[r.ev.id] || {}).ghost;
  if (!g || g.car !== CARM.def.id || !g.s.length) return;
  const f = r.t * 10,
    i = Math.min(Math.floor(f), g.s.length / 4 - 2);
  if (i < 0) return;
  const a = f - i,
    o = i * 4,
    x = lerp(g.s[o], g.s[o + 4], a),
    y = lerp(g.s[o + 1], g.s[o + 5], a),
    z = lerp(g.s[o + 2], g.s[o + 6], a),
    yaw = g.s[o + 3] + angd(g.s[o + 7], g.s[o + 3]) * a;
  if (Math.hypot(x - C.x, z - C.z) < 2.5) return;
  const gl = G.gl,
    P = G.P.car,
    S = 1 / 8192;
  gl.useProgram(P.p);
  setEnvU(P);
  gl.uniformMatrix4fv(P.u.uVP, false, R.VP);
  gl.uniform4fv(P.u.uMat, CARM.mat);
  gl.uniform1f(P.u.uGl, 0);
  carPaintU(P, CARM.paint, CARM.paint2, CARM.fin, CARM.seam);
  attrs(3);
  gl.uniform3f(P.u.uBr, 0, y, 0);
  gl.uniform1f(P.u.uAlpha, 0.3);
  gl.uniform3f(P.u.uWh, 0, 1, 0);
  gl.uniform4f(P.u.uArch, 0, 0, 0, 0);
  gl.uniform4f(P.u.uDm, 0, 0, 0, 0);
  gl.uniform4f(P.u.uCr, 0, 0, 0, 0);
  gl.uniform1f(P.u.uZc, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  M4.trs(_gm, x, y, z, -yaw, 0, 0, S, S, S);
  drawCarMesh(CARM.body, _gm, CARM.body.gf);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
}
function evBeep(f, d) {
  if (!AU.ready) return;
  const x = AU.ctx,
    t = x.currentTime,
    o = x.createOscillator(),
    g = x.createGain();
  o.frequency.value = f;
  o.type = 'square';
  g.gain.setValueAtTime(0.12, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + d);
  o.connect(g);
  g.connect(AU.master);
  o.start(t);
  o.stop(t + d + 0.02);
}
/* the map: a chequered flag (trials) or a siren (escapes) at each start */
function evMapIcons(ctx, px, pz, r) {
  if (typeof storyMapIcons == 'function') storyMapIcons(ctx, px, pz, r);
  if (typeof storyGuided == 'function' && storyGuided()) return;
  for (const ev of EV.list) {
    const x = px(ev.s.x),
      z = pz(ev.s.z);
    ctx.fillStyle = {trial: '#ffb000', rage: '#a050e0', race: '#2a9be0', death: '#e04a2a'}[ev.type] || '#e03030';
    ctx.beginPath();
    ctx.arc(x, z, r, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.fillRect(x - r * 0.45, z - r * 0.45, r * 0.45, r * 0.45);
    ctx.fillRect(x, z, r * 0.45, r * 0.45);
  }
  const run = EV.run;
  if (run && run.ev.cps) {
    const p = run.ev.cps[run.cp];
    if (p) {
      ctx.strokeStyle = '#4dffa0';
      ctx.lineWidth = Math.max(2, r * 0.4);
      ctx.beginPath();
      ctx.arc(px(p.x), pz(p.z), r * 1.3, 0, TAU);
      ctx.stroke();
    }
  }
}
