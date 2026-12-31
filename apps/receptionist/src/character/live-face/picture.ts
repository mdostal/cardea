// Draws a picture face with WebGL 2 inside the Meet page (PANT-4773): the layers of one portrait, bent by a
// mesh, with the mouth, lids and brows blended from pictures of the same portrait. The figure is drawn without
// a background; the camera draws that under it.
//
// `createPictureRenderer` runs inside the page: it is sent as source text, so it uses nothing from outside its
// own body. WebGL 2 promises 16 pictures at a time; this uses six.
import type { PictureFacePayload, PicturePose } from './picture-format.js';

interface Handle {
  readonly __gl: unique symbol;
}
/** The few parts of WebGL 2 it needs; this package does not build against the DOM library. */
interface Gl {
  readonly [constant: string]: unknown;
  createShader(type: number): Handle | null;
  shaderSource(shader: Handle, source: string): void;
  compileShader(shader: Handle): void;
  createProgram(): Handle | null;
  attachShader(program: Handle, shader: Handle): void;
  linkProgram(program: Handle): void;
  getProgramParameter(program: Handle, name: number): unknown;
  useProgram(program: Handle): void;
  bindAttribLocation(program: Handle, index: number, name: string): void;
  getUniformLocation(program: Handle, name: string): Handle | null;
  createBuffer(): Handle | null;
  bindBuffer(target: number, buffer: Handle | null): void;
  bufferData(target: number, data: ArrayBufferView, usage: number): void;
  createVertexArray(): Handle | null;
  bindVertexArray(array: Handle | null): void;
  enableVertexAttribArray(index: number): void;
  vertexAttribPointer(i: number, size: number, type: number, normalized: boolean, stride: number, at: number): void;
  vertexAttrib4f(index: number, x: number, y: number, z: number, w: number): void;
  uniform1i(at: Handle | null, x: number): void;
  uniform1f(at: Handle | null, x: number): void;
  uniform2f(at: Handle | null, x: number, y: number): void;
  uniform3f(at: Handle | null, x: number, y: number, z: number): void;
  uniform4f(at: Handle | null, x: number, y: number, z: number, w: number): void;
  enable(cap: number): void;
  blendFuncSeparate(a: number, b: number, c: number, d: number): void;
  viewport(x: number, y: number, w: number, h: number): void;
  clearColor(r: number, g: number, b: number, a: number): void;
  clear(mask: number): void;
  drawElements(mode: number, count: number, type: number, offset: number): void;
  createTexture(): Handle | null;
  bindTexture(target: number, texture: Handle | null): void;
  activeTexture(unit: number): void;
  texParameteri(target: number, name: number, value: number): void;
  pixelStorei(name: number, value: number | boolean): void;
  texImage2D(target: number, level: number, internal: number, format: number, type: number, source: unknown): void;
  texImage2D(
    target: number,
    level: number,
    internal: number,
    width: number,
    height: number,
    border: number,
    format: number,
    type: number,
    data: ArrayBufferView,
  ): void;
  fenceSync(condition: number, flags: number): Handle | null;
  getSyncParameter(sync: Handle, name: number): unknown;
  deleteSync(sync: Handle | null): void;
  flush(): void;
  isContextLost(): boolean;
}
export interface PictureCanvas {
  width: number;
  height: number;
  getContext(kind: 'webgl2', options: Record<string, boolean>): unknown;
}
interface PictureImage {
  onload: (() => void) | null;
  onerror: (() => void) | null;
  src: string;
}
export interface PictureDocument {
  createElement(tag: 'canvas'): PictureCanvas;
  createElement(tag: 'img'): PictureImage;
}

export interface PictureRenderer {
  /** The canvas the figure is drawn on, transparent around it. */
  readonly canvas: PictureCanvas;
  /** Whether every picture has arrived; until then the camera keeps its still. */
  ready(): boolean;
  /** Whether one of the pictures could not be read: it will never be ready. */
  refused(): boolean;
  /** Whether the graphics chip has fallen behind for good, not for a moment: more than 400 ms late, asked five times. */
  behind(): boolean;
  /** Draws one frame; false when the graphics are gone and the camera should use stills. */
  draw(pose: Partial<PicturePose>): boolean;
}

