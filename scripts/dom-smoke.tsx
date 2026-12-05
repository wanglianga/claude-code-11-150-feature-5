/**
 * DOM 冒烟：真实挂载 <App/> 到 jsdom + React 18 createRoot，
 * 模拟播放/暂停/单步/回零、检视工具点格、B0 改规则分支、浏览器内验证套件、
 * IndexedDB 保存与 JSON 导出。任一断言失败以非零码退出。
 * 运行：node --import tsx scripts/dom-smoke.tsx
 */
import './dom-setup';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/App';
import { smokeErrors } from './dom-setup';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const results: Array<{ name: string; ok: boolean; detail: string }> = [];

function check(name: string, cond: unknown, detail = ''): asserts cond {
  results.push({ name, ok: !!cond, detail });
  if (!cond) throw new Error(`断言失败：${name} ${detail}`);
}

function buttonByText(substr: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(substr));
  if (!btn) throw new Error(`找不到文本含「${substr}」的按钮`);
  return btn;
}

function buttonByTitle(substr: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.title ?? '').includes(substr));
  if (!btn) throw new Error(`找不到 title 含「${substr}」的按钮`);
  return btn;
}

function click(btn: HTMLElement): void {
  act(() => {
    btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

function setInput(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('HTMLInputElement.value setter 不可用');
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

async function main(): Promise<number> {
  const container = document.getElementById('root')!;
  const root = createRoot(container);
  await act(async () => {
    root.render(<App />);
    await sleep(80);
  });

  // 1) 初始渲染
  const bodyText = document.body.textContent ?? '';
  check('顶栏标题渲染', bodyText.includes('元胞工作台'));
  check('六个右侧标签页', document.querySelectorAll('.tab-btn').length === 6, `实际 ${document.querySelectorAll('.tab-btn').length}`);
  check('规则代号初始 B3/S23', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B3/S23'), document.querySelector('.rule-code-display')?.textContent);
  check('Canvas 元素已挂载', !!document.querySelector('canvas.pixel-canvas'));
  check('版本向量芯片', bodyText.includes('初态 v') && bodyText.includes('epoch'));
  check('默认运行分支列表 1 项', document.querySelectorAll('.run-item').length === 1, `实际 ${document.querySelectorAll('.run-item').length}`);

  // 2) 播放 → 暂停 → 游标推进且暂停后不偷跑
  click(buttonByTitle('播放（空格）'));
  await act(async () => { await sleep(320); });
  click(buttonByTitle('暂停（空格）'));
  const labelAfterPlay = document.querySelector('.scrubber-label')?.textContent ?? '';
  const m1 = /第\s*(\d+)\s*\/\s*(\d+)/.exec(labelAfterPlay);
  check('播放后游标前进', !!m1 && Number(m1[1]) >= 2, labelAfterPlay);
  const cursorAtPause = Number(m1![1]);
  await act(async () => { await sleep(180); });
  const labelAfterWait = document.querySelector('.scrubber-label')?.textContent ?? '';
  const m2 = /第\s*(\d+)\s*\//.exec(labelAfterWait);
  check('暂停后等待不偷跑', Number(m2?.[1]) === cursorAtPause, `pause=${cursorAtPause} wait=${m2?.[1]}`);

  // 3) 单步恰好 +1
  click(buttonByTitle('逐代前进一代'));
  const m3 = /第\s*(\d+)\s*\//.exec(document.querySelector('.scrubber-label')?.textContent ?? '');
  check('单步后游标 +1', Number(m3?.[1]) === cursorAtPause + 1, `expected ${cursorAtPause + 1}, got ${m3?.[1]}`);

  // 4) 回到初态
  click(buttonByTitle('回到初态'));
  const m4 = /第\s*(\d+)\s*\//.exec(document.querySelector('.scrubber-label')?.textContent ?? '');
  check('回到初态 cursor=0', Number(m4?.[1]) === 0, m4?.[0]);

  // 5) 检视工具点格 → 初态判定来源
  click(buttonByTitle('点格看判定来源'));
  const canvas = document.querySelector('canvas.pixel-canvas') as HTMLCanvasElement;
  const pointerOpts = { bubbles: true, cancelable: true, clientX: 32, clientY: 32, button: 0, pointerId: 1, pointerType: 'mouse' };
  await act(async () => {
    canvas.dispatchEvent(new window.MouseEvent('pointerdown', pointerOpts as MouseEventInit));
    canvas.dispatchEvent(new window.MouseEvent('pointerup', pointerOpts as MouseEventInit));
    await sleep(30);
  });
  check('检视面板出现坐标', (document.querySelector('.inspector')?.textContent ?? '').includes('格 (32, 32)'));
  check('初态解释', (document.querySelector('.decision-explanation')?.textContent ?? '').includes('初态'));

  // 再步进一代后点同一格 → 前代邻居判定
  click(buttonByTitle('逐代前进一代'));
  await act(async () => { await sleep(30); });
  const expl = document.querySelector('.decision-explanation')?.textContent ?? '';
  check('非初态判定含活邻居数', expl.includes('活邻居数='), expl.slice(0, 120));
  check('3×3 邻域图渲染 9 格', document.querySelectorAll('.neighbor-cell').length === 9);

  // 6) 点击 B0 计数 → 立即建立新规则运行
  const bRow = document.querySelectorAll('.count-toggle-row')[0];
  const bButtons = bRow.querySelectorAll('.count-btn');
  act(() => { bButtons[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await act(async () => { await sleep(60); });
  check('B0 切换后代号 B03/S23', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B03/S23'), document.querySelector('.rule-code-display')?.textContent);
  check('改规则产生新运行（列表 2 项）', document.querySelectorAll('.run-item').length === 2, `实际 ${document.querySelectorAll('.run-item').length}`);

  // 7) 浏览器内运行完整验证套件
  click(buttonByText('验证核查'));
  await act(async () => { await sleep(60); });
  click(buttonByText('运行全部核心核查'));
  let checkItems = 0;
  let failItems = 0;
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    checkItems = document.querySelectorAll('.check-item').length;
    failItems = document.querySelectorAll('.check-fail').length;
    if (checkItems >= 20) break;
  }
  check('验证面板渲染 20 项核查', checkItems === 20, `items=${checkItems}`);
  check('浏览器内核查全部通过', failItems === 0, `fail=${failItems}; ${[...document.querySelectorAll('.check-fail .check-name')].map((e) => e.textContent).join('; ')}`);

  // 8) 保存到 IndexedDB → 实验库出现记录
  click(buttonByText('保存工程'));
  await act(async () => { await sleep(700); });
  click(buttonByText('实验库'));
  await act(async () => { await sleep(400); });
  check('IndexedDB 实验库出现 1 条记录', document.querySelectorAll('.library-item').length >= 1, `items=${document.querySelectorAll('.library-item').length}`);
  check('库记录含规则代号', (document.querySelector('.library-meta')?.textContent ?? '').includes('B03/S23'));

  // 9) 导出 JSON → toast 成功
  click(buttonByText('导出 JSON'));
  await act(async () => { await sleep(100); });
  const toastText = document.body.textContent ?? '';
  check('导出 JSON 成功提示', toastText.includes('已导出 JSON'));

  // 9b) CAW1 图样库：收藏 → 列表/预览 → 窗口查询 → 越界拒绝 → 盖章采用 → 编码证据 → 删除
  const origConfirm = window.confirm;
  window.confirm = () => true; // 本块内确认框一律同意（取消路径由核心核查 caw1-idb/stamp 覆盖）
  try {
    click(buttonByText('CAW1 图样库'));
    await act(async () => { await sleep(120); });
    check('CAW1 面板渲染收藏按钮', !!buttonByText('收藏当前初态'));
    const runsBefore = document.querySelectorAll('.run-item').length;
    click(buttonByText('收藏当前初态'));
    await act(async () => { await sleep(300); });
    const cawItems = document.querySelectorAll('.caw-item');
    check('CAW1 资产出现在列表', cawItems.length >= 1, `items=${cawItems.length}`);
    check('资产行展示双编码字节', (cawItems[0]?.textContent ?? '').includes('位包') && (cawItems[0]?.textContent ?? '').includes('段表'));

    // 打开详情 → 迷你预览与规则预览
    const openBtn = document.querySelector('.caw-item-main') as HTMLButtonElement;
    click(openBtn);
    await act(async () => { await sleep(200); });
    check('列表预览直接由编码窗口渲染', document.querySelectorAll('.caw-thumb span').length > 0);
    check('规则预览展示代号', (document.querySelector('.caw-rule-code')?.textContent ?? '').includes('B'));

    // 合法矩形窗口
    const numInputs = [...document.querySelectorAll('.caw-query-block input')] as HTMLInputElement[];
    check('窗口四个坐标输入框', numInputs.length === 4);
    setInput(numInputs[0], '0'); setInput(numInputs[1], '0'); setInput(numInputs[2], '7'); setInput(numInputs[3], '7');
    click(buttonByText('查窗口'));
    await act(async () => { await sleep(100); });
    check('窗口查询返回 64 格与访问统计', (document.querySelector('.caw-win-result')?.textContent ?? '').includes('64 格') && (document.querySelector('.caw-win-result')?.textContent ?? '').includes('读载荷'));

    // 越界窗口必须明确拒绝
    setInput(numInputs[2], '9999');
    click(buttonByText('查窗口'));
    await act(async () => { await sleep(100); });
    check('越界窗口被明确拒绝', (document.querySelector('.caw-win-error')?.textContent ?? '').includes('越界'));

    // 盖章采用（滑翔机在 64×64 域内，无丢格），产生新初态分支
    const stampInputs = [...document.querySelectorAll('.caw-stamp-block input')] as HTMLInputElement[];
    setInput(stampInputs[0], '0'); setInput(stampInputs[1], '0');
    click(buttonByText('盖章'));
    await act(async () => { await sleep(200); });
    check('盖章产生新运行分支', document.querySelectorAll('.run-item').length === runsBefore + 1);
    check('盖章成功提示', (document.body.textContent ?? '').includes('盖章完成'));

    // 编码证据：四场景 + 非法夹具
    click([...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('运行四图样编码证据'))!);
    let evRows = 0;
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      evRows = document.querySelectorAll('.caw-ev-row').length;
      if (evRows >= 4) break;
    }
    check('编码证据渲染 4 个图样场景', evRows === 4, `rows=${evRows}`);
    check('证据非法夹具全部拒绝', (document.querySelector('.caw-evidence-block')?.textContent ?? '').includes('全部拒绝 = 是'));

    // 删除资产
    const delBtn = document.querySelector('.caw-item .btn-danger-icon') as HTMLButtonElement;
    click(delBtn);
    await act(async () => { await sleep(200); });
    check('删除后 CAW1 列表清空', document.querySelectorAll('.caw-item').length === 0);
  } finally {
    window.confirm = origConfirm;
  }

  // 10) 撤销分支：CAW1 盖章多产生了一层分支，连撤两次回到 B3/S23 祖父运行
  click(buttonByText('撤销编辑'));
  await act(async () => { await sleep(60); });
  check('第一次撤销回到盖章父运行（B03/S23）', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B03/S23'), document.querySelector('.rule-code-display')?.textContent);
  click(buttonByText('撤销编辑'));
  await act(async () => { await sleep(60); });
  check('第二次撤销回到 B3/S23 祖父运行', (document.querySelector('.rule-code-display')?.textContent ?? '').includes('B3/S23'), document.querySelector('.rule-code-display')?.textContent);

  // 控制台不应有 React 渲染崩溃类错误（允许 act/Not implemented 噪声）。
  const fatal = smokeErrors.filter((e) => /React will try to recreate|Uncaught|Cannot read|is not a function|TypeError|Error:/.test(e) && !e.includes('Not implemented'));
  check('无致命控制台错误', fatal.length === 0, fatal.slice(0, 3).join(' || '));

  await act(async () => { root.unmount(); });

  console.log('\n===== DOM 冒烟结果 =====');
  for (const r of results) console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (smokeErrors.length) {
    console.log('--- console.error 记录（前 8 条）---');
    smokeErrors.slice(0, 8).forEach((e) => console.log('  •', e.slice(0, 300).replace(/\n/g, ' ')));
  }
  return failed.length === 0 ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('DOM 冒烟脚本异常:', err);
  process.exit(1);
});
