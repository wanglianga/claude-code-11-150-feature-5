import type { BoundaryMode, CellGrid, Rule } from './types';
import { MAX_SIZE, MIN_SIZE } from './types';

/**
 * CAW1 —— 独立于实验工程 JSON 的二进制“图样包”格式。
 *
 * 一个包只保存：一幅完整二值初态、B/S 规则位掩码、固定零(fixed0)或环面(torus)边界；
 * 不保存运行游标、代际历史、PRNG 状态等任何运行期信息。宽高限定 4..512。
 *
 * 文件布局（全部多字节整数均为小端，头固定 18 字节）：
 *   偏移 0..3   4 个 ASCII 字节 'C' 'A' 'W' '1'（0x43 0x41 0x57 0x31）
 *   偏移 4..5   u16 宽 width
 *   偏移 6..7   u16 高 height
 *   偏移 8      u8  编码标记：0=行优先位打包，1=活段表
 *   偏移 9..10  u16 B（出生）位掩码，仅低 9 位可用，位 n=计数 n
 *   偏移 11..12 u16 S（存活）位掩码，仅低 9 位可用
 *   偏移 13     u8  边界：0=fixed0（域外恒 0），1=torus（模宽/模高）
 *   偏移 14..17 u32 载荷字节数 payloadBytes
 *
 * 标记 0（位打包）载荷：恰 ceil(width*height/8) 字节。
 *   展平格号 i（行优先 i=y*width+x）位于第 floor(i/8) 字节，
 *   从该字节最低位起第 (i mod 8) 位（1=活）；尾部不用位必须为 0。
 *
 * 标记 1（活段表）载荷：u32 活段数 N，随后 N 个 (u32 起始格号, u32 正长度) 描述。
 *   段按展平格号连续（跨行不断段），严格递增、互不重叠、互不相接（相邻即非法，
 *   因为相邻活格本应合并为一段）；所有段完全落在 [0, width*height) 内；
 *   空图允许 N=0（载荷恰 4 字节）；不携带任何死段。
 *
 * 不变量：文件长度必须恰等于 18 + payloadBytes，多一字节少一字节都拒绝。
 */

export const CAW1_MAGIC = [0x43, 0x41, 0x57, 0x31] as const;
export const CAW1_HEADER_SIZE = 18;
export const CAW1_MIME = 'application/octet-stream';
export const CAW1_EXTENSION = '.caw1';

export const ENCODING_BITPACK = 0 as const;
export const ENCODING_SEGMENTS = 1 as const;
export type Caw1Encoding = 0 | 1;
/** 导出时可交给实现按自适应规则选编码。 */
export type Caw1EncodingChoice = Caw1Encoding | 'adaptive';

export const BOUNDARY_FIXED0 = 0 as const;
export const BOUNDARY_TORUS = 1 as const;

const MASK_9BIT = 0x1ff;
const MASK_16BIT = 0xffff;

export interface Caw1Header {
  width: number;
  height: number;
  marker: Caw1Encoding;
  birthMask: number;
  survivalMask: number;
  boundaryByte: 0 | 1;
  payloadBytes: number;
}

export interface Caw1Package {
  header: Caw1Header;
  /** 完整文件字节（头+载荷），视图指向独立 ArrayBuffer。 */
  bytes: Uint8Array;
  /** 载荷视图（bytes 的子区间，不复制）。 */
  payload: Uint8Array;
  rule: Rule;
  boundary: BoundaryMode;
  /** 活格总数（校验时逐格统计，段表路径同时核对段描述覆盖数）。 */
  liveCount: number;
  /** 段表路径的段数（位包路径为 null）。 */
  segmentCount: number | null;
}

/** 查询访问统计：口径在各字段注释中固定，验证报告与 UI 共用同一计数实现。 */
export interface Caw1QueryStats {
  /** 本次查询从载荷区实际读取的字节总数（位包=去重后的字节；段表=8×检视描述符数）。 */
  payloadBytesRead: number;
  /** 整数比较次数（位包定位无需比较；段表每个检视描述符 2 次：start<=i 与 i<end）。 */
  comparisons: number;
  /** 返回的格数（窗口格数；单格=1）。 */
  cellsReturned: number;
  /** 位包路径访问的载荷字节数（去重后）。 */
  bitByteAccesses: number;
  /** 段表路径检视的描述符个数（每个 8 字节）。 */
  descriptorAccesses: number;
  /** 索引路径：二分探测比较次数（参考扫描路径为 0）。 */
  indexComparisons: number;
  /** 索引路径：驻留索引读取字节数（参考扫描路径为 0）。 */
  indexBytesRead: number;
}

