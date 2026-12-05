import type { SVGProps } from 'react';

/** 极简线性图标集（stroke=currentColor），避免引入额外依赖。 */
type P = SVGProps<SVGSVGElement>;
const base = (p: P) => ({
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  ...p,
});

export const IconCursor = (p: P) => (
  <svg {...base(p)}><path d="M4 3l7 17 2.5-7L20 10.5 4 3z" /></svg>
);
export const IconBrush = (p: P) => (
  <svg {...base(p)}><path d="M15.5 3.5a2.12 2.12 0 013 3L9 16l-4 1 1-4L15.5 3.5z" /><path d="M7 17c-1.5 1-2 3-2 4 1 0 3-.5 4-2" /></svg>
);
export const IconEraser = (p: P) => (
  <svg {...base(p)}><path d="M16 3l5 5-9 9H7l-4-4 9-10z" /><path d="M9 9l6 6" /><path d="M11 21h10" /></svg>
);
export const IconRect = (p: P) => (
  <svg {...base(p)}><rect x="4" y="4" width="16" height="16" rx="1" strokeDasharray="3 3" /></svg>
);
export const IconPlay = (p: P) => (
  <svg {...base(p)}><path d="M7 4.5v15l13-7.5-13-7.5z" fill="currentColor" stroke="none" /></svg>
);
export const IconPause = (p: P) => (
  <svg {...base(p)}><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /></svg>
);
export const IconStep = (p: P) => (
  <svg {...base(p)}><path d="M6 4.5v15l10-7.5-10-7.5z" fill="currentColor" stroke="none" /><path d="M18 4v16" /></svg>
);
export const IconBack = (p: P) => (
  <svg {...base(p)}><path d="M18 4.5v15L8 12l10-7.5z" fill="currentColor" stroke="none" /><path d="M6 4v16" /></svg>
);
export const IconFirst = (p: P) => (
  <svg {...base(p)}><path d="M19 5v14L9 12l10-7z" fill="currentColor" stroke="none" /><path d="M5 5v14" /></svg>
);
export const IconLast = (p: P) => (
  <svg {...base(p)}><path d="M5 5v14l10-7L5 5z" fill="currentColor" stroke="none" /><path d="M19 5v14" /></svg>
);
export const IconUndo = (p: P) => (
  <svg {...base(p)}><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 010 12h-3" /></svg>
);
export const IconSave = (p: P) => (
  <svg {...base(p)}><path d="M5 3h11l3 3v15H5V3z" /><path d="M8 3v5h7V3" /><rect x="8" y="13" width="8" height="7" /></svg>
);
export const IconDownload = (p: P) => (
  <svg {...base(p)}><path d="M12 3v12" /><path d="M7 11l5 5 5-5" /><path d="M4 21h16" /></svg>
);
export const IconUpload = (p: P) => (
  <svg {...base(p)}><path d="M12 15V3" /><path d="M7 7l5-5 5 5" /><path d="M4 21h16" /></svg>
);
export const IconTrash = (p: P) => (
  <svg {...base(p)}><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></svg>
);
export const IconCheck = (p: P) => (
  <svg {...base(p)}><path d="M4 12.5l5 5L20 6.5" /></svg>
);
export const IconCross = (p: P) => (
  <svg {...base(p)}><path d="M6 6l12 12M18 6L6 18" /></svg>
);
export const IconFlask = (p: P) => (
  <svg {...base(p)}><path d="M9 3h6" /><path d="M10 3v6L4.5 19a1.5 1.5 0 001.3 2.2h12.4a1.5 1.5 0 001.3-2.2L14 9V3" /><path d="M7.5 15h9" /></svg>
);
export const IconChart = (p: P) => (
  <svg {...base(p)}><path d="M4 20V4" /><path d="M4 20h16" /><path d="M8 16v-5" /><path d="M12 16V8" /><path d="M16 16v-8" /></svg>
);
export const IconDb = (p: P) => (
  <svg {...base(p)}><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></svg>
);
export const IconSearch = (p: P) => (
  <svg {...base(p)}><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
);
export const IconDice = (p: P) => (
  <svg {...base(p)}><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" /><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" /><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" /><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor" /></svg>
);
export const IconGrid = (p: P) => (
  <svg {...base(p)}><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /></svg>
);
export const IconBolt = (p: P) => (
  <svg {...base(p)}><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" /></svg>
);
