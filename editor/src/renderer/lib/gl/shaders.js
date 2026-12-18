// GLSL ES 3.00 shaders for the compositor. All textures and framebuffers hold premultiplied alpha,
// stored top-down (v = 0 is the top row of the image).

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
`;

const COMMON = `
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
vec3 unp(vec4 c) { return c.a > 0.0001 ? c.rgb / c.a : vec3(0.0); }
vec4 pre(vec3 rgb, float a) { return vec4(clamp(rgb, 0.0, 1.0) * a, a); }
vec3 hueRotate(vec3 c, float deg) {
  float a = radians(deg);
  float Y = dot(c, vec3(0.299, 0.587, 0.114));
  float I = dot(c, vec3(0.596, -0.274, -0.322));
  float Q = dot(c, vec3(0.211, -0.523, 0.312));
  float h = atan(Q, I) + a;
  float ch = sqrt(I * I + Q * Q);
  I = ch * cos(h); Q = ch * sin(h);
  return vec3(Y + 0.956 * I + 0.621 * Q, Y - 0.272 * I - 0.647 * Q, Y - 1.106 * I + 1.703 * Q);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
`;

// ------------------------------------------------------------------ vertex shaders
export const QUAD_VS = `${HEADER}
in vec2 a_pos;
uniform mat3 u_mat;     // unit quad -> target pixels (top-down)
uniform vec2 u_res;     // target size in pixels
uniform float u_flip;   // 1 when drawing to the screen
out vec2 v_uv;
void main() {
  vec3 p = u_mat * vec3(a_pos, 1.0);
  vec2 c = p.xy / u_res * 2.0 - 1.0;
  if (u_flip > 0.5) c.y = -c.y;
  gl_Position = vec4(c, 0.0, 1.0);
  v_uv = a_pos;
}`;

export const FULL_VS = `${HEADER}
in vec2 a_pos;
uniform float u_flip;
out vec2 v_uv;
void main() {
  vec2 c = a_pos * 2.0 - 1.0;
  if (u_flip > 0.5) c.y = -c.y;
  gl_Position = vec4(c, 0.0, 1.0);
  v_uv = a_pos;
}`;

// ------------------------------------------------------------------ layer: source -> placed, graded, keyed, masked
export const LAYER_FS = `${HEADER}${COMMON}
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform sampler2D u_matte;
uniform bool u_hasMatte;
uniform vec2 u_srcSize;
uniform vec2 u_quadSize;
uniform float u_opacity;
uniform float u_bri, u_con, u_sat, u_hue, u_temp, u_tint, u_hi, u_sh, u_sharp, u_blur, u_vig;
uniform bool u_chroma;
uniform vec3 u_key;
uniform float u_sim, u_smooth, u_spill;
uniform int u_mask;
uniform vec4 u_mrect;
uniform float u_mrot, u_mfeather;
uniform bool u_minv;

uniform int u_rmCount;
uniform vec4 u_rm[4];        // removal regions in clip uv: x, y, w, h
uniform int u_rmMode[4];     // 0 fill from surroundings, 1 blur, 2 pixelate
uniform float u_rmFeather[4];

vec4 R(vec2 uv) { return texture(u_src, uv); }

// Fills a rectangle from its border, like a soft delogo: each pixel mixes the nearest border
// samples on its row and column, weighted by distance, with the border band averaged to hide edges.
vec4 fillRegion(vec2 uv, vec4 r) {
  vec2 tx = 1.0 / u_srcSize;
  vec2 m = tx * 2.0;
  float x0 = r.x - m.x, x1 = r.x + r.z + m.x, y0 = r.y - m.y, y1 = r.y + r.w + m.y;
  vec4 L = vec4(0.0), Rr = vec4(0.0), T = vec4(0.0), B = vec4(0.0);
  for (int k = -2; k <= 2; k++) {
    float fk = float(k);
    vec2 dy = vec2(0.0, fk * tx.y * 2.0), dx = vec2(fk * tx.x * 2.0, 0.0);
    L += R(vec2(x0, uv.y) + dy - vec2(fk * fk * tx.x, 0.0));
    Rr += R(vec2(x1, uv.y) + dy + vec2(fk * fk * tx.x, 0.0));
    T += R(vec2(uv.x, y0) + dx - vec2(0.0, fk * fk * tx.y));
    B += R(vec2(uv.x, y1) + dx + vec2(0.0, fk * fk * tx.y));
  }
  vec2 px = uv * u_srcSize;
  float wl = 1.0 / (px.x - x0 * u_srcSize.x + 1.0);
  float wr = 1.0 / (x1 * u_srcSize.x - px.x + 1.0);
  float wt = 1.0 / (px.y - y0 * u_srcSize.y + 1.0);
  float wb = 1.0 / (y1 * u_srcSize.y - px.y + 1.0);
  return (L * wl + Rr * wr + T * wt + B * wb) / (5.0 * (wl + wr + wt + wb));
}

vec4 S(vec2 uv) {
  vec4 c = R(uv);
  for (int i = 0; i < 4; i++) {
    if (i >= u_rmCount) break;
    vec4 r = u_rm[i];
    vec2 lo = r.xy, hi = r.xy + r.zw;
    if (uv.x < lo.x || uv.y < lo.y || uv.x > hi.x || uv.y > hi.y) continue;
    vec4 f;
    if (u_rmMode[i] == 0) f = fillRegion(uv, r);
    else if (u_rmMode[i] == 1) {
      f = vec4(0.0);
      float radPx = max(6.0, 0.35 * min(r.z * u_srcSize.x, r.w * u_srcSize.y));
      for (int j = 0; j < 64; j++) {
        float fj = float(j);
        float a = fj * 2.39996;
        f += R(uv + vec2(cos(a), sin(a)) * radPx * sqrt((fj + 0.5) / 64.0) / u_srcSize);
      }
      f /= 64.0;
    } else {
      // Mosaic: each block is the average of its area (4x4 samples).
      vec2 cell = vec2(max(min(r.z * u_srcSize.x, r.w * u_srcSize.y) / 4.0, 8.0)) / u_srcSize;
      vec2 c0 = floor((uv - lo) / cell) * cell + lo;
      f = vec4(0.0);
      for (int a = 0; a < 4; a++) for (int b = 0; b < 4; b++) f += R(c0 + (vec2(float(a), float(b)) + 0.5) * cell / 4.0);
      f /= 16.0;
    }
    // Feather: blend in over the outer part of the box.
    vec2 d = min(uv - lo, hi - uv) * u_srcSize;
    float fe = max(u_rmFeather[i] * min(r.z * u_srcSize.x, r.w * u_srcSize.y), 0.001);
    c = mix(c, f, smoothstep(0.0, fe, min(d.x, d.y)));
  }
  return c;
}

vec2 cbcr(vec3 c) { return vec2(-0.169 * c.r - 0.331 * c.g + 0.5 * c.b, 0.5 * c.r - 0.419 * c.g - 0.081 * c.b); }

float sdHeart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot(p - vec2(0.25, 0.75), p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  vec2 a = p - vec2(0.0, 1.0);
  vec2 b = p - 0.5 * max(p.x + p.y, 0.0);
  return sqrt(min(dot(a, a), dot(b, b))) * sign(p.x - p.y);
}
float sdStar(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}

// Pro colour: curves (256x1 lookup), HSL per colour range, 3D LUT, skin retouch
uniform sampler2D u_curve;
uniform bool u_hasCurve;
uniform vec3 u_hsl[8];
uniform bool u_hasHsl;
uniform sampler3D u_lut;
uniform bool u_hasLut;
uniform float u_lutSize, u_lutAmt;
uniform float u_rSmooth, u_rBright, u_rEven;

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}

