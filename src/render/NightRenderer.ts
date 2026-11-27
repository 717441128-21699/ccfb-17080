// WebGL2 夜空渲染器：星空背景 + 点精灵火星粒子（加法混合，alpha 衰减做拖尾）
import { SAFE_BURST_HEIGHT } from '../game/data';

export interface Particle {
  x: number; y: number;
  r: number; g: number; b: number;
  /** 像素尺寸 */
  size: number;
  /** 透明度 0~1 */
  alpha: number;
}

const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aColor;
layout(location=2) in float aSize;
uniform vec3 uViewport;   // 世界坐标视口（水平半宽，底 y，顶 y）
uniform float uPixelRatio;
out vec4 vColor;
void main() {
  float nx = aPos.x / uViewport.x;
  float ny = (aPos.y - uViewport.y) / (uViewport.z - uViewport.y) * 2.0 - 1.0;
  gl_Position = vec4(nx, ny, 0.0, 1.0);
  gl_PointSize = aSize * uPixelRatio;
  vColor = aColor;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  // 中心亮核 + 边缘柔光
  float core = smoothstep(0.25, 0.0, r2);
  float glow = exp(-r2 * 10.0) * 0.6;
  float a = (core * 0.8 + glow) * vColor.a;
  // 色调映射，防止过曝成死白
  vec3 c = vColor.rgb * (1.0 - exp(-vColor.rgb * 2.2));
  outColor = vec4(c * a, a);
}`;

const BG_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
out vec2 vNdc;
void main() {
  vNdc = aPos;
  gl_Position = vec4(aPos, 0.999, 1.0);
}`;

const BG_FRAG = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform float uTime;
uniform vec2 uRes;
out vec4 outColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  float t = clamp(vNdc.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 horizon = vec3(0.045, 0.05, 0.11);
  vec3 zenith  = vec3(0.006, 0.008, 0.03);
  vec3 col = mix(horizon, zenith, pow(t, 0.8));

  // 星星：固定网格 + 哈希亮度，轻微闪烁
  vec2 grid = (vNdc * 0.5 + 0.5) * vec2(220.0, 130.0);
  vec2 cell = floor(grid);
  vec2 f = fract(grid) - 0.5;
  float h = hash(cell);
  float star = step(0.985, h);
  float tw = 0.6 + 0.4 * sin(uTime * (1.5 + h * 3.0) + h * 40.0);
  float sd = smoothstep(0.12, 0.0, length(f));
  col += vec3(0.8, 0.85, 1.0) * star * sd * tw * 0.9;

  // 地平线暖光（县城灯会）
  float glow2 = exp(-pow((vNdc.y + 0.85) * 3.2, 2.0));
  col += vec3(0.12, 0.07, 0.03) * glow2;

  outColor = vec4(col, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('着色器编译失败: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('程序链接失败: ' + gl.getProgramInfoLog(p));
  }
  return p;
}

export interface Camera {
  /** 世界坐标水平半宽（米） */
  halfWidth: number;
  bottomY: number;
  topY: number;
}

export class NightRenderer {
  readonly gl: WebGL2RenderingContext;
  private partProg: WebGLProgram;
  private bgProg: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private quadVao: WebGLVertexArrayObject;
  private capacity: number;
  private count = 0;
  private data: Float32Array;
  private uPart: Record<string, WebGLUniformLocation | null>;
  private uBg: Record<string, WebGLUniformLocation | null>;
  private startTime = performance.now();
  camera: Camera = { halfWidth: 120, bottomY: -12, topY: 190 };

  constructor(canvas: HTMLCanvasElement, capacity = 20000) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, premultipliedAlpha: false,
    });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.capacity = capacity;

    this.partProg = program(gl, VERT, FRAG);
    this.bgProg = program(gl, BG_VERT, BG_FRAG);
    this.uPart = {
      viewport: gl.getUniformLocation(this.partProg, 'uViewport'),
      pixelRatio: gl.getUniformLocation(this.partProg, 'uPixelRatio'),
    };
    this.uBg = {
      time: gl.getUniformLocation(this.bgProg, 'uTime'),
      res: gl.getUniformLocation(this.bgProg, 'uRes'),
    };

    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer()!;
    // 每粒子 7 float：x,y,r,g,b,size,alpha
    this.data = new Float32Array(capacity * 7);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    const stride = 7 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 2 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 6 * 4);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE); // 加法混合
  }

  resize(): void {
    const c = this.gl.canvas as HTMLCanvasElement;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(c.clientWidth * dpr));
    const h = Math.max(1, Math.floor(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  /** 世界坐标 → 画布像素坐标（供 DOM 叠加层使用） */
  worldToScreen(x: number, y: number): [number, number] {
    const c = this.gl.canvas as HTMLCanvasElement;
    const px = (x / this.camera.halfWidth * 0.5 + 0.5) * c.clientWidth;
    const py = (1 - ((y - this.camera.bottomY) / (this.camera.topY - this.camera.bottomY))) * c.clientHeight;
    return [px, py];
  }

  add(p: Particle): void {
    if (this.count >= this.capacity) return;
    const i = this.count * 7;
    this.data[i] = p.x; this.data[i + 1] = p.y;
    this.data[i + 2] = p.r; this.data[i + 3] = p.g; this.data[i + 4] = p.b;
    this.data[i + 5] = p.size; this.data[i + 6] = p.alpha;
    this.count++;
  }

  clear(): void {
    this.count = 0;
  }

  /** 画一条世界坐标的安全线（用细粒子串） */
  addSafeLine(): void {
    for (let x = -this.camera.halfWidth; x <= this.camera.halfWidth; x += 3) {
      this.add({ x, y: SAFE_BURST_HEIGHT, r: 1, g: 0.25, b: 0.2, size: 2.2, alpha: 0.55 });
    }
  }

  flush(): void {
    const gl = this.gl;
    this.resize();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const c = gl.canvas as HTMLCanvasElement;

    // 背景（普通混合，不透明）
    gl.disable(gl.BLEND);
    gl.useProgram(this.bgProg);
    gl.bindVertexArray(this.quadVao);
    gl.uniform1f(this.uBg.time, (performance.now() - this.startTime) / 1000);
    gl.uniform2f(this.uBg.res, c.width, c.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 粒子（加法混合）
    gl.enable(gl.BLEND);
    gl.useProgram(this.partProg);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data.subarray(0, this.count * 7));
    gl.uniform3f(this.uPart.viewport, this.camera.halfWidth, this.camera.bottomY, this.camera.topY);
    gl.uniform1f(this.uPart.pixelRatio, dpr);
    gl.drawArrays(gl.POINTS, 0, this.count);
    this.count = 0;
  }
}
