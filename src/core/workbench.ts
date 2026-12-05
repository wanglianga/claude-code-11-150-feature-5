import { stepDense } from './engine';
import { generateRandomGrid } from './prng';
import { GLIDER, placePattern } from './patterns';
import { resizeGrid } from './edit';
import { ruleCode } from './rule';
import type { BoundaryMode, CellGrid, PrngSpec, Rule, StepTelemetry } from './types';

/**
 * Workbench —— 与框架无关的元胞工作台状态机。
 *
 * 核心不变量（对应题目“代号和状态不可半更新”“旧异步代不能盖新笔划”）：
 * 1. 每个 Run 绑定唯一且不可变的 config（宽高/边界/规则代号）与完整 history；
 *    规则/边界/尺寸任何变化都 createRun() 建立新运行，旧 Run 原样保留可回看。
 * 2. 任何编辑（整笔/矩形/清空/随机/图样）都先在副本上完成，结束时一次性
 *    commitEdit() 生成“新初态分支 Run”，单次 emit，UI 不会看到半更新。
 * 3. 四个版本号分别持有：initial（初态版本）、config（代号版本）、
 *    cursor（运行游标版本）、display（当前显示版本）；epoch 每次分支/换运行 +1，
 *    供播放定时器与异步任务识别自己是否已过期。
 * 4. 所有演化均为同步双缓冲步进；播放由 PlaybackController 的递归定时器驱动，
 *    pause() 立即清定时器并使令牌失效 —— 暂停后不会再走一代。
 */

export interface RunConfig {
  width: number;
  height: number;
  boundary: BoundaryMode;
  rule: Rule;
}

export interface RunRecord {
  id: string;
  name: string;
  createdAt: number;
  config: RunConfig;
  prng: PrngSpec | null;
  /** history[0] 为该 Run 的初态；history[cursor] 为当前显示代。 */
  history: CellGrid[];
  cursor: number;
  /** 编辑分支来源（用于撤销与谱系展示）。 */
  parentRunId: string | null;
  parentGeneration: number | null;
  editKind: EditKind | null;
  editLabel: string | null;
  /** 最近一次步进遥测（仅内存展示，不参与序列化）。 */
  lastTelemetry: StepTelemetry | null;
}

export type EditKind = 'stroke' | 'rect' | 'clear' | 'random' | 'pattern' | 'resize' | 'import';

export interface VersionVector {
  initial: number;
  config: number;
  cursor: number;
  display: number;
  epoch: number;
  /** 任意变更的单调总修订号，供 useSyncExternalStore 作为快照。 */
  revision: number;
}

export interface BranchRef {
  runId: string;
  generation: number;
  label?: string;
}

let runSeq = 0;
export function makeRunId(): string {
  runSeq = (runSeq + 1) % 1_000_000;
  const rand = (Math.floor(Math.random() * 0xffffff) >>> 0).toString(36);
  return `run_${Date.now().toString(36)}_${runSeq.toString(36)}_${rand}`;
}

export interface CreateRunInput {
  name: string;
  config: RunConfig;
  initial: CellGrid;
  prng?: PrngSpec | null;
  parent?: BranchRef | null;
  editKind?: EditKind | null;
  editLabel?: string | null;
  /** 是否立即激活（默认 true）。 */
  activate?: boolean;
  id?: string;
  createdAt?: number;
  /** 载入已有历史（JSON/IDB 恢复用）。 */
  history?: CellGrid[];
  cursor?: number;
}

export class Workbench {
  runs: RunRecord[] = [];
  activeRunId: string;
  versions: VersionVector = { initial: 0, config: 0, cursor: 0, display: 0, epoch: 0, revision: 0 };
  lastTelemetry: StepTelemetry | null = null;
  /** 最近一次画布绘图工作统计（由 CanvasView 回报）。 */
  lastDrawStats: DrawStats | null = null;

  private listeners = new Set<() => void>();

