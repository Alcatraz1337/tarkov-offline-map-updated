'use strict';

/** 楼层判定：地名只在自己那层出现，其它楼层的标记淡化（用户反馈：在 2 层看到 1 层的地名） */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const mapsData = require('../src/maps-data');

const DATA = path.join(__dirname, '..', 'data');
const { maps } = mapsData.load(path.join(DATA, 'maps-dump.json'), { dataRoot: DATA });
const detailOf = (n) => maps.find((m) => m.name === n).detail;
const lib = () => import('../renderer/common/floors.js');

async function labelsOn(name, floor) {
  const { floorsOf } = await lib();
  const d = detailOf(name);
  const { floors, base } = d.basemap;
  return d.labels.filter((l) => floorsOf(floors, base, { x: l.position[0], z: l.position[1], bottom: l.bottom, top: l.top, floor: l.floor }).has(floor)).map((l) => l.text);
}

test('实验室：每层只有自己的地名', async () => {
  const [b1, f1, f2] = [await labelsOn('实验室', '-1'), await labelsOn('实验室', '1'), await labelsOn('实验室', '2')];
  assert.ok(f1.includes('蓝卡') && f1.includes('停车场') && !f1.includes('黄卡'));
  assert.ok(f2.includes('黄卡') && f2.includes('餐厅') && !f2.includes('蓝卡') && !f2.includes('停车场'));
  assert.ok(b1.includes('配电室') && !b1.includes('蓝卡') && !b1.includes('黄卡'));
});

test('立交桥：2 层与 3 层的店名不混在一起', async () => {
  const [f1, f2, f3] = [await labelsOn('立交桥', '1'), await labelsOn('立交桥', '2'), await labelsOn('立交桥', '3')];
  assert.ok(f1.includes('发电站') && !f1.includes('Kiba'));
  assert.ok(f2.includes('Kiba') && !f2.includes('Arena') && !f2.includes('发电站'));
  assert.ok(f3.includes('Arena') && !f3.includes('Kiba'));
});

test('跨层的地名在每一层都有；没写高度的只在默认层', async () => {
  for (const f of ['1', '2', '3']) assert.ok((await labelsOn('工厂', f)).includes('办公楼'), `办公楼 ${f}`);
  assert.ok(!(await labelsOn('工厂', '-1')).includes('办公楼'));
  assert.ok((await labelsOn('海关', '1')).includes('宿舍') && !(await labelsOn('海关', '2')).includes('宿舍'));
});

test('写明楼层的点：有高度范围的只算那层，没有的（森林地下）默认层也算', async () => {
  const { floorsOf } = await lib();
  const at = (name, p) => { const { floors, base } = detailOf(name).basemap; return [...floorsOf(floors, base, p)]; };
  assert.deepStrictEqual(at('实验室', { x: 0, z: 0, floor: '-1' }), ['-1']);
  assert.deepStrictEqual(at('实验室', { x: 0, z: 0, floor: '地下1层' }), ['-1']);
  assert.deepStrictEqual(at('森林', { x: 0, z: 0, floor: '-1' }), ['-1', '1']);
});

test('Ctrl+滚轮换层：一次一层，到顶到底停住', async () => {
  const { stepFloor } = await lib();
  const floors = [{ key: '-1' }, { key: '1' }, { key: '2' }];
  assert.strictEqual(stepFloor(floors, '1', 1), '2');
  assert.strictEqual(stepFloor(floors, '1', -1), '-1');
  assert.strictEqual(stepFloor(floors, '2', 1), '2');
  assert.strictEqual(stepFloor(floors, '-1', -1), '-1');
  assert.strictEqual(stepFloor(floors, '没有这层', 1), '没有这层');
});

test('每张图的楼层都是从下到上排的（换层方向靠这个顺序）', () => {
  for (const m of maps) {
    const keys = ((m.detail.basemap && m.detail.basemap.floors) || []).map((f) => Number(f.key));
    assert.deepStrictEqual(keys, [...keys].sort((a, b) => a - b), m.name);
  }
});
