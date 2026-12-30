'use strict';

/**
 * 人工补录点位（data/manual-extracts.json）回归测试。
 *
 * 背景：上游地图数据（kaedeori 站台 / tarkov.dev）偶有缺漏，补录写在 overlay 文件里，
 * 由 src/maps-data.js 在加载时合并。灯塔曾缺的 5 条撤离点上游已补齐（2026-12），
 * 当前没有补录项；合并机制用下面的样例项继续验证。
 *
 * 这个测试盯三件事：
 *  1. overlay 文件结构合法（id 唯一、坐标/轮廓齐全、来源标注齐全）
 *  2. 合并真的生效，且真实数据里没有"上游已有、补录又画一遍"的重复撤离点
 *  3. 合并是幂等的（重复 load 不会越加越多），且上游将来补齐后不会重复
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const OVERLAY = path.join(REPO, 'data', 'manual-extracts.json');
const DUMP = path.join(REPO, 'data', 'maps-dump.json');
const LIGHTHOUSE = '5704e4dad2720bb55b8b4567';

function freshData() {
  // 每次重新 require，避免模块级 DATA 缓存互相影响
  delete require.cache[require.resolve('../src/maps-data')];
  return require('../src/maps-data');
}

test('overlay 文件存在且结构合法', () => {
  assert.ok(fs.existsSync(OVERLAY), 'data/manual-extracts.json 应该存在');
  const ov = JSON.parse(fs.readFileSync(OVERLAY, 'utf8'));
  assert.strictEqual(typeof ov.maps, 'object');
  assert.ok(ov._note && ov._note.length > 10, '应该有 _note 说明为什么要有这个文件');

  const seen = new Set();
  for (const [mapId, perMap] of Object.entries(ov.maps)) {
    assert.match(mapId, /^[0-9a-f]{24}$/, `${mapId} 应该是地图 id`);
    for (const [key, list] of Object.entries(perMap)) {
      if (key.startsWith('_')) continue;
      assert.ok(Array.isArray(list), `${mapId}.${key} 应该是数组`);
      for (const it of list) {
        assert.ok(it.id, '每条都要有稳定 id');
        assert.ok(it.id.startsWith('manual-'), `${it.id} 应以 manual- 前缀（一眼看出是补录的）`);
        assert.ok(!seen.has(it.id), `id 重复: ${it.id}`);
        seen.add(it.id);
        assert.ok(it.name && it.name.length > 1, `${it.id} 缺 name`);
        assert.ok(it.sourceName, `${it.id} 缺 sourceName（要能追溯来源）`);
        assert.ok(/^https?:\/\//.test(it.sourceUrl || ''), `${it.id} 缺 sourceUrl`);
      }
      if (key === 'extracts') {
        for (const e of list) {
          assert.ok(['pmc', 'scav', 'shared', 'pmc/scav'].includes(e.faction), `${e.id} faction 非法: ${e.faction}`);
          assert.ok(Number.isFinite(e.position.x) && Number.isFinite(e.position.z), `${e.id} 缺坐标`);
          assert.strictEqual(e.outline.length, 4, `${e.id} 轮廓应该是 4 个角`);
          for (const c of e.outline) assert.ok(Number.isFinite(c.x) && Number.isFinite(c.z), `${e.id} 轮廓坐标非法`);
          assert.ok(Number.isFinite(e.top) && Number.isFinite(e.bottom), `${e.id} 缺 top/bottom`);
        }
      }
    }
  }
});

const SAMPLE = {
  id: 'manual-test-extract', name: '测试撤离点', faction: 'pmc', switches: [],
  position: { x: 1, y: 0, z: 2 }, outline: [], top: 5, bottom: -5,
};

/** 临时数据目录：真实 dump（可改） + 只含样例项的 overlay */
function withFixture(fn, mutate = () => {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'takov-overlay-'));
  try {
    const dump = JSON.parse(fs.readFileSync(DUMP, 'utf8'));
    const extracts = dump.maps.find((m) => m.id === LIGHTHOUSE).detail.extracts;
    const before = extracts.length;
    mutate(extracts);
    const dumpPath = path.join(tmp, 'maps-dump.json');
    fs.writeFileSync(dumpPath, JSON.stringify(dump));
    fs.writeFileSync(path.join(tmp, 'manual-extracts.json'), JSON.stringify({ maps: { [LIGHTHOUSE]: { extracts: [SAMPLE] } } }));
    return fn(dumpPath, tmp, before);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('加载时把补录项合并进对应地图', () => withFixture((dumpPath, tmp, before) => {
  const md = freshData();
  md.load(dumpPath, { dataRoot: tmp });
  const lh = md.getById(LIGHTHOUSE);
  assert.strictEqual(lh.extracts.length, before + 1);
  assert.ok(lh.extracts.some((e) => e.id === SAMPLE.id));
  assert.strictEqual(md.manualStats().applied, 1);
}));

test('灯塔曾经补录的撤离点上游都有，且各只有一份', () => {
  const md = freshData();
  md.load(DUMP, { dataRoot: path.join(REPO, 'data') });
  const { extracts } = md.getById(LIGHTHOUSE);
  for (const name of [/载具撤离点/, /南部大路$/, /隧道/, /厂区大门/, /浮动码头下方的藏身处/]) {
    assert.strictEqual(extracts.filter((e) => name.test(e.name)).length, 1, `${name} 应恰好一条`);
  }
});

test('合并幂等：重复 load 不会重复累积', () => withFixture((dumpPath, tmp, before) => {
  const md = freshData();
  md.load(dumpPath, { dataRoot: tmp });
  md.load(dumpPath, { dataRoot: tmp });
  assert.strictEqual(md.getById(LIGHTHOUSE).extracts.length, before + 1);
}));

test('上游补齐后自动跳过（同 id 不再重复插入）', () => withFixture((dumpPath, tmp) => {
  const md = freshData();
  md.load(dumpPath, { dataRoot: tmp });
  assert.strictEqual(md.getById(LIGHTHOUSE).extracts.filter((e) => e.id === SAMPLE.id).length, 1);
  assert.strictEqual(md.manualStats().skipped, 1);
}, (extracts) => extracts.push({ ...SAMPLE })));

test('overlay 文件缺失时不影响加载', () => {
  const md = freshData();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'takov-overlay-none-'));
  try {
    fs.copyFileSync(DUMP, path.join(tmp, 'maps-dump.json'));
    md.load(path.join(tmp, 'maps-dump.json'), { dataRoot: tmp });
    assert.strictEqual(md.manualStats().applied, 0);
    const raw = JSON.parse(fs.readFileSync(DUMP, 'utf8')).maps.find((m) => m.id === LIGHTHOUSE).detail;
    assert.strictEqual(md.getById(LIGHTHOUSE).extracts.length, raw.extracts.length, '没有 overlay 就是上游原始条数');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
