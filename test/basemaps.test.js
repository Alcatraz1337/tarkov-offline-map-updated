'use strict';

/**
 * 底图（data/basemaps，中文 Wiki 的楼层平面图）：文件齐全、换算不错位、每张图都用上。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const mapsData = require('../src/maps-data');
mapsData.load(path.join(DATA, 'maps-dump.json'), { dataRoot: DATA });
const details = mapsData.get().maps.map((m) => m.detail);

test('每张图都有平面图底图，且各层文件都在、不含脚本', () => {
  for (const d of details) {
    assert.ok(d.basemap, `${d.name} 没有平面图`);
    assert.ok(d.basemap.floors.some((f) => f.key === d.basemap.base), `${d.name} 默认楼层不存在`);
    for (const f of d.basemap.floors) {
      const svg = fs.readFileSync(path.join(DATA, f.file), 'utf8');
      assert.match(svg, /^<svg[\s>]/, `${f.file} 不是 SVG`);
      assert.ok(!/<script|\son[a-z]+=/i.test(svg), `${f.file} 带脚本`);
    }
  }
  assert.ok(mapsData.listMaps().every((m) => m.hasBasemap));
});

test('点位落在平面图范围内（换算错位会立刻暴露）', async () => {
  const { makeProjection, basemapMatrix } = await import('../renderer/common/map-view.js');
  for (const d of details) {
    const [a, b, c, e, tx, ty] = basemapMatrix(d.basemap.toGame, makeProjection(d));
    const det = a * e - b * c;
    assert.ok(det > 0, `${d.name} 底图被镜像了`);
    const proj = makeProjection(d);
    let on = 0, total = 0;
    for (const p of [...d.extracts, ...d.transits, ...d.locks, ...d.lootContainers, ...d.spawns].map((m) => m.position)) {
      if (!p) continue;
      const q = proj.project(p.x, p.z);
      const px = (e * (q.x - tx) - c * (q.y - ty)) / det, py = (a * (q.y - ty) - b * (q.x - tx)) / det;
      total++;
      if (px >= 0 && py >= 0 && px <= d.basemap.width && py <= d.basemap.height) on++;
    }
    assert.ok(on / total >= 0.98, `${d.name} 只有 ${on}/${total} 个点位落在底图上`);
    assert.ok(d.basemap.fit.medianError <= 5, `${d.name} 对齐误差 ${d.basemap.fit.medianError}m`);
  }
});

test('有多层的室内图能按高度自动切层', () => {
  for (const key of ['factory', 'the-lab', 'reserve', 'shoreline', 'icebreaker', 'endofline']) {
    const d = mapsData.getByKey(key);
    assert.ok(d.basemap.floors.filter((f) => f.extents.length).length >= 2, `${key} 没有高度数据`);
  }
});