export interface Caw1Window {
  x0: number;
  y0: number;
  width: number;
  height: number;
  /** 窗口二值格，行优先，长度 width*height。 */
  grid: CellGrid;
  stats: Caw1QueryStats;
}

function emptyStats(cells: number): Caw1QueryStats {
  return {
    payloadBytesRead: 0,
    comparisons: 0,
    cellsReturned: cells,
    bitByteAccesses: 0,
    descriptorAccesses: 0,
    indexComparisons: 0,
    indexBytesRead: 0,
  };
}

// ---------------------------------------------------------------------------
// 规则 / 边界 与字节互转
// ---------------------------------------------------------------------------

export function countsToMask(counts: readonly number[]): number {
  let mask = 0;
  for (const n of counts) {
    if (!Number.isInteger(n) || n < 0 || n > 8) throw new Error(`规则计数超出 0..8：${n}`);
    mask |= 1 << n;
  }
  return mask & MASK_16BIT;
}

export function maskToCounts(mask: number): number[] {
  const out: number[] = [];
  for (let n = 0; n <= 8; n++) if (mask & (1 << n)) out.push(n);
  return out;
}

export function boundaryToByte(boundary: BoundaryMode): 0 | 1 {
  return boundary === 'torus' ? BOUNDARY_TORUS : BOUNDARY_FIXED0;
}

export function byteToBoundary(b: number): BoundaryMode {
  return b === BOUNDARY_TORUS ? 'torus' : 'fixed0';
}

export function ruleFromMasks(birthMask: number, survivalMask: number): Rule {
  return { birth: maskToCounts(birthMask), survival: maskToCounts(survivalMask) };
}

// ---------------------------------------------------------------------------
// 编码
// ---------------------------------------------------------------------------

export interface EncodeInput {
  grid: CellGrid;
  width: number;
  height: number;
  rule: Rule;
  boundary: BoundaryMode;
  /** 0=固定位包；1=固定段表；'adaptive'=按载荷字节数自适应（见 chooseAdaptiveEncoding）。 */
  encoding: Caw1EncodingChoice;
}

export interface EncodeResult {
  bytes: Uint8Array;
  marker: Caw1Encoding;
  payloadBytes: number;
  bitPayloadBytes: number;
  segmentPayloadBytes: number;
  segmentCount: number;
  /** 自适应时记录选择理由；固定编码时说明为开发者指定。 */
  choiceReason: string;
}

/** 把二值网格展平扫描为连续活段（跨行不断段）。 */
export function collectLiveSegments(grid: CellGrid): Array<{ start: number; length: number }> {
  const segments: Array<{ start: number; length: number }> = [];
  let i = 0;
  const n = grid.length;
  while (i < n) {
    if (grid[i] !== 1) {
      i++;
      continue;
    }
    const start = i;
    while (i < n && grid[i] === 1) i++;
    segments.push({ start, length: i - start });
  }
  return segments;
}

export function bitPayloadByteCount(width: number, height: number): number {
  return Math.ceil((width * height) / 8);
}

export function segmentPayloadByteCount(segmentCount: number): number {
  return 4 + segmentCount * 8;
}

/**
 * 自适应规则（显式、可复算）：
 *   段表载荷严格小于位包载荷 → 选段表；否则（含相等）选位包。
 * 理由：位包单格可直接定位 1 字节，平局时保留可定位性；空白/长连续区由段表胜出。
 */
