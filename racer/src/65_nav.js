'use strict';
/* ===== navigation: route finding on the lane graph, a waypoint you set on the touchable map, the path drawn on the road, and the same routes for the cops ===== */
/* Routes are found with A* over the LANE GRAPH (23_lanes.js), so they follow the way traffic really drives (one-way lanes, turns that exist, median crossovers on highways).
   A state is "on lane edge e, entered at sample u"; from there you can drive on to any turn link that leaves later on the same edge, and a link puts you on another edge. */
class NavHeap {
  constructor() {
    this.a = [];
    this.n = 0;
  }
  push(v, k) {
    const a = this.a;
    let i = this.n++;
    a[i] = [v, k];
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][1] <= a[i][1]) break;
      const t = a[p];
      a[p] = a[i];
      a[i] = t;
      i = p;
    }
  }
  pop() {
    const a = this.a,
      top = a[0];
    this.n--;
    if (this.n > 0) {
      a[0] = a[this.n];
      let i = 0;
      for (;;) {
        let l = i * 2 + 1,
          r = l + 1,
          m = i;
        if (l < this.n && a[l][1] < a[m][1]) m = l;
        if (r < this.n && a[r][1] < a[m][1]) m = r;
        if (m == i) break;
        const t = a[m];
        a[m] = a[i];
        a[i] = t;
        i = m;
      }
    }
    return top[0];
  }
}
/* the road sample nearest to a point within R metres: {ri, i, t, d, x, z} (t is how far along the segment i..i+1) */
function navSnap(x, z, R) {
  const cs = QH.cs,
    nc = QH.nc,
    cx = Math.floor((x + W.half) / cs),
    cz = Math.floor((z + W.half) / cs),
    rr = Math.max(1, Math.ceil(R / cs));
  let bd = 1e18,
    best = null;
  for (let b = -rr; b <= rr; b++)
    for (let a = -rr; a <= rr; a++) {
      const gx = cx + a,
        gz = cz + b;
      if (gx < 0 || gz < 0 || gx >= nc || gz >= nc) continue;
      const c = gz * nc + gx;
      for (let q = QH.st[c]; q < QH.st[c + 1]; q++) {
        const s = QH.li[q],
          ri = QH.segR[s];
        if (!LG.ofRoad[ri]) continue;
        const r = ROADS[ri],
          i = QH.segI[s],
          j = i + 1 < r.n ? i + 1 : 0,
          ax = r.X[i],
          az = r.Z[i],
          dx = r.X[j] - ax,
          dz = r.Z[j] - az,
          l2 = dx * dx + dz * dz || 1;
        let t = ((x - ax) * dx + (z - az) * dz) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
        if (d < bd) {
          bd = d;
          best = {ri, i, t, d, x: ax + dx * t, z: az + dz * t};
        }
      }
    }
  return best && bd <= R ? best : null;
}
/* the lane edge and sample for a snapped point, in the direction you are heading (hx, hz), or the nearest lane of either direction when no heading is given */
function navLane(sn, x, z, hx, hz) {
  const o = LG.ofRoad[sn.ri];
  if (!o) return null;
  const r = ROADS[sn.ri],
    j = sn.i + 1 < r.n ? sn.i + 1 : sn.i;
  let dirs = [0, 1];
  if (hx != null) {
    const tx = r.X[j] - r.X[sn.i],
      tz = r.Z[j] - r.Z[sn.i];
    dirs = [tx * hx + tz * hz >= 0 ? 0 : 1];
  }
  let best = null,
    bd = 1e18;
  for (const di of dirs)
    for (const e of o[di]) {
      const u = e.dir > 0 ? Math.min(e.n - 1, sn.i + (sn.t > 0.5 ? 1 : 0)) : Math.max(0, e.n - 1 - sn.i - (sn.t > 0.5 ? 1 : 0)),
        d = (e.X[u] - x) ** 2 + (e.Z[u] - z) ** 2;
      if (d < bd) {
        bd = d;
        best = {e, u};
      }
    }
  return best;
}
/* A*: the chain of states from (e0,u0) to the road sample goal {ri,i,x,z}, or null */
/* (batch 54) how sharply a turn link changes direction (rad), cached on the link */
function navTurnA(l) {
  if (l.ta != null) return l.ta;
  const a = l.from,
    b = l.to,
    fu = l.fu,
    tu = l.tu,
    i0 = Math.max(0, fu - 2),
    i1 = Math.min(b.n - 1, tu + 2);
  const h1 = Math.atan2(a.X[fu] - a.X[i0], -(a.Z[fu] - a.Z[i0])),
    h2 = Math.atan2(b.X[i1] - b.X[tu], -(b.Z[i1] - b.Z[tu]));
  l.ta = fu > i0 && i1 > tu ? Math.abs(angd(h2, h1)) : 0;
  return l.ta;
}
function navAStar(e0, u0, goal, maxIt, tp) {
  tp = tp || 0;
  const open = new NavHeap(),
    st = [],
    best = new Map();
  const push = (e, u, g, prev, link) => {
    const key = e.id * 8192 + u,
      old = best.get(key);
    if (old !== undefined && old <= g) return;
    best.set(key, g);
    st.push({e, u, g, prev, link});
    open.push(st.length - 1, g + Math.hypot(e.X[u] - goal.x, e.Z[u] - goal.z));
  };
  push(e0, u0, 0, -1, null);
  let it = 0,
    gn = -1;
  const lim = maxIt || 9000;
  while (open.n && it++ < lim) {
    const k = open.pop(),
      s = st[k];
    if (s.goal) {
      gn = k;
      break;
    }
    if (s.g > best.get(s.e.id * 8192 + s.u) + 1e-6) continue;
    const e = s.e,
      u = s.u;
    if (e.ri === goal.ri) {
      const ug = e.dir > 0 ? goal.i : e.n - 1 - goal.i;
      let d = -1;
      if (ug >= u) d = e.S[ug] - e.S[u];
      else if (e.closed) d = e.len - e.S[u] + e.S[ug];
      if (d >= 0) {
        st.push({e, u: ug, g: s.g + d, prev: k, link: null, goal: 1});
        open.push(st.length - 1, s.g + d);
      }
    }
    /* a car may change lane (the traffic does), so every lane of this road direction offers its turns from the same sample onwards */
    const lanes = LG.ofRoad[e.ri][e.dir > 0 ? 0 : 1];
    for (const e2 of lanes)
      for (const l of e2.out) {
        let d;
        if (l.fu >= u) d = e2.S[l.fu] - e2.S[u];
        else if (e2.closed) d = e2.len - e2.S[u] + e2.S[l.fu];
        else continue;
        push(l.to, l.tu, s.g + d + l.len + (e2 === e ? 0 : 2.5) + (tp ? tp * Math.max(0, navTurnA(l) - 0.45) ** 2 : 0), k, l);
      }
  }
  if (gn < 0) return null;
  const chain = [];
  for (let k = gn; k >= 0; k = st[k].prev) chain.push(st[k]);
  chain.reverse();
  return chain;
}
/* the chain as a polyline (x,y,z per point, about 4 m apart) with the distance along it */
function navPolyline(chain) {
  const P = [];
  const addEdge = (e, a, b) => {
    if (b >= a) {
      for (let i = a; i <= b; i++) P.push(e.X[i], e.Y[i], e.Z[i]);
    } else {
      for (let i = a; i < e.n; i++) P.push(e.X[i], e.Y[i], e.Z[i]);
      for (let i = 0; i <= b; i++) P.push(e.X[i], e.Y[i], e.Z[i]);
    }
  };
  for (let k = 0; k < chain.length - 1; k++) {
    const s = chain[k],
      nx = chain[k + 1];
    if (nx.link) {
      addEdge(nx.link.from, s.u, nx.link.fu);
      const l = nx.link;
      for (let j = 1; j < l.n; j++) P.push(l.X[j], l.Y[j], l.Z[j]);
    } else addEdge(s.e, s.u, nx.u);
  }
  const n = P.length / 3,
    pts = new Float32Array(P),
    S = new Float32Array(n);
  for (let i = 1; i < n; i++) S[i] = S[i - 1] + Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 2] - pts[i * 3 - 1]);
  /* (batch 54) the guide lines are painted at the real road height (the road between two route points bulges over a straight line on crests, which hid patches of the guide) */ if (
    typeof groundAt == 'function'
  )
    for (let i = 0; i < n; i++) {
      const y = pts[i * 3 + 1],
        g = groundAt(pts[i * 3], pts[i * 3 + 2], y + 1.2);
      if (g > y && g < y + 1.2) pts[i * 3 + 1] = g;
    }
  return {pts, n, S, len: S[n - 1] || 0};
}
/* the turn links of a chain, in order */
const navLinksOf = chain => {
  const L = [];
  for (const s of chain) if (s.link) L.push(s.link);
  return L;
};
/* ---------------- the waypoint ---------------- */
const NAV = {wp: null, route: null, prog: 0, pend: null, pendMsg: '', t: 0, routeT: -9, off: 0, len: 0, remain: 0, arrivedT: -9, hist: []};
/* a route from where the player is (heading with the car) to a road sample goal */
function navRouteFromPlayer(goal) {
  const sp = C.speed,
    hx = sp > 3 ? C.vx / sp : Math.sin(C.yaw),
    hz = sp > 3 ? C.vz / sp : -Math.cos(C.yaw);
  const sn = navSnap(C.x, C.z, 70);
  if (!sn) return null;
  const la = navLane(sn, C.x, C.z, hx, hz);
  if (!la) return null;
  const e = la.e,
    u0 = e.closed ? (la.u + 2) % e.n : Math.min(e.n - 1, la.u + 2),
    chain = navAStar(e, u0, goal, 0, 70);
  let best = chain ? navPolyline(chain) : null;
  /* (batch 53) stopped or crawling, the car can just as well set off the other way: take that route when it is clearly shorter (the route used to run on to the next junction and come back) */
  if (sp < 8) {
    const lb = navLane(sn, C.x, C.z, -hx, -hz);
    if (lb && lb.e !== e) {
      const e2 = lb.e,
        u2 = e2.closed ? (lb.u + 2) % e2.n : Math.min(e2.n - 1, lb.u + 2),
        ch2 = navAStar(e2, u2, goal, 0, 70);
      if (ch2) {
        const r2 = navPolyline(ch2);
        if (!best || r2.len < best.len - 60) best = r2;
      }
    }
  }
  return best;
}
function navSet(x, z) {
  const sn = navSnap(x, z, Math.max(60, NAV.pickR || 60));
  if (!sn) return {ok: false, msg: 'No road near there'};
  const goal = {ri: sn.ri, i: sn.i, x: sn.x, z: sn.z},
    rt = navRouteFromPlayer(goal);
  if (!rt) return {ok: false, msg: 'No way to get there from here'};
  NAV.wp = {x: sn.x, z: sn.z, ri: sn.ri, i: sn.i, y: ROADS[sn.ri].Y[sn.i]};
  NAV.route = rt;
  NAV.prog = 0;
  NAV.routeT = NAV.t;
  NAV.len = rt.len;
  NAV.remain = rt.len;
  NAV.pend = null;
  return {ok: true, len: rt.len};
}
function navClear() {
  NAV.wp = null;
  NAV.route = null;
  NAV.pend = null;
}
/* every frame: how far along the route you are, reroute when you leave it, arrive */
function navUpdate(dt) {
  NAV.t += dt;
  if (!NAV.wp || !NAV.route) return;
  const R = NAV.route,
    p = R.pts,
    n = R.n;
  /* progress: the nearest route point in a window ahead of the last one */
  let bi = NAV.prog,
    bd = 1e18;
  const a = Math.max(0, NAV.prog - 6),
    b = Math.min(n - 1, NAV.prog + 60);
  for (let i = a; i <= b; i++) {
    const d = (p[i * 3] - C.x) ** 2 + (p[i * 3 + 2] - C.z) ** 2;
    if (d < bd) {
      bd = d;
      bi = i;
    }
  }
  NAV.prog = bi;
  NAV.off = Math.sqrt(bd);
  NAV.remain = R.len - R.S[bi];
  NAV.manT = (NAV.manT || 0) - dt;
  if (NAV.manT <= 0) {
    NAV.manT = 0.2;
    NAV.man = navManeuver();
  }
  const dw = Math.hypot(NAV.wp.x - C.x, NAV.wp.z - C.z);
  if (!EV.run && (dw < 26 || (NAV.remain < 18 && dw < 60))) {
    navClear();
    NAV.arrivedT = NAV.t;
    safeToast('You have arrived', 3);
    return;
  }
  if (NAV.off > 16 && NAV.t - NAV.routeT > 0.9) {
    /* only when you have left the route (a wrong turn): a new route from where you are */ NAV.routeT = NAV.t;
    const rt = navRouteFromPlayer({ri: NAV.wp.ri, i: NAV.wp.i, x: NAV.wp.x, z: NAV.wp.z});
    if (rt) {
      NAV.route = rt;
      NAV.prog = 0;
      NAV.len = rt.len;
    }
  }
}
/* (batch 53) turn-by-turn: the next real turn on the route (a heading change of more than 0.5 rad inside 24 m), how far away it is and which way */
function navManeuver() {
  const R = NAV.route;
  if (!R) return null;
  const p = R.pts,
    n = R.n,
    S0 = R.S[NAV.prog],
    idx = s => {
      let k = NAV.prog;
      while (k < n - 1 && R.S[k] < s) k++;
      return k;
    };
  const hd = (a, b) => Math.atan2(p[b * 3] - p[a * 3], -(p[b * 3 + 2] - p[a * 3 + 2]));
  for (let s = S0 + 14; s < Math.min(R.len - 20, S0 + 1500); s += 6) {
    const a = idx(s - 18),
      b = idx(s),
      c2 = idx(s + 18);
    if (a === b || b === c2) continue;
    const th = angd(hd(b, c2), hd(a, b));
    if (Math.abs(th) > 0.5) {
      /* the sharpest point of this bend within the next 30 m */ let best = th,
        bs = s;
      for (let t = s + 4; t < s + 30; t += 4) {
        const a2 = idx(t - 18),
          b2 = idx(t),
          c3 = idx(t + 18);
        if (a2 === b2 || b2 === c2) continue;
        const th2 = angd(hd(b2, c3), hd(a2, b2));
        if (Math.abs(th2) > Math.abs(best)) {
          best = th2;
          bs = t;
        }
      }
      return {d: bs - S0, ang: best, kind: Math.abs(best) > 2.3 ? 'uturn' : Math.abs(best) > 1.0 ? 'turn' : 'bear'};
    }
  }
  return {d: R.len - S0, ang: 0, kind: 'end'};
}
/* the path on the road, drawn by fxDraw: a glowing ribbon with light running along it, and a pillar of light at the waypoint */
function navFx(quad, sprite, time) {
  /* (batch 53) the event markers' new ground design, in crisp lines: a solid outer ring, a ring of eight dashes turning inside it, and four arrow heads pointing in */
  if (!EV.run)
    for (const ev of EV.list) {
      const d = Math.hypot(ev.s.x - C.x, ev.s.z - C.z);
      if (d > 450) continue;
      const c3 = EV_FXC[ev.type] || EV_FXC.escape,
        x = ev.s.x,
        y = ev.s.y + 0.14,
        z = ev.s.z,
        al = Math.min(1, (450 - d) / 120);
      const arc = (r0, r1, a0, a1, a) =>
        quad(
          x + Math.cos(a0) * r0,
          y,
          z + Math.sin(a0) * r0,
          x + Math.cos(a0) * r1,
          y,
          z + Math.sin(a0) * r1,
          x + Math.cos(a1) * r1,
          y,
          z + Math.sin(a1) * r1,
          x + Math.cos(a1) * r0,
          y,
          z + Math.sin(a1) * r0,
          c3[0],
          c3[1],
          c3[2],
          a * al
        );
      for (let k = 0; k < 24; k++) arc(7.2, 7.9, (k / 24) * TAU, ((k + 1) / 24) * TAU, 0.95);
      for (let k = 0; k < 8; k++) {
        const a0 = (k / 8) * TAU + time * 0.9;
        arc(5.2, 6.2, a0, a0 + 0.42, 0.8);
      }
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * TAU - time * 0.5,
          r = 3.6 + 0.5 * Math.sin(time * 4),
          ux = Math.cos(a),
          uz = Math.sin(a),
          rx = -uz,
          rz = ux;
        quad(
          x + ux * (r - 1.5),
          y,
          z + uz * (r - 1.5),
          x + ux * r + rx * 0.9,
          y,
          z + uz * r + rz * 0.9,
          x + ux * (r - 0.5),
          y,
          z + uz * (r - 0.5),
          x + ux * r - rx * 0.9,
          y,
          z + uz * r - rz * 0.9,
          1,
          1,
          1,
          0.9 * al
        );
      }
    }
  /* (batch 53) WHERE TO GO: the whole race route is painted on the road for 700 m ahead (a wide green band) with big chevrons running along it, bright and closer together before a turn */
  {
    const r = EV.run;
    if (r && r.t >= 0 && r.ev.R && r.ev.type != 'escape') {
      const Rt = r.ev.R,
        p = Rt.pts,
        n = Rt.n,
        i0 = Math.max(0, (r.fi | 0) - 1),
        maxS = Rt.S[i0] + 450;
      let nq = 0;
      for (let i = i0; i < n - 1 && Rt.S[i] < maxS && nq < 70; i++, nq++) {
        const x0 = p[i * 3],
          y0 = p[i * 3 + 1] + 0.12,
          z0 = p[i * 3 + 2],
          x1 = p[i * 3 + 3],
          y1 = p[i * 3 + 4] + 0.12,
          z1 = p[i * 3 + 5],
          dx = x1 - x0,
          dz = z1 - z0,
          l = Math.hypot(dx, dz) || 1,
          nx = (-dz / l) * 2.2,
          nz = (dx / l) * 2.2,
          fd = Math.min(1, (maxS - Rt.S[i]) / 200);
        quad(x0 - nx, y0, z0 - nz, x0 + nx, y0, z0 + nz, x1 + nx, y1, z1 + nz, x1 - nx, y1, z1 - nz, 0.2, 1, 0.4, 0.62 * fd);
      }
      /* chevrons: one every 14 m, sliding forwards */
      const s0 = Rt.S[i0],
        ph = (EV.t * 30) % 12;
      let k = i0;
      for (let sc = s0 + 4 + ph; sc < s0 + 340; sc += 12) {
        while (k < n - 2 && Rt.S[k + 1] < sc) k++;
        if (k >= n - 2) break;
        const t = (sc - Rt.S[k]) / Math.max(0.01, Rt.S[k + 1] - Rt.S[k]),
          x = lerp(p[k * 3], p[k * 3 + 3], t),
          y = lerp(p[k * 3 + 1], p[k * 3 + 4], t) + 0.16,
          z = lerp(p[k * 3 + 2], p[k * 3 + 5], t),
          dx = p[k * 3 + 3] - p[k * 3],
          dz = p[k * 3 + 5] - p[k * 3 + 2],
          l = Math.hypot(dx, dz) || 1,
          ux = dx / l,
          uz = dz / l,
          rx = -uz,
          rz = ux,
          w = 3,
          al = 1 * Math.min(1, (s0 + 340 - sc) / 100);
        for (const sd of [-1, 1])
          quad(
            x + ux * 3.2,
            y,
            z + uz * 3.2,
            x + ux * 1.2,
            y,
            z + uz * 1.2,
            x - ux * 2.4 + rx * w * sd,
            y,
            z - uz * 2.4 + rz * w * sd,
            x - ux * 0.4 + rx * w * sd,
            y,
            z - uz * 0.4 + rz * w * sd,
            1,
            0.95,
            0.35,
            al
          );
      }
    }
    /* (batch 53) TURN BOARDS: before every bend of the route, a row of big glowing chevron signs stands on the outside of the turn, pointing the way, like a race track */
    {
      const r = EV.run;
      if (r && r.t >= 0 && r.ev.R && r.ev.type != 'escape') {
        const Rt = r.ev.R,
          p = Rt.pts,
          n = Rt.n,
          i0 = Math.max(0, (r.fi | 0) - 1),
          s0 = Rt.S[i0];
        let k2 = i0;
        const hdA = q => {
          let a = k2;
          while (a < n - 2 && Rt.S[a] < q) a++;
          return a;
        };
        let lastB = -99;
        for (let sc = s0 + 30; sc < s0 + 380; sc += 8) {
          const a = hdA(sc - 12),
            b = hdA(sc),
            c2 = hdA(sc + 12);
          if (a == b || b == c2) continue;
          const h1 = Math.atan2(p[b * 3] - p[a * 3], -(p[b * 3 + 2] - p[a * 3 + 2])),
            h2 = Math.atan2(p[c2 * 3] - p[b * 3], -(p[c2 * 3 + 2] - p[b * 3 + 2])),
            th = angd(h2, h1);
          if (Math.abs(th) < 0.28 || sc - lastB < 60) continue;
          lastB = sc;
          const sg = Math.sign(th),
            fx = Math.sin(h1),
            fz = -Math.cos(h1),
            rx = -fz,
            rz = fx,
            gx = p[b * 3] - rx * sg * 9,
            gz = p[b * 3 + 2] - rz * sg * 9,
            gy = p[b * 3 + 1];
          for (let m = -2; m <= 2; m++) {
            const bx = gx + fx * m * 3.2,
              bz = gz + fz * m * 3.2,
              yb = gy + 1.2,
              yt = gy + 3.6,
              hw = 0.9,
              pk = sg * 0.9,
              al = 0.95;
            /* two slanted bars: < or > seen from the road */
            quad(
              bx - fx * hw,
              yt,
              bz - fz * hw,
              bx + fx * hw,
              yt,
              bz + fz * hw,
              bx + fx * hw + rx * pk,
              (yt + yb) / 2,
              bz + fz * hw + rz * pk,
              bx - fx * hw + rx * pk,
              (yt + yb) / 2,
              bz - fz * hw + rz * pk,
              1,
              0.85,
              0.15,
              al
            );
            quad(
              bx - fx * hw + rx * pk,
              (yt + yb) / 2,
              bz - fz * hw + rz * pk,
              bx + fx * hw + rx * pk,
              (yt + yb) / 2,
              bz + fz * hw + rz * pk,
              bx + fx * hw,
              yb,
              bz + fz * hw,
              bx - fx * hw,
              yb,
              bz - fz * hw,
              1,
              0.85,
              0.15,
              al
            );
          }
        }
      }
    }
  }
  if (!NAV.wp || !NAV.route || (EV.run && EV.run.ev.R && EV.run.ev.type != 'escape')) return 0;
  /* in a race the race route above is the guide */ const R = NAV.route,
    p = R.pts,
    n = R.n,
    start = Math.max(0, NAV.prog - 1);
  let drawn = 0;
  const maxS = R.S[start] + 420;
  /* (batch 54) the waypoint route looks like the race guide now (a wide band on the road with arrows sliding along it), in blue and white instead of green and yellow: it used to be a thin pulsing line that flickered */
  for (let i = start; i < n - 1 && R.S[i] < maxS && drawn < 130; i++) {
    const x0 = p[i * 3],
      y0 = p[i * 3 + 1] + 0.17,
      z0 = p[i * 3 + 2],
      x1 = p[i * 3 + 3],
      y1 = p[i * 3 + 4] + 0.17,
      z1 = p[i * 3 + 5],
      dx = x1 - x0,
      dz = z1 - z0,
      l = Math.hypot(dx, dz) || 1,
      nx = (-dz / l) * 1.9,
      nz = (dx / l) * 1.9;
    const s = R.S[i],
      fade = Math.min(1, (maxS - s) / 140) * Math.min(1, (s - R.S[start] + 6) / 10);
    quad(x0 - nx, y0, z0 - nz, x0 + nx, y0, z0 + nz, x1 + nx, y1, z1 + nz, x1 - nx, y1, z1 - nz, 0.1, 0.6, 1, 0.6 * fade);
    quad(
      x0 - nx * 1.12,
      y0 - 0.01,
      z0 - nz * 1.12,
      x0 - nx * 0.92,
      y0 - 0.01,
      z0 - nz * 0.92,
      x1 - nx * 0.92,
      y1 - 0.01,
      z1 - nz * 0.92,
      x1 - nx * 1.12,
      y1 - 0.01,
      z1 - nz * 1.12,
      0.75,
      0.92,
      1,
      0.8 * fade
    );
    quad(
      x0 + nx * 0.92,
      y0 - 0.01,
      z0 + nz * 0.92,
      x0 + nx * 1.12,
      y0 - 0.01,
      z0 + nz * 1.12,
      x1 + nx * 1.12,
      y1 - 0.01,
      z1 + nz * 1.12,
      x1 + nx * 0.92,
      y1 - 0.01,
      z1 + nz * 0.92,
      0.75,
      0.92,
      1,
      0.8 * fade
    );
    drawn++;
  }
  {
    const s0 = R.S[start],
      ph = (time * 24) % 12;
    let k = start;
    for (let sc = s0 + 6 + ph; sc < s0 + 300; sc += 12) {
      while (k < n - 2 && R.S[k + 1] < sc) k++;
      if (k >= n - 2) break;
      const t = (sc - R.S[k]) / Math.max(0.01, R.S[k + 1] - R.S[k]),
        x = lerp(p[k * 3], p[k * 3 + 3], t),
        y = lerp(p[k * 3 + 1], p[k * 3 + 4], t) + 0.2,
        z = lerp(p[k * 3 + 2], p[k * 3 + 5], t),
        dx = p[k * 3 + 3] - p[k * 3],
        dz = p[k * 3 + 5] - p[k * 3 + 2],
        l = Math.hypot(dx, dz) || 1,
        ux = dx / l,
        uz = dz / l,
        rx = -uz,
        rz = ux,
        w = 1.75,
        al = Math.min(1, (s0 + 300 - sc) / 90);
      for (const sd of [-1, 1])
        quad(
          x + ux * 2.6,
          y,
          z + uz * 2.6,
          x + ux * 1.0,
          y,
          z + uz * 1.0,
          x - ux * 2.0 + rx * w * sd,
          y,
          z - uz * 2.0 + rz * w * sd,
          x - ux * 0.4 + rx * w * sd,
          y,
          z - uz * 0.4 + rz * w * sd,
          1,
          1,
          1,
          al
        );
    }
  }
  /* a pulsing ring on the ground at the waypoint */
  {
    const w = NAV.wp,
      gy = w.y + 0.2,
      k = 0.5 + 0.5 * Math.sin(time * 4);
    for (let i = 0; i < 28; i++) {
      const a0 = (i / 28) * TAU,
        a1 = ((i + 1) / 28) * TAU,
        r0 = 5 + k * 1.2,
        r1 = r0 + 1.5;
      quad(
        w.x + Math.cos(a0) * r0,
        gy,
        w.z + Math.sin(a0) * r0,
        w.x + Math.cos(a0) * r1,
        gy,
        w.z + Math.sin(a0) * r1,
        w.x + Math.cos(a1) * r1,
        gy,
        w.z + Math.sin(a1) * r1,
        w.x + Math.cos(a1) * r0,
        gy,
        w.z + Math.sin(a1) * r0,
        0.2,
        0.85,
        1,
        0.55 - 0.25 * k
      );
    }
  }
  return drawn;
}
function navBeacon(sprite) {
  if (!NAV.wp) return;
  const w = NAV.wp,
    gy = w.y;
  for (let k = 0; k < 12; k++) sprite(w.x, gy + 1.5 + k * 8, w.z, 2.2 + k * 0.12, 0.35, 0.9, 1, 0.62 - 0.04 * k);
}
/* ---------------- HUD: distance to the waypoint and a pointer ---------------- */
function navHud(c, W_, H_, u) {
  if (!NAV.wp) return;
  const w = NAV.wp,
    dx = w.x - C.x,
    dz = w.z - C.z,
    rel = angd(Math.atan2(dx, -dz), C.camYaw),
    km = fmtLen(NAV.remain),
    m = NAV.man;
  c.save();
  /* the turn card, top centre: a big arrow, the distance to the turn, and the distance left */
  if (!UI.paused && !MENU.open && !EV.card && !EV.run) {
    const cw = u * 3.1,
      ch = u * 0.9,
      cx = W_ * 0.5 - cw / 2,
      cy = u * 0.3;
    /* (batch 53) in an event the turn card sits at the bottom centre, under the timer's space */ c.fillStyle = 'rgba(8,18,30,.78)';
    rr(c, cx, cy, cw, ch, u * 0.16);
    c.fill();
    c.strokeStyle = 'rgba(60,210,255,.75)';
    c.lineWidth = 1.5;
    c.stroke();
    const ax = cx + u * 0.5,
      ay = cy + ch / 2;
    c.save();
    c.translate(ax, ay);
    c.strokeStyle = '#7fe3ff';
    c.fillStyle = '#7fe3ff';
    c.lineWidth = u * 0.1;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    if (m && m.kind !== 'end') {
      const a = m.kind == 'uturn' ? Math.PI : m.ang;
      c.beginPath();
      c.moveTo(0, u * 0.28);
      c.lineTo(0, -u * 0.02);
      c.stroke();
      c.save();
      c.translate(0, -u * 0.02);
      c.rotate(a);
      c.beginPath();
      c.moveTo(0, -u * 0.3);
      c.lineTo(u * 0.2, -u * 0.04);
      c.lineTo(-u * 0.2, -u * 0.04);
      c.closePath();
      c.fill();
      c.beginPath();
      c.moveTo(0, -u * 0.06);
      c.lineTo(0, u * 0.02);
      c.stroke();
      c.restore();
    } else {
      c.beginPath();
      c.moveTo(-u * 0.14, u * 0.26);
      c.lineTo(-u * 0.14, -u * 0.26);
      c.lineTo(u * 0.22, -u * 0.14);
      c.lineTo(-u * 0.14, -u * 0.02);
      c.stroke();
    }
    c.restore();
    const dist = m ? m.d : NAV.remain,
      txt = dist >= 950 ? (dist / 1000).toFixed(1) + ' km' : Math.max(10, Math.round(dist / 10) * 10) + ' m',
      what =
        !m || m.kind == 'end'
          ? 'ARRIVE'
          : m.kind == 'uturn'
            ? 'U-TURN'
            : m.kind == 'bear'
              ? m.ang < 0
                ? 'BEAR LEFT'
                : 'BEAR RIGHT'
              : m.ang < 0
                ? 'TURN LEFT'
                : 'TURN RIGHT';
    fxText(c, txt, cx + u * 0.95, cy + ch * 0.52, u * 0.42, '#ffffff', 'left');
    c.fillStyle = '#7fe3ff';
    c.font = '800 ' + Math.round(u * 0.2) + 'px ' + UIF;
    c.textAlign = 'left';
    c.fillText(what + '   ·   ' + km + ' TO GO', cx + u * 0.95, cy + ch * 0.86);
  }
  /* the waypoint itself, pinned on the screen where it is */
  {
    const V = R.VP,
      wy = w.y + 9,
      cwp = V[3] * w.x + V[7] * wy + V[11] * w.z + V[15];
    if (cwp > 1) {
      const nx = (V[0] * w.x + V[4] * wy + V[8] * w.z + V[12]) / cwp,
        ny = (V[1] * w.x + V[5] * wy + V[9] * w.z + V[13]) / cwp;
      if (Math.abs(nx) < 0.92 && Math.abs(ny) < 0.9 && !EV.run && !(KC.t > 0)) {
        const px = (nx * 0.5 + 0.5) * W_,
          py = (1 - (ny * 0.5 + 0.5)) * H_,
          d = Math.hypot(dx, dz),
          sc = Math.max(0.7, Math.min(1.25, (60 / Math.max(30, d)) * 1.4));
        c.save();
        c.translate(px, py);
        c.scale(sc, sc);
        c.shadowColor = 'rgba(0,0,0,.6)';
        c.shadowBlur = 6;
        c.fillStyle = '#38d3ff';
        c.strokeStyle = '#fff';
        c.lineWidth = 2.4;
        c.beginPath();
        c.moveTo(0, u * 0.34);
        c.lineTo(-u * 0.22, -u * 0.04);
        c.arc(0, -u * 0.12, u * 0.22, Math.PI, 0, false);
        c.lineTo(0, u * 0.34);
        c.closePath();
        c.fill();
        c.stroke();
        c.fillStyle = '#fff';
        c.beginPath();
        c.arc(0, -u * 0.12, u * 0.08, 0, TAU);
        c.fill();
        c.shadowBlur = 0;
        fxText(c, fmtLen(d), 0, -u * 0.5, u * 0.26, '#ffffff', 'center', 'rgba(56,211,255,.6)');
        c.restore();
      }
    }
  }
  /* an arrow along the top edge when it is not in front of you */
  if (Math.abs(rel) > 0.55) {
    const ax = W_ * 0.5 + Math.max(-1, Math.min(1, rel / 1.5)) * W_ * 0.34,
      ay = u * 1.7;
    c.translate(ax, ay);
    c.rotate(Math.abs(rel) > 1.9 ? PI : rel > 0 ? PI / 2 : -PI / 2);
    c.fillStyle = '#7fe3ff';
    c.shadowColor = 'rgba(0,0,0,.7)';
    c.shadowBlur = 4;
    c.beginPath();
    c.moveTo(0, -u * 0.26);
    c.lineTo(u * 0.2, u * 0.2);
    c.lineTo(0, u * 0.1);
    c.lineTo(-u * 0.2, u * 0.2);
    c.closePath();
    c.fill();
  }
  c.restore();
}
/* drawn on the minimap and the world map (canvas 2D, in map pixels): the route and the flag */
function navMapOverlay(ctx, pxm, s) {
  if (NAV.route) {
    const R = NAV.route,
      p = R.pts;
    ctx.beginPath();
    for (let i = Math.max(0, NAV.prog - 2); i < R.n; i += 2) {
      const px = (p[i * 3] + W.half) * pxm,
        pz = (p[i * 3 + 2] + W.half) * pxm;
      i == Math.max(0, NAV.prog - 2) ? ctx.moveTo(px, pz) : ctx.lineTo(px, pz);
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 3.4 / s;
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.stroke();
    ctx.lineWidth = 2.2 / s;
    ctx.strokeStyle = '#38d3ff';
    ctx.stroke();
  }
  const flag = (w, col) => {
    const px = (w.x + W.half) * pxm,
      pz = (w.z + W.half) * pxm,
      r = 5 / s;
    ctx.beginPath();
    ctx.arc(px, pz, r, 0, TAU);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.lineWidth = 1.6 / s;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(px, pz - r * 0.2);
    ctx.lineTo(px, pz - r * 2.6);
    ctx.lineWidth = 1.8 / s;
    ctx.stroke();
  };
  if (NAV.wp) flag(NAV.wp, '#38d3ff');
  if (NAV.pend) flag(NAV.pend, '#ffd24a');
}
/* ---------------- the touchable world map ---------------- */
const MAPV = {x: 0, z: 0, k: 1, k0: 1, kMax: 2.6, g: new Map(), mt: 0, btns: [], moved: 0, t0: 0, sx: 0, sy: 0};
function mapFit(W_, H_) {
  const S = UI.mapCv.width;
  MAPV.k0 = (Math.min(W_, H_) * 0.98) / S;
  if (!MAPV.k || MAPV.k < MAPV.k0) MAPV.k = MAPV.k0;
}
function mapOpenNow() {
  UI.mapOpen = true;
  MAPV.pop = null;
  const W_ = UI.w,
    H_ = UI.h;
  mapFit(W_, H_);
  MAPV.k = Math.max(MAPV.k0, Math.min(MAPV.kMax, MAPV.k0 * 2.4));
  MAPV.x = C.x;
  MAPV.z = C.z;
  MAPV.g.clear();
  NAV.pend = null;
  NAV.pendMsg = '';
}
const mapToWorld = (sx, sy) => {
  const S = UI.mapCv.width,
    pxm = S / W.size;
  return [(sx - UI.w / 2) / MAPV.k / pxm + MAPV.x, (sy - UI.h / 2) / MAPV.k / pxm + MAPV.z];
};
function mapClamp() {
  const h = W.half;
  MAPV.x = Math.max(-h, Math.min(h, MAPV.x));
  MAPV.z = Math.max(-h, Math.min(h, MAPV.z));
  MAPV.k = Math.max(MAPV.k0, Math.min(MAPV.kMax, MAPV.k));
}
function mapDown(id, x, y) {
  for (const b of MAPV.btns) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      b.act();
      MAPV.g.set(id, {btn: 1});
      return;
    }
  }
  MAPV.g.set(id, {x, y, x0: x, y0: y, t0: performance.now(), moved: 0});
  MAPV.mt = MAPV.g.size;
}
function mapMove(id, x, y) {
  const g = MAPV.g.get(id);
  if (!g || g.btn) return;
  const pts = [...MAPV.g.values()].filter(q => !q.btn);
  if (pts.length >= 2) {
    /* pinch: zoom about the middle of the two fingers, and drag with it */
    const o = pts.find(q => q !== g) || pts[0],
      ox = o.x,
      oy = o.y,
      d0 = Math.hypot(g.x - ox, g.y - oy),
      d1 = Math.hypot(x - ox, y - oy);
    if (d0 > 8) {
      const mx = (x + ox) / 2,
        my = (y + oy) / 2,
        wb = mapToWorld(mx, my);
      MAPV.k *= d1 / d0;
      mapClamp();
      const wa = mapToWorld(mx, my);
      MAPV.x += wb[0] - wa[0];
      MAPV.z += wb[1] - wa[1];
    }
    g.moved = 99;
  } else {
    const S = UI.mapCv.width,
      pxm = S / W.size;
    MAPV.x -= (x - g.x) / MAPV.k / pxm;
    MAPV.z -= (y - g.y) / MAPV.k / pxm;
    g.moved += Math.hypot(x - g.x, y - g.y);
  }
  g.x = x;
  g.y = y;
  mapClamp();
}
function mapUp(id) {
  const g = MAPV.g.get(id);
  MAPV.g.delete(id);
  if (!g || g.btn) return;
  /* a tap (little movement, short) puts a pin; navSet snaps it to a road when you choose SET */
  if (g.moved < 14 && performance.now() - g.t0 < 450) {
    if (mapPick(g.x0, g.y0, UI.btnU)) {
      NAV.pend = null;
      NAV.pendMsg = '';
      return;
    } /* (batch 21: an icon opens its card) */
    const w = mapToWorld(g.x0, g.y0);
    NAV.pickR = Math.max(40, (60 / MAPV.k / (UI.mapCv.width / W.size)) * 0.7);
    const sn = navSnap(w[0], w[1], NAV.pickR);
    if (sn) {
      NAV.pend = {x: sn.x, z: sn.z};
      NAV.pendMsg = '';
    } else {
      NAV.pend = null;
      NAV.pendMsg = 'No road near there - tap closer to a road';
    }
  }
}
function mapWheel(x, y, dy) {
  const wb = mapToWorld(x, y);
  MAPV.k *= dy < 0 ? 1.18 : 1 / 1.18;
  mapClamp();
  const wa = mapToWorld(x, y);
  MAPV.x += wb[0] - wa[0];
  MAPV.z += wb[1] - wa[1];
  mapClamp();
}
function drawWorldMap(c, W_, H_, u) {
  mapFit(W_, H_);
  const S = UI.mapCv.width,
    pxm = S / W.size,
    k = MAPV.k;
  c.fillStyle = '#050a12';
  c.fillRect(0, 0, W_, H_);
  c.save();
  c.translate(W_ / 2, H_ / 2);
  c.scale(k, k);
  c.translate(-(MAPV.x + W.half) * pxm, -(MAPV.z + W.half) * pxm);
  c.imageSmoothingEnabled = true;
  c.drawImage(UI.mapCv, 0, 0);
  /* named areas, the garages and the jumps, kept the same size on screen at every zoom */
  const sc = 1 / k;
  c.textAlign = 'center';
  c.font = '800 ' + Math.max(9, Math.round(u * 0.24)) + 'px ' + UIF;
  c.lineJoin = 'round';
  const wpx = x => (x + W.half) * pxm,
    wpz = z => (z + W.half) * pxm;
  for (const L of MAPLBL) {
    /* (batch 65) no JUMPS labels: the jumps are secrets */ c.save();
    c.translate(wpx(L[1]), wpz(L[2]));
    c.scale(sc, sc);
    c.textAlign = L[4] == 'r' ? 'right' : 'center';
    c.strokeStyle = 'rgba(0,0,0,.85)';
    c.lineWidth = 3.5;
    c.strokeText(L[0], 0, 0);
    c.fillStyle = L[3] ? '#fff' : '#8fb8e0';
    c.fillText(L[0], 0, 0);
    c.restore();
  }
  evMapIcons(c, wpx, wpz, Math.max(3, u * 0.13) * sc);
  spotMapIcons(c, wpx, wpz, Math.max(3, u * 0.13) * sc);
  for (const p of REPAIRS) {
    const r = Math.max(3, u * 0.12) * sc,
      x = wpx(p.x),
      z = wpz(p.z);
    c.beginPath();
    c.arc(x, z, r, 0, TAU);
    c.fillStyle = '#2a6be0';
    c.fill();
    c.fillStyle = '#fff';
    c.fillRect(x - r * 0.62, z - r * 0.18, r * 1.24, r * 0.36);
    c.fillRect(x - r * 0.18, z - r * 0.62, r * 0.36, r * 1.24);
  }
  for (const h of SAFEHOUSES) {
    c.beginPath();
    c.arc(wpx(h.x), wpz(h.z), Math.max(3, u * 0.11) * sc, 0, TAU);
    c.fillStyle = SAFE.owned[h.id] ? '#3cf08c' : '#8d97a3';
    c.fill();
    c.lineWidth = 1.5 * sc;
    c.strokeStyle = '#071018';
    c.stroke();
  }
  copZoneDraw(c, wpx, wpz, sc);
  racerMapIcons(c, wpx, wpz, Math.max(3, u * 0.12) * sc);
  copMapDots(c, wpx, wpz, Math.max(3, u * 0.13) * sc);
  navMapOverlay(c, pxm, k);
  /* you */
  c.save();
  c.translate(wpx(C.x), wpz(C.z));
  c.scale(sc, sc);
  c.strokeStyle = 'rgba(255,122,26,' + (0.75 - 0.4 * Math.sin(C.t * 6)) + ')';
  c.lineWidth = 2;
  c.beginPath();
  c.arc(0, 0, 9 + 3 * Math.sin(C.t * 6), 0, TAU);
  c.stroke();
  c.rotate(C.yaw);
  c.fillStyle = '#ff7a1a';
  c.strokeStyle = '#fff';
  c.lineWidth = 1.8;
  c.beginPath();
  c.moveTo(0, -10);
  c.lineTo(7, 8);
  c.lineTo(0, 3);
  c.lineTo(-7, 8);
  c.closePath();
  c.fill();
  c.stroke();
  c.restore();
  c.restore();
  /* the screen furniture: title, hint, buttons */
  c.textAlign = 'left';
  c.fillStyle = '#fff';
  c.font = '800 ' + Math.round(u * 0.4) + 'px ' + UIF;
  c.shadowColor = 'rgba(0,0,0,.8)';
  c.shadowBlur = 5;
  c.fillText('COUNTY MAP', u * 0.35, u * 0.75);
  c.font = '700 ' + Math.round(u * 0.22) + 'px ' + UIF;
  c.fillStyle = 'rgba(255,255,255,.8)';
  c.fillText('drag to move  ·  pinch to zoom  ·  tap an icon to see what it is  ·  tap a road for a waypoint', u * 0.35, u * 1.1);
  if (NAV.pendMsg) {
    c.fillStyle = '#ffb36b';
    c.fillText(NAV.pendMsg, u * 0.35, u * 1.4);
  }
  c.shadowBlur = 0;
  const b = [],
    bw = u * 2.5,
    bh = u * 0.62,
    bx = W_ - bw - u * 0.3;
  let by = H_ - bh - u * 0.3;
  const add = (label, col, act, show) => {
    if (show === false) return;
    b.push({x: bx, y: by, w: bw, h: bh, label, col, act});
    by -= bh + u * 0.16;
  };
  add('CLOSE MAP', 'rgba(255,255,255,.2)', () => {
    UI.mapOpen = false;
    MAPV.g.clear();
  });
  add('MY CAR', 'rgba(255,255,255,.2)', () => {
    MAPV.x = C.x;
    MAPV.z = C.z;
    MAPV.k = Math.max(MAPV.k, MAPV.k0 * 2);
  });
  add(
    'CLEAR WAYPOINT',
    'rgba(255,90,70,.7)',
    () => {
      navClear();
    },
    !!NAV.wp
  );
  add(
    'SET WAYPOINT',
    '#ff7a1a',
    () => {
      if (!NAV.pend) return;
      const r = navSet(NAV.pend.x, NAV.pend.z);
      if (r.ok) {
        UI.mapOpen = false;
        MAPV.g.clear();
        safeToast('WAYPOINT SET  ·  ' + fmtLen(r.len), 3);
      } else NAV.pendMsg = r.msg;
    },
    !!NAV.pend
  );
  mapLegend(c, W_, H_, u);
  mapPopDraw(c, W_, H_, u, b);
  MAPV.btns = b;
  for (const q of b) {
    if (q.own) continue;
    if (q.col.startsWith('rgba(255,255,255')) holoPanel(c, q.x, q.y, q.w, q.h, u * 0.14, 0.4);
    else {
      c.fillStyle = q.col;
      rr(c, q.x, q.y, q.w, q.h, u * 0.14);
      c.fill();
    }
    c.fillStyle = q.col == '#ff7a1a' ? '#111' : '#fff';
    c.textAlign = 'center';
    c.font = '800 ' + Math.round(u * 0.25) + 'px ' + UIF;
    c.fillText(q.label, q.x + q.w / 2, q.y + q.h * 0.66);
  }
  if (NAV.pend) {
    const d = Math.hypot(NAV.pend.x - C.x, NAV.pend.z - C.z);
    c.textAlign = 'center';
    c.fillStyle = '#ffd24a';
    c.font = '800 ' + Math.round(u * 0.26) + 'px ' + UIF;
    c.shadowColor = 'rgba(0,0,0,.8)';
    c.shadowBlur = 5;
    c.fillText('Pin: ' + fmtLen(d) + ' away (straight line) - tap SET WAYPOINT', W_ * 0.5 - u * 1.2, H_ - u * 0.4);
    c.shadowBlur = 0;
  } else if (NAV.wp && NAV.route) {
    c.textAlign = 'center';
    c.fillStyle = '#7fe3ff';
    c.font = '800 ' + Math.round(u * 0.26) + 'px ' + UIF;
    c.shadowColor = 'rgba(0,0,0,.8)';
    c.shadowBlur = 5;
    c.fillText('Route: ' + fmtLen(NAV.remain) + ' to go', W_ * 0.5 - u * 1.2, H_ - u * 0.4);
    c.shadowBlur = 0;
  }
}
