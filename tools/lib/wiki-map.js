'use strict';

/**
 * 中文 Wiki（https://www.eftarkov.com）互动地图的读取与坐标对齐。
 * fetch-basemaps.js（底图）与 fetch-wiki-quests.js（任务位置）共用，保证两者用同一套换算。
 */
const fs = require('fs');
const path = require('path');
const { fitMap } = require('./map-fit');

const REPO = path.join(__dirname, '..', '..');
const SITE = 'https://www.eftarkov.com';
const CACHE = path.join(REPO, 'build', 'wiki-maps');
// 如实表明是脚本；不写仓库地址，免得把 fork 的请求算到原作者头上
const UA = 'tarkov-offline-map (offline companion data tool)';
const MAX_MEDIAN = 5; // 米

/** 变体图与主图共用底图与点位（Wiki 不区分） */
const VARIANTS = {
  '653e6760052c01c1c805532f': ['65b8d6f5cdde2479cb2a3125'], // 中心区 -> 21+
  '55f2d3fd4bdc2d5f408b4567': ['59fc81d786f774390775787e'], // 工厂 -> 夜间工厂
};

const push = (map, key, v) => { if (!map.has(key)) map.set(key, []); map.get(key).push(v); };
const normName = (s) => String(s || '').replace(/[（(].*?[)）]|\s/g, '');

/** 地图页内联的配置：{ floors:[{key,name,src,width,height}], markers }；没有这张图返回 null */
async function mapConfig(id, fromCache = false) {
  const file = path.join(CACHE, `${id}.json`);
  if (fromCache && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const r = await fetch(`${SITE}/map/${id}`, { headers: { 'user-agent': UA } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`/map/${id}: HTTP ${r.status}`);
  const m = (await r.text()).match(/<script id="map-config"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error(`/map/${id}: 页面上没找到 map-config（站点结构可能变了）`);
  const { floors, markers } = JSON.parse(m[1]);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ floors, markers }));
  return { floors, markers };
}

/** 两边"同一个东西"的候选对应点：同 id 任务、同名撤离点/钥匙门/地标 */
function correspondences(detail, cfg, tasks) {
  const ids = [detail.id, ...(VARIANTS[detail.id] || [])];
  const byTask = new Map();
  for (const t of tasks) for (const o of t.objectives) for (const p of [...o.zones, ...o.spots]) {
    if (p.source !== 'eftarkov' && ids.includes(p.map)) push(byTask, t.id, p);
  }
  const exits = new Map();
  for (const e of [...(detail.extracts || []), ...(detail.transits || [])]) {
    if (e.position) push(exits, normName(e.name || e.description), e.position);
  }
  const locks = new Map();
  for (const l of detail.locks || []) if (l.key && l.position) push(locks, normName(l.key.name), l.position);
  // 同名地标可能有好几个（"宿舍""通道"），只用全图唯一的
  const labels = new Map();
  for (const l of detail.labels || []) push(labels, normName(l.text), { x: l.position[0], z: l.position[1] });
  const titles = new Map();
  for (const k of cfg.markers) push(titles, normName(k.title), k);

  const pairs = [];
  for (const k of cfg.markers) {
    const add = (p) => pairs.push({ src: k.id, px: Number(k.x), py: Number(k.y), x: p.x, z: p.z, y: p.y, floor: k.floor_key });
    const name = normName(k.title);
    const cat = String(k.category_path || '');
    if (k.task_id) (byTask.get(k.task_id) || []).forEach(add);
    else if (/^撤离点/.test(cat)) (exits.get(name) || []).forEach(add);
    else if (/^可互动 - 钥匙/.test(cat)) (locks.get(name) || []).forEach(add);
    else if (titles.get(name).length === 1 && (labels.get(name) || []).length === 1) add(labels.get(name)[0]);
  }
  return pairs;
}

/** @returns {{ok:boolean, text:string, M?:object, inliers?:Array, total?:number, median?:number}} */
function fitWikiMap(detail, cfg, tasks) {
  const width = Math.abs(detail.bounds[0][0] - detail.bounds[1][0]);
  const fit = fitMap(correspondences(detail, cfg, tasks), Math.max(4, width / 80), 2);
  if (!fit) return { ok: false, text: '对应点不足' };
  const ok = fit.inliers.length >= 2 && fit.median <= MAX_MEDIAN;
  return { ...fit, ok, text: `内点 ${fit.inliers.length}/${fit.total} 中位误差 ${fit.median.toFixed(2)}m` };
}

module.exports = { SITE, UA, VARIANTS, normName, mapConfig, fitWikiMap };
