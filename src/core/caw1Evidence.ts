import {
  encodeCaw1,
  parseCaw1,
  Caw1Reader,
  Caw1IndexedReader,
  bitPayloadByteCount,
  segmentPayloadByteCount,
  ENCODING_BITPACK,
  ENCODING_SEGMENTS,
  CAW1_HEADER_SIZE,
  type Caw1Encoding,
  type Caw1QueryStats,
} from './caw1';
import { generateRandomGrid, mulberry32, BENCH_SEED } from './prng';
import { GLIDER, placePattern, gridsEqual, countLive } from './patterns';
import type { BoundaryMode, CellGrid, Rule } from './types';

/**
 * CAW1 编码证据与可复算示例。
 *
 * 所有数字都来自真实编码/解析/查询路径，禁止“先完整解成位图再把缓存读取算作段表收益”：
 * - 导出字节：encodeCaw1 实际产出的 Uint8Array 长度；
 * - 首次校验：parseCaw1 对完整文件逐字节校验后报告的 validatedBytes/checksPerformed/耗时；
 * - 查询访问：Caw1Reader（只缓存头与段计数、不缓存描述符、不建索引、不留整图副本）
 *   逐次统计的载荷字节与比较数；Caw1IndexedReader 的构建读取/常驻空间单列，不冒充参考下界。
 */

export interface EncodingSideEvidence {
  marker: Caw1Encoding;
  fileBytes: number;
  payloadBytes: number;
  segmentCount: number | null;
  validatedBytes: number;
  validationChecks: number;
  validationMs: number;
}

export interface QueryAggregate {
  samples: number;
  totalPayloadBytesRead: number;
  totalComparisons: number;
  totalBitByteAccesses: number;
  totalDescriptorAccesses: number;
  totalIndexBytesRead: number;
  totalIndexComparisons: number;
  maxDescriptorsPerQuery: number;
  /** 参考路径每次单格查询的载荷字节（位包恒 1；段表为 8×检视描述符数）。 */
  perQueryNote: string;
}

export interface Caw1ScenarioEvidence {
  id: string;
  name: string;
  width: number;
  height: number;
  liveCount: number;
  bit: EncodingSideEvidence;
  segment: EncodingSideEvidence;
  adaptive: { marker: Caw1Encoding; reason: string };
  singleCell: {
    bit: QueryAggregate;
    segment: QueryAggregate;
    indexed: QueryAggregate;
  };
  windowBatch: {
    samples: number;
    bit: QueryAggregate;
    segment: QueryAggregate;
  };
  /** 段表索引变体的一次性构建读取与常驻空间（参考路径无此项）。 */
  indexBuild: {
    buildPayloadBytesRead: number;
    residentBytes: number;
    segmentCount: number;
  };
  /** 完整还原逐格一致（两种编码都对照源网格）。 */
  restoreCellMatch: boolean;
}

export interface MalformedCase {
  name: string;
  bytes: Uint8Array;
  expectedFragment: string;
}

export interface Caw1EvidenceReport {
  startedAt: string;
  finishedAt: string;
  cancelled: boolean;
  scenarios: Caw1ScenarioEvidence[];
  independentDecode: {
    cases: number;
    allCellsMatch: boolean;
    details: string[];
  };
  malformed: Array<{ name: string; rejected: boolean; message: string }>;
  adaptiveSummary: string[];
}

export interface Caw1EvidenceOptions {
  cancelToken?: { cancelled: boolean };
  onProgress?: (done: number, total: number, current: string) => void;
  yieldEvery?: number;
}

const CONWAY: Rule = { birth: [3], survival: [2, 3] };
const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// ---------------------------------------------------------------------------
// 规定图样构造
// ---------------------------------------------------------------------------

function fullLiveGrid(width: number, height: number): CellGrid {
  return new Uint8Array(width * height).fill(1);
}

/** 展平流中 128 活、128 死交替重复 1024 次（恰 512×512=262144 格）。 */
function alternatingGrid(width = 512, height = 512): { grid: CellGrid; segments: number } {
  const grid = new Uint8Array(width * height);
  let segments = 0;
  for (let block = 0; block < 1024; block++) {
    const base = block * 256;
    for (let k = 0; k < 128; k++) grid[base + k] = 1;
    segments++; // 每个块一段长 128 的活段，块间隔着 128 死格，互不相接
  }
  return { grid, segments };
}

