#!/usr/bin/env node
/**
 * 主线剧情快照（构建期跑一次，之后应用完全离线）
 *
 * 数据源: https://www.eftarkov.com/storyline（逃离塔科夫中文Wiki）
 *   - 列表页给出章节与顺序；章节页给出目标、解锁方式、抉择、钥匙/物品、分步攻略与截图；
 *   - 有些目标只在选了某个抉择后才显示（《门票》的四个结局），用站点给访客的预览参数
 *     把每条分支都走一遍再合并，只属于某条分支的目标标上「仅：…」；
 *   - 位置取自各图互动地图里的"剧情地点"（story_relations 指明属于哪个目标/解锁方式），
 *     像素坐标 -> 世界坐标与 fetch-wiki-quests.js 用同一套拟合，不达标的图跳过。
 *
 * 每一章写成 quests-dump.json 里的一条任务（storyline: true，挂在虚拟商人「主线剧情」下），
 * 所以勾选 / 雷达 / 房间共享 / 任务卡 都与支线任务走同一条路。
 *
 * 输出: data/quests-dump.json、data/task-guides.json（合并写入），build/storyline-assets.json（截图清单）
 * 前置: npm run fetch:wiki-quests（它和 fetch:quests / fetch:guides 都会重写上面两个文件，之后要再跑本脚本）
 * 之后: node tools/fetch-task-shots.js --assets=build/storyline-assets.json
 * 用法: node tools/fetch-storyline.js [--from-cache]
 */
const fs = require('fs');
const path = require('path');
const { apply } = require('./lib/map-fit');
const { SITE, VARIANTS, mapConfig, fitWikiMap } = require('./lib/wiki-map');
const { decode, esc, plain, innerOfDiv, sanitize, fetchText } = require('./lib/wiki-html');

const REPO = path.join(__dirname, '..');
const QUESTS = path.join(REPO, 'data', 'quests-dump.json');
const GUIDES = path.join(REPO, 'data', 'task-guides.json');
const ASSETS = path.join(REPO, 'build', 'storyline-assets.json');
const CACHE = path.join(REPO, 'build', 'wiki-storyline');
const FROM_CACHE = process.argv.includes('--from-cache');
const TRADER = { id: 'storyline', slug: 'storyline', nickname: 'Storyline', name: '主线剧情' };

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const round = (n) => Math.round(n * 100) / 100;
const push = (map, key, v) => { if (!map.has(key)) map.set(key, []); map.get(key).push(v); };

async function page(name, url) {
  const file = path.join(CACHE, `${name}.html`);
  if (FROM_CACHE) return fs.readFileSync(file, 'utf8');
  const html = await fetchText(url);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(file, html);
  return html;
}

/** 有限并发的 map（对站点客气一点） */
async function pool(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } }));
  return out;
}

/** Wiki 只有目标文字，没有类型；位置照画，类型只决定标签与"击杀类默认不画" */
function objectiveType(text, located) {
  if (/撤离$/.test(text)) return 'extract'; // "在不击杀 Scav 的情况下…撤离"不是击杀目标
  if (/消灭|击杀/.test(text)) return 'shoot';
  if (/等待/.test(text)) return 'wait';
  if (/信任度/.test(text)) return 'traderLevel';
  if (/技能达到/.test(text)) return 'skill';
  if (/上交|交给|带给/.test(text)) return 'giveItem';
  if (/安放|放置|留在/.test(text)) return 'plantItem';
  if (/撤离立交桥|撤离或进入|^逃离/.test(text)) return 'extract';
  if (/询问|交谈|对话|谈话|谈谈|见面|问问|打听|了解炸药|汇报|报告进展|^向 .*(报告|求助|寻求)|^告诉|^通知|^联系|^联络/.test(text)) return 'dialogue';
  if (/获取|获得|取得|回收|找到.*(U 盘|通话记录|钥匙|文件|报告)/.test(text)) return 'findQuestItem';
  return located ? 'visit' : 'other';
}

