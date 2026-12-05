/**
 * Node 端验证入口：npm run verify
 *
 * 1) 注入 fake-indexeddb（同一 IdbStore 类做真实 IndexedDB 事务往返）；
 * 2) 运行 src/core/verify.ts 的全部规定核查（含 Workbench 版本/分支/播放语义）；
 * 3) 运行两个 512×512 × 100 代基准（滑翔机 / 固定种子半活），三引擎逐代对照；
 * 4) 生成 docs/VERIFICATION.md 实际执行报告；任一失败以非零码退出。
 *
 * 该脚本只使用项目内 TypeScript 核心，不依赖浏览器；浏览器内“验证”面板复用同一套件。
 */
import 'fake-indexeddb/auto';

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVerification, formatVerifyMarkdown } from '../src/core/verify';
import {
  runBenchmark,
  makeGlider512Scenario,
  makeRandomHalf512Scenario,
  formatBenchmarkSummary,
  type BenchmarkReport,
} from '../src/core/bench';
import { runCaw1Evidence, formatCaw1EvidenceMarkdown } from '../src/core/caw1Evidence';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

function hr(title: string): void {
  console.log(`\n=== ${title} ===`);
}

async function main(): Promise<number> {
  hr('核心核查套件');
  const report = await runVerification((done, total, current) => {
    process.stdout.write(`\r[${done}/${total}] ${current.padEnd(46)}`);
  });
  process.stdout.write('\n');

  for (const c of report.checks) {
    const mark = c.passed ? 'PASS' : 'FAIL';
    console.log(`  [${mark}] ${c.id} (${c.durationMs.toFixed(1)}ms)`);
    console.log(`         ${c.detail}`);
  }

  hr('512×512 × 100 代基准（三引擎逐代对照）');
  const benchmarks: BenchmarkReport[] = [];
  for (const scenarioFactory of [makeGlider512Scenario, makeRandomHalf512Scenario]) {
    const scenario = scenarioFactory();
    console.log(`\n--- ${scenario.name} ---`);
    const b = await runBenchmark(scenario, {
      generations: 100,
      yieldEvery: 10,
      onProgress: (done, total) => {
        if (done % 10 === 0 || done === total) process.stdout.write(`\r  代数 ${done}/${total}`);
      },
    });
    process.stdout.write('\n');
    console.log(formatBenchmarkSummary(b));
    benchmarks.push(b);
  }

  hr('CAW1 图样库编码证据（四图样真实字节/校验/查询统计/独立解码）');
  const caw1Report = await runCaw1Evidence({
    yieldEvery: 200,
    onProgress: (done, total, current) => {
      process.stdout.write(`\r  [${done}/${total}] ${current.padEnd(40)}`);
    },
  });
  process.stdout.write('\n');
  const caw1Ok =
    !caw1Report.cancelled &&
    caw1Report.scenarios.length === 4 &&
    caw1Report.scenarios.every((s) => s.restoreCellMatch) &&
    caw1Report.malformed.every((m) => m.rejected);
  for (const s of caw1Report.scenarios) {
    console.log(
      `  ${s.name}: 位包 ${s.bit.fileBytes}B(载荷${s.bit.payloadBytes}) / 段表 ${s.segment.fileBytes}B(载荷${s.segment.payloadBytes}, ${s.segment.segmentCount}段)；` +
        `单格 n=${s.singleCell.bit.samples} 位包${s.singleCell.bit.totalPayloadBytesRead}B vs 段表${s.singleCell.segment.totalPayloadBytesRead}B/${s.singleCell.segment.totalComparisons}比较`,
    );
  }
  console.log(`  非法夹具 ${caw1Report.malformed.length} 个全部拒绝=${caw1Report.malformed.every((m) => m.rejected)}；独立解码一致=${caw1Report.independentDecode.allCellsMatch}`);

  const coreOk = report.allPassed;
  const benchOk = benchmarks.every((b) => b.allDenseMatchReference && b.allSparseMatchReference && !b.cancelled && b.generations === 100);

  // 生成 Markdown 报告
  const md: string[] = [];
  md.push(formatVerifyMarkdown(report).trimEnd());
  md.push('');
  md.push('');
  md.push('# 512×512 百代基准报告');
  md.push('');
  md.push('运行方式：`npm run verify`（Node + tsx，引擎代码与浏览器应用完全相同）。');
  md.push('');
  for (const b of benchmarks) {
    md.push('');
    md.push('## ' + b.name);
    md.push('');
    md.push('```text');
    md.push(formatBenchmarkSummary(b));
    md.push('```');
    md.push('');
    md.push('### 逐代对照（每代活格数与一致性）');
    md.push('');
    md.push('| 代 | 密集数组活格 | 稀疏集合活格 | 朴素参考活格 | dense==ref | sparse==ref | 差异格 | dense判格 | sparse判格 | 候选Map峰 |');
    md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const g of b.records) {
      md.push(
        `| ${g.gen} | ${g.liveDense} | ${g.liveSparse} | ${g.liveReference} | ${g.denseMatchesReference ? '✅' : '❌'} | ${g.sparseMatchesReference ? '✅' : '❌'} | ${g.denseRefDiffCells} | ${g.dense.cellsJudged} | ${g.sparse.cellsJudged} | ${g.sparse.candidatePeak} |`,
      );
    }
    md.push('');
  }
  md.push('');
  md.push(formatCaw1EvidenceMarkdown(caw1Report).trimEnd());
  md.push('');
  md.push('## 结论');
  md.push('');
  md.push(`- 核心核查：${report.checks.filter((c) => c.passed).length}/${report.checks.length} 通过 → ${coreOk ? 'PASS' : 'FAIL'}`);
  md.push(`- 基准逐代对照：${benchOk ? '两个场景各 100 代 dense/sparse/reference 活格集合逐代完全一致 → PASS' : '存在不一致 → FAIL'}`);
  md.push(`- CAW1 编码证据：4 场景 ${caw1Ok ? '完整还原/独立解码全一致、非法夹具全拒绝 → PASS' : '存在失败 → FAIL'}`);
  md.push('- 绘图工作量口径：Canvas 视图每帧按 width×height 个像素写入 ImageData（RGBA 4 字节/像素），实际 changedCells 与 renderMs 由浏览器 CanvasView 回报到性能面板。');
  md.push('');

  const docsDir = resolve(root, 'docs');
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(resolve(docsDir, 'VERIFICATION.md'), md.join('\n'), 'utf8');
  console.log(`\n报告已写入 docs/VERIFICATION.md (${md.join('\n').length} 字符)`);

  if (!coreOk || !benchOk || !caw1Ok) {
    console.error('\nVERIFY FAILED: coreOk=%s benchOk=%s caw1Ok=%s', coreOk, benchOk, caw1Ok);
    process.exit(1);
  }
  console.log('\nALL VERIFICATION CHECKS PASSED');
  return 0;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('验证脚本异常:', err);
  process.exit(1);
});
