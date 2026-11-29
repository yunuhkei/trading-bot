'use strict';
/* ===== the cars: 30 made-up supercars, each in the spirit of a real one ===== */
/* None of these is a real car or carries a real name. Each is a body made by cgBuild (70_carmesh.js) from a few numbers, and each drives like the kind of car it is inspired by:
   `real` holds the figures of that kind of car (power hp, mass kg, which wheels drive, top speed km/h, 0-100 km/h seconds, best lateral g, braking distance from 100 km/h in m) and carHandling()
   turns them into the handling numbers (see below). The first car is the reference: every number in HND (40_car.js) is exactly what it was, so it drives as before. */
const CARSEL = {cur: 0};
const CARARCH = {
  /* rear-engined coupe: short bonnet, fastback roof, wide hips */
  rr: {
    L: 4.52,
    W: 1.86,
    H: 1.3,
    wb: 2.45,
    fo: 0.9,
    nose: 0.6,
    hood: 0.88,
    cowl: 1.36,
    roofF: 2.08,
    roofR: 2.55,
    rearS: 3.95,
    deck: 0.98,
    tail: 0.88,
    hw0: 0.8,
    hwMax: 0.945,
    hwMaxS: 3.1,
    hwTail: 0.84,
    crown: 0.085,
    rf: 0.33,
    rr: 0.345,
    wf: 0.245,
    wr: 0.31,
    rimF: 0.235,
    rimR: 0.245,
    tf: 0.76,
    tr: 0.79,
    head: 'round',
    tail_: 'bar',
    wing: 'lip',
    exh: 2,
    sideIntake: 0.2,
    intake: 'mid',
    spoke: 5,
    capR: 0.6
  },
  /* mid-engined wedge: cab forward, low, big intakes, engine cover */
  mid: {
    L: 4.55,
    W: 1.95,
    H: 1.19,
    wb: 2.66,
    fo: 0.94,
    nose: 0.46,
    hood: 0.86,
    cowl: 1.52,
    roofF: 2.3,
    roofR: 2.58,
    rearS: 3.5,
    deck: 0.96,
    tail: 0.84,
    hw0: 0.82,
    hwMax: 0.98,
    hwMaxS: 3.0,
    hwTail: 0.88,
    crown: 0.07,
    rf: 0.335,
    rr: 0.355,
    wf: 0.255,
    wr: 0.32,
    rimF: 0.24,
    rimR: 0.255,
    tf: 0.8,
    tr: 0.82,
    head: 'led',
    tail_: 'wide',
    wing: 'lip',
    exh: 2,
    sideIntake: 0.34,
    intake: 'wide',
    louvres: 3,
    rearGlass: 0,
    spoke: 5,
    capR: 0.55
  },
  /* front-engined grand tourer: long bonnet, cabin set back, short tail */
  gt: {
    L: 4.72,
    W: 1.93,
    H: 1.29,
    wb: 2.76,
    fo: 0.95,
    nose: 0.6,
    hood: 0.94,
    cowl: 1.98,
    roofF: 2.74,
    roofR: 3.2,
    rearS: 4.12,
    deck: 0.98,
    tail: 0.9,
    hw0: 0.85,
    hwMax: 0.96,
    hwMaxS: 3.4,
    hwTail: 0.9,
    crown: 0.08,
    rf: 0.34,
    rr: 0.355,
    wf: 0.275,
    wr: 0.315,
    rimF: 0.245,
    rimR: 0.255,
    tf: 0.8,
    tr: 0.81,
    head: 'oval',
    tail_: 'quad',
    wing: 'lip',
    exh: 4,
    exhS: 'twin',
    intake: 'wide',
    duct: 1,
    spoke: 5,
    capR: 0.45
  },
  /* hypercar: very wide and low, big wing, big intakes */
  hyper: {
    L: 4.62,
    W: 2.02,
    H: 1.13,
    wb: 2.72,
    fo: 0.96,
    nose: 0.44,
    hood: 0.82,
    cowl: 1.5,
    roofF: 2.3,
    roofR: 2.55,
    rearS: 3.56,
    deck: 0.98,
    tail: 0.86,
    hw0: 0.86,
    hwMax: 1.0,
    hwMaxS: 3.0,
    hwTail: 0.91,
    crown: 0.07,
    rf: 0.34,
    rr: 0.365,
    wf: 0.275,
    wr: 0.33,
    rimF: 0.25,
    rimR: 0.265,
    tf: 0.82,
    tr: 0.84,
    head: 'slit',
    tail_: 'slit',
    wing: 'big',
    exh: 4,
    exhS: 'center',
    sideIntake: 0.4,
    intake: 'wide',
    louvres: 4,
    rearGlass: 0,
    diff: 1,
    wheelStyle: 'mesh',
    spoke: 14,
    capR: 0.55
  },
  /* lightweight: short, narrow, simple */
  light: {
    L: 3.95,
    W: 1.78,
    H: 1.16,
    wb: 2.36,
    fo: 0.8,
    nose: 0.5,
    hood: 0.8,
    cowl: 1.32,
    roofF: 1.98,
    roofR: 2.28,
    rearS: 3.26,
    deck: 0.86,
    tail: 0.78,
    hw0: 0.76,
    hwMax: 0.89,
    hwMaxS: 2.8,
    hwTail: 0.8,
    crown: 0.075,
    rf: 0.31,
    rr: 0.325,
    wf: 0.2,
    wr: 0.255,
    rimF: 0.21,
    rimR: 0.22,
    tf: 0.72,
    tr: 0.74,
    head: 'round',
    tail_: 'round',
    wing: 'duck',
    exh: 1,
    exhS: 'center',
    sideIntake: 0.25,
    intake: 'mid',
    rearGlass: 0,
    louvres: 2,
    spoke: 6,
    capR: 0.4
  },
  /* angular classic wedge / 80s-90s supercar: sharp edges, pop-up lamps, boxy cabin */
  retro: {
    L: 4.45,
    W: 1.92,
    H: 1.12,
    wb: 2.5,
    fo: 0.92,
    nose: 0.44,
    hood: 0.76,
    cowl: 1.4,
    roofF: 2.2,
    roofR: 2.52,
    rearS: 3.46,
    deck: 0.94,
    tail: 0.88,
    hw0: 0.85,
    hwMax: 0.96,
    hwMaxS: 3.0,
    hwTail: 0.92,
    crown: 0.03,
    tum: 0.09,
    rf: 0.325,
    rr: 0.35,
    wf: 0.24,
    wr: 0.3,
    rimF: 0.235,
    rimR: 0.25,
    tf: 0.78,
    tr: 0.8,
    head: 'pop',
    tail_: 'wide',
    wing: 'big',
    exh: 2,
    sideIntake: 0.3,
    intake: 'wide',
    louvres: 4,
    rearGlass: 0,
    spoke: 6,
    wheelStyle: 'disc',
    capF: 0.3,
    capR: 0.35
  },
  /* muscle supercar: long, wide, bonnet vent, dual stripes */
  muscle: {
    L: 4.88,
    W: 1.97,
    H: 1.28,
    wb: 2.76,
    fo: 0.98,
    nose: 0.66,
    hood: 0.97,
    cowl: 1.94,
    roofF: 2.64,
    roofR: 3.2,
    rearS: 4.2,
    deck: 1.0,
    tail: 0.96,
    hw0: 0.88,
    hwMax: 0.98,
    hwMaxS: 3.4,
    hwTail: 0.93,
    crown: 0.06,
    tum: 0.07,
    rf: 0.35,
    rr: 0.36,
    wf: 0.29,
    wr: 0.34,
    rimF: 0.25,
    rimR: 0.26,
    tf: 0.82,
    tr: 0.83,
    head: 'oval',
    tail_: 'bar',
    wing: 'duck',
    exh: 2,
    exhS: 'twin',
    duct: 1,
    intake: 'wide',
    stripe: 0.16,
    spoke: 5,
    capR: 0.4
  },
  /* boxy road-and-track coupe (hot hatch of supercars) */
  coupe: {
    L: 4.68,
    W: 1.93,
    H: 1.37,
    wb: 2.78,
    fo: 0.9,
    nose: 0.66,
    hood: 0.92,
    cowl: 1.62,
    roofF: 2.4,
    roofR: 3.2,
    rearS: 4.05,
    deck: 1.02,
    tail: 0.98,
    hw0: 0.86,
    hwMax: 0.96,
    hwMaxS: 3.4,
    hwTail: 0.9,
    crown: 0.07,
    tum: 0.06,
    rf: 0.34,
    rr: 0.35,
    wf: 0.255,
    wr: 0.285,
    rimF: 0.24,
    rimR: 0.25,
    tf: 0.8,
    tr: 0.81,
    head: 'slit',
    tail_: 'round',
    wing: 'gt',
    exh: 4,
    exhS: 'twin',
    intake: 'wide',
    spoke: 7,
    capR: 0.4
  },
  /* open speedster / track car */
  speed: {
    L: 3.85,
    W: 1.75,
    H: 0.98,
    wb: 2.38,
    fo: 0.74,
    nose: 0.46,
    hood: 0.7,
    cowl: 1.2,
    roofF: 1.62,
    roofR: 1.8,
    rearS: 2.7,
    deck: 0.8,
    tail: 0.76,
    hw0: 0.74,
    hwMax: 0.86,
    hwMaxS: 2.7,
    hwTail: 0.78,
    crown: 0.07,
    rf: 0.32,
    rr: 0.335,
    wf: 0.22,
    wr: 0.28,
    rimF: 0.22,
    rimR: 0.23,
    tf: 0.7,
    tr: 0.72,
    head: 'round',
    tail_: 'round',
    wing: 'big',
    exh: 2,
    exhS: 'high',
    intake: 'mid',
    rearGlass: 0,
    mirror: 1,
    spoke: 6,
    capR: 0.35
  }
};
const _C = (arch, over) => Object.assign({}, CARARCH[arch], over || {});
/* paint, rim, caliper colours */
const P = (r, g, b) => [r, g, b];
const CAR_ROSTER = [
  /* 1 rear-engine coupe (reference: everything else is measured against it) */
  {
    id: 'k1',
    name: 'Kestrel S',
    cls: 'Rear-engine coupe',
    paint: P(196, 28, 36),
    rim: P(200, 204, 210),
    caliper: P(205, 28, 28),
    spec: _C('rr'),
    real: {hp: 443, kg: 1530, drive: 'RR', top: 308, t100: 3.7, lat: 1.05, brk: 34}
  },
  {
    id: 'k2',
    name: 'Kestrel Turbo',
    cls: 'Rear-engine coupe, all-wheel drive',
    paint: P(30, 44, 70),
    rim: P(60, 64, 70),
    caliper: P(30, 30, 34),
    spec: _C('rr', {W: 1.9, hwMax: 0.96, wing: 'duck', tf: 0.77, tr: 0.8, rr: 0.35, wr: 0.315}),
    real: {hp: 640, kg: 1640, drive: 'AWD', top: 330, t100: 2.7, lat: 1.12, brk: 33}
  },
  {
    id: 'k3',
    name: 'Kestrel RS',
    cls: 'Track-bred rear-engine coupe',
    paint: P(236, 236, 232),
    rim: P(30, 30, 34),
    caliper: P(240, 190, 30),
    spec: _C('rr', {
      wing: 'big',
      W: 1.89,
      hwMax: 0.96,
      H: 1.28,
      stripe: 0.12,
      duct: 1,
      tf: 0.77,
      tr: 0.8,
      wf: 0.255,
      wr: 0.32,
      louvres: 0,
      diff: 1
    }),
    real: {hp: 520, kg: 1450, drive: 'RR', top: 296, t100: 3.2, lat: 1.28, brk: 32}
  },
  /* Cavallo: Italian red-blooded mid- and front-engined cars */
  {
    id: 'c1',
    name: 'Cavallo Otto',
    cls: 'Mid-engine V8',
    paint: P(210, 16, 24),
    rim: P(190, 194, 200),
    caliper: P(30, 30, 34),
    spec: _C('mid', {head: 'led', tail_: 'wide'}),
    real: {hp: 710, kg: 1435, drive: 'MR', top: 340, t100: 2.9, lat: 1.15, brk: 32}
  },
  {
    id: 'c2',
    name: 'Cavallo Dodici',
    cls: 'Front-engine V12 GT',
    paint: P(24, 60, 110),
    rim: P(36, 38, 44),
    caliper: P(210, 30, 30),
    spec: _C('gt', {L: 4.78, nose: 0.66, hood: 0.9, head: 'led', tail_: 'round', exh: 4}),
    real: {hp: 789, kg: 1630, drive: 'FR', top: 340, t100: 2.9, lat: 1.1, brk: 34}
  },
  {
    id: 'c3',
    name: 'Cavallo Erede',
    cls: 'Hybrid hypercar',
    paint: P(220, 18, 30),
    rim: P(30, 30, 34),
    caliper: P(240, 190, 30),
    spec: _C('hyper', {wing: 'lip', H: 1.12, L: 4.7}),
    real: {hp: 963, kg: 1255, drive: 'MR', top: 350, t100: 2.4, lat: 1.28, brk: 31}
  },
  {
    id: 'c4',
    name: 'Cavallo Quaranta',
    cls: 'Classic turbo supercar',
    paint: P(190, 14, 20),
    rim: P(180, 184, 190),
    caliper: P(30, 30, 34),
    spec: _C('retro', {wing: 'big', head: 'slit', intake: 'wide', W: 1.97}),
    real: {hp: 478, kg: 1250, drive: 'MR', top: 324, t100: 4.1, lat: 1.0, brk: 36}
  },
  /* Toro: sharp-edged wedges */
  {
    id: 't1',
    name: 'Toro Diez',
    cls: 'Mid-engine V10, all-wheel drive',
    paint: P(255, 200, 0),
    rim: P(30, 30, 34),
    caliper: P(255, 200, 0),
    spec: _C('mid', {head: 'slit', tail_: 'slit', tum: 0.07, crown: 0.05, louvres: 2}),
    real: {hp: 640, kg: 1422, drive: 'AWD', top: 325, t100: 2.9, lat: 1.15, brk: 31}
  },
  {
    id: 't2',
    name: 'Toro Doce',
    cls: 'Mid-engine V12, all-wheel drive',
    paint: P(240, 120, 10),
    rim: P(30, 30, 34),
    caliper: P(30, 30, 34),
    spec: _C('mid', {
      L: 4.78,
      W: 2.03,
      H: 1.14,
      wb: 2.7,
      head: 'slit',
      tail_: 'quad',
      exh: 4,
      tum: 0.08,
      crown: 0.05,
      louvres: 4,
      wing: 'lip'
    }),
    real: {hp: 740, kg: 1575, drive: 'AWD', top: 350, t100: 2.9, lat: 1.12, brk: 33}
  },
  {
    id: 't3',
    name: 'Toro Muro',
    cls: 'Classic wedge',
    paint: P(230, 230, 224),
    rim: P(190, 194, 200),
    caliper: P(30, 30, 34),
    spec: _C('retro', {head: 'pop', wing: 'big', L: 4.14, W: 2.0, hwMax: 1.0}),
    real: {hp: 455, kg: 1490, drive: 'MR', top: 295, t100: 4.9, lat: 0.95, brk: 38}
  },
  {
    id: 't4',
    name: 'Toro Sesto',
    cls: 'Hybrid hypercar, all-wheel drive',
    paint: P(40, 150, 90),
    rim: P(30, 30, 34),
    caliper: P(40, 40, 44),
    spec: _C('hyper', {head: 'led', tail_: 'bar', wing: 'lip', W: 2.0}),
    real: {hp: 808, kg: 1595, drive: 'AWD', top: 350, t100: 2.8, lat: 1.2, brk: 32}
  },
  /* Stag: British front-engine grand tourers */
  {
    id: 's1',
    name: 'Stag Vantage',
    cls: 'Front-engine V8 GT',
    paint: P(50, 90, 70),
    rim: P(36, 38, 44),
    caliper: P(205, 160, 40),
    spec: _C('gt', {head: 'oval', tail_: 'bar', exh: 2}),
    real: {hp: 510, kg: 1530, drive: 'FR', top: 314, t100: 3.6, lat: 1.05, brk: 34}
  },
  {
    id: 's2',
    name: 'Stag Zero',
    cls: 'Front-engine V12 hyper GT',
    paint: P(180, 180, 186),
    rim: P(30, 30, 34),
    caliper: P(30, 30, 34),
    spec: _C('gt', {L: 4.8, W: 1.95, H: 1.22, nose: 0.6, hood: 0.84, head: 'slit', tail_: 'wide', exh: 4}),
    real: {hp: 750, kg: 1740, drive: 'FR', top: 355, t100: 3.5, lat: 1.1, brk: 35}
  },
  /* Union: American cars */
  {
    id: 'u1',
    name: 'Union GT',
    cls: 'Mid-engine twin-turbo',
    paint: P(24, 70, 150),
    rim: P(230, 230, 234),
    caliper: P(230, 230, 234),
    spec: _C('mid', {H: 1.12, L: 4.76, W: 1.99, wb: 2.7, head: 'led', tail_: 'quad', exh: 2, stripe: 0.11, wing: 'lip', sideIntake: 0.4}),
    real: {hp: 647, kg: 1385, drive: 'MR', top: 347, t100: 3.0, lat: 1.2, brk: 31}
  },
  {
    id: 'u2',
    name: 'Union Viper',
    cls: 'Front-engine V10 muscle',
    paint: P(20, 20, 24),
    rim: P(190, 194, 200),
    caliper: P(200, 30, 30),
    spec: _C('muscle', {stripe: 0.18, head: 'oval', tail_: 'round', exh: 2, exhS: 'twin', L: 4.5, wb: 2.5, W: 1.92}),
    real: {hp: 645, kg: 1560, drive: 'FR', top: 330, t100: 3.3, lat: 1.1, brk: 35}
  },
  {
    id: 'u3',
    name: 'Union ZR',
    cls: 'Front-engine V8 supercharged',
    paint: P(240, 200, 20),
    rim: P(36, 38, 44),
    caliper: P(30, 30, 34),
    spec: _C('gt', {W: 1.97, hwMax: 0.99, head: 'slit', tail_: 'quad', exh: 4, wing: 'gt', duct: 1, L: 4.7}),
    real: {hp: 755, kg: 1560, drive: 'FR', top: 340, t100: 2.85, lat: 1.12, brk: 33}
  },
  {
    id: 'u4',
    name: 'Union Mid',
    cls: 'Mid-engine V8',
    paint: P(236, 120, 20),
    rim: P(36, 38, 44),
    caliper: P(30, 30, 34),
    spec: _C('mid', {H: 1.2, head: 'slit', tail_: 'slit', wing: 'duck', louvres: 2}),
    real: {hp: 495, kg: 1530, drive: 'MR', top: 312, t100: 3.0, lat: 1.1, brk: 33}
  },
  {
    id: 'u5',
    name: 'Union Hellion',
    cls: 'Drag-strip muscle',
    paint: P(150, 24, 24),
    rim: P(36, 38, 44),
    caliper: P(30, 30, 34),
    spec: _C('muscle', {
      H: 1.34,
      L: 5.0,
      wb: 2.95,
      stripe: 0.2,
      head: 'oval',
      tail_: 'bar',
      duct: 1,
      wing: 'lip',
      tf: 0.82,
      wf: 0.3,
      wr: 0.37
    }),
    real: {hp: 840, kg: 1950, drive: 'FR', top: 270, t100: 2.3, lat: 0.95, brk: 40}
  },
  /* Mac: lightweight British carbon cars */
  {
    id: 'm1',
    name: 'Mac Seven-Twenty',
    cls: 'Mid-engine carbon supercar',
    paint: P(240, 100, 20),
    rim: P(36, 38, 44),
    caliper: P(30, 30, 34),
    spec: _C('mid', {H: 1.14, L: 4.54, W: 1.96, head: 'slit', tail_: 'slit', tum: 0.06, wing: 'lip', sideIntake: 0.42, louvres: 0}),
    real: {hp: 710, kg: 1283, drive: 'MR', top: 341, t100: 2.9, lat: 1.2, brk: 30}
  },
  {
    id: 'm2',
    name: 'Mac P One',
    cls: 'Hybrid hypercar',
    paint: P(250, 250, 252),
    rim: P(30, 30, 34),
    caliper: P(240, 100, 20),
    spec: _C('hyper', {wing: 'big', head: 'slit', tail_: 'slit', W: 2.02}),
    real: {hp: 903, kg: 1395, drive: 'MR', top: 350, t100: 2.8, lat: 1.32, brk: 30}
  },
  {
    id: 'm3',
    name: 'Mac Eff One',
    cls: 'Lightweight V12 road car',
    paint: P(180, 150, 20),
    rim: P(200, 204, 210),
    caliper: P(30, 30, 34),
    spec: _C('mid', {
      L: 4.29,
      W: 1.82,
      H: 1.14,
      wb: 2.72,
      fo: 0.8,
      head: 'round',
      tail_: 'round',
      wing: 'duck',
      exh: 2,
      louvres: 0,
      intake: 'mid',
      sideIntake: 0.2,
      hwMax: 0.9,
      hw0: 0.78,
      cowl: 1.4,
      roofF: 1.95,
      roofR: 2.3
    }),
    real: {hp: 618, kg: 1138, drive: 'MR', top: 386, t100: 3.2, lat: 1.05, brk: 33}
  },
  /* lightweights */
  {
    id: 'l1',
    name: 'Lumen Exa',
    cls: 'Lightweight mid-engine',
    paint: P(250, 200, 10),
    rim: P(30, 30, 34),
    caliper: P(30, 30, 34),
    spec: _C('light', {}),
    real: {hp: 345, kg: 1100, drive: 'MR', top: 274, t100: 3.9, lat: 1.22, brk: 31}
  },
  {
    id: 'l2',
    name: 'Alder Quattro',
    cls: 'Compact carbon sports car',
    paint: P(190, 20, 24),
    rim: P(190, 194, 200),
    caliper: P(30, 30, 34),
    spec: _C('light', {L: 3.99, W: 1.87, head: 'led', tail_: 'round', wing: 'lip', tf: 0.76, tr: 0.78}),
    real: {hp: 237, kg: 895, drive: 'MR', top: 258, t100: 4.5, lat: 1.1, brk: 33}
  },
  {
    id: 'l3',
    name: 'Sprite Zero',
    cls: 'Open track car',
    paint: P(255, 110, 10),
    rim: P(30, 30, 34),
    caliper: P(30, 30, 34),
    spec: _C('speed'),
    real: {hp: 350, kg: 600, drive: 'MR', top: 260, t100: 2.7, lat: 1.5, brk: 24}
  },
  /* Japan */
  {
    id: 'j1',
    name: 'Godzilla R',
    cls: 'Twin-turbo, all-wheel drive coupe',
    paint: P(176, 180, 186),
    rim: P(30, 30, 34),
    caliper: P(205, 28, 28),
    spec: _C('coupe', {head: 'slit', tail_: 'round', wing: 'gt', exh: 4}),
    real: {hp: 565, kg: 1740, drive: 'AWD', top: 315, t100: 2.9, lat: 1.15, brk: 33}
  },
  {
    id: 'j2',
    name: 'Nova X',
    cls: 'Hybrid mid-engine, all-wheel drive',
    paint: P(20, 60, 160),
    rim: P(30, 30, 34),
    caliper: P(205, 28, 28),
    spec: _C('mid', {L: 4.5, W: 1.94, H: 1.2, wb: 2.63, head: 'led', tail_: 'bar', wing: 'lip', sideIntake: 0.34, louvres: 0}),
    real: {hp: 573, kg: 1725, drive: 'AWD', top: 307, t100: 2.9, lat: 1.1, brk: 33}
  },
  {
    id: 'j3',
    name: 'Lyra F',
    cls: 'High-revving front-engine V10',
    paint: P(236, 236, 232),
    rim: P(190, 194, 200),
    caliper: P(30, 30, 34),
    spec: _C('gt', {
      L: 4.56,
      W: 1.9,
      H: 1.25,
      wb: 2.6,
      cowl: 1.8,
      roofF: 2.3,
      roofR: 2.95,
      rearS: 3.9,
      head: 'led',
      tail_: 'round',
      exh: 3,
      exhS: 'center',
      wing: 'duck'
    }),
    real: {hp: 553, kg: 1480, drive: 'FR', top: 325, t100: 3.6, lat: 1.1, brk: 34}
  },
  /* hypercars */
  {
    id: 'h1',
    name: 'Zonda H',
    cls: 'Mid-engine V12 hypercar',
    paint: P(170, 174, 180),
    rim: P(200, 204, 210),
    caliper: P(30, 30, 34),
    spec: _C('hyper', {head: 'round', tail_: 'quad', exh: 4, exhS: 'center', wing: 'lip', tum: 0.06, wheelStyle: 'spoke', spoke: 5}),
    real: {hp: 730, kg: 1350, drive: 'MR', top: 370, t100: 3.3, lat: 1.3, brk: 31}
  },
  {
    id: 'h2',
    name: 'Veyra',
    cls: 'Quad-turbo all-wheel-drive hypercar',
    paint: P(20, 24, 36),
    rim: P(200, 204, 210),
    caliper: P(240, 100, 20),
    spec: _C('gt', {
      W: 2.0,
      H: 1.2,
      L: 4.55,
      wb: 2.7,
      cowl: 1.8,
      roofF: 2.3,
      roofR: 2.9,
      rearS: 3.8,
      hwMax: 1.0,
      head: 'led',
      tail_: 'wide',
      exh: 2,
      wing: 'lip',
      stripe: 0.05
    }),
    real: {hp: 1500, kg: 1995, drive: 'AWD', top: 420, t100: 2.4, lat: 1.1, brk: 35}
  },
  {
    id: 'h3',
    name: 'Agate',
    cls: 'Twin-turbo mid-engine hypercar',
    paint: P(240, 240, 236),
    rim: P(30, 30, 34),
    caliper: P(30, 30, 34),
    spec: _C('hyper', {head: 'slit', tail_: 'slit', wing: 'big', exh: 4, H: 1.12}),
    real: {hp: 1360, kg: 1400, drive: 'MR', top: 440, t100: 2.8, lat: 1.3, brk: 30}
  }
];
/* what makes each car look like the kind of car it is (on top of its proportions): grilles, running lights, vents, scoops, buttresses, fins, trim, the interior colour */
const CAR_EXTRA = {
  k1: {drl: 1, grille: 'none', int: [58, 40, 32]},
  k2: {drl: 1, grille: 'slit', int: [24, 26, 34]},
  k3: {drl: 1, canards: 1, scoop: 1, grille: 'slit', int: [20, 20, 22]},
  c1: {drl: 1, buttress: 1, gills: 2, grille: 'slit', int: [70, 50, 40]},
  c2: {gills: 3, scoop: 1, grille: 'slit', int: [60, 44, 36]},
  c3: {drl: 1, buttress: 1, canards: 1, gills: 2, int: [22, 22, 26]},
  c4: {grille: 'none', gills: 0, int: [60, 60, 64]},
  t1: {drl: 1, grille: 'slit', gills: 1, int: [24, 24, 28]},
  t2: {drl: 1, canards: 1, gills: 2, grille: 'slit', int: [24, 24, 28]},
  t3: {scoop: 1, grille: 'none', int: [70, 60, 50]},
  t4: {drl: 1, buttress: 1, grille: 'slit', int: [22, 22, 24]},
  s1: {grille: 'wide', gills: 2, chromeTrim: 1, int: [84, 60, 44]},
  s2: {grille: 'wide', gills: 3, chromeTrim: 1, drl: 1, int: [76, 54, 40]},
  u1: {buttress: 1, drl: 1, canards: 1, grille: 'slit', int: [22, 22, 26]},
  u2: {scoop: 1, gills: 2, grille: 'wide', int: [28, 28, 30]},
  u3: {scoop: 1, gills: 2, grille: 'wide', canards: 1, int: [30, 30, 32]},
  u4: {gills: 2, drl: 1, grille: 'slit', int: [40, 34, 30]},
  u5: {scoop: 1, grille: 'wide', int: [30, 30, 32]},
  m1: {drl: 1, canards: 1, grille: 'slit', int: [28, 28, 32]},
  m2: {canards: 1, buttress: 1, drl: 1, gills: 2, int: [22, 22, 24]},
  m3: {seat: 'centre', grille: 'slit', int: [60, 52, 40]},
  l1: {gills: 1, grille: 'slit', int: [40, 40, 44]},
  l2: {drl: 1, grille: 'slit', int: [34, 28, 26]},
  l3: {canards: 1, int: [26, 26, 28]},
  j1: {scoop: 1, grille: 'wide', shark: 1, int: [26, 26, 30]},
  j2: {drl: 1, grille: 'slit', gills: 1, int: [30, 30, 34]},
  j3: {grille: 'wide', gills: 2, int: [44, 34, 28]},
  h1: {canards: 1, gills: 2, chromeTrim: 1, int: [84, 62, 44]},
  h2: {grille: 'horseshoe', chromeTrim: 1, shark: 1, gills: 1, int: [34, 28, 24]},
  h3: {drl: 1, canards: 1, buttress: 1, int: [22, 22, 24]}
};
/* BATCH 4: A FACE AND A TAIL OF ITS OWN FOR EVERY CAR. No two cars share the pair (head lamps, tail lamps), and each has its own nose and tail SHAPE and its own amount of crease:
   h head lamps (round, oval, slit, led, pop, twin, blade, tri, box), t tail lamps (bar, round, quad, slit, wide, ring, vert, dots, slim, slash, block),
   n = [noseP, capF, noseDrop]: how the nose closes in plan (1.3 a pointed wedge ... 8 a blunt brick), how far back the closing starts, how thin the tip is; r = the same three for the tail (a big tailP with a short cap is a
   cut-off Kamm tail), q the shoulder (4.5 soft and round ... 11 a box section), k how hard the creases are shaded (0-1), c the depth of the character line on the flank, sp a spine down the bonnet (m),
   f the paint finish (0 solid, 1 metallic, 2 pearl, 3 matte) and p2 the second colour of a pearl. */
