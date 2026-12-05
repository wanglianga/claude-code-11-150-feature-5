import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { idbStore, type Caw1AssetMeta, type Caw1AssetRecord } from '../storage/idb';
import {
  encodeCaw1,
  parseCaw1,
  Caw1Reader,
  planStamp,
  caw1Signature,
  downloadCaw1,
  CAW1_EXTENSION,
  type Caw1EncodingChoice,
  type Caw1Window,
} from '../core/caw1';
import { runCaw1Evidence, type Caw1EvidenceReport } from '../core/caw1Evidence';
import { ruleCode } from '../core/rule';
import type { Workbench } from '../core/workbench';
import { IconDb, IconDownload, IconTrash, IconUpload, IconGrid, IconFlask, IconCheck } from './icons';

interface Caw1PanelProps {
  wb: Workbench;
  refreshTick: number;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  pausePlayback: () => void;
  onAdopted: () => void;
}

let assetSeq = 0;
function makeAssetId(): string {
  assetSeq = (assetSeq + 1) % 1_000_000;
  return `caw1_${Date.now().toString(36)}_${assetSeq.toString(36)}_${Math.floor(Math.random() * 0xffffff).toString(36)}`;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9一-龥]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'pattern';
}

/** 直接从编码查询窗口得到的迷你预览（不整图解码、不缓存位图副本）。 */
function Caw1Thumb({ reader, size }: { reader: Caw1Reader; size: number }) {
  const { width, height } = reader.header;
  const tw = Math.min(size, width);
  const th = Math.min(size, height);
  const win = reader.queryWindow(0, 0, tw - 1, th - 1);
  return (
    <div
      className="caw-thumb"
      style={{ gridTemplateColumns: `repeat(${tw}, 1fr)` }}
      title={`列表预览：直接从编码查左上角 ${tw}×${th} 窗口（未整图解码）`}
    >
      {Array.from(win.grid, (v, i) => (
        <span key={i} className={v ? 'caw-thumb-live' : 'caw-thumb-dead'} />
      ))}
    </div>
  );
}

/**
 * 列表行内缩略图：按需只载入这一个资产的字节，parse 后仅查一个小窗口，
 * 组件卸载即释放，不在列表层缓存整图副本（列表元数据本身不含 bytes）。
 */