/** Builds the renderer for one picture face, or returns undefined when the page cannot draw it. */
export function createPictureRenderer(
  doc: PictureDocument,
  payload: PictureFacePayload,
  width: number,
  height: number,
): PictureRenderer | undefined {
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
  }) as Gl | null;
  if (!context) return undefined;
  const g: Gl = context;
  const K = (name: string) => g[name] as number;
  const { shape, tiles, picture } = payload;

  const VERTEX = `#version 300 es
precision highp float;
in vec2 p; in vec4 e; in vec4 a0; in vec4 a1; in vec4 a2; in vec4 a3; in vec4 a4;
uniform vec4 w, v; uniform vec3 rot; uniform vec4 uView; uniform vec2 shift;
uniform float sway, br, rel, neu, eyes, nq;
uniform vec4 uHead; uniform vec3 uEyes; uniform vec3 uLid; uniform vec4 uCorner;
out vec2 q; out vec2 k[7];
const float K = 2.1366, s = .0005209854816583763, U = 1. / 256.;
// pow() of a number below zero is not defined.
float sq(float x) { return x * x; }
void main() {
  float AX = uHead.x, CH = uHead.y, PV = uHead.z, HP = uHead.w;
  vec2 dClosed = a0.xy * U, dAh = a0.zw * U, dOo = a1.xy * U, dSmile = a1.zw * U, dEe = a2.xy * U, dFf = a2.zw * U,
    dMm = a3.xy * U, dBrow = a3.zw * U, dRest = a4.xy * U, dNeu = a4.zw * U;
  float depth = e.x, twist = e.y, side = e.z;
  q = p;
  k[0] = p + dClosed + vec2(0., e.w); k[1] = p + dAh; k[2] = p + dOo; k[3] = p + dSmile; k[4] = p + dEe; k[5] = p + dFf;
  k[6] = p + dRest + dNeu;
  float lid = 1. - min(sq((p.x - uEyes.x) / uEyes.z), sq((p.x - uEyes.y) / uEyes.z));
  float cl = w.x, op = 1. - cl;
  float wc = cl - (uLid.x * cl * cl * op + uLid.y * cl * op * op) * mix(1., 1. - smoothstep(.62, .9, cl), uLid.z)
    * clamp(lid, 0., 1.) * step(p.y, CH - 285.);
  float em = side * eyes;
  float wide = (1. + .2 * em) * (1. - em * smoothstep(0., .8, cl));
  vec2 P = p + shift + wc * dClosed + w.y * dAh + w.z * dOo + w.w * wide * dSmile
    + nq * (rel * dRest + neu * dNeu * (1. - side * eyes * smoothstep(0., .8, cl)))
    + v.x * dEe + v.y * dFf + v.z * dMm + v.w * dBrow;
  P.x += sway * side * (1. - eyes);
  P.x += w.z * uCorner.x * exp(-sq((p.x - uCorner.y) / uCorner.w) - sq((p.y - uCorner.z) / 110.));
  float f = 2.4 / (2.53 + depth * s);
  vec3 a = vec3((P.x - AX) / K / f, (359.5 - P.y / K) / f, depth + PV);
  float t = rot.x * twist, n = rot.y * twist, l = rot.z * twist;
  vec3 b = vec3(a.x * cos(t) - a.z * sin(t), a.y + HP, a.x * sin(t) + a.z * cos(t));
  b = vec3(b.x, b.y * cos(n) + b.z * sin(n), -b.y * sin(n) + b.z * cos(n));
  b = vec3(b.x * cos(l) - b.y * sin(l), b.x * sin(l) + b.y * cos(l), b.z);
  b.y -= HP;
  float z = 2.4 / (2.53 + (b.z - PV) * s);
  vec2 X = vec2(AX + b.x * z * K, (359.5 - b.y * z) * K);
  float wb = (.45 + .55 * smoothstep(CH - 75., CH + 275., p.y)) * (1. - smoothstep(1400., 1536., p.y));
  X += br * wb * vec2(.35 * (p.x - AX) / 600. * smoothstep(CH - 25., CH + 275., p.y), -1.);
  vec2 at = (X + .5 - uView.xy) / uView.zw;
  gl_Position = vec4(at.x * 2. - 1., 1. - at.y * 2., 0., 1.);
}`;
  // Each part of a picture is found by three numbers: a scale and an offset from the portrait to the texture,
  // and the box it may read, so that nothing is taken from its neighbour.
  const FRAGMENT = `#version 300 es
precision highp float;
in vec2 q; in vec2 k[7];
uniform sampler2D T, S, M, I, W, L;
uniform vec4 mT, bT, mS[7], bS[7], mM[3], bM[3], mI[3], bI[3], mW, bW;
uniform vec4 w, v; uniform float neu, NB, rel, tsh, xsh, lsh, lop, uStep; uniform vec3 sh; uniform vec2 SO; uniform int part;
uniform vec2 uSmile;
uniform float uSoft;
out vec4 c;
vec4 at(sampler2D t, vec4 m, vec4 b, vec2 x) { return texture(t, clamp((x + .5) * m.xy + m.zw, b.xy, b.zw)); }
float inside(vec4 m, vec4 b, vec2 x) { vec2 u = (x + .5) * m.xy + m.zw; vec2 r = step(b.xy, u) * step(u, b.zw); return r.x * r.y; }
vec4 parts(int i, vec2 x) { return at(I, mI[i], bI[i], x) * vec4(1., 1., 1., inside(mI[i], bI[i], x)); }
vec3 shot(int i) { return at(S, mS[i], bS[i], k[i]).rgb; }
vec3 sheen(vec2 x) {
  if (SO == vec2(0.)) return vec3(1.);
  vec2 m = at(W, mW, bW, x).rg * inside(mW, bW, x);
  float g = clamp((at(W, mW, bW, x + SO).r + .06) / (m.r + .06), .8, 1.35);
  return mix(vec3(1.), pow(vec3(g), vec3(.8, 1.15, 1.32)), m.g);
}
void main() {
  // The outline is averaged over four places around the point, so that it is no staircase where it is steep or
  // drawn together, as at the jaw and along a closing lid. The picture inside it stays as sharp as it is.
  vec4 t = at(T, mT, bT, q);
  vec2 dx = dFdx(q) * uSoft, dy = dFdy(q) * uSoft;
  vec4 s = vec4(0.);
  for (int i = 0; i < 4; i++) {
    vec2 o = i == 0 ? dx * .4 + dy : i == 1 ? dx - dy * .4 : i == 2 ? -dx * .4 - dy : dy * .4 - dx;
    vec4 n = at(T, mT, bT, q + o);
    n.a *= inside(mT, bT, q + o);
    s += vec4(n.rgb * n.a, n.a);
  }
  t.rgb = mix(s.rgb / max(s.a, 1e-4), t.rgb, s.a < 1e-3 ? 1. : t.a);
  vec3 r = t.rgb;
  float a = s.a * .25;
  if (part == 3) {
    float s = w.y + w.z + v.x + v.y + 1e-5;
    vec4 u = parts(0, q - vec2(0., tsh)); r = mix(r, u.rgb, u.a);
    u = parts(2, q - vec2(0., lsh)); r = mix(r, u.rgb, u.a * lop);
    u = parts(1, q - vec2(0., xsh)); r = mix(r, u.rgb, u.a);
    r *= 1. - .55 * w.z / s;
  } else if (part > 0) {
    float x = clamp((q.x + .5) / uStep - .5 / uStep, 0., float(textureSize(L, 0).x - 1));
    int i = int(x);
    vec4 g0 = texelFetch(L, ivec2(i, 0), 0), g1 = texelFetch(L, ivec2(min(i + 1, textureSize(L, 0).x - 1), 0), 0);
    vec4 gap = mix(g0, g1, fract(x));
    float line = mix(texelFetch(L, ivec2(i, 1), 0).r, texelFetch(L, ivec2(min(i + 1, textureSize(L, 0).x - 1), 1), 0).r, fract(x));
    float on = inside(mM[0], bM[0], q);
    vec3 m0 = at(M, mM[0], bM[0], q).rgb * on, m1 = at(M, mM[1], bM[1], q).rgb * on, m2 = at(M, mM[2], bM[2], q).rgb * on;
    vec4 m = vec4(m0, m1.r) * clamp(w * vec4(1., 1.6, 1.4, uSmile.x + uSmile.y * w.w), 0., 1.);
    vec2 o = m1.gb * clamp(v.xy * 1.4, 0., 1.);
    m.w *= 1. - m.x;
    float n = m.y + m.z + m.w + o.x + o.y;
    if (n > 1.) { m.yzw /= n; o /= n; n = 1.; }
    float R = (m2.r * min(clamp(rel + (w.y + w.z + v.x + v.y) * NB, 0., 1.), 1. - n) + m2.g * neu * (1. - n)) * (1. - m.x);
    float op = clamp(dot(gap, vec4(w.y, w.z, v.x, v.y)) / 5., 0., 1.);
    vec3 b = t.rgb;
    r += m.x * (shot(0) - b) + m.y * (shot(1) - b) + m.z * (shot(2) - b) + m.w * (shot(3) - b) + o.x * (shot(4) - b)
      + o.y * (shot(5) - b) + R * (shot(6) - b);
    float y = q.y - line;
    if (part == 1) a *= smoothstep(mix(-3.2, .3, op), mix(-1.8, 1.7, op), y);
    else a *= 1. - smoothstep(mix(-.7, -2., op), mix(.7, -.6, op), y);
  }
  c = vec4(clamp(r * sheen(q), 0., 1.) * sh, a);
}`;
  const program = g.createProgram();
  if (!program) return undefined;
  for (const [type, source] of [
    ['VERTEX_SHADER', VERTEX],
    ['FRAGMENT_SHADER', FRAGMENT],
  ] as const) {
    const made = g.createShader(K(type));
    if (!made) return undefined;
    g.shaderSource(made, source);
    g.compileShader(made);
    g.attachShader(program, made);
  }
  ['p', 'e', 'a0', 'a1', 'a2', 'a3', 'a4'].forEach((name, i) => {
    g.bindAttribLocation(program, i, name);
  });
  g.linkProgram(program);
  if (!g.getProgramParameter(program, K('LINK_STATUS'))) return undefined;
  g.useProgram(program);
  const places = new Map<string, Handle | null>();
  const u = (name: string) => {
    let at = places.get(name);
    if (at === undefined) {
      at = g.getUniformLocation(program, name);
      places.set(name, at);
    }
    return at;
  };

  const text = atob(payload.mesh);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  const all = bytes.buffer;

  // One array of settings per mesh, made once.
  const meshes = new Map<string, { array: Handle | null; count: number }>();
  for (const [name, mesh] of Object.entries(payload.parts)) {
    if (!mesh) continue;
    const array = g.createVertexArray();
    g.bindVertexArray(array);
    g.bindBuffer(K('ARRAY_BUFFER'), g.createBuffer());
    g.bufferData(K('ARRAY_BUFFER'), new Float32Array(all, mesh.at, mesh.vertices * 6), K('STATIC_DRAW'));
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 2, K('FLOAT'), false, 24, 0);
    g.enableVertexAttribArray(1);
    g.vertexAttribPointer(1, 4, K('FLOAT'), false, 24, 8);
    if (mesh.movesAt !== undefined) {
      g.bindBuffer(K('ARRAY_BUFFER'), g.createBuffer());
      g.bufferData(K('ARRAY_BUFFER'), new Int16Array(all, mesh.movesAt, mesh.vertices * 20), K('STATIC_DRAW'));
      for (let i = 0; i < 5; i++) {
        g.enableVertexAttribArray(2 + i);
        g.vertexAttribPointer(2 + i, 4, K('SHORT'), false, 40, i * 8);
      }
    }
    g.bindBuffer(K('ELEMENT_ARRAY_BUFFER'), g.createBuffer());
    g.bufferData(K('ELEMENT_ARRAY_BUFFER'), new Uint16Array(all, mesh.indexAt, mesh.indices), K('STATIC_DRAW'));
    meshes.set(name, { array, count: mesh.indices });
  }
  g.bindVertexArray(null);
  // Meshes without movements read these.
  for (let i = 0; i < 5; i++) g.vertexAttrib4f(2 + i, 0, 0, 0, 0);

  const wrap = (near: string) => {
    const t = K('TEXTURE_2D');
    g.texParameteri(t, K('TEXTURE_MIN_FILTER'), K(near));
    g.texParameteri(t, K('TEXTURE_MAG_FILTER'), K(near));
    g.texParameteri(t, K('TEXTURE_WRAP_S'), K('CLAMP_TO_EDGE'));
    g.texParameteri(t, K('TEXTURE_WRAP_T'), K('CLAMP_TO_EDGE'));
  };
  // The lips' line and how far each shape opens: one row each, read point by point.
  const { count, step, at: seamAt } = payload.seam;
  const rows = new Float32Array(all, seamAt, count * 5);
  const line = new Float32Array(count * 8);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 4; j++) line[i * 4 + j] = rows[i * 5 + 1 + j] ?? 0;
    line[(count + i) * 4] = rows[i * 5] ?? 0;
  }
  g.activeTexture(K('TEXTURE0') + 5);
  g.bindTexture(K('TEXTURE_2D'), g.createTexture());
  g.texImage2D(K('TEXTURE_2D'), 0, K('RGBA32F'), count, 2, 0, K('RGBA'), K('FLOAT'), line);
  wrap('NEAREST');

  const textures = new Map<string, Handle | null>();
  let waiting = Object.keys(payload.textures).length;
  let refused = false;
  for (const [name, { image: source }] of Object.entries(payload.textures)) {
    const image = doc.createElement('img');
    image.onerror = () => {
      refused = true;
    };
    image.onload = () => {
      if (g.isContextLost()) return;
      const texture = g.createTexture();
      g.activeTexture(K('TEXTURE0'));
      g.bindTexture(K('TEXTURE_2D'), texture);
      g.pixelStorei(K('UNPACK_FLIP_Y_WEBGL'), false);
      g.pixelStorei(K('UNPACK_PREMULTIPLY_ALPHA_WEBGL'), false);
      g.pixelStorei(K('UNPACK_COLORSPACE_CONVERSION_WEBGL'), 0);
      g.texImage2D(K('TEXTURE_2D'), 0, K('RGBA'), K('RGBA'), K('UNSIGNED_BYTE'), image);
      wrap('LINEAR');
      textures.set(name, texture);
      waiting -= 1;
      // The first drawing is the slow one; it is done before the camera asks for it.
      if (waiting === 0) renderer.draw({ neu: 1, rel: 1 });
    };
    image.src = source;
  }

  type Tile = keyof typeof tiles;
  /** Tells the shader where a part of a picture lies; a part the face has not got lies nowhere. */
  const place = (map: string, box: string, name: Tile) => {
    const tile = tiles[name];
    const sheet = tile && payload.textures[tile.texture];
    if (!tile || !sheet) {
      g.uniform4f(u(map), 0, 0, 0, 0);
      g.uniform4f(u(box), 1, 1, 1, 1);
      return;
    }
    const [x, y, wide, high] = tile.rect;
    const [ax, ay, aw, ah] = tile.at;
    const sx = aw / wide / sheet.width;
    const sy = ah / high / sheet.height;
    g.uniform4f(u(map), sx, sy, ax / sheet.width - x * sx, ay / sheet.height - y * sy);
    g.uniform4f(
      u(box),
      (ax + 0.5) / sheet.width,
      (ay + 0.5) / sheet.height,
      (ax + aw - 0.5) / sheet.width,
      (ay + ah - 0.5) / sheet.height,
    );
  };
  const bind = (unit: number, name: Tile) => {
    g.activeTexture(K('TEXTURE0') + unit);
    g.bindTexture(K('TEXTURE_2D'), textures.get(tiles[name]?.texture ?? '') ?? null);
  };
  const shapes: Tile[] = ['closed', 'ah', 'oo', 'smile', 'ee', 'ff', 'rest'];
  shapes.forEach((name, i) => {
    place(`mS[${i}]`, `bS[${i}]`, name);
  });
  (['maskA', 'maskB', 'maskC'] as Tile[]).forEach((name, i) => {
    place(`mM[${i}]`, `bM[${i}]`, name);
  });
  (['tongue', 'teeth', 'lowerTeeth'] as Tile[]).forEach((name, i) => {
    place(`mI[${i}]`, `bI[${i}]`, name);
  });
  place('mW', 'bW', 'sheen');
  ['T', 'S', 'M', 'I', 'W', 'L'].forEach((name, i) => {
    g.uniform1i(u(name), i);
  });
  g.uniform4f(u('uView'), ...picture.view);
  g.uniform4f(u('uHead'), shape.axis, shape.chin, shape.pivot, shape.neck);
  g.uniform3f(u('uEyes'), ...shape.eyes);
  g.uniform3f(u('uLid'), shape.lidCurve[0], shape.lidCurve[1], shape.lidGate);
  g.uniform4f(u('uCorner'), ...shape.corner);
  g.uniform2f(u('uSmile'), ...shape.smileMask);
  g.uniform1f(u('nq'), shape.neutral);
  g.uniform1f(u('uStep'), step);
  g.uniform1f(u('uSoft'), 0.65);

  const soft = (from: number, to: number, x: number) => {
    const t = Math.min(Math.max((x - from) / (to - from), 0), 1);
    return t * t * (3 - 2 * t);
  };
  // Drawing only hands the work to the graphics chip. A mark left behind a frame says when it is really done;
  // it is asked for later and never waited for, so one slow moment costs nothing.
  let mark: Handle | null = null;
  let markedAt = 0;
  let asked = 0;
  const renderer: PictureRenderer = {
    canvas,
    ready: () => waiting === 0 && !refused,
    refused: () => refused,
    behind: () => asked > 4 && performance.now() - markedAt > 400,
    draw(pose) {
      if (g.isContextLost()) return false;
      if (waiting > 0) return true;
      const n = (name: keyof PicturePose) => Number(pose[name]) || 0;
      const [ah, oo, ee, ff, closed] = [n('ah'), n('oo'), n('ee'), n('ff'), n('closed')];
      g.useProgram(program);
      g.viewport(0, 0, width, height);
      g.clearColor(0, 0, 0, 0);
      g.clear(K('COLOR_BUFFER_BIT'));
      g.enable(K('BLEND'));
      g.blendFuncSeparate(K('SRC_ALPHA'), K('ONE_MINUS_SRC_ALPHA'), K('ONE'), K('ONE_MINUS_SRC_ALPHA'));
      const turned = Math.PI / 180;
      g.uniform3f(u('rot'), n('turn') * turned, n('nod') * turned, n('roll') * turned);
      g.uniform1f(u('br'), n('br'));
      g.uniform1f(u('NB'), n('neu') > 0 ? 1 : 0);
      const [lipAh, lipOo, lipEe, lipFf] = shape.lips;
      const lip = lipAh * ah + lipOo * oo + lipEe * ee + lipFf * ff;
      g.uniform1f(u('tsh'), 0.45 * (lip - lipAh));
      g.uniform1f(u('lsh'), lip - lipAh);
      g.uniform1f(u('lop'), tiles.lowerTeeth ? soft(3, 9, lip - 20) * (1 - Math.min(1, 1.2 * oo)) : 0);
      g.uniform1f(u('xsh'), shape.teethShift * Math.min(1, ff));
      bind(1, 'closed');
      bind(2, 'maskA');
      bind(3, 'cavity');
      bind(4, 'sheen');
      g.activeTexture(K('TEXTURE0'));
      const part = (
        mesh: string,
        tile: Tile,
        kind: 0 | 1 | 2 | 3,
        more: { sway?: number; gaze?: boolean; sheen?: boolean; shade?: number } = {},
      ) => {
        const shown = meshes.get(mesh);
        if (!shown || !tiles[tile]) return;
        bind(0, tile);
        place('mT', 'bT', tile);
        const on = kind > 0 ? 1 : 0;
        g.uniform4f(u('w'), closed * on, ah * on, oo * on, n('smile') * on);
        g.uniform4f(u('v'), ee * on, ff * on, n('mm') * on, n('brow') * on);
        g.uniform1f(u('rel'), n('rel') * on);
        g.uniform1f(u('neu'), n('neu') * on);
        g.uniform1f(u('eyes'), kind === 1 || kind === 2 ? 1 : 0);
        g.uniform1i(u('part'), kind);
        g.uniform2f(u('shift'), more.gaze ? n('gx') : 0, more.gaze ? n('gy') : 0);
        g.uniform1f(u('sway'), more.sway ?? 0);
        const move = more.sheen && tiles.sheen ? [6 * n('turn') + 0.5 * n('sway'), 6 * n('nod')] : [0, 0];
        g.uniform2f(u('SO'), move[0] ?? 0, move[1] ?? 0);
        const dark = (more.shade ?? 0) * shape.eyeShade;
        g.uniform3f(u('sh'), 1 - 0.56 * dark, 1 - 0.68 * dark, 1 - 0.75 * dark);
        g.bindVertexArray(shown.array);
        g.drawElements(K('TRIANGLES'), shown.count, K('UNSIGNED_SHORT'), 0);
      };
      const shade = soft(0.2, 0.72, closed);
      part('hair', 'hairBack', 0, { sway: n('sway') });
      part('body', 'body', 0);
      part('eyesL', 'eyes', 0, { shade });
      part('eyesR', 'eyes', 0, { shade });
      part('irisesL', 'irises', 0, { gaze: true, shade });
      part('irisesR', 'irises', 0, { gaze: true, shade });
      if (ah + oo + ee + ff > 0.001) part('mouth', 'cavity', 3);
      part('lower', 'head', 1);
      part('upper', 'head', 2);
      part('hair', 'hair', 0, { sway: n('sway'), sheen: true });
      g.bindVertexArray(null);
      if (mark && g.getSyncParameter(mark, K('SYNC_STATUS')) === K('SIGNALED')) {
        g.deleteSync(mark);
        mark = null;
      }
      asked += 1;
      if (!mark) {
        asked = 0;
        mark = g.fenceSync(K('SYNC_GPU_COMMANDS_COMPLETE'), 0);
        markedAt = performance.now();
        g.flush();
      }
      return true;
    },
  };
  return renderer;
}
