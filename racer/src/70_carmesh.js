'use strict';
/* ===== procedural car bodies: smooth lofted bodywork, wheel wells, real wheels, lights, intakes, wings, exhausts, mirrors =====
   Nothing here is a real car: every body is made from numbers (a spec) by the same code, in the style of the cars it takes its inspiration from.
   Model axes: x to the right, y up, z BACKWARDS (the nose is at -L/2), metres, origin on the ground under the middle of the wheelbase's centre of the body (z = 0 half way along). */
const CGM = {
  paint: 0,
  glass: 1,
  trim: 2,
  carbon: 3,
  chrome: 4,
  head: 5,
  tail: 6,
  rubber: 7,
  rim: 8,
  caliper: 9,
  exh: 10,
  plate: 11,
  stripe: 12,
  under: 13,
  disc: 14,
  inter: 15,
  steel: 16,
  amber: 17,
  grille: 18,
  gloss: 19,
  ink: 20
};
/* per material: colour (sRGB bytes) and [metal, roughness, emissive, clear coat] / 255 for the car shader */
const CGCOL = [
  [255, 255, 255],
  [8, 10, 14],
  [20, 20, 22],
  [34, 35, 40],
  [205, 210, 216],
  [255, 244, 190],
  [255, 34, 24],
  [14, 14, 15],
  [226, 229, 235],
  [205, 28, 28],
  [178, 182, 188],
  [230, 230, 224],
  [240, 240, 240],
  [18, 18, 20],
  [150, 152, 158],
  [34, 34, 38],
  [160, 164, 170],
  [255, 150, 24],
  [30, 30, 32],
  [12, 12, 14],
  [10, 10, 12]
];
const CGMAT = [
  [140, 66, 0, 255],
  [215, 22, 0, 0],
  [0, 170, 0, 0],
  [70, 80, 0, 160],
  [235, 60, 0, 0],
  [0, 40, 255, 60],
  [0, 40, 255, 60],
  [0, 205, 0, 0],
  [150, 60, 0, 60],
  [70, 90, 0, 140],
  [240, 70, 0, 0],
  [0, 150, 0, 0],
  [120, 70, 0, 230],
  [0, 200, 0, 0],
  [200, 110, 0, 0],
  [0, 150, 0, 40],
  [225, 90, 0, 0],
  [0, 60, 150, 0],
  [110, 255, 0, 0],
  [40, 26, 0, 230],
  [0, 184, 0, 0]
];
class CGB {
  constructor() {
    this.P = [];
    this.N = [];
    this.M = [];
    this.I = [];
    this.S = [];
    this.Pt = [];
    this.cur = 0;
  }
  v(x, y, z, nx, ny, nz, m, sh) {
    this.P.push(x, y, z);
    this.N.push(nx, ny, nz);
    this.M.push(m);
    this.S.push(sh == null ? 1 : sh);
    this.Pt.push(this.cur);
    return this.M.length - 1;
  }
  t(a, b, c) {
    this.I.push(a, b, c);
  }
  q(a, b, c, d) {
    this.t(a, b, c);
    this.t(a, c, d);
  }
  get nv() {
    return this.M.length;
  }
}
const _cl = (x, a, b) => (x < a ? a : x > b ? b : x);
/* a smooth curve through points [x, y] (monotone cubic, so no overshoot between the points) */
function cgCurve(pts) {
  const n = pts.length,
    x = pts.map(p => p[0]),
    y = pts.map(p => p[1]),
    d = [],
    m = new Array(n);
  for (let i = 0; i < n - 1; i++) d[i] = (y[i + 1] - y[i]) / Math.max(1e-6, x[i + 1] - x[i]);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] == 0) {
      m[i] = m[i + 1] = 0;
    } else {
      const a = m[i] / d[i],
        b = m[i + 1] / d[i],
        s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        m[i] = t * a * d[i];
        m[i + 1] = t * b * d[i];
      }
    }
  }
  return t => {
    if (t <= x[0]) return y[0] + (t - x[0]) * m[0] * 0;
    if (t >= x[n - 1]) return y[n - 1];
    let k = 0;
    while (k < n - 2 && t > x[k + 1]) k++;
    const h = Math.max(1e-6, x[k + 1] - x[k]),
      u = (t - x[k]) / h,
      u2 = u * u,
      u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * y[k] + (u3 - 2 * u2 + u) * h * m[k] + (-2 * u3 + 3 * u2) * y[k + 1] + (u3 - u2) * h * m[k + 1];
  };
}
/* normals of a grid of points (rows i along the car, columns j round the ring) from central differences, pointing away from the row's centre */
function cgGridNormals(P, ni, nj, wrap, ctr) {
  const N = new Float32Array(ni * nj * 3);
  for (let i = 0; i < ni; i++)
    for (let j = 0; j < nj; j++) {
      const i0 = Math.max(0, i - 1),
        i1 = Math.min(ni - 1, i + 1);
      let j0 = j - 1,
        j1 = j + 1;
      if (wrap) {
        j0 = (j0 + nj) % nj;
        j1 = (j1 + nj) % nj;
      } else {
        j0 = Math.max(0, j0);
        j1 = Math.min(nj - 1, j1);
      }
      const a = (i1 * nj + j) * 3,
        b = (i0 * nj + j) * 3,
        c = (i * nj + j1) * 3,
        d = (i * nj + j0) * 3,
        ux = P[a] - P[b],
        uy = P[a + 1] - P[b + 1],
        uz = P[a + 2] - P[b + 2],
        vx = P[c] - P[d],
        vy = P[c + 1] - P[d + 1],
        vz = P[c + 2] - P[d + 2];
      let nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      const k = (i * nj + j) * 3,
        ox = P[k] - ctr[i * 3],
        oy = P[k + 1] - ctr[i * 3 + 1],
        oz = P[k + 2] - ctr[i * 3 + 2];
      let l = Math.hypot(nx, ny, nz);
      if (l < 1e-10) {
        nx = ox;
        ny = oy;
        nz = oz;
        l = Math.hypot(nx, ny, nz) || 1;
      }
      if (nx * ox + ny * oy + nz * oz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      N[k] = nx / l;
      N[k + 1] = ny / l;
      N[k + 2] = nz / l;
    }
  return N;
}
/* ---------------- the spec: defaults and the curves derived from the few numbers a car is described by ---------------- */
function cgSpec(o) {
  const S = Object.assign(
    {
      L: 4.5,
      W: 1.86,
      H: 1.28,
      wb: 2.45,
      fo: 0.92,
      nose: 0.56,
      hood: 0.8,
      cowl: 1.62,
      roofF: 2.12,
      roofR: 3.0,
      rearS: 3.5,
      deck: 0.97,
      tail: 0.8,
      hw0: 0.8,
      hwMax: 0.93,
      hwMaxS: 3.0,
      hwTail: 0.82,
      crown: 0.09,
      tum: 0.09,
      dip: 0.012,
      flare: 0.035,
      flareR: 0.075,
      crest: 0.032,
      crestR: 0.05,
      tuck: 0.03,
      rf: 0.335,
      rr: 0.345,
      wf: 0.255,
      wr: 0.305,
      rimF: 0.235,
      rimR: 0.245,
      tf: 0.775,
      tr: 0.8,
      sill: 0.095,
      gw: 0.72,
      gt: 0.6,
      glassRoof: 0,
      rearGlass: 1,
      bpillar: 0,
      spoke: 5,
      wheelStyle: 'spoke',
      head: 'round',
      tail_: 'bar',
      intake: 'mid',
      wing: 'none',
      duct: 0,
      exh: 2,
      exhS: 'twin',
      louvres: 0,
      stripe: 0,
      mirror: 1,
      diff: 1,
      splitter: 1,
      sideIntake: 0,
      quad: 1,
      grille: 'none',
      drl: 0,
      gills: 0,
      buttress: 0,
      scoop: 0,
      canards: 0,
      shark: 0,
      plates: 1,
      seat: 'two',
      chromeTrim: 0,
      tread: 1,
      lhd: 1,
      sq: 5.2,
      hard: 0.8,
      noseP: 3.2,
      tailP: 3.4,
      noseDrop: 0.3,
      tailDrop: 0.3,
      spine: 0
    },
    o || {}
  );
  S.fz = -S.L / 2 + S.fo;
  S.rz = S.fz + S.wb; /* axle positions along z (front is negative) */
  S.zs = s => s - S.L / 2; /* s measured from the nose -> z */
  S.hwF = S.W / 2;
  return S;
}
/* ---------------- the body ---------------- */
function cgTubRing(S, s, K) {
  K = K || S.K || 16;
  const gF = Math.exp(-Math.pow((s - S.fo) / 0.5, 2)),
    gR = Math.exp(-Math.pow((s - (S.fo + S.wb)) / 0.55, 2));
  const f = S.curves,
    hw = f.half(s) + S.fF * gF + S.fR * gR,
    yb = f.bot(s),
    yt = f.top(s),
    crown = S.crown * (s > S.gs0 && s < S.gs1 ? 0.35 : 1),
    ys = yt - crown,
    tum = S.tum,
    rb = Math.min(0.06, (ys - yb) * 0.35);
  /* fender and haunch crests: the shoulder rises over each wheel and the middle of the bonnet and deck sits lower between them (not under the cabin) */
  const cab = 1 - 0.85 * sstep(S.gs0 - 0.1, S.gs0 + 0.35, s) * (1 - sstep(S.gs1 - 0.35, S.gs1 + 0.1, s)),
    cr =
      K > 8
        ? cab *
          (S.crest * Math.exp(-Math.pow((s - S.fo) / 0.6, 2)) +
            (S.crestR == null ? S.crest : S.crestR) * Math.exp(-Math.pow((s - (S.fo + S.wb)) / 0.62, 2)))
        : 0;
  /* the side air intake, carved into the flank behind the door (mid-engine cars) */
  const scD = K > 8 && S.sideIntake ? (0.04 + 0.1 * S.sideIntake) * Math.exp(-Math.pow((s - (S.roofR + 0.12)) / 0.34, 2)) : 0;
  const pts = [];
  pts.push([0, yb]);
  pts.push([hw * 0.78, yb]);
  for (let k = 1; k <= 2; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 6;
    pts.push([hw - rb + rb * Math.cos(a), yb + rb + rb * Math.sin(a)]);
  }
  const y0 = yb + rb,
    hs = ys - y0,
    cf = (S.crease == null ? 1 : S.crease) * sstep(0.9, 1.7, s) * (1 - sstep(S.L - 1.3, S.L - 0.45, s)) * (K > 8 ? 1 : 0);
  const tw = 0.4;
  for (let k = 0; k <= K; k++) {
    const t = k / K,
      rid = cf * (0.012 * Math.exp(-Math.pow((t - 0.68) / 0.07, 2)) - 0.008 * Math.exp(-Math.pow((t - 0.37) / 0.06, 2))),
      bar = 1 - S.tuck * Math.pow(Math.max(0, 1 - t / tw), 2) - tum * Math.pow(Math.max(0, (t - tw) / (1 - tw)), 2),
      sc = scD * Math.exp(-Math.pow((t - 0.5) / 0.19, 2));
    pts.push([hw * bar + rid - sc, y0 + hs * t + cr * t * t * t]);
  } /* a barrel section (widest at the hip line), a shoulder crease and a groove above the sill, the crest rising over the wheels, the intake scoop */
  const xs = pts[pts.length - 1][0],
    n = K > 8 ? S.sq || 5.2 : 3.15,
    spn = K > 8 && S.spine ? S.spine * sstep(0.25, 0.7, s) * (1 - sstep(S.cowl - 0.35, S.cowl - 0.05, s)) : 0;
  /* a tighter shoulder radius on the detailed bodies: a flatter top and a crisper edge, like pressed metal */ for (
    let k = 1;
    k <= 5;
    k++
  ) {
    const a = ((k / 5) * Math.PI) / 2,
      c = Math.cos(a),
      sn = Math.sin(a),
      tt = k / 5;
    pts.push([
      xs * Math.pow(c, 2 / n),
      ys +
        (yt - ys) * Math.pow(sn, 2 / n) +
        cr * (1 - tt) * (1 - tt) -
        S.dip * cab * tt * tt * (gF + gR > 0.05 ? 1 : 0) +
        (k == 5 ? spn : 0)
    ]);
  }
  return pts;
}
function cgBodyCurves(S) {
  const L = S.L,
    top = [
      [0, S.nose * 0.8],
      [0.18, S.nose * 0.97],
      [0.5, S.nose + 0.025],
      [S.cowl * 0.5, (S.nose + S.hood) / 2 + 0.01],
      [S.cowl, S.hood],
      [(S.cowl + S.rearS) / 2, (S.hood + S.deck) / 2 + 0.02],
      [S.rearS, S.deck],
      [L - 0.4, S.deck - 0.025],
      [L, S.tail]
    ];
  const half = [
    [0, S.hw0 * 0.9],
    [0.35, S.hw0],
    [S.fo, S.hw0 + (S.hwMax - S.hw0) * 0.35],
    [S.fo + S.wb * 0.45, S.hw0 + (S.hwMax - S.hw0) * 0.55],
    [S.hwMaxS, S.hwMax],
    [L - 0.5, S.hwTail],
    [L, S.hwTail * 0.94]
  ];
  const bot = [
    [0, S.sill + 0.03],
    [0.4, S.sill],
    [L - 0.7, S.sill + 0.01],
    [L - 0.25, S.sill + 0.07],
    [L, S.sill + 0.12]
  ];
  S.curves = {top: cgCurve(top), half: cgCurve(half), bot: cgCurve(bot)};
  /* wheels sit inside the fenders: at each axle the body is at least as wide as the outside of the tyre, plus a couple of centimetres */
  S.fF = Math.max(S.flare, S.tf + S.wf / 2 + 0.024 - S.curves.half(S.fo));
  S.fR = Math.max(S.flareR == null ? S.flare : S.flareR, S.tr + S.wr / 2 + 0.024 - S.curves.half(S.fo + S.wb));
  return S.curves;
}
function cgBody(S, mb, opt) {
  const L = S.L,
    K = (S.K = opt.lo ? (opt.mid ? 14 : 5) : 26);
  /* (batch 50) 26 rings (was 16): smoother shoulders and arches; a car body is about 17k vertices, the mesh limit is 65k */ S.gs0 = S.cowl;
  S.gs1 = S.rearS;
  cgBodyCurves(S);
  const zc = S.curves;
  /* stations along the car: even, with more near the wheels (for the arches) and at the two ends */
  const set = [];
  const stp = opt.lo ? (opt.mid ? 0.13 : 0.3) : 0.07;
  for (let s = 0.01; s < L; s += stp) set.push(s);
  for (const e of opt.lo
    ? [0.01, 0.08, 0.18, L - 0.01, L - 0.08, L - 0.18]
    : [0.006, 0.02, 0.045, 0.09, 0.16, L - 0.006, L - 0.02, L - 0.045, L - 0.09, L - 0.16])
    set.push(e);
  for (const ax of [S.fo, S.fo + S.wb]) {
    const r = (ax == S.fo ? S.rf : S.rr) + 0.12;
    for (let s = ax - r; s <= ax + r + 1e-6; s += opt.lo ? (opt.mid ? 0.05 : 0.13) : 0.022) set.push(s);
  }
  set.sort((a, b) => a - b);
  const ss = [];
  for (const s of set) {
    if (s <= 0 || s >= L) continue;
    if (!ss.length || s - ss[ss.length - 1] > 0.018) ss.push(s);
  }
  const ni = ss.length,
    rings = [],
    scA = [],
    capF = (S.capF || 0.34) * 0.88,
    capR = (S.capR || 0.5) * 0.62;
  for (const s of ss) {
    const r = cgTubRing(S, s, K);
    let sc = 1;
    const d0 = s,
      d1 = L - s;
    let dr = S.noseDrop;
    if (d0 < capF) sc = Math.pow(1 - Math.pow((capF - d0) / capF, S.noseP), 1 / S.noseP);
    else if (d1 < capR) {
      sc = Math.pow(1 - Math.pow((capR - d1) / capR, S.tailP), 1 / S.tailP);
      dr = S.tailDrop;
    }
    const yb = r[0][1],
      yt = r[r.length - 1][1];
    const cy = (yb + yt) / 2;
    if (sc < 1) {
      const hs = dr + (1 - dr) * sc;
      for (const p of r) {
        p[0] *= sc;
        p[1] = cy + (p[1] - cy) * hs;
      }
    }
    rings.push(r);
    scA.push(sc);
  }
  const M = rings[0].length,
    nj = 2 * M - 2;
  const P = new Float32Array(ni * nj * 3),
    ctr = new Float32Array(ni * 3),
    flag = new Uint8Array(ni * nj),
    dark = new Float32Array(ni * nj);
  for (let i = 0; i < ni; i++) {
    const r = rings[i],
      z = S.zs(ss[i]);
    let cy = 0;
    for (let j = 0; j < nj; j++) {
      let p,
        sgn = 1;
      if (j < M) p = r[j];
      else {
        p = r[2 * M - 2 - j];
        sgn = -1;
      }
      const k = (i * nj + j) * 3;
      P[k] = p[0] * sgn;
      P[k + 1] = p[1];
      P[k + 2] = z;
      cy += p[1];
    }
    ctr[i * 3] = 0;
    ctr[i * 3 + 1] = cy / nj;
    ctr[i * 3 + 2] = z;
  }
  /* wheel wells: the side of the body is pushed in where a wheel is (the wheel sits in the opening), and those cells are painted dark */
  const wheels = [
    [S.fz, S.rf, S.wf, S.tf],
    [S.rz, S.rr, S.wr, S.tr]
  ];
  for (let i = 0; i < ni; i++)
    for (let j = 0; j < nj; j++) {
      const k = (i * nj + j) * 3,
        x = P[k],
        y = P[k + 1],
        z = P[k + 2];
      for (const [wz, R, w, tx] of wheels) {
        const ra = R + 0.062,
          dz = z - wz,
          dy = y - R,
          dd = Math.sqrt(dz * dz + dy * dy) - ra;
        if (dd < -0.012 && Math.abs(x) > tx - w / 2 - 0.01) {
          const xin = tx - w / 2 - 0.035,
            t = _cl(-(dd + 0.012) / 0.08, 0, 1),
            e = t * t * (3 - 2 * t);
          P[k] = Math.sign(x) * (Math.abs(x) * (1 - e) + Math.min(Math.abs(x), xin) * e);
          flag[i * nj + j] = 1;
        } /* a smooth slope into the arch, not a step */
        /* the arch edge is shaded dark with a smooth ramp (a gradient of the vertex colour, not a ring of dark squares) */
        if (Math.abs(x) > tx - w / 2 - 0.06) {
          const t = _cl(0.5 - dd / 0.04, 0, 1);
          dark[i * nj + j] = Math.max(dark[i * nj + j], t * t * (3 - 2 * t));
        }
      }
      /* a livery with a dark lower body (police cars) */
      if (S.lowerDark && Math.abs(P[k]) > 0.3) {
        const t = _cl((S.lowerDark - y) / 0.05, 0, 1);
        dark[i * nj + j] = Math.max(dark[i * nj + j], t * t * (3 - 2 * t) * 0.96);
      }
      /* dark lower valances at the nose and the tail */
      if (!S.noSkirt) {
        const sN = z + L / 2,
          t = Math.max(
            _cl((S.sill + Math.min(0.3, (S.nose - S.sill) * 0.55) - y) / 0.02, 0, 1) * _cl((0.75 - sN) / 0.12, 0, 1),
            _cl((S.sill + 0.44 - y) / 0.022, 0, 1) * _cl((sN - (L - 0.7)) / 0.12, 0, 1)
          );
        if (t > 0) dark[i * nj + j] = Math.max(dark[i * nj + j], t * t * (3 - 2 * t) * 0.92);
      }
      if (S.rearDark) {
        const t = _cl((z + L / 2 - S.rearDark) / 0.1, 0, 1);
        dark[i * nj + j] = Math.max(dark[i * nj + j], t * t * (3 - 2 * t) * 0.94);
      } /* (batch 53) two-tone: everything behind this station is dark (the Bugatti's carbon rear half) */
      if (S.cladding) {
        const t = _cl((S.sill + S.cladding - y) / 0.05, 0, 1);
        dark[i * nj + j] = Math.max(dark[i * nj + j], t * t * (3 - 2 * t) * 0.93);
      }
      /* black side skirts: a ramp up the lower side */
      if (!S.noSkirt && Math.abs(P[k]) > 0.35) {
        const t = _cl((S.sill + 0.2 - y) / 0.035, 0, 1);
        dark[i * nj + j] = Math.max(dark[i * nj + j], t * t * (3 - 2 * t) * 0.92);
      }
    }
  const Nn = cgGridNormals(P, ni, nj, true, ctr);
  /* vertices per (grid point, material) so that materials can change across a cell without breaking the smooth shading */
  /* HARD CREASES (batch 4): along a few rows of the grid (the top edge of the wings, the character line on the flank, a spine down the bonnet) the two sides of the row do not share a normal:
     each is shaded from its own side only, so the row reads as a pressed edge instead of a soft roll. S.hard (0-1) is how much of the one-sided normal is used. */
  const hard = opt.lo ? 0 : S.hard,
    isCr = new Uint8Array(nj),
    FN = new Float32Array(Math.max(1, (ni - 1) * nj * 3));
  if (hard > 0) {
    const rows = [6 + K, 4 + Math.round(K * 0.68)];
    if (S.spine) rows.push(M - 1);
    for (const r of rows) {
      isCr[r] = 1;
      isCr[(2 * M - 2 - r) % nj] = 1;
    }
    for (let i = 0; i < ni - 1; i++)
      for (let j = 0; j < nj; j++) {
        const j1 = (j + 1) % nj,
          a = (i * nj + j) * 3,
          b = (i * nj + j1) * 3,
          c = ((i + 1) * nj + j1) * 3,
          d = ((i + 1) * nj + j) * 3,
          e1x = P[c] - P[a],
          e1y = P[c + 1] - P[a + 1],
          e1z = P[c + 2] - P[a + 2],
          e2x = P[d] - P[b],
          e2y = P[d + 1] - P[b + 1],
          e2z = P[d + 2] - P[b + 2];
        let nx = e1y * e2z - e1z * e2y,
          ny = e1z * e2x - e1x * e2z,
          nz = e1x * e2y - e1y * e2x;
        const l = Math.hypot(nx, ny, nz) || 1,
          mx = (P[a] + P[c]) / 2 - ctr[i * 3],
          my = (P[a + 1] + P[c + 1]) / 2 - ctr[i * 3 + 1],
          sg = nx * mx + ny * my < 0 ? -1 : 1,
          o = (i * nj + j) * 3;
        FN[o] = (nx / l) * sg;
        FN[o + 1] = (ny / l) * sg;
        FN[o + 2] = (nz / l) * sg;
      }
  }
  const map = new Map();
  const vtx = (i, j, m, c) => {
    const cr = isCr[j],
      key = ((i * nj + j) * 32 + m) * 2 + (cr && c == j ? 1 : 0);
    let v = map.get(key);
    if (v === undefined) {
      const k = (i * nj + j) * 3;
      let nx = Nn[k],
        ny = Nn[k + 1],
        nz = Nn[k + 2];
      if (cr) {
        let fx = 0,
          fy = 0,
          fz = 0;
        for (const ii of [i - 1, i]) {
          if (ii < 0 || ii > ni - 2) continue;
          const o = (ii * nj + c) * 3;
          fx += FN[o];
          fy += FN[o + 1];
          fz += FN[o + 2];
        }
        const fl = Math.hypot(fx, fy, fz);
        if (fl > 1e-6) {
          nx = nx * (1 - hard) + (fx / fl) * hard;
          ny = ny * (1 - hard) + (fy / fl) * hard;
          nz = nz * (1 - hard) + (fz / fl) * hard;
          const l = Math.hypot(nx, ny, nz) || 1;
          nx /= l;
          ny /= l;
          nz /= l;
        }
      }
      v = mb.v(P[k], P[k + 1], P[k + 2], nx, ny, nz, m, 1 - 0.93 * dark[i * nj + j]);
      map.set(key, v);
    }
    return v;
  };
  const sw = S.stripe ? S.stripe : 0;
  for (let i = 0; i < ni - 1; i++) {
    for (let j = 0; j < nj; j++) {
      const j1 = (j + 1) % nj,
        k0 = (i * nj + j) * 3,
        k1 = (i * nj + j1) * 3,
        k2 = ((i + 1) * nj + j1) * 3,
        k3 = ((i + 1) * nj + j) * 3;
      const cx = (P[k0] + P[k1] + P[k2] + P[k3]) / 4,
        cy = (P[k0 + 1] + P[k1 + 1] + P[k2 + 1] + P[k3 + 1]) / 4,
        cz = (P[k0 + 2] + P[k1 + 2] + P[k2 + 2] + P[k3 + 2]) / 4;
      let m = CGM.paint;
      const jj = j < M ? j : 2 * M - 2 - j,
        sd = Math.abs(cx),
        carved = flag[i * nj + j] || flag[i * nj + j1] || flag[(i + 1) * nj + j] || flag[(i + 1) * nj + j1];
      if (jj <= 1) m = CGM.under; /* the floor */
      else if (jj <= 3 && cy < S.sill + 0.1) m = CGM.under;
      else if (S.splitter && cz < -L / 2 + 0.55 && cy < S.sill + 0.075) m = CGM.carbon; /* front splitter lip */
      else if (sw && jj >= M - 4 && sd < sw && cz > -L / 2 + 0.5 && cz < L / 2 - 0.25) m = CGM.stripe;
      const a = vtx(i, j, m, j),
        b = vtx(i, j1, m, j),
        c = vtx(i + 1, j1, m, j),
        d = vtx(i + 1, j, m, j);
      mb.q(a, b, c, d);
    }
  }
  /* end caps: a fan to a point in front of / behind the first and last ring */
  for (const [i, dir] of [
    [0, -1],
    [ni - 1, 1]
  ]) {
    const cx = ctr[i * 3],
      cy = ctr[i * 3 + 1],
      cz = ctr[i * 3 + 2] + dir * 0.004;
    const cm = mb.v(cx, cy, cz, 0, 0, dir, CGM.paint);
    /* a blunt end (a cut-off tail, a brick nose) is a flat face: its fan is shaded flat, not rounded over like a pillow */ const fl =
        opt.lo ? 0 : _cl(scA[i] * 1.6 - 0.5, 0, 1),
      cn = k => {
        const x = Nn[k] * (1 - fl),
          y = Nn[k + 1] * (1 - fl),
          z = Nn[k + 2] * (1 - fl) + dir * fl,
          l = Math.hypot(x, y, z) || 1;
        return [x / l, y / l, z / l];
      };
    for (let j = 0; j < nj; j++) {
      const j1 = (j + 1) % nj;
      const k = (i * nj + j) * 3,
        na = cn(k);
      const a = mb.v(P[k], P[k + 1], P[k + 2], na[0], na[1], na[2], CGM.paint, 1 - 0.93 * dark[i * nj + j]),
        k1 = (i * nj + j1) * 3,
        nb = cn(k1),
        b = mb.v(P[k1], P[k1 + 1], P[k1 + 2], nb[0], nb[1], nb[2], CGM.paint, 1 - 0.93 * dark[i * nj + j1]);
      mb.t(a, b, cm);
    }
  }
  S._tub = {P, Nn, ni, nj, M, ss, ctr};
  /* surface lookup: the vertex nearest to a point (used to place the lights and vents on the body) */
  S.near = (x, y, z) => {
    let b = -1,
      bd = 1e9;
    for (let i = 0; i < ni; i++) {
      const dz = P[i * nj * 3 + 2] - z;
      if (dz * dz > bd) continue;
      for (let j = 0; j < nj; j++) {
        const k = (i * nj + j) * 3,
          dx = P[k] - x,
          dy = P[k + 1] - y,
          d = dx * dx + dy * dy + dz * dz;
        if (d < bd) {
          bd = d;
          b = k;
        }
      }
    }
    return {x: P[b], y: P[b + 1], z: P[b + 2], nx: Nn[b], ny: Nn[b + 1], nz: Nn[b + 2]};
  };
}
/* a point on the top of the body at distance s from the nose and sideways x, with its normal; and a point on the side at height y */
function cgSurf(S, s, x) {
  const y = cgTopAt(S, s, x),
    e = 0.05,
    dx = (cgTopAt(S, s, x + e) - cgTopAt(S, s, x - e)) / (2 * e),
    dz = (cgTopAt(S, s + e, x) - cgTopAt(S, Math.max(0, s - e), x)) / (2 * e),
    l = Math.hypot(dx, 1, dz);
  return {x, y, z: S.zs(s), nx: -dx / l, ny: 1 / l, nz: -dz / l};
}
function cgSide(S, s, y, sg) {
  const r = cgTubRing(S, s, S.K);
  let x = r[Math.min(r.length - 1, 4)][0];
  for (let k = 3; k < r.length; k++) {
    if (r[k][1] >= y) {
      const a = r[k - 1],
        b = r[k],
        t = _cl((y - a[1]) / Math.max(1e-6, b[1] - a[1]), 0, 1);
      x = a[0] + (b[0] - a[0]) * t;
      break;
    }
  }
  return {x: sg * x, y, z: S.zs(s), nx: sg, ny: 0, nz: 0};
}
/* height of the top of the body at distance s from the nose, at sideways position x (from the ring) */
function cgTopAt(S, s, x) {
  const r = cgTubRing(S, s, S.K);
  let y = r[r.length - 1][1];
  for (let k = r.length - 1; k > 0; k--) {
    if (r[k - 1][0] >= Math.abs(x)) {
      const a = r[k - 1],
        b = r[k],
        t = _cl((a[0] - Math.abs(x)) / Math.max(1e-6, a[0] - b[0]), 0, 1);
      y = a[1] + (b[1] - a[1]) * t;
      break;
    }
  }
  return y;
}
/* the greenhouse: glass, pillars and roof */
function cgGlasshouse(S, mb, opt) {
  const s0 = S.gs0,
    s1 = S.gs1,
    K2 = opt.lo ? (opt.mid ? 4 : 3) : 5,
    stp = opt.lo ? (opt.mid ? 0.14 : 0.25) : 0.09,
    ss = [];
  for (let s = s0; s < s1 - 1e-6; s += stp) ss.push(s);
  ss.push(s1);
  const roof = cgCurve([
    [s0, 0],
    [S.cowl + (S.roofF - S.cowl) * 0.3, 0.3],
    [S.cowl + (S.roofF - S.cowl) * 0.7, 0.8],
    [S.roofF, 1],
    [S.roofR, 1],
    [S.roofR + (s1 - S.roofR) * 0.4, 0.8],
    [S.roofR + (s1 - S.roofR) * 0.75, 0.3],
    [s1, 0]
  ]);
  const ni = ss.length,
    rings = [];
  for (const s of ss) {
    const hw = S.curves.half(s),
      wb = hw * S.gw,
      wt = wb * S.gt,
      yb0 = cgTopAt(S, s, wb) - 0.025,
      u = roof(s),
      yr = yb0 + (S.H - yb0) * u;
    const pts = [];
    for (let k = 0; k <= K2; k++) {
      const t = k / K2;
      pts.push([wb + (wt - wb) * t * 0.85, yb0 + (yr - yb0) * Math.pow(t, 1.15) * 0.88]);
    } /* the slanted side */
    const cx = wb + (wt - wb) * 0.85,
      cy = yb0 + (yr - yb0) * 0.88;
    for (let k = 1; k <= 3; k++) {
      const a = ((k / 3) * Math.PI) / 2;
      pts.push([cx * Math.cos(a), cy + (yr - cy) * Math.sin(a)]);
    } /* the corner and the roof, ending on the centre line */
    rings.push(pts);
  }
  const M = rings[0].length,
    nj = 2 * M - 1;
  const P = new Float32Array(ni * nj * 3),
    ctr = new Float32Array(ni * 3),
    idxOf = j => (j < M ? j : 2 * M - 2 - j);
  for (let i = 0; i < ni; i++) {
    const z = S.zs(ss[i]),
      r = rings[i];
    let cy = 0;
    for (let j = 0; j < nj; j++) {
      const p = r[idxOf(j)],
        k = (i * nj + j) * 3;
      P[k] = (j < M ? -1 : 1) * p[0];
      P[k + 1] = p[1];
      P[k + 2] = z;
      cy += p[1];
    }
    ctr[i * 3] = 0;
    ctr[i * 3 + 1] = cy / nj - 0.25;
    ctr[i * 3 + 2] = z;
  }
  const Nn = cgGridNormals(P, ni, nj, false, ctr);
  const map = new Map();
  const vtx = (i, j, m) => {
    const key = (i * nj + j) * 16 + m;
    let v = map.get(key);
    if (v === undefined) {
      const k = (i * nj + j) * 3;
      v = mb.v(P[k], P[k + 1], P[k + 2], Nn[k], Nn[k + 1], Nn[k + 2], m);
      map.set(key, v);
    }
    return v;
  };
  for (let i = 0; i < ni - 1; i++) {
    const s = (ss[i] + ss[i + 1]) / 2;
    for (let j = 0; j < nj - 1; j++) {
      const isSide = Math.max(idxOf(j), idxOf(j + 1)) <= K2;
      let m = CGM.paint;
      if (isSide) {
        /* the side window: its front edge follows the A pillar (up and back), its rear edge the C pillar (up and forward); everything else on the side is pillar */
        const k0 = (i * nj + j) * 3,
          yb0 = P[(i * nj + (j < M ? 0 : nj - 1)) * 3 + 1],
          ym = (P[k0 + 1] + P[(i * nj + j + 1) * 3 + 1]) / 2,
          t = _cl((ym - yb0) / Math.max(0.05, S.H - yb0), 0, 1),
          sF = S.cowl + 0.12 + (S.roofF - S.cowl) * t * 0.95,
          sR = S.rearS - 0.3 - (S.rearS - S.roofR - 0.3) * Math.pow(t, 1.3);
        m = s > sF && s < sR && !(S.bpillar && Math.abs(s - (sF + sR) / 2) < 0.045) ? CGM.glass : opt.lo ? CGM.paint : CGM.gloss;
      } else if (s < S.roofF - 0.02) {
        m = CGM.glass;
      } /* windshield */ else if (s <= S.roofR) {
        m = S.glassRoof ? CGM.glass : CGM.paint;
      } else m = S.rearGlass && s < S.roofR + (S.rearS - S.roofR) * 0.58 ? CGM.glass : CGM.paint;
      const a = vtx(i, j, m),
        b = vtx(i, j + 1, m),
        c = vtx(i + 1, j + 1, m),
        d = vtx(i + 1, j, m);
      mb.q(a, b, c, d);
    }
  }
  /* the headliner: the roof and the rear window get a dark lining 8 cm below them (the front of the windscreen stays clear so the dash and seats show) */
  if (!opt.lo) {
    const hv = new Map(),
      hl = (i, j) => {
        const key = i * nj + j;
        let v = hv.get(key);
        if (v === undefined) {
          const k = key * 3;
          v = mb.v(
            P[k] - Nn[k] * 0.08,
            P[k + 1] - Nn[k + 1] * 0.08,
            P[k + 2] - Nn[k + 2] * 0.08,
            Nn[k],
            Nn[k + 1],
            Nn[k + 2],
            CGM.under,
            0.9
          );
          hv.set(key, v);
        }
        return v;
      },
      sH = S.cowl + (S.roofF - S.cowl) * 0.6;
    for (let i = 0; i < ni - 1; i++) {
      if ((ss[i] + ss[i + 1]) / 2 < sH) continue;
      for (let j = 0; j < nj - 1; j++) {
        if (Math.min(idxOf(j), idxOf(j + 1)) < K2) continue;
        mb.q(hl(i, j), hl(i, j + 1), hl(i + 1, j + 1), hl(i + 1, j));
      }
    }
  }
  S._gh = {P, ni, nj, ss, K2, M};
}
/* ---------------- small parts ---------------- */
function cgBasis(nx, ny, nz) {
  /* tangent u (mostly sideways) and v from a surface normal */
  let ux = ny * 0 - nz * 1,
    uy = nz * 0 - nx * 0,
    uz = nx * 1 - ny * 0;
  ux = -nz;
  uy = 0;
  uz = nx;
  let l = Math.hypot(ux, uz);
  if (l < 1e-4) {
    ux = 1;
    uz = 0;
  } else {
    ux /= l;
    uz /= l;
  }
  const vx = ny * uz - nz * uy,
    vy = nz * ux - nx * uz,
    vz = nx * uy - ny * ux;
  return [ux, uy, uz, vx, vy, vz];
}
/* a flat ellipse lying on the body at a point, facing along the normal, a hair above the surface */
function cgDisc(mb, p, rx, ry, m, seg, off, rot) {
  const [ux, uy, uz, vx, vy, vz] = cgBasis(p.nx, p.ny, p.nz),
    cx = p.x + p.nx * ((off == null ? 0.006 : off) + 0.003),
    cy = p.y + p.ny * ((off == null ? 0.006 : off) + 0.003),
    cz = p.z + p.nz * ((off == null ? 0.006 : off) + 0.003),
    cr = Math.cos(rot || 0),
    sr = Math.sin(rot || 0);
  const c = mb.v(cx, cy, cz, p.nx, p.ny, p.nz, m),
    ring = [];
  seg = seg || 14;
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2,
      ex = Math.cos(a) * rx,
      ey = Math.sin(a) * ry,
      qx = ex * cr - ey * sr,
      qy = ex * sr + ey * cr;
    ring.push(mb.v(cx + ux * qx + vx * qy, cy + uy * qx + vy * qy, cz + uz * qx + vz * qy, p.nx, p.ny, p.nz, m));
  }
  for (let i = 0; i < seg; i++) mb.t(c, ring[i], ring[(i + 1) % seg]);
}
/* a box (flat shaded, each face its own vertices), optionally turned about the x axis by tilt */
function cgBox(mb, cx, cy, cz, hx, hy, hz, m, tilt) {
  const ct = Math.cos(tilt || 0),
    st = Math.sin(tilt || 0);
  const T = (x, y, z) => [cx + x, cy + y * ct - z * st, cz + y * st + z * ct],
    Nrm = (x, y, z) => [x, y * ct - z * st, y * st + z * ct];
  const faces = [
    [
      [1, 0, 0],
      [
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [hx, hy, hz],
        [hx, -hy, hz]
      ]
    ],
    [
      [-1, 0, 0],
      [
        [-hx, -hy, hz],
        [-hx, hy, hz],
        [-hx, hy, -hz],
        [-hx, -hy, -hz]
      ]
    ],
    [
      [0, 1, 0],
      [
        [-hx, hy, -hz],
        [-hx, hy, hz],
        [hx, hy, hz],
        [hx, hy, -hz]
      ]
    ],
    [
      [0, -1, 0],
      [
        [-hx, -hy, hz],
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, -hy, hz]
      ]
    ],
    [
      [0, 0, 1],
      [
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz]
      ]
    ],
    [
      [0, 0, -1],
      [
        [hx, -hy, -hz],
        [-hx, -hy, -hz],
        [-hx, hy, -hz],
        [hx, hy, -hz]
      ]
    ]
  ];
  for (const [n, vs] of faces) {
    const nn = Nrm(n[0], n[1], n[2]),
      ids = vs.map(v => {
        const p = T(v[0], v[1], v[2]);
        return mb.v(p[0], p[1], p[2], nn[0], nn[1], nn[2], m);
      });
    mb.q(ids[0], ids[1], ids[2], ids[3]);
  }
}
/* a cylinder along z (exhaust tips) */
function cgCylZ(mb, x, y, z0, z1, r, m, seg) {
  seg = seg || 10;
  const a = [],
    b = [];
  for (let i = 0; i < seg; i++) {
    const t = (i / seg) * Math.PI * 2,
      c = Math.cos(t),
      s = Math.sin(t);
    a.push(mb.v(x + c * r, y + s * r, z0, c, s, 0, m));
    b.push(mb.v(x + c * r, y + s * r, z1, c, s, 0, m));
  }
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    mb.q(a[i], a[j], b[j], b[i]);
  }
  const cdark = mb.v(x, y, z1, 0, 0, 1, CGM.under);
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    mb.t(cdark, b[i], b[j]);
  }
}
/* a thin strip along a polyline lying on the body (a light bar, a louvre, a door line) */
function cgStrip(mb, pts, w, m, off) {
  const n = pts.length,
    L = [],
    R = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i],
      q = pts[Math.min(n - 1, i + 1)],
      o = pts[Math.max(0, i - 1)];
    let tx = q.x - o.x,
      ty = q.y - o.y,
      tz = q.z - o.z;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    let sx = ty * p.nz - tz * p.ny,
      sy = tz * p.nx - tx * p.nz,
      sz = tx * p.ny - ty * p.nx;
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    const e = (off == null ? 0.006 : off) + 0.004;
    L.push(mb.v(p.x + p.nx * e - (sx * w) / 2, p.y + p.ny * e - (sy * w) / 2, p.z + p.nz * e - (sz * w) / 2, p.nx, p.ny, p.nz, m));
    R.push(mb.v(p.x + p.nx * e + (sx * w) / 2, p.y + p.ny * e + (sy * w) / 2, p.z + p.nz * e + (sz * w) / 2, p.nx, p.ny, p.nz, m));
  }
  for (let i = 0; i < n - 1; i++) mb.q(L[i], R[i], R[i + 1], L[i + 1]);
}
/* a line of surface points at a given height across the body at distance s from the nose */
function cgRowAt(S, s, y, xMax, n) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const x = -xMax + (2 * xMax * i) / (n - 1);
    pts.push(S.near(x, y, S.zs(s)));
  }
  /* the nearest vertex jumps from row to row of the grid: smooth the line so a light bar is not a zigzag */
  for (let it = 0; it < 4; it++)
    for (let i = 1; i < n - 1; i++) {
      const a = pts[i - 1],
        b = pts[i],
        c = pts[i + 1];
      b.y = (a.y + 2 * b.y + c.y) / 4;
      b.z = (a.z + 2 * b.z + c.z) / 4;
    }
  return pts;
}
/* a lamp built in layers (bezel, chrome ring, dark reflector, glowing lens, a bright spot) so it reads as a lamp and not as a coloured dot. kind 0 round projector, 1 slim strip, 2 tail lamp (lens, dark inner ring, lens again) */
function cgLamp(mb, p, rx, ry, rot, m, kind) {
  const d = (sx, sy, mat, off, seg) => cgDisc(mb, p, rx * sx, ry * sy, mat, seg || 18, off, rot);
  d(1.2, 1.25, CGM.trim, 0.004);
  if (kind == 1) {
    d(1.04, 1.1, CGM.chrome, 0.0055);
    d(0.94, 0.9, CGM.grille, 0.0066);
    d(0.86, 0.7, m, 0.0078);
    d(0.6, 0.26, CGM.chrome, 0.0095, 12);
  } else if (kind == 2) {
    d(1.0, 1.0, m, 0.0058);
    d(0.64, 0.64, CGM.trim, 0.0072, 14);
    d(0.42, 0.42, m, 0.0086, 14);
    d(0.14, 0.14, CGM.chrome, 0.0102, 8);
  } else {
    d(1.03, 1.03, CGM.chrome, 0.0055);
    d(0.9, 0.9, CGM.grille, 0.0066);
    d(0.74, 0.74, m, 0.0078);
    d(0.42, 0.42, CGM.chrome, 0.0095, 14);
    d(0.2, 0.2, m, 0.0112, 10);
  }
}
/* a flat quad on a plane of constant z (a character on a plate) */
function cgQuadZ(mb, x0, y0, x1, y1, z, dir, m) {
  const a = mb.v(x0, y0, z, 0, 0, dir, m),
    b = mb.v(x1, y0, z, 0, 0, dir, m),
    c = mb.v(x1, y1, z, 0, 0, dir, m),
    d = mb.v(x0, y1, z, 0, 0, dir, m);
  mb.q(a, b, c, d);
}
/* a number plate with six characters (blocky seven-segment letters picked by a seeded generator) and a blue strip; dir -1 faces the front, +1 the rear */
/* a rectangle lying on the surface at p (half sizes hx, hy), turned by rot */
function cgRect(mb, p, hx, hy, m, off, rot) {
  const [ux, uy, uz, vx, vy, vz] = cgBasis(p.nx, p.ny, p.nz),
    e = (off == null ? 0.006 : off) + 0.003,
    cx = p.x + p.nx * e,
    cy = p.y + p.ny * e,
    cz = p.z + p.nz * e,
    cr = Math.cos(rot || 0),
    sr = Math.sin(rot || 0),
    V = [];
  for (const [a, b] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1]
  ]) {
    const qx = a * hx * cr - b * hy * sr,
      qy = a * hx * sr + b * hy * cr;
    V.push(mb.v(cx + ux * qx + vx * qy, cy + uy * qx + vy * qy, cz + uz * qx + vz * qy, p.nx, p.ny, p.nz, m));
  }
  mb.q(V[0], V[1], V[2], V[3]);
}
/* NUMBER PLATES you can read (batch 4): three letters and three digits in a 3 x 5 block font (runs of blocks are merged into one quad), black ink on a white plate with a dark frame.
   The ink has its own material: the shader fades it into the plate at a distance, before the strokes get thinner than a pixel. */
