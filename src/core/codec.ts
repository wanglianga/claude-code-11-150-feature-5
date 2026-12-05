import type { BoundaryMode, CellGrid, PrngSpec, Rule } from './types';
import { MAX_SIZE, MIN_SIZE } from './types';
import { isValidRule } from './rule';

/**
 * 实验工程 JSON 编解码。
 * JSON 保存：完整当前状态（每格 0/1 的 base64 紧凑载荷）、代号规则 B/S、
 * 边界模式、宽高、随机方法与种子、代游标、初态与（可选）完整代际历史、来源分支。
 * 重新载入后用 current 作为 cursor 代网格，调用同一规则核心继续下一代即与原运行一致。
 */

export const EXPERIMENT_FORMAT = 'cell-workbench-experiment';
export const EXPERIMENT_FORMAT_VERSION = 1;
export const APP_ID = 'cell-workbench';

export interface SerializedGrid {
  encoding: 'base64-u8';
  width: number;
  height: number;
  /** Uint8Array 的标准 base64（每字节一个格值 0/1）。 */
  data: string;
}

export interface ExperimentJSON {
  format: typeof EXPERIMENT_FORMAT;
  formatVersion: number;
  app: typeof APP_ID;
  /** 可选：Workbench Run  id，便于载入后与内存分支对应。 */
  runId?: string;
  exportedAt: string;
  name: string;
  config: {
    width: number;
    height: number;
    boundary: BoundaryMode;
    rule: Rule;
  };
  /** 若初态由随机生成，记录具体 PRNG 方法、种子、密度与抽取次数；手绘/图样为 null。 */
  prng: PrngSpec | null;
  /** 运行游标：当前显示代序号（0 = 初态）。 */
  generation: number;
  /** 初态网格（第 0 代）。 */
  initial: SerializedGrid;
  /** 当前游标代网格（必须与 history[generation] 一致，若提供 history）。 */
  current: SerializedGrid;
  /** 可选：完整代际快照，history[0] 即 initial。 */
  history?: SerializedGrid[];
  provenance?: {
    parentRunId?: string;
    parentGeneration?: number;
    note?: string;
  };
}

const B64_CHUNK = 0x4000;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    const part = bytes.subarray(i, Math.min(i + B64_CHUNK, bytes.length));
    let chunk = '';
    for (let j = 0; j < part.length; j++) chunk += String.fromCharCode(part[j]);
    binary += chunk;
  }
  // btoa 在浏览器与 Node 22 均为全局；对纯 Latin1 二进制串安全。
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i) & 0xff;
  return out;
}

export function encodeGrid(grid: CellGrid, width: number, height: number): SerializedGrid {
  if (grid.length !== width * height) {
    throw new Error(`网格长度 ${grid.length} 与 ${width}x${height}=${width * height} 不一致`);
  }
  return { encoding: 'base64-u8', width, height, data: bytesToBase64(grid) };
}

export function decodeGrid(payload: SerializedGrid): CellGrid {
  if (payload.encoding !== 'base64-u8') throw new Error(`不支持的网格编码: ${payload.encoding}`);
  if (payload.width < MIN_SIZE || payload.width > MAX_SIZE || payload.height < MIN_SIZE || payload.height > MAX_SIZE) {
    throw new Error(`尺寸超出允许范围 ${MIN_SIZE}..${MAX_SIZE}`);
  }
  const bytes = base64ToBytes(payload.data);
  if (bytes.length !== payload.width * payload.height) {
    throw new Error('base64 解码长度与宽高乘积不符，文件可能已损坏');
  }
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0 && bytes[i] !== 1) throw new Error('网格载荷含非二值格');
  }
  return bytes;
}

export interface SerializeRunInput {
  runId?: string;
  name: string;
  width: number;
  height: number;
  boundary: BoundaryMode;
  rule: Rule;
  prng: PrngSpec | null;
  /** history[0] = 初态；history[cursor] = 当前显示。 */
  history: CellGrid[];
  cursor: number;
  provenance?: ExperimentJSON['provenance'];
  exportedAt?: string;
  /** 是否携带完整历史（默认 true；关闭时只存初态+当前）。 */
  includeHistory?: boolean;
}

