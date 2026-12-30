#!/usr/bin/env node
/**
 * 底图：取自中文 Wiki 互动地图（https://www.eftarkov.com/map）的楼层平面图（构建期跑一次）
 *
 * 全部地图统一用这套矢量平面图（深色底、线条干净，标记容易辨认），替代原来
 * "多数图是 SVG、实验室/迷宫/破冰船是写实卫星瓦片"的混搭。每层一个独立 SVG。
 *
 * Wiki 的图用自己的画布坐标，这里算出"图片像素 -> 游戏坐标"的换算（lib/map-fit.js）
 * 一并写进 data/basemaps.json，渲染层据此摆放底图；点位数据仍是原来那份，不受影响。
 *
 * 前置: npm run fetch:data && npm run fetch:quests（对齐要用任务坐标当锚点）
 * 用法: node tools/fetch-basemaps.js [--from-cache]
 * 输出: data/basemaps/<地图 id>/<楼层>.svg + data/basemaps.json
 */
const fs = require('fs');
const path = require('path');
const { SITE, UA, VARIANTS, mapConfig, fitWikiMap } = require('./lib/wiki-map');

const REPO = path.join(__dirname, '..');
const DATA = path.join(REPO, 'data');
const OUT = path.join(DATA, 'basemaps');
const RAW = path.join(REPO, 'build', 'wiki-basemaps');
const FROM_CACHE = process.argv.includes('--from-cache');

/**
 * Wiki 楼层 -> 站台楼层名（站台那份带高度区间，"按你所在高度自动切层"靠它）。
 * 没列出的楼层 = 地面层，或站台没有对应高度数据（只能手动选）。
 */
const COMMON = {
  '-1': ['Underground', 'Garage', 'Tunnels', 'Technical', 'Bunkers'],
  2: ['2nd Floor', 'Second Level'], 3: ['3rd Floor'], 4: ['4th Floor'], 5: ['5th Floor'],
};
const FLOORS = {
  customs: { ...COMMON, 3: ['3rd Floor', '4th Floor'] }, // Wiki 只画到 3 层
  // 甲板逐层对应，用两边同名的钥匙门高度核对过（-1/1/3/4/5/7 层都有门）
  icebreaker: {
    '-4': ['Control Room', 'Engine Room', 'Engine Room (upper)'], '-3': ['Fuel Pumps (lower)'], '-2': ['Fuel Pumps'],
    '-1': ['Storage/Security'], 1: ['Infirmary'], 2: ['Helipad'], 3: ['Gym/Canteen'],
    4: ['Accommodation (lower)'], 5: ['Accommodation (mid)'], 6: ['Accommodation (upper)'],
    7: ["Officers' Deck"], 8: ['Stairs (blocked)'], 9: ['Bridge'], 10: ['Bridge Roof'],
  },
  endofline: {
    102: ['1M · 检修层'], 103: ['2F · 实验区'], 104: ['3F · 生活区', '3M · 螺旋通道下段'],
    105: ['4F · 医疗区', '4M · 螺旋通道上段'], 106: ['5F · 上层通道'],
  },
};
/** 默认显示的楼层（其余图都是 "1"） */
const BASE_FLOOR = { endofline: '101' };

/** "适配整图"的视野（图片像素 x0,y0,x1,y1）：站台给破冰船的 bounds 抄了工厂那份，船头船尾会被切掉 */
const VIEW = { icebreaker: [900, 500, 2100, 4900] };

/** 去掉编辑器元数据与脚本，坐标截到 3 位小数（画布上千像素，肉眼无差） */
function clean(svg) {
  return svg
    .replace(/<\?xml[\s\S]*?\?>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->/g, '')
    .replace(/<(metadata|script|sodipodi:namedview)\b[\s\S]*?(?:<\/\1>|\/>)/g, '')
    .replace(/\s(?:on[a-z]+|data-v-[\w-]+|(?:sodipodi|inkscape):[\w-]+)="[^"]*"/g, '')
    .replace(/(\.\d{3})\d+/g, '$1')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function floorSvg(mapId, floor) {
  const raw = path.join(RAW, mapId, `${floor.key}.svg`);
  if (FROM_CACHE && fs.existsSync(raw)) return fs.readFileSync(raw, 'utf8');
  const r = await fetch(SITE + floor.src, { headers: { 'user-agent': UA } });
  const text = r.ok ? await r.text() : '';
  if (!/<svg[\s>]/.test(text)) throw new Error(`${floor.src}: HTTP ${r.status}，不是 SVG`);
  fs.mkdirSync(path.dirname(raw), { recursive: true });
  fs.writeFileSync(raw, text);
  return text;
}

(async () => {
  const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
  const details = read('maps-dump.json').maps.map((m) => m.detail);
  const { tasks } = read('quests-dump.json');
  const variants = new Set(Object.values(VARIANTS).flat());
  const maps = {};
  let files = 0, bytes = 0;

  for (const d of details) {
    if (variants.has(d.id)) continue;
    const cfg = await mapConfig(d.id, FROM_CACHE);
    if (!cfg) { console.warn(`[skip] ${d.name}: Wiki 没有这张图，沿用站台底图`); continue; }
    const fit = fitWikiMap(d, cfg, tasks);
    if (!fit.ok) { console.warn(`[skip] ${d.name}: ${fit.text}，沿用站台底图`); continue; }

    const table = FLOORS[d.key] || COMMON;
    const layers = new Map((d.layers || []).map((l) => [l.name, l]));
    const floors = [];
    const texts = await Promise.all(cfg.floors.map((f) => floorSvg(d.id, f)));
    const dir = path.join(OUT, d.id);
    fs.mkdirSync(dir, { recursive: true });
    cfg.floors.forEach((f, i) => {
      const key = String(f.key);
      const svg = clean(texts[i]);
      fs.writeFileSync(path.join(dir, `${key}.svg`), svg);
      files++; bytes += svg.length;
      const extents = (table[key] || []).flatMap((n) => (layers.get(n) || {}).extents || []);
      floors.push({ key, name: f.name, file: `basemaps/${d.id}/${key}.svg`, extents });
    });
    const base = BASE_FLOOR[d.key] || '1';
    if (!floors.some((f) => f.key === base)) throw new Error(`${d.name}: 没有默认楼层 ${base}`);
    const entry = {
      width: cfg.floors[0].width, height: cfg.floors[0].height, base, floors, toGame: fit.M,
      fit: { anchors: fit.inliers.length, medianError: Math.round(fit.median * 100) / 100 },
    };
    if (VIEW[d.key]) entry.view = VIEW[d.key];
    for (const id of [d.id, ...(VARIANTS[d.id] || [])]) maps[id] = entry;
    console.log(`[ok] ${d.name}: ${floors.length} 层（${floors.filter((f) => f.extents.length).length} 层可自动切换） ${fit.text}`);
  }
  fs.writeFileSync(path.join(DATA, 'basemaps.json'), JSON.stringify({ source: `${SITE}/map`, fetchedAt: new Date().toISOString(), maps }));
  console.log(`[done] ${files} 个底图文件，共 ${(bytes / 1048576).toFixed(1)}MB`);
})().catch((e) => { console.error('[fatal]', e); process.exit(1); });