function gliderGrid(width = 32, height = 32): CellGrid {
  const grid = new Uint8Array(width * height);
  placePattern(grid, width, height, GLIDER, 6, 6);
  return grid;
}

// ---------------------------------------------------------------------------
// 独立解码器：不调用 parseCaw1/Caw1Reader，手工小端读数并逐格重建，用于交叉对照
// ---------------------------------------------------------------------------

export function independentDecode(file: Uint8Array): {
  width: number;
  height: number;
  marker: number;
  birthMask: number;
  survivalMask: number;
  boundary: number;
  payloadBytes: number;
  grid: CellGrid;
} {
  const u16 = (o: number): number => file[o] | (file[o + 1] << 8);
  const u32 = (o: number): number => (file[o] | (file[o + 1] << 8) | (file[o + 2] << 16) | (file[o + 3] * 0x1000000)) >>> 0;
  if (file.length < 18) throw new Error('独立解码：短于 18 字节头');
  const magic = [file[0], file[1], file[2], file[3]];
  if (magic.some((b, i) => b !== [0x43, 0x41, 0x57, 0x31][i])) throw new Error('独立解码：魔数不符');
  const width = u16(4);
  const height = u16(6);
  const marker = file[8];
  const birthMask = u16(9);
  const survivalMask = u16(11);
  const boundary = file[13];
  const payloadBytes = u32(14);
  if (file.length !== 18 + payloadBytes) throw new Error('独立解码：文件长度与头声明不符');
  const total = width * height;
  const grid = new Uint8Array(total);

  if (marker === 0) {
    if (payloadBytes !== bitPayloadByteCount(width, height)) throw new Error('独立解码：位包长度不符');
    for (let i = 0; i < total; i++) {
      const byte = file[18 + (i >> 3)];
      grid[i] = (byte & (1 << (i & 7))) !== 0 ? 1 : 0;
    }
  } else if (marker === 1) {
    const n = u32(18);
    if (payloadBytes !== segmentPayloadByteCount(n)) throw new Error('独立解码：段表长度不符');
    for (let k = 0; k < n; k++) {
      const start = u32(18 + 4 + k * 8);
      const length = u32(18 + 4 + k * 8 + 4);
      for (let i = start; i < start + length; i++) grid[i] = 1;
    }
  } else {
    throw new Error(`独立解码：非法标记 ${marker}`);
  }
  return { width, height, marker, birthMask, survivalMask, boundary, payloadBytes, grid };
}

// ---------------------------------------------------------------------------
// 查询批处理：确定性坐标，逐次累计真实访问
// ---------------------------------------------------------------------------

function emptyAggregate(note: string): QueryAggregate {
  return {
    samples: 0,
    totalPayloadBytesRead: 0,
    totalComparisons: 0,
    totalBitByteAccesses: 0,
    totalDescriptorAccesses: 0,
    totalIndexBytesRead: 0,
    totalIndexComparisons: 0,
    maxDescriptorsPerQuery: 0,
    perQueryNote: note,
  };
}

function addStats(agg: QueryAggregate, stats: Caw1QueryStats): void {
  agg.samples++;
  agg.totalPayloadBytesRead += stats.payloadBytesRead;
  agg.totalComparisons += stats.comparisons;
  agg.totalBitByteAccesses += stats.bitByteAccesses;
  agg.totalDescriptorAccesses += stats.descriptorAccesses;
  agg.totalIndexBytesRead += stats.indexBytesRead;
  agg.totalIndexComparisons += stats.indexComparisons;
  agg.maxDescriptorsPerQuery = Math.max(agg.maxDescriptorsPerQuery, stats.descriptorAccesses);
}

