import { useEffect, useState } from 'react';
import type { Workbench } from '../core/workbench';
import { RULE_PRESETS, ruleCode, BOUNDARY_LABELS } from '../core/rule';
import { BLINKER_H, GLIDER } from '../core/patterns';
import { BENCH_SEED, randomSeed } from '../core/prng';
import { MAX_SIZE, MIN_SIZE, type BoundaryMode } from '../core/types';
import type { Tool } from '../ui/types';
import {
  IconCursor, IconBrush, IconEraser, IconRect, IconUndo, IconDice, IconGrid, IconSave,
} from './icons';

interface LeftPanelProps {
  wb: Workbench;
  tool: Tool;
  onToolChange: (t: Tool) => void;
  brushSize: number;
  onBrushSizeChange: (n: number) => void;
  pausePlayback: () => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onSave: () => void;
}

function Section({ title, children, extra }: { title: string; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <section className="panel-section">
      <div className="section-title"><h3>{title}</h3>{extra}</div>
      {children}
    </section>
  );
}

const TOOLS: Array<{ id: Tool; label: string; icon: React.ReactNode; hint: string }> = [
  { id: 'inspect', label: '检视', icon: <IconCursor />, hint: '点格看判定来源' },
  { id: 'brush', label: '画笔', icon: <IconBrush />, hint: '整笔绘制活格' },
  { id: 'eraser', label: '橡皮', icon: <IconEraser />, hint: '整笔擦除' },
  { id: 'rect', label: '矩形', icon: <IconRect />, hint: '拖拽填充矩形' },
];

