import { useEffect, useState } from 'react';
import type { Workbench } from '../core/workbench';
import { countLive } from '../core/patterns';
import { exportGridAsPng } from '../render/canvasRender';
import { ruleCodeAscii } from '../core/rule';
import {
  IconFirst, IconBack, IconPlay, IconPause, IconStep, IconLast, IconDownload,
} from './icons';

interface PlaybackBarProps {
  wb: Workbench;
  playing: boolean;
  speed: number;
  onPlayToggle: () => void;
  onStep: () => void;
  onSeek: (gen: number) => void;
  onSpeedChange: (n: number) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}

export function PlaybackBar({ wb, playing, speed, onPlayToggle, onStep, onSeek, onSpeedChange, notify }: PlaybackBarProps) {
  const run = wb.activeRun;
  const lastGen = run.history.length - 1;
  const cursor = run.cursor;
  const live = countLive(run.history[cursor]);
  const [pngGen, setPngGen] = useState(String(cursor));
  const [pngScale, setPngScale] = useState(8);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setPngGen(String(cursor));
  }, [cursor, run.id]);

  const exportPng = async () => {
    const gen = Number.parseInt(pngGen, 10);
    if (!Number.isInteger(gen) || gen < 0 || gen > lastGen) {
      notify('error', `PNG 代次必须在 0..${lastGen} 之间`);
      return;
    }
    setExporting(true);
    try {
      const grid = run.history[gen];
      const slug = run.name.toLowerCase().replace(/[^a-z0-9一-龥]+/g, '-').slice(0, 40) || 'experiment';
      const filename = `cell-workbench_${slug}_gen${gen}_${ruleCodeAscii(run.config.rule)}_${run.config.width}x${run.config.height}.png`;
      await exportGridAsPng(grid, run.config.width, run.config.height, pngScale, filename);
      notify('success', `已下载第 ${gen} 代 PNG（每格 ${pngScale}px，${run.config.width * pngScale}×${run.config.height * pngScale}）`);
    } catch (err) {
      notify('error', `PNG 导出失败：${(err as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="playback-bar">
      <div className="transport">
        <button className="btn btn-icon" title="回到初态（第 0 代）" onClick={() => onSeek(0)}><IconFirst /></button>
        <button className="btn btn-icon" title="上一代（回看游标）" onClick={() => onSeek(cursor - 1)} disabled={cursor <= 0}><IconBack /></button>
        <button
          className={`btn btn-play ${playing ? 'btn-pause' : 'btn-primary'}`}
          title={playing ? '暂停（空格）' : '播放（空格）'}
          onClick={onPlayToggle}
        >
          {playing ? <IconPause width={18} height={18} /> : <IconPlay width={18} height={18} />}
          <span>{playing ? '暂停' : '播放'}</span>
        </button>
        <button className="btn btn-icon" title="逐代前进一代（→）" onClick={onStep}><IconStep /></button>
        <button className="btn btn-icon" title="跳到已记录的最新代" onClick={() => onSeek(lastGen)}><IconLast /></button>
      </div>

      <div className="scrubber-wrap">
        <input
          className="scrubber"
          type="range"
          min={0}
          max={Math.max(0, lastGen)}
          value={cursor}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="运行游标（代际）"
        />
        <div className="scrubber-label mono small">
          第 <strong>{cursor}</strong> / {lastGen} 代 · 活格 <strong>{live.toLocaleString()}</strong> · {wb.ruleCodeLabel} · {run.config.boundary === 'torus' ? '环面' : '固定0'}
        </div>
      </div>

      <div className="speed-wrap">
        <label className="small muted">速度 {speed} 代/秒</label>
        <input type="range" min={1} max={60} step={1} value={speed} onChange={(e) => onSpeedChange(Number(e.target.value))} />
      </div>

      <div className="png-wrap">
        <label className="small muted">PNG 代</label>
        <input
          className="input mono png-gen-input"
          type="number"
          min={0}
          max={lastGen}
          value={pngGen}
          onChange={(e) => setPngGen(e.target.value)}
        />
        <select className="input png-scale-select" value={pngScale} onChange={(e) => setPngScale(Number(e.target.value))} title="每格像素">
          <option value={4}>4px/格</option>
          <option value={8}>8px/格</option>
          <option value={16}>16px/格</option>
        </select>
        <button className="btn" onClick={() => void exportPng()} disabled={exporting}>
          <IconDownload width={15} height={15} /> {exporting ? '导出中…' : '下载 PNG'}
        </button>
      </div>
    </div>
  );
}
