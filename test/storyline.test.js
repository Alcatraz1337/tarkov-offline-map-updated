'use strict';

/**
 * 主线剧情：10 章写进任务表后，要和支线任务走同一条路（勾选 -> 地图/雷达画点 -> 任务卡攻略）。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const quests = require(path.join(DATA, 'quests-dump.json'));
const { guides } = require(path.join(DATA, 'task-guides.json'));
const maps = new Map(require(path.join(DATA, 'maps-dump.json')).maps.map((m) => [m.detail.id, m.detail]));
const chapters = quests.tasks.filter((t) => t.storyline);
const points = (t) => t.objectives.flatMap((o) => [...o.zones, ...o.spots]);

test('主线剧情：10 章齐全，每一章都有位置', () => {
  assert.deepStrictEqual(chapters.map((t) => t.name),
    ['塔科夫之旅', '陨落星辰', '无名者', '神秘蓝焰', '他们已经来了', '意外证人', '探秘“迷宫”', 'Batya', 'Boreas', '门票']);
  assert.deepStrictEqual(chapters.map((t) => t.order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const t of chapters) {
    assert.ok(points(t).length > 0, `${t.name} 没有位置`);
    for (const p of points(t)) assert.ok(t.maps.includes(p.map), `${t.name} 的地图列表漏了 ${p.map}`);
    assert.strictEqual(new Set(t.objectives.map((o) => o.id)).size, t.objectives.length, `${t.name} 目标 id 重复`);
  }
});

test('主线剧情：位置都落在各自地图的范围内', () => {
  for (const t of chapters) for (const p of points(t)) {
    const [[x1, z1], [x2, z2]] = maps.get(p.map).bounds;
    assert.ok(p.x >= Math.min(x1, x2) && p.x <= Math.max(x1, x2) && p.z >= Math.min(z1, z2) && p.z <= Math.max(z1, z2),
      `${t.name} @ ${maps.get(p.map).name}: ${p.x}, ${p.z}`);
  }
});

test('《门票》：四个结局的专属目标都收进来了，并标明属于哪条分支', () => {
  const ticket = chapters.find((t) => t.name === '门票');
  const only = ticket.objectives.filter((o) => o.text.includes('（仅：'));
  for (const ending of ['救星', '幸存者', '陨落之人', '旧债沉疴']) {
    assert.ok(only.some((o) => o.text.includes(ending)), `缺少结局专属目标: ${ending}`);
  }
  assert.ok(only.some((o) => o.spots.length), '分支专属目标应带位置');
});

test('筛选与分组：选中海关能看到剧情，剧情组排在最前且按章节顺序', async () => {
  const { filterTasks, groupTasks } = await import('../renderer/common/quest-filter.js');
  const traders = new Map(quests.traders.map((t) => [t.id, t]));
  const customs = filterTasks(quests.tasks, traders, { mapId: '56f40101d2720b2a4d8b45d6' });
  assert.ok(customs.some((t) => t.storyline));
  const [first] = groupTasks(quests.tasks, traders);
  assert.strictEqual(first.trader.name, '主线剧情');
  assert.deepStrictEqual(first.stages.map((s) => s.label), ['章节']);
  assert.deepStrictEqual(first.stages[0].tasks.map((t) => t.order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('主线剧情：攻略与截图都已内置', () => {
  for (const t of chapters) {
    const g = guides[t.id];
    assert.ok(g && g.guideHtml && g.description, `${t.name} 缺攻略`);
    assert.strictEqual(g.wikiUrl, `https://www.eftarkov.com/storyline/${t.id}`);
    for (const [, n] of g.guideHtml.matchAll(/data-shot="([^"]+)"/g)) {
      assert.ok(fs.existsSync(path.join(DATA, 'task-shots', `${n}.webp`)), `${t.name} 缺截图 ${n}`);
    }
  }
});
