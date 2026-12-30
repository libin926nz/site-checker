// 检测流程：init（robots、sitemap、基础检查）→ sitemap → crawl（爬站内页面）→ external（查外部链接）→ finalize（汇总问题）
// 每一步处理一小批，然后给队列发下一条消息继续，避免单次运行超时或超过子请求上限。
import { fetchFollow, parseHtml } from './fetcher.js';
import { now, parseRobots, robotsAllowed, UA_TOKEN, isInternal, unsafeReason, ASSET_RE, bareHost } from './util.js';
import { finalizeScan } from './issues.js';

const cfg = env => ({
  pages: Number(env.PAGES_PER_BATCH || 3),
  ext: Number(env.EXT_PER_BATCH || 10),
  extCap: Number(env.EXTERNAL_CAP || 300),
  ownExtCap: 1500,
  sitemapsPerBatch: 6,
});

const newChain = () => crypto.randomUUID().slice(0, 12);

// ---------- 开始 / 继续 ----------
const maxRunning = env => Number(env.MAX_RUNNING || 2);

// 新建检测：同一网站已有进行中的就直接返回那个；同时进行的检测超过上限就排队
export async function createScan(env, startUrl, maxPages) {
  const host = startUrl.hostname.toLowerCase();
  const existing = await env.DB.prepare(`SELECT id FROM scans WHERE host=? AND status IN ('queued','running') ORDER BY id DESC LIMIT 1`).bind(host).first();
  if (existing) return existing.id;
  const t = now();
  const r = await env.DB.prepare(
    `INSERT INTO scans (host, start_url, status, phase, max_pages, created_at, updated_at)
     VALUES (?, ?, 'queued', 'init', ?, ?, ?) RETURNING id`
  ).bind(host, startUrl.toString(), maxPages, t, t).first();
  await startQueued(env);
  return r.id;
}

// 有空位就开始排队中的检测（按先后顺序）
export async function startQueued(env) {
  const running = await env.DB.prepare(`SELECT COUNT(*) n FROM scans WHERE status='running'`).first();
  let room = maxRunning(env) - running.n;
  if (room <= 0) return;
  const { results } = await env.DB.prepare(`SELECT id FROM scans WHERE status='queued' ORDER BY id LIMIT ?`).bind(room).all();
  for (const s of results) {
    const chain = newChain();
    const t = now();
    const u = await env.DB.prepare(`UPDATE scans SET status='running', chain=?, started_at=?, updated_at=? WHERE id=? AND status='queued'`).bind(chain, t, t, s.id).run();
    if (u.meta.changes) await env.QUEUE.send({ scanId: s.id, chain });
  }
}

// 处理链断了（比如超时被系统杀掉）时重新接上；由定时任务和进度查询触发
export async function kickIfStale(env, scan, staleMs = 150_000) {
  if (!scan || scan.status !== 'running') return false;
  if (now() - (scan.updated_at || 0) < staleMs) return false;
  const chain = newChain();
  const r = await env.DB.prepare(`UPDATE scans SET chain=?, updated_at=? WHERE id=? AND status='running' AND updated_at=?`)
    .bind(chain, now(), scan.id, scan.updated_at).run();
  if (!r.meta.changes) return false;
  await env.QUEUE.send({ scanId: scan.id, chain });
  return true;
}

export async function watchdog(env) {
  const { results } = await env.DB.prepare(`SELECT * FROM scans WHERE status='running'`).all();
  for (const s of results) {
    // 只看“多久没有进展”，不看总时长：免费额度用完暂停的时间不算超时。
    // 额度每天恢复一次，所以超过 30 小时一点进展都没有，才判为失败。
    if (now() - (s.updated_at || s.started_at || s.created_at) > 30 * 3600_000) {
      await env.DB.prepare(`UPDATE scans SET status='failed', error=? WHERE id=?`).bind('超过 30 小时没有任何进展，已停止', s.id).run();
      continue;
    }
    try { await kickIfStale(env, s); }
    catch (e) {
      if (isQuotaError(e)) { await markPaused(env); return; }
      console.error('kick failed', s.id, e?.message || e);
    }
  }
  try { await startQueued(env); } catch (e) { if (isQuotaError(e)) await markPaused(env); else throw e; }
}