function encodeSide(
  grid: CellGrid,
  width: number,
  height: number,
  rule: Rule,
  boundary: BoundaryMode,
  marker: Caw1Encoding,
): { side: EncodingSideEvidence; bytes: Uint8Array } {
  const enc = encodeCaw1({ grid, width, height, rule, boundary, encoding: marker });
  const t1 = performance.now();
  const { pkg, validation } = parseCaw1(enc.bytes);
  const validationMs = performance.now() - t1; // 首次全包校验耗时（编码耗时不计入）
  return {
    side: {
      marker,
      fileBytes: enc.bytes.length,
      payloadBytes: enc.payloadBytes,
      segmentCount: pkg.segmentCount,
      validatedBytes: validation.validatedBytes,
      validationChecks: validation.checksPerformed,
      validationMs,
    },
    bytes: enc.bytes,
  };
}

async function runScenario(
  ev: Caw1EvidenceReport,
  id: string,
  name: string,
  grid: CellGrid,
  width: number,
  height: number,
  rule: Rule,
  boundary: BoundaryMode,
  opts: Caw1EvidenceOptions,
  sampleSingle: number,
  sampleWindow: number,
): Promise<Caw1ScenarioEvidence> {
  const liveCount = countLive(grid);
  const bitEnc = encodeSide(grid, width, height, rule, boundary, ENCODING_BITPACK);
  const segEnc = encodeSide(grid, width, height, rule, boundary, ENCODING_SEGMENTS);
  const adaptive = encodeCaw1({ grid, width, height, rule, boundary, encoding: 'adaptive' });

  const bitReader = new Caw1Reader(parseCaw1(bitEnc.bytes).pkg);
  const segReader = new Caw1Reader(parseCaw1(segEnc.bytes).pkg);
  const indexedReader = new Caw1IndexedReader(parseCaw1(segEnc.bytes).pkg);

  const bitAgg = emptyAggregate('位包：单格恒访问 1 个载荷字节、0 次比较（直接定位 floor(i/8)）');
  const segAgg = emptyAggregate('段表：每检视 1 个描述符读 8 字节、2 次比较（start<=i 且 i<end）');
  const idxAgg = emptyAggregate('索引：构建后二分探测，索引驻留读取与比较单列');

  const rnd = mulberry32(BENCH_SEED + width * 7 + height * 13 + liveCount);
  for (let s = 0; s < sampleSingle; s++) {
    const x = Math.floor(rnd() * width);
    const y = Math.floor(rnd() * height);
    addStats(bitAgg, bitReader.queryCell(x, y).stats);
    addStats(segAgg, segReader.queryCell(x, y).stats);
    addStats(idxAgg, indexedReader.queryCell(x, y).stats);
    if (opts.cancelToken?.cancelled) break;
    if (opts.yieldEvery && s % opts.yieldEvery === 0) await yieldToEventLoop();
  }

  const winBit = emptyAggregate('位包窗口：按窗口覆盖到的去重载荷字节计数');
  const winSeg = emptyAggregate('段表窗口：单趟顺序行走段描述符，8B/描述符、2 次比较');
  const rndW = mulberry32(BENCH_SEED ^ 0x9e3779b9 ^ (width + height));
  const maxSide = Math.min(8, Math.max(2, Math.floor(Math.min(width, height) / 4)));
  for (let s = 0; s < sampleWindow; s++) {
    const ww = 1 + Math.floor(rndW() * maxSide);
    const wh = 1 + Math.floor(rndW() * maxSide);
    const x0 = Math.floor(rndW() * (width - ww + 1));
    const y0 = Math.floor(rndW() * (height - wh + 1));
    addStats(winBit, bitReader.queryWindow(x0, y0, x0 + ww - 1, y0 + wh - 1).stats);
    addStats(winSeg, segReader.queryWindow(x0, y0, x0 + ww - 1, y0 + wh - 1).stats);
    if (opts.cancelToken?.cancelled) break;
    if (opts.yieldEvery && s % opts.yieldEvery === 0) await yieldToEventLoop();
  }

  // 完整还原 + 独立解码逐格对照（两种编码）
  const restoreBit = gridsEqual(bitReader.restoreAll().grid, grid);
  const restoreSeg = gridsEqual(segReader.restoreAll().grid, grid);
  const indBit = independentDecode(bitEnc.bytes);
  const indSeg = independentDecode(segEnc.bytes);
  const indMatch = gridsEqual(indBit.grid, grid) && gridsEqual(indSeg.grid, grid);
  ev.independentDecode.details.push(
    `${name}：独立解码器对位包/段表各重建 ${grid.length} 格，逐格一致=${indMatch}`,
  );

  return {
    id,
    name,
    width,
    height,
    liveCount,
    bit: bitEnc.side,
    segment: segEnc.side,
    adaptive: { marker: adaptive.marker, reason: adaptive.choiceReason },
    singleCell: { bit: bitAgg, segment: segAgg, indexed: idxAgg },
    windowBatch: { samples: sampleWindow, bit: winBit, segment: winSeg },
    indexBuild: {
      buildPayloadBytesRead: indexedReader.buildInfo.buildPayloadBytesRead,
      residentBytes: indexedReader.buildInfo.residentBytes,
      segmentCount: indexedReader.buildInfo.segmentCount,
    },
    restoreCellMatch: restoreBit && restoreSeg && indMatch,
  };
}

