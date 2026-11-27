// 应用入口：四页切换与全局导航，页面实例缓存并走 mount/unmount 生命周期
import './styles.css';
import { store, type PageId } from './game/store';
import { simResult } from './game/simResult';
import type { GamePage } from './ui/GamePage';
import { DesignPage } from './ui/DesignPage';
import { SchedulePage } from './ui/SchedulePage';
import { LivePage } from './ui/LivePage';
import { SettlePage } from './ui/SettlePage';
import { h, clearChildren } from './ui/dom';

const TABS: [PageId, string][] = [
  ['design', '礼花弹设计'],
  ['schedule', '燃放编排'],
  ['live', '夜空实况'],
  ['settle', '安全结算'],
];

const app = document.querySelector<HTMLDivElement>('#app')!;
const pages = new Map<PageId, GamePage>();
let current: PageId | null = null;
let host!: HTMLElement;

function getPage(id: PageId): GamePage {
  let page = pages.get(id);
  if (!page) {
    if (id === 'design') page = new DesignPage();
    else if (id === 'schedule') page = new SchedulePage();
    else if (id === 'live') page = new LivePage();
    else page = new SettlePage(
      () => simResult.get()?.settlement ?? null,
      () => simResult.get()?.sim ?? [],
      () => simResult.get()?.compact ?? [],
    );
    pages.set(id, page);
  }
  return page;
}

function mount(id: PageId): void {
  if (current === id) return;
  if (current) pages.get(current)?.unmount();
  const page = getPage(id);
  current = id;
  clearChildren(host);
  host.append(page.el);
  page.mount();
}

function boot(): void {
  clearChildren(app);
  const topbar = h('header', { class: 'topbar' },
    h('div', { class: 'logo' }, '星桥焰火厂', h('small', {}, '元宵晚会礼花弹设计与燃放编排')),
    h('nav', { class: 'tabs' },
      ...TABS.map(([id, label]) =>
        h('button', {
          class: store.get().page === id ? 'active' : '',
          onclick: () => store.update((s) => { s.page = id; }),
        }, label),
      ),
    ),
    h('div', { class: 'spacer' }),
    h('button', {
      class: 'btn',
      title: '清空本地存档并恢复示例弹种',
      onclick: () => {
        if (confirm('确定清空全部设计与编排，恢复出厂示例？')) {
          store.resetAll();
          location.reload();
        }
      },
    }, '重置存档'),
  );

  host = h('main', { class: 'page', style: 'padding:12px' });
  app.append(topbar, host);

  store.subscribe(() => {
    const id = store.get().page;
    // 顶部高亮
    topbar.querySelectorAll('nav.tabs button').forEach((btn, i) => {
      btn.className = TABS[i][0] === id ? 'active' : '';
    });
    mount(id);
  });
  mount(store.get().page);
}

boot();
