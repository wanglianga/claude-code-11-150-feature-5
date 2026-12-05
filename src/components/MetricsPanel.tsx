import { useEffect, useMemo, useState } from 'react';
import type { Workbench } from '../core/workbench';
import type { CellGrid } from '../core/types';
import { countLive } from '../core/patterns';
import { IconChart } from './icons';

// 网格活格数缓存：步进产生的新网格只数一次，回看历史时直接命中。
const liveCountCache = new WeakMap<CellGrid, number>();
function liveCountCached(g: CellGrid): number {
  let n = liveCountCache.get(g);
  if (n === undefined) {
    n = countLive(g);
    liveCountCache.set(g, n);
  }
  return n;
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

function Sparkline({ wb }: { wb: Workbench }) {
  const run = wb.activeRun;
  const points = useMemo(() => run.history.map((g) => liveCountCached(g)), [run.history, run.cursor, wb.versions.revision]);
  const max = Math.max(1, ...points);
  const W = 280;
  const H = 64;
  const stepX = points.length > 1 ? W / (points.length - 1) : W;
  const path = points.map((n, i) => `${i === 0 ? 'M' : 'L'}${(i * stepX).toFixed(1)},${(H - 4 - (n / max) * (H - 10)).toFixed(1)}`).join(' ');
  const cursorX = run.cursor * stepX;
  return (
    <div className="sparkline-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="sparkline" preserveAspectRatio="none">
        <path d={`${path} L${W},${H} L0,${H} Z`} fill="rgba(62,230,168,0.12)" />
        <path d={path} fill="none" stroke="#3ee6a8" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        {points.length > 1 && <line x1={cursorX} y1={0} x2={cursorX} y2={H} stroke="#fbbf24" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="sparkline-axis"><span>gen 0 · {points[0]?.toLocaleString()}</span><span>峰值 {max.toLocaleString()}</span><span>gen {run.cursor} · {points[run.cursor]?.toLocaleString()}</span></div>
    </div>
  );
}

function StatRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat-row">
      <span className="stat-label" title={hint}>{label}</span>
      <span className="stat-value mono">{value}</span>
    </div>
  );
}

/** 实时遥测：最近一代步进的判格/邻居累计/集合数组驻留，以及 Canvas 实际绘图工作（500ms 轮询 wb 统计）。 */
export function MetricsPanel({ wb }: { wb: Workbench }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((x) => x + 1), 500);
    return () => window.clearInterval(id);
  }, []);

  const run = wb.activeRun;
  const t = run.lastTelemetry ?? wb.lastTelemetry;
  const d = wb.lastDrawStats;
  const totalCells = run.config.width * run.config.height;

  return (
    <div className="metrics-panel">
      <section className="panel-section">
        <h4><IconChart width={15} height={15} /> 活格曲线（本运行全部已记录代）</h4>
        <Sparkline wb={wb} />
      </section>

      <section className="panel-section">
        <h4>最近一代规则判定（{t ? t.engine : '尚未步进'}）</h4>
        {t ? (
          <div className="stat-grid">
            <StatRow label="实际判格" value={t.cellsJudged.toLocaleString()} hint="本代执行 B/S 谓词的格数；密集引擎恒为 W×H" />
            <StatRow label="域内总格数 W×H" value={totalCells.toLocaleString()} />
            <StatRow label="邻位槽检查" value={t.neighborSlotsInspected.toLocaleString()} hint="密集路径 = 8×W×H（含越界槽位）" />
            <StatRow label="活邻居累计 Σn" value={t.neighborAccumulations.toLocaleString()} hint="所有格活邻居数之和 = 实际活邻关系数" />
            <StatRow label="计数自增次数" value={t.countIncrements.toLocaleString()} hint="稀疏 Map 自增；密集路径等于活邻累计" />
            <StatRow label="出生 / 死亡 / 存活" value={`${t.births} / ${t.deaths} / ${t.survived}`} />
            <StatRow label="活格 before → after" value={`${t.liveBefore} → ${t.liveAfter}`} />
            <StatRow label="本代耗时" value={`${t.elapsedMs.toFixed(2)} ms`} />
            <StatRow label="双缓冲数组驻留" value={formatBytes(t.arrayResidentBytes || totalCells * 2)} hint="旧代缓冲 + 新代缓冲两份 Uint8Array" />
            <StatRow label="活格 Set 条目" value={t.setResidentEntries.toLocaleString()} />
            {t.candidatePeak > 0 && <StatRow label="候选邻居 Map 峰值" value={t.candidatePeak.toLocaleString()} />}
            {t.fullDomainScanForB0 && <StatRow label="B0 全域扫描" value="是（覆盖所有格）" />}
          </div>
        ) : (
          <p className="muted small">点击「逐代前进」或播放后，这里显示每代的实际判格与邻居累计。</p>
        )}
      </section>

      <section className="panel-section">
        <h4>Canvas 绘图工作（实际渲染回报）</h4>
        {d ? (
          <div className="stat-grid">
            <StatRow label="ImageData 像素写入" value={`${d.pixelsWritten.toLocaleString()} px`} />
            <StatRow label="RGBA 字节" value={formatBytes(d.rgbaBytes)} />
            <StatRow label="本帧变化格" value={d.changedCells.toLocaleString()} />
            <StatRow label="渲染耗时" value={`${d.renderMs.toFixed(2)} ms`} />
            {d.strokeChangedCells !== undefined && d.strokeChangedCells > 0 && (
              <StatRow label="当前笔画累计改格" value={d.strokeChangedCells.toLocaleString()} />
            )}
          </div>
        ) : (
          <p className="muted small">画布首次绘制后显示像素写入量与耗时。</p>
        )}
        <p className="muted small">
          动画由当前格状态每帧重新绘制（ImageData → 最近邻放大），不是播放固定录像。512×512 两场景各 100 代的完整对照见「性能基准」标签页与 <code>docs/VERIFICATION.md</code>。
        </p>
      </section>
    </div>
  );
}
