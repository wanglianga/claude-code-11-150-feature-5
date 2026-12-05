import { stepDense, stepReference, stepSparse, gridToSet } from './engine';
import { generateRandomGrid, BENCH_SEED, DEFAULT_DENSITY } from './prng';
import { GLIDER, placePattern } from './patterns';
import type { BoundaryMode, CellGrid, PrngSpec, Rule, StepTelemetry } from './types';

/** Conway B3/S23 常量（基准与核查共用）。 */
export const CONWAY_RULE: Rule = { birth: [3], survival: [2, 3] };
export const B0_EMPTY_RULE: Rule = { birth: [0], survival: [] };

export interface BenchScenario {
  id: string;
  name: string;
  description: string;
  width: number;
  height: number;
  boundary: BoundaryMode;
  rule: Rule;
  initial: CellGrid;
  prng: PrngSpec | null;
  /** 初始活格数（构造后统计）。 */
  initialLive: number;
}

export interface GenRecord {
  gen: number;
  liveDense: number;
  liveSparse: number;
  liveReference: number;
  denseMatchesReference: boolean;
  sparseMatchesReference: boolean;
  denseMatchesSparse: boolean;
  /** 不一致时的差异格数（dense vs reference）。 */
  denseRefDiffCells: number;
  dense: StepTelemetry;
  sparse: StepTelemetry;
  referenceMs: number;
}

export interface BenchmarkReport {
  scenarioId: string;
  name: string;
  description: string;
  width: number;
  height: number;
  boundary: BoundaryMode;
  ruleCode: string;
  generations: number;
  initialLive: number;
  prng: PrngSpec | null;
  records: GenRecord[];
  cancelled: boolean;
  // 聚合遥测
  totalCellsJudgedDense: number;
  totalNeighborSlotsDense: number;
  totalNeighborAccumDense: number;
  totalCellsJudgedSparse: number;
  totalSlotsSparse: number;
  totalIncrementsSparse: number;
  peakCandidateEntries: number;
  maxArrayResidentBytes: number;
  maxSetResidentEntries: number;
  totalDenseMs: number;
  totalSparseMs: number;
  totalReferenceMs: number;
  mismatchGenerations: number[];
  allDenseMatchReference: boolean;
  allSparseMatchReference: boolean;
  /** 每帧 ImageData 绘图工作量（像素数 / RGBA 字节数）。 */
  imageDataPixelsPerFrame: number;
  imageDataRgbaBytesPerFrame: number;
  /** 最终代网格与倒数第二代网格（供浏览器端实测绘图工作）。 */
  finalGrid: CellGrid;
  penultimateGrid: CellGrid;
}