/** 一个步骤里的「钥匙需求 / 物品需求 / 物品收集」 */
function requirements(block) {
  const out = { keys: [], use: [], collect: [] };
  for (const sec of block.split(/<div class="story-objective-req-section[^>]*>/).slice(1)) {
    const title = plain((sec.match(/class="story-objective-req-title[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '');
    const list = { 钥匙需求: out.keys, 物品需求: out.use, 物品收集: out.collect }[title];
    if (!list) continue;
    for (const row of sec.split(/<div class="task-required-item"/).slice(1)) {
      const m = row.match(/href="\/item\/([0-9a-f]{24})"[^>]*class="[^"]*task-required-item-name[^"]*"[^>]*>([\s\S]*?)<\/a>/);
      if (!m) continue; // "任意建筑材料"这类没有具体物品
      const raw = plain(m[2]);
      const n = raw.match(/\s*[Xx×]\s*(\d+)$/);
      list.push({
        id: m[1], name: raw.replace(/\s*[Xx×]\s*\d+$/, ''), count: n ? Number(n[1]) : 1,
        questItem: /任务物品/.test(plain((row.match(/task-required-item-tags">([\s\S]*?)<\/div>/) || [])[1] || '')),
      });
    }
  }
  return out;
}

/** 这一步的攻略富文本（截图转成 data-shot） */
function guideOfBlock(block, shots) {
  const re = /<div class="[^"]*rich-guide-content[^"]*"[^>]*>/g;
  let out = '';
  for (let m = re.exec(block); m; m = re.exec(block)) {
    const h = sanitize(innerOfDiv(block, m.index), shots);
    if (h) out += /^<(p|ul|ol|table|blockquote|h\d)/.test(h) ? h : `<p>${h}</p>`;
  }
  return out;
}

/** 章节页 -> 解锁方式 + 按页面顺序排好的步骤（目标与抉择） */
function parseChapter(html) {
  const shots = new Set();
  // 每一块从自己的起始标签切到下一块的起始标签
  const starts = [...html.matchAll(/<div\b[^>]*\b(data-unlock-panel|data-obj-id|data-choice-key|data-prelude-choice)\b[^>]*>/g)];
  const end = html.indexOf('storyline-side-sticky');
  const unlocks = [];
  const steps = [];
  starts.forEach((m, i) => {
    const tag = m[0];
    const attr = (n) => (tag.match(new RegExp(`\\b${n}="([^"]*)"`)) || [])[1];
    const stop = Math.min(...[starts[i + 1] && starts[i + 1].index, end > m.index ? end : null, html.length].filter((x) => x));
    const block = html.slice(m.index, stop);
    const title = plain((block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1] || '');
    if (attr('data-unlock-panel')) {
      unlocks.push({ id: attr('data-unlock-panel'), kind: 'unlock', text: title, guide: guideOfBlock(block, shots), req: requirements(block) });
    } else if (attr('data-obj-id')) {
      steps.push({ id: attr('data-obj-id'), kind: 'objective', sort: Number(attr('data-story-sort')), text: title, guide: guideOfBlock(block, shots), req: requirements(block) });
    } else if (attr('data-choice-key') && attr('data-story-sort')) {
      const text = plain((block.match(/<strong[^>]*>([\s\S]*?)<\/strong>/) || [])[1] || '');
      const note = plain((block.match(/class="[^"]*story-choice-desc[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '');
      const options = [...block.matchAll(/story-choice-option-title">([\s\S]*?)<\/span>(?:\s*<span class="story-choice-option-desc">([\s\S]*?)<\/span>)?/g)]
        .map((o) => `<li><b>${esc(plain(o[1]))}</b><br>${plain(o[2] || '').split('\n').map(esc).join('<br>')}</li>`);
      steps.push({
        id: `choice-${attr('data-choice-key')}`, kind: 'choice', sort: Number(attr('data-story-sort')), text: `抉择：${text}`,
        guide: `${note ? `<p>${esc(note)}</p>` : ''}<ul>${options.join('')}</ul>`, req: { keys: [], use: [], collect: [] },
      });
    }
  });
  const files = new Map([...shots].map((n) => {
    const m = html.match(new RegExp(`/uploads/infoImg/${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.[a-z]+`));
    return [n, m ? m[0] : `/uploads/infoImg/${n}.webp`];
  }));
  const hints = [...html.matchAll(/<div class="task-hint[^"]*"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => plain(m[1])).filter(Boolean);
  return {
    name: plain((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || ''),
    nameEn: plain((html.match(/class="storyline-title-en"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '') || null,
    description: plain((html.match(/<p class="[^"]*leading-relaxed[^"]*"[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '') || null,
    updatedAt: (html.match(/更新于\s*([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:]+)/) || [])[1] || null,
    hints, unlocks, steps, shots: files,
  };
}

/** 页面上的抉择：本章的（preview）与前置剧情的（branch） */
function choicesOf(html) {
  const out = [];
  for (const b of html.split(/(?=<div\b[^>]*class="[^"]*story-choice-card)/).slice(1)) {
    const head = b.slice(0, b.indexOf('>'));
    const branch = (head.match(/data-source-key="([^"]+)"/) || [])[1];
    const key = branch ? decode(branch) : (head.match(/data-choice-key="([^"]+)"/) || [])[1];
    const options = [...b.matchAll(/<button\b[^>]*data-option-value="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)]
      .map((m) => ({ value: decode(m[1]), title: plain((m[2].match(/story-choice-option-title[^>]*>([\s\S]*?)<\/span>/) || [])[1] || m[1]) }));
    if (key && options.length) out.push({ param: branch ? 'branch_preview' : 'preview_choices', key, options });
  }
  return out;
}

const MAX_PAGES = 64;
/** 走遍一章的所有分支，合并成一份：步骤按 id 去重，分支专属的加上 only 说明 */
async function chapter(id) {
  const leaves = []; // { state, parsed }
  let level = [{ picks: [] }];
  let first = null;
  let fetched = 0;
  while (level.length) {
    fetched += level.length;
    if (fetched > MAX_PAGES) throw new Error(`/storyline/${id}: 分支超过 ${MAX_PAGES} 页`);
    const pages = await pool(level, 3, (st) => {
      const q = {};
      for (const k of st.picks) (q[k.param] = q[k.param] || {})[k.key] = k.value;
      const qs = Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(JSON.stringify(v))}`).join('&');
      const name = [id, ...st.picks.map((k) => `${k.key}=${k.value}`)].join('_').replace(/[^\w=-]/g, '-');
      return page(name, `${SITE}/storyline/${id}${qs ? `?${qs}` : ''}`);
    });
    const next = [];
    pages.forEach((html, i) => {
      const st = level[i];
      const parsed = parseChapter(html);
      if (!first) first = parsed;
      const open = choicesOf(html).find((c) => !st.picks.some((k) => k.key === c.key));
      if (open) for (const o of open.options) next.push({ picks: [...st.picks, { param: open.param, key: open.key, value: o.value, title: o.title }] });
      else leaves.push({ picks: st.picks, parsed });
    });
    level = next;
  }
  const steps = new Map();
  const shots = new Map();
  for (const { parsed } of leaves) {
    for (const s of parsed.steps) if (!steps.has(s.id)) steps.set(s.id, { ...s });
    for (const [n, url] of parsed.shots) shots.set(n, url);
  }
  // 哪些抉择把它限定住了：含有该步骤的分支里，某个抉择只出现了部分选项
  const titles = (list, key) => new Set(list.flatMap((l) => l.picks.filter((k) => k.key === key).map((k) => k.title)));
  for (const s of steps.values()) {
    const having = leaves.filter((l) => l.parsed.steps.some((x) => x.id === s.id));
    if (having.length === leaves.length) continue;
    s.only = [...new Set(leaves.flatMap((l) => l.picks.map((k) => k.key)))]
      .map((key) => ({ all: titles(leaves, key), some: titles(having, key) }))
      .filter((x) => x.some.size && x.some.size < x.all.size)
      .map((x) => [...x.some].join(' / ')).join('；') || null;
  }
  return { ...first, shots, steps: [...steps.values()].sort((a, b) => a.sort - b.sort), pages: fetched };
}

(async () => {
  const maps = read(path.join(REPO, 'data', 'maps-dump.json')).maps.map((m) => m.detail);
  const mapById = new Map(maps.map((d) => [d.id, d]));
  const variantIds = new Set(Object.values(VARIANTS).flat());
  const dump = read(QUESTS);
  const guideDump = read(GUIDES);

  // 可重复运行：先撤掉上一次写进去的内容
  dump.tasks = dump.tasks.filter((t) => !t.storyline);
  dump.traders = dump.traders.filter((t) => t.id !== TRADER.id);
  for (const [id, g] of Object.entries(guideDump.guides)) if (g.storyline) delete guideDump.guides[id];

  // ---- 1) 逐图把剧情地点换成世界坐标：目标/解锁方式 id -> { zones, spots } ----
  const places = new Map();
  let markerCount = 0;
  await pool(maps.filter((d) => !variantIds.has(d.id)), 4, async (d) => {
    const cfg = await mapConfig(d.id, FROM_CACHE);
    const story = ((cfg && cfg.markers) || []).filter((k) => (k.story_relations || []).length);
    if (!story.length) return;
    const fit = fitWikiMap(d, cfg, dump.tasks);
    console.log(`[fit] ${d.name}: ${fit.text}，剧情点 ${story.length}${fit.ok ? '' : ' -> 跳过'}`);
    if (!fit.ok) return;
    markerCount += story.length;
    const world = (p) => { const w = apply(fit.M, { px: Number(p.x), py: Number(p.y) }); return { x: round(w.x), z: round(w.z) }; };
    const floorName = new Map(cfg.floors.map((f) => [String(f.key), f.name]));
    for (const k of story) for (const map of [d.id, ...(VARIANTS[d.id] || [])].filter((id) => mapById.has(id))) {
      const p = { map, ...world(k), floor: floorName.get(String(k.floor_key)) || null, source: 'eftarkov' };
      const area = k.area_points || [];
      const kind = area.length >= 3 ? 'zones' : 'spots';
      if (kind === 'zones') p.outline = area.map((q) => { const w = world(q); return [w.x, w.z]; });
      for (const id of new Set(k.story_relations.map((r) => r.objective_id || r.unlock_id))) push(places, id, { kind, p });
    }
  });

  // ---- 2) 章节 ----
  const list = await page('index', `${SITE}/storyline`);
  const ids = [...list.matchAll(/data-storyline-card="([0-9a-f]{24})"/g)].map((m) => m[1]);
  if (!ids.length) throw new Error('/storyline: 没找到章节（站点结构可能变了）');
  const chapters = [];
  for (const id of ids) chapters.push(await chapter(id));

  const labelOf = (s) => (s.kind === 'unlock' ? `解锁方式：${s.text}` : `${s.text}${s.only ? `（仅：${s.only}）` : ''}`);
  const used = new Set();
  const assets = new Map();
  chapters.forEach((c, order) => {
    const id = ids[order];
    if (!c.name || !c.steps.length) throw new Error(`/storyline/${id}: 解析不到目标（站点结构可能变了）`);
    const steps = [...c.unlocks, ...c.steps];
    const objectives = steps.map((s) => {
      const at = places.get(s.id) || [];
      if (at.length) used.add(s.id);
      const pick = (kind) => at.filter((x) => x.kind === kind).map((x) => ({ ...x.p }));
      let type = s.kind === 'objective' ? objectiveType(s.text, at.length > 0) : s.kind;
      // 「物品需求」= 要带进图用掉的东西 -> 进图要带清单
      if (s.kind === 'objective' && (s.req.use.length === 1 || (s.req.use.length && at.length)) && ['visit', 'other', 'extract'].includes(type)) type = 'useItem';
      const bring = type === 'useItem' || type === 'plantItem';
      const items = bring ? s.req.use : [...s.req.collect, ...s.req.use];
      for (const it of [...s.req.keys, ...s.req.use, ...s.req.collect]) if (!dump.items[it.id]) dump.items[it.id] = it.name;
      return {
        id: s.id.startsWith('choice-') ? `${id}-${s.id}` : s.id,
        type, text: labelOf(s),
        count: bring && items.length ? items[0].count : 1, optional: false,
        maps: [...new Set(at.map((x) => x.p.map))],
        item: items.length === 1 && (bring || items[0].questItem) ? items[0].id : null,
        requiredKeys: s.req.keys.map((k) => [k.id]),
        itemIds: bring ? [] : items.map((x) => x.id), itemTotal: bring ? 0 : items.length,
        zones: pick('zones'), spots: pick('spots'),
      };
    });
    dump.tasks.push({
      id, name: c.name, nameEn: c.nameEn, trader: TRADER.id, level: 0, stage: 0, kappa: false, lightkeeper: false, wiki: null,
      requires: [], maps: [...new Set(objectives.flatMap((o) => o.maps))], objectives, source: 'eftarkov', storyline: true, order: order + 1,
    });

    let no = 0;
    const guideHtml = steps.map((s) => {
      const label = s.kind === 'unlock' ? labelOf(s) : `${++no}. ${labelOf(s)}`;
      return s.guide ? `<h4>${esc(label)}</h4>${s.guide}` : '';
    }).join('');
    // 要攒的普通物品（任务物品没有市价，不列）：同一件在多步里出现时相加
    const need = new Map();
    for (const s of c.steps) for (const it of [...s.req.collect, ...s.req.use]) {
      if (it.questItem) continue;
      const cur = need.get(it.id) || { itemId: it.id, name: it.name, count: 0, kind: null, foundInRaid: false };
      cur.count += it.count;
      need.set(it.id, cur);
    }
    guideDump.guides[id] = {
      id, name: c.name, wikiUrl: `${SITE}/storyline/${id}`, storyline: true, trader: TRADER.name, updatedAt: c.updatedAt,
      illustration: null, description: c.description, hints: c.hints, guideHtml: guideHtml || null, guideText: guideHtml ? plain(guideHtml) : null,
      sections: [], rewardsHtml: null, itemRequirements: [...need.values()], shots: [...c.shots.keys()],
    };
    for (const [name, url] of c.shots) assets.set(name, { url, name, kind: 'guide' });
    const pts = objectives.reduce((n, o) => n + o.zones.length + o.spots.length, 0);
    console.log(`[story] ${order + 1}. ${c.name}: 步骤 ${c.steps.length}，解锁方式 ${c.unlocks.length}，点位 ${pts}，截图 ${c.shots.size}，页面 ${c.pages}`);
  });
  dump.traders.unshift(TRADER);

  const lost = [...places.keys()].filter((k) => !used.has(k));
  if (lost.length) console.warn(`[warn] 地图上有、章节页里没有的目标 ${lost.length}：${lost.join(', ')}`);
  guideDump.count = Object.keys(guideDump.guides).length;
  fs.writeFileSync(QUESTS, JSON.stringify(dump));
  fs.writeFileSync(GUIDES, JSON.stringify(guideDump));
  fs.mkdirSync(path.dirname(ASSETS), { recursive: true });
  fs.writeFileSync(ASSETS, JSON.stringify({ generatedAt: new Date().toISOString(), source: SITE, images: [...assets.values()] }, null, 1));
  console.log(`[done] 剧情 ${ids.length} 章，剧情点 ${markerCount}，截图 ${assets.size}`);
})().catch((e) => { console.error('[fatal]', e); process.exit(1); });
