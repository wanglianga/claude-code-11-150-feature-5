import {
  NEIGHBOR_OFFSETS,
  type BoundaryMode,
  type CellDecision,
  type CellGrid,
  type LiveSet,
  type Rule,
  type StepTelemetry,
} from './types';

/** 高精度计时（浏览器与 Node 22 均有全局 performance）。 */
function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function makeCountSets(rule: Rule): { birth: Uint8Array; survival: Uint8Array } {
  const birth = new Uint8Array(9);
  const survival = new Uint8Array(9);
  for (const n of rule.birth) if (n >= 0 && n <= 8) birth[n] = 1;
  for (const n of rule.survival) if (n >= 0 && n <= 8) survival[n] = 1;
  return { birth, survival };
}

/**
 * 解析一个邻位坐标。
 * 返回 [nx, ny, outside, wrapped]；fixed0 下越界返回 outside=true（调用方按死格处理）。
 */
export function resolveNeighbor(
  x: number,
  y: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  boundary: BoundaryMode,
): { nx: number; ny: number; outside: boolean; wrapped: boolean } {
  let nx = x + dx;
  let ny = y + dy;
  if (boundary === 'torus') {
    const wx = ((nx % width) + width) % width;
    const wy = ((ny % height) + height) % height;
    return { nx: wx, ny: wy, outside: false, wrapped: wx !== nx || wy !== ny };
  }
  if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
    return { nx, ny, outside: true, wrapped: false };
  }
  return { nx, ny, outside: false, wrapped: false };
}

/** 统计某格在指定旧代网格上的活邻居数（不同步写、不修改网格）。 */
export function neighborCountAt(
  grid: CellGrid,
  x: number,
  y: number,
  width: number,
  height: number,
  boundary: BoundaryMode,
): number {
  let count = 0;
  for (let k = 0; k < 8; k++) {
    const [dx, dy] = NEIGHBOR_OFFSETS[k];
    const r = resolveNeighbor(x, y, dx, dy, width, height, boundary);
    if (r.outside) continue; // 固定域外恒为 0，不贡献活邻
    count += grid[r.ny * width + r.nx];
  }
  return count;
}

export interface DenseStepOptions {
  /** 若提供，遥测中记录的引擎名（默认 dense-double-buffer）。 */
  engineLabel?: string;
}

/**
 * 生产引擎：双缓冲密集数组逐格扫描。
 *
 * 关键同步语义：只读取 prev（上一代完整快照），所有新值写入全新分配的 next，
 * 绝不在原数组上原地更新 —— 因此下一代只依赖上一代该格值与活邻数。
 * 对 B0 等规则同样逐格判定整个域（cellsJudged === width*height），
 * 不会把稀疏空世界误判为“永远为空”。
 */
export function stepDense(
  prev: CellGrid,
  width: number,
  height: number,
  rule: Rule,
  boundary: BoundaryMode,
  options: DenseStepOptions = {},
): { grid: CellGrid; telemetry: StepTelemetry } {
  const t0 = nowMs();
  const total = width * height;
  const next = new Uint8Array(total); // 双缓冲的新缓冲
  const { birth, survival } = makeCountSets(rule);

  let cellsJudged = 0;
  let neighborSlotsInspected = 0;
  let neighborAccumulations = 0;
  let liveBefore = 0;
  let births = 0;
  let deaths = 0;
  let survived = 0;

  for (let y = 0; y < height; y++) {
    const rowBase = y * width;
    for (let x = 0; x < width; x++) {
      const i = rowBase + x;
      const self = prev[i];
      liveBefore += self;

      let n = 0;
      for (let k = 0; k < 8; k++) {
        neighborSlotsInspected++;
        const [dx, dy] = NEIGHBOR_OFFSETS[k];
        const r = resolveNeighbor(x, y, dx, dy, width, height, boundary);
        if (r.outside) continue;
        n += prev[r.ny * width + r.nx];
      }
      neighborAccumulations += n;

      const out = self === 1 ? (survival[n] ? 1 : 0) : birth[n];
      next[i] = out;
      cellsJudged++;

      if (self === 1) {
        if (out === 1) survived++;
        else deaths++;
      } else if (out === 1) {
        births++;
      }
    }
  }

  const liveAfter = births + survived;
  const elapsedMs = nowMs() - t0;

  return {
    grid: next,
    telemetry: {
      cellsJudged,
      neighborSlotsInspected,
      neighborAccumulations,
      countIncrements: neighborAccumulations,
      liveBefore,
      liveAfter,
      births,
      deaths,
      survived,
      engine: options.engineLabel ?? 'dense-double-buffer',
      fullDomainScanForB0: rule.birth.includes(0),
      candidatePeak: 0,
      arrayResidentBytes: total * 2, // 旧缓冲 + 新缓冲
      setResidentEntries: liveAfter,
      elapsedMs,
    },
  };
}

