'use strict';

/**
 * 中文 Wiki 页面的解析工具：取文本、按 class 找块、富文本白名单清洗。
 * fetch-task-guides.js（支线任务页）与 fetch-storyline.js（主线剧情页）共用，保证清洗规则只有一份。
 */
const { UA } = require('./wiki-map');

// ---------- 文本工具 ----------
const decode = (s) => String(s)
  .replace(/&nbsp;/g, ' ')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML -> 纯文本（<br>/</p> 当换行） */
const plain = (s) => decode(String(s)
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
  .replace(/<[^>]+>/g, ''))
  .split('\n')
  .map((x) => x.replace(/[ \t]+/g, ' ').trim())
  .filter((x) => x.length)
  .join('\n')
  .trim();

/** 取某个 <div> 的 innerHTML（按 div 深度配对） */
function innerOfDiv(html, startIdx) {
  const open = html.indexOf('>', startIdx) + 1;
  const re = /<(\/?)div\b[^>]*>/gi;
  re.lastIndex = open;
  let depth = 1;
  let m;
  while ((m = re.exec(html))) {
    if (m[1] === '/') {
      depth--;
      if (depth === 0) return html.slice(open, m.index);
    } else depth++;
  }
  return html.slice(open);
}

/** 按 class 找第一个 div 的 innerHTML */
function divByClass(html, cls) {
  const i = html.search(new RegExp('<div[^>]*class="(?:[^"]*\\s)?' + cls.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '(?:[\\s"]|$)'));
  if (i < 0) return null;
  return innerOfDiv(html, i);
}

const SHOT_RE = /\/uploads\/infoImg\/([A-Za-z0-9_.-]+)/;
// ---------- 富文本白名单清洗 ----------
const ALLOW = new Set(['p', 'br', 'a', 'img', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'h3', 'h4', 'code', 'span', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th']);

function sanitize(html, shots) {
  let out = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(\/?)([a-zA-Z0-9]+)([^>]*)>/g, (all, slash, tag, attrs) => {
    const t = tag.toLowerCase();
    if (!ALLOW.has(t)) return '';
    if (t === 'br') return '<br>';
    if (slash) return `</${t}>`;
    if (t === 'img') {
      const src = (attrs.match(/src="([^"]*)"/) || [])[1] || '';
      const m = src.match(SHOT_RE);
      if (!m) return '';
      const name = m[1].replace(/\.[a-z]+$/i, '');
      shots.add(name);
      const alt = decode((attrs.match(/alt="([^"]*)"/) || [])[1] || '');
      return `<img data-shot="${esc(name)}" alt="${esc(alt)}">`;
    }
    if (t === 'a') {
      const href = decode((attrs.match(/href="([^"]*)"/) || [])[1] || '');
      const mm = href.match(/^\/map\/([0-9a-f]{24})(?:\?[^"']*?marker=([A-Za-z0-9_-]+))?/i);
      if (mm) return `<a data-map="${mm[1]}"${mm[2] ? ` data-marker="${esc(mm[2])}"` : ''} href="#">`;
      const mi = href.match(/^\/item\/([0-9a-f]{24})/i);
      if (mi) return `<a data-item="${mi[1]}" href="#">`;
      const mt = href.match(/^\/task\/([0-9a-f]{24})/i);
      if (mt) return `<a data-task="${mt[1]}" href="#">`;
      if (/^https?:\/\//i.test(href)) return `<a href="${esc(href)}" target="_blank" rel="noreferrer">`;
      return '<a>';
    }
    if (t === 'td' || t === 'th') {
      const span = (attrs.match(/colspan="(\d+)"/) || [])[1];
      return span ? `<${t} colspan="${span}">` : `<${t}>`;
    }
    return `<${t}>`;
  });
  return out.replace(/(\s){2,}/g, ' ').replace(/>\s+</g, '><').trim();
}

// ---------- 抓取 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchText(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) {
      lastErr = e;
      await sleep(600 * (i + 1));
    }
  }
  throw new Error(`${url}: ${lastErr && lastErr.message}`);
}

module.exports = { decode, esc, plain, innerOfDiv, divByClass, sanitize, sleep, fetchText };
