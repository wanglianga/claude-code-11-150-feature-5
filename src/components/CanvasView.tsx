import { useEffect, useReducer, useRef, useState } from 'react';
import type { Workbench, DrawStats } from '../core/workbench';
import { resolveNeighbor } from '../core/engine';
import { paintBrush, paintLine, paintRect, clampInt } from '../core/edit';
import type { CellGrid } from '../core/types';
import { paintGridToContext, paintOverlays } from '../render/canvasRender';
import type { Tool } from '../ui/types';

interface Cell {
  x: number;
  y: number;
}

interface DragState {
  mode: Tool | 'inspect';
  start: Cell;
  last: Cell;
  moved: boolean;
  painted: number;
  value?: 0 | 1;
}

interface ViewSize {
  cssW: number;
  cssH: number;
  cell: number;
}

interface CanvasViewProps {
  wb: Workbench;
  tool: Tool;
  brushSize: number;
  inspect: Cell | null;
  onInspect: (cell: Cell | null) => void;
  /** 任何画布按下都先暂停播放（编辑前先停播，避免新分支与播放竞争）。 */
  onInteractionStart: () => void;
}

/**
 * Canvas 像素视图 + 指针编辑层。
 * 显示网格始终来自 wb 当前显示代；拖拽中的笔画先画在草稿副本上，
 * 指针抬起时由 Workbench.commitEdit 一次性提交为新初态分支（整笔一个撤销点）。
 */