export function chooseAdaptiveEncoding(
  width: number,
  height: number,
  segmentCount: number,
): { marker: Caw1Encoding; bitPayloadBytes: number; segmentPayloadBytes: number; reason: string } {
  const bitBytes = bitPayloadByteCount(width, height);
  const segBytes = segmentPayloadByteCount(segmentCount);
  if (segBytes < bitBytes) {
    return {
      marker: ENCODING_SEGMENTS,
      bitPayloadBytes: bitBytes,
      segmentPayloadBytes: segBytes,
      reason: `自适应：段表 ${segBytes}B < 位包 ${bitBytes}B，选段表`,
    };
  }
  return {
    marker: ENCODING_BITPACK,
    bitPayloadBytes: bitBytes,
    segmentPayloadBytes: segBytes,
    reason: `自适应：位包 ${bitBytes}B <= 段表 ${segBytes}B（平局保留位包的单字节直接定位），选位包`,
  };
}

function validateEncodeDims(width: number, height: number, grid: CellGrid): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < MIN_SIZE || width > MAX_SIZE || height < MIN_SIZE || height > MAX_SIZE) {
    throw new Error(`CAW1 宽高必须是 ${MIN_SIZE}..${MAX_SIZE} 的整数，收到 ${width}x${height}`);
  }
  if (grid.length !== width * height) throw new Error(`网格长度 ${grid.length} 与 ${width}x${height}=${width * height} 不一致`);
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== 0 && grid[i] !== 1) throw new Error(`CAW1 只接受二值格，位置 ${i} 出现 ${grid[i]}`);
  }
}

function writeHeader(out: DataView, header: Caw1Header): void {
  out.setUint8(0, CAW1_MAGIC[0]);
  out.setUint8(1, CAW1_MAGIC[1]);
  out.setUint8(2, CAW1_MAGIC[2]);
  out.setUint8(3, CAW1_MAGIC[3]);
  out.setUint16(4, header.width, true);
  out.setUint16(6, header.height, true);
  out.setUint8(8, header.marker);
  out.setUint16(9, header.birthMask & MASK_16BIT, true);
  out.setUint16(11, header.survivalMask & MASK_16BIT, true);
  out.setUint8(13, header.boundaryByte);
  out.setUint32(14, header.payloadBytes, true);
}

function encodeBitPack(grid: CellGrid, width: number, height: number): Uint8Array {
  const payload = new Uint8Array(bitPayloadByteCount(width, height));
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === 1) payload[i >> 3] |= 1 << (i & 7);
  }
  return payload;
}

function encodeSegments(segments: Array<{ start: number; length: number }>): Uint8Array {
  const payload = new Uint8Array(segmentPayloadByteCount(segments.length));
  const dv = new DataView(payload.buffer);
  dv.setUint32(0, segments.length, true);
  let off = 4;
  for (const seg of segments) {
    dv.setUint32(off, seg.start, true);
    dv.setUint32(off + 4, seg.length, true);
    off += 8;
  }
  return payload;
}

export function encodeCaw1(input: EncodeInput): EncodeResult {
  const { grid, width, height, rule, boundary } = input;
  validateEncodeDims(width, height, grid);
  const birthMask = countsToMask(rule.birth);
  const survivalMask = countsToMask(rule.survival);
  const segments = collectLiveSegments(grid);
  const bitBytes = bitPayloadByteCount(width, height);
  const segBytes = segmentPayloadByteCount(segments.length);

  let marker: Caw1Encoding;
  let choiceReason: string;
  if (input.encoding === 'adaptive') {
    const choice = chooseAdaptiveEncoding(width, height, segments.length);
    marker = choice.marker;
    choiceReason = choice.reason;
  } else {
    marker = input.encoding;
    choiceReason =
      marker === ENCODING_BITPACK
        ? `开发者固定位包（位包 ${bitBytes}B；同类图段表需 ${segBytes}B）`
        : `开发者固定段表（段表 ${segBytes}B；同类图位包需 ${bitBytes}B）`;
  }

  const payload = marker === ENCODING_BITPACK ? encodeBitPack(grid, width, height) : encodeSegments(segments);
  const bytes = new Uint8Array(CAW1_HEADER_SIZE + payload.length);
  const dv = new DataView(bytes.buffer);
  writeHeader(dv, {
    width,
    height,
    marker,
    birthMask,
    survivalMask,
    boundaryByte: boundaryToByte(boundary),
    payloadBytes: payload.length,
  });
  bytes.set(payload, CAW1_HEADER_SIZE);
  return {
    bytes,
    marker,
    payloadBytes: payload.length,
    bitPayloadBytes: bitBytes,
    segmentPayloadBytes: segBytes,
    segmentCount: segments.length,
    choiceReason,
  };
}

