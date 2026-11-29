'use strict';
/* ===== batch 12: AI racers: RACES, DEATH RACES and rare STREET RACERS =====
   A racer is a traffic car taken off the lanes (state 3, kind 2, like a chasing cop) that follows a race route: it looks ahead along the route, takes bends at the speed its grip allows (a skill
   number per racer: grip 8.6-10 m/s2, top 64-76 m/s), slows for and overtakes traffic in its way (it moves over 3.5 m to the side that is free), gets a small catch-up push when far behind you,
   backs out when stuck, and is wrecked by a big hit (it is then out of the race).
   RACE: 4 racers on a grid; the order is by how far along the route each is; prizes for 1st / 2nd / 3rd. No police. You must pass the same checkpoint gates as in a time trial.
   DEATH RACE: the same with 5 racers that also try to ram you when you are close; every racer you wreck is 500 points, finishing 1st / 2nd / 3rd 1,500 / 1,000 / 500; medals by points.
   STREET RACERS: now and then (at most one, a chance every 100 s on the open road) a fast car joins the traffic ahead of you, a yellow light flashing over it; drive up behind or beside it and it
   challenges you to a race to the next town; first there wins. */
const RACE = {sr: null, srT: 60, pending: null};
const RACER_TYPES = [10, 12, 16, 18, 19],
  RACER_COLS = [0, 3, 6, 9, 12, 15, 1, 4, 7, 10];
/* a racer at distance S along the route, lat metres to the right of it */
function racerSpawn(Rt, S, lat, k, skill, aggr) {
  let j = 0;
  while (j < Rt.n - 2 && Rt.S[j + 1] < S) j++;
  const p = Rt.pts,
    dx = p[j * 3 + 3] - p[j * 3],
    dz = p[j * 3 + 5] - p[j * 3 + 2],
    l = Math.hypot(dx, dz) || 1,
    ux = dx / l,
    uz = dz / l,
    back = Math.min(0, S),
    x = p[j * 3] + ux * back,
    z = p[j * 3 + 2] + uz * back; /* (batch 66) S < 0: behind the start line */
  /* (batch 53) a grid slot off the asphalt (a narrow road) is moved in until it is on the road, well clear of the edge: racers used to start half in the barrier and hit it */
  {
    const ok = L => roadAt(x - uz * L, z + ux * L, p[j * 3 + 1] + 1) && Math.abs(RQ.lat) < RQ.hw - 1.3;
    if (!ok(lat)) {
      let f = null;
      for (const L of [lat * 0.7, lat * 0.45, -lat * 0.45, 0, -lat * 0.7])
        if (ok(L)) {
          f = L;
          break;
        }
      lat = f == null ? 0 : f;
    }
  }
  const sn = navSnap(x, z, 40);
  if (!sn) return null;
  const la = navLane(sn, x, z, ux, uz);
  if (!la) return null;
  const c = trPlace(
    la.e,
    la.u,
    skill.type != null ? skill.type : RACER_TYPES[k % RACER_TYPES.length],
    skill.type != null ? skill.col : RACER_COLS[k % RACER_COLS.length],
    0,
    7000 + k
  );
  if (!c) return null;
  c.x = c.px = x - uz * lat;
  c.z = c.pz = z + ux * lat;
  c.y = c.py = groundAt(c.x, c.z, p[j * 3 + 1] + 1);
  c.yaw = c.pyaw = Math.atan2(ux, -uz);
  c.v = 0;
  c.vx = c.vz = c.om = 0;
  c.state = 3;
  c.kind = 2;
  c.cm = 0;
  c.siren = 0;
  c.L = null;
  c.stk = 0;
  c.rev = 0;
  c.hn = 0;
  c.race = {
    Rt,
    fi: j,
    s: S,
    go: false,
    done: -1,
    skill,
    aggr: aggr || 0,
    off: lat,
    offT: lat,
    launch: 4,
    ramCd: aggr == 2 ? 1.2 : 3.5,
    name: ['Viper', 'Blaze', 'Ghost', 'Nova', 'Rook', 'Jinx', 'Vandal', 'Comet'][k % 8]
  };
  return c;
}
const _ra = (Rt, bi, s) => {
  let k = bi;
  while (k < Rt.n - 1 && Rt.S[k] < s) k++;
  return k;
};
/* (batch 87) a racer's tyres are YOUR tyres: the same sideways grip as your car (a base grip and the aero grip that grows with speed), not a flat 1.5 g (half of yours at speed, so they crawled round every bend) */
const racerA = (sk, v) => (sk.a0 != null ? sk.a0 + sk.a1 * v * v : sk.grip);
const racerVc = (sk, kc) => (sk.a0 != null ? (kc > sk.a1 + 1e-5 ? Math.sqrt(sk.a0 / (kc - sk.a1)) : 1e9) : Math.sqrt(sk.grip / kc));
/* (batch 87) a short cut: is the straight line from the car to (x,z) drivable? On the asphalt, or across open ground (no wall, tree, pole or rail, no big bump) for at most a third of it, and never more than 16 m from the route */
/* (batch 87) DRIFTING: a racer or a chasing cop that takes a bend near the limit of its tyres hangs its tail out, like you do: the body turns into the bend by up to ~23 degrees
   while the car travels round its line, and it straightens out on the way out (tyre smoke and black marks behind it). c.yaw is the body; the driving (racerStep, copFree) is done along
   the line it travels (c.yaw - c.dA), so the slide costs nothing: it is the look of a car on the limit. Some racers slide more than others. */
