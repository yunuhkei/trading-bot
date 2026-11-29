'use strict';
/* ===== renderer: uploads the static world once, then each frame = sky/terrain clipmap/roads/props/car/effects/water ===== */
const R = {
  lv: 6,
  N: 64,
  tex: {},
  terVB: null,
  terIB: null,
  terRing: null,
  ringN: 0,
  fullN: 0,
  skyB: null,
  watB: null,
  roads: [],
  props: [],
  car: null,
  fx: null,
  fxIx: null,
  fw: new Float32Array(3),
  rt: new Float32Array(3),
  up: new Float32Array(3),
  VP: new Float32Array(16),
  V: new Float32Array(16),
  Pm: new Float32Array(16),
  PL: new Float32Array(24),
  M: new Float32Array(16),
  M2: new Float32Array(16),
  time: 0,
  tris: 0,
  draws: 0,
  scale: 1,
  w: 1,
  h: 1,
  fov: 1.05,
  env: null
};
/* the weather and time of day. Every look is a set of numbers: where the sun is and how strong, the sky colours, how thick the haze is, the grade of the picture (saturation, warm/cool split, contrast, exposure),
   the clouds (lit and shaded colour, how much sky they cover), how wet the road is and how many windows are lit. ENV holds the current ones; envApply copies a preset in. */