async function markPaused(env) {
  await env.DB.prepare(`UPDATE scans SET error=? WHERE status IN ('running','queued')`).bind(QUOTA_NOTE).run();
}

// ---------- 队列消费者 ----------
export async function handleMessage(msg, env) {
  const { scanId, chain } = msg.body || {};
  const scan = await env.DB.prepare(`SELECT * FROM scans WHERE id=?`).bind(scanId).first();
  if (!scan || scan.status !== 'running' || scan.chain !== chain) { msg.ack(); return; }

  let next; // 下一步要不要继续，以及延迟几秒
  try {
    if (scan.phase === 'init') next = await doInit(env, scan);
    else if (scan.phase === 'sitemap') next = await doSitemaps(env, scan);
    else if (scan.phase === 'crawl') next = await doCrawl(env, scan, msg.attempts > 1 ? 1 : cfg(env).pages);
    else if (scan.phase === 'external') next = await doExternal(env, scan);
    else if (scan.phase === 'finalize') { await finalizeScan(env, scan); next = null; await startQueued(env); }
    else next = null;
  } catch (e) {
    console.error('scan step failed', scanId, scan.phase, e?.stack || e);
    if (isQuotaError(e)) {
      // Cloudflare 免费额度当天用完：不算失败，额度恢复后由定时巡检自动接着跑
      try { await env.DB.prepare(`UPDATE scans SET error=? WHERE id=?`).bind(QUOTA_NOTE, scanId).run(); } catch {}
      msg.ack();
      return;
    }
    if (msg.attempts < 4) { msg.retry({ delaySeconds: 10 }); return; }
    await env.DB.prepare(`UPDATE scans SET status='failed', error=?, updated_at=? WHERE id=?`)
      .bind(`处理“${scan.phase}”这一步时出错：${String(e?.message || e).slice(0, 300)}`, now(), scanId).run();
    await startQueued(env);
    msg.ack();
    return;
  }
  if (!next && scan.phase === 'init') await startQueued(env);
  if (next) {
    await env.DB.prepare(`UPDATE scans SET updated_at=?, error=NULL WHERE id=?`).bind(now(), scanId).run();
    try { await env.QUEUE.send({ scanId, chain }, next.delay ? { delaySeconds: next.delay } : undefined); }
    catch (e) {
      // 发不出下一条（多半是队列当天额度用完）：标记暂停，额度恢复后巡检会接上
      if (isQuotaError(e)) await markPaused(env); else console.error('send failed', e?.message || e);
    }
  }
  msg.ack();
}

export const QUOTA_NOTE = '已暂停：Cloudflare 免费套餐今天的额度用完了，额度在新西兰时间下午 1 点（UTC 0 点）恢复后会自动接着检测。';
const isQuotaError = e => /free tier|daily row (read|write) limit|daily write operations limit|exceeded.*(limit|quota)|Too many API requests|queue.*(quota|limit)/i.test(String(e?.message || e));

const setPhase = (env, id, phase) => env.DB.prepare(`UPDATE scans SET phase=?, updated_at=? WHERE id=?`).bind(phase, now(), id);
const info = scan => { try { return JSON.parse(scan.site_info || '{}'); } catch { return {}; } };
const saveInfo = (env, id, si) => env.DB.prepare(`UPDATE scans SET site_info=? WHERE id=?`).bind(JSON.stringify(si), id);

