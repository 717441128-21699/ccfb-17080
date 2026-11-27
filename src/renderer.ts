import { SAFETY_LINE } from './core/constants.ts';
import { MAX_PARTICLES, P_ALIVE, P_COLOR, P_LIFE01, P_R, P_TYPE, P_X, P_Y, STRIDE } from './core/simulation.ts';

/** 相机纵轴覆盖的演出空域高度 m（收窄视野以保证粒子可见尺寸） */
const CAMERA_TOP = 150;

const PARTICLE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_pos;
layout(location=1) in float a_size;
layout(location=2) in float a_alpha;
layout(location=3) in vec4 a_color;
uniform vec2 u_worldScale;
uniform vec2 u_worldOffset;
uniform vec2 u_resolution;
out vec3 v_color;
out float v_alpha;
void main() {
  vec2 uv = a_pos * u_worldScale + u_worldOffset;
  // x 直接映射；世界 +y（高空）要落在屏幕上方（NDC +y），故 y 取反
  vec2 clip = vec2(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  gl_Position = vec4(clip.x, clip.y, 0.0, 1.0);
  // a_size 已是世界半径(米)；1 米在屏幕上的像素高 = 2 * worldScale.y * 屏幕高
  float pxPerMeter = 2.0 * u_worldScale.y * u_resolution.y;
  // 高空略放大，保证远处可见
  float perspective = clamp(1.18 - a_pos.y * 0.0011, 0.7, 1.18);
  gl_PointSize = max(4.0, a_size * pxPerMeter * perspective);
  v_color = a_color.rgb;
  v_alpha = a_alpha;
}`;

const PARTICLE_FRAG = `#version 300 es
precision highp float;
in vec3 v_color;
in float v_alpha;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float core = exp(-r2 * 9.0);
  float halo = exp(-r2 * 3.0) * 0.35;
  float intensity = (core + halo) * v_alpha;
  // 预乘颜色 + alpha=1，配合 (ONE,ONE) 纯加色，避免 FBO alpha 累积问题
  outColor = vec4(v_color * intensity, 1.0);
}`;

const QUAD_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const SKY_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform float u_safetyLineUV;
uniform float u_time;
out vec4 outColor;
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
void main() {
  vec3 top = vec3(0.012, 0.016, 0.045);
  vec3 mid = vec3(0.03, 0.03, 0.09);
  vec3 horizon = vec3(0.10, 0.05, 0.13);
  vec3 col = mix(horizon, mid, smoothstep(0.0, 0.45, v_uv.y));
  col = mix(col, top, smoothstep(0.4, 1.0, v_uv.y));
  vec2 grid = floor(v_uv * vec2(220.0, 140.0));
  float star = step(0.997, hash(grid));
  float tw = 0.5 + 0.5 * sin(u_time * 2.0 + hash(grid) * 40.0);
  col += vec3(0.8, 0.85, 1.0) * star * tw * 0.5;
  vec2 mp = vec2(0.82, 0.82);
  float md = distance(v_uv, mp);
  col += vec3(1.0, 0.97, 0.85) * smoothstep(0.045, 0.035, md) * 0.9;
  col += vec3(1.0, 0.95, 0.8) * smoothstep(0.09, 0.05, md) * 0.12;
  float ground = smoothstep(0.02, 0.0, v_uv.y);
  col = mix(col, vec3(0.02, 0.022, 0.03), ground);
  // 远处观众灯火
  float lamps = step(0.985, hash(floor(v_uv * vec2(300.0, 40.0))));
  col += vec3(1.0, 0.8, 0.4) * lamps * smoothstep(0.05, 0.0, v_uv.y) * 0.6;
  float line = abs(v_uv.y - u_safetyLineUV) < 0.0018 ? 1.0 : 0.0;
  col = mix(col, vec3(1.0, 0.35, 0.2), line * 0.75);
  outColor = vec4(col, 1.0);
}`;

