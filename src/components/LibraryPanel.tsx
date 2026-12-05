import { useCallback, useEffect, useState } from 'react';
import { idbStore, type SavedExperimentMeta } from '../storage/idb';
import { parseExperiment } from '../core/codec';
import type { Workbench } from '../core/workbench';
import { IconDb, IconTrash, IconUpload } from './icons';

interface LibraryPanelProps {
  wb: Workbench;
  refreshTick: number;
  onLoaded: (name: string, generation: number) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  pausePlayback: () => void;
}

/** IndexedDB 实验库：列出/载入/删除显式保存的工程。 */
export function LibraryPanel({ wb, refreshTick, onLoaded, notify, pausePlayback }: LibraryPanelProps) {
  const [items, setItems] = useState<Omit<SavedExperimentMeta, 'json'>[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setItems(await idbStore.listExperiments());
    } catch (err) {
      notify('error', `读取 IndexedDB 失败：${(err as Error).message}`);
    }
  }, [notify]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshTick]);

  const load = async (id: string) => {
    setBusyId(id);
    try {
      const rec = await idbStore.loadExperiment(id);
      if (!rec) throw new Error('记录不存在或已被删除');
      const parsed = parseExperiment(rec.json);
      pausePlayback();
      wb.loadExperiment({
        id: parsed.doc.runId ?? rec.id,
        name: parsed.doc.name,
        config: parsed.doc.config,
        prng: parsed.doc.prng,
        history: parsed.history,
        cursor: parsed.doc.generation,
        createdAt: rec.savedAt,
      });
      onLoaded(parsed.doc.name, parsed.doc.generation);
      notify('success', `已载入「${parsed.doc.name}」（第 ${parsed.doc.generation} 代，可继续演化）`);
    } catch (err) {
      notify('error', `载入失败：${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: string, name: string) => {
    if (!window.confirm(`确定从 IndexedDB 删除实验「${name}」？此操作不可撤销。`)) return;
    try {
      await idbStore.deleteExperiment(id);
      notify('info', `已删除「${name}」`);
      await refresh();
    } catch (err) {
      notify('error', `删除失败：${(err as Error).message}`);
    }
  };

  return (
    <div className="library-panel">
      <div className="library-head">
        <IconDb width={16} height={16} />
        <span>IndexedDB 本地实验库</span>
        <button className="btn btn-mini" onClick={() => void refresh()}>刷新</button>
      </div>
      <p className="muted small">
        「保存当前实验」会把完整状态、代号规则、边界与全部已记录代际写入浏览器 IndexedDB；
        另有无感 autosave，刷新页面后自动恢复当前运行。数据只存本机浏览器。
      </p>
      {items.length === 0 ? (
        <div className="panel-empty">
          <IconDb width={28} height={28} />
          <p>实验库为空</p>
          <p className="muted">在顶栏点击「保存到 IndexedDB」收藏当前实验；也可用「导出 JSON」打包到文件。</p>
        </div>
      ) : (
        <ul className="library-list">
          {items.map((m) => (
            <li key={m.id} className="library-item">
              <div className="library-info">
                <div className="library-name" title={m.name}>{m.name}</div>
                <div className="library-meta mono small">
                  {m.ruleCode} · {m.boundary === 'torus' ? '环面' : '固定0'} · {m.width}×{m.height} · 第{m.generation}代 · {m.liveCount} 活格
                </div>
                <div className="library-time small muted">{new Date(m.savedAt).toLocaleString()}</div>
              </div>
              <div className="library-actions">
                <button className="btn btn-mini btn-primary" disabled={busyId === m.id} onClick={() => void load(m.id)}>
                  <IconUpload width={13} height={13} /> 载入
                </button>
                <button className="btn btn-mini btn-danger-icon" title="删除" onClick={() => void remove(m.id, m.name)}>
                  <IconTrash width={14} height={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