function aiDrive(c, dt) {
  const d0 = c.dA || 0;
  if (d0) c.yaw -= d0;
  const x0 = c.x,
    z0 = c.z;
  if (c.kind == 2) racerStep(c, dt);
  else copFree(c, dt);
  if (d0) c.pyaw += d0;
  if (Math.hypot(c.x - x0, c.z - z0) > 15) {
    c.dA = 0;
    return;
  } /* put back on the route: a fresh start */
  if (!c.alive || c.state !== 3 || c.spinT > 0 || c.air || c.rev > 0) {
    if (d0) c.yaw += d0;
    c.dA = 0;
    return;
  }
  const v = c.v,
    A = c.kind == 2 && c.race && c.race.skill ? racerA(c.race.skill, v) : copA(v),
    r = (v * Math.abs(c.om || 0)) / Math.max(1, A),
    sty = c.kind == 2 ? 0.75 + 0.55 * (((c.seed | 0) % 5) / 4) : 0.85;
  const tA =
    v > 15 && r > 0.55
      ? Math.sign(c.om) * Math.min(0.26, (r - 0.55) * 0.9 * sty)
      : 0; /* (batch 93) up to ~15 degrees (was 23: at 200 mph they looked like they were skating sideways round every bend) */
  let d = d0 + (tA - d0) * (1 - Math.exp(-dt * (Math.abs(tA) > Math.abs(d0) ? 2.2 : 1.8)));
  if (Math.abs(d) < 0.003) d = 0;
  c.dA = d;
  c.yaw += d;
}
/* (batch 87) how much road a racer has to straighten a bend with, along a route (the road's width less a car's width either side), worked out once per route point */
function racerRoom(Rt, k) {
  if (!Rt.room) {
    Rt.room = new Float32Array(Rt.n).fill(-1);
  }
  let w = Rt.room[k];
  if (w < 0) {
    const p = Rt.pts;
    w = roadAt(p[k * 3], p[k * 3 + 2], p[k * 3 + 1] + 1.5) ? Math.max(0, Math.min(12, 2 * RQ.hw - 4.5)) : 2;
    Rt.room[k] = w;
  }
  return w;
}
/* the bend it really drives: the route's own radius plus what the width of the road lets it open the line out by (the line cuts across the inside at the apex) */
const racerKc = (Rt, k, kc) => kc / (1 + kc * racerRoom(Rt, k) * 1.5);
function racerCutOK(c, Rt, bi, j, x, z, y1) {
  const dx = x - c.x,
    dz = z - c.z,
    d = Math.hypot(dx, dz),
    n = Math.max(2, Math.ceil(d / 4)),
    p = Rt.pts;
  let off = 0;
  for (let k = 1; k < n; k++) {
    const t = k / n,
      sx = c.x + dx * t,
      sz = c.z + dz * t,
      sy = c.y + (y1 - c.y) * t;
    if (roadAt(sx, sz, sy + 1.5) && Math.abs(RQ.lat) < RQ.hw - 0.9) {
      if (Math.abs(RQ.y - sy) > 2.2) return false;
    } else {
      if (++off > n * 0.34) return false;
      const g = terrainH(sx, sz);
      if (Math.abs(g - sy) > 1.6 || trStatic(sx, sz, 1.3, sy)) return false;
    }
    if (railHit(sx, sz, sy, 1.3) >= 0) return false;
    let md = 1e9;
    for (let q = bi; q <= j; q++) {
      const e = (p[q * 3] - sx) ** 2 + (p[q * 3 + 2] - sz) ** 2;
      if (e < md) md = e;
    }
    if (md > 256) return false;
  }
  return true;
}
function racerStep(c, dt) {
  c.px = c.x;
  c.pz = c.z;
  c.py = c.y;
  c.pyaw = c.yaw;
  c.age += dt;
  const R = c.race;
  if (!R) {
    c.state = 1;
    return;
  }
  const Rt = R.Rt,
    p = Rt.pts;
  /* where it is along the route */
  let bi = R.fi,
    bd = 1e18;
  for (let k = Math.max(0, bi - 4); k < Math.min(Rt.n, bi + 40); k++) {
    const d = (p[k * 3] - c.x) ** 2 + (p[k * 3 + 2] - c.z) ** 2;
    if (d < bd) {
      bd = d;
      bi = k;
    }
  }
  R.fi = bi;
  R.s = Rt.S[bi];
  if (R.done < 0 && R.s >= Rt.len - 10 && R.go) R.done = EV.t;
  /* (batch 63) knocked off its route and driving away (fast, so the stuck check never fires): more than 30 m from the route for 1.5 s, it is put back on it */
  if (R.go && R.done < 0) {
    R.lostT = bd > 900 ? (R.lostT || 0) + dt : 0;
    if (R.lostT > 1.5) {
      R.lostT = 0;
      if (racerRespot(c)) return;
    }
  } /* (batch 66: its own timer; it was written into offT, the racer's lane, and pulled every racer onto the centre line) */
  /* (batch 27) stuck for 5 s (a jam, a pile-up, a wall): it is put back on the route a little further on, on a clear spot */
  if (R.go && R.done < 0) {
    R.still = c.v < 2.5 ? (R.still || 0) + dt : 0;
    if (R.still > 2.4 && racerRespot(c)) return;
    if (R.still > 7) {
      R.still = 0;
      if (EV.run && EV.run.ev.type == 'rage') {
        c.race = null;
        trKill(c, 0);
        return;
      }
    } /* (batch 53) no clear spot to put it back on for 7 s: in a takedown it is removed, so the next wave can come */
  }
  if (!R.go || R.done >= 0) {
    const k = Math.exp(-dt * (R.done >= 0 ? 0.8 : 20));
    c.v *= k;
  } else {
    const v = c.v,
      sk = R.skill,
      ahead = _ra(Rt, bi, R.s + Math.max(8, v * 0.7));
    /* the tightest bend in the next stretch: the curvature of the circle through three points of it (Menger), at two distances, and the speed its grip allows there */
    let cornerV = 1e9;
    /* (batch 53) corners: the speed the tightest bend in the next ~3 s allows, looked at every 9 m (the two coarse samples above smoothed a 90-degree turn away), with the braking it takes to get there */
    {
      const bk = (sk.brk || 9) * 0.9,
        maxD = Math.max(90, v * 3.2),
        hd = q => {
          const a = _ra(Rt, bi, q),
            b = _ra(Rt, bi, q + 10);
          return Math.atan2(p[b * 3] - p[a * 3], -(p[b * 3 + 2] - p[a * 3 + 2]));
        };
      let h0 = hd(R.s - 8);
      for (let d = -2; d < maxD; d += 6) {
        const h1 = hd(R.s + d),
          kc0 = Math.abs(angd(h1, h0)) / 6;
        h0 = h1;
        const kc = kc0 > 1e-3 ? racerKc(Rt, _ra(Rt, bi, R.s + d), kc0) : 0;
        /* (batch 54) from where it is now, every 6 m: the scan began 12 m ahead, so a car already in a tight turn stopped seeing it and accelerated out wide */ if (
          kc > 1e-3
        ) {
          const vc = racerVc(sk, kc);
          cornerV = Math.min(cornerV, Math.sqrt(vc * vc + 2 * bk * Math.max(0, d)));
        }
      }
    }
    /* (batch 88) CRESTS: over a crest the car leaves the road (it cannot steer in the air); where a bend follows the crest it eases off to the speed that keeps it on the ground there (it used to fly off the route at 147 mph at one Downtown crest, every lap) */
    {
      const bk = (sk.brk || 9) * 0.9,
        yA = q => p[_ra(Rt, bi, q) * 3 + 1],
        hd = q => {
          const a = _ra(Rt, bi, q),
            b = _ra(Rt, bi, q + 10);
          return Math.atan2(p[b * 3] - p[a * 3], -(p[b * 3 + 2] - p[a * 3 + 2]));
        };
      for (let d = 4; d < Math.max(80, v * 2.5); d += 8) {
        const q = R.s + d,
          kv = (yA(q - 10) - 2 * yA(q) + yA(q + 10)) / 100;
        if (kv < -0.002) {
          const vcr = Math.sqrt(GRAV / -kv) * 1.05;
          if (vcr < v + 15 && Math.abs(angd(hd(q + Math.max(20, v * 0.9)), hd(q))) > 0.14)
            cornerV = Math.min(cornerV, Math.sqrt(vcr * vcr + 2 * bk * Math.max(0, d - 6)));
        }
      }
    }
    /* (batch 87) THE RACING LINE: into a bend it runs out wide, clips the inside at the apex and lets the car run out wide again, like you do (the road's full width, less a car's
       width): the bend it drives is much wider than the route's own centre line, so it carries more speed (the corner speeds above count on it) */
    R.lnT = (R.lnT || 0) - dt;
    if (R.lnT <= 0) {
      R.lnT = 0.1;
      const hd2 = q => {
        const a = _ra(Rt, bi, q),
          b = _ra(Rt, bi, q + 8);
        return Math.atan2(p[b * 3] - p[a * 3], -(p[b * 3 + 2] - p[a * 3 + 2]));
      };
      const n1 = Math.max(22, v * 0.9),
        hn = hd2(R.s + n1),
        tn = angd(hn, hd2(R.s)),
        tf = angd(hd2(R.s + n1 + Math.max(30, v * 1.4)), hn);
      /* the road's real edges where it is heading (the route is not always on the road's centre line; on a divided road it keeps to its own side of the median), as offsets from the route */
      R.oMin = -4.5;
      R.oMax = 4.5;
      {
        const a2 = Math.min(Rt.n - 1, ahead + 1),
          rx = p[a2 * 3] - p[ahead * 3],
          rz = p[a2 * 3 + 2] - p[ahead * 3 + 2];
        if (roadAt(p[ahead * 3], p[ahead * 3 + 2], p[ahead * 3 + 1] + 1.5)) {
          const sg = RQ.tx * rx + RQ.tz * rz >= 0 ? 1 : -1,
            la = RQ.lat,
            e = RQ.hw - 1.9;
          let lo = -e,
            hi = e;
          if (RQ.mm > 0.5) {
            if (la >= 0) lo = Math.min(e, MEDW + 1.6);
            else hi = -Math.min(e, MEDW + 1.6);
          }
          if (hi > lo) {
            const A = sg * (lo - la),
              B = sg * (hi - la);
            R.oMin = Math.min(A, B);
            R.oMax = Math.max(A, B);
          }
        }
      }
      const mid = (R.oMin + R.oMax) / 2,
        W = Math.max(0, (R.oMax - R.oMin) / 2);
      let L = 0;
      if (Math.abs(tn) > 0.16) L = mid + Math.sign(tn) * W * Math.min(1, Math.abs(tn) / 0.6);
      else if (Math.abs(tf) > 0.3) L = mid - Math.sign(tf) * W * 0.6 * Math.min(1, Math.abs(tf) / 0.8);
      R.line = v > 14 ? L : 0;
    }
    /* (batch 84) NITRO, EARNED AND SPENT LIKE YOURS: a tank (R.nos) that fills the way yours does (a slow trickle, the slipstream, holding top speed, near misses, the oncoming lane,
       taking you down) and empties at your rate while it burns (+26 % top speed, as yours). It goes for it: with the tank low it tucks into the slipstream of the car ahead. It burns it
       when it is losing (you ahead of it: by 60 m on Easy, 25 m on Normal, 10 m on Hard), to pass a racer just ahead, to hold you off when you close in (Normal, Hard), in the last
       900 m, and off the line if it has enough; only on a straight (never into a bend), and it stops before a bend to save the rest. A racer without nitro (a story lineup) has none. */
    {
      const dl = typeof DIFF != 'undefined' ? DIFF.lv : 1;
      if (R.nos == null) {
        R.nos = sk.nitro ? [0.3, 0.4, 0.55][dl] + ((c.seed | 0) % 5) * 0.05 : 0;
        R.fast = 0;
        R.opp = 0;
        R.nmP = {};
      }
      if (sk.nitro) {
        let earn = dt * 0.012;
        if ((c.slip || 0) > 0.15) earn += dt * 0.12 * c.slip;
        const vf = Math.min(53.65, (sk.vtop || sk.vmax) * 0.88);
        if (v > vf && !(R.nzT > 0)) {
          R.fast += dt;
          if (R.fast > 2) earn += dt * 0.05;
        } else R.fast = 0;
        R.nmT = (R.nmT || 0) - dt;
        if (R.nmT <= 0) {
          R.nmT = 0.1;
          const fx = Math.sin(c.yaw),
            fz = -Math.cos(c.yaw);
          for (const o of TR.cars) {
            if (!o.alive || o.kind !== 0 || o.state == 1) continue;
            const dx = o.x - c.x,
              dz = o.z - c.z;
            if (dx * dx + dz * dz > 400) {
              delete R.nmP[o.i];
              continue;
            }
            const f = dx * fx + dz * fz,
              l = dx * -fz + dz * fx,
              pf = R.nmP[o.i];
            R.nmP[o.i] = f;
            if (pf === undefined || pf > 0 === f > 0) continue;
            const gap = Math.abs(l) - (o.hw || 1) - c.hw;
            if (gap > -0.05 && gap < 1.5 && v > 14) earn += 0.07;
          }
        }
        if (roadAt(c.x, c.z, c.y + 1) && ROADS[RQ.ri] && !ROADS[RQ.ri].oneway) {
          const sg = Math.sin(c.yaw) * RQ.tx - Math.cos(c.yaw) * RQ.tz >= 0 ? 1 : -1;
          if (RQ.lat * sg < -0.6 && v > 12) {
            R.opp += dt;
            if (R.opp > 0.5) earn += dt * 0.05;
          } else R.opp = 0;
        }
        if (CC.on && CC.tdn && C.hitBy === R.name) {
          if (!R.tdg) {
            R.tdg = 1;
            earn += 0.35;
          }
        } else R.tdg = 0;
        R.nos = Math.min(1, R.nos + earn);
        const gapP = EV.run && EV.run.ps != null ? EV.run.ps - R.s : 0,
          left = Rt.len - R.s,
          straight = cornerV > v + 12;
        if (R.nzT > 0) {
          R.nos -= dt * 0.3;
          R.burnT = (R.burnT || 0) - dt;
          R.burnFor = (R.burnFor || 0) + dt;
          if (R.nos <= 0 || R.burnT <= 0 || cornerV < v || (cornerV < v + 4 && R.burnFor > 1.2)) {
            R.burnFor = 0;
            R.nos = Math.max(0, R.nos);
            R.nzT = 0;
          }
        } else {
          let racerAhead = false;
          for (const o of TR.cars) {
            if (!o.alive || o === c || o.kind !== 2 || !o.race || o.state !== 3) continue;
            const dx = o.x - c.x,
              dz = o.z - c.z,
              f = dx * Math.sin(c.yaw) - dz * Math.cos(c.yaw);
            if (f > 3 && f < 30 && Math.abs(dx * Math.cos(c.yaw) + dz * Math.sin(c.yaw)) < 6) {
              racerAhead = true;
              break;
            }
          }
          const launch = !R.started;
          R.started = 1;
          const want =
            launch ||
            gapP > [60, 25, 10][dl] ||
            racerAhead ||
            (dl > 0 && gapP < 0 && gapP > -30 && C.speed > v + 2) ||
            (dl > 0 && left < 900);
          if (want && R.nos >= 0.3 && (launch || (straight && v > 22)) && !(R.launch > 0 && !launch)) {
            R.nzT = 1;
            R.burnT = launch ? 1.4 : 99;
          }
        }
        /* chasing the slipstream when the tank is low */
        R.dsT = (R.dsT || 0) - dt;
        if (R.nos < 0.7 && !(R.nzT > 0) && R.dsT <= 0 && !(R.amb > 0) && !(R.defT > 0.5)) {
          R.dsT = 0.5;
          const fx = Math.sin(c.yaw),
            fz = -Math.cos(c.yaw);
          let tg = null,
            bf = 1e9;
          for (const o of [C].concat((EV.run && EV.run.racers) || [])) {
            if (o === c || (o !== C && (!o.alive || o.state !== 3))) continue;
            const dx = o.x - c.x,
              dz = o.z - c.z,
              f = dx * fx + dz * fz,
              l = dx * -fz + dz * fx;
            if (f > 8 && f < 40 && Math.abs(l) < 6 && f < bf) {
              bf = f;
              tg = {l};
            }
          }
          if (tg) R.offT = Math.max(-4.5, Math.min(4.5, R.off + tg.l * 0.8));
        }
      }
    }
    const vLim =
      (sk.vtop || sk.vmax) *
      (R.nzT > 0
        ? RACER_NZ
        : 1); /* (batch 54) the car's real top speed, +26 % while its nitro burns: exactly what your boost gives you (it was +8 % all the time and +20 % on nitro) */
    let vt = sk.vmax * (R.nzT > 0 ? RACER_NZ : 1);
    for (const L of [Math.max(40, v * 1.4), Math.max(80, v * 2.6)]) {
      const A = _ra(Rt, bi, R.s + 10),
        B = _ra(Rt, bi, R.s + 10 + L / 2),
        Cc = _ra(Rt, bi, R.s + 10 + L);
      const ax = p[A * 3],
        az = p[A * 3 + 2],
        bx = p[B * 3],
        bz = p[B * 3 + 2],
        cx = p[Cc * 3],
        cz = p[Cc * 3 + 2];
      const ar = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)),
        dd = Math.hypot(bx - ax, bz - az) * Math.hypot(cx - bx, cz - bz) * Math.hypot(cx - ax, cz - az),
        kc = dd > 1e-3 ? (2 * ar) / dd : 0;
      if (kc > 1e-4) {
        const vb = racerVc(sk, racerKc(Rt, B, kc)),
          dist = Math.max(0, Rt.S[A] - R.s);
        vt = Math.min(vt, Math.sqrt(vb * vb + 2 * (sk.brk || 9) * 0.9 * dist));
      }
    }
    /* catch-up: a little faster when far behind you, a little slower when far ahead */
    const gap = EV.run && EV.run.ps != null ? EV.run.ps - R.s : 0;
    {
      const e = (typeof DIFF != 'undefined' ? DIFF.lv : 1) == 0;
      vt *= e
        ? gap > 300
          ? 1.2
          : gap > 150
            ? 1.1
            : gap > 60
              ? 1.04
              : gap < -320
                ? 0.93
                : 1
        : gap > 250
          ? 1.35
          : gap > 120
            ? 1.25
            : gap > 25
              ? 1.15
              : gap < -320
                ? (typeof DIFF != 'undefined' ? DIFF.lv : 1) == 2
                  ? 1
                  : 0.95
                : 1;
    }
    /* (batch 88) Normal and Hard come back at you harder when you are ahead; Easy as before */ if (R.catchT > 0) {
      R.catchT -= dt;
      if (gap > 20) vt *= 1.12;
    }
    {
      const sf = slipRacer(c),
        dl0 = typeof DIFF != 'undefined' ? DIFF.lv : 1,
        rb = gap > 25 ? [1, 1.08, 1.18][dl0] : 1,
        story = !!(EV.run && EV.run.ev && EV.run.ev.lineup);
      let cap = vLim * sf * rb;
      /* (batch 92) KEEPING UP WITH YOU: in a free-roam race on Normal or Hard, with you 20 m+ ahead, it may go as fast as you are going (Hard: 5 % faster), your nitro included - whatever your car, upgrades and nitro, the field stays on you on the straights. Story races do not do this: there your car and its upgrades decide it. */
      /* (batch 93) and alongside you too (from 40 m behind you to 25 m ahead): it races you wheel to wheel at your pace instead of dropping back the moment it reaches you. Story races too now (a little under free roam), so a 200 mph car does not leave a story field standing */
      if (dl0 > 0 && gap > -25) {
        const near = gap <= 20,
          k = story ? (dl0 == 2 ? (near ? 1 : 1.02) : near ? 0.97 : 0.98) : dl0 == 2 ? (near ? 1.02 : 1.05) : near ? 1 : 1;
        cap = Math.max(cap, C.speed * k);
      }
      /* the cap moves smoothly: up quickly, down slowly (it used to jump between your speed and its own top speed as the gap crossed 20 m, and the racer lost 20+ mph in one frame) */
      {
        const cs = R.capS == null ? cap : R.capS;
        R.capS = cap > cs ? cs + (cap - cs) * Math.min(1, dt * 4) : cs + (cap - cs) * Math.min(1, dt * 0.6);
      }
      R.capV = R.capS;
      vt = Math.min(vt * sf, R.capS);
    } /* (batch 83) with you ahead, a racer may push past its car's top speed: 3 % on Normal, 8 % on Hard (it never could, so a quick player left the Hard racers behind) */ /* catch-up brings it up to its car's limit, never past it (a slipstream adds up to 6 %, as yours adds 8 %) */
    vt = Math.min(
      vt,
      cornerV
    ); /* (batch 54) the catch-up boost is for the straights only: it used to be applied after the corner limit, so a racer catching up took bends up to 46 % too fast and ran wide off the road */ /* (batch 53) it really comes back at you after you knock it out or leave it behind */ /* (batch 53) it chases harder when it is behind you, and eases off only when it is a long way ahead */
    /* traffic in the way: overtake on the free side */
    const sy = Math.sin(c.yaw),
      cy = -Math.cos(c.yaw),
      look = Math.max(40, v * 1.6),
      lat2 = (o, dx, dz) => {
        const ovx = Math.sin(o.yaw) * o.v,
          ovz = -Math.cos(o.yaw) * o.v,
          lt = dx * -cy + dz * sy,
          lv = ovx * -cy + ovz * sy;
        return [lt, lt + lv * 0.9];
      } /* where it is across our path now and in 0.9 s (a car changing lanes) */,
      inLane = (o, off) => {
        const dx = o.x - c.x,
          dz = o.z - c.z,
          f = dx * sy + dz * cy;
        if (f < 2 || f > look) return -1;
        const L = lat2(o, dx, dz),
          q = off - R.off;
        return Math.min(Math.abs(L[0] - q), Math.abs(L[1] - q), (L[0] - q) * (L[1] - q) < 0 ? 0 : 9) < 2.3 ? f : -1;
      }; /* (batch 90) a car only blocks it when really in its line (2.3 m, was 2.6) */ /* L is measured from this car; off is from the route centre, where this car is R.off */
    /* (batch 53) a civilian car in a racer's way that you cannot see (more than 140 m from you) simply turns off the road: racers no longer queue behind traffic out of your sight */
    for (const o of TR.cars) {
      if (!o.alive || o === c || o.kind != 0 || (o.state != 0 && o.state != 1)) continue;
      const dx = o.x - c.x,
        dz = o.z - c.z,
        f = dx * sy + dz * cy;
      if (f < 0 || f > 70) continue;
      /* (batch 88) a wreck too */ if (Math.abs(dx * -cy + dz * sy - 0) > 9) continue;
      if (Math.hypot(o.x - C.x, o.z - C.z) > 140) trKill(o, 0);
    }
    /* (batch 88) GOING ROUND: a stopped or crawling car (a wreck, a car pulling out) close ahead in its path: it picks the side with room and drives round it at a speed it can
       make the swerve at, instead of stopping behind it (the leader used to clip a car at a junction and the whole field queued behind the wreck until they were put back) */
    R.go2 = null;
    {
      let ob = null,
        bf = 1e9,
        bl = 0;
      for (const o of TR.cars) {
        if (!o.alive || o === c || (o.v > Math.max(4, v * 0.35) && o.state !== 1)) continue;
        const dx = o.x - c.x,
          dz = o.z - c.z,
          f = dx * sy + dz * cy;
        if (f < 2 || f > Math.max(30, v * 1.1) || f > bf) continue;
        const l = dx * -cy + dz * sy,
          w = (o.hw || 1) + (c.hw || 1) + 0.5;
        if (Math.abs(l - (R.offT - R.off) * 0.5) > w + 1.2) continue;
        ob = o;
        bf = f;
        bl = l;
      }
      if (ob) {
        const w = (ob.hw || 1) + (c.hw || 1) + 1.5,
          ok = L => {
            const px = c.x + sy * (bf + 3) + -cy * L,
              pz = c.z + cy * (bf + 3) + sy * L;
            return (
              !trStatic(px, pz, (c.hw || 1) + 0.3, c.y + 0.5) &&
              roadAt(px, pz, c.y + 2) &&
              Math.abs(RQ.lat) < RQ.hw - 0.6 &&
              railHit(px, pz, c.y, 1) < 0
            );
          };
        const A = bl + w,
          B = bl - w,
          pa = ok(A),
          pb = ok(B);
        let L = null;
        if (pa && pb) L = Math.abs(A) < Math.abs(B) ? A : B;
        else if (pa) L = A;
        else if (pb) L = B;
        if (L != null) {
          R.go2 = {o: ob, x: c.x + sy * (bf + 4) + -cy * L, z: c.z + cy * (bf + 4) + sy * L};
          vt = Math.min(vt, Math.max(0, (ob.state == 1 ? 0 : ob.v || 0) * Math.cos(angd(ob.yaw, c.yaw))) + 8 + bf * 2);
        } /* the swerve its tyres can make in the room it has (it used to slow to 13 m/s + 0.9 per metre for any car under a third of its speed) */
      }
    }
    const vtFree = vt;
    let block = null,
      bdist = 1e9;
    for (const o of TR.cars) {
      if (!o.alive || o === c || (R.go2 && o === R.go2.o)) continue;
      const f = inLane(o, R.off);
      if (f > 0 && f < bdist) {
        bdist = f;
        block = o;
      }
    }
    /* a car ahead that is turning or changing lanes (not going our way): be ready to stop behind it */
    for (const o of TR.cars) {
      if (!o.alive || o === c || o.kind == 2 || (R.go2 && o === R.go2.o)) continue;
      const dx = o.x - c.x,
        dz = o.z - c.z,
        f = dx * sy + dz * cy;
      if (f < 3 || f > look) continue;
      const lt = dx * -cy + dz * sy;
      if (Math.abs(lt) > 7) continue;
      const ad = Math.abs(angd(o.yaw, c.yaw));
      if (ad <= 0.12) continue;
      /* (batch 88) only a car that is in its path, or will be by the time it gets there, is a reason to brake: a car waiting at a junction beside the road, or oncoming in the other lane, used to stop the racers dead (every lap at one Harbor junction) */
      {
        const q = R.offT - R.off,
          lv = Math.sin(o.yaw) * o.v * -cy + -Math.cos(o.yaw) * o.v * sy,
          tt = Math.min(2, f / Math.max(v, 5)),
          l2 = lt + lv * tt,
          w = (o.hw || 1) + (c.hw || 1) + 0.6;
        if (Math.abs(lt - q) > w && Math.abs(l2 - q) > w && (lt - q) * (l2 - q) > 0) continue;
      }
      if (ad > 0.12) vt = Math.min(vt, Math.max(o.v * Math.cos(angd(o.yaw, c.yaw)), 0) + Math.max(0, f - 12) * 0.5);
    }
    if (block && block.kind === 2 && block.race && !(block.v < vtFree - 1.5)) {
      const gap = v * 0.38 + 7;
      if (bdist < gap) vt = Math.min(vt, block.v + (bdist - gap) * 0.6);
    } /* (batch 65) a racer ahead in its lane: hang back a car length or two (at the same speed they used to drive bumper to bumper and keep touching) */
    if (block && (block.v < v - 1 || block.v < vtFree - 1.5)) {
      /* (batch 88) it also goes past a car (a racer too) that is slower than it wants to go, instead of queueing behind it */ /* overtake on whichever side is clear; if neither is, slow down behind it in good time */
      let moved = false;
      for (const side of [R.off <= 0 ? 3.6 : -3.6, R.off <= 0 ? -3.6 : 3.6]) {
        const off = Math.max(-6, Math.min(6, R.off + side));
        let clear = true;
        for (const o of TR.cars) {
          if (!o.alive || o === c) continue;
          const dx = o.x - c.x,
            dz = o.z - c.z,
            f = dx * sy + dz * cy;
          if (f > -8 && f < bdist + 15) {
            const L = lat2(o, dx, dz),
              q = off - R.off;
            if (Math.min(Math.abs(L[0] - q), Math.abs(L[1] - q)) < 2.5 || (L[0] - q) * (L[1] - q) < 0) {
              clear = false;
              break;
            } /* (batch 90) it squeezes past with 2.5 m (was 2.9) */
          }
        }
        if (clear) {
          R.offT = off;
          moved = true;
          break;
        }
      }
      const closing = v - block.v,
        need = moved ? 8 : (closing * closing) / (2 * 12) + 6;
      if (!moved || bdist < need) vt = Math.min(vt, block.v + Math.max(0, bdist - 7) * 0.6);
    } /* (batch 89) pulling out to pass, it keeps its speed (it used to hang back until it was alongside); boxed in, it sits closer behind */ /* until it is actually beside it, it keeps a speed it can still stop from */ else if (
      !block
    ) {
      if (R.pref == null) R.pref = Math.max(-3.2, Math.min(3.2, R.off * 0.85));
      if (R.launch > 0) R.launch -= dt;
      else {
        const lt = R.pref * (R.line ? 0.3 : 1) + (R.line || 0);
        R.offT += (lt - R.offT) * (1 - Math.exp(-dt * (R.line ? 1.8 : 0.4)));
      } /* (batch 65) back to a lane of its own (its grid side), not the middle: they all used to converge on the route's centre line and drive on top of each other */ /* for the first 4 s it holds its grid lane (they used to dive for the middle together and crash) */
      /* (batch 53) defending: a car right behind you in a race gets its nose across your line (a move every 1.2 s, never more than 4 m off the route) */
      if (EV.run && EV.run.ev && EV.run.t >= 0 && !(c.spinT > 0)) {
        R.defT = (R.defT || 0) - dt;
        const dpx = C.x - c.x,
          dpz = C.z - c.z,
          fd = dpx * sy + dpz * cy,
          lt = dpx * -cy + dpz * sy;
        /* (batch 64) racing you for position (every racer event, takedowns too): with you close behind or alongside it floors it, lights its nitro when you draw level, and once its nose is ahead of yours it cuts across in front of you (a move every second, never more than 4.5 m off the route) */
        if (fd > -28 && fd < 9 && Math.abs(lt) < 10 && v > 12) {
          vt = Math.min(cornerV, vLim);
        } /* (batch 72) it no longer lights its nitro the moment you draw level (it matched your boost every time): its nitro runs on its own clock */
        if (R.aggr > 0 && R.defT <= 0 && fd < -1.5 && fd > -20 && Math.abs(lt) < 7 && v > 18) {
          R.defT = 2.5;
          /* (batch 88) a move every 2.5 s with you right behind (it weaved every second, out to 35 m) */ /* (batch 65) clean racers (aggr 0) race you for position but never block */ R.offT =
            Math.max(-4.5, Math.min(4.5, R.off + Math.sign(lt || 1) * Math.min(3, Math.abs(lt) + 0.8)));
        }
      }
    }
    /* (batch 65) a racer right beside it: move apart (they rubbed side by side for 20-50 s of every minute and got tangled) */
    /* (batch 66) any racer close ahead and not clearly to one side: ease off to keep 5.5 m + 0.22 s (the inLane test above can miss a car merging diagonally where the road narrows) */
    for (const o of TR.cars) {
      if (!o.alive || o === c || o.kind !== 2 || !o.race || o.state !== 3 || (R.go2 && o === R.go2.o)) continue;
      const dx = o.x - c.x,
        dz = o.z - c.z,
        f = dx * sy + dz * cy;
      if (f <= 0 || f > 16) continue;
      const lt = dx * -cy + dz * sy;
      if (Math.abs(lt - (R.offT - R.off)) < 2.9 && Math.abs(lt) < 3.2) vt = Math.min(vt, o.v + (f - (5.5 + v * 0.22)) * 0.7);
    }
    R.sepT = (R.sepT || 0) - dt;
    if (R.sepT <= 0) {
      for (const o of TR.cars) {
        if (!o.alive || o === c || o.kind !== 2 || !o.race || o.state !== 3) continue;
        const dx = o.x - c.x,
          dz = o.z - c.z,
          f = dx * sy + dz * cy,
          lt = dx * -cy + dz * sy;
        if (Math.abs(f) < 6 && Math.abs(lt) < 3.6) {
          R.offT = Math.max(-4.5, Math.min(4.5, R.off + (lt > 0 ? -1 : 1) * (3.8 - Math.abs(lt))));
          if (f > 0) vt = Math.min(vt, o.v - 1.5);
          R.sepT = 0.35;
          break;
        }
      }
    } /* the one behind yields */
    if (R.oMax > R.oMin) R.offT = Math.max(R.oMin, Math.min(R.oMax, R.offT)); /* (batch 87) never aim past the road's edge */
    R.off += (R.offT - R.off) * Math.min(1, dt * 2.6);
    let tx = p[ahead * 3],
      tz = p[ahead * 3 + 2];
    {
      const a2 = Math.min(Rt.n - 1, ahead + 1),
        dx = p[a2 * 3] - tx,
        dz = p[a2 * 3 + 2] - tz,
        l = Math.hypot(dx, dz) || 1;
      /* (batch 53) never aim off the asphalt: an offset that would put the car on the verge or into the barrier is pulled back towards the route */
      R.rdT = (R.rdT || 0) - dt;
      if (R.rdT <= 0) {
        R.rdT = 0.15;
        if (R.off !== 0 && !(roadAt(tx - (dz / l) * R.off, tz + (dx / l) * R.off, c.y + 1) && Math.abs(RQ.lat) < RQ.hw - 1.1)) {
          R.offT *= 0.4;
          R.off *= 0.6;
          R.launch = 0;
        }
      }
      tx += (-dz / l) * R.off;
      tz += (dx / l) * R.off;
    }
    /* (batch 87) SHORT CUTS: it looks further along the route (up to ~1.5 s ahead) and, where the straight line there is drivable (across a junction, the inside of a bend, the corner
       of a lot), it aims straight for it instead of following the road round, as you would */
    if (v > 14 && R.go && !(R.amb > 0) && !(c.spinT > 0)) {
      R.cutT = (R.cutT || 0) - dt;
      if (R.cutT <= 0) {
        R.cutT = 0.15;
        R.cut = -1;
        for (const m of [2.2, 1.7, 1.3]) {
          const D = Math.min(95, Math.max(22, v * 0.7 * m)),
            j = _ra(Rt, bi, R.s + D);
          if (j <= ahead + 1) continue;
          const j2 = Math.min(Rt.n - 1, j + 1),
            ex = p[j2 * 3] - p[j * 3],
            ez = p[j2 * 3 + 2] - p[j * 3 + 2],
            el = Math.hypot(ex, ez) || 1,
            ox = p[j * 3] - (ez / el) * R.off * 0.5,
            oz = p[j * 3 + 2] + (ex / el) * R.off * 0.5;
          if (racerCutOK(c, Rt, bi, j, ox, oz, p[j * 3 + 1] || c.y)) {
            R.cut = j;
            R.cx = ox;
            R.cz = oz;
            break;
          }
        }
      }
      if (R.cut > ahead && R.cut > bi) {
        tx = R.cx;
        tz = R.cz;
      }
    } else R.cut = -1;
    /* (batch 80) THE AMBUSH: now and then (one racer at a time; every 20-28 s on Easy, 14-22 s on Normal, 10-16 s on Hard) a racer AHEAD of you pulls into your lane in front of you, eases off to let you
       draw level (it starts 15-60 m ahead and eases off harder the further ahead it is), then slams into you (the fight below); a clean racer (aggr 0) never does. No warning (batch 81). It gives up after 9 s, or once it has hit you. */
    if (R.aggr && EV.run && EV.run.t > 2 && !TUM.on && !CC.on) {
      const dpx = C.x - c.x,
        dpz = C.z - c.z,
        fy = dpx * sy + dpz * cy,
        ly = dpx * -cy + dpz * sy,
        dl = typeof DIFF != 'undefined' ? DIFF.lv : 1;
      if (R.ambCd == null) R.ambCd = 6 + ((c.seed | 0) % 9);
      R.ambCd -= dt;
      if (
        !(R.amb > 0) &&
        R.ambCd <= 0 &&
        (!RACE.amb || !RACE.amb.alive || !(RACE.amb.race && RACE.amb.race.amb > 0)) &&
        fy < -12 &&
        fy > -35 &&
        Math.abs(ly) < 10 &&
        C.speed > 16 &&
        !(c.spinT > 0)
      ) {
        R.amb = 5;
        R.ambHit = 0;
        RACE.amb = c;
        RACE.ambN = (RACE.ambN || 0) + 1;
        R.ambCd = [30, 22, 16][dl] + TR.rng() * [10, 8, 8][dl];
      } /* (batch 81) no call-out: the ambush comes without warning */ else if (R.ambCd <= 0) R.ambCd = 1.5;
      if (R.amb > 0) {
        R.amb -= dt;
        if (fy < -5) {
          /* still ahead of you: into your lane, easing off a little so you catch it (batch 88: never more than 10 % under your speed; it used to crawl for you) */ vt =
            Math.min(vt, Math.max(12, C.speed * 0.9));
          R.offT = Math.max(-4.5, Math.min(4.5, R.off + Math.max(-1.6, Math.min(1.6, -ly * 0.5))));
        } else R.ramCd = Math.min(R.ramCd, 0);
        if (C.t - (C.hitByT || -99) < 0.2 && C.hitBy === R.name) R.ambHit = 1;
        if (R.ambHit || fy > 14) R.amb = 0;
      }
    }
    /* a death racer goes for you when you are close */
    if (R.aggr && EV.run && !TUM.on) {
      R.ramCd -= dt;
      const dpx = C.x - c.x,
        dpz = C.z - c.z,
        dp = Math.hypot(dpx, dpz);
      if (EV.run.ev && EV.run.ev.type == 'death' && dpx * sy + dpz * cy < -6 && dp < 110)
        vt = Math.min(
          vt,
          Math.max(C.speed * 1.04, 26)
        ); /* (batch 53) a death racer stays in reach of you instead of running away from you: it is a fight */
      /* (batch 53) THE FIGHT: within 75 m it comes for you: from behind it aims at your rear corner (a PIT), alongside it swings into your door, then it backs off a second and comes again */
      const dth = EV.run.ev && EV.run.ev.type == 'death';
      R.fT = dp < (dth ? 75 : 30) && R.ramCd <= 0 ? (R.fT || 0) + dt : 0;
      if (!dth && R.fT > 3) {
        R.ramCd = 6 + TR.rng() * 4;
        R.fT = 0;
      } /* (batch 88) in a race it goes for you only when you are within 30 m, and gives up after 3 s to get on with the race (it chased you from 75 m, for as long as it took) */
      if (dp < (dth ? 75 : 30) && R.ramCd <= 0 && C.speed > 15 && !(c.spinT > 0) && dpx * sy + dpz * cy > (dth ? -28 : -6)) {
        /* (only a moving target: a racer does not park itself against you when you have stopped) */ const lt = dpx * -cy + dpz * sy,
          side = Math.sign(lt || 1),
          fwd = dpx * sy + dpz * cy,
          cvx = C.vx,
          cvz = C.vz,
          cs = Math.hypot(cvx, cvz) || 1,
          lead = Math.min(0.6, dp / Math.max(8, v));
        let ax = C.x + cvx * lead,
          az = C.z + cvz * lead;
        if (fwd > 2) {
          ax -= (cvx / cs) * 2.2;
          az -= (cvz / cs) * 2.2;
        }
        ax -= (-cvz / cs) * side * 0.4;
        az -= (cvx / cs) * side * 0.4;
        /* (batch 54) it only cuts straight at you when that line is along the road (you close by, or ahead down the road), and only onto asphalt: it used to dive across the inside of bends after you, off the road */ const ra =
            Math.atan2(tx - c.x, -(tz - c.z)),
          aa = Math.atan2(ax - c.x, -(az - c.z));
        if ((dp < 16 || Math.abs(angd(aa, ra)) < 0.35) && roadAt(ax, az, c.y + 1)) {
          tx = ax;
          tz = az;
          vt = Math.max(vt, Math.min(C.speed + 18, cornerV * 1.05, vLim));
        } else vt = Math.max(vt, Math.min(C.speed + 12, cornerV, vLim));
        if (dp < 4.8) R.ramCd = dth ? 1.1 : 5 + TR.rng() * 4;
      }
    }
    /* (batch 88) the point it steers at moves smoothly (switching between a short cut and the road used to jerk the steering) */
    {
      if (R.ax == null || Math.hypot(R.ax - tx, R.az - tz) > 40) {
        R.ax = tx;
        R.az = tz;
      } else {
        const k = 1 - Math.exp(-dt / 0.18);
        R.ax += (tx - R.ax) * k;
        R.az += (tz - R.az) * k;
      }
      if (Math.hypot(C.x - c.x, C.z - c.z) >= 16) {
        tx = R.ax;
        tz = R.az;
      }
    }
    if (R.go2) {
      tx = R.go2.x;
      tz = R.go2.z;
    }
    if (c.rev > 0) {
      c.rev -= dt;
      c.yaw += c.revS * 1.1 * dt;
      c.v = 0;
      c.x -= sy * 4 * dt;
      c.z -= cy * 4 * dt;
      c.vx = -sy * 4;
      c.vz = -cy * 4;
      if (trStatic(c.x, c.z, c.hw + 0.1, c.y)) {
        c.x += _sx;
        c.z += _sz;
      }
      const g = groundAt(c.x, c.z, c.y + 0.5);
      c.y += (g - c.y) * Math.min(1, dt * 18);
      return;
    }
    if (c.stk > 0.8 && c.v < 2) {
      c.rev = 1;
      c.revS = angd(Math.atan2(tx - c.x, -(tz - c.z)), c.yaw) > 0 ? -1 : 1;
      c.stk = 0.3;
    }
    if (c.spinT > 0) {
      c.spinT -= dt;
      c.v *= Math.exp(-dt * 0.75);
      c.ks = c.ks || 0;
      if (c.spinT <= 0) {
        c.yaw = c.yaw;
        c.ks *= 0.3;
      }
    } /* spinning out: no steering, it slides on and loses speed */
    const err = angd(Math.atan2(tx - c.x, -(tz - c.z)), c.yaw),
      maxYr = Math.min(2.4, (racerA(sk, v) * 1.2) / Math.max(v, 4)),
      yr = c.spinT > 0 || c.air ? 0 : Math.max(-maxYr, Math.min(maxYr, err * 3)) * (c.loose > 0 ? Math.max(0.2, 1 - c.loose * 0.9) : 1);
    c.om = yr;
    c.yaw += yr * dt;
    {
      const ea = Math.abs(angd(Math.atan2(tx - c.x, -(tz - c.z)), c.yaw));
      if (ea > 0.75 && !(c.spinT > 0)) vt = Math.min(vt, v * 0.98);
    } /* (batch 54) still turning in (pointing well away from where it is going): it does not put the power down yet */
    R.cv = cornerV;
    R.vt = vt;
    const vCapA = Math.max(sk.vmax * (R.nzT > 0 ? RACER_NZ : 1), (R.capV || 0) * 0.97),
      accNow =
        sk.acc *
        (1 - 0.8 * Math.pow(Math.min(1, v / vCapA), 1.6)) *
        (R.nzT > 0 ? 1.9 : 1) *
        ((EV.run && EV.run.ps != null ? EV.run.ps - R.s : 0) > 25 ? [1, 1.15, 1.3][typeof DIFF != 'undefined' ? DIFF.lv : 1] : 1),
      a = vt < v ? Math.max(-(sk.brk || 11), (vt - v) * 5) : Math.min(accNow, (vt - v) * 1.6);
    /* (batch 87) it brakes as hard as its plan counts on (the brake used to come on in proportion to the overspeed, at about a third of what the corner speeds assumed, so it arrived at tight turns 20-25 mph too fast) */ if (
      !(c.spinT > 0) &&
      !c.air
    )
      c.v = Math.max(
        0,
        Math.min(Math.max(vLim * (1 + 0.06 * (c.slip || 0)), R.capV || 0, v - 7 * dt), v + a * dt)
      ) /* over its cap it slows like a car coasting (7 m/s2), never in one frame */ /* (batch 92) the cap is the one worked out above (it was always the car's own top speed: the catch-up pushes never reached the straights) */;
    c.brake = a < -2.5 ? 1 : 0;
    if (c.v < 1.5) c.stk += dt;
    else if (c.stk > 0) c.stk = Math.max(0, c.stk - dt * 0.5);
  }
  const mvy = c.spinT > 0 && c.sdir != null ? c.sdir + angd(c.yaw, c.sdir) * Math.max(0, 1 - c.spinT / 0.45) : c.yaw,
    sy = Math.sin(mvy),
    cy = Math.cos(mvy);
  c.vx = sy * c.v;
  c.vz = -cy * c.v;
  c.x += c.vx * dt;
  c.z += c.vz * dt;
  /* (batch 53) a knock: a sideways drift and a spin that die away in about half a second */ if (c.kx || c.kz) {
    c.x += c.kx * dt;
    c.z += c.kz * dt;
    c.vx += c.kx;
    c.vz += c.kz;
    const kl = Math.hypot(c.kx, c.kz),
      nk = Math.max(0, kl - dt * (c.loose > 0 ? 6.5 : 14) - kl * dt * 0.8);
    c.kx *= nk / kl;
    c.kz *= nk / kl;
    if (nk < 0.15) c.kx = c.kz = 0;
  }
  if (c.ks) {
    c.yaw += c.ks * dt;
    c.ks *= Math.exp(-dt * (c.spinT > 0 ? 0.8 : c.loose > 0 ? 1.6 : 4));
    if (Math.abs(c.ks) < 0.02) c.ks = 0;
  }
  /* (batch 54) the sideways slide is scrubbed off by the tyres (a steady ~0.7 g while they are loose), so a shove carries it several metres across: off the road if you push it there */ if (
    c.loose > 0
  )
    c.loose -= dt;
  for (const o of [-1, 1]) {
    const px = c.x + sy * o * c.hl * 0.55,
      pz = c.z - cy * o * c.hl * 0.55;
    if (trStatic(px, pz, c.hw + 0.1, c.y)) {
      const vh = Math.hypot(c.vx, c.vz);
      c.x += _sx;
      c.z += _sz;
      c.v *= 0.6;
      c.stk += 0.2;
      if (c.state == 3 && c.alive && C.t - (c.pHitT ?? -99) < 2 && vh > 9) {
        /* (batch 54) a racer you hit that goes into a wall or a pole within 4 s, at 20 mph or more, is taken down (and it is your takedown) */ c.state = 1;
        c.wt = 0;
        c.byP = 1;
        TR.stat.wrecks++;
        trFlipKick(c, Math.max(1.6e5, 0.5 * c.m * vh * vh));
        evTakedown(c);
        boostTakedown(c);
        return;
      } /* (batch 76) thrown as hard as it hit (it was always 900 kJ: a nudge into a pole at 20 mph sent it cartwheeling into the sky) */
    }
  }
  if (c.state == 3 && railRacer(c)) return;
  /* (batch 93) THE ROAD UNDER A RACER is the route's own road when it is on it: over a bridge or up an elevated ramp the ground probes found the ground UNDERNEATH, so at speed it 'saw' a crest,
     took off, flew under the deck and popped back up onto it (or was put back on the route): a glitch on the racers' every lap of some routes */
  const Rr = c.race && c.race.Rt,
    rI = Rr ? Math.min(Rr.n - 1, c.race.fi | 0) : 0,
    rY = Rr ? Rr.pts[rI * 3 + 1] : null,
    onR = Rr && Math.hypot(c.x - Rr.pts[rI * 3], c.z - Rr.pts[rI * 3 + 2]) < 9 && c.y > rY - 6;
  const rYat = q => {
    const k = _ra(Rr, Math.max(0, rI - 6), q);
    return Rr.pts[k * 3 + 1];
  }; /* (batch 54) the guard rails stop racers too (they used to drive through them) */
  /* (batch 54) JUMPS, with your car's rule: it follows the road only while the road pushes up on it; over a crest or off a ramp lip, where the ground falls away faster than gravity (24 m/s2, as yours) can pull it down,
     it leaves the road with the road's own vertical speed and flies a ballistic arc (no steering, no power) until it lands. It used to be glued to the ground. */
  if (c.air) {
    c.vy -= GRAV * dt;
    c.y += c.vy * dt;
    c.airT = (c.airT || 0) + dt;
    const g = gw(c.x, c.z, (onR ? Math.max(c.y, rY) : c.y) + 0.5);
    if (c.y <= g && c.vy <= 0) {
      c.y = g;
      c.air = 0;
      c.vy = 0;
      c.gs = c.gsp = g;
      c.landT = 0.3;
      c.kv = 0;
    }
    c.pitch += (Math.atan2(c.vy, Math.max(8, c.v)) * 0.6 - c.pitch) * Math.min(1, dt * 3);
    c.roll *= 0.97;
  } else {
    const g = gw(c.x, c.z, Math.max(c.y, c.gs ?? c.y, onR ? rY : -1e9) + 1);
    const v = c.v;
    /* probed from above: climbing a ramp fast, the car used to lag under the ramp surface and lose it */ if (
      c.gs == null ||
      Math.abs(c.gs - g) > 3
    ) {
      c.gs = g;
      c.gsp = g;
    }
    c.gs += (g - c.gs) * (1 - Math.exp(-dt / 0.03));
    let vG = (c.gs - c.gsp) / dt;
    c.gsp = c.gs;
    {
      const vm = 0.7 * v + 4;
      vG = Math.max(-vm, Math.min(vm, vG));
    } /* the ground's own vertical speed under the car, smoothed as for yours */
    if (v > 16 && c.state == 3) {
      const d = Math.max(3.5, Math.min(9, v * 0.09)),
        hA = onR ? g + rYat(c.race.s + d) - rYat(c.race.s) : gw(c.x + sy * d, c.z - cy * d, c.y),
        hB = onR ? g + rYat(c.race.s - d) - rYat(c.race.s) : gw(c.x - sy * d, c.z + cy * d, c.y);
      /* on the route: the route's own rise and fall */ const kv =
        (Math.max(-d, Math.min(d, hA - g)) + Math.max(-d, Math.min(d, hB - g))) / (d * d);
      c.kv = (c.kv || 0) + (kv - (c.kv || 0)) * (1 - Math.exp(-dt / 0.06));
      if (c.landT > 0) c.landT -= dt;
      else if (-c.kv * v * v > GRAV && Math.abs(c.y - g) < 0.6) {
        c.air = 1;
        c.airT = 0;
        c.vy = vG;
        c.y = g;
      }
    } else c.kv = 0;
    if (!c.air) {
      c.y += (g - c.y) * Math.min(1, dt * 30);
      if (c.y < g) c.y = g;
    }
    const gf = groundAt(c.x + sy * 1.6, c.z - cy * 1.6, c.y + 0.5),
      gb = groundAt(c.x - sy * 1.6, c.z + cy * 1.6, c.y + 0.5);
    c.pitch += (Math.atan2(gf - gb, 3.2) - c.pitch) * Math.min(1, dt * 10);
    c.roll *= 0.9;
  }
  /* (batch 54) the body jolt from a hit (the same spring as yours) */ {
    const K = 120,
      D = 7.5;
    c.jrv = (c.jrv || 0) + (-K * (c.jr || 0) - D * (c.jrv || 0)) * dt;
    c.jr = Math.max(-0.16, Math.min(0.16, (c.jr || 0) + c.jrv * dt));
    c.jpv = (c.jpv || 0) + (-K * (c.jp || 0) - D * (c.jpv || 0)) * dt;
    c.jp = Math.max(-0.1, Math.min(0.1, (c.jp || 0) + c.jpv * dt));
    if (Math.abs(c.jr) + Math.abs(c.jrv) > 0.001) c.roll = c.jr;
    if (Math.abs(c.jp) + Math.abs(c.jpv) > 0.001) c.pitch += c.jp - (c.jpPrev || 0);
    c.jpPrev = c.jp;
  }
}
/* (batch 53) a racer is one of the playable cars: the pool car about as fast as yours (the lead racer 3 % faster), driven with that car's own figures: its grip, top speed, acceleration and braking, a little under what you can do with it (95-99 %) */
let _rTier = null; /* (batch 54) the event's car band (km/h), from its difficulty */
function racerCarNear(want, used) {
  let b = null;
  const T = _rTier;
  if (T) want = Math.max(T[0] + 5, Math.min(T[1] - 5, want));
  for (const p of RACER_POOL) {
    if (used && used.has(p.id)) continue;
    if (T && (p.top < T[0] || p.top > T[1])) continue;
    if (!b || Math.abs(p.top - want) < Math.abs(b.top - want)) b = p;
  }
  if (!b && T) {
    for (const p of RACER_POOL) if (p.top >= T[0] && p.top <= T[1] && (!b || Math.abs(p.top - want) < Math.abs(b.top - want))) b = p;
  }
  b = b || RACER_POOL[0];
  if (used) used.add(b.id);
  return b;
}
/* (batch 72) a racer's nitro shows as a flame from its exhausts; (batch 84) +26 % top speed, as yours, from a tank it has to earn (see racerStep) */
const RACER_NZ = 1.26; /* (batch 84) exactly yours (it was 18 %) */
/* (batch 92) STORY RACERS DRIVE FOR REAL: a lineup's skill (written as .55-.78) used to be their share of their car's top speed and grip, so a story rival did 55-78 % of what
   its car could; now .77-.88 in chapter 1 (keeping who is faster than whom) plus 3 % a chapter (up to ~1.0 by chapter 5): in your stock car the later races are a fight, and upgrades are how you win them */