// ---------------------------------------------------------------------------
// 严格解析与全包合法性校验
// ---------------------------------------------------------------------------

export interface ValidationInfo {
  /** 首次全包校验实际读过的字节数（= 整个文件长度，含头与全部载荷）。 */
  validatedBytes: number;
  /** 校验中执行的逐项检查条数（用于报告）。 */
  checksPerformed: number;
}

export function parseCaw1(file: Uint8Array): { pkg: Caw1Package; validation: ValidationInfo } {
  let checks = 0;
  const fail = (msg: string): never => {
    throw new Error(`CAW1 非法包：${msg}`);
  };
  if (!file || typeof file.length !== 'number') fail('输入不是字节序列');
  checks++; // 长度下限
  if (file.length < CAW1_HEADER_SIZE) fail(`文件短于 18 字节头（实际 ${file?.length ?? 0}B）`);

  // 魔数
  checks++;
  for (let k = 0; k < 4; k++) {
    if (file[k] !== CAW1_MAGIC[k]) fail(`魔数不是 CAW1（偏移 ${k} 为 0x${file[k].toString(16).padStart(2, '0')}）`);
  }

  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const width = dv.getUint16(4, true);
  const height = dv.getUint16(6, true);
  const markerRaw = dv.getUint8(8);
  const birthMask = dv.getUint16(9, true);
  const survivalMask = dv.getUint16(11, true);
  const boundaryRaw = dv.getUint8(13);
  const payloadBytes = dv.getUint32(14, true);
  checks += 6;

  if (width < MIN_SIZE || width > MAX_SIZE) fail(`宽 ${width} 超出 ${MIN_SIZE}..${MAX_SIZE}`);
  if (height < MIN_SIZE || height > MAX_SIZE) fail(`高 ${height} 超出 ${MIN_SIZE}..${MAX_SIZE}`);
  checks += 2;
  if (markerRaw !== ENCODING_BITPACK && markerRaw !== ENCODING_SEGMENTS) fail(`编码标记必须是 0 或 1，实际 ${markerRaw}`);
  const marker = markerRaw as Caw1Encoding;
  checks++;
  if ((birthMask & ~MASK_9BIT) !== 0) fail(`B 掩码 0x${birthMask.toString(16)} 含低 9 位之外的非法位`);
  if ((survivalMask & ~MASK_9BIT) !== 0) fail(`S 掩码 0x${survivalMask.toString(16)} 含低 9 位之外的非法位`);
  checks += 2;
  if (boundaryRaw !== BOUNDARY_FIXED0 && boundaryRaw !== BOUNDARY_TORUS) fail(`边界字节必须是 0 或 1，实际 ${boundaryRaw}`);
  const boundaryByte = boundaryRaw as 0 | 1;
  checks++;

  // 文件长度必须恰等头加载荷
  checks++;
  const expectedLength = CAW1_HEADER_SIZE + payloadBytes;
  if (file.length !== expectedLength) {
    fail(`文件长度 ${file.length} 不等于头加载荷 ${expectedLength}（声明载荷 ${payloadBytes}B）`);
  }

  const payload = file.subarray(CAW1_HEADER_SIZE, CAW1_HEADER_SIZE + payloadBytes);
  const totalCells = width * height;
  let liveCount = 0;
  let segmentCount: number | null = null;

  if (marker === ENCODING_BITPACK) {
    checks++;
    const need = bitPayloadByteCount(width, height);
    if (payloadBytes !== need) fail(`位包载荷必须恰为 ${need}B，实际 ${payloadBytes}B`);
    // 尾位检查
    const usedBits = totalCells;
    const unused = payload.length * 8 - usedBits;
    if (unused > 0) {
      const last = payload[payload.length - 1];
      const tailMask = (0xff << (8 - unused)) & 0xff;
      if (last & tailMask) fail(`位包最后一个字节 0b${last.toString(2).padStart(8, '0')} 的 ${unused} 个尾部位非 0`);
      checks++;
    }
    for (let i = 0; i < totalCells; i++) if (payload[i >> 3] & (1 << (i & 7))) liveCount++;
    checks++;
  } else {
    checks++;
    if (payloadBytes < 4) fail('段表载荷连 4 字节段计数都不足');
    const pdv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const n = pdv.getUint32(0, true);
    if (payloadBytes !== segmentPayloadByteCount(n)) {
      fail(`段表载荷 ${payloadBytes}B 与段数 ${n} 要求的 ${segmentPayloadByteCount(n)}B 不符（截断或夹带字节）`);
    }
    checks++;
    segmentCount = n;
    let prevEnd = -1; // 第一段起始必须 >=0，且严格大于上一段结尾
    for (let k = 0; k < n; k++) {
      const start = pdv.getUint32(4 + k * 8, true);
      const length = pdv.getUint32(4 + k * 8 + 4, true);
      if (!Number.isInteger(start) || start >= totalCells) fail(`第 ${k} 段起始格号 ${start} 越出域 [0,${totalCells})`);
      if (!Number.isInteger(length) || length < 1) fail(`第 ${k} 段长度必须为正整数，实际 ${length}（不携带死段）`);
      const end = start + length;
      if (end > totalCells) fail(`第 ${k} 段 [${start},+${length}) 末端 ${end} 越出域 ${totalCells}`);
      if (start <= prevEnd) fail(`第 ${k} 段起点 ${start} 未严格递增或与上一段相接/重叠（上一段末端 ${prevEnd}）`);
      prevEnd = end;
      liveCount += length;
      checks += 4;
    }
  }

  // 独立副本：bytes 与 payload 都基于它，调用方之后修改入参 file 不影响已入库/查询的包。
  const owned = file.slice();
  const pkg: Caw1Package = {
    header: { width, height, marker, birthMask, survivalMask, boundaryByte, payloadBytes },
    bytes: owned,
    payload: owned.subarray(CAW1_HEADER_SIZE, CAW1_HEADER_SIZE + payloadBytes),
    rule: ruleFromMasks(birthMask, survivalMask),
    boundary: byteToBoundary(boundaryByte),
    liveCount,
    segmentCount,
  };
  return { pkg, validation: { validatedBytes: file.length, checksPerformed: checks } };
}