export function CanvasView({ wb, tool, brushSize, inspect, onInspect, onInteractionStart }: CanvasViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [view, setView] = useState<ViewSize>({ cssW: 512, cssH: 512, cell: 1 });
  const [hover, setHover] = useState<Cell | null>(null);
  const [, forceRedraw] = useReducer((x: number) => x + 1, 0);

  const dragRef = useRef<DragState | null>(null);
  const draftRef = useRef<CellGrid | null>(null);
  const rectRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const toolRef = useRef(tool);
  const brushRef = useRef(brushSize);
  toolRef.current = tool;
  brushRef.current = brushSize;

  const run = wb.activeRun;
  const W = run.config.width;
  const H = run.config.height;

  // 根据舞台尺寸计算 CSS 显示尺寸与 backing 整数倍率（ResizeObserver 覆盖刷新/侧栏变化）。
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const compute = () => {
      const cw = Math.max(64, stage.clientWidth - 16);
      const ch = Math.max(64, stage.clientHeight - 16);
      const scale = Math.min(cw / W, ch / H);
      const cssW = Math.max(1, Math.floor(W * scale));
      const cssH = Math.max(1, Math.floor(H * scale));
      const cell = Math.max(1, Math.min(24, Math.round(cssW / W)));
      setView((prev) =>
        prev.cssW === cssW && prev.cssH === cssH && prev.cell === cell ? prev : { cssW, cssH, cell },
      );
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [W, H]);

  // Escape 取消正在进行的笔画/矩形草稿。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragRef.current) {
        dragRef.current = null;
        draftRef.current = null;
        rectRef.current = null;
        forceRedraw();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 每次渲染后重绘（步进/分支/草稿/悬停/检视/视图变化都会触发）。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const targetW = W * view.cell;
    const targetH = H * view.cell;
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const shown = draftRef.current ?? wb.displayedGrid;
    const stats = paintGridToContext(ctx, shown, { width: W, height: H, cell: view.cell });

    const inspectNeighbors = inspect
      ? Array.from({ length: 8 }, (_, k) => {
          const offsets: ReadonlyArray<readonly [number, number]> = [
            [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
          ];
          const [dx, dy] = offsets[k];
          const r = resolveNeighbor(inspect.x, inspect.y, dx, dy, W, H, run.config.boundary);
          return { x: r.nx, y: r.ny, outside: r.outside };
        })
      : undefined;

    paintOverlays(ctx, W, H, view.cell, {
      hover,
      inspect,
      inspectNeighbors,
      rectPreview: rectRef.current,
      torus: run.config.boundary === 'torus',
    });

    const tele = wb.lastTelemetry;
    const drawStats: DrawStats = {
      pixelsWritten: stats.pixelsWritten,
      rgbaBytes: stats.rgbaBytes,
      changedCells: draftRef.current
        ? dragRef.current?.painted ?? 0
        : tele
          ? tele.births + tele.deaths
          : 0,
      renderMs: stats.renderMs,
      strokeChangedCells: dragRef.current?.painted,
      at: performance.now(),
    };
    wb.setDrawStats(drawStats);
  });

  const cellFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): Cell => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * W);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * H);
    return { x: clampInt(x, 0, W - 1), y: clampInt(y, 0, H - 1) };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return; // 右键不绘制（上下文菜单已屏蔽）
    const cell = cellFromEvent(e);
    const currentTool = toolRef.current;
    try {
      canvasRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* 某些环境下 capture 可能失败，不影响绘制 */
    }
    onInteractionStart();

    if (currentTool === 'inspect') {
      dragRef.current = { mode: 'inspect', start: cell, last: cell, moved: false, painted: 0 };
      return;
    }

    if (currentTool === 'rect') {
      dragRef.current = { mode: 'rect', start: cell, last: cell, moved: false, painted: 0 };
      rectRef.current = { x0: cell.x, y0: cell.y, x1: cell.x, y1: cell.y };
      forceRedraw();
      return;
    }

    const value: 0 | 1 = currentTool === 'eraser' ? 0 : 1;
    const draft = wb.displayedGrid.slice();
    draftRef.current = draft;
    const painted = paintBrush(draft, W, H, cell.x, cell.y, value, brushRef.current - 1);
    dragRef.current = { mode: currentTool, start: cell, last: cell, moved: false, painted, value };
    forceRedraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cell = cellFromEvent(e);
    setHover((prev) => (prev && prev.x === cell.x && prev.y === cell.y ? prev : cell));
    const d = dragRef.current;
    if (!d) return;

    if (d.mode === 'inspect') {
      if (cell.x !== d.start.x || cell.y !== d.start.y) d.moved = true;
      d.last = cell;
      return;
    }

    if (d.mode === 'rect') {
      d.last = cell;
      if (cell.x !== d.start.x || cell.y !== d.start.y) d.moved = true;
      rectRef.current = { x0: d.start.x, y0: d.start.y, x1: cell.x, y1: cell.y };
      forceRedraw();
      return;
    }

    // 画笔/橡皮：在上一指针格与当前格之间补 Bresenham 线段，快速拖动不断笔。
    d.moved = true;
    if (draftRef.current && d.value !== undefined) {
      d.painted += paintLine(
        draftRef.current,
        W,
        H,
        d.last.x,
        d.last.y,
        cell.x,
        cell.y,
        d.value,
        brushRef.current - 1,
      );
    }
    d.last = cell;
    forceRedraw();
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (!d) return;

    if (d.mode === 'inspect') {
      if (!d.moved) onInspect(d.start);
      return;
    }

    if (d.mode === 'rect') {
      const r = rectRef.current;
      rectRef.current = null;
      if (r) {
        const draft = wb.displayedGrid.slice();
        const painted = paintRect(draft, W, H, r.x0, r.y0, r.x1, r.y1, 1);
        if (painted > 0) {
          wb.commitEdit(draft, { kind: 'rect', label: `矩形填充 ${painted} 格` });
          return;
        }
      }
      forceRedraw();
      return;
    }

    const draft = draftRef.current;
    draftRef.current = null;
    if (draft && d.painted > 0) {
      wb.commitEdit(draft, {
        kind: 'stroke',
        label: `${d.value === 1 ? '画笔' : '橡皮'} ${d.painted} 格`,
      });
    } else {
      forceRedraw();
    }
  };

  const cancelDrag = () => {
    dragRef.current = null;
    draftRef.current = null;
    rectRef.current = null;
    forceRedraw();
  };

  const cursorStyle = tool === 'inspect' ? 'crosshair' : tool === 'rect' ? 'crosshair' : 'cell';

  return (
    <div ref={stageRef} className="canvas-stage">
      <canvas
        ref={canvasRef}
        className="pixel-canvas"
        style={{ width: view.cssW, height: view.cssH, cursor: cursorStyle, imageRendering: 'pixelated' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={cancelDrag}
        onPointerLeave={() => setHover(null)}
        onContextMenu={(e) => e.preventDefault()}
        aria-label={`元胞画布 ${W}x${H}，当前工具：${tool}`}
      />
      <div className="canvas-hint">
        {tool === 'inspect'
          ? '检视工具：点击任意格查看上一代邻居与判定来源'
          : tool === 'rect'
            ? '矩形填充：按住拖拽框选，松开提交为新初态分支（Esc 取消）'
            : tool === 'eraser'
              ? '橡皮擦：拖动擦除，整笔结束后提交（Esc 取消）'
              : '画笔：按住拖动整笔绘制，松开提交为新初态分支（Esc 取消）'}
      </div>
      {hover && (
        <div className="canvas-coords">
          ({hover.x}, {hover.y}) · {wb.displayedGrid[hover.y * W + hover.x] ? '活' : '死'}
        </div>
      )}
    </div>
  );
}