const CAR_STYLE = {
  k1: {h: 'round', t: 'slim', n: [2.8, 0.42, 0.3], r: [2.6, 0.7, 0.3], q: 4.6, k: 0.5, c: 0.6, f: 0},
  k2: {h: 'oval', t: 'bar', n: [3.0, 0.4, 0.34], r: [2.8, 0.66, 0.32], q: 4.8, k: 0.55, c: 0.8, f: 1},
  k3: {h: 'twin', t: 'dots', n: [2.6, 0.45, 0.28], r: [3.2, 0.55, 0.4], q: 5, k: 0.6, c: 1, f: 0},
  c1: {h: 'blade', t: 'ring', n: [2.0, 0.55, 0.22], r: [4, 0.4, 0.4], q: 5.5, k: 0.75, c: 1.4, f: 0},
  c2: {h: 'led', t: 'round', n: [2.4, 0.6, 0.28], r: [3, 0.5, 0.32], q: 5, k: 0.6, c: 1, f: 1},
  c3: {h: 'slit', t: 'wide', n: [1.7, 0.7, 0.18], r: [5, 0.35, 0.45], q: 6, k: 0.9, c: 1.8, sp: 0.025, f: 2, p2: [255, 120, 40]},
  c4: {h: 'box', t: 'quad', n: [4.5, 0.5, 0.45], r: [9, 0.22, 0.7], q: 9, k: 1, c: 2.2, f: 0},
  t1: {h: 'tri', t: 'slash', n: [1.5, 0.7, 0.2], r: [6, 0.3, 0.5], q: 8, k: 1, c: 2.4, sp: 0.03, f: 2, p2: [255, 140, 10]},
  t2: {h: 'blade', t: 'vert', n: [1.4, 0.8, 0.15], r: [7, 0.28, 0.55], q: 9, k: 1, c: 2.6, sp: 0.04, f: 2, p2: [255, 50, 90]},
  t3: {h: 'pop', t: 'block', n: [1.25, 0.9, 0.12], r: [10, 0.18, 0.8], q: 11, k: 1, c: 2.8, f: 0},
  t4: {h: 'tri', t: 'slim', n: [2.6, 0.5, 0.3], r: [8, 0.24, 0.7], q: 7.5, k: 1, c: 2.2, sp: 0.03, f: 1},
  s1: {h: 'oval', t: 'slit', n: [3.4, 0.4, 0.4], r: [2.6, 0.6, 0.3], q: 4.4, k: 0.45, c: 0.7, f: 1},
  s2: {h: 'led', t: 'vert', n: [2.8, 0.5, 0.3], r: [3.6, 0.45, 0.36], q: 5, k: 0.6, c: 1.2, f: 1},
  u1: {h: 'oval', t: 'ring', n: [2.2, 0.55, 0.22], r: [8, 0.22, 0.7], q: 6, k: 0.8, c: 1.6, f: 1},
  u2: {h: 'slit', t: 'round', n: [3, 0.5, 0.35], r: [4, 0.4, 0.4], q: 5, k: 0.6, c: 1, sp: 0.02, f: 1},
  u3: {h: 'tri', t: 'quad', n: [2, 0.6, 0.24], r: [6, 0.3, 0.55], q: 7, k: 0.9, c: 2, sp: 0.035, f: 0},
  u4: {h: 'blade', t: 'block', n: [1.8, 0.6, 0.22], r: [6, 0.3, 0.5], q: 7, k: 0.9, c: 1.9, f: 2, p2: [255, 210, 60]},
  u5: {h: 'twin', t: 'wide', n: [8, 0.22, 0.75], r: [8, 0.22, 0.75], q: 7.5, k: 0.85, c: 1.5, f: 3},
  m1: {h: 'oval', t: 'slim', n: [2.1, 0.6, 0.2], r: [3.2, 0.5, 0.3], q: 5, k: 0.65, c: 1.2, f: 0},
  m2: {h: 'slit', t: 'dots', n: [1.9, 0.65, 0.18], r: [3, 0.55, 0.25], q: 5.5, k: 0.8, c: 1.6, f: 2, p2: [140, 190, 255]},
  m3: {h: 'twin', t: 'round', n: [2.6, 0.5, 0.3], r: [3.6, 0.4, 0.36], q: 4.8, k: 0.5, c: 0.8, f: 1},
  l1: {h: 'round', t: 'quad', n: [2.4, 0.45, 0.3], r: [5, 0.3, 0.5], q: 5.5, k: 0.7, c: 1.3, f: 0},
  l2: {h: 'led', t: 'ring', n: [3, 0.4, 0.35], r: [3, 0.45, 0.32], q: 4.6, k: 0.5, c: 0.9, f: 1},
  l3: {h: 'round', t: 'dots', n: [1.8, 0.5, 0.24], r: [4, 0.35, 0.4], q: 6, k: 0.8, c: 1.5, f: 3},
  j1: {h: 'box', t: 'ring', n: [5.5, 0.3, 0.6], r: [8, 0.24, 0.75], q: 8.5, k: 1, c: 2, f: 1},
  j2: {h: 'tri', t: 'bar', n: [2, 0.6, 0.24], r: [5, 0.32, 0.45], q: 6.5, k: 0.9, c: 1.8, f: 2, p2: [120, 40, 200]},
  j3: {h: 'blade', t: 'slash', n: [2.3, 0.55, 0.26], r: [6, 0.3, 0.6], q: 6, k: 0.85, c: 1.7, sp: 0.02, f: 2, p2: [255, 190, 215]},
  h1: {h: 'twin', t: 'quad', n: [2.2, 0.6, 0.2], r: [3, 0.5, 0.3], q: 5, k: 0.6, c: 1.1, f: 1},
  h2: {h: 'box', t: 'wide', n: [3.6, 0.4, 0.4], r: [2.8, 0.55, 0.32], q: 4.6, k: 0.5, c: 0.8, f: 1},
  h3: {h: 'led', t: 'slit', n: [2, 0.6, 0.2], r: [4.5, 0.35, 0.42], q: 5.5, k: 0.75, c: 1.4, f: 3}
};
/* ===== (batch 53) THE MARQUES: Ferrari-, Lamborghini-, Porsche-, BMW- and Bugatti-like cars each get their own silhouette, and a BMW-like family and a Bugatti-like fastest car are added =====
   Made-up names, real kinds: every car is modelled on a real one (`like`) and shaped by what makes that make recognisable from behind and from the side:
   PORSCHE (Kestrel): round lamps, one long fastback, a full-width tail bar; FERRARI (Cavallo): round quad tail lamps, flying buttresses, side gills, a long low rear deck;
   LAMBORGHINI (Toro): cab-forward wedge, flat roof, hexagonal / Y-shaped lamps, sharp creases; BMW (Baron): notchback coupe, twin round lamps, two kidney grilles, L tail lamps;
   MUSCLE (Union): long bonnet with a scoop, short deck, stripes, big round tail lamps; BUGATTI (Veyra): huge, wide, horseshoe grille, two-tone body, the C line, one blade tail lamp, 490 km/h. */