// ---------------------------------------------------------------------------
// 直接查询参考实现：只缓存头与（段表）段计数，不缓存描述符、不建索引、不留整图副本
// ---------------------------------------------------------------------------

function assertWindow(pkg: Caw1Package, x0: number, y0: number, x1: number, y1: number): void {
  const { width, height } = pkg.header;
  const ints = [x0, y0, x1, y1].every((v) => Number.isInteger(v));
  if (!ints || x0 < 0 || y0 < 0 || x1 < x0 || y1 < y0 || x1 >= width || y1 >= height) {
    throw new Error(
      `矩形窗口越界或非法：[${x0},${y0}..${x1},${y1}]，域为 ${width}×${height}（坐标须为域内整数且 x0<=x1、y0<=y1）`,
    );
  }
}

/**
 * 参考查询器：常驻内存只有头字段（含段计数）与原始字节，
 * 每次查询都直接在载荷上定位并真实计数访问字节/比较，
 * 不把段描述符或整图位图缓存在内存里。
 */
export class Caw1Reader {
  readonly header: Caw1Header;
  readonly rule: Rule;
  readonly boundary: BoundaryMode;
  readonly liveCount: number;
  readonly segmentCount: number | null;

  constructor(readonly pkg: Caw1Package) {
    this.header = pkg.header;
    this.rule = pkg.rule;
    this.boundary = pkg.boundary;
    this.liveCount = pkg.liveCount;
    this.segmentCount = pkg.segmentCount;
  }