// ---------- 第 1 步：robots、sitemap 入口、软 404、http/https、www ----------
async function doInit(env, scan) {
  const start = new URL(scan.start_url);
  const origin = start.origin;
  const si = { origin, checkedAt: now() };

  // 首页能不能打开（以及跳到哪里）
  const home = await fetchFollow(scan.start_url, env);
  try { home.res?.body?.cancel(); } catch {}
  si.home = { status: home.status, finalUrl: home.finalUrl, error: home.error || null, redirects: home.chain.length };
  let base = origin;
  if (home.status >= 200 && home.status < 300 && isInternal(home.finalUrl, start.hostname)) base = new URL(home.finalUrl).origin;
  si.base = base;

  // robots.txt
  const rb = await fetchFollow(base + '/robots.txt', env, { accept: 'text/plain,*/*' });
  let robotsText = '';
  if (rb.status === 200 && rb.res) {
    const ct = rb.res.headers.get('content-type') || '';
    robotsText = (await rb.res.text()).slice(0, 50_000);
    if (/text\/html/i.test(ct) && /<html/i.test(robotsText)) { si.robotsIsHtml = true; robotsText = ''; }
  } else { try { rb.res?.body?.cancel(); } catch {} }
  si.robots = { status: rb.status, text: robotsText, error: rb.error || null };
  const robots = parseRobots(robotsText);
  si.robots.sitemaps = robots.sitemaps;
  si.robots.blocksGoogle = !robotsAllowed(robots, 'Googlebot', base + '/');
  si.robots.blocksUs = !robotsAllowed(robots, UA_TOKEN, scan.start_url);

  // 不存在的网址会不会返回 404
  const probeUrl = `${base}/site-checker-404-test-${Math.random().toString(36).slice(2, 10)}/`;
  const probe = await fetchFollow(probeUrl, env);
  try { probe.res?.body?.cancel(); } catch {}
  si.probe404 = { url: probeUrl, status: probe.status, finalUrl: probe.finalUrl, redirects: probe.chain.length, error: probe.error || null };

  // http:// 有没有跳到 https://
  const httpRes = await fetchFollow(`http://${new URL(base).host}/`, env);
  try { httpRes.res?.body?.cancel(); } catch {}
  si.httpCheck = { status: httpRes.status, finalUrl: httpRes.finalUrl, error: httpRes.error || null };

  // www 和不带 www 是否统一到一个地址
  const baseHost = new URL(base).hostname;
  const altHost = baseHost.startsWith('www.') ? baseHost.slice(4) : 'www.' + baseHost;
  const alt = await fetchFollow(`https://${altHost}/`, env);
  try { alt.res?.body?.cancel(); } catch {}
  si.wwwCheck = { host: altHost, status: alt.status, finalUrl: alt.finalUrl, redirects: alt.chain.length, error: alt.error || null };

  // 首页本身打不开，或者 robots 不让我们抓：直接结束
  if (home.status === 0 || home.status >= 400) {
    await saveInfo(env, scan.id, si).run();
    const why = home.status === 0 ? home.error : `首页返回 ${home.status}` + (home.status === 403 || home.status === 429 ? '（网站可能拦截了检测工具）' : '');
    await env.DB.prepare(`UPDATE scans SET status='failed', phase='done', error=?, finished_at=?, updated_at=? WHERE id=?`)
      .bind(`首页打不开：${why}`, now(), now(), scan.id).run();
    return null;
  }
  if (si.robots.blocksUs) {
    await saveInfo(env, scan.id, si).run();
    await env.DB.prepare(`UPDATE scans SET status='failed', phase='done', error=?, finished_at=?, updated_at=? WHERE id=?`)
      .bind(si.robots.blocksGoogle
        ? 'robots.txt 禁止所有搜索引擎（包括 Google）抓取整个网站，所以检测工具按规则没有继续。这通常意味着网站不会被 Google 收录，请确认是不是有意的（WordPress 的“建议搜索引擎不索引本站点”选项会造成这种情况）。'
        : '这个网站的 robots.txt 不允许检测工具抓取，按规则没有继续。', now(), now(), scan.id).run();
    return null;
  }

  // sitemap 入口：robots 里写了就用它，没写就试常见位置
  let candidates = robots.sitemaps.filter(s => { try { return isInternal(s, baseHost); } catch { return false; } });
  si.sitemapDeclared = candidates.length > 0;
  if (!candidates.length) candidates = [base + '/sitemap.xml', base + '/sitemap_index.xml', base + '/wp-sitemap.xml', base + '/sitemap-index.xml'];
  si.sitemap = { tried: [], found: [], errors: [], urlCount: 0, outsideHost: 0, overLimit: 0, queue: [] };
  si.sitemap.queue = si.sitemapDeclared ? candidates.slice(0, 10) : [];
  si.sitemap.guess = si.sitemapDeclared ? [] : candidates;

  // 起始页
  const startUrl = isInternal(home.finalUrl, baseHost) && home.status < 300 ? home.finalUrl : scan.start_url;
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO urls (scan_id, url, kind, depth, from_url) VALUES (?, ?, 'internal', 0, NULL)`).bind(scan.id, startUrl),
    env.DB.prepare(`UPDATE scans SET pages_found=1, pages_done=0, ext_found=0, ext_done=0 WHERE id=?`).bind(scan.id),
  ]);
  si.startUrl = startUrl;

  await env.DB.batch([saveInfo(env, scan.id, si), setPhase(env, scan.id, 'sitemap')]);
  return { delay: 0 };
}

// ---------- 第 2 步：读 sitemap（支持 sitemap 索引） ----------
function locs(xml) {
  const out = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml))) out.push(m[1].replace(/&amp;/g, '&').trim());
  return out;
}

async function doSitemaps(env, scan) {
  const si = info(scan);
  const sm = si.sitemap;
  const baseHost = new URL(si.base).hostname;

  // 没在 robots 里声明：逐个试常见位置，找到一个就停
  if (!sm.queue.length && sm.guess?.length && !sm.found.length) {
    const g = sm.guess.shift();
    sm.tried.push(g);
    sm.queue.push(g);
    sm.guessing = true;
  }

  const batch = sm.queue.splice(0, cfg(env).sitemapsPerBatch);
  const newUrls = [];
  for (const smUrl of batch) {
    if (!sm.tried.includes(smUrl)) sm.tried.push(smUrl);
    const r = await fetchFollow(smUrl, env, { accept: 'application/xml,text/xml,*/*' });
    if (r.status !== 200 || !r.res) {
      try { r.res?.body?.cancel(); } catch {}
      if (!sm.guessing) sm.errors.push({ url: smUrl, status: r.status, error: r.error || null });
      continue;
    }
    const xml = (await r.res.text()).slice(0, 8_000_000);
    if (!/<(urlset|sitemapindex)[\s>]/i.test(xml)) {
      if (!sm.guessing) sm.errors.push({ url: smUrl, status: r.status, error: '不是有效的 sitemap XML' });
      continue;
    }
    sm.guessing = false; sm.guess = [];
    sm.found.push({ url: smUrl, redirected: r.chain.length > 0, finalUrl: r.finalUrl });
    const list = locs(xml);
    if (/<sitemapindex[\s>]/i.test(xml)) {
      for (const child of list) if (sm.found.length + sm.queue.length + sm.errors.length < 60 && !sm.tried.includes(child)) sm.queue.push(child);
    } else {
      for (const u of list) {
        sm.urlCount++;
        if (!isInternal(u, baseHost)) { sm.outsideHost++; continue; }
        newUrls.push(u.replace(/#.*$/, ''));
      }
    }
  }

  if (newUrls.length) await addUrls(env, scan, newUrls, { inSitemap: true, depth: 1, from: null }, si);

  const more = sm.queue.length > 0 || (sm.guess?.length && !sm.found.length);
  if (!more) sm.guess = [];
  await env.DB.batch([saveInfo(env, scan.id, si), ...(more ? [] : [setPhase(env, scan.id, 'crawl')])]);
  return { delay: 0 };
}

// 记录新发现的站内网址（去重 + 页面上限）
async function addUrls(env, scan, urls, { inSitemap, depth, from }, si) {
  const uniq = [...new Set(urls)];
  if (!uniq.length) return;
  const known = new Set();
  for (let i = 0; i < uniq.length; i += 90) {
    const part = uniq.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT url FROM urls WHERE scan_id=? AND url IN (${part.map(() => '?').join(',')})`).bind(scan.id, ...part).all();
    for (const r of results) known.add(r.url);
  }
  const stmts = [];
  if (inSitemap && known.size) {
    const k = [...known];
    for (let i = 0; i < k.length; i += 90) {
      const part = k.slice(i, i + 90);
      stmts.push(env.DB.prepare(`UPDATE urls SET in_sitemap=1 WHERE scan_id=? AND url IN (${part.map(() => '?').join(',')})`).bind(scan.id, ...part));
    }
  }
  const fresh = uniq.filter(u => !known.has(u));
  let added = 0;
  if (fresh.length) {
    const robots = parseRobots(si.robots?.text || '');
    // 用计数器而不是 COUNT(*)，大网站上能省下大量数据库读取
    const cur = await env.DB.prepare(`SELECT pages_found FROM scans WHERE id=?`).bind(scan.id).first();
    let room = Math.max(0, scan.max_pages - (cur?.pages_found || 0));
    const rows = [];
    for (const u of fresh) {
      let state = 'pending', reason = null;
      const unsafe = unsafeReason(u);
      if (unsafe) { state = 'skipped'; reason = unsafe; }
      else if (!robotsAllowed(robots, UA_TOKEN, u)) { state = 'skipped'; reason = 'robots'; }
      else if (room <= 0) { si.overLimit = (si.overLimit || 0) + 1; continue; }
      else room--;
      rows.push([scan.id, u, 'internal', state, reason, depth, inSitemap ? 1 : 0, from]);
    }
    const pend = rows.filter(r => r[3] === 'pending'), skip = rows.filter(r => r[3] !== 'pending');
    const ins = list => { for (let i = 0; i < list.length; i += 12) { const part = list.slice(i, i + 12); stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO urls (scan_id, url, kind, state, skip_reason, depth, in_sitemap, from_url) VALUES ${part.map(() => '(?,?,?,?,?,?,?,?)').join(',')}`).bind(...part.flat())); } };
    const firstPend = stmts.length; ins(pend); const endPend = stmts.length; ins(skip);
    if (stmts.length) {
      const res = await env.DB.batch(stmts);
      for (let i = firstPend; i < endPend; i++) added += res[i].meta.changes || 0;
    }
    if (added) await env.DB.prepare(`UPDATE scans SET pages_found=pages_found+? WHERE id=?`).bind(added, scan.id).run();
    return;
  }
  if (stmts.length) await env.DB.batch(stmts);
}

async function addExternal(env, scan, urls, from) {
  const uniq = [...new Set(urls)];
  if (!uniq.length) return;
  const cur = await env.DB.prepare(`SELECT ext_found FROM scans WHERE id=?`).bind(scan.id).first();
  const cap = scan.max_pages >= 100000 ? cfg(env).ownExtCap : cfg(env).extCap;
  const room = cap - (cur?.ext_found || 0);
  if (room <= 0) return;
  const list = uniq.slice(0, room);
  const stmts = [];
  for (let i = 0; i < list.length; i += 25) {
    const part = list.slice(i, i + 25);
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO urls (scan_id, url, kind, from_url) VALUES ${part.map(() => "(?,?,'external',?)").join(',')}`).bind(...part.flatMap(u => [scan.id, u, from])));
  }
  const res = await env.DB.batch(stmts);
  const added = res.reduce((a, r) => a + (r.meta.changes || 0), 0);
  if (added) await env.DB.prepare(`UPDATE scans SET ext_found=ext_found+? WHERE id=?`).bind(added, scan.id).run();
}