export function serializeExperiment(input: SerializeRunInput): string {
  const { history, cursor } = input;
  if (history.length === 0) throw new Error('无可序列化的运行历史');
  if (cursor < 0 || cursor >= history.length) throw new Error('游标越界');
  const initial = history[0];
  const current = history[cursor];
  const doc: ExperimentJSON = {
    format: EXPERIMENT_FORMAT,
    formatVersion: EXPERIMENT_FORMAT_VERSION,
    app: APP_ID,
    runId: input.runId,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    name: input.name,
    config: {
      width: input.width,
      height: input.height,
      boundary: input.boundary,
      rule: { birth: [...input.rule.birth].sort((a, b) => a - b), survival: [...input.rule.survival].sort((a, b) => a - b) },
    },
    prng: input.prng ? { ...input.prng } : null,
    generation: cursor,
    initial: encodeGrid(initial, input.width, input.height),
    current: encodeGrid(current, input.width, input.height),
    provenance: input.provenance,
  };
  if (input.includeHistory !== false) {
    doc.history = history.map((g) => encodeGrid(g, input.width, input.height));
  }
  return JSON.stringify(doc);
}

export interface ParsedExperiment {
  doc: ExperimentJSON;
  initial: CellGrid;
  current: CellGrid;
  history: CellGrid[];
}

/** 解析并严格校验导入的 JSON；任何半更新/损坏都抛错，由 UI 提示，不污染当前运行。 */
export function parseExperiment(jsonText: string): ParsedExperiment {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`JSON 解析失败：${(err as Error).message}`);
  }
  const doc = raw as ExperimentJSON;
  if (!doc || typeof doc !== 'object') throw new Error('不是有效的实验 JSON');
  if (doc.format !== EXPERIMENT_FORMAT) throw new Error(`格式标识不符：${String(doc.format)}`);
  if (doc.formatVersion !== EXPERIMENT_FORMAT_VERSION) {
    throw new Error(`不支持的格式版本：${String(doc.formatVersion)}（本程序支持 v${EXPERIMENT_FORMAT_VERSION}）`);
  }
  const cfg = doc.config;
  if (!cfg || !Number.isInteger(cfg.width) || !Number.isInteger(cfg.height)) {
    throw new Error('缺少合法 config.width/height');
  }
  if (cfg.width < MIN_SIZE || cfg.width > MAX_SIZE || cfg.height < MIN_SIZE || cfg.height > MAX_SIZE) {
    throw new Error(`宽高必须在 ${MIN_SIZE}..${MAX_SIZE} 之间`);
  }
  if (cfg.boundary !== 'fixed0' && cfg.boundary !== 'torus') {
    throw new Error(`未知边界模式：${String(cfg.boundary)}`);
  }
  if (!cfg.rule || !isValidRule(cfg.rule)) throw new Error('规则 B/S 必须是 0..8 的子集数组');
  if (!doc.initial || !doc.current) throw new Error('缺少 initial/current 网格载荷');

  const initial = decodeGrid(doc.initial);
  const current = decodeGrid(doc.current);

  let history: CellGrid[];
  if (Array.isArray(doc.history) && doc.history.length > 0) {
    history = doc.history.map((p) => decodeGrid(p));
    if (doc.generation < 0 || doc.generation >= history.length) {
      throw new Error('generation 游标与 history 长度不一致');
    }
    if (!gridsSame(history[doc.generation], current)) {
      throw new Error('current 载荷与 history[generation] 不一致（代号与状态不对应）');
    }
    if (!gridsSame(history[0], initial)) {
      throw new Error('initial 载荷与 history[0] 不一致');
    }
  } else {
    history = [initial];
    if (doc.generation !== 0) {
      // 无历史但声明了非零代：无法重建游标，拒绝以免半更新。
      throw new Error('文件未包含 history，无法恢复非 0 代游标');
    }
    if (!gridsSame(initial, current)) throw new Error('generation=0 时 current 必须等于 initial');
  }

  if (doc.prng) {
    const p = doc.prng;
    if (p.method !== 'mulberry32' || !Number.isInteger(p.seed) || p.seed < 0 || p.seed > 0xffffffff) {
      throw new Error('prng 字段必须记录 mulberry32 与 32 位种子');
    }
  }

  return { doc, initial, current, history };
}

function gridsSame(a: CellGrid, b: CellGrid): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 浏览器端下载文本文件。 */
export function downloadTextFile(filename: string, text: string, mime = 'application/json'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  triggerDownload(URL.createObjectURL(blob), filename);
}

/** 浏览器端下载 dataURL / objectURL。 */
export function triggerDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