/** How skin-like a colour is (0..1), from its chroma in YCbCr. */
float skinness(vec3 c) {
  float cb = -0.169 * c.r - 0.331 * c.g + 0.5 * c.b + 0.5;
  float cr = 0.5 * c.r - 0.419 * c.g - 0.081 * c.b + 0.5;
  return smoothstep(0.30, 0.35, cb) * (1.0 - smoothstep(0.49, 0.53, cb)) * smoothstep(0.52, 0.55, cr) * (1.0 - smoothstep(0.67, 0.70, cr));
}

const float HSL_CENTERS[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 225.0, 270.0, 315.0);

vec3 proColor(vec3 rgb, vec2 uv) {
  if (u_hasHsl) {
    vec3 h = rgb2hsv(clamp(rgb, 0.0, 1.0));
    float deg = h.x * 360.0;
    float dh = 0.0, ds = 0.0, dl = 0.0;
    for (int i = 0; i < 8; i++) {
      float d = abs(mod(deg - HSL_CENTERS[i] + 180.0, 360.0) - 180.0);
      float w = max(0.0, 1.0 - d / 40.0) * smoothstep(0.04, 0.18, h.y);
      dh += w * u_hsl[i].x; ds += w * u_hsl[i].y; dl += w * u_hsl[i].z;
    }
    h.x = fract(h.x + dh * 25.0 / 360.0);
    h.y = clamp(h.y * (1.0 + ds), 0.0, 1.0);
    h.z = clamp(h.z * (1.0 + dl * 0.5), 0.0, 1.0);
    rgb = hsv2rgb(h);
  }
  if (u_hasCurve) {
    vec3 q = clamp(rgb, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
    rgb = vec3(texture(u_curve, vec2(q.r, 0.5)).r, texture(u_curve, vec2(q.g, 0.5)).g, texture(u_curve, vec2(q.b, 0.5)).b);
  }
  if (u_hasLut) {
    vec3 q = clamp(rgb, 0.0, 1.0) * ((u_lutSize - 1.0) / u_lutSize) + 0.5 / u_lutSize;
    rgb = mix(rgb, texture(u_lut, q).rgb, u_lutAmt);
  }
  return rgb;
}

/** Edge-preserving skin smoothing (a small bilateral filter, only where the colour looks like skin). */
vec3 retouch(vec3 rgb, vec2 uv) {
  float m = skinness(rgb);
  if (m < 0.01) return rgb;
  vec3 res = rgb;
  if (u_rSmooth > 0.001) {
    float r = 0.006 * max(u_srcSize.x, u_srcSize.y) * u_rSmooth;
    vec3 acc = rgb;
    float wsum = 1.0;
    for (int i = 0; i < 16; i++) {
      float fi = float(i);
      float ang = fi * 2.39996;
      vec2 o = vec2(cos(ang), sin(ang)) * r * sqrt((fi + 0.5) / 16.0) / u_srcSize;
      vec3 s = unp(texture(u_src, uv + o));
      float w = exp(-dot(s - rgb, s - rgb) * 40.0);
      acc += s * w;
      wsum += w;
    }
    res = mix(rgb, acc / wsum, m * min(1.0, u_rSmooth));
  }
  res += m * u_rBright * 0.12;
  res.r -= m * u_rEven * 0.05;
  res.g += m * u_rEven * 0.015;
  return res;
}

uniform vec2 u_poly[24];   // pen mask points in clip uv
uniform int u_polyN;

/** Pen mask: inside test by crossings, soft edge from the distance to the nearest segment. */
float penAlpha(vec2 uv) {
  vec2 P = uv * u_quadSize;
  bool inside = false;
  float dmin = 1e9;
  for (int i = 0; i < 24; i++) {
    if (i >= u_polyN) break;
    int j = i == 0 ? u_polyN - 1 : i - 1;
    vec2 a = u_poly[i] * u_quadSize;
    vec2 b = u_poly[j] * u_quadSize;
    if (((a.y > P.y) != (b.y > P.y)) && (P.x < (b.x - a.x) * (P.y - a.y) / (b.y - a.y) + a.x)) inside = !inside;
    vec2 pa = P - a;
    vec2 ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    dmin = min(dmin, length(pa - ba * h));
  }
  float fpx = max(u_mfeather * min(u_quadSize.x, u_quadSize.y), 0.75);
  float d = (inside ? -dmin : dmin) / fpx;
  float al = 1.0 - smoothstep(-1.0, 1.0, d);
  return u_minv ? 1.0 - al : al;
}

float maskAlpha(vec2 uv) {
  if (u_mask == 0) return 1.0;
  if (u_mask == 7) return u_polyN >= 3 ? penAlpha(uv) : 1.0;
  vec2 half_ = max(u_mrect.zw * u_quadSize * 0.5, vec2(1.0));
  vec2 p = (uv - u_mrect.xy) * u_quadSize;
  float a = radians(-u_mrot);
  p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
  float f = max(u_mfeather, 0.001);
  float d;
  if (u_mask == 1) d = p.y / (u_quadSize.y * 0.5);                       // linear: keep above the line
  else if (u_mask == 2) d = abs(p.y) / half_.y - 1.0;                    // mirror band
  else if (u_mask == 3) d = length(p / half_) - 1.0;                     // ellipse
  else if (u_mask == 4) { vec2 q = abs(p) / half_; d = max(q.x, q.y) - 1.0; }
  else if (u_mask == 5) { vec2 q = p / half_; d = sdHeart(vec2(q.x * 0.7, 0.55 - q.y * 0.7)) * 1.6; }
  else { vec2 q = p / half_; d = sdStar(vec2(q.x, -q.y), 1.0, 0.45); }
  float al = 1.0 - smoothstep(-f, f, d);
  return u_minv ? 1.0 - al : al;
}

void main() {
  vec2 uv = v_uv;
  vec4 c = S(uv);
  vec2 tx = 1.0 / u_srcSize;
  if (u_blur > 0.001) {
    float r = u_blur * 0.004 * max(u_srcSize.x, u_srcSize.y);
    vec4 acc = c;
    float n = 1.0;
    for (int i = 0; i < 24; i++) {
      float fi = float(i);
      float ang = fi * 2.39996;
      float rr = r * sqrt((fi + 0.5) / 24.0);
      acc += S(uv + vec2(cos(ang), sin(ang)) * rr * tx);
      n += 1.0;
    }
    c = acc / n;
  }
  if (u_sharp > 0.001) {
    vec4 nb = (S(uv + vec2(tx.x, 0.0)) + S(uv - vec2(tx.x, 0.0)) + S(uv + vec2(0.0, tx.y)) + S(uv - vec2(0.0, tx.y))) * 0.25;
    c = clamp(c + (c - nb) * u_sharp * 2.0, 0.0, 1.0);
  }
  float a = c.a;
  vec3 rgb = unp(c);

  if (u_chroma) {
    float d = distance(cbcr(rgb), cbcr(u_key)) * 1.4;
    float k = clamp((d - u_sim * 0.5) / max(u_smooth, 0.0001), 0.0, 1.0);
    float spill = (1.0 - clamp((d - u_sim * 0.5) / 0.25, 0.0, 1.0)) * u_spill;
    rgb = mix(rgb, vec3(luma(rgb)), spill);
    a *= k;
  }
  if (u_hasMatte) a *= texture(u_matte, uv).r;
  if (u_rSmooth > 0.001 || u_rBright > 0.001 || u_rEven > 0.001) rgb = retouch(rgb, uv);

  rgb = rgb * (1.0 + u_bri * 0.6) + u_bri * 0.08;
  rgb = (rgb - 0.5) * u_con + 0.5;
  rgb = mix(vec3(luma(rgb)), rgb, u_sat);
  if (abs(u_hue) > 0.01) rgb = hueRotate(rgb, u_hue);
  rgb += vec3(0.12, 0.02, -0.12) * u_temp + vec3(0.06, -0.1, 0.06) * u_tint;
  float l = luma(rgb);
  rgb += u_hi * 0.35 * smoothstep(0.45, 1.0, l) + u_sh * 0.35 * (1.0 - smoothstep(0.0, 0.55, l));
  if (u_vig > 0.001) {
    vec2 q = (uv - 0.5) * vec2(u_quadSize.x / u_quadSize.y, 1.0);
    rgb *= 1.0 - u_vig * smoothstep(0.25, 0.95, length(q) * 1.1);
  }
  rgb = proColor(rgb, uv);
  a *= maskAlpha(uv) * u_opacity;
  o = pre(rgb, a);
}`;

// ------------------------------------------------------------------ full-frame effects
export const EFFECT_FS = `${HEADER}${COMMON}
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform int u_fx;
uniform float u_amt, u_t, u_dur;
uniform vec2 u_res;

vec4 S(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_tex, uv);
}
float AR() { return u_res.x / u_res.y; }
vec2 zoomUV(vec2 uv, float z) { return (uv - 0.5) / z + 0.5; }
vec2 rotUV(vec2 uv, float a) {
  vec2 p = (uv - 0.5) * vec2(AR(), 1.0);
  p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
  return p / vec2(AR(), 1.0) + 0.5;
}
vec4 colorize(vec4 c, vec3 rgb) { return pre(rgb, c.a); }
float sobel(vec2 uv) {
  vec2 t = 1.0 / u_res;
  float tl = luma(S(uv + t * vec2(-1, -1)).rgb), tc = luma(S(uv + t * vec2(0, -1)).rgb), tr = luma(S(uv + t * vec2(1, -1)).rgb);
  float ml = luma(S(uv + t * vec2(-1, 0)).rgb), mr = luma(S(uv + t * vec2(1, 0)).rgb);
  float bl = luma(S(uv + t * vec2(-1, 1)).rgb), bc = luma(S(uv + t * vec2(0, 1)).rgb), br = luma(S(uv + t * vec2(1, 1)).rgb);
  float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
  float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
  return length(vec2(gx, gy));
}
vec4 blur(vec2 uv, float r) {
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    float fi = float(i);
    float ang = fi * 2.39996;
    acc += S(uv + vec2(cos(ang), sin(ang) * AR()) * r * sqrt((fi + 0.5) / 16.0));
  }
  return acc / 16.0;
}
float particles(vec2 uv, float t, float scale, float speed, float size, float slant) {
  vec2 p = uv * vec2(AR(), 1.0) * scale;
  p.y -= t * speed;
  p.x += p.y * slant;
  vec2 cell = floor(p);
  vec2 f = fract(p) - 0.5;
  float h = hash(cell);
  vec2 off = vec2(hash(cell + 3.1), hash(cell + 7.7)) - 0.5;
  return h > 0.6 ? smoothstep(size, size * 0.4, length(f - off * 0.6)) : 0.0;
}