// ---------- 第 3 步：一批一批爬站内页面 ----------
async function claim(env, scanId, kind, n) {
  const t = now();
  let { results } = await env.DB.prepare(
    `UPDATE urls SET state='working', lease=?, attempts=attempts+1
     WHERE id IN (SELECT id FROM urls WHERE scan_id=? AND kind=? AND state='pending' ORDER BY depth, id LIMIT ?)
     RETURNING id, url, depth, attempts, in_sitemap`
  ).bind(t, scanId, kind, n).all();
  if (!results.length) {
    // 没有待处理的了，再看看有没有处理到一半被中断的
    ({ results } = await env.DB.prepare(
      `UPDATE urls SET state='working', lease=?, attempts=attempts+1
       WHERE id IN (SELECT id FROM urls WHERE scan_id=? AND kind=? AND state='working' AND lease<? LIMIT ?)
       RETURNING id, url, depth, attempts, in_sitemap`
    ).bind(t, scanId, kind, t - 180_000, n).all());
  }
  return results;
}

async function doCrawl(env, scan, n) {
  const si = info(scan);
  const baseHost = new URL(si.base).hostname;
  const items = await claim(env, scan.id, 'internal', n);
  if (!items.length) {
    const busy = await env.DB.prepare(`SELECT COUNT(*) n FROM urls WHERE scan_id=? AND kind='internal' AND state='working'`).bind(scan.id).first();
    if (busy.n) return { delay: 30 };
    // 爬完了：用实际数量校正一次进度计数
    await env.DB.batch([
      env.DB.prepare(`UPDATE scans SET pages_found=(SELECT COUNT(*) FROM urls WHERE scan_id=?1 AND kind='internal' AND (state!='skipped' OR skip_reason='crashed')),
        pages_done=(SELECT COUNT(*) FROM urls WHERE scan_id=?1 AND kind='internal' AND state='done'),
        ext_found=(SELECT COUNT(*) FROM urls WHERE scan_id=?1 AND kind='external') WHERE id=?1`).bind(scan.id),
      setPhase(env, scan.id, 'external'), saveInfo(env, scan.id, si)]);
    return { delay: 0 };
  }

  let backoff = false, doneCount = 0;
  const one = async it => {
    if (backoff) { await env.DB.prepare(`UPDATE urls SET state='pending', attempts=attempts-1 WHERE id=?`).bind(it.id).run(); return; }
    if (it.attempts > 4) {
      // 检测工具自己多次中断（不是网站的问题），记为“没检查到”，不当成打不开
      await env.DB.prepare(`UPDATE urls SET state='skipped', skip_reason='crashed', error=? WHERE id=?`).bind('检测工具处理这个网址时多次中断，没有检查到', it.id).run();
      return;
    }
    const isAsset = ASSET_RE.test(new URL(it.url).pathname);
    const r = await fetchFollow(it.url, env);
    // 网站限流：放回队列，稍后再试；连续多次被限流才记为 429
    if (r.status === 429 && it.attempts < 4) {
      try { r.res?.body?.cancel(); } catch {}
      backoff = true;
      si.rateLimited = (si.rateLimited || 0) + 1;
      await env.DB.prepare(`UPDATE urls SET state='pending' WHERE id=?`).bind(it.id).run();
      return;
    }
    const upd = {
      status: r.status, final_url: r.finalUrl, redirects: r.chain.length,
      chain: r.chain.length ? JSON.stringify([...r.chain, { url: r.finalUrl, status: r.status }]) : null,
      ms: r.ms, error: r.error || null, ctype: r.res?.headers.get('content-type')?.slice(0, 80) || null,
      is_html: 0, noindex: null,
    };
    let page = null;
    const ct = upd.ctype || '';
    if (r.res && r.status >= 200 && r.status < 300 && r.chain.length === 0 && !isAsset && /html/i.test(ct)) {
      page = await parseHtml(r.res, r.finalUrl, baseHost);
      const xr = (r.res.headers.get('x-robots-tag') || '').toLowerCase();
      Object.assign(upd, {
        is_html: 1, title: page.title, description: page.description, h1_count: page.h1Count, h1: page.h1,
        canonical: page.canonical, noindex: page.noindex || /noindex|none/.test(xr) ? 1 : 0, soft404: page.soft404 ? 1 : 0,
        links: JSON.stringify([...page.links]), dead_buttons: page.deadButtons, dead_samples: JSON.stringify(page.deadSamples),
        img_total: page.imgTotal, img_no_alt: page.imgNoAlt, mixed: page.mixed.size ? JSON.stringify([...page.mixed].slice(0, 20)) : null,
        http_links: page.httpLinks, tracking_links: page.trackingLinks,
      });
    } else {
      try { r.res?.body?.cancel(); } catch {}
    }
    const cols = Object.keys(upd);
    await env.DB.prepare(`UPDATE urls SET state='done', ${cols.map(c => `${c}=?`).join(', ')} WHERE id=?`).bind(...cols.map(c => upd[c] ?? null), it.id).run();
    doneCount++;

    // 跳转了：把跳转后的站内地址也加进来检查（它会单独被解析）
    if (r.chain.length && r.status < 400 && isInternal(r.finalUrl, baseHost) && !r.loop) {
      await addUrls(env, scan, [r.finalUrl], { inSitemap: false, depth: it.depth, from: it.url }, si);
    }
    if (page) {
      const internal = [], external = [];
      for (const l of page.links) (isInternal(l, baseHost) ? internal : external).push(l);
      await addUrls(env, scan, internal, { inSitemap: false, depth: it.depth + 1, from: it.url }, si);
      await addExternal(env, scan, external, it.url);
    }
  };
  // 同一网站同时最多 2 个请求
  const queue = [...items];
  await Promise.all([0, 1].map(async () => { while (queue.length) await one(queue.shift()); }));

  await env.DB.batch([
    env.DB.prepare(`UPDATE scans SET pages_done=pages_done+? WHERE id=?`).bind(doneCount, scan.id),
    saveInfo(env, scan.id, si),
  ]);
  return { delay: backoff ? 30 : 0 };
}