  /** 单格查询；越界抛错。位包路径恰读 1 个载荷字节、0 次比较。 */
  queryCell(x: number, y: number): { value: 0 | 1; stats: Caw1QueryStats } {
    const { width, height, marker } = this.header;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
      throw new Error(`单格窗口 (${x},${y}) 越出域 ${width}×${height}，明确拒绝`);
    }
    const idx = y * width + x;
    const stats = emptyStats(1);
    if (marker === ENCODING_BITPACK) {
      const byteIdx = idx >> 3;
      stats.bitByteAccesses = 1;
      stats.payloadBytesRead = 1; // 直接定位：只触碰这 1 个载荷字节
      return { value: (this.pkg.payload[byteIdx] & (1 << (idx & 7))) !== 0 ? 1 : 0, stats };
    }
    const value = this.scanSegmentCell(idx, stats);
    return { value, stats };
  }

  /** 段表单格线性定位：从第 0 段起顺序检视，每个描述符读 8 字节、做 2 次比较。 */
  private scanSegmentCell(idx: number, stats: Caw1QueryStats): 0 | 1 {
    const n = this.segmentCount ?? 0;
    const dv = new DataView(this.pkg.payload.buffer, this.pkg.payload.byteOffset, this.pkg.payload.byteLength);
    for (let k = 0; k < n; k++) {
      const start = dv.getUint32(4 + k * 8, true);
      const length = dv.getUint32(4 + k * 8 + 4, true);
      stats.descriptorAccesses++;
      stats.payloadBytesRead += 8;
      stats.comparisons += 2; // start <= idx ? 与 idx < start+length ?
      if (idx < start) return 0; // 后续段起点更大，不可能命中
      if (idx < start + length) return 1;
    }
    return 0;
  }

  /**
   * 任意矩形窗口查询（含端点）。越界明确拒绝。
   * 位包：按窗口实际覆盖到的去重字节计数；
   * 段表：段按展平号有序，单趟顺序行走即可覆盖窗口各行，统计检视描述符与比较。
   */
  queryWindow(x0: number, y0: number, x1: number, y1: number): Caw1Window {
    assertWindow(this.pkg, x0, y0, x1, y1);
    const { width, marker } = this.header;
    const ww = x1 - x0 + 1;
    const wh = y1 - y0 + 1;
    const grid = new Uint8Array(ww * wh);
    const stats = emptyStats(ww * wh);

    if (marker === ENCODING_BITPACK) {
      const touched = new Set<number>();
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const idx = y * width + x;
          const byteIdx = idx >> 3;
          touched.add(byteIdx);
          if (this.pkg.payload[byteIdx] & (1 << (idx & 7))) grid[(y - y0) * ww + (x - x0)] = 1;
        }
      }
      stats.bitByteAccesses = touched.size;
      stats.payloadBytesRead = touched.size;
      return { x0, y0, width: ww, height: wh, grid, stats };
    }

    // 段表：单趟扫描，游标只前进；窗口在展平号上是若干行区间。
    const n = this.segmentCount ?? 0;
    const dv = new DataView(this.pkg.payload.buffer, this.pkg.payload.byteOffset, this.pkg.payload.byteLength);
    const rowRanges: Array<{ lo: number; hi: number }> = [];
    for (let y = y0; y <= y1; y++) {
      rowRanges.push({ lo: y * width + x0, hi: y * width + x1 });
    }
    let segCursor = 0;
    for (const row of rowRanges) {
      // 跳过完全落在本行窗口左侧之前的段
      while (segCursor < n) {
        const start = dv.getUint32(4 + segCursor * 8, true);
        const length = dv.getUint32(4 + segCursor * 8 + 4, true);
        stats.descriptorAccesses++;
        stats.payloadBytesRead += 8;
        stats.comparisons += 2;
        const end = start + length;
        if (end <= row.lo) {
          segCursor++;
          continue;
        }
        if (start > row.hi) break; // 本段及后续都在本行窗口右侧
        // 命中交集 [max(start,lo), min(end,hi+1))
        const from = Math.max(start, row.lo);
        const to = Math.min(end, row.hi + 1);
        for (let idx = from; idx < to; idx++) {
          const x = idx % width;
          const y = (idx / width) | 0;
          grid[(y - y0) * ww + (x - x0)] = 1;
        }
        if (end > row.hi + 1) break; // 段延伸到本行窗口之后，留给下一行继续（游标不动）
        segCursor++;
      }
    }
    return { x0, y0, width: ww, height: wh, grid, stats };
  }

  /** 完整还原整幅二值初态（不写入任何常驻缓存）。 */
  restoreAll(): { grid: CellGrid; stats: Caw1QueryStats } {
    const { width, height } = this.header;
    const win = this.queryWindow(0, 0, width - 1, height - 1);
    return { grid: win.grid, stats: win.stats };
  }
}

