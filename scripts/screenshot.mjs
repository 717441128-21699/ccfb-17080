/** 截取设计页、编排页、夜空实况（燃放中）、结算页四张图，人工核对渲染 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = process.env.SMOKE_URL ?? 'http://localhost:4317/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  close() { this.ws.close(); }
}

async function main() {
  const userDir = await mkdtemp(join(tmpdir(), 'fw-shot-'));
  const port = 9344;
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${port}`,
    '--disable-gpu', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--no-sandbox', '--window-size=1400,900', `--user-data-dir=${userDir}`, 'about:blank',
  ], { stdio: 'ignore' });
  try {
    let version = null;
    for (let i = 0; i < 40; i++) {
      try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; }
      catch { await sleep(250); }
    }
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    const evalJs = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const shot = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(process.cwd(), `scripts/shot-${name}.png`), Buffer.from(data, 'base64'));
      console.log('已保存 scripts/shot-' + name + '.png');
    };

    await cdp.send('Page.navigate', { url: URL });
    await sleep(2200);
    await shot('1-design');

    await evalJs(`document.querySelector('.tab[data-page="choreo"]').click()`);
    await sleep(900);
    await shot('2-choreo');

    await evalJs(`document.querySelector('.tab[data-page="live"]').click()`);
    await sleep(1800);
    await evalJs(`[...document.querySelectorAll('.controls-dock button')].find(b=>b.textContent.includes('开始燃放'))?.click()`);
    // 等到开爆后（预燃约 3.6s + 开花）
    await sleep(9000);
    await shot('3-live');

    await evalJs(`document.querySelector('.tab[data-page="report"]').click()`);
    await sleep(500);
    await evalJs(`document.querySelector('button.btn.primary.small')?.click()`);
    await sleep(3500);
    await shot('4-report');

    cdp.close();
    console.log('完成');
  } finally {
    chrome.kill();
    await sleep(600);
    try { await rm(userDir, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
