/**
 * 元胞工作台核心类型定义。
 * 全部规则均为“2D 二进制元胞 + 八邻域 + 同步演化”，与 React/Canvas/IndexedDB 无关，
 * 可在浏览器、Node(tsx) 与测试中直接复用。
 */

/** 边界模式：fixed0 = 域外按死格(0)处理；torus = 宽高方向环面取模。 */
export type BoundaryMode = 'fixed0' | 'torus';

/**
 * 规则代号：
 * - birth： dead 格在活邻居数属于该集合时出生（B 集合，0..8 子集）
 * - survival：live 格在活邻居数属于该集合时存活（S 集合，0..8 子集）
 * 例：Conway = { birth: [3], survival: [2, 3] }，代号 B3/S23。
 */
export interface Rule {
  birth: number[];
  survival: number[];
}

export interface GridSpec {
  width: number;
  height: number;
}

/** 密集二值网格：长度 width*height 的 Uint8Array，取值 0/1，行优先 index = y*width + x。 */
export type CellGrid = Uint8Array;

/** 稀疏活格集合：元素为行优先线性索引。 */
export type LiveSet = Set<number>;

export const MIN_SIZE = 4;
export const MAX_SIZE = 512;
export const NEIGHBOR_COUNTS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

/** 八邻域偏移 (dx, dy)，不含自身；顺序固定，便于检视器与判定来源复现。 */
export const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

export interface PrngSpec {
  /** 具体伪随机方法标识；当前实现 mulberry32（32 位状态、确定性、可复现）。 */
  method: 'mulberry32';
  /** 无符号 32 位种子。 */
  seed: number;
  /** 初态活格密度 (0..1)，rnd() < density 时置活。 */
  density: number;
  /** 生成时调用随机数的次数 = width*height。 */
  draws: number;
}

/** 单代演化的遥测数据，用于性能面板与验证报告。 */
export interface StepTelemetry {
  /** 本代实际执行规则判定的格数（密集引擎恒为 width*height）。 */
  cellsJudged: number;
  /** 检查的邻位槽位数（密集引擎 = 8*width*height，含越界槽位）。 */
  neighborSlotsInspected: number;
  /** 邻居累计：所有格的“活邻居数”之和 = 实际遇到的活邻次数。 */
  neighborAccumulations: number;
  /** 邻域计数累加操作次数（稀疏引擎中对计数 Map 的自增次数 = 每个活格贡献 8 次）。 */
  countIncrements: number;
  /** 演化前活格数。 */
  liveBefore: number;
  /** 演化后活格数。 */
  liveAfter: number;
  /** 本代出生数（旧代死 → 新代活）。 */
  births: number;
  /** 本代死亡数（旧代活 → 新代死）。 */
  deaths: number;
  /** 本代存活数（旧代活且命中 S）。 */
  survived: number;
  /** 引擎路径：dense-double-buffer | sparse-set | naive-reference。 */
  engine: string;
  /** 稀疏路径是否因 B0 而完整扫描全域。 */
  fullDomainScanForB0: boolean;
  /** 稀疏候选集合峰值大小（不含计数 Map 键之外的信息）。 */
  candidatePeak: number;
  /** 双缓冲常驻字节数（两份 Uint8Array）。 */
  arrayResidentBytes: number;
  /** 活格 Set 常驻条目数（演化后）。 */
  setResidentEntries: number;
  /** 本代耗时（毫秒，performance.now 差值；Node 下为高精度时钟）。 */
  elapsedMs: number;
}

export interface StepResult {
  grid: CellGrid;
  telemetry: StepTelemetry;
}

/** 单个格的判定来源（点击检视用）。 */
export interface CellDecision {
  x: number;
  y: number;
  index: number;
  /** 被检视代（当前显示代）该格的值。 */
  currentValue: 0 | 1;
  /** 上一代该格的值；第 0 代为 null（初态无前代）。 */
  previousValue: 0 | 1 | null;
  /** 依据的旧代网格（始终是“上一代”，保证同步语义）。 */
  neighborCount: number;
  /** 8 个邻居的明细，按 NEIGHBOR_OFFSETS 顺序；越界（fixed0）标记 outside=true。 */
  neighbors: Array<{
    dx: number;
    dy: number;
    x: number;
    y: number;
    value: 0 | 1;
    outside: boolean;
    wrapped: boolean;
  }>;
  ruleCode: string;
  /** 判定结论。 */
  outcome: 'birth' | 'survive' | 'die' | 'still-dead' | 'initial';
  /** 命中的集合，如 B3 / S23；未命中给出原因。 */
  matchedClause: string;
  explanation: string;
}
