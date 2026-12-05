import { useRef, useState } from 'react';
import {
  runBenchmark,
  makeGlider512Scenario,
  makeRandomHalf512Scenario,
  type BenchmarkReport,
} from '../core/bench';
import { paintGridToContext } from '../render/canvasRender';
import { IconBolt, IconCross, IconCheck } from './icons';

interface RunningState {
  scenarioId: string;
  done: number;
  total: number;
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
}

/** 用浏览器真实 Canvas 路径测量最终代一帧的绘图工作。 */
function measureRenderWork(report: BenchmarkReport): { renderMs: number; changedVsPrev: number } | null {
  try {
    const canvas = document.createElement('canvas');
    const cell = 1;
    canvas.width = report.width * cell;
    canvas.height = report.height * cell;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // 预热一次（离屏 ImageData 复用），再测正式一帧。
    paintGridToContext(ctx, report.finalGrid, { width: report.width, height: report.height, cell });
    const t0 = performance.now();
    const stats = paintGridToContext(ctx, report.finalGrid, { width: report.width, height: report.height, cell });
    let changed = 0;
    const a = report.finalGrid;
    const b = report.penultimateGrid;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) changed++;
    return { renderMs: stats.renderMs || (performance.now() - t0), changedVsPrev: changed };
  } catch {
    return null;
  }
}

