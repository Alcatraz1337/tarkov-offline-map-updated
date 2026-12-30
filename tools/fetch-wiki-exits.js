#!/usr/bin/env node
'use strict';

/**
 * 撤离点 / 转移点：以中文 Wiki（https://www.eftarkov.com）互动地图为准，写到 data/wiki-exits.json。
 *
 * 站台快照（maps-dump.json）更新慢（缺「森林 → 末路」、码头撤离点等），阵营也常不全。
 * 所以"有哪些点、叫什么、谁能用"只听 Wiki；站台与 tarkov.dev 只用来给同一个点补上
 * 精确坐标、高度和区域轮廓，它们独有的点不会加进来。
 * 另外，站台一个地名都没有的楼层（实验室地下、破冰船等）补上 Wiki 的地名（labels）。
 * src/maps-data.js 加载时用本文件整体替换 detail.extracts / detail.transits。
 *
 * 用法: node tools/fetch-wiki-exits.js [--from-cache]
 */
const fs = require('fs');
const path = require('path');
const { SITE, UA, VARIANTS, normName, mapConfig } = require('./lib/wiki-map');
const { apply } = require('./lib/map-fit');

const DATA = path.join(__dirname, '..', 'data');
const FROM_CACHE = process.argv.includes('--from-cache');
const MARGIN = 15; // 米：Wiki 标点离区域边缘这么近，就认为是同一个点
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const r = (v) => Math.round(v * 100) / 100;
const FACTION = { PMC: 'pmc', SCAV: 'scav' };

/** 标点落在这个区域里（或贴着边）吗 */
function covers(e, p) {
  if (!e.position) return false;
  if (dist(e.position, p) <= MARGIN) return true;
  const o = e.outline || [];
  if (!o.length) return false;
  const xs = o.map((c) => c.x), zs = o.map((c) => c.z);
  return p.x >= Math.min(...xs) - MARGIN && p.x <= Math.max(...xs) + MARGIN
    && p.z >= Math.min(...zs) - MARGIN && p.z <= Math.max(...zs) + MARGIN;
}

/** Wiki 标点 -> 去重后的出口列表：同名、几乎同一处的 PMC 与 SCAV 合成 shared */
function wikiExits(cfg, toGame) {
  const out = [];
  for (const k of cfg.markers) {
    const cat = String(k.category_path || '').match(/^撤离点 - (PMC|SCAV|转移点)$/);
    if (!cat || /暂不可用/.test(k.title)) continue;
    const kind = cat[1] === '转移点' ? 'transits' : 'extracts';
    const at = apply(toGame, { px: Number(k.x), py: Number(k.y) });
    const faction = FACTION[cat[1]];
    const twin = kind === 'extracts' && out.find((e) => e.kind === kind && normName(e.name) === normName(k.title) && dist(e.at, at) < 10);
    if (twin) { if (twin.faction !== faction) twin.faction = 'shared'; continue; }
    out.push({ wikiId: k.id, kind, name: k.title.trim(), faction, floor: String(k.floor_key), at });
  }
  return out;
}

/** 在候选里找同一个点：先同名，再同阵营，最后比距离 */
function matchGeometry(exit, candidates) {
  const score = (e) => (normName(e.name || e.description) === normName(exit.name) ? 0 : 1000)
    + (!exit.faction || e.faction === exit.faction ? 0 : 100) + dist(e.position, exit.at);
  return candidates.filter((e) => covers(e, exit.at)).sort((a, b) => score(a) - score(b))[0] || null;
}