/* per race, measured (a steady bot at 75 % of its car's cornering, with nitro, on Normal): stock you lose, fully upgraded you win; these races were out of line */
const STORY_SKK = {
  fennec: 0.75,
  ray: 0.95,
  saint: 0.91,
  dunes: 0.96,
  road: 0.94,
  house: 0.86,
  house2: 0.86,
  crane: 1.04
}; /* fennec, the first race: a photo finish with the engine and tyre upgrades your starting money buys */
function racerStorySk(s) {
  const ch = typeof STORY != 'undefined' && STORY.ch ? STORY.ch : 1,
    id = ((typeof EV != 'undefined' && EV._starting && EV._starting.id) || '').replace(/^story_c\d+_/, '');
  return (
    (0.77 + (Math.max(0.5, Math.min(0.8, s || 0.7)) - 0.55) * 0.5 + 0.03 * (ch - 1)) *
    (STORY_SKK[id] || 1) *
    ((typeof window != 'undefined' && window.__storySkTest) || 1)
  );
} /* __storySkTest: the story FLOW test (tests/rstory.js) turns the rivals down so its slow bot can get through; how hard the races really are is measured by tests/rstorydiff.js */
function racerSkillFor(pc, sk, nitro) {
  const r = pc.def.real,
    vm = 1 + (r.top / 308 - 1) * 0.75,
    gr = Math.pow(r.lat / 1.05, 0.9),
    ac = Math.pow(3.7 / r.t100, 0.8),
    br = Math.pow(34 / r.brk, 0.9);
  const ak = Math.max(0.7, Math.min(2, 1 + (r.lat - 1.05) * 2.2)),
    gk =
      [0.7, 0.97, 1.04][typeof DIFF != 'undefined' ? DIFF.lv : 1] ||
      0.97; /* (batch 87) Easy racers take a bend ~16 % slower than you can, Normal ~1.5 %, Hard 2 % past your limit (batch 90) */
  return {
    grip: 15 * gr * sk,
    a0: 22 * gr * sk * gk,
    a1: 0.0042 * ak * sk * gk,
    vmax: (r.top / 3.6) * sk,
    vtop: r.top / 3.6,
    acc: 12 * ac * sk,
    brk: 21 * br,
    type: pc.type,
    col: pc.col,
    car: pc.id,
    nitro: nitro ? 1 : 0
  };
}
const racerMyTop = () => {
  const d = CAR_ROSTER[CARSEL.cur];
  return d ? (typeof upgReal == 'function' ? upgReal(d).top : d.real.top) : 300;
};
const racerDiff = () => {
  const ev = (EV.run && EV.run.ev) || EV._starting;
  return ev && typeof evDiff == 'function' ? evDiff(ev) : 2;
};
let _rUsed = null;
const racerSkill = (k, n, hard) => {
  if (k == 0) _rUsed = new Set();
  const d = racerDiff();
  _rTier = EV_DTOP[d];
  const dl = typeof DIFF != 'undefined' ? DIFF.lv : 1,
    pc = racerCarNear(racerMyTop() * (hard ? 1.07 : 1.03) * (1 - 0.032 * k) * (typeof DIFF != 'undefined' ? DIFF.car[dl] : 1), _rUsed);
  _rTier = null;
  return racerSkillFor(
    pc,
    Math.min(1.02, ((hard ? 1 : 0.99) - 0.018 * k - [0, 0.07, 0.025, 0][d]) * (typeof DIFF != 'undefined' ? DIFF.racer[dl] : 1)),
    1
  );
}; /* (batch 63) the difficulty setting */ /* (batch 54) easy racers drive a little below their best too */ /* (batch 53) they drive their cars almost flat out */
/* the field for an event: n racers on the grid behind the start line, two abreast */
function racerGrid(Rt, n, aggr) {
  /* you are on the front row on the right (24 m along the route); the racers: beside you on the left, then two by two behind */ const G = [
    [24, -3.4],
    [15, 3.4],
    [15, -3.4],
    [6, 3.4],
    [6, -3.4],
    [-3, 3.4],
    [-3, -3.4],
    [-12, 3.4],
    [-12, -3.4],
    [-21, 0],
    [-30, 0]
  ];
  const out = [];
  const ev = EV._starting,
    LU = ev && ev.lineup;
  if (LU) n = LU.length;
  /* (batch 66) no two cars on the grid overlap: on a narrow road the two of a row used to be squeezed onto each other (they touched from the first frame); a slot that would overlap a car already there is skipped and the racer goes to the next row back */
  const p0 = Rt.pts,
    tx = p0[3] - p0[0],
    tz = p0[5] - p0[2],
    tl = Math.hypot(tx, tz) || 1,
    ux = tx / tl,
    uz = tz / tl,
    placed = [[C.x, C.z]],
    clash = (x, z) =>
      placed.some(q => {
        const dx = x - q[0],
          dz = z - q[1],
          f = dx * ux + dz * uz,
          l = -dx * uz + dz * ux;
        return Math.abs(f) < 9.5 && Math.abs(l) < 2.7;
      });
  let gi = 0;
  for (let k = 0; k < n; k++) {
    /* (batch 58) a story event names its racers and their cars */ const lu = LU && LU[k],
      pc = lu && RACER_POOL.find(p => p.id == lu.car);
    let c = null;
    for (; gi < G.length && !c; gi++) {
      c = racerSpawn(
        Rt,
        G[gi][0],
        G[gi][1],
        k,
        pc
          ? racerSkillFor(
              pc,
              Math.min(1.04, racerStorySk(lu.sk) * (typeof DIFF != 'undefined' ? DIFF.story[DIFF.lv] : 1)),
              lu.nitro != null ? lu.nitro : 1
            )
          : racerSkill(k, n, aggr),
        lu && lu.aggr != null ? lu.aggr : aggr ? 2 : 1
      );
      if (c && clash(c.x, c.z)) {
        c.race = null;
        trKill(c, 0);
        c = null;
      }
    }
    if (c) placed.push([c.x, c.z]);
    if (c && lu) {
      c.race.name = lu.name;
      c.race.who = lu.who;
      if (lu.ally) c.race.ally = 1;
    }
    /* (batch 53) every racer tries to take you down, in every mode */ if (c) out.push(c);
  }
  return out;
}
/* (batch 27) TAKEDOWN: the pack sets off 70-300 m ahead of you, two abreast, a little slower than race racers (top 50-60 m/s), not ramming */
/* (batch 53) TAKEDOWN waves: three racers, each a different playable car a little slower than yours, already rolling S0 metres along the route (ahead of you); when you have wrecked or passed them the next three appear further on */
let _pkUsed = new Set();
function racerPack(Rt, n, S0, wave) {
  const out = [];
  if (!wave) _pkUsed = new Set();
  if (_pkUsed.size > RACER_POOL.length - n) _pkUsed = new Set();
  for (let k = 0; k < n; k++) {
    const S = (S0 || 200) + k * 48;
    if (S > Rt.len - 70) break;
    const d = racerDiff();
    _rTier = EV_DTOP[d];
    const dl = typeof DIFF != 'undefined' ? DIFF.lv : 1,
      pc = racerCarNear(racerMyTop() * (0.98 - 0.03 * k) * (typeof DIFF != 'undefined' ? DIFF.car[dl] : 1), _pkUsed);
    _rTier = null;
    const c = racerSpawn(
      Rt,
      S,
      k & 1 ? -3.4 : 3.4,
      k + (wave || 0) * 3,
      racerSkillFor(pc, Math.min(1.02, (0.97 - 0.02 * k - [0, 0.06, 0.02, 0][d]) * (typeof DIFF != 'undefined' ? DIFF.racer[dl] : 1)), 1),
      1
    );
    /* (batch 64) the pack drives cars about as fast as yours (they were 8-16 % slower) */ if (c) out.push(c);
  }
  return out;
}
/* (batch 53) a racer that has crashed in a plain race is back on the road after 2.2 s (further on, on a clear spot), not out for the rest of the race; takedowns and death races keep their wrecks */
function racerRecover(c, dt) {
  const R = c.race,
    ev = EV.run && EV.run.ev;
  if (!R || !ev || (ev.type != 'race' && ev.type != 'death' && ev.type != 'rage') || R.done >= 0 || !R.go) return false;
  if (ev.type == 'rage' && c.byP) return false;
  /* (batch 53) in a takedown a racer that crashed on its own comes back too; one YOU took down stays down */ c.recT = (c.recT || 0) + dt;
  /* (batch 76) one YOU took down in a race or a death race is out for 5 s (6 s) and comes back where it crashed or behind it, with no catch-up push: it used to be back in 2.2 s, up to 145 m AHEAD of its wreck and pushed on for 12 s, so a takedown won you nothing */
  if (c.recT > (c.byP ? (ev.type == 'death' ? 4.5 : 3.5) : ev.type == 'death' ? 3.5 : 2.2) && racerRespot(c, !!c.byP)) {
    c.recT = 0;
    R.catchT = c.byP ? 8 : 12;
    /* (batch 92) taken down: out 3.5 s (was 5) and then it chases you back */ c.byP = 0;
    c.state = 3;
    c.kind = 2;
    c.dmg = Math.min(c.dmg || 0, 0.45);
    c.rev = 0;
    c.stk = 0;
    c.hn = 0;
    return true;
  }
  return false;
}
function racerRespot(c, back) {
  const R = c.race,
    Rt = R.Rt,
    p = Rt.pts;
  R.still = 0;
  c.loose = 0;
  c.air = 0;
  c.vy = 0;
  for (const d of back ? [0, -15, -30, -45, -60, -80, -100] : [25, 45, 65, 85, 105, 125, 145])
    for (const lat of [R.off < 0 ? -3.4 : 3.4, 0, R.off < 0 ? 3.4 : -3.4]) {
      const S = Math.max(5, Math.min(Rt.len - 15, R.s + d));
      let j = 0;
      while (j < Rt.n - 2 && Rt.S[j + 1] < S) j++;
      const dx = p[j * 3 + 3] - p[j * 3],
        dz = p[j * 3 + 5] - p[j * 3 + 2],
        l = Math.hypot(dx, dz) || 1,
        ux = dx / l,
        uz = dz / l,
        x = p[j * 3] - uz * lat,
        z = p[j * 3 + 2] + ux * lat;
      if (Math.hypot(x - C.x, z - C.z) < (back ? 30 : 18)) continue;
      {
        const al = (x - C.x) * Math.sin(C.yaw) - (z - C.z) * Math.cos(C.yaw),
          lt = Math.abs((x - C.x) * Math.cos(C.yaw) + (z - C.z) * Math.sin(C.yaw));
        if (al > 0 && al < (back ? 80 : 60) && lt < 12) continue;
      }
      /* (batch 76) never dropped back in just ahead of you, in your path (one came back 30 m in front of you) */ if (
        TR.cars.some(o => o.alive && o !== c && Math.hypot(o.x - x, o.z - z) < 9)
      )
        continue;
      if (trStatic(x, z, c.hw + 0.3, p[j * 3 + 1])) continue;
      c.x = c.px = x;
      c.z = c.pz = z;
      c.y = c.py = groundAt(x, z, p[j * 3 + 1] + 1);
      c.yaw = c.pyaw = Math.atan2(ux, -uz);
      c.v = 10;
      c.vx = ux * 10;
      c.vz = uz * 10;
      c.om = 0;
      c.rev = 0;
      c.stk = 0;
      c.roll = c.pitch = 0;
      R.fi = j;
      R.s = Rt.S[j];
      R.off = R.offT = lat;
      return true;
    }
  return false;
}
function racerClear() {
  for (const c of TR.cars)
    if (c.alive && c.kind == 2 && c.race) {
      c.race = null;
      trKill(c, 0);
    }
}
/* ---- street racers ---- */
function racerTick(dt) {
  const s = RACE.sr;
  if (s && (!s.alive || (s.kind !== 2 && !s.sr))) {
    RACE.sr = null;
  }
  if (EV.run || GAME.state || (typeof storyGuided == 'function' && storyGuided())) {
    return;
  }
  if (!RACE.sr) {
    RACE.srT -= dt;
    if (RACE.srT <= 0) {
      RACE.srT = 100;
      if (TR.rng() < 0.35 && C.speed > 14 && !DISTRICT_BOXES.some(B => inBox(C.x, C.z, B, 100))) racerStreetSpawn();
    }
    return;
  }
  /* drive up behind or beside it for 1.5 s and it challenges you */
  const c = RACE.sr,
    d = Math.hypot(c.x - C.x, c.z - C.z);
  if (d > 700) {
    trKill(c, 0);
    RACE.sr = null;
    return;
  }
  if (d < 16 && C.speed > 10 && !EV.card) {
    c.chal = (c.chal || 0) + dt;
    if (c.chal > 1.5) {
      c.chal = 0;
      racerOffer(c);
    }
  } else c.chal = Math.max(0, (c.chal || 0) - dt);
}
function racerStreetSpawn() {
  const ux = C.vx / C.speed,
    uz = C.vz / C.speed;
  if (!copAhead(170 + TR.rng() * 60, ux, uz)) return;
  const r = ROADS[TRP.ri],
    o = LG.ofRoad[TRP.ri];
  if (!o) return;
  const t = _tan(r, TRP.i),
    di = t[0] * ux + t[1] * uz >= 0 ? 0 : 1,
    e = o[di][0];
  if (!e) return;
  const u = e.dir > 0 ? TRP.i : r.n - 1 - TRP.i;
  if (u < 4 || u > e.n - 6) return;
  trPt(e, u);
  if (trSeen(_pt.x, _pt.z) && Math.hypot(_pt.x - C.x, _pt.z - C.z) < 150) return;
  const k = Math.floor(TR.rng() * RACER_TYPES.length),
    pc = racerCarNear(racerMyTop() * (1.0 + TR.rng() * 0.08)),
    c = trPlace(e, u, pc.type, pc.col, Math.min(e.lim, 25), Math.floor(TR.rng() * 1e9));
  if (!c) return;
  c.sr = 1;
  c.v0f = 1.15;
  RACE.sr = c;
}
function racerOffer(c) {
  /* a town 1.2-3.5 km away that you can reach */ let best = null;
  for (const P of PLACES) {
    const B = P.box,
      x = (B.x0 + B.x1) / 2,
      z = (B.z0 + B.z1) / 2,
      d = Math.hypot(x - C.x, z - C.z);
    if (d < 1200 || d > 3500) continue;
    if (!best || Math.abs(d - 2200) < Math.abs(best.d - 2200)) best = {P, x, z, d};
  }
  if (!best) return;
  const pr = ROADS.find(q => q.id == best.P.road);
  if (!pr) return;
  const gi = Math.floor(pr.n / 2),
    gx = pr.X[gi],
    gz = pr.Z[gi];
  const me = {x: C.x, z: C.z, yaw: Math.atan2(C.vx, -C.vz)},
    Rp = evRoute(me, gx, gz),
    Rr = evRoute({x: c.x, z: c.z, yaw: c.yaw}, gx, gz);
  if (!Rp || !Rr || Rp.len < 800) return;
  const prize = Math.round(((Rp.len / 1000) * 1800) / 100) * 100;
  EV.card = {
    offer: 1,
    street: 1,
    title: 'STREET RACE',
    sub: 'Race to ' + best.P.name,
    lines: [
      [fmtLen(Rp.len) + '  ·  first there wins ' + evMoney(prize), '#fff'],
      ['the yellow car is waiting for your answer', '#9cc8ff']
    ],
    btns: [
      {label: 'RACE!', col: '#ff7a1a', act: () => racerStreetStart(c, Rp, Rr, best.P.name, prize)},
      {
        label: 'NO',
        col: '#8a94a6',
        act: () => {
          EV.card = null;
          c.chal = -8;
        }
      }
    ]
  };
}
function racerStreetStart(c, Rp, Rr, name, prize) {
  EV.card = null;
  if (!c.alive) return;
  const ev = {
    id: 'street',
    type: 'race',
    street: 1,
    name: 'Street race to ' + name,
    prize,
    R: Rp,
    cps: [],
    len: Rp.len,
    s: {x: C.x, z: C.z, y: C.y, yaw: C.yaw}
  };
  const n = Math.max(2, Math.round(Rp.len / 300));
  for (let k = 1; k <= n; k++) {
    const S = (Rp.len * k) / n;
    let j = 0;
    while (j < Rp.n - 2 && Rp.S[j + 1] < S) j++;
    const x = Rp.pts[j * 3],
      y = Rp.pts[j * 3 + 1],
      z = Rp.pts[j * 3 + 2],
      dx = Rp.pts[j * 3 + 3] - x,
      dz = Rp.pts[j * 3 + 5] - z,
      l = Math.hypot(dx, dz) || 1;
    ev.cps.push({x, y, z, nx: -dz / l, nz: dx / l});
  }
  c.state = 3;
  c.kind = 2;
  c.L = null;
  c.sr = 0;
  c.race = {
    Rt: Rr,
    fi: 0,
    s: 0,
    go: true,
    done: -1,
    skill: racerSkillFor(RACER_POOL.find(p => p.type == c.type) || racerCarNear(racerMyTop()), 0.975, 1),
    aggr: 1,
    off: 0,
    offT: 0,
    ramCd: 3,
    name: 'Street racer'
  };
  RACE.sr = null;
  EV.run = {ev, t: 0, cp: 0, ghost: [], gt: 0, copsWas: COP.on, racers: [c], bonus: 0, wrecks: 0, pop: 0, ps: 0, fi: 0, lastBeep: 0};
  COP.on = false;
  navSet(ev.cps[0].x, ev.cps[0].z);
  evBeep(880, 0.25);
  safeToast('GO!', 1.2, 1);
}
/* the yellow light over a street racer, and the racers on the minimap */
function racerFx(sprite) {
  const s = RACE.sr;
  if (s && s.alive) {
    const d = Math.hypot(s.x - C.x, s.z - C.z);
    if (d < 500) {
      const on = Math.sin(EV.t * 8) > 0;
      sprite(s.x, s.y + 2.2, s.z, (on ? 0.7 : 0.35) + d * 0.004, 1, 0.85, 0.1, on ? 0.95 : 0.5);
    }
  }
}
function racerMapIcons(ctx, px, pz, r) {
  const s = RACE.sr;
  if (s && s.alive) {
    ctx.fillStyle = ((EV.t * 4) | 0) & 1 ? '#ffd23a' : '#a08000';
    ctx.beginPath();
    ctx.arc(px(s.x), pz(s.z), r * 0.75, 0, TAU);
    ctx.fill();
  }
  for (const c of TR.cars)
    if (c.alive && c.kind == 2 && c.race) {
      ctx.fillStyle = '#ffd23a';
      ctx.fillRect(px(c.x) - r * 0.5, pz(c.z) - r * 0.5, r, r);
    }
}