CAR_ROSTER.push(
  {
    id: 'b1',
    name: 'Baron M-Four',
    cls: 'Notchback sports coupe',
    like: 'BMW M4',
    paint: P(36, 92, 196),
    rim: P(30, 30, 34),
    caliper: P(30, 30, 34),
    spec: _C('coupe', {
      L: 4.79,
      W: 1.89,
      H: 1.39,
      wb: 2.86,
      fo: 0.9,
      nose: 0.64,
      hood: 0.9,
      cowl: 1.62,
      roofF: 2.38,
      roofR: 2.98,
      rearS: 3.5,
      deck: 1.02,
      tail: 0.98,
      head: 'twin',
      tail_: 'wide',
      wing: 'lip',
      exh: 4,
      exhS: 'twin',
      grille: 'kidney',
      glassRoof: 0,
      rf: 0.34,
      rr: 0.35,
      wf: 0.255,
      wr: 0.29
    }),
    real: {hp: 503, kg: 1725, drive: 'RWD', top: 290, t100: 3.8, lat: 1.05, brk: 34}
  },
  {
    id: 'b2',
    name: 'Baron Eight',
    cls: 'Hybrid mid-engine sports car',
    like: 'BMW i8',
    paint: P(236, 238, 240),
    rim: P(30, 30, 34),
    caliper: P(36, 92, 196),
    spec: _C('mid', {
      L: 4.69,
      W: 1.94,
      H: 1.3,
      wb: 2.8,
      head: 'blade',
      tail_: 'vert',
      wing: 'none',
      exh: 2,
      exhS: 'center',
      sideIntake: 0.5,
      louvres: 0,
      grille: 'kidney',
      stripe: 0.0,
      glassRoof: 1,
      tum: 0.1
    }),
    real: {hp: 369, kg: 1490, drive: 'AWD', top: 250, t100: 4.4, lat: 1.05, brk: 34}
  },
  {
    id: 'b3',
    name: 'Baron M-Eight',
    cls: 'Grand coupe, all-wheel drive',
    like: 'BMW M8 Competition',
    paint: P(58, 62, 70),
    rim: P(30, 30, 34),
    caliper: P(36, 92, 196),
    spec: _C('gt', {
      L: 4.87,
      W: 1.91,
      H: 1.36,
      wb: 2.83,
      nose: 0.66,
      hood: 0.92,
      cowl: 1.9,
      roofF: 2.62,
      roofR: 3.12,
      rearS: 3.95,
      deck: 1.02,
      head: 'twin',
      tail_: 'wide',
      wing: 'lip',
      exh: 4,
      exhS: 'twin',
      grille: 'kidney'
    }),
    real: {hp: 617, kg: 1950, drive: 'AWD', top: 305, t100: 3.2, lat: 1.02, brk: 36}
  }
);
Object.assign(CAR_EXTRA, {
  b1: {drl: 1, gills: 1, chromeTrim: 0, int: [24, 24, 28]},
  b2: {drl: 1, sideIntake: 0.5, int: [40, 40, 44]},
  b3: {drl: 1, gills: 1, chromeTrim: 1, int: [60, 44, 36]}
});
Object.assign(CAR_STYLE, {
  b1: {h: 'twin', t: 'wide', n: [4.2, 0.34, 0.5], r: [6, 0.3, 0.55], q: 7, k: 0.8, c: 1.4, f: 1},
  b2: {h: 'blade', t: 'vert', n: [2.2, 0.55, 0.26], r: [5, 0.3, 0.5], q: 6, k: 0.9, c: 1.8, f: 2, p2: [120, 170, 255]},
  b3: {h: 'twin', t: 'wide', n: [4, 0.36, 0.45], r: [5.5, 0.3, 0.5], q: 6.5, k: 0.7, c: 1.2, f: 1}
});
/* the marque pass: per-car silhouette changes on top of the arch (Object.assign into the spec) */
const MARQUE = {
  k1: {wing: 'duck', fo: 0.9, roofR: 2.6, rearS: 4.0},
  k2: {sideIntake: 0.5},
  c1: {cowl: 1.6, roofF: 2.36, roofR: 2.7, rearS: 3.62, hood: 0.84, tail: 0.9, crown: 0.1},
  c2: {cowl: 2.0, roofF: 2.76, roofR: 3.16, rearS: 4.05, hood: 0.92, sideIntake: 0},
  c3: {cowl: 1.55, roofF: 2.34, roofR: 2.62, rearS: 3.5},
  c4: {louvres: 3, rearS: 3.3, roofR: 2.45},
  t1: {cowl: 1.34, roofF: 2.05, roofR: 2.42, rearS: 3.28, nose: 0.4, hood: 0.74, crown: 0.03, tum: 0.04},
  t2: {cowl: 1.42, roofF: 2.12, roofR: 2.48, rearS: 3.4, nose: 0.4, hood: 0.72, crown: 0.03, tum: 0.04},
  t4: {cowl: 1.5, roofF: 2.2, roofR: 2.52, rearS: 3.5, nose: 0.42},
  u2: {cowl: 1.88, roofF: 2.5, roofR: 3.0, rearS: 3.8, hood: 1.0, deck: 0.9, scoop: 1},
  u3: {cowl: 1.96, roofF: 2.6, roofR: 3.1, rearS: 4.0},
  u5: {scoop: 1, cowl: 2.1, roofF: 2.8, roofR: 3.3, rearS: 4.3},
  u4: {cowl: 1.45, roofF: 2.2, roofR: 2.55, rearS: 3.5},
  u1: {cowl: 1.5, roofF: 2.2, roofR: 2.55, rearS: 3.5},
  m1: {cowl: 1.5, roofF: 2.25, roofR: 2.6, rearS: 3.5, glassRoof: 1},
  m2: {cowl: 1.45, roofF: 2.2, roofR: 2.5, rearS: 3.4, canards: 1},
  l2: {wing: 'none', rearS: 3.4},
  j1: {cowl: 1.7, roofF: 2.5, roofR: 3.15, rearS: 4.0, hood: 0.9},
  j2: {cowl: 1.46, roofF: 2.2, roofR: 2.55, rearS: 3.5},
  h1: {wing: 'none', roofF: 2.4, roofR: 2.7},
  h3: {cowl: 1.55, roofF: 2.3, roofR: 2.55, rearS: 3.6},
  /* the Bugatti-like car: the widest, tallest and heaviest of the hypercars, two-tone, a horseshoe grille, one blade tail lamp */
  h2: {
    L: 4.54,
    W: 2.04,
    H: 1.21,
    wb: 2.71,
    fo: 0.88,
    nose: 0.7,
    hood: 0.98,
    cowl: 1.78,
    roofF: 2.38,
    roofR: 3.0,
    rearS: 3.78,
    deck: 1.0,
    tail: 0.92,
    hwMax: 1.02,
    hwMaxS: 2.9,
    hwTail: 0.96,
    rf: 0.365,
    rr: 0.385,
    wf: 0.285,
    wr: 0.34,
    rimF: 0.27,
    rimR: 0.285,
    head: 'box',
    tail_: 'slit',
    wing: 'none',
    exh: 1,
    exhS: 'center',
    stripe: 0,
    grille: 'horseshoe',
    chromeTrim: 1,
    cline: 1,
    rearDark: 2.95,
    noSkirt: 1,
    spoke: 6,
    tum: 0.05,
    crown: 0.14,
    spine: 0.03,
    nose: 0.6,
    hood: 0.86,
    deck: 0.98,
    tail: 0.8,
    tailP: 1.9,
    capR: 0.85,
    tailDrop: 0.42,
    noseP: 2.1,
    capF: 0.62,
    noseDrop: 0.34,
    sq: 3.6,
    hard: 0.2,
    crease: 0.25,
    shark: 0,
    gills: 0,
    splitter: 0,
    diff: 0,
    hwMax: 1.04,
    hwMaxS: 3.0,
    hwTail: 0.9,
    hw0: 0.78,
    flare: 0.06,
    flareR: 0.1,
    crest: 0.05,
    crestR: 0.075,
    tuck: 0.06,
    gw: 0.66,
    gt: 0.5
  }
}; /* (batch 53) curvier: round shoulders, swollen hips, a soft rounded nose and tail, a domed cabin, almost no hard creases */
for (const d of CAR_ROSTER) {
  const m = MARQUE[d.id];
  if (m) Object.assign(d.spec, m);
}
{
  const h2 = CAR_ROSTER.find(d => d.id == 'h2');
  if (h2) {
    h2._late = MARQUE.h2;
    h2.cls = 'Quad-turbo W16 hypercar, all-wheel drive';
    h2.like = 'Bugatti Chiron Super Sport';
    h2.paint = P(24, 48, 120);
    h2.real = {hp: 1578, kg: 1995, drive: 'AWD', top: 490, t100: 2.4, lat: 1.15, brk: 31};
  }
}
for (const d of CAR_ROSTER) {
  const e = CAR_EXTRA[d.id] || {};
  Object.assign(d.spec, e);
  if (e.int) d.interior = e.int;
  delete d.spec.int;
  d.spec._name = d.name;
  const y = CAR_STYLE[d.id];
  if (y) {
    Object.assign(d.spec, {
      head: y.h,
      tail_: y.t,
      noseP: y.n[0],
      capF: y.n[1],
      noseDrop: y.n[2],
      tailP: y.r[0],
      capR: y.r[1],
      tailDrop: y.r[2],
      sq: y.q,
      hard: y.k,
      crease: y.c,
      spine: y.sp || 0
    });
    d.fin = y.f | 0;
    if (y.p2) d.paint2 = y.p2;
  }
}
for (const d of CAR_ROSTER)
  if (d._late) Object.assign(d.spec, d._late); /* (batch 53) the Bugatti-like car keeps its own lamps, nose and tail over the style table */