const ENVP = {
  /* a clear afternoon (batch 46: the sun lower and warmer, so shadows are long and the light has a colour): warm sun, blue sky with scattered cloud, clean air, dry road, hard shadows */
  day: {
    label: 'DAY',
    sun: [-0.66, 0.44, -0.6],
    sunC: [3.0, 2.45, 1.75],
    ambT: [0.44, 0.52, 0.72],
    ambB: [0.24, 0.19, 0.13],
    hor: [0.6, 0.7, 0.94],
    zen: [0.09, 0.25, 0.64],
    fog: 1 / 3400,
    fogY: 0.0008,
    fogSun: 0.9,
    gr: [1.2, 0.8, 0.4, 0.92],
    clA: [1.2, 1.2, 1.2],
    clB: [0.5, 0.58, 0.74],
    sk: [0.42, 0.72, 0.04, 0],
    sd: [1, 1.3, 0.4, 0.28],
    wet: 0,
    night: 0,
    shadow: 0.85
  },
  /* the showroom (the car menu): a dark void, big soft light boxes overhead and at the sides that show as long highlights in the paint, a glossy floor */
  studio: {
    label: 'STUDIO',
    sun: [0.38, 0.78, 0.5],
    sunC: [1.5, 1.48, 1.46],
    ambT: [0.42, 0.46, 0.58],
    ambB: [0.08, 0.08, 0.1],
    hor: [0.03, 0.034, 0.05],
    zen: [0.01, 0.012, 0.022],
    fog: 1 / 13,
    fogY: 0.0,
    fogSun: 0,
    gr: [1.12, 0.4, 0.4, 0.95],
    clA: [0.2, 0.2, 0.2],
    clB: [0.1, 0.1, 0.1],
    sk: [2, 3, 0, 0],
    sd: [0, 0, 0.5, 0],
    wet: 0.95,
    night: 0,
    shadow: 0.7,
    stu: 1
  },
  /* inside a garage (batch 19): warm even light from the ceiling, no sky, a little haze */
  garage: {
    label: 'GARAGE',
    sun: [0.25, 0.9, 0.35],
    sunC: [1.25, 1.2, 1.1],
    ambT: [0.6, 0.6, 0.64],
    ambB: [0.24, 0.23, 0.22],
    hor: [0.06, 0.06, 0.07],
    zen: [0.03, 0.03, 0.035],
    fog: 1 / 160,
    fogY: 0,
    fogSun: 0,
    gr: [1.12, 0.4, 0.4, 0.95],
    clA: [0.2, 0.2, 0.2],
    clB: [0.1, 0.1, 0.1],
    sk: [2, 3, 0, 0],
    sd: [0, 0, 0.5, 0],
    wet: 0.35,
    night: 0,
    shadow: 0.55,
    stu: 1
  },
  /* a gloomy, overcast day: the sun is a pale patch behind cloud, the light comes from the whole sky, the horizon is thick grey haze, the road is wet */
  overcast: {
    label: 'OVERCAST',
    sun: [-0.42, 0.66, -0.62],
    sunC: [0.82, 0.84, 0.88],
    ambT: [0.5, 0.55, 0.64],
    ambB: [0.19, 0.19, 0.2],
    hor: [0.46, 0.5, 0.55],
    zen: [0.2, 0.24, 0.31],
    fog: 1 / 1700,
    fogY: 0.001,
    fogSun: 0.12,
    gr: [0.72, 1, 0.3, 1],
    clA: [0.6, 0.63, 0.68],
    clB: [0.27, 0.29, 0.34],
    sk: [0.34, 0.72, 0.12, 0.62],
    sd: [1, 0, 0.5, 0.55],
    wet: 0.85,
    night: 0.27,
    shadow: 0.5
  },
  /* golden hour: the sun low and orange, long shadows, a glowing haze, a wet road that mirrors it */
  /* (batch 42) night: a faint blue moon for the only directional light, a violet horizon glow, stars, lit windows, and everything that glows (street lamps, head lights, tail lights, neon) at full strength on a wet road */
  night: {
    label: 'NIGHT',
    sun: [0.35, 0.5, -0.8],
    sunC: [0.2, 0.26, 0.44],
    ambT: [0.05, 0.065, 0.13],
    ambB: [0.022, 0.024, 0.04],
    hor: [0.09, 0.1, 0.2],
    zen: [0.004, 0.007, 0.02],
    fog: 1 / 2100,
    fogY: 0.001,
    fogSun: 0,
    gr: [1.15, 0.9, 0.45, 1.4],
    clA: [0.05, 0.06, 0.1],
    clB: [0.022, 0.026, 0.05],
    sk: [0.5, 0.82, 0, 0.1],
    sd: [0, 16, 0.4, 0],
    wet: 0.8,
    night: 0.92,
    shadow: 0.18,
    stu: 2
  },
  sunset: {
    label: 'SUNSET',
    sun: [-0.8, 0.16, -0.58],
    sunC: [3.4, 1.75, 0.72],
    ambT: [0.34, 0.3, 0.44],
    ambB: [0.15, 0.1, 0.08],
    hor: [1.0, 0.6, 0.34],
    zen: [0.16, 0.19, 0.42],
    fog: 1 / 2400,
    fogY: 0.0009,
    fogSun: 1.0,
    gr: [1.1, 1.4, 0.34, 1],
    clA: [1.25, 0.72, 0.42],
    clB: [0.34, 0.27, 0.4],
    sk: [0.46, 0.76, 0, 0.18],
    sd: [1.3, 1.6, 0.45, 0.5],
    wet: 0.5,
    night: 0.45,
    shadow: 0.9
  }
};
const ENV = {
  sun: new Float32Array(3),
  sunC: new Float32Array(3),
  ambT: new Float32Array(3),
  ambB: new Float32Array(3),
  hor: new Float32Array(3),
  zen: new Float32Array(3),
  clA: new Float32Array(3),
  clB: new Float32Array(3),
  gr: new Float32Array(4),
  sk: new Float32Array(4),
  sd: new Float32Array(4),
  fog: 0,
  fogY: 0,
  fogSun: 0,
  wet: 0,
  night: 0,
  shadow: 0.5,
  stu: 0,
  name: ''
};
const ENV_NAMES = ['day', 'overcast', 'sunset', 'night'];
function envApply(name) {
  const p = ENVP[name] || ENVP.day;
  ENV.name = ENVP[name] ? name : 'day';
  const l = Math.hypot(p.sun[0], p.sun[1], p.sun[2]);
  for (let i = 0; i < 3; i++) ENV.sun[i] = p.sun[i] / l;
  for (const k of ['sunC', 'ambT', 'ambB', 'hor', 'zen', 'clA', 'clB']) ENV[k].set(p[k]);
  ENV.gr.set(p.gr);
  ENV.sk.set(p.sk);
  ENV.sd.set(p.sd);
  ENV.fog = p.fog;
  ENV.fogY = p.fogY;
  ENV.fogSun = p.fogSun;
  ENV.wet = p.wet;
  ENV.night = p.night;
  ENV.shadow = p.shadow;
  ENV.stu = p.stu || 0;
  if (typeof GFX !== 'undefined') {
    GFX.wet = p.wet;
    GFX.night = p.night;
  }
  if (typeof SHD !== 'undefined') SHD.strength = p.shadow;
  R.envVer = (R.envVer || 0) + 1;
}
function envInit() {
  let m = QS.get('env');
  try {
    if (!m) m = localStorage.getItem('racer.env');
  } catch (e) {}
  envApply(ENVP[m] ? m : 'day');
}
/* ---- the sky cube map: six 128 x 128 faces of the sky shader (linear, stored as sqrt(c/4)), mip-mapped; redrawn when the weather changes and every few seconds for the drift of the clouds ---- */
const CUBE_DIR = [
  [
    [1, 0, 0],
    [0, 0, -1],
    [0, -1, 0]
  ],
  [
    [-1, 0, 0],
    [0, 0, 1],
    [0, -1, 0]
  ],
  [
    [0, 1, 0],
    [1, 0, 0],
    [0, 0, 1]
  ],
  [
    [0, -1, 0],
    [1, 0, 0],
    [0, 0, -1]
  ],
  [
    [0, 0, 1],
    [1, 0, 0],
    [0, -1, 0]
  ],
  [
    [0, 0, -1],
    [-1, 0, 0],
    [0, -1, 0]
  ]
];
function skyCubeInit() {
  const gl = G.gl,
    S = 256;
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, t);
  for (let f = 0; f < 6; f++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  R.cube = {tex: t, fbo, S, ver: -1, t: -99, ok: true, n: 0};
}
function skyCubeUpdate() {
  const gl = G.gl,
    C0 = R.cube;
  if (!C0 || !C0.ok) return;
  if (C0.ver === R.envVer && R.time - C0.t < 7) return;
  const P = G.P.skyc,
    S = C0.S;
  gl.bindFramebuffer(gl.FRAMEBUFFER, C0.fbo);
  gl.viewport(0, 0, S, S);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.BLEND);
  gl.useProgram(P.p);
  /* the cube must not be bound as a texture while it is drawn into */ gl.activeTexture(gl.TEXTURE5);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
  const cx = R.cx,
    cy = R.cy,
    cz = R.cz;
  R.cx = cx || 0;
  R.cy = cy || 0;
  R.cz = cz || 0;
  const save = R.cube;
  R.cube = null;
  setEnvU(P);
  R.cube = save;
  bindTex(0, R.tex.nz);
  gl.uniform1i(P.u.uNz, 0);
  gl.uniform2f(P.u.uTan, 1, 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, R.skyB);
  attrs(1);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  for (let f = 0; f < 6; f++) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, C0.tex, 0);
    if (f == 0 && gl.checkFramebufferStatus(gl.FRAMEBUFFER) != gl.FRAMEBUFFER_COMPLETE) {
      C0.ok = false;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      skyCubeFill();
      return;
    }
    const d = CUBE_DIR[f];
    gl.uniform3f(P.u.uFw, d[0][0], d[0][1], d[0][2]);
    gl.uniform3f(P.u.uRt, d[1][0], d[1][1], d[1][2]);
    gl.uniform3f(P.u.uUp, d[2][0], d[2][1], d[2][2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, C0.tex);
  gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
  gl.enable(gl.DEPTH_TEST);
  C0.ver = R.envVer;
  C0.t = R.time;
  C0.n++;
}
/* a GPU that cannot render into a cube face gets a plain gradient sky instead (the same numbers, drawn on the CPU) */
function skyCubeFill() {
  const gl = G.gl,
    S = 16,
    C0 = R.cube;
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, C0.tex);
  for (let f = 0; f < 6; f++) {
    const d = CUBE_DIR[f],
      o = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const a = ((x + 0.5) / S) * 2 - 1,
          b = ((y + 0.5) / S) * 2 - 1;
        let rx = d[0][0] + d[1][0] * a + d[2][0] * b,
          ry = d[0][1] + d[1][1] * a + d[2][1] * b,
          rz = d[0][2] + d[1][2] * a + d[2][2] * b;
        const l = Math.hypot(rx, ry, rz);
        ry /= l;
        const k = ry > 0 ? Math.pow(ry, ENV.sd[2]) : 0,
          g = ry < 0 ? Math.min(1, -ry * 3) : 0,
          c = [0, 1, 2].map(i => {
            let v = ENV.hor[i] + (ENV.zen[i] - ENV.hor[i]) * k;
            v = v * (1 - g) + ENV.ambB[i] * 0.9 * g;
            return Math.round(Math.sqrt(Math.min(4, v) / 4) * 255);
          }),
          q = (y * S + x) * 4;
        o[q] = c[0];
        o[q + 1] = c[1];
        o[q + 2] = c[2];
        o[q + 3] = 255;
      }
    gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, o);
  }
  gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
}
function envCycle() {
  const i = ENV_NAMES.indexOf(ENV.name);
  const n = ENV_NAMES[(i + 1) % ENV_NAMES.length];
  envApply(n);
  try {
    localStorage.setItem('racer.env', n);
  } catch (e) {}
  return n;
}
function makeNoiseTex() {
  /* tileable value noise, 3 octaves in R/G/B, 128x128 */ const S = 128,
    o = new Uint8Array(S * S * 4);
  const tn = (x, y, per, s) => {
    const fx = (x * per) / S,
      fy = (y * per) / S,
      ix = Math.floor(fx),
      iy = Math.floor(fy),
      u = fx - ix,
      v = fy - iy,
      su = u * u * (3 - 2 * u),
      sv = v * v * (3 - 2 * v),
      w = k => ((k % per) + per) % per;
    const a = h2(w(ix), w(iy), s),
      b = h2(w(ix + 1), w(iy), s),
      c = h2(w(ix), w(iy + 1), s),
      d = h2(w(ix + 1), w(iy + 1), s);
    return a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv;
  };
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const k = (y * S + x) * 4,
        a = tn(x, y, 4, 1) * 0.55 + tn(x, y, 8, 2) * 0.3 + tn(x, y, 16, 3) * 0.15,
        b = tn(x, y, 8, 4) * 0.55 + tn(x, y, 16, 5) * 0.3 + tn(x, y, 32, 6) * 0.15,
        c = tn(x, y, 16, 7) * 0.5 + tn(x, y, 32, 8) * 0.3 + tn(x, y, 64, 9) * 0.2;
      o[k] = Math.min(255, Math.max(0, (a - 0.5) * 1.8 * 255 + 128));
      o[k + 1] = Math.min(255, Math.max(0, (b - 0.5) * 1.8 * 255 + 128));
      o[k + 2] = Math.min(255, Math.max(0, (c - 0.5) * 1.8 * 255 + 128));
      o[k + 3] = 255;
    }
  return o;
}
function makeWinTex() {
  /* 128x128 building tile (batch 39): a wall with a recessed, framed window: a lintel, a bevelled frame (light on the top and left, dark on the bottom and right), an inner shadow under the top and down the left of the pane, a mullion and a transom, a stone sill that catches the light with its shadow below, a floor ledge at the bottom of the tile with its shadow at the top of the next one, and dirt streaks under the sill. alpha = window mask (lit at night, and the part that reflects the sky) */ const S = 128,
    o = new Uint8Array(S * S * 4);
  const hn = (a, b) => {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const sm = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const k = (y * S + x) * 4,
        wx = x / S,
        wy = y / S;
      const inBox = wx > 0.15 && wx < 0.85 && wy > 0.18 && wy < 0.8,
        fw = 0.045,
        inPane = wx > 0.15 + fw && wx < 0.85 - fw && wy > 0.18 + fw * 1.1 && wy < 0.8 - fw * 1.1,
        mull = inBox && (Math.abs(wx - 0.5) < 0.014 || Math.abs(wy - 0.5) < 0.011);
      const blot = 0.965 + 0.035 * hn((x >> 3) + 3, (y >> 3) + 7),
        grain = (0.95 + 0.05 * hn(x, y)) * blot;
      let r = 232 * grain,
        g = 231 * grain,
        b = 228 * grain,
        a = 0;
      if (inBox && (!inPane || mull)) {
        /* the frame: bevelled */ const lt =
          wx < 0.15 + fw * 0.5 || wy < 0.18 + fw * 0.5 ? 1.06 : wx > 0.85 - fw * 0.5 || wy > 0.8 - fw * 0.5 ? 0.78 : 0.94;
        r = g = b = 204 * lt * grain;
      } else if (inPane) {
        const t = (wy - 0.2) / 0.58,
          sh = 0.55 + 0.55 * (1 - t) * (1 - t);
        r = 58 * sh + 30 * (1 - t);
        g = 78 * sh + 34 * (1 - t);
        b = 100 * sh + 40 * (1 - t);
        const inner = sm(0.3, 0.22, wy) * 0.42 + sm(0.24, 0.19, wx) * 0.18;
        /* the recess: shadow under the top and down the left */ r *= 1 - inner;
        g *= 1 - inner;
        b *= 1 - inner;
        const sheen = sm(0.05, 0, Math.abs(wx * 0.9 - wy * 0.55 - 0.22)) * 22;
        r += sheen;
        g += sheen;
        b += sheen;
        a = 255;
      } else {
        /* the wall: a lintel, the sill, the ledge */
        if (wy > 0.12 && wy < 0.18 && wx > 0.12 && wx < 0.88) {
          r = g = b = 240 * grain;
          if (wy > 0.165) r = g = b = 196 * grain;
        } /* the lintel and the shadow it throws */ else if (wy >= 0.8 && wy < 0.835 && wx > 0.12 && wx < 0.88) {
          r = g = b = 228 * grain;
        } /* the sill's top face catches the light */ else if (wy >= 0.835 && wy < 0.875 && wx > 0.12 && wx < 0.88) {
          r = g = b = 170 * grain;
        } /* its front face */ else if (wy >= 0.875 && wy < 0.95) {
          const f = sm(0.95, 0.875, wy);
          const k2 = 1 - 0.3 * f * (wx > 0.15 && wx < 0.85 ? 1 : 0.3);
          r *= k2;
          g *= k2;
          b *= k2;
          if (wx > 0.18 && wx < 0.82) {
            const st = hn(Math.floor(x / 2), 9) * 0.5 + 0.5;
            const d = 0.14 * f * st;
            r *= 1 - d;
            g *= 1 - d;
            b *= 1 - d;
          }
        } /* the shadow under the sill and the dirt streaks */ else if (wy >= 0.95) {
          r = g = b = (wy < 0.965 ? 238 : 226) * grain;
        } /* the floor ledge */ else if (wy < 0.06) {
          const f = sm(0.06, 0, wy);
          const k2 = 1 - 0.34 * f;
          r *= k2;
          g *= k2;
          b *= k2;
        }
      } /* the shadow of the ledge above */
      o[k] = Math.max(0, Math.min(255, r));
      o[k + 1] = Math.max(0, Math.min(255, g));
      o[k + 2] = Math.max(0, Math.min(255, b));
      o[k + 3] = a;
    }
  return o;
}
/* the leaf atlas, painted on the CPU from a seeded generator (128 x 128, four 64 x 64 tiles; rgb is brightness with a green cast, the tree's own colour multiplies it; alpha is the cut-out): 0 a cluster of broadleaf leaves, 1 fir needles (ragged lower edge), 2 a denser bush cluster, 3 a tuft of grass blades. Row 0 of a tile is the BOTTOM of the card. */
function makeFoliageTex() {
  const S = 128,
    T = 64,
    o = new Uint8Array(S * S * 4),
    rg = mulberry(2024);
  const put = (tx, ty, x, y, r, g, b, a) => {
    if (x < 0 || y < 0 || x >= T || y >= T) return;
    const k = ((ty * T + y) * S + tx * T + x) * 4;
    o[k] = r;
    o[k + 1] = g;
    o[k + 2] = b;
    o[k + 3] = a;
  };
  const leaf = (tx, ty, cx, cy, len, wid, ang, lum) => {
    const ca = Math.cos(ang),
      sa = Math.sin(ang),
      Rr = Math.ceil(len);
    for (let y = -Rr; y <= Rr; y++)
      for (let x = -Rr; x <= Rr; x++) {
        const u = (x * ca + y * sa) / len,
          v = (-x * sa + y * ca) / wid;
        if (u * u + v * v <= 1) {
          const sh = lum * (1 - 0.3 * Math.abs(v)) * (Math.abs(v) < 0.1 ? 1.1 : 1) * (1 - 0.12 * Math.max(0, u)),
            g = Math.min(255, sh * 255);
          put(tx, ty, Math.round(cx + x), Math.round(cy + y), g * 0.9, g, g * 0.72, 255);
        }
      }
  };
  const cluster = (tx, ty, n, rad, l0, l1, w0, w1) => {
    const L = [];
    for (let i = 0; i < n; i++) {
      const a = rg() * 6.283,
        r = Math.sqrt(rg()) * rad;
      L.push([32 + Math.cos(a) * r, 32 + Math.sin(a) * r * 0.95, l0 + rg() * (l1 - l0), w0 + rg() * (w1 - w0), rg() * 6.283, rg()]);
    }
    L.sort((p, q) => p[1] - q[1]);
    for (const p of L) {
      const lum = Math.max(0.3, Math.min(1.15, 0.42 + 0.5 * p[5] + 0.22 * ((p[1] - 32) / rad)));
      leaf(tx, ty, p[0], p[1], p[2], p[3], p[4], lum);
    }
  };
  cluster(0, 0, 64, 24, 7, 10.5, 3.4, 4.6);
  cluster(0, 1, 90, 25, 5.5, 8.2, 2.8, 3.8);
  /* fir needles: streaks across the facet, gaps between branches, a ragged lower edge (the teeth are the drooping branch tips) */
  const hn = (a, b) => {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let y = 0; y < T; y++)
    for (let x = 0; x < T; x++) {
      let l = 0.5 + 0.38 * hn(Math.floor(x / 2), Math.floor(y / 6)) + 0.12 * hn(x, y);
      l *= 0.9 + 0.1 * Math.sin(y * 0.85 + hn(Math.floor(x / 9), 3) * 6);
      const edge = 0.06 + 0.17 * hn(Math.floor(x / 3), 7);
      const a = y / T > edge ? 255 : 0,
        g = Math.min(255, l * 255 * (0.8 + (0.35 * y) / T));
      put(1, 0, x, y, g * 0.82, g, g * 0.7, a);
    }
  /* grass tuft: tapering blades from the bottom edge, leaning, lighter at the tips */
  for (let b = 0; b < 40; b++) {
    const x0 = 8 + rg() * 48,
      h = 26 + rg() * 34,
      lean = (rg() - 0.5) * 22,
      w0 = 1.6 + rg() * 1.6,
      lum = 0.55 + rg() * 0.45;
    for (let y = 0; y < h; y++) {
      const t = y / h,
        cx = x0 + lean * t * t,
        w = w0 * (1 - t);
      const g = Math.min(255, lum * (0.55 + 0.55 * t) * 255);
      for (let x = Math.floor(cx - w); x <= Math.ceil(cx + w); x++)
        if (Math.abs(x - cx) <= w + 0.2) put(1, 1, x, y, g * 0.85, g, g * 0.55, 255);
    }
  }
  return o;
}
function renderInit() {
  const gl = G.gl,
    N = R.N;
  R.tex.h = mkTex(W.N, W.N, heightTexData(), {near: 1});
  R.tex.col = mkTex(W.CN, W.CN, W.col, {});
  R.tex.nz = mkTex(128, 128, makeNoiseTex(), {repeat: 1, mip: 1});
  R.tex.ph = mkTexImg('asphalt', {mip: 1});
  R.tex.gr = mkTexImg('ground', {mip: 1});
  R.tex.fc = mkTexImg('facade', {mip: 1});
  R.tex.win = mkTex(128, 128, makeWinTex(), {repeat: 1, mip: 1, aniso: 1});
  R.tex.fol = mkTex(128, 128, makeFoliageTex(), {mip: 1, aniso: 1});
  /* terrain grid: (N+1)^2 vertices (i,j); full index list + a "ring" list that leaves out the middle (it is always covered by the finer level) */
  const vb = new Float32Array((N + 1) * (N + 1) * 2);
  for (let j = 0; j <= N; j++)
    for (let i = 0; i <= N; i++) {
      vb[(j * (N + 1) + i) * 2] = i;
      vb[(j * (N + 1) + i) * 2 + 1] = j;
    }
  const full = [],
    ring = [];
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i,
        b = a + 1,
        c = a + N + 1,
        d = c + 1;
      full.push(a, c, b, b, c, d);
      if (!(i >= 17 && i < 47 && j >= 17 && j < 47)) ring.push(a, c, b, b, c, d);
    }
  R.terVB = mkBuf(gl.ARRAY_BUFFER, vb);
  R.terIB = mkBuf(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(full));
  R.terRing = mkBuf(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ring));
  R.fullN = full.length;
  R.ringN = ring.length;
  R.skyB = mkBuf(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]));
  R.watB = mkBuf(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]));
  /* roads */
  buildRoadHash();
  for (const p of buildRoadMeshes())
    R.roads.push({
      vb: mkBuf(gl.ARRAY_BUFFER, p.V),
      ib: mkBuf(gl.ELEMENT_ARRAY_BUFFER, p.I),
      n: p.n1,
      n2: p.I.length - p.n1,
      cx: p.cx,
      cy: p.cy,
      cz: p.cz,
      rad: p.rad
    });
  buildFurniture();
  R.stats = buildCity();
  R.props = finishProps().map(p => ({
    cat: p.cat,
    vb: mkBuf(gl.ARRAY_BUFFER, p.V),
    ib: mkBuf(gl.ELEMENT_ARRAY_BUFFER, p.I),
    n: p.I.length,
    cx: p.cx,
    cy: p.cy,
    cz: p.cz,
    rad: p.rad
  }));
  if (typeof railFinish == 'function') railFinish();
  if (typeof rampFinish == 'function') rampFinish();
  PSET.clear(); /* the CPU copies are not needed any more (batch 45: they stayed alive for the whole session) */
  buildQueries();
  if (typeof rampValidate == 'function')
    rampValidate(); /* (batch 54) secret ramps whose way is blocked by something solid are taken away */
  /* dynamic effects buffer: quads of 9 floats/vertex */
  R.fxMax = 2400;
  R.fxF = new Float32Array(R.fxMax * 4 * 9);
  R.fx = mkBuf(gl.ARRAY_BUFFER, R.fxF.byteLength, gl.DYNAMIC_DRAW);
  const ix = new Uint16Array(R.fxMax * 6);
  for (let q = 0; q < R.fxMax; q++) {
    const b = q * 4;
    ix.set([b, b + 1, b + 2, b, b + 2, b + 3], q * 6);
  }
  R.fxIx = mkBuf(gl.ELEMENT_ARRAY_BUFFER, ix);
  R.fxN = 0;
  carGLInit();
  trGLInit();
  gfxInit();
  envInit();
  skyCubeInit();
}
function setEnvU(P) {
  const gl = G.gl,
    u = P.u,
    E = ENV;
  gl.uniform3f(u.uCam, R.cx, R.cy, R.cz);
  if (u.uSun != null) {
    gl.uniform3fv(u.uSun, E.sun);
    if (LOOK) {
      const ks = LOOK == 1 ? 1.12 : LOOK == 3 ? 1.12 : 1.08,
        ka = LOOK == 1 ? 0.82 : LOOK == 3 ? 0.76 : 0.9;
      gl.uniform3f(u.uSunC, E.sunC[0] * ks, E.sunC[1] * ks, E.sunC[2] * ks);
      gl.uniform3f(u.uAmbT, E.ambT[0] * ka, E.ambT[1] * ka, E.ambT[2] * ka * (LOOK == 2 ? 1.08 : 1));
      gl.uniform3f(u.uAmbB, E.ambB[0] * ka, E.ambB[1] * ka, E.ambB[2] * ka);
    } else {
      gl.uniform3fv(u.uSunC, E.sunC);
      gl.uniform3fv(u.uAmbT, E.ambT);
      gl.uniform3fv(u.uAmbB, E.ambB);
    }
    /* (LOOK: a harder sun, less fill) */ if (LOOK == 3) {
      gl.uniform3f(u.uHor, E.hor[0] * 1.0, E.hor[1] * 1.0, E.hor[2] * 0.95);
      gl.uniform3f(u.uZen, E.zen[0] * 0.42, E.zen[1] * 0.6, E.zen[2] * 0.95);
      gl.uniform4f(u.uFogP, E.fog * 0.62, E.fogY, E.fogSun, R.time);
    } /* (batch 46) a deeper blue sky and thinner haze: the Burnout look read pale and washed out */ else {
      gl.uniform3fv(u.uHor, E.hor);
      gl.uniform3fv(u.uZen, E.zen);
      gl.uniform4f(u.uFogP, E.fog, E.fogY, E.fogSun, R.time);
    }
    gl.uniform4fv(u.uGr, E.gr);
    if (u.uEnv != null && R.cube) {
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, R.cube.tex);
      gl.uniform1i(u.uEnv, 5);
    }
    if (u.uSk != null) gl.uniform4fv(u.uSk, E.sk);
    if (u.uStu != null) gl.uniform1f(u.uStu, E.stu);
    if (u.uClA != null) {
      gl.uniform3fv(u.uClA, E.clA);
      gl.uniform3fv(u.uClB, E.clB);
      gl.uniform4fv(u.uSd, E.sd);
    }
  }
}
function setMapU(P) {
  const gl = G.gl,
    u = P.u;
  gl.uniform4f(u.uMap, W.half, 0.5 / W.N, W.hrange, W.hmin);
}
/* camera + frame */
function viewSet(cx, cy, cz, tx, ty, tz, fov, w, h) {
  R.cx = cx;
  R.cy = cy;
  R.cz = cz;
  R.fov = fov;
  R.pxm = (2 * Math.tan(fov / 2)) / Math.max(1, h);
  /* the size of a pixel, in metres per metre of distance (for lines that must stay a pixel wide) */ M4.look(R.V, cx, cy, cz, tx, ty, tz);
  M4.persp(R.Pm, fov, w / h, 0.8, 12000);
  M4.mul(R.VP, R.Pm, R.V);
  M4.planes(R.PL, R.VP);
  /* camera basis for the sky: forward, right = f x worldUp, up = right x f */
  let fx = tx - cx,
    fy = ty - cy,
    fz = tz - cz;
  const l = Math.hypot(fx, fy, fz) || 1;
  fx /= l;
  fy /= l;
  fz /= l;
  let rx = -fz,
    rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  R.fw[0] = fx;
  R.fw[1] = fy;
  R.fw[2] = fz;
  R.rt[0] = rx;
  R.rt[1] = 0;
  R.rt[2] = rz;
  R.up[0] = -rz * fy;
  R.up[1] = rz * fx - rx * fz;
  R.up[2] = rx * fy;
}
function renderFrame(w, h, sky) {
  const gl = G.gl;
  R.draws = 0;
  R.tris = 0;
  if (DET.want && BOOT.detMs == null)
    detStep(
      UI.paused || GFX.fixed ? 1e9 : 5
    ); /* (batch 45) the High-only detail: a few ms a frame while driving, all at once when paused (the GFX button is in the pause console) or on a fixed tier */
  /* the scene goes into an off-screen target at the render scale (the post pass puts it on the canvas); if the GPU cannot, straight to the canvas */
  skyCubeUpdate();
  trPrep();
  shdPass();
  const post = GFX.ok && gfxTarget(w, h);
  gl.bindFramebuffer(gl.FRAMEBUFFER, post ? GFX.fbo : null);
  gl.viewport(0, 0, w, h);
  gl.clearColor(ENV.hor[0] ** 0.45, ENV.hor[1] ** 0.45, ENV.hor[2] ** 0.45, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gfxLights();
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  const cx = R.cx,
    cz = R.cz;
  /* terrain clipmap, finest level first */
  let P = G.P.ter;
  gl.useProgram(P.p);
  setEnvU(P);
  setMapU(P);
  shdSetU(P);
  gl.uniformMatrix4fv(P.u.uVP, false, R.VP);
  gl.uniform1f(P.u.uHalf, W.half);
  bindTex(0, R.tex.h);
  gl.uniform1i(P.u.uH, 0);
  bindTex(1, R.tex.col);
  gl.uniform1i(P.u.uCol, 1);
  bindTex(2, R.tex.nz);
  gl.uniform1i(P.u.uNz, 2);
  bindTex(6, R.tex.gr);
  gl.uniform1i(P.u.uPg, 6);
  gl.bindBuffer(gl.ARRAY_BUFFER, R.terVB);
  attrs(1);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  let phx = 0,
    phz = 0,
    phh = 0;
  for (let l = 0; l < R.lv; l++) {
    const c = W.T * (1 << l),
      sn = c * 2,
      lx = Math.round(cx / sn) * sn,
      lz = Math.round(cz / sn) * sn;
    gl.uniform4f(P.u.uLv, lx, lz, c, l);
    gl.uniform3f(P.u.uHole, phx, phz, l ? phh - 0.02 : 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, l ? R.terRing : R.terIB);
    gl.drawElements(gl.TRIANGLES, l ? R.ringN : R.fullN, gl.UNSIGNED_SHORT, 0);
    R.draws++;
    R.tris += (l ? R.ringN : R.fullN) / 3;
    phx = lx;
    phz = lz;
    phh = R.N * 0.5 * c;
  }
  /* roads */
  P = G.P.rd;
  gl.useProgram(P.p);
  setEnvU(P);
  gfxSetRoadU(P);
  shdSetU(P);
  gl.uniformMatrix4fv(P.u.uVP, false, R.VP);
  bindTex(0, R.tex.nz);
  gl.uniform1i(P.u.uNz, 0);
  bindTex(6, R.tex.ph);
  gl.uniform1i(P.u.uPh, 6);
  attrs(2);
  gl.disable(gl.CULL_FACE);
  for (let i = 0; i < R.roads.length; i++) {
    const p = R.roads[i],
      dx = p.cx - cx,
      dz = p.cz - cz,
      d = Math.hypot(dx, dz);
    if (d > R.drawRoad + p.rad || !M4.sphereIn(R.PL, p.cx, p.cy, p.cz, p.rad)) continue;
    gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.ib);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    /* a piece that is wholly further than R.roadLod is drawn from its lighter index list (stored after the full one) */
    const far = d - p.rad > R.roadLod,
      nn = far ? p.n2 : p.n;
    gl.drawElements(gl.TRIANGLES, nn, gl.UNSIGNED_SHORT, far ? p.n * 2 : 0);
    R.draws++;
    R.tris += nn / 3;
  }
  /* props */
  P = G.P.pr;
  gl.useProgram(P.p);
  setEnvU(P);
  gl.uniformMatrix4fv(P.u.uVP, false, R.VP);
  gl.uniform4fv(P.u.uKO, KO.U1);
  gl.uniform4fv(P.u.uKO2, KO.U2);
  bindTex(0, R.tex.win);
  gl.uniform1i(P.u.uWin, 0);
  bindTex(1, R.tex.fol);
  gl.uniform1i(P.u.uFol, 1);
  bindTex(6, R.tex.fc);
  gl.uniform1i(P.u.uFc, 6);
  gl.uniform1f(P.u.uT, R.time);
  gl.uniform1f(P.u.uNight, GFX.night);
  attrs(4);
  gl.enable(gl.CULL_FACE);
  for (let i = 0; i < R.props.length; i++) {
    const p = R.props[i],
      dist = R.drawProp[p.cat];
    if (!dist) continue;
    const dx = p.cx - cx,
      dz = p.cz - cz;
    if (dx * dx + dz * dz > (dist + p.rad) * (dist + p.rad) || !M4.sphereIn(R.PL, p.cx, p.cy, p.cz, p.rad)) continue;
    gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.ib);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.vertexAttribPointer(1, 4, gl.BYTE, true, 28, 12);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 28, 16);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 28, 20);
    if (P.u.uFd) gl.uniform2f(P.u.uFd, dist * 0.72, dist);
    gl.drawElements(gl.TRIANGLES, p.n, gl.UNSIGNED_SHORT, 0);
    R.draws++;
    R.tris += p.n / 3;
  }
  /* the player's car (+ rivals later) */
  if (R.carDraw) R.carDraw();
  if (R.trDraw) R.trDraw();
  heliDraw();
  evGhostDraw();
  /* sky: only where nothing else was drawn */
  P = G.P.sky;
  gl.useProgram(P.p);
  setEnvU(P);
  gl.disable(gl.CULL_FACE);
  bindTex(0, R.tex.nz);
  gl.uniform1i(P.u.uNz, 0);
  const th = Math.tan(R.fov / 2);
  gl.uniform3fv(P.u.uFw, R.fw);
  gl.uniform3fv(P.u.uRt, R.rt);
  gl.uniform3fv(P.u.uUp, R.up);
  gl.uniform2f(P.u.uTan, (th * w) / h, th);
  gl.bindBuffer(gl.ARRAY_BUFFER, R.skyB);
  attrs(1);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  R.draws++;
  /* water + effects (blended, no depth writes) */
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  if (R.carGlass) R.carGlass();
  P = G.P.wat;
  gl.useProgram(P.p);
  setEnvU(P);
  setMapU(P);
  gl.uniformMatrix4fv(P.u.uVP, false, R.VP);
  bindTex(0, R.tex.h);
  gl.uniform1i(P.u.uH, 0);
  bindTex(2, R.tex.nz);
  gl.uniform1i(P.u.uNz, 2);
  gl.bindBuffer(gl.ARRAY_BUFFER, R.watB);
  attrs(1);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  R.draws++;
  if (R.fxDraw) R.fxDraw();
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  if (post) gfxComposite(w, h);
}