/**
 * 朴素直接参考实现：用最直白的嵌套循环 + 数组 includes 写规则，
 * 作为验证/基准中的“小图直接参考” oracle，不做任何性能优化。
 */
export function stepReference(
  prev: CellGrid,
  width: number,
  height: number,
  rule: Rule,
  boundary: BoundaryMode,
): CellGrid {
  const next = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          let nx = x + dx;
          let ny = y + dy;
          if (boundary === 'torus') {
            nx = ((nx % width) + width) % width;
            ny = ((ny % height) + height) % height;
          } else if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
            continue;
          }
          n += prev[ny * width + nx];
        }
      }
      const alive = prev[y * width + x] === 1;
      next[y * width + x] = alive
        ? rule.survival.includes(n)
          ? 1
          : 0
        : rule.birth.includes(n)
          ? 1
          : 0;
    }
  }
  return next;
}

/** 把稀疏活格集合展开为密集网格。 */
export function setToGrid(live: LiveSet, width: number, height: number): CellGrid {
  const g = new Uint8Array(width * height);
  for (const idx of live) g[idx] = 1;
  return g;
}

/** 把密集网格压缩为活格集合。 */
export function gridToSet(grid: CellGrid): LiveSet {
  const s = new Set<number>();
  for (let i = 0; i < grid.length; i++) if (grid[i] === 1) s.add(i);
  return s;
}

/**
 * 稀疏集合引擎：只维护活格 Set 与候选邻居计数 Map。
 *
 * 复杂度权衡（题目允许二选一，这里作为对照实现与遥测来源）：
 * - 稀疏图样（如 512² 中仅 5 个滑翔机格）：只累加活格的 8 邻，远少于全域扫描；
 * - 稠密初态（半活）：候选 Map 接近全域，Set/Map 操作反而比连续数组慢；
 * - B0 规则：出生计数含 0，意味着“零活邻的死格”（可能是整个空域）都要判定，
 *   因此显式完整遍历 0..N-1，绝不靠“禁 B0”换取少算。
 */
export function stepSparse(
  live: LiveSet,
  width: number,
  height: number,
  rule: Rule,
  boundary: BoundaryMode,
): { next: LiveSet; telemetry: StepTelemetry } {
  const t0 = nowMs();
  const total = width * height;
  const { birth, survival } = makeCountSets(rule);
  const counts = new Map<number, number>();

  let neighborSlotsInspected = 0;
  let countIncrements = 0;
  const liveBefore = live.size;

  // 1) 累计候选邻居计数：每个活格贡献 8 个邻位。
  for (const idx of live) {
    const x = idx % width;
    const y = (idx / width) | 0;
    for (let k = 0; k < 8; k++) {
      neighborSlotsInspected++;
      const [dx, dy] = NEIGHBOR_OFFSETS[k];
      const r = resolveNeighbor(x, y, dx, dy, width, height, boundary);
      if (r.outside) continue;
      const ni = r.ny * width + r.nx;
      counts.set(ni, (counts.get(ni) ?? 0) + 1);
      countIncrements++;
    }
  }

  const next = new Set<number>();
  let cellsJudged = 0;
  let births = 0;
  let deaths = 0;
  let survived = 0;
  const b0 = rule.birth.includes(0);

  if (b0) {
    // B0：所有格都可能因 n=0 出生（或命中其它出生计数），完整覆盖整个域。
    for (let i = 0; i < total; i++) {
      const n = counts.get(i) ?? 0;
      const alive = live.has(i);
      const out = alive ? survival[n] === 1 : birth[n] === 1;
      cellsJudged++;
      if (out) {
        next.add(i);
        if (alive) survived++;
        else births++;
      } else if (alive) {
        deaths++;
      }
    }
  } else {
    // 非 B0：只需判定 旧活格（存活）+ 候选键（死格出生）。
    for (const idx of live) {
      const n = counts.get(idx) ?? 0; // 孤立活格不在计数键中时 n=0
      cellsJudged++;
      if (survival[n] === 1) {
        next.add(idx);
        survived++;
      } else {
        deaths++;
      }
    }
    for (const [idx, n] of counts) {
      if (live.has(idx)) continue; // 旧活格已按 S 判定
      cellsJudged++;
      if (birth[n] === 1) {
        next.add(idx);
        births++;
      }
    }
  }

  const liveAfter = next.size;
  const elapsedMs = nowMs() - t0;

  return {
    next,
    telemetry: {
      cellsJudged,
      neighborSlotsInspected,
      neighborAccumulations: countIncrements,
      countIncrements,
      liveBefore,
      liveAfter,
      births,
      deaths,
      survived,
      engine: 'sparse-set-candidate',
      fullDomainScanForB0: b0,
      candidatePeak: counts.size,
      arrayResidentBytes: 0,
      setResidentEntries: liveAfter,
      elapsedMs,
    },
  };
}

