import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Workbench, PlaybackController } from './core/workbench';
import { serializeExperiment, parseExperiment, downloadTextFile } from './core/codec';
import { idbStore, AUTOSAVE_KEY, buildSavedMeta } from './storage/idb';
import { countLive } from './core/patterns';
import { CanvasView } from './components/CanvasView';
import { LeftPanel } from './components/LeftPanel';
import { PlaybackBar } from './components/PlaybackBar';
import { Inspector } from './components/Inspector';
import { MetricsPanel } from './components/MetricsPanel';
import { BenchPanel } from './components/BenchPanel';
import { VerifyPanel } from './components/VerifyPanel';
import { LibraryPanel } from './components/LibraryPanel';
import { Caw1Panel } from './components/Caw1Panel';
import {
  IconSave, IconDownload, IconUpload, IconSearch, IconChart, IconBolt, IconFlask, IconDb, IconGrid,
} from './components/icons';
import type { Tool, RightTab, ToastMsg } from './ui/types';

const TABS: Array<{ id: RightTab; label: string; icon: React.ReactNode }> = [
  { id: 'inspect', label: '格子检视', icon: <IconSearch width={15} height={15} /> },
  { id: 'telemetry', label: '实时遥测', icon: <IconChart width={15} height={15} /> },
  { id: 'bench', label: '性能基准', icon: <IconBolt width={15} height={15} /> },
  { id: 'verify', label: '验证核查', icon: <IconFlask width={15} height={15} /> },
  { id: 'library', label: '实验库', icon: <IconDb width={15} height={15} /> },
  { id: 'caw1', label: 'CAW1 图样库', icon: <IconGrid width={15} height={15} /> },
];

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9一-龥]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'experiment';
}

