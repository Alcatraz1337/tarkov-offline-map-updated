#!/usr/bin/env node
/**
 * 用中文 Wiki（https://www.eftarkov.com）的互动地图补齐任务位置（构建期跑一次）
 *
 * tarkov.dev 的任务表会滞后：新版本的任务要过一阵才有，有的任务有文字没坐标。
 * Wiki 每张图的页面内联了全部点位（<script id="map-config">），任务点带 task_id，
 * 与本软件同一套任务 id，所以可以：
 *   - 给"本图没有坐标"的已有任务补点；
 *   - 把 tarkov.dev 还没收录的任务整条补进来（目标、前置、商人取自任务页）。
 * 已有坐标的任务一律以 tarkov.dev 为准（它带区域轮廓与高度），这里不动。
 *
 * Wiki 用的是自家 SVG 的像素坐标，换算方法见 lib/map-fit.js；拟合不达标的图直接跳过。
 *
 * 前置: npm run fetch:data && npm run fetch:quests && npm run fetch:guides
 * 用法: node tools/fetch-wiki-quests.js [--from-cache]
 */
const fs = require('fs');
const path = require('path');
const { apply } = require('./lib/map-fit');
const { SITE: BASE, VARIANTS, normName, mapConfig, fitWikiMap } = require('./lib/wiki-map');

const REPO = path.join(__dirname, '..');
const QUESTS = path.join(REPO, 'data', 'quests-dump.json');
const FROM_CACHE = process.argv.includes('--from-cache');

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const round = (n) => Math.round(n * 100) / 100;
const push = (map, key, v) => { if (!map.has(key)) map.set(key, []); map.get(key).push(v); };