const TEX_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_fade;
uniform float u_flipY;
out vec4 outColor;
void main() {
  vec2 uv = mix(v_uv, vec2(v_uv.x, 1.0 - v_uv.y), u_flipY);
  vec4 c = texture(u_tex, uv);
  // 纯 RGB 加色工作流：FBO 底为不透明黑，只衰减颜色，alpha 恒为 1
  outColor = vec4(c.rgb * u_fade, 1.0);
}`;

export class FireworksRenderer {
  private gl: WebGL2RenderingContext;
  private particleProgram: WebGLProgram;
  private skyProgram: WebGLProgram;
  private texProgram: WebGLProgram;
  private quadVao: WebGLVertexArrayObject;
  private particleVao: WebGLVertexArrayObject;
  private particleBuffer: WebGLBuffer;
  private fbo: WebGLFramebuffer[] = [];
  private tex: WebGLTexture[] = [];
  private width = 1;
  private height = 1;
  private front = 0;
  private cpuBuffer = new Float32Array(MAX_PARTICLES * 8);
  private worldScale: [number, number] = [0.003, 0.003];
  private worldOffset: [number, number] = [0.5, 0];
  private safetyLineUV = 0.25;
  private startTime = performance.now();
  private palette: [number, number, number][] = [[1, 1, 1]];

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.particleProgram = this.link(PARTICLE_VERT, PARTICLE_FRAG);
    this.skyProgram = this.link(QUAD_VERT, SKY_FRAG);
    this.texProgram = this.link(QUAD_VERT, TEX_FRAG);
    this.quadVao = this.makeQuadVao();
    const pv = this.makeParticleVao();
    this.particleVao = pv.vao;
    this.particleBuffer = pv.buffer;
    this.resize();
    this.setWorld(0, CAMERA_TOP, SAFETY_LINE);
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error('着色器编译失败: ' + gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    gl.attachShader(p, this.compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('程序链接失败: ' + gl.getProgramInfoLog(p));
    }
    return p;
  }

  private makeQuadVao(): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    return vao;
  }

  private makeParticleVao(): { vao: WebGLVertexArrayObject; buffer: WebGLBuffer } {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.cpuBuffer.byteLength, gl.DYNAMIC_DRAW);
    const stride = 8 * 4;
    // 布局：pos(vec2)@0 size(f32)@8 alpha(f32)@12 color(vec4)@16，全 4 字节对齐无空洞
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, 2 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 4 * 4);
    return { vao, buffer };
  }

  private makeTarget(): { tex: WebGLTexture; fbo: WebGLFramebuffer } {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo };
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (w === this.width && h === this.height) return;
    const gl = this.gl;
    this.canvas.width = w;
    this.canvas.height = h;
    this.width = w;
    this.height = h;
    this.tex.forEach((t) => gl.deleteTexture(t));
    this.fbo.forEach((f) => gl.deleteFramebuffer(f));
    this.tex = [];
    this.fbo = [];
    for (let i = 0; i < 2; i++) {
      const t = this.makeTarget();
      this.tex.push(t.tex);
      this.fbo.push(t.fbo);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.setWorld(0, CAMERA_TOP, SAFETY_LINE);
  }

  /**
   * 世界坐标 → 裁剪空间。纵轴固定看 [0, viewTop] 的演出空域；
   * x 半宽按画布宽高比由纵轴推出，保证米是正方形，世界 x=0 居中。
   */
  setWorld(_viewWidth: number, viewTop: number, safetyLine: number): void {
    const aspect = this.width / this.height;
    const sy = 1 / viewTop;
    const sx = sy / aspect; // 米在 x、y 上等比
    this.worldScale = [sx, sy];
    this.worldOffset = [0.5, 0];
    // 安全线在屏幕上的 v 坐标
    this.safetyLineUV = safetyLine * sy;
  }

  setPalette(p: [number, number, number][]): void {
    if (p.length) this.palette = p;
  }

  render(simParticles: Float32Array, count: number): void {
    const gl = this.gl;
    this.resize();
    const t = (performance.now() - this.startTime) / 1000;

    // 1) 旧画面衰减进后台纹理（形成火星拖尾）
    const back = 1 - this.front;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[back]);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.texProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[this.front]);
    gl.uniform1i(gl.getUniformLocation(this.texProgram, 'u_tex'), 0);
    gl.uniform1f(gl.getUniformLocation(this.texProgram, 'u_fade'), 0.86);
    gl.uniform1f(gl.getUniformLocation(this.texProgram, 'u_flipY'), 0);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2) 后台纹理上叠加新粒子（加色）
    const packed = this.packParticles(simParticles, count);
    if (packed > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindVertexArray(this.particleVao);
      gl.useProgram(this.particleProgram);
      gl.uniform2fv(gl.getUniformLocation(this.particleProgram, 'u_worldScale'), this.worldScale);
      gl.uniform2fv(gl.getUniformLocation(this.particleProgram, 'u_worldOffset'), this.worldOffset);
      gl.uniform2f(gl.getUniformLocation(this.particleProgram, 'u_resolution'), this.width, this.height);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.cpuBuffer.subarray(0, packed * 8));
      gl.drawArrays(gl.POINTS, 0, packed);
      gl.disable(gl.BLEND);
    }

    // 3) 屏幕：天空底 + 粒子层
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.skyProgram);
    gl.uniform1f(gl.getUniformLocation(this.skyProgram, 'u_safetyLineUV'), this.safetyLineUV);
    gl.uniform1f(gl.getUniformLocation(this.skyProgram, 'u_time'), t);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 粒子层底色为黑，直接加色合成到天空上，避免 alpha 累积把粒子压暗
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.texProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[back]);
    gl.uniform1i(gl.getUniformLocation(this.texProgram, 'u_tex'), 0);
    gl.uniform1f(gl.getUniformLocation(this.texProgram, 'u_fade'), 1.0);
    gl.uniform1f(gl.getUniformLocation(this.texProgram, 'u_flipY'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);

    this.front = back;
  }

  private packParticles(src: Float32Array, count: number): number {
    let w = 0;
    let packed = 0;
    for (let i = 0; i < MAX_PARTICLES && packed < count; i++) {
      const o = i * STRIDE;
      if (src[o + P_ALIVE] < 0.5) continue;
      const colorIdx = Math.min(this.palette.length - 1, Math.max(0, Math.round(src[o + P_COLOR])));
      const c = this.palette[colorIdx] ?? [1, 1, 1];
      const type = src[o + P_TYPE];
      // 视觉半径已在仿真侧按米给定，这里只给火星一点提亮放大
      const sizeBoost = type === 2 ? 1.25 : 1.0;
      const alpha = Math.min(1, src[o + P_LIFE01] * (type === 2 ? 0.85 : 1));
      // pos(2) size(1) alpha(1) color(vec4: rgb+占位)，与 VAO 指针对齐
      this.cpuBuffer[w++] = src[o + P_X];
      this.cpuBuffer[w++] = src[o + P_Y];
      this.cpuBuffer[w++] = src[o + P_R] * sizeBoost;
      this.cpuBuffer[w++] = alpha;
      this.cpuBuffer[w++] = c[0];
      this.cpuBuffer[w++] = c[1];
      this.cpuBuffer[w++] = c[2];
      this.cpuBuffer[w++] = 1;
      packed++;
    }
    return packed;
  }

  clear(): void {
    const gl = this.gl;
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[i]);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}