function buildExits(cfg, toGame, detail, extra) {
  const result = { extracts: [], transits: [] };
  for (const exit of wikiExits(cfg, toGame)) {
    const geo = matchGeometry(exit, detail[exit.kind] || []) || matchGeometry(exit, (extra && extra[exit.kind]) || []);
    const item = { id: geo ? geo.id : `wiki-${exit.wikiId}` };
    if (exit.kind === 'extracts') Object.assign(item, { name: exit.name, faction: exit.faction, switches: (geo && Array.isArray(geo.switches) && geo.switches) || [] });
    else item.description = exit.name;
    if (geo) {
      for (const k of ['conditions', 'transferItem', 'position', 'outline', 'top', 'bottom']) if (geo[k] !== undefined) item[k] = geo[k];
      // 大片区域的中心可能离真正的出口很远、甚至在底图外，这时标在 Wiki 指的位置
      if (dist(geo.position, exit.at) > MARGIN) item.position = { ...geo.position, x: r(exit.at.x), z: r(exit.at.z) };
      if (geo.map) item.map = typeof geo.map === 'string' ? { id: geo.map } : geo.map;
    } else {
      // 两边都没有这个点：高度取最近的出生点，好让楼层判断不至于离谱
      const near = [...(detail.spawns || [])].sort((a, b) => dist(a.position, exit.at) - dist(b.position, exit.at))[0];
      item.position = { x: r(exit.at.x), y: near ? r(near.position.y) : 0, z: r(exit.at.z) };
      item.outline = [];
    }
    item.floor = exit.floor;
    // 同一处的 PMC / SCAV 出口在 Wiki 上可能叫不同名字，会配到同一个区域，id 要错开
    if (result[exit.kind].some((e) => e.id === item.id)) item.id += `-${exit.faction || exit.wikiId}`;
    result[exit.kind].push(item);
  }
  return result;
}

/** 站台没有自己地名的楼层（只有跨层的不算），用 Wiki 的地名补上 */
function missingLabels(cfg, basemap, detail, floorsOf) {
  const { floors, base, toGame } = basemap;
  const ours = (detail.labels || []).map((l) => ({ name: normName(l.text), on: floorsOf(floors, base, { x: l.position[0], z: l.position[1], bottom: l.bottom, top: l.top }) }));
  const missing = (k) => !ours.some((l) => l.on.has(k.floor_key) && (l.on.size === 1 || l.name === normName(k.title)));
  return cfg.markers.filter((k) => k.marker_type === 'label' && missing(k)).map((k) => {
    const at = apply(toGame, { px: Number(k.x), py: Number(k.y) });
    return { text: k.title.trim(), position: [r(at.x), r(at.z)], floor: String(k.floor_key) };
  });
}

async function main() {
  const { floorsOf } = await import('../renderer/common/floors.js');
  const dump = read('maps-dump.json').maps;
  const basemaps = read('basemaps.json').maps;
  const res = await fetch('https://json.tarkov.dev/regular/maps', { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`tarkov.dev: HTTP ${res.status}`);
  const dev = Object.values((await res.json()).data).flatMap((v) => (v && v.id ? [v] : Object.values(v || {})));
  const variantIds = new Set(Object.values(VARIANTS).flat());
  const maps = {};
  for (const { id, name, detail } of dump) {
    if (variantIds.has(id)) continue;
    const cfg = await mapConfig(id, FROM_CACHE);
    if (!cfg || !basemaps[id]) { console.warn('[exits] Wiki 没有这张图，保留站台数据:', name); continue; }
    const exits = buildExits(cfg, basemaps[id].toGame, detail, dev.find((m) => m.id === id));
    exits.labels = missingLabels(cfg, basemaps[id], detail, floorsOf);
    if (!exits.extracts.length) throw new Error(`${name}: 一个撤离点都没有，Wiki 结构可能变了`);
    for (const x of [id, ...(VARIANTS[id] || [])]) maps[x] = exits;
    const bare = [...exits.extracts, ...exits.transits].filter((e) => e.id.startsWith('wiki-')).map((e) => e.name || e.description);
    console.log(`[exits] ${name}: 撤离点 ${exits.extracts.length} 转移点 ${exits.transits.length} 补地名 ${exits.labels.length}${bare.length ? `（仅 Wiki 坐标: ${bare.join('、')}）` : ''}`);
  }
  fs.writeFileSync(path.join(DATA, 'wiki-exits.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), source: SITE, maps }, null, 1) + '\n');
}

module.exports = { buildExits, missingLabels };
if (require.main === module) main().catch((e) => { console.error('[fatal]', e.message); process.exitCode = 1; });
