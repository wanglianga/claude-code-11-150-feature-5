import { useState } from 'react';
import { runVerification, type VerifyReport, type CheckResult } from '../core/verify';
import { IconFlask, IconCheck, IconCross } from './icons';

/** 浏览器内验证面板：运行与 Node 端完全相同的核查套件（含 IndexedDB 真实事务）。 */
export function VerifyPanel() {
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');

  const run = async () => {
    if (running) return;
    setRunning(true);
    setReport(null);
    try {
      const r = await runVerification((done, total, current) => {
        setProgress(`[${done}/${total}] ${current}`);
      });
      setReport(r);
    } catch (err) {
      setProgress(`运行异常：${(err as Error).message}`);
    } finally {
      setRunning(false);
      setProgress('');
    }
  };

  return (
    <div className="verify-panel">
      <div className="verify-actions">
        <button className="btn btn-primary" onClick={run} disabled={running}>
          <IconFlask width={15} height={15} /> {running ? '核查运行中…' : '运行全部核心核查'}
        </button>
        {report && (
          <span className={`badge ${report.allPassed ? 'badge-survive' : 'badge-die'}`}>
            {report.checks.filter((c) => c.passed).length}/{report.checks.length} 通过
          </span>
        )}
      </div>
      {running && <div className="small muted mono">{progress}</div>}
      <p className="muted small">
        同一套件也由 <code>npm run verify</code> 在 Node 中执行，并额外运行两个 512²×100 代基准，
        完整证据写入 <code>docs/VERIFICATION.md</code>（随仓库交付）。
      </p>

      {report && (
        <ul className="check-list">
          {report.checks.map((c: CheckResult) => (
            <li key={c.id} className={`check-item ${c.passed ? 'check-pass' : 'check-fail'}`}>
              <div className="check-head">
                {c.passed ? <IconCheck width={16} height={16} className="ok-icon" /> : <IconCross width={16} height={16} className="bad-icon" />}
                <span className="check-name">{c.name}</span>
                <span className="mono small muted">{c.durationMs.toFixed(1)}ms</span>
              </div>
              <div className="check-detail">{c.detail}</div>
            </li>
          ))}
        </ul>
      )}
      {!report && !running && (
        <div className="panel-empty">
          <IconFlask width={28} height={28} />
          <p>未运行核查</p>
          <p className="muted">覆盖：闪烁子两代恢复、滑翔机四代 (1,1)、B0 全空第一代全活、同步旧代、环边、固定边界消失、全空全满、PRNG 复现、JSON 往返、分支版本语义、暂停不偷跑、基准取消、IndexedDB 往返，以及 7 项 CAW1 图样库核查（18B 头精确定义、窗口查询访问统计、非法包拒绝、原子入库/刷新/取消、盖章边界语义、过期签名、四图样编码证据）。</p>
        </div>
      )}
    </div>
  );
}