// ---------------------------------------------------------------------------
// 索引变体：显式缓存段描述符并二分定位；构建/常驻/查询成本单独如实上报
// ---------------------------------------------------------------------------

export interface Caw1IndexBuildInfo {
  /** 构建索引时读取的载荷字节（= 全部描述符 8N；段计数 4B 已随头校验缓存）。 */
  buildPayloadBytesRead: number;
  /** 索引常驻字节（start 与 length 各 4 字节/段）。 */
  residentBytes: number;
  segmentCount: number;
  comparisons: number;
}

/**
 * 索引查询器：构建时一次性把全部段描述符读入两个 Uint32Array 并常驻；
 * 查询走二分。它不是“免费”的——构建读取与常驻空间在 evidence 中单独列示，
 * 因此不能把参考路径的 8 字节单段访问硬套为本实现的下界。
 */
export class Caw1IndexedReader {
  readonly starts: Uint32Array;
  readonly ends: Uint32Array;
  readonly buildInfo: Caw1IndexBuildInfo;
  readonly header: Caw1Header;
  readonly rule: Rule;
  readonly boundary: BoundaryMode;

  constructor(readonly pkg: Caw1Package) {
    if (pkg.header.marker !== ENCODING_SEGMENTS) throw new Error('索引查询器仅用于段表（标记 1）包');
    const n = pkg.segmentCount ?? 0;
    this.starts = new Uint32Array(n);
    this.ends = new Uint32Array(n);
    const dv = new DataView(pkg.payload.buffer, pkg.payload.byteOffset, pkg.payload.byteLength);
    let comparisons = 0;
    for (let k = 0; k < n; k++) {
      const start = dv.getUint32(4 + k * 8, true);
      const length = dv.getUint32(4 + k * 8 + 4, true);
      this.starts[k] = start;
      this.ends[k] = start + length;
      comparisons++;
    }
    this.buildInfo = {
      buildPayloadBytesRead: n * 8,
      residentBytes: n * 8,
      segmentCount: n,
      comparisons,
    };
    this.header = pkg.header;
    this.rule = pkg.rule;
    this.boundary = pkg.boundary;
  }

  /** 二分定位单格：每次探测 1 次比较，命中候选后再 1 次范围比较。 */
  queryCell(x: number, y: number): { value: 0 | 1; stats: Caw1QueryStats } {
    const { width, height } = this.header;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
      throw new Error(`索引单格窗口 (${x},${y}) 越出域 ${width}×${height}，明确拒绝`);
    }
    const idx = y * width + x;
    const stats = emptyStats(1);
    let lo = 0;
    let hi = this.starts.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      stats.indexComparisons++; // starts[mid] <= idx ?
      if (this.starts[mid] <= idx) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (found >= 0) {
      stats.indexComparisons++; // idx < ends[found] ?
      stats.indexBytesRead += 8; // 命中段的 start+length 驻留读取
      if (idx < this.ends[found]) return { value: 1, stats };
    }
    return { value: 0, stats };
  }
}

// ---------------------------------------------------------------------------
// 整图签名（收藏资产与源运行初态的过期对照）
// ---------------------------------------------------------------------------

