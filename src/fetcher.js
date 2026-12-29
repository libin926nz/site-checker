// 抓取单个网址：手动跟随跳转，记录跳转链和响应时间；HTML 页面顺便提取 SEO 信息
import { userAgent, normalizeLink, isInternal, isDeadHref } from './util.js';

const TIMEOUT_MS = 15000;
const MAX_HOPS = 6;

async function timedFetch(url, init) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort('timeout'), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally { clearTimeout(t); }
}

// 返回 { status, finalUrl, chain:[{url,status}], ms, res, error, loop }
export async function fetchFollow(url, env, { method = 'GET', accept } = {}) {
  const chain = [];
  const seen = new Set();
  let cur = url;
  const t0 = Date.now();
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let res;
    try {
      res = await timedFetch(cur, {
        method,
        redirect: 'manual',
        headers: {
          'user-agent': userAgent(env),
          'accept': accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'en;q=0.9,*;q=0.5',
        },
      });
    } catch (e) {
      const msg = String(e?.message || e);
      return { status: 0, finalUrl: cur, chain, ms: Date.now() - t0, error: /timeout|abort/i.test(msg) ? '超时（15 秒没响应）' : '打不开：' + msg.slice(0, 160) };
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      chain.push({ url: cur, status: res.status });
      try { res.body?.cancel(); } catch {}
      let next;
      try { next = new URL(res.headers.get('location'), cur); next.hash = ''; next = next.toString(); } catch { return { status: res.status, finalUrl: cur, chain, ms: Date.now() - t0, error: '跳转地址无效' }; }
      if (seen.has(next) || next === cur) return { status: res.status, finalUrl: next, chain, ms: Date.now() - t0, error: '跳转死循环', loop: true };
      seen.add(cur);
      cur = next;
      continue;
    }
    return { status: res.status, finalUrl: cur, chain, ms: Date.now() - t0, res };
  }
  return { status: 310, finalUrl: cur, chain, ms: Date.now() - t0, error: `跳转超过 ${MAX_HOPS} 次`, loop: true };
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', copy: '©', reg: '®', trade: '™', middot: '·', raquo: '»', laquo: '«' };
export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const SOFT404_RE = /(\b404\b|page not found|not be found|doesn['’]t exist|does not exist|nothing (was )?found|页面不存在|找不到页面|未找到)/i;

// 用 HTMLRewriter 一边下载一边提取信息，CPU 占用小
export async function parseHtml(res, pageUrl, host) {
  const d = {
    title: '', description: null, h1Count: 0, h1: '', canonical: null, robotsMeta: '', base: null,
    links: new Set(), trackingLinks: 0, deadButtons: 0, deadSamples: [], imgTotal: 0, imgNoAlt: 0, mixed: new Set(), httpLinks: 0,
  };
  const isHttps = pageUrl.startsWith('https:');
  let inTitle = false, h1Text = '', h1Done = false, deadText = null;
  const linkBase = () => d.base || pageUrl;

  const rw = new HTMLRewriter()
    .on('base[href]', { element(e) { try { d.base = new URL(e.getAttribute('href'), pageUrl).toString(); } catch {} } })
    .on('title', {
      element(e) { if (!d.title) { inTitle = true; e.onEndTag(() => { inTitle = false; }); } },
      text(t) { if (inTitle && d.title.length < 400) d.title += t.text; },
    })
    .on('meta', {
      element(e) {
        const name = (e.getAttribute('name') || '').toLowerCase();
        if (name === 'description' && d.description == null) d.description = e.getAttribute('content') || '';
        if (name === 'robots' || name === 'googlebot') d.robotsMeta += ' ' + (e.getAttribute('content') || '').toLowerCase();
      },
    })
    .on('link[rel]', {
      element(e) {
        const rel = (e.getAttribute('rel') || '').toLowerCase().split(/\s+/);
        const href = e.getAttribute('href');
        if (rel.includes('canonical') && d.canonical == null && href) {
          try { d.canonical = new URL(href, pageUrl).toString(); } catch { d.canonical = href; }
        }
        if (isHttps && rel.includes('stylesheet') && href && /^http:\/\//i.test(href)) d.mixed.add(href);
      },
    })
    .on('h1', {
      element(e) { d.h1Count++; if (d.h1Count === 1) e.onEndTag(() => { h1Done = true; }); },
      text(t) { if (d.h1Count === 1 && !h1Done && h1Text.length < 200) h1Text += t.text; },
    })
    .on('a', {
      element(e) {
        const href = e.getAttribute('href');
        if (isDeadHref(href)) { d.deadButtons++; return; }
        let tracked = false;
        const u = normalizeLink(href, linkBase(), () => { tracked = true; });
        if (!u) return;
        if (tracked && isInternal(u, host)) d.trackingLinks++;
        if (d.links.size < 500) d.links.add(u);
        if (isHttps && u.startsWith('http://') && isInternal(u, host)) d.httpLinks++;
      },
    })
    // 只给“死按钮”收集文字样本，其他链接不挂文字处理，省 CPU（免费套餐每次只有 10 毫秒）
    .on('a[href="#"], a[href=""], a[href^="javascript"], a[href^="JavaScript"], a[href="#!"], a[href="#0"]', {
      element(e) {
        if (d.deadSamples.length < 6 && isDeadHref(e.getAttribute('href'))) {
          deadText = '';
          e.onEndTag(() => { const s = (deadText || '').replace(/\s+/g, ' ').trim(); if (s && !d.deadSamples.includes(s)) d.deadSamples.push(s.slice(0, 60)); deadText = null; });
        }
      },
      text(t) { if (deadText != null && deadText.length < 80) deadText += t.text; },
    })
    .on('img', {
      element(e) {
        d.imgTotal++;
        const alt = e.getAttribute('alt');
        if (alt == null || !alt.trim()) {
          // role=presentation / aria-hidden 的装饰图不算
          if (!(e.getAttribute('role') === 'presentation' || e.getAttribute('aria-hidden') === 'true')) d.imgNoAlt++;
        }
        const src = e.getAttribute('src');
        if (isHttps && src && /^http:\/\//i.test(src)) d.mixed.add(src);
      },
    })
    .on('script[src], iframe[src], source[src], video[src], audio[src]', {
      element(e) { const src = e.getAttribute('src'); if (isHttps && src && /^http:\/\//i.test(src)) d.mixed.add(src); },
    });

  const out = rw.transform(res);
  // 只读取前 3MB，防止超大页面
  const reader = out.body.getReader();
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 3_000_000) { try { await reader.cancel(); } catch {} break; }
  }

  d.title = decodeEntities(d.title).replace(/\s+/g, ' ').trim();
  d.h1 = decodeEntities(h1Text).replace(/\s+/g, ' ').trim();
  if (d.description != null) d.description = decodeEntities(d.description).replace(/\s+/g, ' ').trim();
  d.deadSamples = d.deadSamples.map(x => decodeEntities(x));
  d.noindex = /\bnoindex\b|\bnone\b/.test(d.robotsMeta);
  d.soft404 = SOFT404_RE.test(d.title) || SOFT404_RE.test(d.h1);
  d.bytes = total;
  return d;
}
