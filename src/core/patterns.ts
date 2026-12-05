import type { CellGrid } from './types';

/**
 * 经典图样库。坐标为图样自身包围盒内的 [x, y]（x 向右、y 向下），
 * 放置时以 (ox, oy) 为包围盒左上角写入目标网格。
 */
export interface Pattern {
  id: string;
  name: string;
  width: number;
  height: number;
  cells: ReadonlyArray<readonly [number, number]>;
  description: string;
}

/** 三格横闪烁子（blinker）：行 OOO，B3/S23 下横 ↔ 竖，两代恢复原位。 */
export const BLINKER_H: Pattern = {
  id: 'blinker-h',
  name: '三格横闪烁子',
  width: 3,
  height: 1,
  cells: [
    [0, 0],
    [1, 0],
    [2, 0],
  ],
  description: '横三格；B3/S23 下第 1 代变竖三格，第 2 代恢复横三格。',
};

/** 五格滑翔机（glider）：
 *  .O.
 *  ..O
 *  OOO
 *  B3/S23 下每 4 代整体平移 (+1, +1)。 */
export const GLIDER: Pattern = {
  id: 'glider',
  name: '五格滑翔机',
  width: 3,
  height: 3,
  cells: [
    [1, 0],
    [2, 1],
    [0, 2],
    [1, 2],
    [2, 2],
  ],
  description: '五格滑翔机；B3/S23 下 4 代后格集合等于原集合平移 (1,1)。',
};

/** 竖闪烁子（用于直接对照）。 */
export const BLINKER_V: Pattern = {
  id: 'blinker-v',
  name: '三格竖闪烁子',
  width: 1,
  height: 3,
  cells: [
    [0, 0],
    [0, 1],
    [0, 2],
  ],
  description: '竖三格。',
};

export const PATTERNS: Pattern[] = [GLIDER, BLINKER_H, BLINKER_V];

/** 在网格上放置图样（只写活格；overwrite=true 时先清空目标包围盒再写）。返回写入的线性索引。 */
export function placePattern(
  grid: CellGrid,
  width: number,
  height: number,
  pattern: Pattern,
  originX: number,
  originY: number,
  overwrite = false,
): number[] {
  const written: number[] = [];
  for (const [px, py] of pattern.cells) {
    const x = originX + px;
    const y = originY + py;
    if (x < 0 || y < 0 || x >= width || y >= height) continue; // 超出域的部分丢弃（固定画布不扩展）
    const idx = y * width + x;
    if (overwrite) {
      // 清空该图样包围盒覆盖到的区域
    }
    grid[idx] = 1;
    written.push(idx);
  }
  if (overwrite) {
    for (let y = originY; y < originY + pattern.height; y++) {
      for (let x = originX; x < originX + pattern.width; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const idx = y * width + x;
        if (!pattern.cells.some(([px, py]) => originX + px === x && originY + py === y)) {
          grid[idx] = 0;
        }
      }
    }
  }
  return written;
}

/** 把坐标集合转成网格（用于小图直接参考/测试期望构造）。 */
export function gridFromCells(
  width: number,
  height: number,
  cells: Iterable<readonly [number, number]>,
): CellGrid {
  const g = new Uint8Array(width * height);
  for (const [x, y] of cells) {
    if (x >= 0 && y >= 0 && x < width && y < height) g[y * width + x] = 1;
  }
  return g;
}

export function countLive(grid: CellGrid): number {
  let n = 0;
  for (let i = 0; i < grid.length; i++) n += grid[i];
  return n;
}

export function liveIndices(grid: CellGrid): number[] {
  const out: number[] = [];
  for (let i = 0; i < grid.length; i++) if (grid[i]) out.push(i);
  return out;
}

/** 两个网格的活格集合是否逐格一致；返回差异索引（空数组表示完全一致）。 */
export function diffGrids(a: CellGrid, b: CellGrid): { onlyA: number[]; onlyB: number[] } {
  const onlyA: number[] = [];
  const onlyB: number[] = [];
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] && !b[i]) onlyA.push(i);
    else if (!a[i] && b[i]) onlyB.push(i);
  }
  return { onlyA, onlyB };
}

export function gridsEqual(a: CellGrid, b: CellGrid): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 线性索引集合平移 (dx,dy)，越界按边界模式处理；用于滑翔机位移断言。 */
export function translateIndices(
  indices: Iterable<number>,
  width: number,
  height: number,
  dx: number,
  dy: number,
  boundary: 'fixed0' | 'torus',
): Set<number> {
  const out = new Set<number>();
  for (const idx of indices) {
    const x = idx % width;
    const y = (idx / width) | 0;
    let nx = x + dx;
    let ny = y + dy;
    if (boundary === 'torus') {
      nx = ((nx % width) + width) % width;
      ny = ((ny % height) + height) % height;
    } else if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
      continue; // 固定边界下移出域的格直接消失
    }
    out.add(ny * width + nx);
  }
  return out;
}
