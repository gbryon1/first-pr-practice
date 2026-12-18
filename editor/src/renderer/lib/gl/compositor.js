// WebGL2 compositor: turns a scene (see ../scene.js) into a frame.
// The same code renders the live preview and every exported frame.
import { QUAD_VS, FULL_VS, LAYER_FS, EFFECT_FS, TRANSITION_FS, COMPOSITE_FS, COPY_FS, YUV_FS } from './shaders.js';
import { effectIndex, transitionIndex, maskIndex } from '../catalog.js';
import { placement } from '../geometry.js';
import { curvesActive, curveTable, hslActive, decodeLut } from '../color.js';

const BLEND = { normal: 0, screen: 1, multiply: 2, overlay: 3, lighten: 4, darken: 5, add: 6, difference: 7, softlight: 8 };

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0, 0, 0];
}

export class Compositor {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, depth: false, stencil: false,
    });
    if (!gl) throw new Error('WebGL2 is not available on this computer.');
    this.gl = gl;
    this.canvas = canvas;
    this.textures = new Map();
    this.fbos = new Map();
    this.frame = 0;
    this.progs = {
      layer: this.program(QUAD_VS, LAYER_FS),
      effect: this.program(FULL_VS, EFFECT_FS),
      transition: this.program(FULL_VS, TRANSITION_FS),
      composite: this.program(FULL_VS, COMPOSITE_FS),
      copy: this.program(FULL_VS, COPY_FS),
      yuv: this.program(FULL_VS, YUV_FS),
    };
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.blank = this.makeTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.blank);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this.blank3d = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.blank3d);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.curveTex = new Map();
    this.lutTex = new Map();
  }

  // ------------------------------------------------------------------ GL plumbing
  program(vs, fs) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Shader error: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Link error: ${gl.getProgramInfoLog(p)}`);
    return { p, loc: new Map() };
  }

  use(prog) {
    this.gl.useProgram(prog.p);
    this.cur = prog;
  }

  u(name) {
    const { cur } = this;
    if (!cur.loc.has(name)) cur.loc.set(name, this.gl.getUniformLocation(cur.p, name));
    return cur.loc.get(name);
  }

  set1f(n, v) { this.gl.uniform1f(this.u(n), v); }
  set1i(n, v) { this.gl.uniform1i(this.u(n), v); }
  set2f(n, a, b) { this.gl.uniform2f(this.u(n), a, b); }
  set3f(n, a, b, c) { this.gl.uniform3f(this.u(n), a, b, c); }
  set4f(n, a, b, c, d) { this.gl.uniform4f(this.u(n), a, b, c, d); }

  makeTexture() {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  fbo(name, w, h) {
    const gl = this.gl;
    let f = this.fbos.get(name);
    if (f && f.w === w && f.h === h) return f;
    if (f) { gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb); }
    const tex = this.makeTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    f = { name, fb, tex, w, h };
    this.fbos.set(name, f);
    return f;
  }

  target(f) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f ? f.fb : null);
    if (f) gl.viewport(0, 0, f.w, f.h);
    else gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  clear(r = 0, g = 0, b = 0, a = 0) {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.clearColor(r, g, b, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  bindTex(unit, tex) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  draw() { this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4); }

  /** Uploads a frame (video element, image, canvas or raw RGBA bytes) and returns its texture record. */
  upload(key, frame) {
    const gl = this.gl;
    let t = this.textures.get(key);
    if (!t) { t = { tex: this.makeTexture(), w: 0, h: 0, version: -1 }; this.textures.set(key, t); }
    t.used = this.frame;
    if (frame.version !== undefined && frame.version === t.version && t.w === frame.width && t.h === frame.height) return t;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (frame.data) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, frame.width, frame.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame.data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame.source);
    }
    t.w = frame.width;
    t.h = frame.height;
    t.version = frame.version;
    return t;
  }

  curveTexture(curves) {
    const key = JSON.stringify(curves);
    let t = this.curveTex.get(key);
    if (!t) {
      const gl = this.gl;
      t = this.makeTexture();
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curveTable(curves));
      if (this.curveTex.size > 64) { for (const v of this.curveTex.values()) gl.deleteTexture(v); this.curveTex.clear(); }
      this.curveTex.set(key, t);
    }
    return t;
  }

  lutTexture(lut) {
    let t = this.lutTex.get(lut.id);
    if (!t) {
      const gl = this.gl;
      t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, t);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
      // 3D uploads from typed arrays are refused while either of these is on (left on by video uploads).
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, lut.size, lut.size, lut.size, 0, gl.RGB, gl.UNSIGNED_BYTE, decodeLut(lut.data));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      this.lutTex.set(lut.id, t);
    }
    return t;
  }

  cached(key) {
    const t = this.textures.get(key);
    if (!t || !t.w) return null;
    t.used = this.frame;
    return t;
  }

  /** Frees textures not used for a while (deleted clips, finished exports). */
  gc(maxAge = 120) {
    for (const [k, t] of this.textures) {
      if (this.frame - t.used > maxAge) { this.gl.deleteTexture(t.tex); this.textures.delete(k); }
    }
  }

  // ------------------------------------------------------------------ geometry
  /** Matrix mapping the unit quad to target pixels for a layer, plus its on-screen size. */
  placement(layer, sw, sh, W, H, fitOverride) {
    return placement(layer, sw, sh, W, H, fitOverride);
  }

  // ------------------------------------------------------------------ passes
  drawLayerQuad(layer, src, matte, W, H, opts = {}) {
    const gl = this.gl;
    const pl = this.placement(layer, src.w, src.h, W, H, opts.fit);
    this.use(this.progs.layer);
    gl.uniformMatrix3fv(this.u('u_mat'), false, pl.mat);
    this.set2f('u_res', W, H);
    this.set1f('u_flip', 0);
    this.bindTex(0, src.tex);
    this.set1i('u_src', 0);
    this.bindTex(1, matte ? matte.tex : this.blank);
    this.set1i('u_matte', 1);
    this.set1i('u_hasMatte', matte && !opts.plain ? 1 : 0);
    this.set2f('u_srcSize', src.w, src.h);
    this.set2f('u_quadSize', Math.max(1, pl.w), Math.max(1, pl.h));
    this.set1f('u_opacity', opts.plain ? 1 : layer.opacity);
    const a = opts.plain ? {} : layer.adjust || {};
    this.set1f('u_bri', a.brightness || 0);
    this.set1f('u_con', a.contrast ?? 1);
    this.set1f('u_sat', a.saturation ?? 1);
    this.set1f('u_hue', a.hue || 0);
    this.set1f('u_temp', a.temperature || 0);
    this.set1f('u_tint', a.tint || 0);
    this.set1f('u_hi', a.highlights || 0);
    this.set1f('u_sh', a.shadows || 0);
    this.set1f('u_sharp', a.sharpen || 0);
    this.set1f('u_vig', a.vignette || 0);
    this.set1f('u_blur', opts.plain ? 0 : layer.blur || 0);
    const ch = !opts.plain && layer.chroma && layer.chroma.enabled ? layer.chroma : null;
    this.set1i('u_chroma', ch ? 1 : 0);
    if (ch) {
      this.set3f('u_key', ...hexToRgb(ch.color));
      this.set1f('u_sim', ch.similarity);
      this.set1f('u_smooth', ch.smoothness);
      this.set1f('u_spill', ch.spill);
    }
    const mk = !opts.plain && layer.mask && layer.mask.type !== 'none' ? layer.mask : null;
    this.set1i('u_mask', mk ? maskIndex[mk.type] || 0 : 0);
    if (mk) {
      this.set4f('u_mrect', mk.x, mk.y, mk.w, mk.h);
      this.set1f('u_mrot', mk.rotation || 0);
      this.set1f('u_mfeather', mk.feather || 0.001);
      this.set1i('u_minv', mk.invert ? 1 : 0);
      if (mk.type === 'pen') {
        const pts = (mk.points || []).slice(0, 24);
        const arr = new Float32Array(48);
        pts.forEach((p, i) => { arr[i * 2] = p.x; arr[i * 2 + 1] = p.y; });
        this.gl.uniform2fv(this.u('u_poly[0]'), arr);
        this.set1i('u_polyN', pts.length);
      }
    }
    // Pro colour
    const col = opts.plain ? {} : layer.color || {};
    const curves = curvesActive(col.curves) ? col.curves : null;
    this.set1i('u_hasCurve', curves ? 1 : 0);
    this.bindTex(2, curves ? this.curveTexture(curves) : this.blank);
    this.set1i('u_curve', 2);
    const hsl = hslActive(col.hsl) ? col.hsl : null;
    this.set1i('u_hasHsl', hsl ? 1 : 0);
    if (hsl) {
      const arr = new Float32Array(24);
      hsl.forEach((b, i) => { if (b) arr.set(b.slice(0, 3), i * 3); });
      gl.uniform3fv(this.u('u_hsl[0]'), arr);
    }
    const lut = col.lut && col.lut.data ? col.lut : null;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, lut ? this.lutTexture(lut) : this.blank3d);
    this.set1i('u_lut', 3);
    this.set1i('u_hasLut', lut ? 1 : 0);
    this.set1f('u_lutSize', lut ? lut.size : 2);
    this.set1f('u_lutAmt', lut ? lut.amount ?? 1 : 0);
    const rt = col.retouch || {};
    this.set1f('u_rSmooth', rt.smooth || 0);
    this.set1f('u_rBright', rt.brighten || 0);
    this.set1f('u_rEven', rt.even || 0);
    const rm = (layer.removals || []).filter((r) => r.enabled !== false).slice(0, 4);
    this.set1i('u_rmCount', rm.length);
    if (rm.length) {
      const MODES = { fill: 0, blur: 1, pixelate: 2 };
      const rects = new Float32Array(16);
      const modes = new Int32Array(4);
      const feathers = new Float32Array(4);
      rm.forEach((r, i) => {
        rects.set([r.x, r.y, r.w, r.h], i * 4);
        modes[i] = MODES[r.mode] ?? 0;
        feathers[i] = r.feather ?? 0.06;
      });
      gl.uniform4fv(this.u('u_rm[0]'), rects);
      gl.uniform1iv(this.u('u_rmMode[0]'), modes);
      gl.uniform1fv(this.u('u_rmFeather[0]'), feathers);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.draw();
    gl.disable(gl.BLEND);
  }

  copy(src, dst, { blur = 0, gain = 1, under = [0, 0, 0, 0], flip = false } = {}) {
    this.target(dst);
    this.use(this.progs.copy);
    this.set1f('u_flip', flip ? 1 : 0);
    this.bindTex(0, src.tex);
    this.set1i('u_tex', 0);
    this.set2f('u_texel', 1 / src.w, 1 / src.h);
    this.set1f('u_blur', blur);
    this.set1f('u_gain', gain);
    this.set4f('u_under', ...under);
    this.draw();
  }

  applyEffects(srcFbo, effects, layer, W, H, prefix) {
    if (!effects || !effects.length) return srcFbo;
    let src = srcFbo;
    let i = 0;
    for (const fx of effects) {
      const id = effectIndex[fx.type];
      if (id === undefined || fx.enabled === false) continue;
      const dst = this.fbo(`${prefix}_fx${i++ % 2}`, W, H);
      this.target(dst);
      this.clear();
      this.use(this.progs.effect);
      this.set1f('u_flip', 0);
      this.bindTex(0, src.tex);
      this.set1i('u_tex', 0);
      this.set1i('u_fx', id);
      this.set1f('u_amt', fx.amount ?? 0.6);
      this.set1f('u_t', (layer.lt || 0) * (fx.speed || 1));
      this.set1f('u_dur', layer.dur || 1);
      this.set2f('u_res', W, H);
      this.draw();
      src = dst;
    }
    return src;
  }

  /** One main-track clip: background, the clip itself, its effects. Returns an opaque framebuffer. */
  renderMain(layer, provider, W, H, name, background) {
    const src = this.sourceFor(layer, provider);
    const f = this.fbo(name, W, H);
    this.target(f);
    const bgColor = background && background.startsWith('#') ? hexToRgb(background) : [0, 0, 0];
    this.clear(bgColor[0], bgColor[1], bgColor[2], 1);
    if (!src) return f;
    const matte = this.matteFor(layer, provider);
    if (background === 'blur' && layer.fit !== 'cover') {
      const sw = Math.max(16, Math.round(W / 12));
      const sh = Math.max(16, Math.round(H / 12));
      const small = this.fbo(`${name}_bg`, sw, sh);
      this.target(small);
      this.clear(0, 0, 0, 1);
      this.drawLayerQuad(layer, src, null, sw, sh, { fit: 'cover', plain: true });
      // Blur at low resolution, then upscale with a single bilinear fetch per pixel.
      const blurred = this.fbo(`${name}_bg2`, sw, sh);
      this.copy(small, blurred, { blur: 1.6, gain: 0.7, under: [0, 0, 0, 1] });
      this.copy(blurred, f);
      this.target(f);
    }
    this.drawLayerQuad(layer, src, matte, W, H);
    let out = this.applyEffects(f, layer.effects, layer, W, H, name);
    if (layer.fade < 1) {
      const faded = this.fbo(`${name}_fade`, W, H);
      this.copy(out, faded, { gain: layer.fade, under: [0, 0, 0, 1] });
      out = faded;
    }
    return out;
  }

  sourceFor(layer, provider) {
    const frame = provider.frame(layer);
    if (frame && frame.stale) return this.cached(frame.key);
    if (!frame || !frame.width || !frame.height) return null;
    return this.upload(frame.key || layer.id, frame);
  }

  matteFor(layer, provider) {
    if (!layer.matteMediaId || !provider.matte) return null;
    const frame = provider.matte(layer);
    if (frame && frame.stale) return this.cached(frame.key);
    if (!frame || !frame.width) return null;
    return this.upload(`matte:${layer.id}`, frame);
  }

  /**
   * Renders a scene into an internal framebuffer of size W x H and returns it.
   * With toScreen, also draws it to the canvas (which should be W x H).
   */
  render(scene, provider, { W, H, background = 'black', toScreen = false }) {
    const gl = this.gl;
    this.frame += 1;
    let acc = this.fbo('accA', W, H);
    let other = this.fbo('accB', W, H);

    if (!scene.main.length) {
      this.target(acc);
      this.clear(0, 0, 0, 1);
    } else if (!scene.transition) {
      const m = this.renderMain(scene.main[0], provider, W, H, 'mainA', background);
      this.copy(m, acc);
    } else {
      const a = this.renderMain(scene.main[0], provider, W, H, 'mainA', background);
      const b = this.renderMain(scene.main[1], provider, W, H, 'mainB', background);
      this.target(acc);
      this.use(this.progs.transition);
      this.set1f('u_flip', 0);
      this.bindTex(0, a.tex);
      this.set1i('u_a', 0);
      this.bindTex(1, b.tex);
      this.set1i('u_b', 1);
      this.set1f('u_p', scene.transition.p);
      this.set1i('u_tr', transitionIndex[scene.transition.type] ?? 0);
      this.set2f('u_res', W, H);
      this.draw();
    }

    for (const layer of scene.layers) {
      const src = this.sourceFor(layer, provider);
      if (!src) continue;
      const lf = this.fbo('layer', W, H);
      this.target(lf);
      this.clear();
      this.drawLayerQuad(layer, src, this.matteFor(layer, provider), W, H);
      const done = this.applyEffects(lf, layer.effects, layer, W, H, 'layer');
      this.target(other);
      this.use(this.progs.composite);
      this.set1f('u_flip', 0);
      this.bindTex(0, acc.tex);
      this.set1i('u_dst', 0);
      this.bindTex(1, done.tex);
      this.set1i('u_src', 1);
      this.set1f('u_op', 1);
      this.set1i('u_mode', BLEND[layer.blend] || 0);
      this.draw();
      [acc, other] = [other, acc];
    }

    if (toScreen) {
      if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
      this.copy(acc, null, { flip: true });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return acc;
  }

  /** Reads a framebuffer back as top-down RGBA bytes. */
  read(f, out) {
    const gl = this.gl;
    const buf = out || new Uint8Array(f.w * f.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
    gl.readPixels(0, 0, f.w, f.h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return buf;
  }

  /**
   * Converts a W x H frame to planar yuv420p bytes on the GPU (2.7x less data than RGBA).
   * Returns null when the size can't be packed (width must be a multiple of 8, height even).
   */
  readYUV(f, out) {
    const gl = this.gl;
    if (f.w % 8 !== 0 || f.h % 2 !== 0) return null;
    const dst = this.fbo('yuv', f.w / 4, (f.h * 3) / 2);
    this.target(dst);
    this.use(this.progs.yuv);
    this.set1f('u_flip', 0);
    this.bindTex(0, f.tex);
    this.set1i('u_tex', 0);
    this.set1i('u_w', f.w);
    this.set1i('u_h', f.h);
    this.draw();
    const buf = out || new Uint8Array((f.w * f.h * 3) / 2);
    gl.readPixels(0, 0, dst.w, dst.h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return buf;
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.textures.values()) gl.deleteTexture(t.tex);
    for (const f of this.fbos.values()) { gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb); }
    this.textures.clear();
    this.fbos.clear();
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
}