/** 32 位 FNV-1a 风格签名：覆盖二值字节、宽高、B/S 掩码与边界。 */
export function caw1Signature(args: {
  grid: CellGrid;
  width: number;
  height: number;
  rule: Rule;
  boundary: BoundaryMode;
}): number {
  let h = 0x811c9dc5;
  const mix = (byte: number): void => {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  mix(args.width & 0xff);
  mix((args.width >> 8) & 0xff);
  mix(args.height & 0xff);
  mix((args.height >> 8) & 0xff);
  mix(countsToMask(args.rule.birth) & 0xff);
  mix((countsToMask(args.rule.birth) >> 8) & 0xff);
  mix(countsToMask(args.rule.survival) & 0xff);
  mix((countsToMask(args.rule.survival) >> 8) & 0xff);
  mix(boundaryToByte(args.boundary));
  for (let i = 0; i < args.grid.length; i++) mix(args.grid[i]);
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// 盖章采用：把包内完整初态盖到“当前实验”的域上
// 坐标语义只依据当前实验边界，绝不沿用源文件边界悄悄改变当前实验；
// 源包边界与当前实验不一致时由调用方在 UI 显式提示并要求确认。
// ---------------------------------------------------------------------------

export interface StampPlan {
  /** 盖章后新域网格（在目标副本上写活格，不修改入参）。 */
  grid: CellGrid;
  /** 固定域下将被裁切丢弃的活格数（环面恒 0）。 */
  droppedCells: number;
  /** 环面下经模坐标合并的重复活格数（固定域恒 0）。 */
  mergedDuplicates: number;
  /** 实际写入的活格数（去重后）。 */
  placedLive: number;
  /** 源包活格总数。 */
  sourceLive: number;
  /** 源包边界与当前实验边界是否不同（UI 必须提示，不得静默）。 */
  boundaryMismatch: boolean;
  targetBoundary: BoundaryMode;
  sourceBoundary: BoundaryMode;
}

/**
 * 计算盖章方案（不产生副作用）：
 * @param target 当前实验网格副本由调用方传入或由本函数从 targetGrid 复制；
 * @param ox/oy  图样包围盒左上角在目标域中的放置原点（可为负，固定域下负向部分同样计入丢弃）。
 */
export function planStamp(args: {
  targetGrid: CellGrid;
  targetWidth: number;
  targetHeight: number;
  targetBoundary: BoundaryMode;
  patternGrid: CellGrid;
  patternWidth: number;
  patternHeight: number;
  sourceBoundary: BoundaryMode;
  ox: number;
  oy: number;
}): StampPlan {
  const { targetWidth: W, targetHeight: H, targetBoundary } = args;
  const out = args.targetGrid.slice();
  let sourceLive = 0;
  let droppedCells = 0;
  let mergedDuplicates = 0;
  let placedLive = 0;
  const boundaryMismatch = args.sourceBoundary !== targetBoundary;

  if (targetBoundary === 'torus') {
    const seen = new Set<number>();
    for (let py = 0; py < args.patternHeight; py++) {
      for (let px = 0; px < args.patternWidth; px++) {
        if (args.patternGrid[py * args.patternWidth + px] !== 1) continue;
        sourceLive++;
        const wx = ((args.ox + px) % W + W) % W;
        const wy = ((args.oy + py) % H + H) % H;
        const idx = wy * W + wx;
        if (seen.has(idx)) {
          mergedDuplicates++; // 模坐标折叠后同一目标格收到多个源活格
          continue;
        }
        seen.add(idx);
        if (out[idx] !== 1) {
          out[idx] = 1;
          placedLive++;
        } else {
          mergedDuplicates++; // 与目标原有活格重合
        }
      }
    }
  } else {
    for (let py = 0; py < args.patternHeight; py++) {
      for (let px = 0; px < args.patternWidth; px++) {
        if (args.patternGrid[py * args.patternWidth + px] !== 1) continue;
        sourceLive++;
        const x = args.ox + px;
        const y = args.oy + py;
        if (x < 0 || y < 0 || x >= W || y >= H) {
          droppedCells++; // 固定域：越界活格在裁切前明确计数，UI 确认后才真正丢弃
          continue;
        }
        const idx = y * W + x;
        if (out[idx] !== 1) {
          out[idx] = 1;
          placedLive++;
        }
      }
    }
  }

  return {
    grid: out,
    droppedCells,
    mergedDuplicates,
    placedLive,
    sourceLive,
    boundaryMismatch,
    targetBoundary: args.targetBoundary,
    sourceBoundary: args.sourceBoundary,
  };
}

/** 浏览器端下载二进制 .caw1 文件。 */
export function downloadCaw1(filename: string, bytes: Uint8Array): void {
  const blob = new Blob([bytes.slice().buffer], { type: CAW1_MIME });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith(CAW1_EXTENSION) ? filename : `${filename}${CAW1_EXTENSION}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