function LazyRowThumb({ id, size = 13 }: { id: string; size?: number }) {
  const [reader, setReader] = useState<Caw1Reader | null>(null);
  useEffect(() => {
    let alive = true;
    void idbStore
      .loadCaw1Asset(id)
      .then((rec) => {
        if (!rec || !alive) return;
        setReader(new Caw1Reader(parseCaw1(rec.bytes).pkg));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);
  if (!reader) return <div className="caw-thumb caw-thumb-pending" style={{ gridTemplateColumns: `repeat(${size}, 1fr)` }} />;
  return <Caw1Thumb reader={reader} size={size} />;
}

export function Caw1Panel({ wb, refreshTick, notify, pausePlayback, onAdopted }: Caw1PanelProps) {
  const [items, setItems] = useState<Caw1AssetMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reader, setReader] = useState<Caw1Reader | null>(null);
  const [record, setRecord] = useState<Caw1AssetRecord | null>(null);
  const [encodingChoice, setEncodingChoice] = useState<Caw1EncodingChoice>('adaptive');
  const [winInput, setWinInput] = useState({ x0: '0', y0: '0', x1: '7', y1: '7' });
  const [win, setWin] = useState<Caw1Window | null>(null);
  const [winError, setWinError] = useState('');
  const [origin, setOrigin] = useState({ x: '0', y: '0' });
  const [evidence, setEvidence] = useState<Caw1EvidenceReport | null>(null);
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const [evidenceProgress, setEvidenceProgress] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      setItems(await idbStore.listCaw1Assets());
    } catch (err) {
      notify('error', `读取 CAW1 图样库失败：${(err as Error).message}`);
    }
  }, [notify]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshTick]);

  const selectAsset = useCallback(
    async (id: string) => {
      try {
        const rec = await idbStore.loadCaw1Asset(id);
        if (!rec) throw new Error('资产记录不存在或已被删除');
        const { pkg } = parseCaw1(rec.bytes); // 载入时再次完整校验，损坏包不进入查询器
        setRecord(rec);
        setReader(new Caw1Reader(pkg));
        setSelectedId(id);
        setWin(null);
        setWinError('');
      } catch (err) {
        notify('error', `资产已损坏，无法打开：${(err as Error).message}`);
      }
    },
    [notify],
  );

  // 收藏当前显示格为 CAW1 图样（只存初态、B/S、边界，不存运行游标）。
  const collectCurrent = useCallback(async () => {
    pausePlayback();
    const run = wb.activeRun;
    const grid = wb.displayedGrid;
    try {
      const enc = encodeCaw1({
        grid,
        width: run.config.width,
        height: run.config.height,
        rule: run.config.rule,
        boundary: run.config.boundary,
        encoding: encodingChoice,
      });
      const { pkg } = parseCaw1(enc.bytes); // 先完整校验
      const rec: Caw1AssetRecord = {
        id: makeAssetId(),
        name: `${run.name} · CAW1 初态`,
        savedAt: Date.now(),
        width: run.config.width,
        height: run.config.height,
        boundary: run.config.boundary,
        rule: { ...run.config.rule },
        ruleCode: ruleCode(run.config.rule),
        marker: pkg.header.marker,
        fileBytes: enc.bytes.length,
        payloadBytes: enc.payloadBytes,
        bitPayloadBytes: enc.bitPayloadBytes,
        segmentPayloadBytes: enc.segmentPayloadBytes,
        liveCount: pkg.liveCount,
        segmentCount: pkg.segmentCount,
        sourceRunId: run.id,
        sourceSignature: caw1Signature({ grid, width: run.config.width, height: run.config.height, rule: run.config.rule, boundary: run.config.boundary }),
        bytes: enc.bytes,
        choiceReason: enc.choiceReason,
      };
      await idbStore.saveCaw1Asset(rec); // 校验通过后原子入库
      await refresh();
      notify('success', `已收藏 CAW1 图样：${enc.bytes.length}B（${enc.choiceReason}），不含运行游标`);
    } catch (err) {
      notify('error', `收藏失败：${(err as Error).message}`);
    }
  }, [wb, encodingChoice, pausePlayback, refresh, notify]);

  const importFile = useCallback(
    async (file: File) => {
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        const { pkg } = parseCaw1(buf); // 导入必须先完整校验，失败不触碰库
        // 为给出诚实的双编码证据，还原后实际重编码两种格式各算一次字节（只保留两个计数，不留位图副本）。
        const restored = new Caw1Reader(pkg).restoreAll().grid;
        const altBit = encodeCaw1({ grid: restored, width: pkg.header.width, height: pkg.header.height, rule: pkg.rule, boundary: pkg.boundary, encoding: 0 });
        const altSeg = encodeCaw1({ grid: restored, width: pkg.header.width, height: pkg.header.height, rule: pkg.rule, boundary: pkg.boundary, encoding: 1 });
        const rec: Caw1AssetRecord = {
          id: makeAssetId(),
          name: file.name.replace(CAW1_EXTENSION, '') || '导入 CAW1 图样',
          savedAt: Date.now(),
          width: pkg.header.width,
          height: pkg.header.height,
          boundary: pkg.boundary,
          rule: pkg.rule,
          ruleCode: ruleCode(pkg.rule),
          marker: pkg.header.marker,
          fileBytes: buf.length,
          payloadBytes: pkg.header.payloadBytes,
          bitPayloadBytes: altBit.bitPayloadBytes,
          segmentPayloadBytes: altSeg.segmentPayloadBytes,
          liveCount: pkg.liveCount,
          segmentCount: pkg.segmentCount,
          sourceRunId: null,
          sourceSignature: 0,
          bytes: pkg.bytes,
          choiceReason: '外部导入（保留包内原始编码；双编码字节由还原后实际重编码测得）',
        };
        await idbStore.saveCaw1Asset(rec);
        await refresh();
        notify('success', `导入并校验通过「${rec.name}」：${pkg.header.width}×${pkg.header.height}，${buf.length}B，已原子入库`);
      } catch (err) {
        notify('error', `CAW1 导入失败（原收藏保持不变）：${(err as Error).message}`);
      }
    },
    [refresh, notify],
  );

  const remove = useCallback(
    async (id: string, name: string) => {
      if (!window.confirm(`确定删除 CAW1 图样「${name}」？此操作不可撤销。`)) return;
      await idbStore.deleteCaw1Asset(id);
      if (selectedId === id) {
        setSelectedId(null);
        setReader(null);
        setRecord(null);
      }
      await refresh();
      notify('info', `已删除「${name}」`);
    },
    [refresh, notify, selectedId],
  );

  const runQuery = useCallback(() => {
    if (!reader) return;
    setWinError('');
    const x0 = Number.parseInt(winInput.x0, 10);
    const y0 = Number.parseInt(winInput.y0, 10);
    const x1 = Number.parseInt(winInput.x1, 10);
    const y1 = Number.parseInt(winInput.y1, 10);
    try {
      setWin(reader.queryWindow(x0, y0, x1, y1));
    } catch (err) {
      setWin(null);
      setWinError((err as Error).message);
    }
  }, [reader, winInput]);

  const stamp = useCallback(() => {
    if (!reader || !record) return;
    pausePlayback();
    const run = wb.activeRun;
    const ox = Number.parseInt(origin.x, 10);
    const oy = Number.parseInt(origin.y, 10);
    if (!Number.isInteger(ox) || !Number.isInteger(oy)) {
      notify('error', '盖章原点必须是整数坐标');
      return;
    }
    const { grid: patternGrid } = reader.restoreAll();
    const plan = planStamp({
      targetGrid: wb.displayedGrid,
      targetWidth: run.config.width,
      targetHeight: run.config.height,
      targetBoundary: run.config.boundary,
      patternGrid,
      patternWidth: record.width,
      patternHeight: record.height,
      sourceBoundary: record.boundary,
      ox,
      oy,
    });
    if (plan.boundaryMismatch) {
      notify('info', `源包边界（${record.boundary === 'torus' ? '环面' : '固定0'}）与当前实验（${run.config.boundary === 'torus' ? '环面' : '固定0'}）不同，按当前实验边界处理，不沿用源文件边界`);
    }
    if (plan.droppedCells > 0) {
      const ok = window.confirm(
        `固定域裁切预警：图样 ${record.width}×${record.height} 盖于 (${ox},${oy}) 将有 ${plan.droppedCells} 个活格越出当前 ${run.config.width}×${run.config.height} 域并被丢弃，仅写入 ${plan.placedLive} 格。确认盖章？`,
      );
      if (!ok) {
        notify('info', '已取消盖章（未做任何修改）');
        return;
      }
    }
    wb.adoptCaw1(plan.grid, record.name);
    onAdopted();
    notify(
      'success',
      plan.targetBoundary === 'torus'
        ? `环面盖章完成：模坐标合并 ${plan.mergedDuplicates} 个重复活格，写入 ${plan.placedLive} 格，0 丢格`
        : `固定域盖章完成：写入 ${plan.placedLive} 格，丢弃 ${plan.droppedCells} 越界格`,
    );
  }, [reader, record, wb, origin, pausePlayback, notify, onAdopted]);

  const runEvidence = useCallback(async () => {
    if (evidenceBusy) return;
    setEvidenceBusy(true);
    setEvidence(null);
    try {
      const r = await runCaw1Evidence({
        yieldEvery: 200,
        onProgress: (done, total, current) => setEvidenceProgress(`[${done}/${total}] ${current}`),
      });
      setEvidence(r);
    } catch (err) {
      notify('error', `编码证据运行失败：${(err as Error).message}`);
    } finally {
      setEvidenceBusy(false);
      setEvidenceProgress('');
    }
  }, [evidenceBusy, notify]);

  // 过期检测：资产来源运行仍在当前 Workbench 时，重算当前显示格签名与收藏签名对照。
  const stale = useMemo(() => {
    if (!record || !record.sourceRunId) return null;
    const run = wb.runs.find((r) => r.id === record.sourceRunId);
    if (!run) return null;
    const current = caw1Signature({
      grid: run.history[run.cursor],
      width: run.config.width,
      height: run.config.height,
      rule: run.config.rule,
      boundary: run.config.boundary,
    });
    return current !== record.sourceSignature;
  }, [record, wb.runs, wb.versions.revision]);

  return (
    <div className="caw-panel">
      <div className="library-head">
        <IconGrid width={16} height={16} />
        <span>CAW1 二进制图样库</span>
        <button className="btn btn-mini" onClick={() => void refresh()}>刷新</button>
      </div>
      <p className="muted small">
        独立于实验 JSON 的 <code>.caw1</code> 二进制包：18B 头 + 位包/活段表载荷，只存一幅二值初态、B/S 掩码与边界，
        <strong>不存运行游标</strong>。导入先完整校验再原子入库，失败保原收藏。
      </p>

      <div className="caw-collect-row">
        <label className="small muted">导出编码
          <select className="input mono" value={encodingChoice} onChange={(e) => setEncodingChoice(e.target.value === 'adaptive' ? 'adaptive' : Number(e.target.value) === 1 ? 1 : 0)}>
            <option value="adaptive">自适应（按载荷字节选优）</option>
            <option value="0">固定标记 0 · 位打包</option>
            <option value="1">固定标记 1 · 活段表</option>
          </select>
        </label>
        <button className="btn btn-primary btn-mini" onClick={() => void collectCurrent()}>
          <IconDb width={13} height={13} /> 收藏当前初态
        </button>
        <button className="btn btn-mini" onClick={() => fileRef.current?.click()}>
          <IconUpload width={13} height={13} /> 导入 .caw1
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".caw1,application/octet-stream"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
            e.target.value = '';
          }}
        />
      </div>

      {items.length === 0 ? (
        <div className="panel-empty">
          <IconGrid width={28} height={28} />
          <p>图样库为空</p>
          <p className="muted">收藏当前初态，或导入外部 .caw1 二进制图样包。</p>
        </div>
      ) : (
        <ul className="library-list">
          {items.map((m) => (
            <li key={m.id} className={`library-item caw-item ${m.id === selectedId ? 'caw-item-active' : ''}`}>
              <LazyRowThumb id={m.id} size={13} />
              <button className="caw-item-main" onClick={() => void selectAsset(m.id)} title="打开资产详情与查询">
                <div className="library-name">
                  {m.name}
                  {m.id === selectedId && <span className="badge badge-survive caw-open-badge">已打开</span>}
                </div>
                <div className="library-meta mono small">
                  {m.ruleCode} · {m.boundary === 'torus' ? '环面' : '固定0'} · {m.width}×{m.height} · {m.liveCount} 活格 · 标记{m.marker}
                </div>
                <div className="library-meta mono small">
                  位包 {m.bitPayloadBytes}B / 段表 {m.segmentPayloadBytes}B · 文件 {m.fileBytes}B
                </div>
              </button>
              <div className="library-actions">
                <button
                  className="btn btn-mini"
                  title="下载原始 .caw1 二进制"
                  onClick={async () => {
                    const rec = await idbStore.loadCaw1Asset(m.id);
                    if (rec) downloadCaw1(`${slugify(m.name)}`, rec.bytes);
                  }}
                >
                  <IconDownload width={13} height={13} />
                </button>
                <button className="btn btn-mini btn-danger-icon" title="删除" onClick={() => void remove(m.id, m.name)}>
                  <IconTrash width={14} height={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {reader && record && (
        <div className="caw-detail">
          <div className="caw-detail-head">
            <strong title={record.name}>{record.name}</strong>
            {stale === true && <span className="badge badge-die" title="源运行的笔划/规则/边界已变化，收藏时的预览相对当前源图已过期">预览已过期</span>}
            {stale === false && <span className="badge badge-survive"><IconCheck width={11} height={11} /> 与源图一致</span>}
          </div>
          <p className="muted small caw-reason">{record.choiceReason}</p>

          <div className="caw-thumb-row">
            <Caw1Thumb reader={reader} size={24} />
            <div className="caw-rule-preview">
              <div className="small muted">规则预览（包内 B/S 掩码与边界）</div>
              <div className="mono strong caw-rule-code">{record.ruleCode}</div>
              <div className="small muted">{record.boundary === 'torus' ? '环面边界（模宽/模高）' : '固定边界（域外恒 0）'} · 段数 {record.segmentCount ?? '—'}</div>
            </div>
          </div>

          <div className="caw-query-block">
            <div className="small strong">矩形窗口查询（直接读所选编码，越界拒绝）</div>
            <div className="caw-win-inputs">
              {(['x0', 'y0', 'x1', 'y1'] as const).map((k) => (
                <label key={k} className="small muted">{k}
                  <input className="input mono" type="number" value={winInput[k]} onChange={(e) => setWinInput((p) => ({ ...p, [k]: e.target.value }))} />
                </label>
              ))}
              <button className="btn btn-mini btn-primary" onClick={runQuery}>查窗口</button>
            </div>
            {winError && <div className="caw-win-error small">越界/非法：{winError}</div>}
            {win && (
              <div className="caw-win-result">
                <div
                  className="caw-thumb caw-thumb-window"
                  style={{ gridTemplateColumns: `repeat(${win.width}, 1fr)` }}
                >
                  {Array.from(win.grid, (v, i) => (
                    <span key={i} className={v ? 'caw-thumb-live' : 'caw-thumb-dead'} />
                  ))}
                </div>
                <div className="small muted mono">
                  {win.width}×{win.height}={win.stats.cellsReturned} 格 · 读载荷 {win.stats.payloadBytesRead}B · 比较 {win.stats.comparisons} 次
                  {win.stats.descriptorAccesses > 0 && ` · 检视描述符 ${win.stats.descriptorAccesses}`}
                </div>
              </div>
            )}
          </div>

          <div className="caw-stamp-block">
            <div className="small strong">盖章采用为当前实验新初态</div>
            <div className="caw-win-inputs">
              <label className="small muted">原点 x
                <input className="input mono" type="number" value={origin.x} onChange={(e) => setOrigin((p) => ({ ...p, x: e.target.value }))} />
              </label>
              <label className="small muted">原点 y
                <input className="input mono" type="number" value={origin.y} onChange={(e) => setOrigin((p) => ({ ...p, y: e.target.value }))} />
              </label>
              <button className="btn btn-mini btn-primary" onClick={stamp}>
                <IconUpload width={13} height={13} /> 盖章
              </button>
            </div>
            <p className="muted small">
              固定域：越界活格在裁切前弹出将丢格数并需确认；环面：按模坐标合并重复活格、0 丢格。
              当前实验 {wb.activeRun.config.width}×{wb.activeRun.config.height} · {wb.activeRun.config.boundary === 'torus' ? '环面' : '固定0'}，盖章不改变其边界与规则。
            </p>
          </div>
        </div>
      )}

      <div className="caw-evidence-block">
        <div className="library-head">
          <IconFlask width={15} height={15} />
          <span>编码证据（可复算示例）</span>
        </div>
        <button className="btn btn-block" disabled={evidenceBusy} onClick={() => void runEvidence()}>
          {evidenceBusy ? `运行中 ${evidenceProgress}` : '运行四图样编码证据（真实字节/校验/查询访问/独立解码）'}
        </button>
        {evidence && (
          <div className="caw-evidence-table">
            {evidence.scenarios.map((s) => (
              <div key={s.id} className="caw-ev-row">
                <div className="small strong">{s.name}</div>
                <div className="small mono muted">
                  位包 {s.bit.fileBytes}B（载荷 {s.bit.payloadBytes}） · 段表 {s.segment.fileBytes}B（载荷 {s.segment.payloadBytes}） · 自适应→标记{s.adaptive.marker}
                </div>
                <div className="small mono muted">
                  单格 n={s.singleCell.bit.samples}：位包 {s.singleCell.bit.totalPayloadBytesRead}B / 段表 {s.singleCell.segment.totalPayloadBytesRead}B、{s.singleCell.segment.totalComparisons} 比较
                  ；索引常驻 {s.indexBuild.residentBytes}B
                </div>
                <div className="small mono muted">
                  窗口 n={s.windowBatch.samples}：位包 {s.windowBatch.bit.totalPayloadBytesRead}B / 段表 {s.windowBatch.segment.totalPayloadBytesRead}B · 还原对照 {s.restoreCellMatch ? '逐格一致 ✅' : '差异 ❌'}
                </div>
              </div>
            ))}
            <div className="small muted">非法夹具 {evidence.malformed.length} 个，全部拒绝 = {evidence.malformed.every((m) => m.rejected) ? '是 ✅' : '否 ❌'}</div>
          </div>
        )}
        <p className="muted small">
          参考查询器只缓存头与段计数、不缓存段描述符或整图位图；位包单格恒 1B，段表单格为 8B/描述符。
          若实现缓存描述或建索引，其构建读取与常驻空间在上面“索引常驻”中单独列示，不把 8B 参考硬套为下界。
        </p>
      </div>
    </div>
  );
}