/** 中文相似度（二元组重合率）：把 Wiki 的目标对到 tarkov.dev 的目标上 */
function similar(a, b) {
  const grams = (s) => { const t = s.replace(/[\s，。、：:“”"（）()]/g, ''); return new Set([...t].slice(1).map((c, i) => t[i] + c)); };
  const A = grams(a), B = grams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return (2 * hit) / (A.size + B.size);
}

/** Wiki 只有目标文字，没有类型；按措辞归类，决定图标/筛选（击杀类默认不画） */
function objectiveType(text) {
  if (/消灭|击杀|杀死|歼灭/.test(text)) return 'shoot';
  if (/撤离/.test(text)) return 'extract';
  if (/标记/.test(text)) return 'mark';
  if (/藏匿|放置|安装|布置/.test(text)) return 'plantItem';
  if (/上交|交给/.test(text)) return 'giveItem';
  if (/获取|获得|取得|拾取|找到并/.test(text)) return 'findQuestItem';
  return 'visit';
}

(async () => {
  const maps = read(path.join(REPO, 'data', 'maps-dump.json')).maps.map((m) => m.detail);
  const mapById = new Map(maps.map((d) => [d.id, d]));
  const variantIds = new Set(Object.values(VARIANTS).flat());
  const guides = read(path.join(REPO, 'data', 'task-guides.json')).guides;
  const structure = read(path.join(REPO, 'build', 'wiki-task-structure.json'));
  const dump = read(QUESTS);

  // 可重复运行：先撤掉上一次补进去的内容
  dump.tasks = dump.tasks.filter((t) => t.source !== 'eftarkov');
  for (const t of dump.tasks) for (const o of t.objectives) o.spots = o.spots.filter((s) => s.source !== 'eftarkov');
  const taskById = new Map(dump.tasks.map((t) => [t.id, t]));

  // ---- 1) 逐图拟合，把任务点换成世界坐标 ----
  const spotsByMarker = new Map(); // markerId -> [spot]（变体图各一份）
  const markersByTask = new Map(); // taskId -> [markerId]
  const fitReport = {};
  for (const d of maps) {
    if (variantIds.has(d.id)) continue;
    const cfg = await mapConfig(d.id, FROM_CACHE);
    const quest = ((cfg && cfg.markers) || []).filter((k) => k.task_id);
    if (!quest.length) { console.log(`[fit] ${d.name}: Wiki 上没有任务点`); continue; }

    const ids = [d.id, ...(VARIANTS[d.id] || [])];
    const fit = fitWikiMap(d, cfg, dump.tasks);
    console.log(`[fit] ${d.name}: ${fit.text}${fit.ok ? '' : ' -> 跳过'}`);
    if (!fit.ok) continue;
    fitReport[d.id] = { inliers: fit.inliers.length, total: fit.total, medianError: round(fit.median) };

    const floorName = new Map(cfg.floors.map((f) => [String(f.key), f.name]));
    for (const k of quest) {
      const w = apply(fit.M, { px: Number(k.x), py: Number(k.y) });
      spotsByMarker.set(k.id, ids.filter((id) => mapById.has(id)).map((map) => ({
        map, x: round(w.x), z: round(w.z), floor: floorName.get(String(k.floor_key)) || null, source: 'eftarkov',
      })));
      push(markersByTask, k.task_id, k.id);
    }
  }

  // ---- 2) 已有任务：只补"这张图上一个坐标都没有"的 ----
  let filled = 0;
  for (const t of dump.tasks) {
    const has = new Set(t.objectives.flatMap((o) => [...o.zones, ...o.spots]).map((p) => p.map));
    const wikiObjs = (structure[t.id] || { objectives: [] }).objectives;
    let added = 0;
    for (const mid of markersByTask.get(t.id) || []) {
      const spots = spotsByMarker.get(mid).filter((s) => !has.has(s.map));
      if (!spots.length || !t.objectives.length) continue;
      const src = wikiObjs.find((o) => o.markers.includes(mid));
      const ranked = t.objectives
        .map((o) => ({ o, score: src ? similar(src.text, o.text) : 0 }))
        .sort((a, b) => b.score - a.score);
      ranked[0].o.spots.push(...spots);
      for (const s of spots) if (!t.maps.includes(s.map)) t.maps.push(s.map);
      added++;
    }
    if (added) filled++;
  }

  // ---- 3) tarkov.dev 没有的任务：整条补进来 ----
  const traderBySlug = new Map(dump.traders.map((t) => [t.nickname.toLowerCase(), t.id]));
  const traderByName = new Map(dump.traders.map((t) => [normName(t.name), t.id]));
  const mapIdsByName = new Map();
  for (const d of maps) push(mapIdsByName, d.name, d.id);
  const traderOf = (n) => traderBySlug.get(String(n || '').toLowerCase()) || traderByName.get(normName(n)) || null;
  const created = [];
  const skipped = [];
  for (const [id, g] of Object.entries(guides)) {
    if (taskById.has(id)) continue;
    const trader = traderOf(g.trader);
    const st = structure[id];
    if (!trader || !g.name || !st || !st.objectives.length) { skipped.push(`${id} ${g.name}（商人 ${g.trader}）`); continue; }
    const used = new Set();
    const objectives = st.objectives.map((o, i) => {
      const spots = o.markers.flatMap((m) => { used.add(m); return spotsByMarker.get(m) || []; }).map((s) => ({ ...s }));
      return {
        id: `${id}-${i + 1}`, type: objectiveType(o.text), text: o.text, count: 1, optional: /可选/.test(o.text),
        maps: [...new Set(spots.map((s) => s.map))], item: null, requiredKeys: [], itemIds: [], itemTotal: 0, zones: [], spots,
      };
    });
    // 地图上有、但任务页没挂到具体目标上的点：放到第一个还没有点位的目标下
    const rest = (markersByTask.get(id) || []).filter((m) => !used.has(m)).flatMap((m) => spotsByMarker.get(m)).map((s) => ({ ...s }));
    if (rest.length) {
      const o = objectives.find((x) => !x.spots.length) || objectives[0];
      o.spots.push(...rest);
      o.maps = [...new Set(o.spots.map((s) => s.map))];
    }
    const stated = String(g.map || '').split(/[、,，/]/).flatMap((n) => mapIdsByName.get(n.trim()) || []);
    const task = {
      id, name: g.name, nameEn: null, trader, level: Number((String(g.level || '').match(/\d+/) || [])[0]) || 0, stage: 0,
      kappa: false, lightkeeper: false, wiki: null, requires: st.requires,
      maps: [...new Set([...stated, ...objectives.flatMap((o) => o.maps)])], objectives, source: 'eftarkov',
    };
    created.push(task);
    taskById.set(id, task);
  }
  dump.tasks.push(...created);

  // 前置链深度 -> 阶段（可能一路接回 tarkov.dev 的任务）
  const depth = (t, seen = new Set()) => {
    if (t.source !== 'eftarkov') return t.stage;
    if (seen.has(t.id)) return 0;
    seen.add(t.id);
    return Math.max(0, ...t.requires.map((r) => taskById.get(r)).filter(Boolean).map((r) => depth(r, seen) + 1));
  };
  for (const t of created) t.stage = depth(t);

  // 地图索引补上新出现的图
  for (const t of dump.tasks) for (const o of t.objectives) for (const s of o.spots) {
    if (dump.maps[s.map]) continue;
    const d = mapById.get(s.map);
    dump.maps[s.map] = { key: d.key, name: d.name, normalizedName: d.normalizedName };
  }

  dump.wiki = { source: BASE, fetchedAt: new Date().toISOString(), fit: fitReport };
  dump.attribution = '任务/坐标数据来自 tarkov.dev（社区数据），缺失的任务与位置由「逃离塔科夫中文Wiki」（https://www.eftarkov.com）补齐，仅供离线查询';
  fs.writeFileSync(QUESTS, JSON.stringify(dump));
  const spotCount = created.reduce((n, t) => n + t.objectives.reduce((a, o) => a + o.spots.length, 0), 0);
  console.log(`[done] 补坐标的已有任务 ${filled}；新增任务 ${created.length}（点位 ${spotCount}）；任务总数 ${dump.tasks.length}`);
  if (skipped.length) console.log(`[skip] 信息不全未收录 ${skipped.length}：${skipped.join('；')}`);
})().catch((e) => { console.error('[fatal]', e); process.exit(1); });
