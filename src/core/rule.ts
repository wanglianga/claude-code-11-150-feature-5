import type { Rule } from './types';

/** 把 0..8 的计数数组规范化为去重、升序的集合。 */
export function normalizeCounts(values: Iterable<number>): number[] {
  const set = new Set<number>();
  for (const v of values) {
    if (Number.isInteger(v) && v >= 0 && v <= 8) set.add(v);
  }
  return [...set].sort((a, b) => a - b);
}

export function ruleCode(rule: Rule): string {
  const b = rule.birth.length ? rule.birth.join('') : '';
  const s = rule.survival.length ? rule.survival.join('') : '';
  return `B${b || '∅'}/S${s || '∅'}`;
}

/** 紧凑代号（用于文件名/标签），空集记为 0? 不——保留 ∅ 语义但 ASCII 版用 `-`。 */
export function ruleCodeAscii(rule: Rule): string {
  const b = rule.birth.length ? rule.birth.join('') : 'none';
  const s = rule.survival.length ? rule.survival.join('') : 'none';
  return `B${b}-S${s}`;
}

export function isValidRule(rule: Rule): boolean {
  return (
    Array.isArray(rule.birth) &&
    Array.isArray(rule.survival) &&
    rule.birth.every((n) => Number.isInteger(n) && n >= 0 && n <= 8) &&
    rule.survival.every((n) => Number.isInteger(n) && n >= 0 && n <= 8)
  );
}

/** 常见规则预设。 */
export interface RulePreset {
  id: string;
  name: string;
  rule: Rule;
  note: string;
}

export const RULE_PRESETS: RulePreset[] = [
  {
    id: 'conway',
    name: 'Conway 生命游戏',
    rule: { birth: [3], survival: [2, 3] },
    note: 'B3/S23：闪烁子两代恢复、滑翔机四代平移 (1,1) 的标准规则。',
  },
  {
    id: 'highlife',
    name: 'HighLife',
    rule: { birth: [3, 6], survival: [2, 3] },
    note: 'B36/S23：比 Conway 多一个出生计数 6，存在复制图样。',
  },
  {
    id: 'seeds',
    name: 'Seeds 种子',
    rule: { birth: [2], survival: [] },
    note: 'B2/S∅：每代所有活格都死亡，图案快速爆裂。',
  },
  {
    id: 'b0-empty',
    name: 'B0/S∅ 自发生',
    rule: { birth: [0], survival: [] },
    note: '空背景中每个死格活邻居数为 0 → 第一代全域出生；专门验证 B0 完整覆盖。',
  },
  {
    id: 'daynight',
    name: 'Day & Night',
    rule: { birth: [3, 6, 7, 8], survival: [3, 4, 6, 7, 8] },
    note: 'B3678/S34678：活/死对称的高密度规则。',
  },
  {
    id: 'maze',
    name: 'Maze 迷宫',
    rule: { birth: [3], survival: [1, 2, 3, 4, 5] },
    note: 'B3/S12345：生长出迷宫状结构。',
  },
];

/** 边界模式的中文标签。 */
export const BOUNDARY_LABELS = {
  fixed0: '固定边界（域外恒为 0）',
  torus: '环面边界（模宽 / 模高）',
} as const;