// ---------------------------------------------------------------------------
// 非法包夹具：手工篡改字节，覆盖题目列举的全部拒绝路径
// ---------------------------------------------------------------------------

export function buildMalformedCases(): MalformedCase[] {
  const width = 12;
  const height = 9; // 108 格 → 14 位包字节，末字节高 4 位是必须为 0 的尾部位
  const grid = new Uint8Array(width * height);
  for (let i = 10; i < 26; i++) grid[i] = 1; // 含跨行连续段（i=11 在行尾、i=12 次行首）
  const goodBit = encodeCaw1({ grid, width, height, rule: CONWAY, boundary: 'fixed0', encoding: ENCODING_BITPACK }).bytes;
  const goodSeg = encodeCaw1({ grid, width, height, rule: CONWAY, boundary: 'fixed0', encoding: ENCODING_SEGMENTS }).bytes;

  const cases: MalformedCase[] = [];

  // 1) 尾位非零：在位包末字节塞一个超出域的尾部位（域止于格 107，bit112..115 必须为 0）
  const tailBad = goodBit.slice();
  tailBad[tailBad.length - 1] |= 0x80;
  cases.push({ name: '尾位非零', bytes: tailBad, expectedFragment: '尾部' });

  // 2) 整数越界：把段表第一段起点改到域外
  const oob = goodSeg.slice();
  const dvOob = new DataView(oob.buffer);
  dvOob.setUint32(CAW1_HEADER_SIZE + 4, width * height + 5, true);
  cases.push({ name: '段起点整数越界', bytes: oob, expectedFragment: '越出域' });

  // 3) 段末端越界：长度改到超出域
  const oobEnd = goodSeg.slice();
  const dvEnd = new DataView(oobEnd.buffer);
  dvEnd.setUint32(CAW1_HEADER_SIZE + 8, 9999, true);
  cases.push({ name: '段长度导致末端越界', bytes: oobEnd, expectedFragment: '越出域' });

  // 4) 截断：砍掉末尾 3 字节（头声明载荷长度不变 → 长度不符）
  cases.push({ name: '文件截断 3 字节', bytes: goodSeg.subarray(0, goodSeg.length - 3), expectedFragment: '文件长度' });

  // 5) 头截断：不足 18 字节
  cases.push({ name: '头部截断（<18B）', bytes: goodBit.subarray(0, 10), expectedFragment: '18 字节头' });

  // 6) 非法掩码：B 掩码置位 bit9
  const maskBad = goodBit.slice();
  const dvMask = new DataView(maskBad.buffer);
  dvMask.setUint16(9, 0x0200, true);
  cases.push({ name: 'B 掩码含低 9 位外非法位', bytes: maskBad, expectedFragment: '掩码' });

  // 7) 魔数篡改
  const magicBad = goodBit.slice();
  magicBad[0] = 0x58;
  cases.push({ name: '魔数不是 CAW1', bytes: magicBad, expectedFragment: '魔数' });

  // 8) 非法编码标记
  const markerBad = goodBit.slice();
  markerBad[8] = 7;
  cases.push({ name: '非法编码标记 7', bytes: markerBad, expectedFragment: '编码标记' });

  // 9) 非法边界字节
  const boundaryBad = goodBit.slice();
  boundaryBad[13] = 9;
  cases.push({ name: '非法边界字节 9', bytes: boundaryBad, expectedFragment: '边界字节' });

  // 10) 相接段：构造两段 [0,10) 与 [10,12)（第二段起点=上一段末端，必须合并故非法）
  const touching = new Uint8Array(18 + 4 + 16);
  const dvT = new DataView(touching.buffer);
  dvT.setUint8(0, 0x43); dvT.setUint8(1, 0x41); dvT.setUint8(2, 0x57); dvT.setUint8(3, 0x31);
  dvT.setUint16(4, width, true); dvT.setUint16(6, height, true);
  dvT.setUint8(8, 1);
  dvT.setUint16(9, 1 << 3, true); dvT.setUint16(11, (1 << 2) | (1 << 3), true);
  dvT.setUint8(13, 0);
  dvT.setUint32(14, 20, true);
  dvT.setUint32(18, 2, true);
  dvT.setUint32(22, 0, true); dvT.setUint32(26, 10, true);
  dvT.setUint32(30, 10, true); dvT.setUint32(34, 2, true);
  cases.push({ name: '活段相接（应合并未合并）', bytes: touching, expectedFragment: '相接' });

  // 11) 夹带额外字节：尾端多 1 字节且头长度不改
  const extra = new Uint8Array(goodBit.length + 1);
  extra.set(goodBit, 0);
  extra[extra.length - 1] = 0;
  cases.push({ name: '尾端夹带额外字节', bytes: extra, expectedFragment: '文件长度' });

  return cases;
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

export async function runCaw1Evidence(opts: Caw1EvidenceOptions = {}): Promise<Caw1EvidenceReport> {
  const startedAt = new Date().toISOString();
  const report: Caw1EvidenceReport = {
    startedAt,
    finishedAt: '',
    cancelled: false,
    scenarios: [],
    independentDecode: { cases: 0, allCellsMatch: true, details: [] },
    malformed: [],
    adaptiveSummary: [],
  };

  const alt = alternatingGrid();
  const scenarioDefs: Array<{
    id: string; name: string; grid: CellGrid; width: number; height: number;
    rule: Rule; boundary: BoundaryMode; single: number; win: number;
  }> = [
    { id: 'full-512', name: '512×512 全活', grid: fullLiveGrid(512, 512), width: 512, height: 512, rule: CONWAY, boundary: 'fixed0', single: 2000, win: 300 },
    { id: 'alt-128', name: '128活/128死交替×1024', grid: alt.grid, width: 512, height: 512, rule: CONWAY, boundary: 'fixed0', single: 2000, win: 300 },
    { id: 'half-seed', name: `固定种子半活 mulberry32(${BENCH_SEED})`, grid: generateRandomGrid(512, 512, BENCH_SEED, 0.5).grid, width: 512, height: 512, rule: CONWAY, boundary: 'fixed0', single: 2000, win: 300 },
    { id: 'glider-32', name: '32×32 五格滑翔机批量小窗', grid: gliderGrid(32, 32), width: 32, height: 32, rule: CONWAY, boundary: 'fixed0', single: 500, win: 200 },
  ];

  let done = 0;
  for (const def of scenarioDefs) {
    if (opts.cancelToken?.cancelled) {
      report.cancelled = true;
      break;
    }
    opts.onProgress?.(done, scenarioDefs.length, def.name);
    const se = await runScenario(report, def.id, def.name, def.grid, def.width, def.height, def.rule, def.boundary, opts, def.single, def.win);
    report.scenarios.push(se);
    report.adaptiveSummary.push(`${def.name}：${se.adaptive.reason}`);
    done++;
  }

  report.independentDecode.cases = report.independentDecode.details.length;
  report.independentDecode.allCellsMatch = report.scenarios.every((s) => s.restoreCellMatch);

  for (const c of buildMalformedCases()) {
    let rejected = false;
    let message = '';
    try {
      parseCaw1(c.bytes);
    } catch (err) {
      rejected = true;
      message = (err as Error).message;
    }
    report.malformed.push({ name: c.name, rejected, message });
    if (!rejected || !message.includes(c.expectedFragment)) {
      // 片段未命中也记录为失败证据（由上层断言转成核查失败）。
      report.malformed[report.malformed.length - 1].message = rejected
        ? `${message}（期望片段「${c.expectedFragment}」未命中）`
        : '非法包竟然通过校验';
    }
  }

  report.finishedAt = new Date().toISOString();
  return report;
}

export function formatCaw1EvidenceMarkdown(report: Caw1EvidenceReport): string {
  const lines: string[] = [];
  lines.push('# CAW1 图样库编码证据报告');
  lines.push('');
  lines.push(`- 开始时间：${report.startedAt}`);
  lines.push(`- 结束时间：${report.finishedAt}`);
  lines.push(`- 取消：${report.cancelled ? '是' : '否'}`);
  lines.push('- 口径：查询访问字节/比较数由只缓存头与段计数的 Caw1Reader 逐次实测；索引变体的构建读取与常驻空间单列。');
  lines.push('');
  for (const s of report.scenarios) {
    lines.push(`## ${s.name}（${s.width}×${s.height}，${s.liveCount} 活格）`);
    lines.push('');
    lines.push('| 编码 | 文件字节 | 载荷字节 | 段数 | 首次校验读字节 | 校验项 | 校验耗时 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    lines.push(`| 标记0 位包 | ${s.bit.fileBytes} | ${s.bit.payloadBytes} | - | ${s.bit.validatedBytes} | ${s.bit.validationChecks} | ${s.bit.validationMs.toFixed(2)}ms |`);
    lines.push(`| 标记1 段表 | ${s.segment.fileBytes} | ${s.segment.payloadBytes} | ${s.segment.segmentCount} | ${s.segment.validatedBytes} | ${s.segment.validationChecks} | ${s.segment.validationMs.toFixed(2)}ms |`);
    lines.push('');
    lines.push(`- 自适应选择：标记 ${s.adaptive.marker}（${s.adaptive.reason}）`);
    const sc = s.singleCell;
    lines.push(`- 单格批量查询 n=${sc.bit.samples}：`);
    lines.push(`  - 位包：累计 ${sc.bit.totalPayloadBytesRead}B（每次 1B），比较 ${sc.bit.totalComparisons} 次；`);
    lines.push(`  - 段表参考：累计 ${sc.segment.totalPayloadBytesRead}B、描述符检视 ${sc.segment.totalDescriptorAccesses} 次（单描述符 8B）、比较 ${sc.segment.totalComparisons} 次，单查询最多检视 ${sc.segment.maxDescriptorsPerQuery} 个描述符；`);
    lines.push(`  - 段表索引：构建一次性读 ${s.indexBuild.buildPayloadBytesRead}B 并常驻 ${s.indexBuild.residentBytes}B（${s.indexBuild.segmentCount} 段）；查询累计比较 ${sc.indexed.totalIndexComparisons} 次、驻留读取 ${sc.indexed.totalIndexBytesRead}B。`);
    const wb = s.windowBatch;
    lines.push(`- 矩形小窗批量 n=${wb.samples}：位包累计 ${wb.bit.totalPayloadBytesRead}B/${wb.bit.totalComparisons} 比较；段表累计 ${wb.segment.totalPayloadBytesRead}B/${wb.segment.totalComparisons} 比较。`);
    lines.push(`- 完整还原 + 独立解码逐格对照：${s.restoreCellMatch ? '全部一致 ✅' : '存在差异 ❌'}`);
    lines.push('');
  }
  lines.push('## 非法包拒绝证据');
  lines.push('');
  lines.push('| 夹具 | 被拒绝 | 校验信息 |');
  lines.push('| --- | --- | --- |');
  for (const m of report.malformed) lines.push(`| ${m.name} | ${m.rejected ? '是' : '否'} | ${m.message.replace(/\|/g, '\\|')} |`);
  lines.push('');
  lines.push('## 独立解码');
  lines.push('');
  for (const d of report.independentDecode.details) lines.push(`- ${d}`);
  lines.push('');
  return lines.join('\n');
}
