import { store } from './core/store.ts';
import { fmt } from './ui/dom.ts';
import { ChoreoPage } from './ui/choreo-page.ts';
import { DesignPage } from './ui/design-page.ts';
import { LivePage } from './ui/live-page.ts';
import { ReportPage } from './ui/report-page.ts';

type PageName = 'design' | 'choreo' | 'live' | 'report';

class App {
  private root = document.getElementById('page-root')!;
  private current: { mount(): void; unmount?(): void } | null = null;
  private livePage: LivePage | null = null;
  private reportPage: ReportPage | null = null;

  constructor() {
    store.init();
    this.updateCash();
    store.subscribe(() => this.updateCash());
    document.querySelectorAll<HTMLElement>('.tab').forEach((tab) => {
      tab.addEventListener('click', () => this.switchTo(tab.dataset.page as PageName));
    });
    this.switchTo('design');
  }

  private updateCash(): void {
    document.getElementById('cash')!.textContent = `¥${fmt(store.cash)}`;
  }

  private switchTo(name: PageName): void {
    document.querySelectorAll<HTMLElement>('.tab').forEach((t) => t.classList.toggle('active', t.dataset.page === name));
    this.current?.unmount?.();
    this.root.replaceChildren();
    switch (name) {
      case 'design':
        this.current = new DesignPage(this.root);
        break;
      case 'choreo':
        this.current = new ChoreoPage(this.root);
        break;
      case 'live':
        this.livePage = new LivePage(this.root);
        this.current = this.livePage;
        break;
      case 'report':
        this.reportPage = new ReportPage(this.root);
        if (this.livePage) {
          this.reportPage.setLiveData(this.livePage.currentPlan, this.livePage.collectedEvents);
        }
        this.current = this.reportPage;
        break;
    }
    this.current.mount();
  }
}

new App();