export interface BenchRunOptions {
  generations?: number;
  cancelToken?: { cancelled: boolean };
  onProgress?: (done: number, total: number) => void;
  /** 每跑多少代让出一次事件循环（浏览器保持 UI 可响应/可取消）。 */
  yieldEvery?: number;
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setEqualsGrid(set: Set<number>, grid: CellGrid): boolean {
  if (set.size !== countOnes(grid)) return false;
  for (const idx of set) if (grid[idx] !== 1) return false;
  return true;
}

function countOnes(g: CellGrid): number {
  let n = 0;
  for (let i = 0; i < g.length; i++) n += g[i];
  return n;
}

function diffCellCount(a: CellGrid, b: CellGrid): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/** 场景一：512×512 大片空白中仅放置 5 格滑翔机（中心偏左上，100 代内不会触边）。 */
export function makeGlider512Scenario(): BenchScenario {
  const width = 512;
  const height = 512;
  const initial = new Uint8Array(width * height);
  // 起点 (240,240)：滑翔机 4 代平移 (1,1)，100 代后约在 (265,265) 附近，远离边界。
  placePattern(initial, width, height, GLIDER, 240, 240);
  return {
    id: 'glider-512-only',
    name: '512×512 · 仅五格滑翔机',
    description: '262144 格的大片空白里只有 5 个活格；密集引擎每代扫全域，稀疏引擎只累计活格邻域。',
    width,
    height,
    boundary: 'fixed0',
    rule: CONWAY_RULE,
    initial,
    prng: null,
    initialLive: 5,
  };
}

/** 场景二：512×512 固定种子 mulberry32(20261204)、密度 0.5 的半活初态。 */
export function makeRandomHalf512Scenario(seed: number = BENCH_SEED): BenchScenario {
  const width = 512;
  const height = 512;
  const { grid, prng } = generateRandomGrid(width, height, seed, DEFAULT_DENSITY);
  return {
    id: 'random-half-512-seeded',
    name: '512×512 · 固定种子半活初态',
    description: `mulberry32(seed=${seed}) 按行优先抽取 ${width * height} 次，rnd<0.5 置活；稠密全域演化。`,
    width,
    height,
    boundary: 'fixed0',
    rule: CONWAY_RULE,
    initial: grid,
    prng,
    initialLive: countOnes(grid),
  };
}

/**
 * 运行一个基准场景 generations 代，三条独立实现并行推进并逐代对照：
 * 1) dense 双缓冲数组（生产引擎）；2) sparse Set 候选邻居；3) naive 直接参考。
 * 每代记录实际判格数、邻居累计、驻留规模与耗时；任何不一致记入 mismatchGenerations。
 */
export async function runBenchmark(
  scenario: BenchScenario,
  options: BenchRunOptions = {},
): Promise<BenchmarkReport> {
  const generations = options.generations ?? 100;
  const yieldEvery = options.yieldEvery ?? 5;
  const token = options.cancelToken;

  let dense = scenario.initial.slice();
  let reference = scenario.initial.slice();
  let sparseSet = gridToSet(scenario.initial);
  let penultimate = scenario.initial.slice();

  const records: GenRecord[] = [];
  const mismatchGenerations: number[] = [];

  const agg = {
    cellsJudgedDense: 0,
    slotsDense: 0,
    accumDense: 0,
    cellsJudgedSparse: 0,
    slotsSparse: 0,
    incrementsSparse: 0,
    peakCandidate: 0,
    maxSetEntries: sparseSet.size,
    denseMs: 0,
    sparseMs: 0,
    refMs: 0,
  };
  const arrayBytes = scenario.width * scenario.height * 2;

  const pushGen0 = () => {
    records.push({
      gen: 0,
      liveDense: scenario.initialLive,
      liveSparse: sparseSet.size,
      liveReference: scenario.initialLive,
      denseMatchesReference: true,
      sparseMatchesReference: true,
      denseMatchesSparse: true,
      denseRefDiffCells: 0,
      dense: emptyTelemetry('dense-double-buffer', arrayBytes, scenario.initialLive),
      sparse: emptyTelemetry('sparse-set-candidate', 0, sparseSet.size),
      referenceMs: 0,
    });
  };
  pushGen0();
  options.onProgress?.(0, generations);

  for (let gen = 1; gen <= generations; gen++) {
    if (token?.cancelled) break;

    const dRes = stepDense(dense, scenario.width, scenario.height, scenario.rule, scenario.boundary);
    const sRes = stepSparse(sparseSet, scenario.width, scenario.height, scenario.rule, scenario.boundary);
    const tRef0 = performance.now();
    const refNext = stepReference(reference, scenario.width, scenario.height, scenario.rule, scenario.boundary);
    const refMs = performance.now() - tRef0;

    penultimate = dense; // dense 尚未替换为 dRes.grid；保存的是本代的旧网格 = 上一代
    dense = dRes.grid;
    sparseSet = sRes.next;
    reference = refNext;

    const denseMatchRef = diffCellCount(dense, reference) === 0;
    const sparseMatchRef = setEqualsGrid(sparseSet, reference);
    const denseMatchSparse = setEqualsGrid(sparseSet, dense);
    const diff = diffCellCount(dense, reference);
    if (!denseMatchRef || !sparseMatchRef || !denseMatchSparse) mismatchGenerations.push(gen);

    const dt = dRes.telemetry;
    const st = sRes.telemetry;
    agg.cellsJudgedDense += dt.cellsJudged;
    agg.slotsDense += dt.neighborSlotsInspected;
    agg.accumDense += dt.neighborAccumulations;
    agg.cellsJudgedSparse += st.cellsJudged;
    agg.slotsSparse += st.neighborSlotsInspected;
    agg.incrementsSparse += st.countIncrements;
    agg.peakCandidate = Math.max(agg.peakCandidate, st.candidatePeak);
    agg.maxSetEntries = Math.max(agg.maxSetEntries, st.setResidentEntries);
    agg.denseMs += dt.elapsedMs;
    agg.sparseMs += st.elapsedMs;
    agg.refMs += refMs;

    records.push({
      gen,
      liveDense: dt.liveAfter,
      liveSparse: st.liveAfter,
      liveReference: countOnes(reference),
      denseMatchesReference: denseMatchRef,
      sparseMatchesReference: sparseMatchRef,
      denseMatchesSparse: denseMatchSparse,
      denseRefDiffCells: diff,
      dense: dt,
      sparse: st,
      referenceMs: refMs,
    });

    options.onProgress?.(gen, generations);
    if (gen % yieldEvery === 0) await yieldToEventLoop();
  }

  return {
    scenarioId: scenario.id,
    name: scenario.name,
    description: scenario.description,
    width: scenario.width,
    height: scenario.height,
    boundary: scenario.boundary,
    ruleCode: `B${scenario.rule.birth.join('') || '∅'}/S${scenario.rule.survival.join('') || '∅'}`,
    generations: records.length - 1,
    initialLive: scenario.initialLive,
    prng: scenario.prng,
    records,
    cancelled: !!token?.cancelled,
    totalCellsJudgedDense: agg.cellsJudgedDense,
    totalNeighborSlotsDense: agg.slotsDense,
    totalNeighborAccumDense: agg.accumDense,
    totalCellsJudgedSparse: agg.cellsJudgedSparse,
    totalSlotsSparse: agg.slotsSparse,
    totalIncrementsSparse: agg.incrementsSparse,
    peakCandidateEntries: agg.peakCandidate,
    maxArrayResidentBytes: arrayBytes,
    maxSetResidentEntries: agg.maxSetEntries,
    totalDenseMs: agg.denseMs,
    totalSparseMs: agg.sparseMs,
    totalReferenceMs: agg.refMs,
    mismatchGenerations,
    allDenseMatchReference: mismatchGenerations.length === 0,
    allSparseMatchReference: mismatchGenerations.length === 0,
    imageDataPixelsPerFrame: scenario.width * scenario.height,
    imageDataRgbaBytesPerFrame: scenario.width * scenario.height * 4,
    finalGrid: dense,
    penultimateGrid: penultimate,
  };
}

function emptyTelemetry(engine: string, arrayBytes: number, live: number): StepTelemetry {
  return {
    cellsJudged: 0,
    neighborSlotsInspected: 0,
    neighborAccumulations: 0,
    countIncrements: 0,
    liveBefore: live,
    liveAfter: live,
    births: 0,
    deaths: 0,
    survived: 0,
    engine,
    fullDomainScanForB0: false,
    candidatePeak: 0,
    arrayResidentBytes: arrayBytes,
    setResidentEntries: live,
    elapsedMs: 0,
  };
}

/** 把基准报告格式化为纯文本摘要（Node 脚本 / 日志用）。 */
export function formatBenchmarkSummary(r: BenchmarkReport): string {
  const lines: string[] = [];
  lines.push(`【基准】${r.name}  ${r.width}x${r.height}  ${r.ruleCode}  boundary=${r.boundary}`);
  if (r.prng) lines.push(`  PRNG: ${r.prng.method}(seed=${r.prng.seed}, density=${r.prng.density}, draws=${r.prng.draws})`);
  lines.push(`  初态活格=${r.initialLive}；运行代数=${r.generations}${r.cancelled ? '（已取消）' : ''}`);
  lines.push(`  逐代对照: dense==naiveReference 全部=${r.allDenseMatchReference}；sparse==reference 全部=${r.allSparseMatchReference}；不一致代=${r.mismatchGenerations.length ? r.mismatchGenerations.join(',') : '无'}`);
  lines.push(`  密集引擎: 判格合计=${r.totalCellsJudgedDense.toLocaleString()}（每代固定 ${r.width * r.height}）；邻位槽=${r.totalNeighborSlotsDense.toLocaleString()}；活邻累计=${r.totalNeighborAccumDense.toLocaleString()}；双缓冲驻留=${r.maxArrayResidentBytes.toLocaleString()} B；耗时=${r.totalDenseMs.toFixed(1)} ms`);
  lines.push(`  稀疏引擎: 判格合计=${r.totalCellsJudgedSparse.toLocaleString()}；活格邻位槽=${r.totalSlotsSparse.toLocaleString()}；计数自增=${r.totalIncrementsSparse.toLocaleString()}；候选 Map 峰值=${r.peakCandidateEntries.toLocaleString()}；活格 Set 峰值=${r.maxSetResidentEntries.toLocaleString()} 条；耗时=${r.totalSparseMs.toFixed(1)} ms`);
  lines.push(`  朴素参考耗时=${r.totalReferenceMs.toFixed(1)} ms；绘图工作量/帧: ${r.imageDataPixelsPerFrame.toLocaleString()} 像素 = ${r.imageDataRgbaBytesPerFrame.toLocaleString()} B RGBA`);
  const tail = r.records.slice(-5).map((g) => `    gen ${g.gen}: live d=${g.liveDense} s=${g.liveSparse} ref=${g.liveReference} match=${g.denseMatchesReference && g.sparseMatchesReference}`);
  lines.push('  最后 5 代:');
  lines.push(...tail);
  return lines.join('\n');
}
