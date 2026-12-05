import { useMemo } from 'react';
import type { Workbench } from '../core/workbench';
import { describeCell } from '../core/engine';
import { IconSearch } from './icons';

interface InspectorProps {
  wb: Workbench;
  inspect: { x: number; y: number } | null;
}

const OUTCOME_STYLE: Record<string, { label: string; cls: string }> = {
  birth: { label: '出生 BIRTH', cls: 'badge-birth' },
  survive: { label: '存活 SURVIVE', cls: 'badge-survive' },
  die: { label: '死亡 DIE', cls: 'badge-die' },
  'still-dead': { label: '仍死 DEAD', cls: 'badge-dead' },
  initial: { label: '初态 INITIAL', cls: 'badge-initial' },
};

/** 点击格子后的判定来源面板：展示上一代 3×3 邻居、活邻数、命中的 B/S 子句与解释。 */
export function Inspector({ wb, inspect }: InspectorProps) {
  const run = wb.activeRun;
  const { width: W, height: H, rule, boundary } = run.config;
  const cursor = run.cursor;
  const current = run.history[cursor];
  const previous = cursor > 0 ? run.history[cursor - 1] : null;

  const decision = useMemo(() => {
    if (!inspect) return null;
    if (inspect.x < 0 || inspect.y < 0 || inspect.x >= W || inspect.y >= H) return null;
    return describeCell(previous, current, inspect.x, inspect.y, W, H, rule, boundary, cursor, wb.ruleCodeLabel);
  }, [inspect, previous, current, W, H, rule, boundary, cursor, wb]);

  if (!inspect || !decision) {
    return (
      <div className="panel-empty">
        <IconSearch width={28} height={28} />
        <p>尚未选择格子</p>
        <p className="muted">在左侧选择「检视」工具，然后点击画布中的任意格。这里会显示它在上一代的 8 个邻居、活邻计数，以及 B/S 规则的判定来源。</p>
      </div>
    );
  }

  // 组装 3×3 矩阵：中心为被判定格（上一代值），其余按偏移落位；越界槽位显示域外标记。
  const matrix: Array<{ value: 0 | 1 | null; outside: boolean; wrapped: boolean; key: string }> = [];
  const neighborByOffset = new Map(decision.neighbors.map((n) => [`${n.dx},${n.dy}`, n]));
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) {
        matrix.push({ value: decision.previousValue ?? decision.currentValue, outside: false, wrapped: false, key: 'center' });
      } else {
        const n = neighborByOffset.get(`${dx},${dy}`)!;
        matrix.push({ value: n.outside ? null : n.value, outside: n.outside, wrapped: n.wrapped, key: `${dx},${dy}` });
      }
    }
  }

  const outcome = OUTCOME_STYLE[decision.outcome] ?? OUTCOME_STYLE.initial;

  return (
    <div className="inspector">
      <div className="inspector-head">
        <div>
          <div className="mono strong">格 ({decision.x}, {decision.y})</div>
          <div className="muted small">
            第 {cursor} 代显示 · {wb.ruleCodeLabel} · {boundary === 'torus' ? '环面' : '固定域外0'}
          </div>
        </div>
        <span className={`badge ${outcome.cls}`}>{outcome.label}</span>
      </div>

      <div className="inspector-grid-wrap">
        <div className="neighbor-grid" aria-label="上一代三乘三邻域">
          {matrix.map((cell) => (
            <div
              key={cell.key}
              className={
                'neighbor-cell ' +
                (cell.key === 'center' ? 'neighbor-center ' : '') +
                (cell.outside ? 'neighbor-outside' : cell.value === 1 ? 'neighbor-live' : 'neighbor-dead') +
                (cell.wrapped ? ' neighbor-wrapped' : '')
              }
              title={
                cell.outside
                  ? '固定边界：域外恒为 0'
                  : cell.wrapped
                    ? '环面取模到达的对侧格'
                    : `邻居 ${cell.key}：${cell.value === 1 ? '活' : '死'}`
              }
            >
              {cell.outside ? '∅' : cell.value === 1 ? '●' : '·'}
            </div>
          ))}
        </div>
        <div className="neighbor-meta">
          <div className="big-count">{decision.neighborCount}<span className="muted"> / 8 活邻</span></div>
          <div className="mono small">{decision.matchedClause}</div>
          <div className="small muted">
            上代值：{decision.previousValue === null ? '无（初态）' : decision.previousValue === 1 ? '活 1' : '死 0'}
            {' → '}当前显示值：{decision.currentValue === 1 ? '活 1' : '死 0'}
          </div>
          {decision.neighbors.some((n) => n.wrapped) && (
            <div className="small info-text">含环面取模邻格（图中带蓝框）。</div>
          )}
          {decision.neighbors.some((n) => n.outside) && (
            <div className="small muted">含固定边界外槽位（∅，按 0 处理）。</div>
          )}
        </div>
      </div>

      <p className="decision-explanation">{decision.explanation}</p>

      <div className="clause-box">
        <div className="clause-row"><span className="clause-tag birth-tag">B 出生集</span><span className="mono">{rule.birth.length ? `{${rule.birth.join(', ')}}` : '∅（空集）'}</span></div>
        <div className="clause-row"><span className="clause-tag surv-tag">S 存活集</span><span className="mono">{rule.survival.length ? `{${rule.survival.join(', ')}}` : '∅（空集）'}</span></div>
      </div>
    </div>
  );
}
