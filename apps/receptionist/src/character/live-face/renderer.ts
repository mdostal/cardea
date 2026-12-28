// Draws the live face with WebGL inside the Meet page (PANT-3170). Morphs are blended on the CPU, only
// for the vertices they move, and the result goes to an offscreen canvas the camera copies each frame.
//
// `createFaceRenderer` runs inside the page: it is sent as source text, so it uses nothing from outside
// its own body. The few WebGL and DOM types it needs are declared here, since this package does not
// build against the DOM library.
import type { FacePose } from './driver.js';
import type { LiveFacePayload } from './payload.js';

interface GlShader {
  readonly __shader: unique symbol;
}
interface GlProgram {
  readonly __program: unique symbol;
}
interface GlBuffer {
  readonly __buffer: unique symbol;
}
interface GlTexture {
  readonly __texture: unique symbol;
}
interface GlLocation {
  readonly __location: unique symbol;
}
interface Gl {
  readonly VERTEX_SHADER: number;
  readonly FRAGMENT_SHADER: number;
  readonly COMPILE_STATUS: number;
  readonly LINK_STATUS: number;
  readonly ARRAY_BUFFER: number;
  readonly ELEMENT_ARRAY_BUFFER: number;
  readonly STATIC_DRAW: number;
  readonly DYNAMIC_DRAW: number;
  readonly FLOAT: number;
  readonly UNSIGNED_INT: number;
  readonly TRIANGLES: number;
  readonly DEPTH_TEST: number;
  readonly CULL_FACE: number;
  readonly BLEND: number;
  readonly ONE: number;
  readonly ONE_MINUS_SRC_ALPHA: number;
  readonly COLOR_BUFFER_BIT: number;
  readonly DEPTH_BUFFER_BIT: number;
  readonly TEXTURE_2D: number;
  readonly TEXTURE0: number;
  readonly RGBA: number;
  readonly UNSIGNED_BYTE: number;
  readonly TEXTURE_MIN_FILTER: number;
  readonly TEXTURE_MAG_FILTER: number;
  readonly TEXTURE_WRAP_S: number;
  readonly TEXTURE_WRAP_T: number;
  readonly LINEAR: number;
  readonly CLAMP_TO_EDGE: number;
  readonly UNPACK_FLIP_Y_WEBGL: number;
  readonly UNPACK_PREMULTIPLY_ALPHA_WEBGL: number;
  createShader(type: number): GlShader | null;
  shaderSource(shader: GlShader, source: string): void;
  compileShader(shader: GlShader): void;
  getShaderParameter(shader: GlShader, name: number): unknown;
  getShaderInfoLog(shader: GlShader): string | null;
  createProgram(): GlProgram | null;
  attachShader(program: GlProgram, shader: GlShader): void;
  linkProgram(program: GlProgram): void;
  getProgramParameter(program: GlProgram, name: number): unknown;
  useProgram(program: GlProgram): void;
  getAttribLocation(program: GlProgram, name: string): number;
  getUniformLocation(program: GlProgram, name: string): GlLocation | null;
  createBuffer(): GlBuffer | null;
  bindBuffer(target: number, buffer: GlBuffer | null): void;
  bufferData(target: number, data: Float32Array | Uint32Array, usage: number): void;
  bufferSubData(target: number, offset: number, data: Float32Array): void;
  enableVertexAttribArray(index: number): void;
  disableVertexAttribArray(index: number): void;
  vertexAttribPointer(
    index: number,
    size: number,
    type: number,
    normalized: boolean,
    stride: number,
    offset: number,
  ): void;
  vertexAttrib2f(index: number, x: number, y: number): void;
  uniformMatrix4fv(location: GlLocation | null, transpose: boolean, value: Float32Array): void;
  uniform4f(location: GlLocation | null, x: number, y: number, z: number, w: number): void;
  uniform1f(location: GlLocation | null, x: number): void;
  uniform1i(location: GlLocation | null, x: number): void;
  enable(cap: number): void;
  disable(cap: number): void;
  depthMask(flag: boolean): void;
  blendFunc(src: number, dst: number): void;
  viewport(x: number, y: number, w: number, h: number): void;
  clearColor(r: number, g: number, b: number, a: number): void;
  clear(mask: number): void;
  drawElements(mode: number, count: number, type: number, offset: number): void;
  createTexture(): GlTexture | null;
  bindTexture(target: number, texture: GlTexture | null): void;
  activeTexture(unit: number): void;
  texParameteri(target: number, name: number, value: number): void;
  pixelStorei(name: number, value: number | boolean): void;
  texImage2D(target: number, level: number, internal: number, format: number, type: number, source: FaceImage): void;
  getExtension(name: string): unknown;
  isContextLost(): boolean;
}
export interface FaceCanvas {
  width: number;
  height: number;
  getContext(kind: 'webgl2' | 'webgl', options: Record<string, boolean>): unknown;
}
interface FaceImage {
  onload: (() => void) | null;
  src: string;
}
export interface FaceDocument {
  createElement(tag: 'canvas'): FaceCanvas;
  createElement(tag: 'img'): FaceImage;
}

