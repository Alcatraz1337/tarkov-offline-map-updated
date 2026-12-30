'use strict';

/**
 * Wiki 地图像素坐标 -> 世界坐标的拟合，以及补进任务表的位置是否可用。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { fitMap, apply } = require('../tools/lib/map-fit');

const DATA = path.join(__dirname, '..', 'data');
const quests = require(path.join(DATA, 'quests-dump.json'));
const maps = new Map(require(path.join(DATA, 'maps-dump.json')).maps.map((m) => [m.detail.id, m.detail]));

/** 已知变换（镜像 + 旋转 + 缩放）生成的对应点 */
function synthetic(n, wrong) {
  const M = { X: [-0.48, 0.13, 223], Z: [0.13, 0.48, -326] };
  const pairs = [];
  for (let i = 0; i < n; i++) {
    const p = { src: `m${i}`, px: (i * 397) % 1200, py: (i * 211) % 1000 };
    pairs.push({ ...p, ...apply(M, p) });
    for (let k = 0; k < wrong; k++) pairs.push({ ...p, x: (i * 71 + k * 133) % 500, z: (i * 37 + k * 219) % 500 });
  }
  return { M, pairs };
}

test('拟合：混入两倍错配仍能还原镜像+旋转的变换', () => {
  const { M, pairs } = synthetic(24, 2);
  const fit = fitMap(pairs, 4);
  assert.strictEqual(fit.inliers.length, 24);
  assert.ok(fit.median < 0.01, `中位误差 ${fit.median}`);
  const probe = { px: 640, py: 480 };
  const a = apply(M, probe), b = apply(fit.M, probe);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.1);
});

test('拟合：对应点不足时返回 null，而不是硬算', () => {
  assert.strictEqual(fitMap(synthetic(2, 0).pairs, 4), null);
});

test('补录任务：精度达标、点位落在底图上、信息齐全', () => {
  for (const [id, f] of Object.entries(quests.wiki.fit)) {
    assert.ok(f.medianError <= 5, `${maps.get(id).name} 拟合误差 ${f.medianError}m`);
  }
  let total = 0, inside = 0;
  for (const t of quests.tasks) for (const o of t.objectives) for (const s of o.spots) {
    if (s.source !== 'eftarkov') continue;
    total++;
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.z), `${t.name} 坐标非法`);
    const [[x1, z1], [x2, z2]] = maps.get(s.map).bounds;
    if (s.x >= Math.min(x1, x2) && s.x <= Math.max(x1, x2) && s.z >= Math.min(z1, z2) && s.z <= Math.max(z1, z2)) inside++;
  }
  assert.ok(total > 200, `补进来的点位太少: ${total}`);
  assert.ok(inside / total >= 0.98, `只有 ${inside}/${total} 落在底图范围内`);
  assert.strictEqual(new Set(quests.tasks.map((t) => t.id)).size, quests.tasks.length, '任务 id 重复');
});

test('新图「末路」：有底图，且有任务位置', () => {
  const eol = [...maps.values()].find((d) => d.key === 'endofline');
  assert.ok(eol && eol.svgPath);
  const tasks = quests.tasks.filter((t) => t.objectives.some((o) => o.spots.some((s) => s.map === eol.id)));
  assert.ok(tasks.length >= 10, `末路只有 ${tasks.length} 个任务有位置`);
});
