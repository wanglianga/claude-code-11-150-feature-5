import type { CellGrid } from './types';

/**
 * 画笔 / 矩形的纯几何编辑函数。
 * 所有函数只操作传入的草稿网格（通常是当前显示网格的副本），
 * 由 Workbench 在一笔结束时一次性提交为新初态分支 —— 整笔编辑只有一次状态提交。
 */

export function clampInt(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** 以 (cx,cy) 为中心、半径 radius（含）的方形笔刷盖格。radius=0 即单格。 */
export function paintBrush(
  grid: CellGrid,
  width: number,
  height: number,
  cx: number,
  cy: number,
  value: 0 | 1,
  radius = 0,
): number {
  let painted = 0;
  const x0 = clampInt(cx - radius, 0, width - 1);
  const x1 = clampInt(cx + radius, 0, width - 1);
  const y0 = clampInt(cy - radius, 0, height - 1);
  const y1 = clampInt(cy + radius, 0, height - 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * width + x;
      if (grid[i] !== value) {
        grid[i] = value;
        painted++;
      }
    }
  }
  return painted;
}

/** Bresenham 直线：把上一个指针格到当前格之间的所有格涂上，避免快速拖动断笔。返回改变格数。 */
export function paintLine(
  grid: CellGrid,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  value: 0 | 1,
  radius = 0,
): number {
  let painted = 0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let x = x0;
  let y = y0;
  // 安全上限，防止异常输入死循环
  let guard = 0;
  while (guard++ < width + height + 8) {
    painted += paintBrush(grid, width, height, x, y, value, radius);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
  return painted;
}

/** 矩形填充（包含两端），返回改变格数。 */
export function paintRect(
  grid: CellGrid,
  width: number,
  height: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  value: 0 | 1,
): number {
  const x0 = clampInt(Math.min(ax, bx), 0, width - 1);
  const x1 = clampInt(Math.max(ax, bx), 0, width - 1);
  const y0 = clampInt(Math.min(ay, by), 0, height - 1);
  const y1 = clampInt(Math.max(ay, by), 0, height - 1);
  let painted = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * width + x;
      if (grid[i] !== value) {
        grid[i] = value;
        painted++;
      }
    }
  }
  return painted;
}

export function clearGrid(grid: CellGrid): void {
  grid.fill(0);
}

/** 调整尺寸并把旧网格按左上角对齐映射进新网格（超出新域的部分裁剪，空缺补 0）。 */
export function resizeGrid(
  old: CellGrid,
  oldWidth: number,
  oldHeight: number,
  newWidth: number,
  newHeight: number,
): CellGrid {
  const next = new Uint8Array(newWidth * newHeight);
  const w = Math.min(oldWidth, newWidth);
  const h = Math.min(oldHeight, newHeight);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      next[y * newWidth + x] = old[y * oldWidth + x];
    }
  }
  return next;
}