/**
 * 生成某格的完整判定来源（点击格子检视用）。
 * @param previousGrid 上一代网格（判定依据，同步旧代）；第 0 代可传 null。
 * @param currentGrid 当前显示代网格。
 * @param generation 当前代序号（0 = 初态）。
 */
export function describeCell(
  previousGrid: CellGrid | null,
  currentGrid: CellGrid,
  x: number,
  y: number,
  width: number,
  height: number,
  rule: Rule,
  boundary: BoundaryMode,
  generation: number,
  ruleCodeLabel: string,
): CellDecision {
  const index = y * width + x;
  const currentValue = (currentGrid[index] ? 1 : 0) as 0 | 1;

  const neighbors: CellDecision['neighbors'] = [];
  let n = 0;
  for (let k = 0; k < 8; k++) {
    const [dx, dy] = NEIGHBOR_OFFSETS[k];
    const r = resolveNeighbor(x, y, dx, dy, width, height, boundary);
    let value: 0 | 1 = 0;
    if (!r.outside && previousGrid) value = (previousGrid[r.ny * width + r.nx] ? 1 : 0) as 0 | 1;
    if (previousGrid && !r.outside) n += value;
    neighbors.push({
      dx,
      dy,
      x: r.nx,
      y: r.ny,
      value,
      outside: r.outside,
      wrapped: r.wrapped,
    });
  }

  const previousValue = previousGrid ? ((previousGrid[index] ? 1 : 0) as 0 | 1) : null;
  const bHit = rule.birth.includes(n);
  const sHit = rule.survival.includes(n);

  let outcome: CellDecision['outcome'];
  let matchedClause: string;
  let explanation: string;

  if (generation === 0 || !previousGrid) {
    outcome = 'initial';
    matchedClause = '初态';
    explanation = `第 0 代为用户设定的初态，尚无“上一代”可判定；当前值=${currentValue}。`;
  } else if (previousValue === 0) {
    if (bHit) {
      outcome = 'birth';
      matchedClause = `B${n}`;
      explanation = `上一代该格为死(0)，八邻域活邻居数=${n}，命中出生集合 B{${rule.birth.join(',')}} 中的 B${n} → 本代出生为活(1)。`;
    } else {
      outcome = 'still-dead';
      matchedClause = `B 未含 ${n}`;
      explanation = `上一代该格为死(0)，活邻居数=${n}，出生集合 B{${rule.birth.join(',') || '∅'}} 不含 ${n} → 本代仍为死(0)。`;
    }
  } else {
    if (sHit) {
      outcome = 'survive';
      matchedClause = `S${n}`;
      explanation = `上一代该格为活(1)，活邻居数=${n}，命中存活集合 S{${rule.survival.join(',')}} 中的 S${n} → 本代存活。`;
    } else {
      outcome = 'die';
      matchedClause = `S 未含 ${n}`;
      explanation = `上一代该格为活(1)，活邻居数=${n}，存活集合 S{${rule.survival.join(',') || '∅'}} 不含 ${n} → 本代死亡。`;
    }
  }

  return {
    x,
    y,
    index,
    currentValue,
    previousValue,
    neighborCount: n,
    neighbors,
    ruleCode: ruleCodeLabel,
    outcome,
    matchedClause,
    explanation,
  };
}
