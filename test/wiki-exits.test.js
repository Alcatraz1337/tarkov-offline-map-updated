'use strict';

/** 撤离点 / 转移点以中文 Wiki 为准（data/wiki-exits.json，见 tools/fetch-wiki-exits.js） */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const mapsData = require('../src/maps-data');
const { buildExits } = require('../tools/fetch-wiki-exits');

const DATA = path.join(__dirname, '..', 'data');
const { maps } = mapsData.load(path.join(DATA, 'maps-dump.json'), { dataRoot: DATA });
const byName = (n) => maps.find((m) => m.name === n).detail;

test('森林能转移到末路（地堡与山上两处），末路能回森林', () => {
  const eol = byName('森林').transits.filter((t) => t.description === '前往末路');
  assert.strictEqual(eol.length, 2);
  for (const t of eol) assert.strictEqual(t.map.id, byName('末路').id);
  assert.ok(byName('末路').transits.some((t) => t.description === '前往森林'));
});

test('每张图都有撤离点；阵营、坐标齐全，id 不重复，且落在底图里', () => {
  for (const { name, detail } of maps) {
    assert.ok(detail.extracts.length > 0, `${name} 没有撤离点`);
    const all = [...detail.extracts, ...detail.transits];
    assert.strictEqual(new Set(all.map((e) => e.id)).size, all.length, `${name} 有重复 id`);
    for (const e of detail.extracts) assert.ok(['pmc', 'scav', 'shared'].includes(e.faction), `${name}/${e.name} 阵营 ${e.faction}`);
    const { toGame: { X, Z }, width, height } = detail.basemap;
    const det = X[0] * Z[1] - X[1] * Z[0];
    for (const e of all) {
      assert.ok(Number.isFinite(e.position.y), `${name}/${e.name || e.description} 缺高度`);
      const dx = e.position.x - X[2], dz = e.position.z - Z[2];
      const px = (dx * Z[1] - dz * X[1]) / det, py = (dz * X[0] - dx * Z[0]) / det;
      assert.ok(px >= 0 && px <= width && py >= 0 && py <= height, `${name}/${e.name || e.description} 在底图外`);
    }
  }
});

test('生成规则：只收 Wiki 有的点，PMC+SCAV 合并，坐标沿用游戏数据', () => {
  const mk = (id, title, cat, x, y) => ({ id, title, category_path: `撤离点 - ${cat}`, floor_key: '-1', x, y });
  const cfg = { markers: [mk('a', '大门', 'PMC', 10, 10), mk('b', '大门', 'SCAV', 11, 10), mk('c', '隧道（暂不可用）', 'SCAV', 50, 50),
    mk('d', '前往某地', '转移点', 300, 300), mk('e', '新出口', 'PMC', 500, 500), { id: 'f', title: '撤离闸', category_path: '可互动 - 开关', x: 1, y: 1 }] };
  const detail = {
    extracts: [{ id: 'gate', name: '旧名', faction: 'pmc', position: { x: 12, y: 3, z: 9 }, outline: [], top: 4, bottom: 2 },
      { id: 'gone', name: 'Wiki 没有', faction: 'pmc', position: { x: 900, y: 0, z: 900 } }],
    transits: [], spawns: [{ position: { x: 490, y: 7, z: 490 } }],
  };
  const extra = { transits: [{ id: '9', description: 'raw_key', map: 'm2', position: { x: 301, y: 1, z: 300 } }] };
  const r = buildExits(cfg, { X: [1, 0, 0], Z: [0, 1, 0] }, detail, extra);
  assert.deepStrictEqual(r.extracts.map((e) => [e.id, e.name, e.faction, e.position]), [
    ['gate', '大门', 'shared', { x: 12, y: 3, z: 9 }],
    ['wiki-e', '新出口', 'pmc', { x: 500, y: 7, z: 500 }],
  ]);
  assert.deepStrictEqual(r.transits, [{ id: '9', description: '前往某地', position: { x: 301, y: 1, z: 300 }, map: { id: 'm2' }, floor: '-1' }]);
});