void main() {
  vec2 uv = v_uv;
  float A = u_amt;
  float t = u_t;
  vec4 c = S(uv);
  switch (u_fx) {
    case 0: { float z = 1.0 + 0.35 * A * clamp(t / max(u_dur, 0.01), 0.0, 1.0); c = S(zoomUV(uv, z)); break; }
    case 1: { float z = 1.0 + 0.35 * A * (1.0 - clamp(t / max(u_dur, 0.01), 0.0, 1.0)); c = S(zoomUV(uv, z)); break; }
    case 2: {
      vec2 off = A * 0.02 * vec2(sin(t * 37.0) + sin(t * 23.0), cos(t * 29.0) + sin(t * 41.0)) * 0.5;
      c = S(zoomUV(uv, 1.0 + 0.06 * A) + off); break;
    }
    case 3: { float ph = fract(t * 1.2); float z = 1.0 + 0.12 * A * exp(-ph * 7.0); c = S(zoomUV(uv, z)); break; }
    case 4: { c = S(zoomUV(rotUV(uv, 0.09 * A * sin(t * 3.0)), 1.0 + 0.12 * A)); break; }
    case 5: { c = S(rotUV(uv, t * A * 3.14159)); break; }
    case 6: {
      vec2 off = vec2(0.012 * A, 0.0);
      vec4 r = S(uv + off), g = S(uv), b = S(uv - off);
      c = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a)); break;
    }
    case 7: {
      float tt = floor(t * 15.0);
      float row = floor(uv.y * 24.0);
      vec2 g = uv;
      if (hash(vec2(row, tt)) > 1.0 - 0.35 * A) g.x += (hash(vec2(tt, row + 1.0)) - 0.5) * 0.15 * A;
      float sh = 0.015 * A * step(0.5, hash(vec2(tt, 3.0)));
      vec4 m = S(g);
      c = vec4(S(g + vec2(sh, 0.0)).r, m.g, S(g - vec2(sh, 0.0)).b, m.a);
      if (hash(vec2(tt, row * 7.0)) > 1.0 - 0.04 * A) c.rgb = c.a - c.rgb;
      break;
    }
    case 8: { c.rgb *= 1.0 - 0.45 * A * (0.5 + 0.5 * sin(uv.y * 3.14159 * 360.0)); break; }
    case 9: {
      vec2 g = uv;
      g.x += sin(uv.y * 40.0 + t * 6.0) * 0.003 * A + (hash(vec2(floor(uv.y * 200.0), floor(t * 20.0))) - 0.5) * 0.004 * A;
      float band = smoothstep(0.0, 0.03, abs(uv.y - fract(t * 0.15) * 1.2 + 0.1));
      g.x += (1.0 - band) * 0.03 * A;
      vec4 m = S(g);
      vec3 rgb = vec3(unp(S(g + vec2(0.004 * A, 0.0))).r, unp(m).g, unp(S(g - vec2(0.004 * A, 0.0))).b);
      rgb = mix(rgb, vec3(luma(rgb)), 0.25 * A);
      rgb += (hash(uv * u_res + t) - 0.5) * 0.18 * A;
      rgb *= 1.0 - 0.2 * A * (0.5 + 0.5 * sin(uv.y * 3.14159 * 300.0));
      c = pre(rgb, m.a); break;
    }
    case 10: { c = colorize(c, unp(c) + (hash(uv * u_res + fract(t * 7.0) * 100.0) - 0.5) * 0.3 * A); break; }
    case 11: {
      vec3 rgb = unp(c);
      float l = luma(rgb);
      vec3 sep = vec3(l * 1.07, l * 0.86, l * 0.62) + 0.05;
      rgb = mix(rgb, sep, A);
      rgb *= 1.0 - 0.12 * A * hash(vec2(floor(t * 18.0), 1.0));
      rgb += (hash(uv * u_res + floor(t * 24.0)) - 0.5) * 0.2 * A;
      float sx = hash(vec2(floor(t * 12.0), 9.0));
      rgb *= 1.0 - 0.6 * A * smoothstep(0.0015, 0.0, abs(uv.x - sx)) * step(0.5, hash(vec2(floor(t * 12.0), 5.0)));
      vec2 q = uv - 0.5;
      rgb *= 1.0 - 0.6 * A * smoothstep(0.3, 0.75, length(q));
      c = colorize(c, rgb); break;
    }
    case 12: {
      vec3 rgb = unp(c);
      float on = step(0.5, fract(t * 2.5));
      rgb = mix(rgb, vec3(luma(rgb)), on * A);
      rgb *= 1.0 - 0.1 * A * hash(vec2(floor(t * 20.0), 2.0));
      c = colorize(c, rgb); break;
    }
    case 13: {
      float px = mix(2.0, 14.0, A) * max(u_res.y / 720.0, 0.5);
      vec2 g = (floor(uv * u_res / px) + 0.5) * px / u_res;
      vec4 m = S(g);
      float lv = 5.0;
      c = colorize(m, floor(unp(m) * lv + 0.5) / lv); break;
    }
    case 14: { float f = pow(max(0.0, sin(t * 6.2832 * 2.0)), 12.0) * A; c.rgb += vec3(f) * c.a; break; }
    case 15: {
      vec4 b = blur(uv, 0.02 * A);
      vec3 rgb = unp(c);
      vec3 g = unp(b) * smoothstep(0.4, 1.0, luma(unp(b)));
      c = colorize(c, 1.0 - (1.0 - rgb) * (1.0 - g * 1.2 * A)); break;
    }
    case 16: {
      vec2 p = uv - vec2(0.5 + 0.6 * sin(t * 0.7), 0.3 + 0.4 * cos(t * 0.5));
      float l = exp(-dot(p, p) * 3.0);
      vec3 leak = mix(vec3(1.0, 0.35, 0.1), vec3(1.0, 0.8, 0.3), 0.5 + 0.5 * sin(t));
      c.rgb += leak * l * 0.7 * A * c.a; break;
    }
    case 17: { vec2 g = uv; if (g.x > 0.5) g.x = 1.0 - g.x; c = S(mix(uv, g, step(0.01, A))); break; }
    case 18: { vec2 g = 0.5 - abs(uv - 0.5); g = g * 2.0; g = mix(uv, g, step(0.01, A)); c = S(g); break; }
    case 19: {
      vec2 p = (uv - 0.5) * vec2(AR(), 1.0);
      float r = length(p);
      p *= 1.0 + A * 0.8 * r * r;
      p *= 1.0 / (1.0 + A * 0.25);
      c = S(p / vec2(AR(), 1.0) + 0.5); break;
    }
    case 20: { vec2 g = uv; g.x += sin(uv.y * 18.0 + t * 4.0) * 0.012 * A; g.y += cos(uv.x * 14.0 + t * 3.0) * 0.008 * A; c = S(g); break; }
    case 21: {
      vec2 p = (uv - 0.5) * vec2(AR(), 1.0);
      float r = length(p);
      float ang = A * 4.0 * pow(max(0.0, 1.0 - r / 0.6), 2.0) * sin(t * 1.5 + 1.0);
      p = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * p;
      c = S(p / vec2(AR(), 1.0) + 0.5); break;
    }
    case 22: {
      float px = mix(1.0, 48.0, A) * max(u_res.y / 1080.0, 0.4);
      c = S((floor(uv * u_res / px) + 0.5) * px / u_res); break;
    }
    case 23: { c = colorize(c, mix(unp(c), 1.0 - unp(c), A)); break; }
    case 24: {
      vec3 rgb = unp(c);
      vec3 s = vec3(dot(rgb, vec3(0.393, 0.769, 0.189)), dot(rgb, vec3(0.349, 0.686, 0.168)), dot(rgb, vec3(0.272, 0.534, 0.131)));
      c = colorize(c, mix(rgb, s, A)); break;
    }
    case 25: { float lv = mix(12.0, 3.0, A); c = colorize(c, floor(unp(c) * lv + 0.5) / lv); break; }
    case 26: {
      float l = luma(unp(c));
      vec3 d = mix(vec3(0.18, 0.05, 0.45), vec3(1.0, 0.55, 0.25), l);
      c = colorize(c, mix(unp(c), d, A)); break;
    }
    case 27: {
      float l = luma(unp(c));
      vec3 h = l < 0.33 ? mix(vec3(0.0, 0.0, 0.3), vec3(0.6, 0.0, 0.8), l / 0.33)
        : l < 0.66 ? mix(vec3(0.6, 0.0, 0.8), vec3(1.0, 0.3, 0.0), (l - 0.33) / 0.33)
        : mix(vec3(1.0, 0.3, 0.0), vec3(1.0, 1.0, 0.6), (l - 0.66) / 0.34);
      c = colorize(c, mix(unp(c), h, A)); break;
    }
    case 28: {
      float e = sobel(uv);
      vec3 col = hsv2rgb(vec3(fract(uv.x * 0.5 + uv.y * 0.3 + t * 0.2), 0.8, 1.0));
      vec3 rgb = mix(unp(c) * (1.0 - A * 0.85), col, clamp(e * 2.0, 0.0, 1.0) * A);
      c = pre(rgb, max(c.a, clamp(e, 0.0, 1.0) * A)); break;
    }
    case 29: {
      float e = sobel(uv);
      vec3 sk = vec3(1.0 - clamp(e * 1.5, 0.0, 1.0));
      c = colorize(c, mix(unp(c), sk, A)); break;
    }
    case 30: { float bar = 0.125 * A; if (uv.y < bar || uv.y > 1.0 - bar) c = vec4(0.0, 0.0, 0.0, 1.0); break; }
    case 31: { c = S(fract(uv * 2.0)); break; }
    case 32: { c = S(fract(uv * 3.0)); break; }
    case 33: {
      float s = particles(uv, t, 12.0, 0.6, 0.12, 0.15) + particles(uv, t * 1.3, 20.0, 0.9, 0.1, -0.1) * 0.8 + particles(uv, t * 0.8, 7.0, 0.4, 0.14, 0.05);
      s *= A;
      c = vec4(c.rgb * (1.0 - s) + vec3(s), max(c.a, s)); break;
    }
    case 34: {
      vec2 p = uv * vec2(AR() * 60.0, 4.0);
      p.y -= t * 9.0;
      p.x += p.y * 0.08;
      vec2 cell = floor(p);
      vec2 f = fract(p);
      float h = hash(cell);
      float drop = step(0.85, h) * smoothstep(0.08, 0.0, abs(f.x - 0.5)) * smoothstep(0.0, 0.3, f.y) * smoothstep(1.0, 0.6, f.y);
      float s = drop * 0.6 * A;
      vec3 rgb = unp(c) * (1.0 - 0.15 * A);
      c = pre(rgb + vec3(s * 0.8), max(c.a, s)); break;
    }
    case 35: {
      vec4 acc = vec4(0.0);
      for (int i = 0; i < 16; i++) acc += S(zoomUV(uv, 1.0 + float(i) * 0.012 * A));
      c = acc / 16.0; break;
    }
    case 36: { c = colorize(c, mix(unp(c), hueRotate(unp(c), t * 120.0), A)); break; }
    case 37: {
      float cell = mix(14.0, 6.0, A) * max(u_res.y / 720.0, 0.5);
      vec2 p = uv * u_res / cell;
      vec2 ctr = (floor(p) + 0.5) * cell / u_res;
      vec4 m = S(ctr);
      float l = luma(unp(m));
      float d = length(fract(p) - 0.5);
      float dot_ = smoothstep(0.5 * sqrt(1.0 - l) + 0.05, 0.5 * sqrt(1.0 - l), d);
      vec3 rgb = mix(vec3(0.05), vec3(0.97, 0.95, 0.9), dot_);
      c = colorize(m, mix(unp(c), rgb * mix(vec3(1.0), unp(m) * 1.4, 0.4), A)); break;
    }
    case 38: {
      float k = 0.5 + 0.5 * sin(t * 8.0);
      vec2 off = (uv - 0.5) * 0.03 * A * k;
      vec4 r = S(uv + off), g = S(uv), b = S(uv - off);
      c = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a)); break;
    }
    case 39: {
      float n = hash(floor(uv * u_res / 2.0) + floor(t * 30.0) * 13.0);
      float roll = step(0.97, hash(vec2(floor(t * 4.0), 1.0)));
      vec3 rgb = mix(unp(c), vec3(n), A * (0.35 + 0.65 * roll));
      c = pre(rgb, max(c.a, A * 0.8)); break;
    }
    default: break;
  }
  o = c;
}`;

// ------------------------------------------------------------------ transitions between two opaque frames
export const TRANSITION_FS = `${HEADER}${COMMON}
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform float u_p;
uniform int u_tr;
uniform vec2 u_res;