const CGFONT = {
  0: 31599,
  1: 11415,
  2: 25255,
  3: 25230,
  4: 23497,
  5: 31118,
  6: 14831,
  7: 29330,
  8: 31727,
  9: 31694,
  A: 11245,
  B: 27566,
  C: 14627,
  D: 27502,
  E: 31143,
  F: 31140,
  G: 14699,
  H: 23533,
  I: 29847,
  J: 4714,
  K: 23469,
  L: 18727,
  M: 24557,
  N: 27501,
  O: 11114,
  P: 27556,
  Q: 11123,
  R: 27565,
  S: 14478,
  T: 29842,
  U: 23407,
  V: 23402,
  W: 23549,
  X: 23213,
  Y: 23186,
  Z: 29351
};
function cgPlateText(o) {
  if (o.plate) return String(o.plate).toUpperCase();
  const nm = String(o._name || 'RCR')
      .toUpperCase()
      .replace(/[^A-Z]/g, ''),
    cons = nm.replace(/[AEIOU]/g, ''),
    l = (cons.length >= 3 ? cons : nm + 'XXX').slice(0, 3),
    h = (Math.round((o.L || 4.5) * 1000 + (o.W || 1.9) * 777 + (o.H || 1.2) * 313) % 900) + 100;
  return l + ' ' + h;
}
function cgPlate(mb, cx, cy, cz, dir, txt) {
  cgBox(mb, cx, cy, cz, 0.265, 0.076, 0.006, CGM.trim, 0);
  cgBox(mb, cx, cy, cz + dir * 0.0012, 0.255, 0.066, 0.006, CGM.plate, 0);
  const z = cz + dir * 0.0078,
    sx = dir > 0 ? 1 : -1,
    pw = 0.0185,
    ph = 0.021,
    adv = 0.071,
    n = txt.length,
    x0 = -(n * adv - 0.0155) / 2;
  for (let g = 0; g < n; g++) {
    const bits = CGFONT[txt[g]];
    if (!bits) continue;
    const gx = x0 + g * adv;
    for (let r = 0; r < 5; r++) {
      let c = 0;
      while (c < 3) {
        if (!((bits >> (14 - (r * 3 + c))) & 1)) {
          c++;
          continue;
        }
        let c1 = c;
        while (c1 < 2 && (bits >> (14 - (r * 3 + c1 + 1))) & 1) c1++;
        const xa = gx + c * pw,
          xb = gx + (c1 + 1) * pw,
          ya = cy + (2.5 - r) * ph,
          yb = ya - ph;
        cgQuadZ(mb, cx + sx * xa, yb, cx + sx * xb, ya, z, dir, CGM.ink);
        c = c1 + 1;
      }
    }
  }
}
function cgDetails(S, mb, opt) {
  const L = S.L,
    hw = S.W / 2,
    lights = {};
  /* ---- front lights ---- */
  const hy = S.nose + 0.03,
    hx = S.hw0 * 0.66;
  for (const sg of [-1, 1]) {
    if (S.head == 'round') {
      const p = S.near(sg * hx, hy + 0.02, S.zs(0.2));
      cgLamp(mb, p, 0.105, 0.105, 0, CGM.head, 0);
    } else if (S.head == 'oval') {
      const p = S.near(sg * hx * 0.95, hy + 0.01, S.zs(0.2));
      cgLamp(mb, p, 0.15, 0.075, sg * 0.25, CGM.head, 0);
    } else if (S.head == 'slit') {
      const p = S.near(sg * hx * 0.95, hy + 0.03, S.zs(0.22));
      cgLamp(mb, p, 0.24, 0.05, sg * 0.32, CGM.head, 1);
    } else if (S.head == 'led') {
      const p = S.near(sg * hx * 0.9, hy + 0.04, S.zs(0.22));
      cgLamp(mb, p, 0.2, 0.06, sg * 0.28, CGM.head, 1);
      const p2 = S.near(sg * hx * 0.9, hy - 0.02, S.zs(0.22));
      cgDisc(mb, p2, 0.12, 0.015, CGM.head, 12, 0.009, sg * 0.28);
    } else if (S.head == 'twin') {
      for (const dx of [-0.085, 0.115]) {
        const p = S.near(sg * (hx * 0.95 + dx), hy + 0.02, S.zs(0.2));
        cgLamp(mb, p, 0.07, 0.07, 0, CGM.head, 0);
      }
    } /* two round lamps a side */ else if (S.head == 'blade') {
      const pts = [];
      for (let k = 0; k < 6; k++) pts.push(S.near(sg * (hx - 0.22 + 0.085 * k), hy + 0.012 + 0.016 * k, S.zs(0.2 + 0.035 * k)));
      cgStrip(mb, pts, 0.04, CGM.trim, 0.005);
      cgStrip(mb, pts, 0.02, CGM.head, 0.0075);
      cgLamp(mb, S.near(sg * hx * 0.78, hy - 0.055, S.zs(0.15)), 0.045, 0.045, 0, CGM.head, 0);
    } /* a thin light blade sweeping up and back, a small projector under it */ else if (S.head == 'tri') {
      for (let k = 0; k < 3; k++) {
        const p = S.near(sg * (hx - 0.14 + 0.135 * k), hy + 0.012 + 0.012 * k, S.zs(0.2 + 0.03 * k));
        cgRect(mb, p, 0.058, 0.04, CGM.trim, 0.004, sg * 0.2);
        cgRect(mb, p, 0.046, 0.028, CGM.head, 0.0065, sg * 0.2);
      }
    } /* three square lamps in a row */ else if (S.head == 'box') {
      const p = S.near(sg * hx * 0.95, hy + 0.02, S.zs(0.18));
      cgRect(mb, p, 0.18, 0.075, CGM.chrome, 0.004, 0);
      cgRect(mb, p, 0.165, 0.062, CGM.grille, 0.0055, 0);
      for (const dx of [-0.08, 0.08]) cgLamp(mb, S.near(sg * (hx * 0.95 + dx), hy + 0.02, S.zs(0.18)), 0.052, 0.052, 0, CGM.head, 0);
    } /* a rectangular housing with two lamps */ else if (S.head == 'pop') {
      const p = S.near(sg * hx * 0.8, S.hood * 0.88, S.zs(S.cowl * 0.34));
      cgLamp(mb, p, 0.12, 0.06, 0, CGM.head, 0);
    }
    /* an amber indicator at the outer corner */
    {
      const p3 = S.head != 'pop' ? S.near(sg * (hx + 0.16), hy - 0.012, S.zs(0.17)) : S.near(sg * (hx + 0.12), S.nose * 0.55, S.zs(0.1));
      cgDisc(mb, p3, 0.05, 0.013, CGM.amber, 10, 0.0085, sg * 0.45);
    }
  }
  lights.hx = hx;
  lights.hy = hy;
  lights.hz = -L / 2 + 0.1;
  /* ---- front intake and side intakes ---- */
  if (S.intake != 'none') {
    const p = S.near(0, S.sill + 0.13, S.zs(0.1));
    const wI = S.intake == 'wide' ? 0.62 : S.intake == 'mid' ? 0.42 : 0.3;
    cgDisc(mb, p, hw * wI, 0.1, CGM.grille, 18, 0.005);
    for (const sg of [-1, 1]) {
      const q = S.near(sg * hw * 0.82, S.sill + 0.1, S.zs(0.14));
      cgDisc(mb, q, 0.09, 0.06, CGM.grille, 10, 0.005, sg * 0.3);
    }
  }
  if (S.duct) {
    const p = S.near(0, S.hood, S.zs(S.cowl * 0.55));
    cgDisc(mb, p, 0.12, 0.2, CGM.grille, 12, 0.004);
  } /* a bonnet vent */
  /* ---- side intakes behind the doors (mid-engine cars) ---- */
  if (S.sideIntake) {
    for (const sg of [-1, 1]) {
      const s = S.roofR + 0.1,
        y = cgTopAt(S, s, hw * 0.85) - 0.18,
        p = S.near(sg * hw * 0.97, y, S.zs(s));
      cgDisc(mb, p, S.sideIntake * 0.55, 0.045, CGM.grille, 12, 0.005, -0.3 * sg);
    }
  }
  /* ---- door lines ---- */
  if (opt.lo)
    for (const sg of [-1, 1]) {
      const x0 = S.near(sg * hw * 0.96, S.sill + 0.4, S.zs(S.cowl + 0.05)),
        pts = [];
      for (let k = 0; k <= 18; k++) {
        const y = S.sill + 0.2 + k * 0.03,
          s = S.cowl + 0.05 + k * 0.0033;
        pts.push(cgSide(S, s, y, sg));
      }
      cgStrip(mb, pts, 0.011, CGM.trim, 0.007);
      void x0;
    }
  /* ---- rear lights ---- */
  const tz = S.zs(L - 0.08),
    ty = S.deck - 0.06;
  const chips = (pts, r) => {
    for (const q of pts) cgDisc(mb, q, r, r, CGM.chrome, 8, 0.0095);
  }; /* the LED chips of a light bar */
  if (S.tail_ == 'bar') {
    const pts = cgRowAt(S, L - 0.1, ty, S.hwTail * 0.82, 9);
    cgStrip(mb, pts, 0.07, CGM.trim, 0.004);
    cgStrip(mb, pts, 0.05, CGM.tail, 0.0062);
    chips(pts, 0.0085);
    const pts2 = cgRowAt(S, L - 0.1, ty - 0.075, S.hwTail * 0.8, 9);
    cgStrip(mb, pts2, 0.018, CGM.tail, 0.005);
    const pts3 = cgRowAt(S, L - 0.1, ty - 0.11, S.hwTail * 0.78, 9);
    cgStrip(mb, pts3, 0.012, CGM.trim, 0.004);
  } else if (S.tail_ == 'round') {
    for (const sg of [-1, 1]) {
      const p = S.near(sg * S.hwTail * 0.64, ty, tz);
      cgLamp(mb, p, 0.08, 0.08, 0, CGM.tail, 2);
      cgDisc(mb, S.near(sg * S.hwTail * 0.64, ty - 0.09, tz), 0.02, 0.02, CGM.amber, 8, 0.008);
    }
  } else if (S.tail_ == 'quad') {
    for (const sg of [-1, 1])
      for (const dx of [0.5, 0.78]) {
        const p = S.near(sg * S.hwTail * dx, ty - 0.02, tz);
        cgLamp(mb, p, 0.062, 0.062, 0, CGM.tail, 2);
      }
  } else if (S.tail_ == 'slit') {
    for (const sg of [-1, 1]) {
      const p = S.near(sg * S.hwTail * 0.62, ty, tz);
      cgLamp(mb, p, 0.22, 0.035, sg * -0.12, CGM.tail, 1);
      const pp = [-0.6, -0.2, 0.2, 0.6].map(f => S.near(sg * S.hwTail * 0.62 + f * 0.2 * sg * -1, ty, tz));
      chips(pp, 0.008);
    }
  } else if (S.tail_ == 'wide') {
    const pts = cgRowAt(S, L - 0.1, ty + 0.02, S.hwTail * 0.9, 11);
    cgStrip(mb, pts, 0.09, CGM.trim, 0.004);
    cgStrip(mb, pts, 0.07, CGM.tail, 0.0062);
    chips(pts, 0.01);
    cgStrip(mb, cgRowAt(S, L - 0.1, ty - 0.07, S.hwTail * 0.88, 11), 0.016, CGM.tail, 0.005);
  } else if (S.tail_ == 'ring') {
    for (const sg of [-1, 1])
      for (const dx of [0.42, 0.74]) {
        const p = S.near(sg * S.hwTail * dx, ty - 0.01, tz);
        cgDisc(mb, p, 0.082, 0.082, CGM.trim, 16, 0.004);
        cgDisc(mb, p, 0.072, 0.072, CGM.tail, 16, 0.0058);
        cgDisc(mb, p, 0.048, 0.048, CGM.trim, 14, 0.0072);
        cgDisc(mb, p, 0.02, 0.02, CGM.tail, 8, 0.0086);
      }
  } /* afterburner rings: two hollow circles a side */ else if (S.tail_ == 'vert') {
    for (const sg of [-1, 1]) {
      const pts = [];
      for (let k = 0; k < 5; k++) pts.push(S.near(sg * S.hwTail * 0.86, ty + 0.05 - 0.055 * k, tz));
      cgStrip(mb, pts, 0.07, CGM.trim, 0.004);
      cgStrip(mb, pts, 0.045, CGM.tail, 0.0062);
      chips(pts, 0.008);
    }
  } /* upright blades at the corners */ else if (S.tail_ == 'dots') {
    for (const sg of [-1, 1])
      for (let k = 0; k < 4; k++) {
        const p = S.near(sg * S.hwTail * (0.3 + 0.18 * k), ty, tz);
        cgDisc(mb, p, 0.047, 0.047, CGM.trim, 12, 0.004);
        cgDisc(mb, p, 0.037, 0.037, CGM.tail, 12, 0.006);
        cgDisc(mb, p, 0.012, 0.012, CGM.chrome, 6, 0.008);
      }
  } /* a row of four small round lamps a side */ else if (S.tail_ == 'slim') {
    const pts = cgRowAt(S, L - 0.1, ty + 0.03, S.hwTail * 0.93, 13);
    cgStrip(mb, pts, 0.034, CGM.trim, 0.004);
    cgStrip(mb, pts, 0.018, CGM.tail, 0.0062);
    for (const sg of [-1, 1]) cgRect(mb, S.near(sg * S.hwTail * 0.8, ty - 0.06, tz), 0.07, 0.022, CGM.tail, 0.006, 0);
  } /* one hair-thin blade right across, a small block under each end */ else if (S.tail_ == 'slash') {
    for (const sg of [-1, 1])
      for (let k = 0; k < 3; k++) {
        const p = S.near(sg * S.hwTail * (0.4 + 0.2 * k), ty - 0.005, tz);
        cgRect(mb, p, 0.03, 0.075, CGM.trim, 0.004, sg * -0.5);
        cgRect(mb, p, 0.019, 0.062, CGM.tail, 0.0062, sg * -0.5);
      }
  } /* three slanted slashes a side */ else if (S.tail_ == 'block') {
    for (const sg of [-1, 1]) {
      const p = S.near(sg * S.hwTail * 0.66, ty - 0.01, tz);
      cgRect(mb, p, 0.17, 0.07, CGM.trim, 0.004, 0);
      cgRect(mb, p, 0.155, 0.056, CGM.tail, 0.0062, 0);
      cgRect(mb, p, 0.155, 0.006, CGM.trim, 0.0075, 0);
      cgRect(mb, S.near(sg * S.hwTail * 0.4, ty - 0.01, tz), 0.04, 0.056, CGM.amber, 0.0064, 0);
    }
  } /* big rectangular clusters, split by a bar, an amber block inboard */
  lights.tx = S.hwTail * 0.64;
  lights.ty = ty;
  lights.tz = L / 2 - 0.08;
  /* ---- engine cover louvres ---- */
  if (S.louvres) {
    for (let k = 0; k < S.louvres; k++) {
      const s = S.roofR + 0.08 + k * 0.13,
        pts = [];
      for (let q = 0; q < 7; q++) {
        const x = -hw * 0.4 + (hw * 0.8 * q) / 6;
        pts.push(S.near(x, cgTopAt(S, s, x), S.zs(s)));
      }
      cgStrip(mb, pts, 0.028, CGM.grille, 0.004);
    }
  }
  /* ---- mirrors ---- */
  if (S.mirror) {
    for (const sg of [-1, 1]) {
      const s = S.cowl + 0.28,
        x = hw * S.gw + 0.1,
        y = cgTopAt(S, s, hw * S.gw) + 0.12;
      mb.cur = sg > 0 ? 7 : 8;
      cgBox(mb, sg * x, y, S.zs(s), 0.055, 0.04, 0.07, CGM.paint, 0);
      cgBox(mb, sg * (x - 0.05), y - 0.075, S.zs(s) + 0.02, 0.03, 0.03, 0.02, CGM.trim, 0);
      cgBox(mb, sg * x, y, S.zs(s) + 0.0715, 0.048, 0.033, 0.003, CGM.carbon, 0);
      cgBox(mb, sg * (x - 0.07), y - 0.045, S.zs(s) + 0.02, 0.045, 0.012, 0.014, CGM.trim, 0);
      mb.cur = 0;
    }
  }
  /* ---- roof rails (SUVs) ---- */
  if (S.roofRails) {
    const sm = (S.roofF + S.roofR) / 2,
      x = S.curves.half(sm) * S.gw * S.gt * 0.66,
      z0 = S.zs(S.roofF + 0.15),
      z1 = S.zs(S.roofR - 0.1);
    for (const sg of [-1, 1]) {
      cgBox(mb, sg * x, S.H + 0.008, (z0 + z1) / 2, 0.02, 0.018, Math.abs(z1 - z0) / 2, CGM.chrome, 0);
      for (const f of [0, 1]) cgBox(mb, sg * x, S.H - 0.01, z0 + (z1 - z0) * f, 0.024, 0.03, 0.02, CGM.trim, 0);
    }
  }
  /* ---- spoiler / wing ---- */
  const dz = S.zs(L - 0.2);
  if (S.wing == 'duck') {
    cgBox(mb, 0, S.deck + 0.04, S.zs(L - 0.16), S.hwTail * 0.78, 0.035, 0.1, CGM.paint, 0.15);
  } else if (S.wing == 'lip') {
    cgBox(mb, 0, S.deck + 0.015, S.zs(L - 0.08), S.hwTail * 0.8, 0.018, 0.05, CGM.carbon, 0.0);
    cgBox(mb, 0, S.deck + 0.04, S.zs(L - 0.05), S.hwTail * 0.8, 0.01, 0.025, CGM.carbon, -0.5);
  } /* a lip with a kick */ else if (S.wing == 'gt' || S.wing == 'big') {
    const big = S.wing == 'big',
      hy2 = S.deck + (big ? 0.36 : 0.24),
      ww = S.hwTail * (big ? 0.98 : 0.9),
      ch = big ? 0.17 : 0.13;
    cgBox(mb, 0, hy2, S.zs(L - (big ? 0.28 : 0.22)), ww, 0.012, ch, CGM.carbon, -0.1);
    cgBox(
      mb,
      0,
      hy2 + 0.045,
      S.zs(L - (big ? 0.3 : 0.24)) - 0.02,
      ww * 0.97,
      0.008,
      ch * 0.55,
      CGM.carbon,
      -0.36
    ); /* two elements: the main plane and a flap above it */
    for (const sg of [-1, 1]) {
      cgBox(mb, sg * ww, hy2 + 0.02, S.zs(L - (big ? 0.28 : 0.22)), 0.012, big ? 0.14 : 0.1, ch + 0.04, CGM.carbon, -0.05);
      cgBox(
        mb,
        sg * S.hwTail * 0.5,
        S.deck + (hy2 - S.deck) / 2,
        S.zs(L - (big ? 0.3 : 0.24)),
        0.028,
        (hy2 - S.deck) / 2 + 0.01,
        0.05,
        CGM.carbon,
        0
      );
    }
  }
  /* ---- aero: a splitter that sticks out in front, blades along the sills, canards, a tall-finned diffuser ---- */
  if (S.splitter) {
    const zf = S.zs(0.0),
      sw = S.hw0 * 0.96;
    cgBox(mb, 0, S.sill + 0.012, zf + 0.045, sw, 0.014, 0.1, CGM.carbon, 0.03); /* the splitter plate */
    for (const sg of [-1, 1]) {
      cgBox(mb, sg * (sw - 0.01), S.sill + 0.04, zf + 0.06, 0.016, 0.045, 0.1, CGM.carbon, 0); /* its end fences */
      const zm = S.zs(S.fo + S.wb * 0.5),
        hl = Math.max(0.3, S.wb * 0.5 - S.rf - S.rr * 0.5 - 0.2),
        xs = S.curves.half(S.fo + S.wb * 0.5) * (1 - 0.0) - 0.02;
      cgBox(mb, sg * xs, S.sill + 0.02, zm, 0.034, 0.014, hl, CGM.carbon, 0);
      cgBox(mb, sg * (xs + 0.012), S.sill + 0.045, zm, 0.012, 0.035, hl * 0.95, CGM.carbon, 0);
    }
  } /* side blades */
  /* ---- diffuser and exhaust ---- */
  if (S.diff) {
    cgBox(mb, 0, S.sill + 0.07, S.zs(L - 0.27), S.hwTail * 0.66, 0.012, 0.15, CGM.carbon, -0.15);
    for (let k = -3; k <= 3; k++) cgBox(mb, k * S.hwTail * 0.2, S.sill + 0.1, S.zs(L - 0.28), 0.009, 0.06, 0.14, CGM.carbon, -0.15);
    cgBox(mb, 0, S.sill + 0.2, S.zs(L - 0.05), S.hwTail * 0.7, 0.012, 0.03, CGM.carbon, 0);
  }
  if (S.rearVent !== 0 && !opt.lo)
    cgDisc(
      mb,
      S.near(0, S.sill + 0.69, S.zs(L - 0.05)),
      S.hwTail * 0.46,
      0.055,
      CGM.grille,
      18,
      0.004
    ); /* a vent panel between the lights and the diffuser */
  const ex = S.exh || 0;
  for (let k = 0; k < ex; k++) {
    const px =
        ex == 1 ? S.exhOff || 0 : S.exhS == 'center' ? (k - (ex - 1) / 2) * 0.15 : (k % 2 ? 1 : -1) * (S.hwTail * (0.52 + 0.12 * (k >> 1))),
      py = S.sill + 0.13 + (S.exhS == 'high' ? 0.28 : 0);
    cgCylZ(mb, px, py, S.zs(L - 0.09), S.zs(L + 0.03), 0.042, CGM.exh, 12);
    cgCylZ(mb, px, py, S.zs(L + 0.012), S.zs(L + 0.036), 0.049, CGM.chrome, 14);
  }
  S._lights = lights;
}
/* a torus (the steering wheel) */
function cgTorus(mb, cx, cy, cz, R, r, tilt, m) {
  const n = 14,
    k = 6,
    ct = Math.cos(tilt),
    st = Math.sin(tilt),
    rows = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2,
      ca = Math.cos(a),
      sa = Math.sin(a),
      row = [];
    for (let j = 0; j < k; j++) {
      const b = (j / k) * Math.PI * 2,
        cb = Math.cos(b),
        sb = Math.sin(b),
        rx = ca * (R + r * cb),
        ry = sa * (R + r * cb),
        rz = r * sb,
        ny = sa * cb;
      row.push(mb.v(cx + rx, cy + ry * ct - rz * st, cz + ry * st + rz * ct, ca * cb, ny * ct - sb * st, ny * st + sb * ct, m));
    }
    rows.push(row);
  }
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = 0; j < k; j++) {
      const j2 = (j + 1) % k;
      mb.q(rows[i][j], rows[i2][j], rows[i2][j2], rows[i][j2]);
    }
  }
}
/* the inside: dashboard, steering wheel, seats (seen through the tinted glass) */
function cgInterior(S, mb) {
  const M = CGM.inter,
    hw = S.curves.half(S.cowl) * S.gw,
    sCab = (S.cowl + S.roofR) / 2 + 0.18,
    belt = cgTopAt(S, sCab, hw * 0.5) - 0.03,
    sx = Math.min(0.42, hw * 0.55),
    drv = S.lhd ? -1 : 1,
    room = Math.max(0.2, S.H - belt - 0.1);
  /* the seats sit low (their lower half is under the body line); only the backrest and the headrest show through the windows */
  /* the seats must fit under the roof: on a low car the backrest and headrest are scaled down to stay 6 cm below the glass */
  const seat = (x, sz) => {
    const y0 = belt - 0.3,
      k = Math.min(1, Math.max(0.35, (S.H - 0.06 - y0) / (0.64 + 0.075)));
    cgBox(mb, x, y0 + 0.05, S.zs(sz), 0.23, 0.05, 0.25, M, 0);
    cgBox(mb, x, y0 + 0.3 * k, S.zs(sz + 0.26), 0.22, 0.27 * k, 0.06, M, -0.28);
    cgBox(mb, x, y0 + 0.64 * k, S.zs(sz + 0.33), 0.085, 0.075 * k, 0.045, M, -0.28);
  };
  if (S.seat == 'centre') seat(0, sCab);
  else {
    seat(-sx, sCab);
    seat(sx, sCab);
  }
  const sD = S.cowl + 0.2,
    yD = cgTopAt(S, sD, 0);
  cgBox(mb, 0, yD - 0.07, S.zs(sD), hw * 0.82, 0.05, 0.2, M, 0.08);
  cgBox(mb, drv * sx, yD - 0.03, S.zs(sD + 0.05), 0.26, 0.04, 0.1, M, 0); /* dash and instrument hood */
  cgBox(mb, 0, belt - 0.05, S.zs(sCab + 0.02), 0.06, 0.07, 0.34, M, 0); /* the centre console */
  cgTorus(mb, S.seat == 'centre' ? 0 : drv * sx, yD + Math.min(0.16, room * 0.45), S.zs(sD + 0.34), 0.14, 0.014, 0.55, M);
  cgBox(mb, 0, belt - 0.04, S.zs(S.rearS - 0.1), hw * 0.8, 0.04, 0.1, M, 0);
} /* the wheel, the rear shelf */
/* panel gaps, window trim, door handles, fuel cap, badges, plates, grille, daytime lights, vents, scoops, buttresses, fins */
function cgDetails2(S, mb, opt) {
  const hw = S.W / 2,
    L = S.L,
    cs = S.curves;
  /* bonnet and engine-lid shut lines */
  {
    const hx = s => cs.half(s) * 0.72,
      s0 = S.cowl - 0.04,
      s1 = 0.4,
      sl0 = S.rearS + 0.2;
    S._seam = [0, 0, 0, 0, S.zs(s1), S.zs(s0), hx(s1), hx(s0), S.zs(sl0), cs.half(sl0) * 0.7, 0, 0];
  }
  if (opt.lo) {
    const hx = s => cs.half(s) * 0.72,
      s0 = S.cowl - 0.04,
      s1 = 0.4,
      left = [],
      right = [],
      front = [];
    for (let k = 0; k <= 8; k++) {
      const s = s0 - ((s0 - s1) * k) / 8;
      left.push(cgSurf(S, s, -hx(s)));
      right.push(cgSurf(S, s, hx(s)));
    }
    for (let k = 0; k <= 6; k++) front.push(cgSurf(S, s1, -hx(s1) + (2 * hx(s1) * k) / 6));
    cgStrip(mb, left, 0.012, CGM.trim, 0.008);
    cgStrip(mb, right, 0.012, CGM.trim, 0.008);
    cgStrip(mb, front, 0.012, CGM.trim, 0.008);
    const sl = S.rearS + 0.2,
      h2 = s => cs.half(s) * 0.7,
      lid = [];
    for (let k = 0; k <= 6; k++) lid.push(cgSurf(S, sl, -h2(sl) + (2 * h2(sl) * k) / 6));
    cgStrip(mb, lid, 0.012, CGM.trim, 0.008);
  }
  /* doors: the cut lines, the handle */
  const sCab = (S.cowl + S.roofR) / 2,
    yB = cgTopAt(S, sCab, cs.half(sCab) * S.gw) - 0.03,
    doorF = S.cowl + 0.16,
    doorR = S.roofR + 0.12,
    y0 = S.sill + 0.2;
  S._seam[0] = S.zs(doorF);
  S._seam[1] = S.zs(doorR);
  S._seam[2] = y0;
  S._seam[3] = yB;
  for (const sg of [-1, 1]) {
    const line = pts => {
      if (opt.lo) cgStrip(mb, pts, 0.019, CGM.trim, 0.017);
    };
    const NL = Array.from(
      {length: 25},
      (_, k) => k / 24
    ); /* dense samples: a few points straight across the shoulder crease would sink into it and the line would be dashed */
    line(NL.map(k => cgSide(S, doorF, y0 + (yB - y0) * k, sg)));
    line(NL.map(k => cgSide(S, doorR, y0 + (yB - y0) * k, sg)));
    line(NL.map(k => cgSide(S, doorF + (doorR - doorF) * k, y0, sg)));
    cgStrip(
      mb,
      [cgSide(S, doorR - 0.3, yB - 0.09, sg), cgSide(S, doorR - 0.12, yB - 0.09, sg)],
      0.028,
      S.chromeTrim ? CGM.chrome : CGM.trim,
      0.004
    );
    /* window trim along the bottom edge of the side glass */
    const G = S._gh,
      tp = [];
    if (G)
      for (let i = 0; i < G.ni; i++) {
        const s = G.ss[i];
        if (s < doorF + 0.1 || s > S.rearS - 0.3) continue;
        const j = sg < 0 ? 0 : G.nj - 1,
          k = (i * G.nj + j) * 3;
        tp.push({x: G.P[k], y: G.P[k + 1], z: G.P[k + 2], nx: sg, ny: 0.2, nz: 0});
      }
    if (tp.length > 1) cgStrip(mb, tp, 0.03, S.chromeTrim ? CGM.chrome : CGM.trim, 0.004);
    /* the roof rail: a dark strip along the top of the side glass, so the glasshouse has a frame */
    const tr = [];
    if (G)
      for (let i = 0; i < G.ni; i++) {
        const s = G.ss[i];
        if (s < doorF + 0.05 || s > S.rearS - 0.25) continue;
        const j = sg < 0 ? G.K2 : G.nj - 1 - G.K2,
          k = (i * G.nj + j) * 3;
        tr.push({x: G.P[k], y: G.P[k + 1], z: G.P[k + 2], nx: sg * 0.75, ny: 0.66, nz: 0});
      }
    if (tr.length > 1) cgStrip(mb, tr, 0.034, CGM.trim, 0.005);
    cgDisc(mb, cgSide(S, L - 0.95, yB - 0.12, sg), 0.065, 0.065, CGM.trim, 10, 0.004); /* the fuel flap */
  }
  /* badges and plates */
  cgDisc(mb, S.near(0, S.nose + 0.02, S.zs(0.14)), 0.035, 0.035, CGM.chrome, 10, 0.006);
  cgDisc(mb, S.near(0, S.deck - 0.1, S.zs(L - 0.1)), 0.035, 0.035, CGM.chrome, 10, 0.006);
  if (S.plates) {
    /* the front plate stands on the nose tip (a pointed nose is narrower than the plate, it used to sink into it); the rear one on the tail face */ const pn =
        S.near(0, S.sill + 0.2, S.zs(0.02)),
      pf = {x: 0, y: Math.max(S.sill + 0.1, Math.min(pn.y, S.sill + 0.2)), z: Math.min(pn.z, S.zs(0.03)) - 0.012},
      pr = S.near(0, S.sill + 0.43, S.zs(L - 0.08));
    const txt = cgPlateText(S);
    S._plate = txt;
    cgPlate(mb, pf.x, pf.y, pf.z - 0.01, -1, txt);
    cgPlate(mb, pr.x, pr.y, pr.z + 0.01, 1, txt);
  }
  /* the grille */
  const ny = S.nose - 0.2;
  if (S.grille == 'wide') {
    const p = S.near(0, S.sill + 0.2, S.zs(0.12));
    cgDisc(mb, p, hw * 0.46, 0.1, CGM.grille, 18, 0.005);
    for (const k of [-1, 0, 1])
      cgStrip(
        mb,
        [-3, -2, -1, 0, 1, 2, 3].map(q => S.near(q * hw * 0.13, S.sill + 0.2 + k * 0.04, S.zs(0.12))),
        0.012,
        CGM.chrome,
        0.007
      );
  } else if (S.grille == 'twin') {
    for (const sg of [-1, 1]) {
      const p = S.near(sg * 0.2, ny + 0.1, S.zs(0.1));
      cgDisc(mb, p, 0.2, 0.09, CGM.chrome, 14, 0.004);
      cgDisc(mb, p, 0.18, 0.075, CGM.grille, 14, 0.007);
    }
  } else if (S.grille == 'horseshoe') {
    const pts = [];
    for (let k = 0; k <= 10; k++) {
      const a = (Math.PI * k) / 10,
        x = Math.cos(a) * 0.26,
        y = ny + 0.1 + Math.sin(a) * 0.2 - 0.07;
      pts.push(S.near(x, y, S.zs(0.1)));
    }
    cgStrip(mb, pts, 0.02, CGM.chrome, 0.006);
    cgDisc(mb, S.near(0, ny + 0.09, S.zs(0.1)), 0.22, 0.14, CGM.grille, 16, 0.004);
  } else if (S.grille == 'kidney') {
    /* (batch 53) two upright kidneys with a chrome rim, a little tilted in at the top (BMW) */
    for (const sg of [-1, 1]) {
      const cx = sg * 0.145,
        cy = ny + 0.12;
      cgDisc(mb, S.near(cx, cy, S.zs(0.1)), 0.115, 0.088, CGM.chrome, 16, 0.004, sg * 0.12);
      cgDisc(mb, S.near(cx, cy, S.zs(0.1)), 0.097, 0.071, CGM.grille, 16, 0.007, sg * 0.12);
    }
  } else if (S.grille == 'slit') {
    cgDisc(mb, S.near(0, S.sill + 0.2, S.zs(0.1)), hw * 0.36, 0.032, CGM.grille, 14, 0.005);
  }
  /* daytime running lights over the headlights */
  if (S.drl) {
    for (const sg of [-1, 1]) {
      const hx = S.hw0 * 0.66,
        pts = [];
      for (let k = 0; k < 5; k++) pts.push(S.near(sg * (hx - 0.12 + 0.06 * k), S.nose + 0.095, S.zs(0.2)));
      cgStrip(mb, pts, 0.014, CGM.head, 0.008);
    }
  }
  /* (batch 53) the Bugatti C: a bright line that starts on the roof behind the door, swings round the back of the cabin and runs forward along the sill */
  if (S.cline) {
    for (const sg of [-1, 1]) {
      const s0 = S.roofR - 0.8,
        y0 = (S.H * 0.9 + S.sill + 0.16) / 2,
        ry = (S.H * 0.9 - S.sill - 0.16) / 2,
        rx = 0.7,
        pts = [];
      for (let k = 0; k <= 18; k++) {
        const t = (-Math.PI / 2) * 1.12 + (k / 18) * Math.PI * 1.2,
          ss = s0 + rx * Math.cos(t) - (t > 1.2 ? (t - 1.2) * 2.2 : 0),
          y = y0 - ry * Math.sin(t);
        pts.push(S.near(sg * (S.W / 2 + 0.4), y, S.zs(ss)));
      }
      cgStrip(mb, pts, 0.04, CGM.chrome, 0.012);
    }
  }
  /* fender gills, scoop, canards, shark fin, buttresses */
  if (S.gills) {
    for (const sg of [-1, 1])
      for (let k = 0; k < S.gills; k++)
        cgStrip(
          mb,
          [cgSide(S, S.fo + 0.45 + k * 0.06, S.sill + 0.5, sg), cgSide(S, S.fo + 0.7 + k * 0.06, S.sill + 0.44, sg)],
          0.02,
          CGM.under,
          0.004
        );
  }
  if (S.scoop) {
    const sT = S.cowl * 0.55,
      p = cgSurf(S, sT, 0);
    cgBox(mb, 0, p.y + 0.04, p.z, 0.14, 0.045, 0.2, CGM.paint, 0);
    cgDisc(mb, {x: 0, y: p.y + 0.05, z: p.z - 0.2, nx: 0, ny: 0, nz: -1}, 0.1, 0.03, CGM.under, 10, 0.003);
  }
  if (S.canards) {
    for (const sg of [-1, 1]) cgBox(mb, sg * hw * 0.8, S.sill + 0.12, S.zs(0.34), 0.09, 0.007, 0.06, CGM.carbon, 0.25 * sg);
  }
  if (S.shark) cgBox(mb, 0, S.H + 0.035, S.zs(S.roofR - 0.05), 0.007, 0.045, 0.3, CGM.paint, -0.05);
  if (S.buttress) {
    for (const sg of [-1, 1]) {
      const x = sg * (cs.half(S.rearS) * S.gw * 0.55 + hw * 0.3),
        y1 = S.H - 0.1,
        z1 = S.zs(S.roofR + 0.1),
        y2 = S.deck + 0.01,
        z2 = S.zs(S.rearS + 0.2),
        dy = y2 - y1,
        dz = z2 - z1,
        len = Math.hypot(dy, dz);
      cgBox(mb, x, (y1 + y2) / 2, (z1 + z2) / 2, 0.035, 0.02, len / 2, CGM.paint, -Math.atan2(dy, dz));
    }
  }
}
/* ---------------- wheels: tyre, rim with spokes, brake disc, caliper; axis along x, the outer face at +x ---------------- */
function cgWheel(R, w, rimR, spokes, style, rimCol, lo, tread) {
  const mb = new CGB(),
    seg = lo ? (lo == 2 ? 14 : 10) : 32;
  const revolve = (prof, m) => {
    const ni = prof.length,
      P = new Float32Array(ni * seg * 3),
      ctr = new Float32Array(ni * 3);
    for (let i = 0; i < ni; i++) {
      for (let j = 0; j < seg; j++) {
        const a = (j / seg) * Math.PI * 2,
          k = (i * seg + j) * 3;
        P[k] = prof[i][1];
        P[k + 1] = Math.cos(a) * prof[i][0];
        P[k + 2] = Math.sin(a) * prof[i][0];
      }
      ctr[i * 3] = prof[i][1];
    }
    const Nn = cgGridNormals(P, ni, seg, true, ctr),
      ids = [];
    for (let i = 0; i < ni; i++) {
      const row = [];
      for (let j = 0; j < seg; j++) {
        const k = (i * seg + j) * 3;
        row.push(mb.v(P[k], P[k + 1], P[k + 2], Nn[k], Nn[k + 1], Nn[k + 2], m));
      }
      ids.push(row);
    }
    for (let i = 0; i < ni - 1; i++)
      for (let j = 0; j < seg; j++) {
        const j1 = (j + 1) % seg;
        mb.q(ids[i][j], ids[i][j1], ids[i + 1][j1], ids[i + 1][j]);
      }
  };
  const sw = R - rimR,
    h = w / 2;
  if (lo) {
    revolve(
      [
        [rimR * 0.97, -h * 0.9],
        [R - 0.012, -h * 0.95],
        [R, -h * 0.45],
        [R, h * 0.45],
        [R - 0.012, h * 0.95],
        [rimR * 0.97, h * 0.9]
      ],
      CGM.rubber
    );
    if (lo == 2) {
      revolve(
        [
          [rimR * 0.97, h * 0.9],
          [rimR * 0.5, h * 0.92],
          [0, h * 0.94]
        ],
        CGM.under
      );
      revolve(
        [
          [rimR * 1.0, h * 0.85],
          [rimR * 0.96, h * 0.97],
          [rimR * 0.9, h * 0.97]
        ],
        CGM.rim
      ); /* a dark dish, a bright rim lip, five spokes */
      const nsp = spokes > 4 && spokes < 9 ? spokes : 5,
        xs = h * 0.975;
      for (let k = 0; k < nsp; k++) {
        const a = (k / nsp) * Math.PI * 2,
          ca = Math.cos(a),
          sa = Math.sin(a),
          r0 = rimR * 0.2,
          r1 = rimR * 0.93,
          w0 = 0.014,
          w1 = 0.026;
        const p = (r, wd) => [
          mb.v(xs, ca * r - sa * wd, sa * r + ca * wd, 1, 0, 0, CGM.rim),
          mb.v(xs, ca * r + sa * wd, sa * r - ca * wd, 1, 0, 0, CGM.rim)
        ];
        const A = p(r0, w0),
          B = p(r1, w1);
        mb.q(A[0], A[1], B[1], B[0]);
      }
      const hc = mb.v(xs, 0, 0, 1, 0, 0, CGM.rim),
        rg = [];
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        rg.push(mb.v(xs, Math.cos(a) * rimR * 0.2, Math.sin(a) * rimR * 0.2, 1, 0, 0, CGM.rim));
      }
      for (let k = 0; k < 8; k++) mb.t(hc, rg[k], rg[(k + 1) % 8]);
    } else
      revolve(
        [
          [rimR * 0.97, h * 0.9],
          [rimR * 0.5, h * 0.92],
          [0, h * 0.94]
        ],
        CGM.rim
      );
    mb.rim = rimCol;
    return mb;
  }
  /* the tyre: a rounded sidewall with lettering ribs, a crown with three grooves */
  const g = 0.005,
    crown = [];
  for (const x of [-0.72, -0.5, -0.38, -0.26, -0.12, -0.0, 0.12, 0.26, 0.38, 0.5, 0.72])
    crown.push([R - (x == -0.38 || x == -0.0 || x == 0.38 ? g * (tread == 0 ? 0 : 1) : 0) - 0.002 * Math.abs(x), x * h]);
  revolve(
    [
      [rimR * 0.97, -h * 0.9],
      [rimR + sw * 0.28, -h * 0.985],
      [rimR + sw * 0.5, -h * 1.0],
      [rimR + sw * 0.56, -h * 0.985],
      [rimR + sw * 0.8, -h * 0.99],
      [R - 0.014, -h * 0.9]
    ].concat(crown, [
      [R - 0.014, h * 0.9],
      [rimR + sw * 0.8, h * 0.99],
      [rimR + sw * 0.56, h * 0.985],
      [rimR + sw * 0.5, h * 1.0],
      [rimR + sw * 0.28, h * 0.985],
      [rimR * 0.97, h * 0.9]
    ]),
    CGM.rubber
  );
  /* the rim: a deep barrel with a lip, then the face with its spokes */
  revolve(
    [
      [rimR * 0.97, h * 0.9],
      [rimR, h * 0.97],
      [rimR * 0.985, h * 0.82],
      [rimR * 0.9, h * 0.64],
      [rimR * 0.9, -h * 0.5]
    ],
    CGM.rim
  );
  const fx = h * 0.64;
  if (style == 'disc') {
    revolve(
      [
        [rimR * 0.9, fx],
        [rimR * 0.6, fx + 0.008],
        [0.05, fx + 0.02],
        [0, fx + 0.022]
      ],
      CGM.rim
    );
    for (let k = 0; k < spokes * 2; k++) {
      const a = (k / (spokes * 2)) * Math.PI * 2,
        ca = Math.cos(a),
        sa = Math.sin(a),
        r = rimR * 0.74;
      cgDiscW(mb, fx + 0.012, ca * r, sa * r, 0.028, CGM.under);
    }
  } else {
    const plate = (pts, x0, sd) => {
      const ids = [];
      for (const [r, t, a] of pts) {
        const ca = Math.cos(a),
          sa = Math.sin(a);
        ids.push(mb.v(x0, ca * r - sa * t, sa * r + ca * t, sd, 0, 0, CGM.rim));
      }
      mb.q(ids[0], ids[1], ids[2], ids[3]);
      return ids;
    };
    const n = style == 'mesh' ? spokes * 2 : spokes;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2,
        r0 = 0.055,
        r1 = rimR * 0.93;
      if (style == 'mesh') {
        for (const sg of [-1, 1]) {
          const sw2 = sg * 0.5;
          const pts = [
            [r0, -0.01, a],
            [r1, -0.014 + sw2 * 0.0, a + sg * 0.4],
            [r1, 0.014, a + sg * 0.4],
            [r0, 0.01, a]
          ];
          plate(pts, fx + 0.01, 1);
          plate(pts.slice().reverse(), fx - 0.012, -1);
        }
      } else if (style == 'turbine') {
        const pts = [
          [r0, -0.03, a],
          [r1, -0.04, a + 0.32],
          [r1, 0.04, a + 0.32],
          [r0, 0.03, a]
        ];
        plate(pts, fx + 0.012, 1);
        plate(pts.slice().reverse(), fx - 0.012, -1);
      } else if (style == 'split') {
        for (const sg of [-1, 1]) {
          const pts = [
            [r0, sg * 0.01 - 0.012, a + sg * 0.035],
            [r1, sg * 0.062 - 0.017, a],
            [r1, sg * 0.062 + 0.017, a],
            [r0, sg * 0.01 + 0.012, a + sg * 0.035]
          ];
          plate(pts, fx + 0.011, 1);
          plate(pts.slice().reverse(), fx - 0.012, -1);
        }
      } else {
        const wv = (r, t) => {
            const ca = Math.cos(a),
              sa = Math.sin(a);
            return [r, t, ca, sa];
          },
          V = (r, t, x, nx, ny, nz) => mb.v(x, Math.cos(a) * r - Math.sin(a) * t, Math.sin(a) * r + Math.cos(a) * t, nx, ny, nz, CGM.rim);
        /* a spoke with a ridge: two sloped faces, so it has a highlight line and a shadow side */
        const w0 = 0.026,
          w1 = 0.044,
          xr = fx + 0.03,
          xe = fx + 0.008,
          sl0 = Math.hypot(1, 0.5),
          n1 = [0.55, 0, 0.45],
          n2 = [0.55, 0, -0.45];
        const A0 = V(r0, -w0, xe, 0.5, 0, -0.7),
          A1 = V(r0, 0, xr, 1, 0, 0),
          A2 = V(r0, w0, xe, 0.5, 0, 0.7),
          B0 = V(r1, -w1, xe, 0.5, 0, -0.7),
          B1 = V(r1, 0, xr - 0.004, 1, 0, 0),
          B2 = V(r1, w1, xe, 0.5, 0, 0.7);
        mb.q(A0, A1, B1, B0);
        mb.q(A1, A2, B2, B1);
        const C0 = V(r0, -w0, fx - 0.012, -1, 0, 0),
          C2 = V(r0, w0, fx - 0.012, -1, 0, 0),
          D0 = V(r1, -w1, fx - 0.012, -1, 0, 0),
          D2 = V(r1, w1, fx - 0.012, -1, 0, 0);
        mb.q(C0, C2, D2, D0);
        void wv;
        void sl0;
        void n1;
        void n2;
        const pts = [
          [r0, -0.032, a],
          [r1, -0.058, a],
          [r1, 0.058, a],
          [r0, 0.032, a]
        ];
        /* the edge of the spoke, so it has a thickness */ const e = [
          [r0, 0.032, a],
          [r1, 0.058, a]
        ];
        const i0 = mb.v(
            fx + 0.012,
            Math.cos(a) * e[0][0] - Math.sin(a) * e[0][1],
            Math.sin(a) * e[0][0] + Math.cos(a) * e[0][1],
            0,
            0,
            1,
            CGM.rim
          ),
          i1 = mb.v(
            fx + 0.012,
            Math.cos(a) * e[1][0] - Math.sin(a) * e[1][1],
            Math.sin(a) * e[1][0] + Math.cos(a) * e[1][1],
            0,
            0,
            1,
            CGM.rim
          ),
          i2 = mb.v(
            fx - 0.012,
            Math.cos(a) * e[1][0] - Math.sin(a) * e[1][1],
            Math.sin(a) * e[1][0] + Math.cos(a) * e[1][1],
            0,
            0,
            1,
            CGM.rim
          ),
          i3 = mb.v(
            fx - 0.012,
            Math.cos(a) * e[0][0] - Math.sin(a) * e[0][1],
            Math.sin(a) * e[0][0] + Math.cos(a) * e[0][1],
            0,
            0,
            1,
            CGM.rim
          );
        mb.q(i0, i1, i2, i3);
      }
    }
    revolve(
      [
        [0.08, fx + 0.004],
        [0.075, fx + 0.02],
        [0.05, fx + 0.03],
        [0, fx + 0.032]
      ],
      CGM.rim
    ); /* the hub */
    revolve(
      [
        [rimR * 0.9, fx + 0.004],
        [rimR * 0.94, fx + 0.016],
        [rimR * 0.985, fx + 0.012],
        [rimR, fx]
      ],
      CGM.chrome
    ); /* a polished lip round the face */
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2 + 0.3;
      cgDiscW(mb, fx + 0.026, Math.cos(a) * 0.052, Math.sin(a) * 0.052, 0.011, CGM.chrome);
    }
  } /* the lug nuts */
  /* brake disc (drilled) and caliper behind the spokes */
  revolve(
    [
      [rimR * 0.86, fx - 0.07],
      [rimR * 0.86, fx - 0.09],
      [0.07, fx - 0.09],
      [0.07, fx - 0.07]
    ],
    CGM.disc
  );
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2,
      r = rimR * 0.73;
    cgDiscW(mb, fx - 0.0695, Math.cos(a) * r, Math.sin(a) * r, 0.012, CGM.under);
  }
  const ca = 0.9;
  cgBox(mb, fx - 0.05, Math.cos(ca) * rimR * 0.72, Math.sin(ca) * rimR * 0.72, 0.04, 0.095, 0.065, CGM.caliper, 0);
  cgBox(mb, fx - 0.012, Math.cos(ca) * rimR * 0.72, Math.sin(ca) * rimR * 0.72, 0.012, 0.08, 0.05, CGM.caliper, 0);
  mb.rim = rimCol;
  return mb;
}
/* a small flat disc facing +x on a wheel at (y, z) */
function cgDiscW(mb, x, y, z, r, m) {
  const c = mb.v(x, y, z, 1, 0, 0, m),
    ring = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    ring.push(mb.v(x, y + Math.cos(a) * r, z + Math.sin(a) * r, 1, 0, 0, m));
  }
  for (let i = 0; i < 6; i++) mb.t(c, ring[i], ring[(i + 1) % 6]);
}
/* ---------------- the whole car ---------------- */
/* ---------------- the parts that can come off: bonnet, boot lid, two doors, two bumpers, two mirrors ----------------
   Parts are found by where a triangle is on the car (the same rules for every body), copied into vertices of their own (so a part can swing without tearing the body),
   and the opening behind a door, bonnet or boot lid gets a dark liner a few centimetres inside the skin (so an open door shows a dark cabin, not the other side of the paint).
   part ids: 0 the body, 1 bonnet, 2 boot lid, 3 door on the right (x > 0), 4 door on the left, 5 front bumper, 6 rear bumper, 7 right mirror, 8 left mirror */