/* ===== (batch 53) KILL CAM: when you wreck a racer the game drops into slow motion for a moment and the camera cuts to the wreck; the takedown fills a third of the nitro tank at once ===== */
const KC = {t: 0, c: null, cam: [0, 0, 0]};
function killCamStart(c) {
  if (CC.on || KC.t > 0 || TUM.on) return;
  const sp = Math.hypot(C.vx, C.vz) || 1,
    dx = C.vx / sp,
    dz = C.vz / sp,
    sd = (c.x - C.x) * -dz + (c.z - C.z) * dx > 0 ? 1 : -1;
  KC.t = 1.4;
  KC.c = c;
  const x = c.x + dx * 10 + -dz * sd * 5,
    z = c.z + dz * 10 + dx * sd * 5;
  KC.cam[0] = x;
  KC.cam[2] = z;
  KC.cam[1] = Math.max(groundAt(x, z, c.y + 3) + 1.4, c.y + 1.8);
}
function killCamFrame(sec) {
  if (KC.t > 0) {
    KC.t -= sec;
    if (!KC.c || !KC.c.alive || CC.on) KC.t = 0;
  }
}
function killCam() {
  const c = KC.c,
    a = R.alpha;
  CAM.x = KC.cam[0];
  CAM.y = KC.cam[1];
  CAM.z = KC.cam[2];
  CAM.tx = lerp(c.px, c.x, a);
  CAM.ty = lerp(c.py, c.y, a) + 0.7;
  CAM.tz = lerp(c.pz, c.z, a);
  CAM.fov = 0.8;
}
function killCamHud(c, W_, H_, u) {
  if (!(KC.t > 0)) return;
  const k = Math.min(1, (1.4 - KC.t) * 5) * Math.min(1, KC.t * 3);
  c.save();
  c.globalAlpha = k;
  c.fillStyle = '#000';
  c.fillRect(0, 0, W_, H_ * 0.09);
  c.fillRect(0, H_ * 0.91, W_, H_ * 0.09);
  fxText(c, 'TAKEDOWN!', W_ * 0.5, H_ * 0.66, u * 0.95, '#ffb000', 'center', 'rgba(255,120,20,.8)');
  c.restore();
}