const vec4 BLACK = vec4(0.0, 0.0, 0.0, 1.0);
bool inside(vec2 uv) { return uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0; }
vec4 A(vec2 uv) { return inside(uv) ? texture(u_a, uv) : BLACK; }
vec4 B(vec2 uv) { return inside(uv) ? texture(u_b, uv) : BLACK; }
vec2 mirrorUV(vec2 uv) { return 1.0 - abs(1.0 - mod(uv, 2.0)); }
vec4 Am(vec2 uv) { return texture(u_a, mirrorUV(uv)); }
vec4 Bm(vec2 uv) { return texture(u_b, mirrorUV(uv)); }
float AR() { return u_res.x / u_res.y; }
vec2 zoomUV(vec2 uv, float z) { return (uv - 0.5) / z + 0.5; }
vec2 rotUV(vec2 uv, float a) {
  vec2 p = (uv - 0.5) * vec2(AR(), 1.0);
  p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
  return p / vec2(AR(), 1.0) + 0.5;
}
float edge(float coord, float p, float w) { float e = mix(1.0 + w, -w, p); return smoothstep(e - w, e + w, coord); }
vec4 zblurA(vec2 uv, float z, float s) { vec4 acc = vec4(0.0); for (int i = 0; i < 12; i++) acc += Am(zoomUV(uv, z * (1.0 + float(i) * s))); return acc / 12.0; }
vec4 zblurB(vec2 uv, float z, float s) { vec4 acc = vec4(0.0); for (int i = 0; i < 12; i++) acc += Bm(zoomUV(uv, z * (1.0 + float(i) * s))); return acc / 12.0; }
vec4 discA(vec2 uv, float r) { vec4 acc = vec4(0.0); for (int i = 0; i < 16; i++) { float fi = float(i); float a = fi * 2.39996; acc += Am(uv + vec2(cos(a), sin(a) * AR()) * r * sqrt((fi + 0.5) / 16.0)); } return acc / 16.0; }
vec4 discB(vec2 uv, float r) { vec4 acc = vec4(0.0); for (int i = 0; i < 16; i++) { float fi = float(i); float a = fi * 2.39996; acc += Bm(uv + vec2(cos(a), sin(a) * AR()) * r * sqrt((fi + 0.5) / 16.0)); } return acc / 16.0; }
float sdHeart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot(p - vec2(0.25, 0.75), p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  vec2 a = p - vec2(0.0, 1.0);
  vec2 b = p - 0.5 * max(p.x + p.y, 0.0);
  return sqrt(min(dot(a, a), dot(b, b))) * sign(p.x - p.y);
}
float sdStar(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}