function ReportCard({ report }: { report: BenchmarkReport }) {
  const [renderWork] = useState(() => measureRenderWork(report));
  const mismatch = report.mismatchGenerations.length;
  return (
    <div className="bench-report">
      <div className="bench-report-head">
        <div>
          <strong>{report.name}</strong>
          <div className="muted small">{report.description}</div>
        </div>
        <span className={`badge ${mismatch === 0 && !report.cancelled ? 'badge-survive' : 'badge-die'}`}>
          {report.cancelled ? '已取消' : mismatch === 0 ? `逐代对照 ${report.generations}/${report.generations} 一致` : `${mismatch} 代不一致`}
        </span>
      </div>

      {report.prng && (
        <div className="prng-line mono small">
          PRNG: {report.prng.method}(seed={report.prng.seed}, density={report.prng.density}, draws={report.prng.draws})
        </div>
      )}

      <div className="bench-metrics">
        <div className="bench-metric">
          <div className="bench-metric-value mono">{report.totalCellsJudgedDense.toLocaleString()}</div>
          <div className="bench-metric-label">密集判格合计<br />(每代 {(report.width * report.height).toLocaleString()})</div>
        </div>
        <div className="bench-metric">
          <div className="bench-metric-value mono">{report.totalNeighborAccumDense.toLocaleString()}</div>
          <div className="bench-metric-label">活邻居累计 Σn<br />(邻位槽 {report.totalNeighborSlotsDense.toLocaleString()})</div>
        </div>
        <div className="bench-metric">
          <div className="bench-metric-value mono">{report.totalCellsJudgedSparse.toLocaleString()}</div>
          <div className="bench-metric-label">稀疏判格合计<br />(候选 Map 峰 {report.peakCandidateEntries.toLocaleString()})</div>
        </div>
        <div className="bench-metric">
          <div className="bench-metric-value mono">{fmtMs(report.totalDenseMs)}</div>
          <div className="bench-metric-label">密集引擎总耗时<br />稀疏 {fmtMs(report.totalSparseMs)}</div>
        </div>
        <div className="bench-metric">
          <div className="bench-metric-value mono">{report.maxArrayResidentBytes.toLocaleString()} B</div>
          <div className="bench-metric-label">双缓冲数组驻留<br />Set 峰值 {report.maxSetResidentEntries.toLocaleString()} 条</div>
        </div>
        <div className="bench-metric">
          <div className="bench-metric-value mono">{report.imageDataPixelsPerFrame.toLocaleString()}</div>
          <div className="bench-metric-label">每帧绘图像素<br />RGBA {report.imageDataRgbaBytesPerFrame.toLocaleString()} B</div>
        </div>
      </div>

      {renderWork && (
        <div className="render-measure small">
          浏览器实测最终代渲染：<span className="mono">{renderWork.renderMs.toFixed(2)} ms/帧</span>，
          相对第 99 代变化格 <span className="mono">{renderWork.changedVsPrev.toLocaleString()}</span>。
          朴素参考三引擎对照耗时 {fmtMs(report.totalReferenceMs)}（Node 报告见 docs/VERIFICATION.md）。
        </div>
      )}

      <details className="gen-table-details">
        <summary>逐代格集合对照（{report.records.length} 行：dense / sparse / naive-reference）</summary>
        <div className="gen-table-scroll">
          <table className="gen-table">
            <thead>
              <tr><th>代</th><th>密集</th><th>稀疏</th><th>参考</th><th>dense=ref</th><th>sparse=ref</th><th>差异</th><th>dense判格</th><th>sparse判格</th><th>候选峰</th></tr>
            </thead>
            <tbody>
              {report.records.map((g) => (
                <tr key={g.gen} className={g.denseMatchesReference && g.sparseMatchesReference ? '' : 'row-bad'}>
                  <td className="mono">{g.gen}</td>
                  <td className="mono">{g.liveDense}</td>
                  <td className="mono">{g.liveSparse}</td>
                  <td className="mono">{g.liveReference}</td>
                  <td>{g.denseMatchesReference ? <IconCheck width={13} height={13} className="ok-icon" /> : <IconCross width={13} height={13} className="bad-icon" />}</td>
                  <td>{g.sparseMatchesReference ? <IconCheck width={13} height={13} className="ok-icon" /> : <IconCross width={13} height={13} className="bad-icon" />}</td>
                  <td className="mono">{g.denseRefDiffCells}</td>
                  <td className="mono">{g.dense.cellsJudged.toLocaleString()}</td>
                  <td className="mono">{g.sparse.cellsJudged.toLocaleString()}</td>
                  <td className="mono">{g.sparse.candidatePeak.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** 512×512 两个规定场景的 100 代基准运行器（分块 yield、可取消）。 */
export function BenchPanel() {
  const [reports, setReports] = useState<Record<string, BenchmarkReport>>({});
  const [running, setRunning] = useState<RunningState | null>(null);
  const cancelRef = useRef<{ cancelled: boolean } | null>(null);
  const runningIdRef = useRef<string | null>(null);

  const runScenario = async (id: 'glider' | 'random') => {
    if (running) return;
    const scenario = id === 'glider' ? makeGlider512Scenario() : makeRandomHalf512Scenario();
    const token = { cancelled: false };
    cancelRef.current = token;
    runningIdRef.current = id;
    setRunning({ scenarioId: id, done: 0, total: 100 });
    try {
      const report = await runBenchmark(scenario, {
        generations: 100,
        cancelToken: token,
        yieldEvery: 2,
        onProgress: (done, total) => setRunning({ scenarioId: id, done, total }),
      });
      setReports((prev) => ({ ...prev, [id]: report }));
    } catch (err) {
      console.error(err);
    } finally {
      cancelRef.current = null;
      runningIdRef.current = null;
      setRunning(null);
    }
  };

  const runAll = async () => {
    if (running) return;
    await runScenario('glider');
    await runScenario('random');
  };

  const cancel = () => {
    if (cancelRef.current) cancelRef.current.cancelled = true;
  };

  return (
    <div className="bench-panel">
      <div className="bench-actions">
        <button className="btn btn-primary" onClick={() => runScenario('glider')} disabled={!!running}>
          <IconBolt width={15} height={15} /> 运行滑翔机 512² ×100
        </button>
        <button className="btn btn-primary" onClick={() => runScenario('random')} disabled={!!running}>
          <IconBolt width={15} height={15} /> 运行半活随机 512² ×100
        </button>
        <button className="btn" onClick={runAll} disabled={!!running}>运行全部</button>
        {running && (
          <button className="btn btn-danger" onClick={cancel}>
            <IconCross width={14} height={14} /> 取消
          </button>
        )}
      </div>

      {running && (
        <div className="progress-block">
          <div className="progress-bar"><div className="progress-fill" style={{ width: `${(running.done / running.total) * 100}%` }} /></div>
          <div className="small muted">
            正在运行 {running.scenarioId === 'glider' ? '仅五格滑翔机' : '固定种子半活初态'}：第 {running.done}/{running.total} 代（三引擎逐代对照，每 2 代让出事件循环，可取消）
          </div>
        </div>
      )}

      <div className="bench-note">
        两个场景均使用 B3/S23、固定域外 0。滑翔机起点 (240,240)，100 代内平移约 (25,25) 不触边；随机初态为
        <code> mulberry32(seed=20261204) </code>、密度 0.5。数字为实际判格/累计/驻留与逐代集合对照，不是帧率宣传。Node 侧同套件结果见
        <code> docs/VERIFICATION.md</code>。
      </div>

      {reports.glider && <ReportCard report={reports.glider} />}
      {reports.random && <ReportCard report={reports.random} />}
    </div>
  );
}