function cgParts(S, mb, opt) {
  const L = S.L,
    cs = S.curves,
    fo = S.fo,
    wb = S.wb,
    P = mb.P,
    N = mb.N,
    M = mb.M,
    Pt = mb.Pt,
    half = s => cs.half(s);
  const rb = _cl(fo - S.rf - 0.1, 0.2, 0.46),
    rs = Math.min(L - 0.2, Math.max(L - 0.52, fo + wb + S.rr + 0.14)),
    hs0 = rb,
    hs1 = S.cowl - 0.04,
    ts0 = S.rearS + 0.02,
    ts1 = rs,
    dS0 = fo + S.rf + 0.12,
    dS1 = fo + wb - S.rr - 0.14;
  const okH = hs1 - hs0 > 0.3,
    okT = ts1 - ts0 > 0.3,
    okD = dS1 - dS0 > 0.6;
  const map = new Map(),
    dup = (v, p) => {
      const k = v * 16 + p;
      let r = map.get(k);
      if (r === undefined) {
        r = mb.v(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], N[v * 3], N[v * 3 + 1], N[v * 3 + 2], M[v], mb.S[v]);
        Pt[r] = p;
        map.set(k, r);
      }
      return r;
    };
  const I = mb.I,
    nt = I.length,
    lin = new Map(),
    liner = [],
    nTri = nt / 3;
  /* which part a spot on the car belongs to (centre, average normal, material) */
  const classify = (cx, cy, cz, nx, ny, m) => {
    if (cy < S.sill + 0.03) return 0;
    const sd = cz + L / 2,
      ax = Math.abs(cx);
    if (sd < rb) return 5;
    if (sd > rs) return 6;
    if (
      okH &&
      sd >= hs0 &&
      sd <= hs1 &&
      ny > 0.25 &&
      m != CGM.glass &&
      ax <= half(sd) * (1 - S.tum) * 1.01 &&
      cy >= cgTopAt(S, sd, cx) - 0.06
    )
      return 1;
    if (
      okT &&
      sd >= ts0 &&
      sd <= ts1 &&
      ny > 0.25 &&
      m != CGM.glass &&
      ax <= half(sd) * (1 - S.tum) * 1.01 &&
      cy >= cgTopAt(S, sd, cx) - 0.06
    )
      return 2;
    if (okD && sd >= dS0 && sd <= dS1 && Math.abs(nx) > 0.5 && ax > 0.45 * half(sd) && cy > S.sill + 0.12 && m != CGM.head && m != CGM.tail)
      return cx > 0 ? 3 : 4;
    return 0;
  };
  /* triangles come in pairs (the two halves of a grid cell): a pair is classified as one, so the edge of a door follows the grid lines and is not a row of teeth */
  const cen = t => {
    const a = I[t],
      b = I[t + 1],
      c = I[t + 2];
    return [
      (P[a * 3] + P[b * 3] + P[c * 3]) / 3,
      (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3,
      (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3,
      (N[a * 3] + N[b * 3] + N[c * 3]) / 3,
      (N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1]) / 3
    ];
  };
  const shares = (t, u) => {
    let k = 0;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (I[t + i] == I[u + j]) k++;
    return k >= 2;
  };
  const cls = new Int8Array(nTri);
  for (let q = 0; q < nTri; q++) {
    const t = q * 3;
    if (Pt[I[t]] || Pt[I[t + 1]] || Pt[I[t + 2]] || M[I[t]] == CGM.inter) continue;
    if (q + 1 < nTri && !cls[q + 1] && shares(t, t + 3) && !Pt[I[t + 3]] && M[I[t + 3]] == M[I[t]]) {
      const u = cen(t),
        w = cen(t + 3),
        p = classify((u[0] + w[0]) / 2, (u[1] + w[1]) / 2, (u[2] + w[2]) / 2, (u[3] + w[3]) / 2, (u[4] + w[4]) / 2, M[I[t]]);
      cls[q] = cls[q + 1] = p || 0;
      if (p) {
        cls[q] = cls[q + 1] = p;
      }
      q++;
      continue;
    }
    const u = cen(t);
    cls[q] = classify(u[0], u[1], u[2], u[3], u[4], M[I[t]]);
  }
  for (let q = 0; q < nTri; q++) {
    const p = cls[q];
    if (!p) continue;
    const t = q * 3,
      a = I[t],
      b = I[t + 1],
      c = I[t + 2];
    /* the liner behind the moving panels of the skin (not behind glass, trim lines or bumpers) */
    if (p <= 4 && M[a] == CGM.paint) liner.push(a, b, c);
    I[t] = dup(a, p);
    I[t + 1] = dup(b, p);
    I[t + 2] = dup(c, p);
  }
  const lv = v => {
    let r = lin.get(v);
    if (r === undefined) {
      r = mb.v(
        P[v * 3] - N[v * 3] * 0.085,
        P[v * 3 + 1] - N[v * 3 + 1] * 0.085,
        P[v * 3 + 2] - N[v * 3 + 2] * 0.085,
        N[v * 3],
        N[v * 3 + 1],
        N[v * 3 + 2],
        CGM.under,
        0.8
      );
      lin.set(v, r);
    }
    return r;
  };
  for (let k = 0; k < liner.length; k += 3) I.push(lv(liner[k]), lv(liner[k + 1]), lv(liner[k + 2]));
  /* the box, centre and hinge of every part */
  const bb = {};
  for (let v = 0; v < mb.nv; v++) {
    const p = Pt[v];
    if (!p) continue;
    const q = bb[p] || (bb[p] = {n: 0, x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9, z0: 1e9, z1: -1e9, sx: 0, sy: 0, sz: 0});
    q.n++;
    const x = P[v * 3],
      y = P[v * 3 + 1],
      z = P[v * 3 + 2];
    q.x0 = Math.min(q.x0, x);
    q.x1 = Math.max(q.x1, x);
    q.y0 = Math.min(q.y0, y);
    q.y1 = Math.max(q.y1, y);
    q.z0 = Math.min(q.z0, z);
    q.z1 = Math.max(q.z1, z);
    q.sx += x;
    q.sy += y;
    q.sz += z;
  }
  const def = {};
  for (const k in bb) {
    const q = bb[k],
      p = +k;
    if (q.n < 4) continue;
    const c = [q.sx / q.n, q.sy / q.n, q.sz / q.n];
    let h;
    if (p == 1)
      h = {p: [0, q.y0 + (q.y1 - q.y0) * 0.08, q.z1], a: [1, 0, 0]}; /* the bonnet hinges at its rear edge and lifts at the front */
    else if (p == 2) h = {p: [0, q.y0 + (q.y1 - q.y0) * 0.1, q.z0], a: [1, 0, 0]}; /* the boot lid hinges at its front edge */
    else if (p == 3 || p == 4) {
      h = {p: [p == 3 ? q.x1 : q.x0, (q.y0 + q.y1) / 2, q.z0], a: [0, 1, 0]};
    } /* a door hinges at its front edge */ else if (p == 5)
      h = {p: [0, (q.y0 + q.y1) / 2, q.z1], a: [0, 1, 0]}; /* a bumper pivots about its inner end (the side is chosen when it breaks) */
    else if (p == 6) h = {p: [0, (q.y0 + q.y1) / 2, q.z0], a: [0, 1, 0]};
    else h = {p: [p == 7 ? q.x0 : q.x1, (q.y0 + q.y1) / 2, c[2]], a: [0, 1, 0]}; /* a mirror folds about its stalk */
    def[p] = Object.assign(h, {c, n: q.n, box: [q.x0, q.y0, q.z0, q.x1, q.y1, q.z1]});
  }
  S._parts = def;
}
/* triangles of glass last, so the glass can be drawn on its own, blended, after the sky; within each group the triangles are ordered by part, so every part is one run of the index buffer */
function cgSplitGlass(mb) {
  const B = [[], []];
  for (let g = 0; g < 2; g++) for (let p = 0; p < 9; p++) B[g].push([]);
  for (let t = 0; t < mb.I.length; t += 3) {
    const a = mb.I[t],
      g = mb.M[a] == CGM.glass ? 1 : 0;
    B[g][mb.Pt[a] || 0].push(mb.I[t], mb.I[t + 1], mb.I[t + 2]);
  }
  const I = [],
    pr = [],
    gpr = [];
  for (let g = 0; g < 2; g++)
    for (let p = 0; p < 9; p++) {
      const run = B[g][p];
      (g ? gpr : pr)[p] = {f: I.length, n: run.length};
      for (let k = 0; k < run.length; k++) I.push(run[k]);
      if (!g && p == 8) mb.glassFrom = I.length;
    }
  mb.I = I;
  mb.pr = pr;
  mb.gpr = gpr;
}
function cgBuild(o, opt) {
  opt = opt || {};
  const S = cgSpec(o);
  const body = new CGB();
  cgBody(S, body, opt);
  cgGlasshouse(S, body, opt);
  if (!opt.lo) {
    cgDetails(S, body, opt);
    cgDetails2(S, body, opt);
    cgInterior(S, body);
    cgParts(S, body, opt);
    cgSplitGlass(body);
  } else if (opt.mid) {
    cgDetails(S, body, opt);
    cgDetails2(S, body, opt);
    cgParts(S, body, opt);
  } else {
    cgDetails(Object.assign(S, {mirror: 0, louvres: 0, diff: 0, exh: 0}), body, opt);
    cgParts(S, body, opt);
  }
  const lw = opt.lo ? (opt.mid ? 2 : 1) : 0,
    wf = cgWheel(S.rf, S.wf, S.rimF, S.spoke, S.wheelStyle, null, lw, S.tread),
    wr = cgWheel(S.rr, S.wr, S.rimR, S.spoke, S.wheelStyle, null, lw, S.tread);
  return {S, body, wheelF: wf, wheelR: wr};
}