export interface FaceRenderer {
  /** The canvas the face is drawn on, transparent around the head. */
  readonly canvas: FaceCanvas;
  /** Draws one frame; false when the GL context is gone and the camera should use stills. */
  draw(pose: FacePose): boolean;
}

/** Builds the renderer for one face, or returns undefined when the page has no WebGL. */
export function createFaceRenderer(
  doc: FaceDocument,
  payload: LiveFacePayload,
  width: number,
  height: number,
): FaceRenderer | undefined {
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const options = { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: true };
  let gl = canvas.getContext('webgl2', options) as Gl | null;
  if (!gl) {
    gl = canvas.getContext('webgl', options) as Gl | null;
    if (gl && !gl.getExtension('OES_element_index_uint')) gl = null;
  }
  if (!gl) return undefined;
  const g: Gl = gl;

  const bytes = (b64: string) => {
    const text = atob(b64);
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
    return out.buffer;
  };
  const floats = (b64: string) => new Float32Array(bytes(b64));
  const uints = (b64: string) => new Uint32Array(bytes(b64));

  const VERTEX = `
attribute float aHead;
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec2 aUv;
uniform mat4 uModel;
uniform mat4 uViewProjection;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  float weight = clamp(aHead, 0.0, 1.0);
  vNormal = mix(aNormal, (uModel * vec4(aNormal, 0.0)).xyz, weight);
  vUv = aUv;
  vec4 pos = vec4(aPosition, 1.0);
  gl_Position = uViewProjection * mix(pos, uModel * pos, weight);
}`;
  const FRAGMENT = `
precision mediump float;
varying vec3 vNormal;
varying vec2 vUv;
uniform vec4 uColor;
uniform sampler2D uTexture;
uniform float uTextured;
uniform float uCutoff;
void main() {
  vec4 base = uColor;
  if (uTextured > 0.5) base *= texture2D(uTexture, vUv);
  if (base.a < uCutoff) discard;
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  float key = max(dot(n, normalize(vec3(-0.35, 0.45, 0.82))), 0.0);
  float fill = max(dot(n, normalize(vec3(0.6, 0.1, 0.6))), 0.0);
  float rim = pow(1.0 - max(n.z, 0.0), 3.0);
  vec3 lit = base.rgb * (0.34 + 0.62 * key + 0.18 * fill) + vec3(0.06) * rim;
  gl_FragColor = vec4(lit * base.a, base.a);
}`;
  const shader = (type: number, source: string) => {
    const s = g.createShader(type);
    if (!s) return undefined;
    g.shaderSource(s, source);
    g.compileShader(s);
    return g.getShaderParameter(s, g.COMPILE_STATUS) ? s : undefined;
  };
  const vs = shader(g.VERTEX_SHADER, VERTEX);
  const fs = shader(g.FRAGMENT_SHADER, FRAGMENT);
  const program = g.createProgram();
  if (!vs || !fs || !program) return undefined;
  g.attachShader(program, vs);
  g.attachShader(program, fs);
  g.linkProgram(program);
  if (!g.getProgramParameter(program, g.LINK_STATUS)) return undefined;
  g.useProgram(program);
  const aHead = g.getAttribLocation(program, 'aHead');
  const aPosition = g.getAttribLocation(program, 'aPosition');
  const aNormal = g.getAttribLocation(program, 'aNormal');
  const aUv = g.getAttribLocation(program, 'aUv');
  const uModel = g.getUniformLocation(program, 'uModel');
  const uViewProjection = g.getUniformLocation(program, 'uViewProjection');
  const uColor = g.getUniformLocation(program, 'uColor');
  const uTexture = g.getUniformLocation(program, 'uTexture');
  const uTextured = g.getUniformLocation(program, 'uTextured');
  const uCutoff = g.getUniformLocation(program, 'uCutoff');

  // Textures upload once their image decodes; until then the part draws in its base colour.
  const textures: (GlTexture | undefined)[] = payload.textures.map(() => undefined);
  payload.textures.forEach((url, i) => {
    const image = doc.createElement('img');
    image.onload = () => {
      if (g.isContextLost()) return;
      const texture = g.createTexture();
      if (!texture) return;
      g.bindTexture(g.TEXTURE_2D, texture);
      g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, image);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
      textures[i] = texture;
    };
    image.src = url;
  });

  const parts = payload.primitives.map((p) => {
    const base = floats(p.positions);
    const indices = uints(p.indices);
    const position = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, position);
    g.bufferData(g.ARRAY_BUFFER, base, g.DYNAMIC_DRAW);
    const normal = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, normal);
    g.bufferData(g.ARRAY_BUFFER, floats(p.normals), g.STATIC_DRAW);
    let uv: GlBuffer | null = null;
    if (p.uvs) {
      uv = g.createBuffer();
      g.bindBuffer(g.ARRAY_BUFFER, uv);
      g.bufferData(g.ARRAY_BUFFER, floats(p.uvs), g.STATIC_DRAW);
    }
    let head: GlBuffer | null = null;
    if (p.headWeights) {
      head = g.createBuffer();
      g.bindBuffer(g.ARRAY_BUFFER, head);
      g.bufferData(g.ARRAY_BUFFER, floats(p.headWeights), g.STATIC_DRAW);
    }
    const index = g.createBuffer();
    g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, index);
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, indices, g.STATIC_DRAW);
    return {
      p,
      head,
      base,
      work: new Float32Array(base),
      position,
      normal,
      uv,
      index,
      count: indices.length,
      dirty: false,
    };
  });
  const morphs = payload.morphs.map((m) => ({
    part: m.primitive,
    indices: uints(m.indices),
    deltas: floats(m.deltas),
  }));
  /** Morph weights applied to the vertex buffers now, to skip the work when nothing moved. */
  const applied = new Float32Array(morphs.length);
  const wanted = new Float32Array(morphs.length);

  const applyMorphs = (weights: Record<string, number>) => {
    wanted.fill(0);
    for (const [control, binds] of Object.entries(payload.controls)) {
      const w = weights[control] ?? 0;
      if (!binds || w <= 0) continue;
      for (const bind of binds) wanted[bind.morph] = (wanted[bind.morph] ?? 0) + w * bind.weight;
    }
    let changed = false;
    for (let m = 0; m < morphs.length; m++) {
      if (Math.abs((wanted[m] ?? 0) - (applied[m] ?? 0)) > 1e-3) changed = true;
    }
    if (!changed) return;
    // Put back every vertex a morph moved last frame, then add this frame's morphs.
    for (let m = 0; m < morphs.length; m++) {
      const morph = morphs[m];
      const part = morph ? parts[morph.part] : undefined;
      if (!morph || !part || (applied[m] ?? 0) === 0) continue;
      for (const v of morph.indices) {
        part.work[v * 3] = part.base[v * 3] ?? 0;
        part.work[v * 3 + 1] = part.base[v * 3 + 1] ?? 0;
        part.work[v * 3 + 2] = part.base[v * 3 + 2] ?? 0;
      }
      part.dirty = true;
    }
    for (let m = 0; m < morphs.length; m++) {
      const morph = morphs[m];
      const part = morph ? parts[morph.part] : undefined;
      const w = wanted[m] ?? 0;
      applied[m] = w;
      if (!morph || !part || w === 0) continue;
      const { indices, deltas } = morph;
      for (let k = 0; k < indices.length; k++) {
        const v = (indices[k] ?? 0) * 3;
        part.work[v] = (part.work[v] ?? 0) + (deltas[k * 3] ?? 0) * w;
        part.work[v + 1] = (part.work[v + 1] ?? 0) + (deltas[k * 3 + 1] ?? 0) * w;
        part.work[v + 2] = (part.work[v + 2] ?? 0) + (deltas[k * 3 + 2] ?? 0) * w;
      }
      part.dirty = true;
    }
    for (const part of parts) {
      if (!part.dirty) continue;
      g.bindBuffer(g.ARRAY_BUFFER, part.position);
      g.bufferSubData(g.ARRAY_BUFFER, 0, part.work);
      part.dirty = false;
    }
  };

  // Column-major 4x4 matrices.
  const mul = (a: Float32Array, b: Float32Array) => {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += (a[k * 4 + r] ?? 0) * (b[c * 4 + k] ?? 0);
        out[c * 4 + r] = s;
      }
    }
    return out;
  };
  const translate = (x: number, y: number, z: number) =>
    new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  const rotate = (axis: 'x' | 'y' | 'z', degrees: number) => {
    const r = (degrees * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    if (axis === 'x') return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
    if (axis === 'y') return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
    return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  };

  const [cx, cy, cz] = payload.frame.center;
  const radius = payload.frame.radius;
  const fov = (24 * Math.PI) / 180;
  // The radius fills a little over three quarters of the tile's height, leaving room for the name bar.
  const distance = (radius * 1.3) / Math.tan(fov / 2);
  const f = 1 / Math.tan(fov / 2);
  const near = Math.max(distance - radius * 6, distance * 0.05);
  const far = distance + radius * 6;
  const aspect = width / height;
  const projection = new Float32Array([
    f / aspect,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    (far + near) / (near - far),
    -1,
    0,
    0,
    (2 * far * near) / (near - far),
    0,
  ]);
  // Looking down -Z from in front of the face; the frame centre sits above the middle of the tile.
  const viewProjection = mul(projection, translate(-cx, -cy + radius * 0.22, -cz - distance));
  // The head turns around a point near the neck, below and behind the frame centre.
  const pivot: [number, number, number] = payload.headPivot ?? [cx, cy - radius * 0.55, cz - radius * 0.15];
  const opaque = parts.filter((part) => part.p.alpha !== 'blend');
  const blended = parts.filter((part) => part.p.alpha === 'blend');

  const drawPart = (part: (typeof parts)[number]) => {
    if (part.head) {
      g.bindBuffer(g.ARRAY_BUFFER, part.head);
      g.enableVertexAttribArray(aHead);
      g.vertexAttribPointer(aHead, 1, g.FLOAT, false, 0, 0);
    } else {
      // Without a rig the whole model turns. Otherwise unbound parts stay still.
      g.disableVertexAttribArray(aHead);
      g.vertexAttrib2f(aHead, payload.headPivot ? 0 : 1, 0);
    }
    g.bindBuffer(g.ARRAY_BUFFER, part.position);
    g.enableVertexAttribArray(aPosition);
    g.vertexAttribPointer(aPosition, 3, g.FLOAT, false, 0, 0);
    g.bindBuffer(g.ARRAY_BUFFER, part.normal);
    g.enableVertexAttribArray(aNormal);
    g.vertexAttribPointer(aNormal, 3, g.FLOAT, false, 0, 0);
    if (aUv >= 0) {
      if (part.uv) {
        g.bindBuffer(g.ARRAY_BUFFER, part.uv);
        g.enableVertexAttribArray(aUv);
        g.vertexAttribPointer(aUv, 2, g.FLOAT, false, 0, 0);
      } else {
        g.disableVertexAttribArray(aUv);
        g.vertexAttrib2f(aUv, 0, 0);
      }
    }
    const texture = part.p.texture === undefined ? undefined : textures[part.p.texture];
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, texture ?? null);
    g.uniform1i(uTexture, 0);
    g.uniform1f(uTextured, texture && part.uv ? 1 : 0);
    // Factors are linear; the canvas is sRGB, so lift them the way a texture's colours already are.
    const [r, gr, b, a] = part.p.color;
    g.uniform4f(uColor, r ** (1 / 2.2), gr ** (1 / 2.2), b ** (1 / 2.2), a);
    g.uniform1f(uCutoff, part.p.alpha === 'mask' ? part.p.alphaCutoff : part.p.alpha === 'blend' ? 0.004 : -1);
    g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, part.index);
    g.drawElements(g.TRIANGLES, part.count, g.UNSIGNED_INT, 0);
  };

  return {
    canvas,
    draw(pose: FacePose) {
      if (g.isContextLost()) return false;
      applyMorphs(pose.weights);
      const turn = mul(rotate('y', pose.yaw), mul(rotate('x', -pose.pitch), rotate('z', pose.roll)));
      const model = mul(translate(pivot[0], pivot[1], pivot[2]), mul(turn, translate(-pivot[0], -pivot[1], -pivot[2])));
      g.viewport(0, 0, width, height);
      g.clearColor(0, 0, 0, 0);
      g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
      g.enable(g.DEPTH_TEST);
      g.disable(g.CULL_FACE);
      g.useProgram(program);
      g.uniformMatrix4fv(uModel, false, model);
      g.uniformMatrix4fv(uViewProjection, false, viewProjection);
      g.disable(g.BLEND);
      g.depthMask(true);
      for (const part of opaque) drawPart(part);
      if (blended.length > 0) {
        g.enable(g.BLEND);
        g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
        g.depthMask(false);
        for (const part of blended) drawPart(part);
        g.depthMask(true);
      }
      return true;
    },
  };
}
