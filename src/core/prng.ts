import type { PrngSpec } from './types';

/**
 * mulberry32 —— 明确、可复现的 32 位伪随机数生成器。
 * 参考：https://github.com/cprosche/mulberry32 （公共领域实现）。
 * 同一 seed 必定产生同一序列；不使用 Math.random / Date.now 参与初态生成，
 * 保证“固定种子半活初态”在任意机器、任意刷新后逐格一致。
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 默认基准种子：题目要求的“固定种子半活初态”使用它（2026-12-04）。 */
export const BENCH_SEED = 20261204;
export const DEFAULT_DENSITY = 0.5;

export interface RandomGridResult {
  grid: Uint8Array;
  prng: PrngSpec;
}

/**
 * 用 mulberry32(seed) 按行优先顺序为每个格抽取一个 [0,1) 数，
 * rnd < density 则置活。生成过程显式记录方法/种子/密度/抽取次数，
 * 随实验 JSON 一起持久化，重载后可完全复现同一初态。
 */
export function generateRandomGrid(
  width: number,
  height: number,
  seed: number,
  density: number = DEFAULT_DENSITY,
): RandomGridResult {
  if (width < 4 || height < 4 || width > 512 || height > 512) {
    throw new Error(`网格尺寸必须在 4..512 之间，收到 ${width}x${height}`);
  }
  const d = Math.min(1, Math.max(0, density));
  const rnd = mulberry32(seed >>> 0);
  const grid = new Uint8Array(width * height);
  for (let i = 0; i < grid.length; i++) {
    grid[i] = rnd() < d ? 1 : 0;
  }
  return {
    grid,
    prng: {
      method: 'mulberry32',
      seed: seed >>> 0,
      density: d,
      draws: width * height,
    },
  };
}

/** 生成一个新的随机种子（仅用于“换一个种子”按钮；种子本身不必可复现约定之外的东西）。 */
export function randomSeed(): number {
  return (Math.floor(Math.random() * 0xffffffff) >>> 0) || 1;
}