// ---------- 第 4 步：查外部链接 ----------
async function checkExternal(url, env) {
  // 先用 HEAD，省流量；对方不支持 HEAD 再用 GET
  let r = await fetchFollow(url, env, { method: 'HEAD' });
  try { r.res?.body?.cancel(); } catch {}
  if (r.status === 0 && /Too many subrequests/i.test(r.error || '')) throw new Error('subrequest limit');
  if (r.status === 0 || r.status === 405 || r.status === 501 || r.status >= 400) {
    const g = await fetchFollow(url, env);
    try { g.res?.body?.cancel(); } catch {}
    if (g.status === 0 && /Too many subrequests/i.test(g.error || '')) throw new Error('subrequest limit');
    if (g.status !== 0 || r.status === 0) r = g;
  }
  return r;
}

async function doExternal(env, scan) {
  const items = await claim(env, scan.id, 'external', cfg(env).ext);
  if (!items.length) {
    const busy = await env.DB.prepare(`SELECT COUNT(*) n FROM urls WHERE scan_id=? AND kind='external' AND state='working'`).bind(scan.id).first();
    if (busy.n) return { delay: 30 };
    await setPhase(env, scan.id, 'finalize').run();
    return { delay: 0 };
  }
  const stmts = [];
  let done = 0;
  await Promise.all(items.map(async it => {
    let r;
    try { r = await checkExternal(it.url, env); }
    catch { stmts.push(env.DB.prepare(`UPDATE urls SET state='pending' WHERE id=?`).bind(it.id)); return; }
    done++;
    stmts.push(env.DB.prepare(`UPDATE urls SET state='done', status=?, final_url=?, redirects=?, ms=?, error=? WHERE id=?`)
      .bind(r.status, r.finalUrl, r.chain.length, r.ms, r.error || null, it.id));
  }));
  stmts.push(env.DB.prepare(`UPDATE scans SET ext_done=ext_done+? WHERE id=?`).bind(done, scan.id));
  await env.DB.batch(stmts);
  return { delay: 0 };
}

export { bareHost };
