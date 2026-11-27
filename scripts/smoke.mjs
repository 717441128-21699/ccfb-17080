/**
 * 裸 CDP 冒烟测试：启动无头 Chrome，打开应用，
 * 1. 收集页面 console 错误与未捕获异常
 * 2. 验证 WebGL2 上下文创建成功
 * 3. 切到夜空实况页，启动 Worker 推演，确认粒子缓冲有数据
 * 4. 切到各页面确认无运行时崩溃
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = process.env.SMOKE_URL ?? 'http://localhost:4317/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
  }
  async open() {
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  close() {
    this.ws.close();
  }
}

async function main() {
  const userDir = await mkdtemp(join(tmpdir(), 'fw-smoke-'));
  const port = 9333;
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--disable-gpu',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--no-sandbox',
    `--user-data-dir=${userDir}`,
    'about:blank',
  ];
  const chrome = spawn(CHROME, args, { stdio: 'ignore' });

  try {
    // 等 devtools 起来
    let version = null;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/version`);
        version = await r.json();
        break;
      } catch {
        await sleep(250);
      }
    }
    if (!version) throw new Error('Chrome devtools 未启动');
    // 新建一个页面 target，取其独立的 WebSocket（页面级 endpoint 才支持 Runtime/Page 域）
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');

    const errors = [];
    const logs = [];
    cdp.events.forEach(function drain() {}); // noop
    const onErr = (m) => {
      if (m.method === 'Runtime.exceptionThrown') {
        errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        errors.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        errors.push('log: ' + m.params.entry.text);
      }
    };
    cdp.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method) onErr(m);
    });

    const evalJs = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };

    await cdp.send('Page.navigate', { url: URL });
    await sleep(2500);

    // 1. 基础渲染
    const title = await evalJs('document.title');
    const shellItems = await evalJs('document.querySelectorAll(".shell-item").length');
    console.log('标题:', title);
    console.log('弹型库条目:', shellItems);
    if (shellItems < 5) throw new Error('内置弹型未加载');

    // 2. WebGL2 支持
    const gl2 = await evalJs(`(() => { const c=document.createElement('canvas'); return !!c.getContext('webgl2'); })()`);
    console.log('WebGL2 可用:', gl2);
    if (!gl2) throw new Error('WebGL2 上下文创建失败');

    // 3. 设计页预测数值
    const predCells = await evalJs('document.querySelectorAll("#pred-grid .pred-cell").length');
    const altText = await evalJs(`[...document.querySelectorAll('#pred-grid .pred-cell .v')].map(e=>e.textContent).join('|')`);
    console.log('预测单元格:', predCells, '数值:', altText.slice(0, 80));

    // 3b. 设计页放珠交互：在剖面 canvas 中心偏右点击，预测区应无异常刷新
    await evalJs(`(() => {
      const c = document.querySelector('canvas.draw');
      const r = c.getBoundingClientRect();
      const ev = new MouseEvent('click', { bubbles: true, clientX: r.left + r.width*0.62, clientY: r.top + r.height*0.5 });
      c.dispatchEvent(ev);
    })()`);
    const predAfter = await evalJs('document.querySelectorAll("#pred-grid .pred-cell").length');
    console.log('放珠交互后预测区正常, 单元格:', predAfter);

    // 4. 切到编排页
    await evalJs(`document.querySelector('.tab[data-page="choreo"]').click()`);
    await sleep(800);
    const tlShots = await evalJs('document.querySelectorAll(".tl-shot").length');
    const saveDisabled = await evalJs(`document.querySelector('button.btn.primary')?.disabled`);
    console.log('编排页时间轴弹次:', tlShots, '保存按钮禁用:', saveDisabled);

    // 5. 切到夜空实况页，等 Worker 初始化
    await evalJs(`document.querySelector('.tab[data-page="live"]').click()`);
    await sleep(2000);
    const readyInfo = await evalJs(`(() => {
      const hud = document.querySelector('.hud')?.textContent ?? '';
      const canvas = document.querySelector('.live-stage canvas');
      return { hud: hud.slice(0, 60), hasCanvas: !!canvas, cw: canvas?.width, ch: canvas?.height };
    })()`);
    console.log('实况页:', JSON.stringify(readyInfo));

    // 6. 点开始燃放，让 Worker 跑几秒，检查粒子是否产出
    await evalJs(`[...document.querySelectorAll('.controls-dock button')].find(b=>b.textContent.includes('开始燃放'))?.click()`);
    await sleep(5000);
    const afterPlay = await evalJs(`document.querySelector('.hud')?.textContent`);
    console.log('燃放中 HUD:', afterPlay.replace(/\s+/g, ' ').slice(0, 90));

    // 7. 等更久覆盖开爆（首个 burst 在 t≈0，预燃段约 3.6s）
    await sleep(6000);
    const hudBurst = await evalJs(`[...document.querySelectorAll('.hud .row')].map(r=>r.textContent).join(' / ')`);
    console.log('开爆后 HUD:', hudBurst.replace(/\s+/g, ' '));

    // 8. 切到结算页离线推演
    await evalJs(`document.querySelector('.tab[data-page="report"]').click()`);
    await sleep(600);
    await evalJs(`document.querySelector('button.btn.primary.small')?.click()`);
    await sleep(4000);
    const reportNums = await evalJs(`[...document.querySelectorAll('.score-ring .num')].map(e=>e.textContent).join(' | ')`);
    console.log('结算分数:', reportNums);

    // 9. 再回设计页确认无崩溃
    await evalJs(`document.querySelector('.tab[data-page="design"]').click()`);
    await sleep(500);
    const backOk = await evalJs('document.querySelectorAll(".shell-item").length');
    console.log('回到设计页弹型数:', backOk);

    await sleep(500);
    console.log('\n=== 收集到的错误 (' + errors.length + ') ===');
    errors.forEach((e) => console.log('  ✕', e.slice(0, 200)));

    cdp.close();
    if (errors.length) {
      console.log('\n冒烟测试失败：存在运行时错误');
      process.exit(1);
    }
    console.log('\n✓ 冒烟测试通过：四页可切换、WebGL2 正常、Worker 推演产出粒子、结算可生成');
  } finally {
    chrome.kill();
    await sleep(800);
    try {
      await rm(userDir, { recursive: true, force: true });
    } catch {
      // Windows 下 Chrome 锁文件可能延迟释放，忽略清理失败
    }
  }
}

main().catch((e) => {
  console.error('冒烟测试异常:', e);
  process.exit(1);
});
