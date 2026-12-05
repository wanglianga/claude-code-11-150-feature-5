import type { CellGrid } from '../core/types';

/**
 * Canvas 像素视图渲染器。
 *
 * 分层绘制，保证“像素视图”语义且缩放清晰：
 * 1. 用 W×H 的 ImageData 逐格写入二值颜色（每格 1 像素，RGBA），上传到一张离屏小画布；
 * 2. 主画布按整数 cell 缩放，imageSmoothingEnabled=false（最近邻），drawImage 放大；
 * 3. 网格线、悬停格、检视格/邻域高亮、矩形预览等覆盖层按缩放后坐标绘制。
 * 动画每一帧都由当前网格状态重新绘制 —— 不存在任何预录动画。
 */

export const THEME = {
  bg: '#070b16',
  bgEdge: '#0d1426',
  dead: '#0b1224',
  live: '#3ee6a8',
  liveAlt: '#2dd4bf',
  hover: 'rgba(255,255,255,0.85)',
  inspect: '#fbbf24',
  inspectNeighbor: 'rgba(251,191,36,0.22)',
  rectPreview: 'rgba(56,189,248,0.28)',
  rectBorder: '#38bdf8',
  gridLine: 'rgba(148,163,184,0.10)',
  outside: 'rgba(100,116,139,0.35)',
};

let offscreen: HTMLCanvasElement | null = null;
let offCtx: CanvasRenderingContext2D | null = null;

function getOffscreen(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!offscreen) {
    offscreen = document.createElement('canvas');
    offCtx = offscreen.getContext('2d');
  }
  if (offscreen.width !== width || offscreen.height !== height) {
    offscreen.width = width;
    offscreen.height = height;
    offCtx = offscreen.getContext('2d');
  }
  if (!offCtx) throw new Error('无法创建 2D 画布上下文');
  return { canvas: offscreen, ctx: offCtx };
}

export interface PaintGridOptions {
  width: number;
  height: number;
  /** 主画布上每格的物理像素数（backing scale）。 */
  cell: number;
  background?: string;
  liveColor?: string;
  showGrid?: boolean;
}

/** 把二值网格绘制到给定 2D 上下文（目标画布尺寸应为 width*cell × height*cell）。返回耗时与像素工作量。 */
export function paintGridToContext(
  ctx: CanvasRenderingContext2D,
  grid: CellGrid,
  opts: PaintGridOptions,
): { renderMs: number; pixelsWritten: number; rgbaBytes: number } {
  const t0 = performance.now();
  const { width: w, height: h, cell } = opts;
  const bg = opts.background ?? THEME.bg;
  const live = opts.liveColor ?? THEME.live;

  // 1) W×H ImageData
  const { canvas: tiny, ctx: tinyCtx } = getOffscreen(w, h);
  const image = tinyCtx.createImageData(w, h);
  const data = image.data;
  const liveRgb = hexToRgb(live);
  const bgRgb = hexToRgb(bg);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const on = grid[i] === 1;
    const c = on ? liveRgb : bgRgb;
    data[p] = c.r;
    data[p + 1] = c.g;
    data[p + 2] = c.b;
    data[p + 3] = 255;
  }
  tinyCtx.putImageData(image, 0, 0);

  // 2) 最近邻放大到主画布
  const targetW = w * cell;
  const targetH = h * cell;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(tiny, 0, 0, targetW, targetH);

  // 3) 网格线（仅在格足够大时）
  if (opts.showGrid ?? cell >= 6) {
    ctx.strokeStyle = THEME.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x++) {
      ctx.moveTo(Math.round(x * cell) + 0.5, 0);
      ctx.lineTo(Math.round(x * cell) + 0.5, targetH);
    }
    for (let y = 0; y <= h; y++) {
      ctx.moveTo(0, Math.round(y * cell) + 0.5);
      ctx.lineTo(targetW, Math.round(y * cell) + 0.5);
    }
    ctx.stroke();
  }

  const renderMs = performance.now() - t0;
  return { renderMs, pixelsWritten: w * h, rgbaBytes: w * h * 4 };
}

export interface OverlayState {
  hover: { x: number; y: number } | null;
  inspect: { x: number; y: number } | null;
  /** 检视格的 8 个邻位坐标（含越界标记由调用方保证坐标在域内或给出 outside 标志）。 */
  inspectNeighbors?: Array<{ x: number; y: number; outside?: boolean }>;
  rectPreview?: { x0: number; y0: number; x1: number; y1: number } | null;
  /** 环面边界时在画布四边画一圈虚线提示。 */
  torus?: boolean;
}

/** 在已绘制网格的主上下文上叠加交互高亮（坐标为格坐标）。 */
export function paintOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cell: number,
  overlay: OverlayState,
): void {
  const lw = Math.max(1, Math.round(cell * 0.12));

  if (overlay.torus) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56,189,248,0.55)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(1, 1, width * cell - 2, height * cell - 2);
    ctx.restore();
  }

  if (overlay.inspectNeighbors) {
    for (const n of overlay.inspectNeighbors) {
      if (n.outside) continue;
      ctx.fillStyle = THEME.inspectNeighbor;
      ctx.fillRect(n.x * cell, n.y * cell, cell, cell);
    }
  }

  if (overlay.inspect) {
    const { x, y } = overlay.inspect;
    ctx.save();
    ctx.strokeStyle = THEME.inspect;
    ctx.lineWidth = Math.max(2, lw);
    ctx.strokeRect(x * cell + lw / 2, y * cell + lw / 2, cell - lw, cell - lw);
    ctx.restore();
  }

  if (overlay.hover) {
    const { x, y } = overlay.hover;
    ctx.save();
    ctx.strokeStyle = THEME.hover;
    ctx.lineWidth = Math.max(1, lw * 0.7);
    ctx.strokeRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2);
    ctx.restore();
  }

  if (overlay.rectPreview) {
    const r = overlay.rectPreview;
    const x0 = Math.min(r.x0, r.x1);
    const y0 = Math.min(r.y0, r.y1);
    const rw = Math.abs(r.x1 - r.x0) + 1;
    const rh = Math.abs(r.y1 - r.y0) + 1;
    ctx.fillStyle = THEME.rectPreview;
    ctx.fillRect(x0 * cell, y0 * cell, rw * cell, rh * cell);
    ctx.strokeStyle = THEME.rectBorder;
    ctx.lineWidth = Math.max(1, lw * 0.8);
    ctx.strokeRect(x0 * cell + 0.5, y0 * cell + 0.5, rw * cell - 1, rh * cell - 1);
  }
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return { r: 255, g: 255, b: 255 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** 把指定代网格渲染到新的离屏 canvas 并触发 PNG 下载（指定代导出）。 */
export function exportGridAsPng(
  grid: CellGrid,
  width: number,
  height: number,
  cellScale: number,
  filename: string,
): Promise<void> {
  const canvas = document.createElement('canvas');
  canvas.width = width * cellScale;
  canvas.height = height * cellScale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('无法创建导出画布'));
  paintGridToContext(ctx, grid, { width, height, cell: cellScale, showGrid: cellScale >= 8 });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('PNG 编码失败'));
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      resolve();
    }, 'image/png');
  });
}