export default function App() {
  // Workbench 与 PlaybackController 在整个会话内单例（ref 惰性创建，不在渲染期产生副作用）。
  const wbRef = useRef<Workbench | null>(null);
  if (!wbRef.current) wbRef.current = new Workbench();
  const wb = wbRef.current;

  const pbRef = useRef<PlaybackController | null>(null);
  if (!pbRef.current) pbRef.current = new PlaybackController(wb);
  const playback = pbRef.current;

  // 订阅 Workbench 单调修订号：任何步进/分支/游标/版本变更都触发重渲染。
  useSyncExternalStore(wb.subscribe, () => wb.versions.revision);

  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(12);
  const [tool, setTool] = useState<Tool>('brush');
  const [brushSize, setBrushSize] = useState(1);
  const [inspect, setInspect] = useState<{ x: number; y: number } | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>('inspect');
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [libTick, setLibTick] = useState(0);
  const [cawTick, setCawTick] = useState(0);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const toastSeq = useRef(0);

  const notify = useCallback((kind: ToastMsg['kind'], text: string) => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4600);
  }, []);

  useEffect(() => {
    playback.setSpeed(speed);
  }, [playback, speed]);

  const pausePlayback = useCallback(() => {
    playback.pause();
    setPlaying(false);
  }, [playback]);

  const handlePlayToggle = useCallback(() => {
    if (playback.playing) {
      playback.pause();
      setPlaying(false);
    } else {
      playback.play();
      setPlaying(true);
    }
  }, [playback]);

  const handleStep = useCallback(() => {
    playback.stepOnce();
    setPlaying(false);
  }, [playback]);

  const handleSeek = useCallback((gen: number) => wb.seek(gen), [wb]);

  // 切换活动运行时清除格子检视，避免旧坐标指向新域。
  const activeRunId = wb.activeRunId;
  useEffect(() => {
    setInspect(null);
  }, [activeRunId]);

  // 启动时从 IndexedDB autosave 恢复上次会话（刷新覆盖）。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = await idbStore.getKv<{ json: string; savedAt: number }>(AUTOSAVE_KEY);
        if (cancelled || !saved?.json) return;
        const parsed = parseExperiment(saved.json);
        wb.loadExperiment({
          id: parsed.doc.runId,
          name: parsed.doc.name,
          config: parsed.doc.config,
          prng: parsed.doc.prng,
          history: parsed.history,
          cursor: parsed.doc.generation,
          createdAt: saved.savedAt,
        });
        notify('info', `已从本地自动保存恢复「${parsed.doc.name}」（第 ${parsed.doc.generation} 代）`);
      } catch (err) {
        console.warn('autosave 恢复失败：', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wb, notify]);

  // 变更后防抖 autosave；pagehide / 切后台时立即补写一次。
  const revision = wb.versions.revision;
  const flushAutosave = useCallback(() => {
    try {
      const run = wb.activeRun;
      const json = serializeExperiment({
        runId: run.id,
        name: run.name,
        width: run.config.width,
        height: run.config.height,
        boundary: run.config.boundary,
        rule: run.config.rule,
        prng: run.prng,
        history: run.history,
        cursor: run.cursor,
      });
      void idbStore.setKv(AUTOSAVE_KEY, { json, savedAt: Date.now() }).catch(() => undefined);
    } catch {
      /* 存储配额等异常不阻塞操作 */
    }
  }, [wb]);

  useEffect(() => {
    const id = window.setTimeout(flushAutosave, 900);
    return () => window.clearTimeout(id);
  }, [revision, flushAutosave]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushAutosave();
    };
    window.addEventListener('pagehide', flushAutosave);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', flushAutosave);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [flushAutosave]);

  // 键盘快捷键：空格播放/暂停、→ 单步、← 回看一代、Ctrl/Cmd+Z 撤销分支。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (e.code === 'Space') {
        e.preventDefault();
        handlePlayToggle();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        pausePlayback();
        if (wb.undoBranch()) notify('info', '已撤销到父运行（子分支仍保留在运行列表）');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleStep();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        pausePlayback();
        wb.seek(wb.activeRun.cursor - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wb, handlePlayToggle, handleStep, pausePlayback, notify]);

  const handleSave = useCallback(async () => {
    pausePlayback();
    const run = wb.activeRun;
    const json = serializeExperiment({
      runId: run.id,
      name: run.name,
      width: run.config.width,
      height: run.config.height,
      boundary: run.config.boundary,
      rule: run.config.rule,
      prng: run.prng,
      history: run.history,
      cursor: run.cursor,
    });
    try {
      await idbStore.saveExperiment(
        buildSavedMeta({
          id: run.id,
          name: run.name,
          savedAt: Date.now(),
          width: run.config.width,
          height: run.config.height,
          boundary: run.config.boundary,
          rule: run.config.rule,
          ruleCode: wb.ruleCodeLabel,
          generation: run.cursor,
          liveCount: countLive(run.history[run.cursor]),
          json,
        }),
      );
      setLibTick((t) => t + 1);
      setRightTab('library');
      notify('success', `已保存「${run.name}」到 IndexedDB（第 ${run.cursor} 代，${(json.length / 1024).toFixed(1)} KB）`);
    } catch (err) {
      notify('error', `保存失败：${(err as Error).message}`);
    }
  }, [wb, pausePlayback, notify]);

  const handleExportJson = useCallback(() => {
    pausePlayback();
    const run = wb.activeRun;
    const json = serializeExperiment({
      runId: run.id,
      name: run.name,
      width: run.config.width,
      height: run.config.height,
      boundary: run.config.boundary,
      rule: run.config.rule,
      prng: run.prng,
      history: run.history,
      cursor: run.cursor,
    });
    const filename = `cell-workbench_${slugify(run.name)}_gen${run.cursor}_${wb.ruleCodeLabel.replace(/[∅/]/g, 'x')}.json`;
    downloadTextFile(filename, json);
    notify('success', `已导出 JSON：完整状态 + 代号规则 + 边界 + ${run.history.length} 代历史`);
  }, [wb, pausePlayback, notify]);

  const handleImportFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = parseExperiment(text);
        pausePlayback();
        wb.loadExperiment({
          id: parsed.doc.runId,
          name: parsed.doc.name,
          config: parsed.doc.config,
          prng: parsed.doc.prng,
          history: parsed.history,
          cursor: parsed.doc.generation,
        });
        setInspect(null);
        setRightTab('inspect');
        notify('success', `导入成功「${parsed.doc.name}」：${parsed.doc.config.width}×${parsed.doc.config.height}，第 ${parsed.doc.generation} 代，可直接继续下一代`);
      } catch (err) {
        notify('error', `JSON 导入失败：${(err as Error).message}`);
      } finally {
        if (fileRef.current) fileRef.current.value = '';
      }
    },
    [wb, pausePlayback, notify],
  );

  const versions = wb.versions;
  const run = wb.activeRun;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden>
            <svg width="22" height="22" viewBox="0 0 24 24">
              <rect x="3" y="3" width="7" height="7" rx="1.5" fill="#3ee6a8" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" fill="#1e3a5f" stroke="#38bdf8" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" fill="#1e3a5f" stroke="#38bdf8" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" fill="#3ee6a8" />
            </svg>
          </div>
          <div>
            <h1>元胞工作台 <span className="brand-en">Cellular Workbench</span></h1>
            <p>React 控制 · TypeScript 规则核心 · Canvas 像素视图 · IndexedDB 工程存储 · 八邻域 B/S 规则</p>
          </div>
        </div>

        <div className="version-chips" title="初态 / 规则代号 / 运行游标 / 当前显示分别持版；epoch 为异步任务纪元">
          <span>初态 v{versions.initial}</span>
          <span>代号 v{versions.config}</span>
          <span>游标 v{versions.cursor}</span>
          <span>显示 v{versions.display}</span>
          <span className="chip-epoch">epoch {versions.epoch}</span>
        </div>

        <div className="top-actions">
          <button className="btn" onClick={handleExportJson} title="把当前实验打包为 JSON 下载">
            <IconDownload width={15} height={15} /> 导出 JSON
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()} title="从 JSON 重新载入实验">
            <IconUpload width={15} height={15} /> 导入 JSON
          </button>
          <button className="btn btn-primary" onClick={() => void handleSave()}>
            <IconSave width={15} height={15} /> 保存工程
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
            }}
          />
        </div>
      </header>

      <main className="workspace">
        <LeftPanel
          wb={wb}
          tool={tool}
          onToolChange={setTool}
          brushSize={brushSize}
          onBrushSizeChange={setBrushSize}
          pausePlayback={pausePlayback}
          notify={notify}
          onSave={() => void handleSave()}
        />

        <section className="center-column">
          <div className="panel canvas-card">
            <div className="canvas-card-head">
              <div className="canvas-title">
                像素视图
                <span className="mono muted"> {run.config.width}×{run.config.height} · 第 {run.cursor} 代</span>
              </div>
              <div className="canvas-legend">
                <span><i className="dot dot-live" />活格</span>
                <span><i className="dot dot-dead" />死格/域外0</span>
                <span className="muted legend-note">画面由当前格状态实时演化绘制</span>
              </div>
            </div>
            <CanvasView
              wb={wb}
              tool={tool}
              brushSize={brushSize}
              inspect={inspect}
              onInspect={setInspect}
              onInteractionStart={pausePlayback}
            />
          </div>
          <PlaybackBar
            wb={wb}
            playing={playing}
            speed={speed}
            onPlayToggle={handlePlayToggle}
            onStep={handleStep}
            onSeek={handleSeek}
            onSpeedChange={setSpeed}
            notify={notify}
          />
        </section>

        <aside className="panel right-panel">
          <nav className="tab-bar" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={rightTab === t.id}
                className={`tab-btn ${rightTab === t.id ? 'tab-active' : ''}`}
                onClick={() => setRightTab(t.id)}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
          <div className="tab-body">
            {rightTab === 'inspect' && <Inspector wb={wb} inspect={inspect} />}
            {rightTab === 'telemetry' && <MetricsPanel wb={wb} />}
            {rightTab === 'bench' && <BenchPanel />}
            {rightTab === 'verify' && <VerifyPanel />}
            {rightTab === 'library' && (
              <LibraryPanel
                wb={wb}
                refreshTick={libTick}
                onLoaded={() => {
                  setInspect(null);
                  setRightTab('inspect');
                }}
                notify={notify}
                pausePlayback={pausePlayback}
              />
            )}
            {rightTab === 'caw1' && (
              <Caw1Panel
                wb={wb}
                refreshTick={cawTick}
                notify={notify}
                pausePlayback={pausePlayback}
                onAdopted={() => {
                  setCawTick((t) => t + 1);
                  setInspect(null);
                }}
              />
            )}
          </div>
        </aside>
      </main>

      <footer className="statusbar">
        <span>快捷键：空格 播放/暂停 · → 单步 · ← 回看一代 · Ctrl/⌘+Z 撤销分支 · Esc 取消笔画</span>
        <span className="spacer" />
        <span>规则 {wb.ruleCodeLabel} · {run.config.boundary === 'torus' ? '环面边界（模宽高）' : '固定边界（域外 0）'}</span>
        <span>数据保存在本机 IndexedDB / 导出 JSON</span>
      </footer>

      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </div>
  );
}