void main() {
  vec2 uv = v_uv;
  float p = clamp(u_p, 0.0, 1.0);
  float e = smoothstep(0.0, 1.0, p);
  float w = 0.02;
  vec2 q = (uv - 0.5) * vec2(AR(), 1.0);
  float mid = 1.0 - abs(p * 2.0 - 1.0);
  vec4 c;
  switch (u_tr) {
    case 0: c = mix(A(uv), B(uv), p); break;
    case 1: c = p < 0.5 ? mix(A(uv), BLACK, p * 2.0) : mix(BLACK, B(uv), p * 2.0 - 1.0); break;
    case 2: c = p < 0.5 ? mix(A(uv), vec4(1.0), p * 2.0) : mix(vec4(1.0), B(uv), p * 2.0 - 1.0); break;
    case 3: c = mix(A(uv), B(uv), smoothstep(0.4, 0.6, p)) + vec4(vec3(exp(-pow((p - 0.5) * 5.0, 2.0))), 0.0); break;
    case 4: { float n = hash(floor(uv * u_res / 3.0)); c = mix(A(uv), B(uv), smoothstep(n - 0.05, n + 0.05, p * 1.1 - 0.05)); break; }
    case 5: { float r = 0.04 * mid; c = mix(discA(uv, r), discB(uv, r), smoothstep(0.3, 0.7, p)); break; }
    case 6: c = mix(A(uv), B(uv), edge(uv.x, e, w)); break;
    case 7: c = mix(A(uv), B(uv), edge(1.0 - uv.x, e, w)); break;
    case 8: c = mix(A(uv), B(uv), edge(uv.y, e, w)); break;
    case 9: c = mix(A(uv), B(uv), edge(1.0 - uv.y, e, w)); break;
    case 10: c = uv.x >= 1.0 - e ? B(uv - vec2(1.0 - e, 0.0)) : A(uv); break;
    case 11: c = uv.x <= e ? B(uv + vec2(1.0 - e, 0.0)) : A(uv); break;
    case 12: c = uv.y >= 1.0 - e ? B(uv - vec2(0.0, 1.0 - e)) : A(uv); break;
    case 13: c = uv.y <= e ? B(uv + vec2(0.0, 1.0 - e)) : A(uv); break;
    case 14: c = uv.x >= 1.0 - e ? B(uv - vec2(1.0 - e, 0.0)) : A(uv + vec2(e, 0.0)); break;
    case 15: c = uv.x <= e ? B(uv + vec2(1.0 - e, 0.0)) : A(uv - vec2(e, 0.0)); break;
    case 16: c = uv.y >= 1.0 - e ? B(uv - vec2(0.0, 1.0 - e)) : A(uv + vec2(0.0, e)); break;
    case 17: c = uv.y <= e ? B(uv + vec2(0.0, 1.0 - e)) : A(uv - vec2(0.0, e)); break;
    case 18: {
      vec4 a = zblurA(uv, 1.0 + p * 3.0, 0.02 * mid);
      vec4 b = zblurB(uv, 1.0 + (1.0 - p) * 3.0, 0.02 * mid);
      c = mix(a, b, smoothstep(0.4, 0.6, p)); break;
    }
    case 19: {
      vec4 a = zblurA(uv, 1.0 - p * 0.6, 0.015 * mid);
      vec4 b = zblurB(uv, 0.4 + p * 0.6, 0.015 * mid);
      c = mix(a, b, smoothstep(0.4, 0.6, p)); break;
    }
    case 20: { float r = e * length(vec2(AR(), 1.0)) * 0.5; c = mix(B(uv), A(uv), smoothstep(r - w, r + w, length(q))); break; }
    case 21: { float r = (1.0 - e) * length(vec2(AR(), 1.0)) * 0.5; c = mix(A(uv), B(uv), smoothstep(r - w, r + w, length(q))); break; }
    case 22: { vec2 d = abs(uv - 0.5) * 2.0; float m = max(d.x, d.y); c = mix(B(uv), A(uv), smoothstep(e * 1.04 - w, e * 1.04 + w, m)); break; }
    case 23: { float ang = (atan(q.x, -q.y) + 3.14159) / 6.28318; c = mix(B(uv), A(uv), smoothstep(e - 0.01, e + 0.01, ang)); break; }
    case 24: c = mix(A(uv), B(uv), edge((uv.x + uv.y) * 0.5, e, w)); break;
    case 25: c = mix(B(uv), A(uv), smoothstep(e * 0.52 - w, e * 0.52 + w, abs(uv.x - 0.5))); break;
    case 26: c = mix(A(uv), B(uv), step(fract(uv.y * 10.0), e)); break;
    case 27: {
      vec2 cell = floor(uv * vec2(8.0 * AR() / 1.7778, 4.5));
      float d = hash(cell) * 0.5;
      float lp = clamp((p - d) / 0.5, 0.0, 1.0);
      c = mix(A(uv), B(uv), smoothstep(0.4, 0.6, lp)); break;
    }
    case 28: {
      float px = mix(1.0, 64.0, mid) * max(u_res.y / 1080.0, 0.4);
      vec2 g = (floor(uv * u_res / px) + 0.5) * px / u_res;
      c = mix(A(g), B(g), smoothstep(0.45, 0.55, p)); break;
    }
    case 29: {
      vec4 a = Am(zoomUV(rotUV(uv, -p * 3.14159), 1.0 / (1.0 + p * 1.5)));
      vec4 b = Bm(zoomUV(rotUV(uv, (1.0 - p) * 3.14159), 1.0 / (1.0 + (1.0 - p) * 1.5)));
      c = mix(a, b, smoothstep(0.35, 0.65, p)); break;
    }
    case 30: {
      float wA = max(1.0 - e, 0.0001);
      float x = (uv.x - 0.5) / wA + 0.5;
      c = abs(uv.x - 0.5) < wA * 0.5 ? mix(A(vec2(x, uv.y)), B(uv), e * 0.6) : B(uv); break;
    }
    case 31: {
      float tt = floor(p * 20.0);
      float row = floor(uv.y * 20.0);
      vec2 g = uv;
      g.x += (hash(vec2(row, tt)) - 0.5) * 0.3 * mid * step(0.5, hash(vec2(tt, row + 3.0)));
      float sh = 0.03 * mid;
      vec4 a = vec4(A(g + vec2(sh, 0.0)).r, A(g).g, A(g - vec2(sh, 0.0)).b, 1.0);
      vec4 b = vec4(B(g + vec2(sh, 0.0)).r, B(g).g, B(g - vec2(sh, 0.0)).b, 1.0);
      c = mix(a, b, step(0.5, p + (hash(vec2(tt, row)) - 0.5) * 0.3)); break;
    }
    case 32: {
      float d = length(q);
      vec2 g = uv + normalize(q + 0.0001) * sin(d * 40.0 - p * 30.0) * 0.03 * mid;
      c = mix(Am(g), Bm(g), smoothstep(0.3, 0.7, p)); break;
    }
    case 33: {
      float r = length(q);
      float ang = mid * 6.0 * pow(max(0.0, 1.0 - r / 0.8), 2.0);
      vec2 pp = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * q;
      vec2 g = pp / vec2(AR(), 1.0) + 0.5;
      c = mix(Am(g), Bm(g), smoothstep(0.35, 0.65, p)); break;
    }
    case 34: { float d = sdHeart(vec2(q.x, 0.45 - q.y) / max(e * 2.2, 0.0001)) ; c = mix(B(uv), A(uv), smoothstep(-0.02, 0.02, d)); break; }
    case 35: {
      vec4 a = zblurA(uv, 1.0 + p * 0.5, 0.04 * mid);
      vec4 b = zblurB(uv, 1.0 + (1.0 - p) * 0.5, 0.04 * mid);
      c = mix(a, b, p); break;
    }
    case 36: {
      vec2 off = mid * 0.04 * vec2(sin(p * 90.0), cos(p * 70.0));
      c = mix(Am(zoomUV(uv, 1.0 + 0.1 * mid) + off), Bm(zoomUV(uv, 1.0 + 0.1 * mid) + off), smoothstep(0.4, 0.6, p)); break;
    }
    case 37: {
      vec2 off = vec2(0.05 * mid, 0.0);
      vec4 a = vec4(A(uv + off).r, A(uv).g, A(uv - off).b, 1.0);
      vec4 b = vec4(B(uv + off).r, B(uv).g, B(uv - off).b, 1.0);
      c = mix(a, b, smoothstep(0.4, 0.6, p)); break;
    }
    case 38: {
      float n = hash(floor(uv * 40.0)) * 0.3 + luma(A(uv).rgb) * 0.7;
      float burn = smoothstep(p - 0.08, p, n);
      vec4 a = A(uv);
      vec3 glow = vec3(1.0, 0.45, 0.05) * (1.0 - smoothstep(0.0, 0.08, abs(n - p + 0.04))) * step(0.01, p) * step(p, 0.99);
      c = mix(B(uv), a, burn) + vec4(glow * 1.5, 0.0); break;
    }
    case 39: { float d = sdStar(vec2(q.x, -q.y) / max(e * 1.6, 0.0001), 1.0, 0.45); c = mix(B(uv), A(uv), smoothstep(-0.02, 0.02, d)); break; }
    default: c = mix(A(uv), B(uv), p); break;
  }
  o = vec4(clamp(c.rgb, 0.0, 1.0), 1.0);
}`;

// ------------------------------------------------------------------ composite with blend modes
export const COMPOSITE_FS = `${HEADER}${COMMON}
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_dst;
uniform sampler2D u_src;
uniform float u_op;
uniform int u_mode;