export function LeftPanel({ wb, tool, onToolChange, brushSize, onBrushSizeChange, pausePlayback, notify, onSave }: LeftPanelProps) {
  const run = wb.activeRun;
  const cfg = run.config;
  const [wInput, setWInput] = useState(String(cfg.width));
  const [hInput, setHInput] = useState(String(cfg.height));
  const [seedInput, setSeedInput] = useState(String(BENCH_SEED));
  const [density, setDensity] = useState(0.5);

  // 切换运行分支/尺寸后同步输入框。
  useEffect(() => {
    setWInput(String(wb.activeRun.config.width));
    setHInput(String(wb.activeRun.config.height));
  }, [run.id, cfg.width, cfg.height, wb]);

  const guardEdit = (fn: () => void) => {
    pausePlayback(); // 播放中任何编辑先暂停
    fn();
  };

  const toggleCount = (kind: 'birth' | 'survival', n: number) => {
    guardEdit(() => {
      const cur = wb.activeRun.config.rule[kind];
      const next = cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n].sort((a, b) => a - b);
      wb.applyConfig({ rule: { ...wb.activeRun.config.rule, [kind]: next } });
    });
  };

  const applyPreset = (rule: { birth: number[]; survival: number[] }, name: string) => {
    guardEdit(() => {
      const created = wb.applyConfig({ rule: { birth: [...rule.birth], survival: [...rule.survival] } }, `规则预设 ${name}`);
      if (!created) notify('info', '当前已经是该规则');
    });
  };

  const applyBoundary = (boundary: BoundaryMode) => {
    if (boundary === cfg.boundary) return;
    guardEdit(() => wb.applyConfig({ boundary }));
  };

  const applySize = () => {
    const w = Number.parseInt(wInput, 10);
    const h = Number.parseInt(hInput, 10);
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < MIN_SIZE || w > MAX_SIZE || h < MIN_SIZE || h > MAX_SIZE) {
      notify('error', `宽高必须是 ${MIN_SIZE}..${MAX_SIZE} 的整数`);
      setWInput(String(cfg.width));
      setHInput(String(cfg.height));
      return;
    }
    if (w === cfg.width && h === cfg.height) return;
    guardEdit(() => wb.applyConfig({ width: w, height: h }));
  };

  const applyRandom = () => {
    const seed = Number.parseInt(seedInput, 10);
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      notify('error', '种子必须是 0..4294967295 的整数（mulberry32 32 位种子）');
      return;
    }
    guardEdit(() => {
      wb.applyRandom(seed >>> 0, density);
      notify('success', `已用 mulberry32(seed=${seed >>> 0}, density=${density}) 生成新初态分支`);
    });
  };

  const insertPattern = (kind: 'glider' | 'blinker') => {
    guardEdit(() => {
      if (kind === 'glider') {
        const ox = Math.floor((cfg.width - GLIDER.width) / 2);
        const oy = Math.floor((cfg.height - GLIDER.height) / 2);
        wb.placePattern(GLIDER.cells, GLIDER.width, GLIDER.height, GLIDER.name, ox, oy);
      } else {
        const ox = Math.floor((cfg.width - BLINKER_H.width) / 2);
        const oy = Math.floor((cfg.height - BLINKER_H.height) / 2);
        wb.placePattern(BLINKER_H.cells, BLINKER_H.width, BLINKER_H.height, BLINKER_H.name, ox, oy);
      }
    });
  };

  const runsDesc = [...wb.runs].reverse();

  return (
    <aside className="panel left-panel">
      <Section title="工具">
        <div className="tool-grid">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              className={`tool-btn ${tool === t.id ? 'tool-active' : ''}`}
              onClick={() => onToolChange(t.id)}
              title={t.hint}
            >
              <span className="tool-icon">{t.icon}</span>
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        {(tool === 'brush' || tool === 'eraser') && (
          <div className="brush-size-row">
            <span className="small muted">笔刷</span>
            {[1, 2, 3].map((s) => (
              <button key={s} className={`btn btn-mini ${brushSize === s ? 'btn-primary' : ''}`} onClick={() => onBrushSizeChange(s)}>
                {s}px
              </button>
            ))}
          </div>
        )}
        <button className="btn btn-block" onClick={() => guardEdit(() => wb.clearAll())}>清空全域（新分支）</button>
      </Section>

      <Section title="初态与种子">
        <div className="seed-row">
          <label className="field-label" htmlFor="seed-input">PRNG 种子（mulberry32）</label>
          <div className="seed-input-row">
            <input
              id="seed-input"
              className="input mono"
              type="number"
              min={0}
              max={4294967295}
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
            />
            <button
              className="btn"
              title="换一个随机种子（种子值本身随机，生成算法仍为 mulberry32）"
              onClick={() => setSeedInput(String(randomSeed()))}
            >
              <IconDice width={15} height={15} />
            </button>
          </div>
        </div>
        <div className="density-row">
          <span className="small muted">活格密度 {density.toFixed(2)}</span>
          <input type="range" min={0.1} max={0.9} step={0.05} value={density} onChange={(e) => setDensity(Number(e.target.value))} />
        </div>
        <button className="btn btn-primary btn-block" onClick={applyRandom}>生成固定种子随机初态</button>
        <div className="pattern-row">
          <button className="btn btn-mini" onClick={() => insertPattern('glider')}><IconGrid width={13} height={13} /> 插入五格滑翔机</button>
          <button className="btn btn-mini" onClick={() => insertPattern('blinker')}><IconGrid width={13} height={13} /> 插入横闪烁子</button>
        </div>
      </Section>

      <Section title="域与边界">
        <div className="size-row">
          <label>宽
            <input className="input mono" type="number" min={MIN_SIZE} max={MAX_SIZE} value={wInput} onChange={(e) => setWInput(e.target.value)} />
          </label>
          <span className="size-x">×</span>
          <label>高
            <input className="input mono" type="number" min={MIN_SIZE} max={MAX_SIZE} value={hInput} onChange={(e) => setHInput(e.target.value)} />
          </label>
          <button className="btn btn-mini btn-primary" onClick={applySize}>应用</button>
        </div>
        <div className="boundary-row" role="radiogroup" aria-label="边界模式">
          {(Object.keys(BOUNDARY_LABELS) as BoundaryMode[]).map((b) => (
            <button
              key={b}
              role="radio"
              aria-checked={cfg.boundary === b}
              className={`boundary-btn ${cfg.boundary === b ? 'boundary-active' : ''}`}
              onClick={() => applyBoundary(b)}
              title={BOUNDARY_LABELS[b]}
            >
              {b === 'fixed0' ? '固定域外 0' : '环面模宽高'}
            </button>
          ))}
        </div>
        <p className="muted small">宽高限定 {MIN_SIZE}..{MAX_SIZE}；≥4 保证环面八邻位置不因小环重复。改尺寸/边界立即建立新运行。</p>
      </Section>

      <Section title="规则代号 B / S（0..8 子集）">
        <div className="rule-code-display mono">{ruleCode(cfg.rule)}</div>
        <div className="count-toggle-row">
          <span className="count-tag birth-tag">B</span>
          <div className="count-buttons">
            {Array.from({ length: 9 }, (_, n) => (
              <button
                key={`b${n}`}
                className={`count-btn ${cfg.rule.birth.includes(n) ? 'count-birth-on' : ''}`}
                onClick={() => toggleCount('birth', n)}
                title={`出生计数 ${n}`}
              >{n}</button>
            ))}
          </div>
        </div>
        <div className="count-toggle-row">
          <span className="count-tag surv-tag">S</span>
          <div className="count-buttons">
            {Array.from({ length: 9 }, (_, n) => (
              <button
                key={`s${n}`}
                className={`count-btn ${cfg.rule.survival.includes(n) ? 'count-surv-on' : ''}`}
                onClick={() => toggleCount('survival', n)}
                title={`存活计数 ${n}`}
              >{n}</button>
            ))}
          </div>
        </div>
        <div className="preset-row">
          {RULE_PRESETS.map((p) => (
            <button
              key={p.id}
              className="btn btn-mini preset-btn"
              title={p.note}
              onClick={() => applyPreset(p.rule, p.name)}
            >
              {p.name}
              <span className="preset-code mono">{ruleCode(p.rule)}</span>
            </button>
          ))}
        </div>
        <p className="muted small">每次点击 B/S 计数都会以当前显示格为初态建立新运行；B 含 0 时引擎完整扫描全域，空背景会自发生。</p>
      </Section>

      <Section
        title="运行分支 / 实验谱系"
        extra={
          <button className="btn btn-mini" onClick={() => { guardEdit(() => wb.undoBranch()); }} disabled={!wb.canUndoEdit} title="撤销到父运行（Ctrl+Z）">
            <IconUndo width={13} height={13} /> 撤销编辑
          </button>
        }
      >
        <button className="btn btn-block btn-primary" onClick={onSave}><IconSave width={15} height={15} /> 保存当前实验到 IndexedDB</button>
        <ul className="run-list">
          {runsDesc.map((r) => (
            <li key={r.id}>
              <button
                className={`run-item ${r.id === wb.activeRunId ? 'run-active' : ''}`}
                onClick={() => { pausePlayback(); wb.activateRun(r.id); }}
              >
                <div className="run-name" title={r.name}>{r.name}</div>
                <div className="run-meta mono small">
                  {ruleCode(r.config.rule)} · {r.config.boundary === 'torus' ? '环' : '固'} · {r.config.width}×{r.config.height} · gen {r.cursor}
                  {r.parentRunId ? ' · 分支' : ' · 根'}
                </div>
              </button>
            </li>
          ))}
        </ul>
      </Section>
    </aside>
  );
}
