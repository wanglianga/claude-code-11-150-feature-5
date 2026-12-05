/**
 * DOM 冒烟测试环境：jsdom + fake-indexeddb + Canvas 2D mock + ResizeObserver/URL 桩。
 * 必须在导入 App 之前被 dom-smoke.tsx 作为第一个导入加载。
 */
import { JSDOM } from 'jsdom';
import 'fake-indexeddb/auto';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:5173/',
  pretendToBeVisual: true,
});
const { window } = dom;

const g = globalThis as Record<string, unknown>;
const setGlobal = (name: string, value: unknown): void => {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  } catch {
    g[name] = value;
  }
};
setGlobal('window', window);
setGlobal('document', window.document);
setGlobal('navigator', window.navigator);
setGlobal('HTMLElement', window.HTMLElement);
setGlobal('Element', window.Element);
setGlobal('Node', window.Node);
setGlobal('Event', window.Event);
setGlobal('MouseEvent', window.MouseEvent);
setGlobal('KeyboardEvent', window.KeyboardEvent);
setGlobal('PointerEvent', (window as unknown as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? window.MouseEvent);
setGlobal('getComputedStyle', window.getComputedStyle.bind(window));
g.IS_REACT_ACT_ENVIRONMENT = true;

class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
g.ResizeObserver = ResizeObserverMock;
(window as unknown as { ResizeObserver: typeof ResizeObserverMock }).ResizeObserver = ResizeObserverMock;

// Canvas 2D 上下文用 Proxy 桩：记录调用但不做真实光栅化（像素逻辑已在 Node 验证）。
const mockCtx = new Proxy(
  {},
  {
    get(_target, prop) {
      if (prop === 'createImageData') {
        return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
      }
      if (prop === 'getImageData') {
        return (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        });
      }
      if (prop === 'measureText') return () => ({ width: 10 });
      if (prop === 'getLineDash') return () => [];
      return () => {};
    },
    set() {
      return true;
    },
  },
);

window.HTMLCanvasElement.prototype.getContext = function getContext() {
  return mockCtx as unknown as CanvasRenderingContext2D;
};
window.HTMLCanvasElement.prototype.getBoundingClientRect = function getRect() {
  const w = this.width || 64;
  const h = this.height || 64;
  return { x: 0, y: 0, left: 0, top: 0, right: w, bottom: h, width: w, height: h, toJSON: () => ({}) } as DOMRect;
};

// jsdom 未实现 Blob URL。
if (!URL.createObjectURL) {
  URL.createObjectURL = () => 'blob:mock-url';
  URL.revokeObjectURL = () => {};
}

// 收集控制台错误，便于冒烟结束时判断 React 树是否报错。
const errors: string[] = [];
const origError = console.error;
console.error = (...args: unknown[]) => {
  errors.push(args.map((a) => (a instanceof Error ? a.stack ?? a.message : String(a))).join(' '));
  origError.call(console, ...args);
};
(window as unknown as { __smokeErrors: string[] }).__smokeErrors = errors;
window.addEventListener('error', (e) => errors.push(`window.error: ${e.message}`));

export { window, errors as smokeErrors };