vec3 blendFn(vec3 s, vec3 d) {
  if (u_mode == 1) return 1.0 - (1.0 - s) * (1.0 - d);
  if (u_mode == 2) return s * d;
  if (u_mode == 3) return mix(2.0 * s * d, 1.0 - 2.0 * (1.0 - s) * (1.0 - d), step(0.5, d));
  if (u_mode == 4) return max(s, d);
  if (u_mode == 5) return min(s, d);
  if (u_mode == 6) return min(s + d, 1.0);
  if (u_mode == 7) return abs(s - d);
  if (u_mode == 8) return mix(d - (1.0 - 2.0 * s) * d * (1.0 - d), d + (2.0 * s - 1.0) * (sqrt(d) - d), step(0.5, s));
  return s;
}

void main() {
  vec4 d = texture(u_dst, v_uv);
  vec4 s = texture(u_src, v_uv) * u_op;
  if (u_mode == 0) { o = s + d * (1.0 - s.a); return; }
  vec3 cs = unp(s), cd = unp(d);
  vec3 b = blendFn(cs, cd);
  vec3 rgb = (1.0 - d.a) * s.rgb + (1.0 - s.a) * d.rgb + s.a * d.a * b;
  o = vec4(rgb, s.a + d.a * (1.0 - s.a));
}`;

// ------------------------------------------------------------------ copy (optionally blurred, darkened, over a colour)
export const COPY_FS = `${HEADER}
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_blur;
uniform float u_gain;
uniform vec4 u_under;
void main() {
  vec4 c;
  if (u_blur > 0.0) {
    c = vec4(0.0);
    float n = 0.0;
    for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) {
      float wgt = exp(-float(x * x + y * y) / 8.0);
      c += texture(u_tex, v_uv + vec2(float(x), float(y)) * u_texel * u_blur) * wgt;
      n += wgt;
    }
    c /= n;
  } else c = texture(u_tex, v_uv);
  c.rgb *= u_gain;
  o = c + u_under * (1.0 - c.a);
}`;

// ------------------------------------------------------------------ RGBA frame -> packed YUV 4:2:0 (BT.709, limited range)
// Output is a (W/4) x (1.5H) RGBA8 target whose bytes, read row by row, are exactly the planar yuv420p frame.
export const YUV_FS = `${HEADER}
out vec4 o;
uniform sampler2D u_tex;
uniform int u_w;
uniform int u_h;
vec3 rgbAt(int x, int y) { return texture(u_tex, (vec2(float(x), float(y)) + 0.5) / vec2(float(u_w), float(u_h))).rgb; }
vec3 rgbAvg(int cx, int cy) { return texture(u_tex, (vec2(float(cx * 2), float(cy * 2)) + 1.0) / vec2(float(u_w), float(u_h))).rgb; }
float byteAt(int i) {
  int ysize = u_w * u_h;
  int cw = u_w / 2;
  int csize = cw * (u_h / 2);
  if (i < ysize) {
    vec3 c = rgbAt(i % u_w, i / u_w);
    return (16.0 + 219.0 * dot(c, vec3(0.2126, 0.7152, 0.0722))) / 255.0;
  }
  int j = i - ysize;
  bool isV = j >= csize;
  if (isV) j -= csize;
  vec3 c = rgbAvg(j % cw, j / cw);
  float v = isV ? dot(c, vec3(0.5, -0.4542, -0.0458)) : dot(c, vec3(-0.1146, -0.3854, 0.5));
  return (128.0 + 224.0 * v) / 255.0;
}
void main() {
  int tx = int(gl_FragCoord.x);
  int ty = int(gl_FragCoord.y);
  int base = ty * u_w + tx * 4;
  o = vec4(byteAt(base), byteAt(base + 1), byteAt(base + 2), byteAt(base + 3));
}`;