  constructor() {
    // 默认欢迎实验：64×64 固定边界，中心一枚五格滑翔机，打开即可播放/单步。
    const width = 64;
    const height = 64;
    const initial = new Uint8Array(width * height);
    placePattern(initial, width, height, GLIDER, 30, 28);
    const run = this.createRun({
      name: '默认实验 · 滑翔机',
      config: { width, height, boundary: 'fixed0', rule: { birth: [3], survival: [2, 3] } },
      initial,
      editKind: null,
      editLabel: '内置滑翔机',
      createdAt: 0,
    });
    this.activeRunId = run.id;
    // 构造期间的 emit 无人订阅，版本号保留非零初值也无妨；归零让面板从 v0 开始叙述。
    this.versions = { initial: 1, config: 1, cursor: 0, display: 1, epoch: 1, revision: 1 };
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit(): void {
    this.versions.revision++;
    for (const fn of this.listeners) fn();
  }

  get activeRun(): RunRecord {
    const run = this.runs.find((r) => r.id === this.activeRunId);
    if (!run) throw new Error(`活动运行不存在: ${this.activeRunId}`);
    return run;
  }

  get activeRunSafe(): RunRecord | null {
    return this.runs.find((r) => r.id === this.activeRunId) ?? null;
  }

  get displayedGrid(): CellGrid {
    const run = this.activeRun;
    return run.history[run.cursor];
  }

  get ruleCodeLabel(): string {
    return ruleCode(this.activeRun.config.rule);
  }

  get canUndoEdit(): boolean {
    return !!this.activeRun.parentRunId && this.runs.some((r) => r.id === this.activeRun!.parentRunId);
  }

  /** 当前 epoch 的快照值；异步任务启动时记录，回调时比对。 */
  currentEpoch(): number {
    return this.versions.epoch;
  }

  createRun(input: CreateRunInput): RunRecord {
    const initialCopy = input.initial.slice();
    const history = input.history ? input.history.map((g) => g.slice()) : [initialCopy];
    const cursor = input.cursor ?? 0;
    if (cursor < 0 || cursor >= history.length) throw new Error('createRun: cursor 越界');

    const run: RunRecord = {
      id: input.id ?? makeRunId(),
      name: input.name,
      createdAt: input.createdAt ?? Date.now(),
      config: {
        width: input.config.width,
        height: input.config.height,
        boundary: input.config.boundary,
        rule: { birth: [...input.config.rule.birth], survival: [...input.config.rule.survival] },
      },
      prng: input.prng ? { ...input.prng } : null,
      history,
      cursor,
      parentRunId: input.parent?.runId ?? null,
      parentGeneration: input.parent?.generation ?? null,
      editKind: input.editKind ?? null,
      editLabel: input.editLabel ?? null,
      lastTelemetry: null,
    };
    // 同一 id 重复载入时替换（IDB/JSON 恢复场景）。
    const existing = this.runs.findIndex((r) => r.id === run.id);
    if (existing >= 0) this.runs[existing] = run;
    else this.runs.push(run);

    if (input.activate !== false) {
      this.activeRunId = run.id;
      this.versions.initial++;
      this.versions.config++;
      this.versions.cursor = cursor;
      this.versions.display++;
      this.versions.epoch++;
    }
    this.emit();
    return run;
  }

  /** 切换到已有 Run 回看（旧实验始终保留在 runs 列表与 IndexedDB 库中）。 */
  activateRun(id: string): boolean {
    const run = this.runs.find((r) => r.id === id);
    if (!run || id === this.activeRunId) return !!run;
    this.activeRunId = id;
    this.versions.cursor = run.cursor;
    this.versions.display++;
    this.versions.epoch++; // 使任何旧播放/异步链失效
    this.emit();
    return true;
  }

  /** 游标移动（回看已记录的代际，不重新演化）。 */
  seek(generation: number): void {
    const run = this.activeRun;
    const g = Math.max(0, Math.min(run.history.length - 1, Math.floor(generation)));
    if (g === run.cursor) return;
    run.cursor = g;
    this.versions.cursor++;
    this.versions.display++;
    this.emit();
  }

  seekStart(): void {
    this.seek(0);
  }

  seekLatest(): void {
    this.seek(this.activeRun.history.length - 1);
  }

  /**
   * 逐代前进一代（同步）。
   * 若游标停在历史中段（回看过往），则从该代重新演化并截断未来分支
   * （同 config 下结果与既有未来一致；截断保证历史与游标严格对应）。
   */
  stepForward(): StepTelemetry {
    const run = this.activeRun;
    const oldGrid = run.history[run.cursor];
    const { grid: next, telemetry } = stepDense(
      oldGrid,
      run.config.width,
      run.config.height,
      run.config.rule,
      run.config.boundary,
    );
    if (run.cursor < run.history.length - 1) {
      run.history.length = run.cursor + 1;
    }
    run.history.push(next);
    run.cursor = run.history.length - 1;
    run.lastTelemetry = telemetry;
    this.lastTelemetry = telemetry;
    this.versions.cursor++;
    this.versions.display++;
    this.emit();
    return telemetry;
  }

  /**
   * 提交一笔编辑结果为新初态分支。
   * @param draft 已完成编辑的网格（基于被编辑时的显示代副本）。
   */
  commitEdit(draft: CellGrid, meta: { kind: EditKind; label: string; name?: string }): RunRecord {
    const source = this.activeRun;
    const parent: BranchRef = { runId: source.id, generation: source.cursor, label: source.name };
    const name = meta.name ?? `${source.name} · ${meta.label}`;
    return this.createRun({
      name,
      config: source.config,
      initial: draft,
      prng: null,
      parent,
      editKind: meta.kind,
      editLabel: meta.label,
    });
  }

  /** 在当前显示网格副本上执行一个编辑突变，然后提交为分支（清空/随机/图样等即时编辑）。 */
  editCurrent(mutator: (draft: CellGrid) => void, meta: { kind: EditKind; label: string }): RunRecord {
    const draft = this.displayedGrid.slice();
    mutator(draft);
    return this.commitEdit(draft, meta);
  }

  clearAll(): RunRecord {
    return this.editCurrent((d) => d.fill(0), { kind: 'clear', label: '清空全域' });
  }

  applyRandom(seed: number, density: number): RunRecord {
    const run = this.activeRun;
    const { grid, prng } = generateRandomGrid(run.config.width, run.config.height, seed, density);
    // 随机初态本身就是新分支的初态（不基于旧网格），但保留谱系来源。
    const source = run;
    const parent: BranchRef = { runId: source.id, generation: source.cursor, label: source.name };
    return this.createRun({
      name: `${source.name} · 随机 seed=${seed}`,
      config: source.config,
      initial: grid,
      prng,
      parent,
      editKind: 'random',
      editLabel: `mulberry32 seed=${seed} p=${density}`,
    });
  }

  /** 放置内置图样（写入当前显示网格副本后分支）。 */
  placePattern(patternCells: ReadonlyArray<readonly [number, number]>, pw: number, ph: number, name: string, originX: number, originY: number): RunRecord {
    return this.editCurrent((draft) => {
      const pattern = { id: name, name, width: pw, height: ph, cells: patternCells, description: '' };
      placePattern(draft, this.activeRun.config.width, this.activeRun.config.height, pattern, originX, originY);
    }, { kind: 'pattern', label: `放置${name}` });
  }

  /**
   * 盖章采用 CAW1 图样：draft 已由 caw1.planStamp 按“当前实验边界”算好
   * （固定域裁切计数/环面模坐标合并都在 UI 确认后执行）。
   * 这里只把草稿提交为新初态分支，config（含边界、B/S）保持当前实验不变，
   * 因此不可能沿用源文件边界悄悄改变当前实验。
   */
  adoptCaw1(draft: CellGrid, sourceName: string): RunRecord {
    return this.commitEdit(draft, { kind: 'pattern', label: `CAW1 盖章 · ${sourceName}` });
  }

  /**
   * 应用新的代号/边界/尺寸 —— 一律建立新运行。
   * 尺寸变化时把当前显示网格左上角对齐映射到新域；规则/边界变化时沿用当前显示格集合。
   */
  applyConfig(patch: Partial<RunConfig>, label?: string): RunRecord | null {
    const source = this.activeRun;
    const nextConfig: RunConfig = {
      width: patch.width ?? source.config.width,
      height: patch.height ?? source.config.height,
      boundary: patch.boundary ?? source.config.boundary,
      rule: patch.rule ?? source.config.rule,
    };
    const same =
      nextConfig.width === source.config.width &&
      nextConfig.height === source.config.height &&
      nextConfig.boundary === source.config.boundary &&
      ruleEqual(nextConfig.rule, source.config.rule);
    if (same) return null;

    let initial: CellGrid;
    if (nextConfig.width !== source.config.width || nextConfig.height !== source.config.height) {
      initial = resizeGrid(
        source.history[source.cursor],
        source.config.width,
        source.config.height,
        nextConfig.width,
        nextConfig.height,
      );
    } else {
      initial = source.history[source.cursor].slice();
    }
    const code = ruleCode(nextConfig.rule);
    const boundaryTag = nextConfig.boundary === 'torus' ? '环面' : '固定0';
    const autoLabel = label ?? `新代号 ${code} · ${boundaryTag} · ${nextConfig.width}×${nextConfig.height}`;
    return this.createRun({
      name: `${source.name} → ${autoLabel}`,
      config: nextConfig,
      initial,
      prng: null,
      parent: { runId: source.id, generation: source.cursor, label: source.name },
      editKind: 'resize',
      editLabel: autoLabel,
    });
  }

  /** 撤销编辑/改规则：回到父运行并恢复其游标（子运行保留，可从运行列表重新进入）。 */
  undoBranch(): RunRecord | null {
    const run = this.activeRun;
    if (!run.parentRunId) return null;
    const parent = this.runs.find((r) => r.id === run.parentRunId);
    if (!parent) return null;
    this.activeRunId = parent.id;
    this.versions.cursor = parent.cursor;
    this.versions.display++;
    this.versions.epoch++;
    this.emit();
    return parent;
  }

  /** 从解析后的实验 JSON / IndexedDB 记录载入为一个新运行（保留其历史与游标）。 */
  loadExperiment(input: {
    id?: string;
    name: string;
    config: RunConfig;
    prng: PrngSpec | null;
    history: CellGrid[];
    cursor: number;
    createdAt?: number;
  }): RunRecord {
    return this.createRun({
      id: input.id,
      name: input.name,
      config: input.config,
      initial: input.history[0],
      prng: input.prng,
      history: input.history,
      cursor: input.cursor,
      createdAt: input.createdAt,
      editKind: 'import',
      editLabel: '载入工程',
    });
  }

  setDrawStats(stats: DrawStats | null): void {
    this.lastDrawStats = stats;
    // 绘图统计不触发 React 重渲染（CanvasView 自己用 ref + 低频回调展示）。
  }
}

export interface DrawStats {
  /** 本次绘制写入的像素数（= width*height 的 ImageData 上传）。 */
  pixelsWritten: number;
  rgbaBytes: number;
  /** 相对上一帧实际变化的格数。 */
  changedCells: number;
  /** ImageData 构建 + putImageData + 缩放绘制耗时 ms。 */
  renderMs: number;
  /** 本次笔画累计改变的格数（编辑时）。 */
  strokeChangedCells?: number;
  at: number;
}

export function ruleEqual(a: Rule, b: Rule): boolean {
  if (a.birth.length !== b.birth.length || a.survival.length !== b.survival.length) return false;
  const ab = [...a.birth].sort((x, y) => x - y);
  const bb = [...b.birth].sort((x, y) => x - y);
  const as = [...a.survival].sort((x, y) => x - y);
  const bs = [...b.survival].sort((x, y) => x - y);
  return ab.every((v, i) => v === bb[i]) && as.every((v, i) => v === bs[i]);
}

/**
 * 播放控制器：递归 setTimeout 驱动 wb.stepForward()。
 * - play() 生成新令牌；pause() 递增令牌并 clearTimeout，排队中的旧 tick 即使被调度也会因令牌不符退出；
 * - 编辑流程必须先 pause() 再 commitEdit()（React 层保证），epoch/令牌双重防止旧代覆盖新分支；
 * - 速度单位：代/秒。
 */
export class PlaybackController {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private token = 0;
  private _speed = 12;
  playing = false;

  constructor(private readonly wb: Workbench) {}

  get speed(): number {
    return this._speed;
  }

  setSpeed(gensPerSecond: number): void {
    this._speed = Math.max(1, Math.min(120, Math.round(gensPerSecond)));
    // 播放中调速：无需重建定时器，下一个 tick 使用新延迟即可（递归读取 this._speed）。
  }

  play(): void {
    if (this.playing) return;
    this.playing = true;
    const myToken = ++this.token;
    const scheduleNext = () => {
      const delay = 1000 / this._speed;
      this.timer = setTimeout(() => {
        if (myToken !== this.token || !this.playing) return;
        this.wb.stepForward();
        scheduleNext();
      }, delay);
    };
    scheduleNext();
  }

  pause(): void {
    this.token++;
    this.playing = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /** 显式单步：若正在播放先暂停（单步按钮语义明确），然后恰好前进一代。 */
  stepOnce(): StepTelemetry {
    this.pause();
    return this.wb.stepForward();
  }

  dispose(): void {
    this.pause();
  }
}