/* ---------------- handling from the real figures ---------------- */
/* Everything is measured against the first car, so it keeps exactly the old numbers. Top speed, acceleration, grip, braking and agility come from the figures; the drive layout changes how the tail behaves:
   all-wheel drive grips more and slides less, front-engine rear-drive cars light up the rear tyres under power (the more power for the weight, the more), mid-engine cars turn in sharply and let go suddenly. */
const HND0 = Object.assign({}, HND, {
  vmax: 80,
  vmaxG: 62,
  powerOS: 0,
  mass: 1530,
  rollK: 1,
  betaFast: HND.betaFast * 1.45,
  betaSlow: HND.betaSlow * 1.1,
  gripDrift: HND.gripDrift * 0.8,
  driftFric: HND.driftFric * 0.85,
  respondDrift: HND.respondDrift * 0.62,
  driftRelease: HND.driftRelease * 0.7
}); /* (batch 53) drifts slide out further (a bigger angle at speed, less grip in the slide) and settle back more smoothly (a softer yaw response, a gentler release) */
const CAR_REF = {hp: 443, kg: 1530, top: 308, t100: 3.7, lat: 1.05, brk: 34, wb: 2.45};
function carHandling(def) {
  const r = def.real,
    B = HND0,
    S = def.spec,
    wb = S.wb || 2.45;
  Object.assign(HND, B);
  const comp = x => 1 + (x - 1) * 0.75,
    vm = r.top / (CAR_REF.top * 0.9 * (0.997 - 0.000286 * r.top)),
    /* (batch 53) TRUE TOP SPEED: every car reaches the top speed of the car it is modelled on (it was compressed: the 490 km/h car did 330); the drag leaves about 90 % of vmax, hence the .9 */ ac =
      Math.pow(CAR_REF.t100 / r.t100, 0.8),
    gr = Math.pow(r.lat / CAR_REF.lat, 0.9),
    br = Math.pow(CAR_REF.brk / r.brk, 0.9),
    ag = Math.pow(CAR_REF.kg / r.kg, 0.35) * Math.pow(CAR_REF.wb / wb, 0.5);
  HND.vmax = B.vmax * vm;
  HND.vmaxG = B.vmaxG * Math.sqrt(vm);
  HND.accel = B.accel * ac;
  HND.accelLow = B.accelLow * Math.pow(ac, 0.8);
  HND.aBase = B.aBase * gr;
  HND.aAero = B.aAero * _cl(1 + (r.lat - CAR_REF.lat) * 2.2, 0.7, 2);
  HND.grip = B.grip * Math.sqrt(gr);
  HND.brake = B.brake * br;
  HND.omLow = B.omLow * Math.pow(ag, 0.7);
  HND.respond = B.respond * Math.pow(ag, 0.5);
  HND.respondDrift = B.respondDrift * Math.pow(ag, 0.5);
  HND.mass = r.kg;
  const hpkg = r.hp / r.kg,
    ref = CAR_REF.hp / CAR_REF.kg;
  if (r.drive == 'AWD') {
    HND.aBase *= 1.03;
    HND.betaFast = B.betaFast * 0.85;
    HND.betaSlow = B.betaSlow * 0.9;
    HND.gripDrift = B.gripDrift * 1.2;
    HND.driftFric = B.driftFric * 1.08;
    HND.powerOS = 0;
  } else if (r.drive == 'FR' || r.drive == 'RWD') {
    HND.betaFast = B.betaFast * 0.95;
    HND.powerOS = _cl((hpkg - ref) * 1.0, 0, 0.22);
  } else if (r.drive == 'MR') {
    HND.betaFast = B.betaFast * 1.08;
    HND.gripDrift = B.gripDrift * 0.92;
    HND.omLow = HND.omLow * 1.04;
    HND.powerOS = _cl((hpkg - ref) * 0.6, 0, 0.15);
  } else if (r.drive == 'FF' || r.drive == 'FWD') {
    HND.betaFast = B.betaFast * 0.78;
    HND.betaSlow = B.betaSlow * 0.9;
    HND.gripDrift = B.gripDrift * 1.15;
    HND.driftFric = B.driftFric * 1.05;
    HND.powerOS = 0;
    HND.respondDrift = B.respondDrift * 0.9;
  } /* (batch 52) front-wheel drive: it understeers and straightens up, the tail does not step out on power */
  /* (batch 52) the body leans and pitches by how tall and heavy the car is: a supercar sits flat, an SUV rolls and dives (it was one number for every car) */
  HND.rollK = _cl(Math.pow((S.H || 1.3) / 1.3, 1.3) * Math.pow(r.kg / 1500, 0.3), 0.55, 1.9);
  upgApply(def); /* (batch 20: the car's upgrades) */
  return HND;
}
/* make car number i the car: body and handling */
function carSelect(i) {
  i = _cl(i | 0, 0, CAR_ROSTER.length - 1);
  CARSEL.cur = i;
  const def = CAR_ROSTER[i];
  carHandling(def);
  if (G.gl) {
    carInstall(def, carPaintOf(i));
    CARM.idx = i;
  }
  TR.P.hl = def.spec.L / 2 - 0.05;
  TR.P.hw = def.spec.W / 2;
  TR.P.m = def.real.kg;
  TR.P.I = (def.real.kg * (TR.P.hl * TR.P.hl + TR.P.hw * TR.P.hw)) / 3;
  return def;
}
