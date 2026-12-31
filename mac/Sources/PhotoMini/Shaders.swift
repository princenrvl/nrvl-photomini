// Everything the graphics chip runs. Colours are premultiplied, like on the canvas of the first version.
let shaderSource = """
#include <metal_stdlib>
using namespace metal;
struct U { float2 size, o, ux, uy; float4 uv, colour, a, b, c, d; };
struct V { float4 at [[position]]; float2 uv; };
vertex V corner(uint i [[vertex_id]], constant U &u [[buffer(0)]]) {
  float2 c = float2(i & 1, i >> 1), p = u.o + u.ux * c.x + u.uy * c.y;
  return { float4(p.x / u.size.x * 2 - 1, 1 - p.y / u.size.y * 2, 0, 1), u.uv.xy + c * u.uv.zw };
}
constexpr sampler smooth(filter::linear, mip_filter::linear, address::clamp_to_edge);
constexpr sampler blocky(filter::nearest, address::clamp_to_edge);
constexpr sampler clear(filter::linear, address::clamp_to_zero);

fragment float4 picture(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> t [[texture(0)]]) { return t.sample(smooth, v.uv, bias(-.4)) * u.colour; }
fragment float4 blocks(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> t [[texture(0)]]) { return t.sample(blocky, v.uv) * u.colour; }
fragment float4 fill(V v [[stage_in]], constant U &u [[buffer(0)]]) { return u.colour; }
// Everything the picture does not cover. a: where it starts, b: its size.
fragment float4 outside(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> t [[texture(0)]]) {
  float2 q = (v.at.xy - u.a.xy) / u.b.xy, off = abs(q - .5);
  return float4(max(off.x, off.y) > .5 ? 1 : 1 - t.sample(smooth, q).a);
}
static float ease(float t) { t = saturate(t); return 1 - t * t * (3 - 2 * t); }
fragment float4 linear(V v [[stage_in]], constant U &u [[buffer(0)]]) { float2 d = u.b.xy - u.a.xy; return float4(ease(dot(v.at.xy - u.a.xy, d) / dot(d, d))); }
fragment float4 radial(V v [[stage_in]], constant U &u [[buffer(0)]]) { float d = length((v.at.xy - u.a.xy) / u.b.xy); return float4(ease((d - u.b.z) / (1 - u.b.z))); }
fragment float4 vertical(V v [[stage_in]], constant U &u [[buffer(0)]]) { return mix(u.a, u.b, saturate(v.uv.y)); }
fragment float4 checks(V v [[stage_in]], constant U &u [[buffer(0)]]) { uint2 c = uint2(v.at.xy / u.a.x); return float4(float3((c.x + c.y) & 1 ? .886 : .737), 1); }
// Blur first, then this: grows or shrinks a mask with rounded corners.
fragment float4 harden(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> t [[texture(0)]]) { return float4(saturate(t.sample(blocky, v.uv).a * 8 + u.a.x)); }
// Stacks a faint picture on itself until it is solid.
fragment float4 stack(V v [[stage_in]], texture2d<float> t [[texture(0)]]) { float4 c = t.sample(blocky, v.uv); for (int i = 0; i < 3; i++) c *= 2 - c.a; return c; }
// Film colour plus a light contour, so a mask shows even on a photo of the same colour.
fragment float4 film(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> t [[texture(0)]]) {
  float2 d = u.a.x / u.size; float here = t.sample(clear, v.uv).a, clearness = 1;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) if (x || y) clearness *= 1 - t.sample(clear, v.uv + float2(x, y) * d).a;
  float line = (1 - clearness) * (1 - here); float4 c = float4(u.colour.rgb, 1) * here * u.colour.a;
  return float4(line) + c * (1 - line);
}
static float dust(int2 p) {
  uint h = uint(p.x) * 374761393u + uint(p.y) * 668265263u;
  h = (h ^ (h >> 13)) * 1274126177u;
  return float((h ^ (h >> 16)) & 65535u) / 65535;
}
static float grain(float2 p) {
  p -= .5; int2 i = int2(floor(p)); float2 f = p - floor(p); f = f * f * (3 - 2 * f);
  return mix(mix(dust(i), dust(i + int2(1, 0)), f.x), mix(dust(i + int2(0, 1)), dust(i + 1), f.x), f.y) - .5;
}
// a: sharpness, coloured, size of the table, grain. b: blur, texture, dehaze. c: colour of the haze. d: grains across and down.
// colour: where the photo lies.
fragment float4 grade(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> photo [[texture(0)]], texture2d<float> mask [[texture(1)]], texture2d<float> soft [[texture(2)]], texture3d<float> table [[texture(3)]], texture2d<float> middle [[texture(4)]], texture2d<float> haze [[texture(5)]]) {
  float4 p = photo.sample(blocky, v.uv), s = soft.sample(blocky, v.uv);
  if (p.a == 0) return float4(0);
  float3 from = p.rgb / p.a, blurred = s.a > 0 ? s.rgb / s.a : from, c = u.a.x < 0 ? mix(from, blurred, u.b.x) : from + (from - blurred) * u.a.x;
  float2 at = (v.at.xy - u.colour.xy) / u.colour.zw;
  if (u.b.y != 0) {
    // Strong edges are left alone, so no bright lines appear around things.
    float4 m = middle.sample(blocky, v.uv); float3 d = from - (m.a > 0 ? m.rgb / m.a : from); float e = dot(d, float3(.3, .59, .11));
    c += d * exp(-60 * e * e) * u.b.y;
  }
  c = saturate(c);
  if (u.b.z > 0) c = saturate((c - u.c.rgb) / max(.25, 1 - .9 * u.b.z * haze.sample(smooth, at).r) + u.c.rgb);
  else if (u.b.z < 0) c = mix(c, u.c.rgb, -u.b.z * (.25 + .5 * haze.sample(smooth, at).r));
  if (u.a.y > 0) c = table.sample(clear, c * (u.a.z - 1) / u.a.z + .5 / u.a.z).rgb;
  if (u.a.w > 0) { float l = dot(c, float3(.3, .59, .11)); c = saturate(c + grain(at * u.d.xy) * u.a.w * (.35 + .65 * (1 - abs(2 * l - 1)))); }
  return float4(mix(from, c, mask.sample(blocky, v.uv).a) * p.a, p.a);
}
// Lens blur. Samples lie on a disc, bright spots weigh more so they open into circles, and anything outside the mask is
// left out so the subject does not smear into its background. a.x: radius.
fragment float4 lens(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> photo [[texture(0)]], texture2d<float> mask [[texture(1)]]) {
  float here = mask.sample(smooth, v.uv).a, r = u.a.x * here, all = 0, lod = max(0., log2(max(1e-6, r * 1.8 / sqrt(160.))));
  float3 sum = 0;
  for (int i = 0; i < 160; i++) {
    float f = (i + .5) / 160, a = i * 2.39996323;
    float2 at = v.uv + float2(cos(a), sin(a)) * sqrt(f) * r / u.size;
    float4 c = photo.sample(smooth, at, level(lod));
    if (c.a == 0) continue;
    c.rgb /= c.a;
    float bright = dot(c.rgb, float3(.2126, .7152, .0722)), w = (1 + 30 * pow(bright, 6)) * (mask.sample(smooth, at, level(0)).a * .98 + .02) * c.a;
    sum += c.rgb * w; all += w;
  }
  float4 own = photo.sample(smooth, v.uv, level(0));
  float shown = smoothstep(0, .22, here) * own.a;
  return float4((all > 0 ? sum / all : own.rgb) * shown, shown);
}
static float lum(float3 c) { return dot(c, float3(.3, .59, .11)); }
static float3 withLum(float3 c, float l) {
  c += l - lum(c); float n = min3(c.r, c.g, c.b), x = max3(c.r, c.g, c.b);
  if (n < 0) c = l + (c - l) * l / (l - n);
  if (x > 1) c = l + (c - l) * (1 - l) / (x - l);
  return c;
}
// How a second photo mixes with the first (W3C compositing rules). a: kind, strength.
fragment float4 mingle(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> under [[texture(0)]], texture2d<float> over [[texture(1)]]) {
  float4 d = under.sample(blocky, v.uv), s = over.sample(blocky, v.uv) * u.a.y;
  float3 b = d.a > 0 ? d.rgb / d.a : 0, c = s.a > 0 ? s.rgb / s.a : 0, m = c;
  switch (int(u.a.x)) {
    case 1: m = b + c - b * c; break;
    case 2: m = b * c; break;
    case 3: m = select(1 - 2 * (1 - b) * (1 - c), 2 * b * c, b <= .5); break;
    case 4: { float3 e = select(sqrt(b), ((16 * b - 12) * b + 4) * b, b <= .25); m = select(b + (2 * c - 1) * (e - b), b - (1 - 2 * c) * b * (1 - b), c <= .5); break; }
    case 5: m = withLum(b, lum(c)); break;
    case 6: m = withLum(c, lum(b)); break;
  }
  return float4((1 - d.a) * s.rgb + (1 - s.a) * d.rgb + s.a * d.a * m, s.a + d.a * (1 - s.a));
}
// Straightens and tilts. colour, a, b hold the rows of the matrix from frame to photo.
fragment float4 bend(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> photo [[texture(0)]]) {
  float3 p = float3(v.at.xy, 1), q = float3(dot(u.colour.xyz, p), dot(u.a.xyz, p), dot(u.b.xyz, p));
  float2 size = float2(photo.get_width(), photo.get_height()), at = q.xy / q.z / size, off = (abs(at - .5) - .5) * size;
  return max(off.x, off.y) > 1 ? float4(0) : photo.sample(smooth, at, level(0));
}
// A still picture that moves with depth. a: shift, zoom.
fragment float4 move(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> photo [[texture(0)]], texture2d<float> near [[texture(1)]]) {
  float2 at = (v.uv - .5) / u.a.z + .5, from = at;
  // Walks from the nearest layer to the farthest and stops at the first one that covers this spot.
  for (float layer = 1; layer > 0; layer -= 1. / 48) { from = at - u.a.xy * (layer - .5); if (near.sample(smooth, from, level(0)).r >= layer) break; }
  return float4(photo.sample(smooth, saturate(from), level(0)).rgb, 1);
}
fragment float4 lighter(V v [[stage_in]], constant U &u [[buffer(0)]], texture2d<float> t [[texture(0)]]) {
  float4 c = 0; for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) c = max(c, t.sample(smooth, v.uv + float2(x, y) * u.a.x / u.size)); return c;
}
"""
