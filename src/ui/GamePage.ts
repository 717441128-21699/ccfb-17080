// 页面统一生命周期：main.ts 按页缓存实例，切换时 mount/unmount
export interface GamePage {
  readonly el: HTMLElement;
  mount(): void;
  unmount(): void;
}
