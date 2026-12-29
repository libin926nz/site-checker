// 问题目录（中文说明）和汇总逻辑
import { now, bareHost } from './util.js';

export const SEVERITY = {
  critical: { name: '严重', color: '#c0392b', order: 0 },
  warning: { name: '警告', color: '#d68910', order: 1 },
  notice: { name: '提示', color: '#2471a3', order: 2 },
};

// code -> [严重程度, 标题, 为什么重要 / 怎么改]
export const CATALOG = {
  rate_limited:        ['warning', '网站限流（429），这些页面没能检查', '检测时网站返回 429“请求太多”，工具等待重试后仍被拒绝，这些页面的结果不完整。通常是服务器或安全插件限制访问频率；要确认它不会限制 Googlebot。'],
  site_blocked:        ['critical', '网站拦截了检测工具', '大部分页面返回 403/429，检测结果不完整。可能是防火墙或安全插件在拦截机器人，也要确认它没有误拦 Google。'],
  soft404_site:        ['critical', '不存在的网址没有返回 404', '随便输一个不存在的网址，网站却返回 200 或跳到首页。Google 会把这类页面当成重复内容（软 404），浪费抓取额度。应让不存在的网址返回 404 状态码。'],
  robots_blocks_google:['critical', 'robots.txt 禁止 Google 抓取全站', 'robots.txt 里对 Googlebot（或所有机器人）写了 Disallow: /，整个网站都不会被收录。'],
  internal_4xx:        ['critical', '站内页面打不开（404 等 4xx）', '网站自己的链接指向了打不开的页面。访客点到会看到错误页，Google 也会降低信任。把链接改到正确地址，或给旧地址做 301 跳转。'],
  internal_5xx:        ['critical', '服务器错误（5xx）', '页面返回服务器错误，访客和 Google 都看不到内容。需要查服务器或插件报错。'],
  internal_unreachable:['critical', '页面打不开或超时', '请求超时或连接失败。可能是服务器太慢、防火墙拦截或页面出错。'],
  redirect_loop:       ['critical', '跳转死循环或跳转过多', '网址一直跳来跳去打不开。检查跳转规则（插件、.htaccess、Cloudflare 规则）。'],

  external_dead:       ['warning', '外部死链', '页面上链接到其他网站的地址已经打不开（404、域名失效等）。改掉或删除这些链接。'],
  redirect_chain:      ['warning', '多次跳转', '一个网址要跳 2 次以上才到达最终页面，拖慢速度、浪费抓取。把链接和跳转规则直接指向最终地址。'],
  sitemap_missing:     ['warning', '没有找到 sitemap', 'robots.txt 没写 sitemap，常见位置也找不到。sitemap 能帮 Google 更快发现页面。'],
  sitemap_error:       ['warning', 'sitemap 里有坏网址或跳转网址', 'sitemap 只应该放能正常打开（200）的最终网址。返回 404 或会跳转的网址应从 sitemap 去掉或换成最终地址。'],
  sitemap_noindex:     ['warning', 'sitemap 里有 noindex 页面', '页面设置了不让收录（noindex），却又放在 sitemap 里请 Google 收录，信号自相矛盾。'],
  sitemap_file_error:  ['warning', 'sitemap 文件打不开', 'robots.txt 或 sitemap 索引里写的 sitemap 文件打不开或格式不对。'],
  http_no_redirect:    ['warning', 'http:// 没有跳到 https://', '用 http 打开网站时没有自动跳到 https，会出现两个版本，也不安全。'],
  www_duplicate:       ['warning', '带 www 和不带 www 都能打开', '两个域名版本都返回 200 而没有统一跳转，可能被当成重复网站。应把其中一个 301 跳到另一个。'],
  soft404_page:        ['warning', '页面看起来是“找不到页面”却返回 200', '标题或主标题写着 404 / Not Found，但状态码是 200。应返回真正的 404，或修复内容。'],
  title_missing:       ['warning', '缺少标题（title）', '页面没有 <title>，搜索结果里会显示得很差。'],
  title_duplicate:     ['warning', '标题重复', '多个页面用同一个标题，Google 难以区分。每个页面写一个独特的标题。'],
  desc_missing:        ['warning', '缺少描述（meta description）', '没有描述时 Google 会自己从页面里截一段，点击率通常更低。'],
  h1_missing:          ['warning', '缺少 H1 主标题', '页面没有 H1，不利于搜索引擎理解页面主题。'],
  canonical_bad:       ['warning', 'canonical 指向了打不开或会跳转的地址', 'canonical 应该指向一个能正常打开（200）的最终网址。'],
  canonical_external:  ['warning', 'canonical 指向了别的网站', '页面告诉 Google “正版在别的域名”，本站页面可能不会被收录。确认是不是有意为之。'],
  dead_button:         ['warning', '按钮或链接指向“#”或空地址', '点了没反应或只回到页面顶部。常见于报价按钮、卡片、菜单父级。确认这些按钮是否应该打开表单或链接到具体页面（菜单父级可忽略）。'],
  mixed_content:       ['warning', 'HTTPS 页面里引用了 http:// 资源', '图片、脚本或样式用了 http 地址，浏览器可能拦截或提示不安全。改成 https。'],

  desc_duplicate:      ['notice', '描述重复', '多个页面的 meta description 一样。'],
  title_long:          ['notice', '标题太长', '标题超过 60 个字符，搜索结果里会被截断。'],
  title_short:         ['notice', '标题太短', '标题少于 10 个字符，信息太少。'],
  desc_long:           ['notice', '描述太长', '描述超过 160 个字符，搜索结果里会被截断。'],
  h1_multiple:         ['notice', '有多个 H1', '一个页面最好只有一个 H1 主标题。'],
  canonical_missing:   ['notice', '没有 canonical', '建议每个页面都写 canonical，指向自己的标准地址，避免带参数的地址被当成重复页面。'],
  canonical_elsewhere: ['notice', 'canonical 指向了站内另一个网址', '页面告诉 Google 以另一个网址为准，本页面通常不会被收录。确认是否正确。'],
  noindex:             ['notice', '设置了不收录（noindex）的页面', '这些页面不会出现在 Google。确认是不是有意的。'],
  not_in_sitemap:      ['notice', '能收录的页面没放进 sitemap', '这些页面正常、可收录，但 sitemap 里没有。'],
  internal_link_redirect:['notice', '站内链接指向会跳转的地址', '链接到旧地址再跳转到新地址，浪费一次请求。把链接直接改成最终地址。'],
  external_unsure:     ['notice', '外部链接无法自动确认', '对方网站拒绝了自动检查（403/429/999 等，常见于 LinkedIn、Facebook）。一般是正常的，需要时人工点开看一下。'],
  tracking_links:      ['notice', '站内链接带着广告跟踪参数', '页面上的站内链接带着 gad_source、utm_、gclid 等参数，常见原因是缓存插件把广告访客看到的页面缓存了。会打乱 GA4 和广告的来源统计，也会产生重复网址。清一下缓存，并让缓存插件忽略这些参数。'],
  http_internal_links: ['notice', '站内链接写成了 http://', '链接会先跳转到 https，建议直接写 https。'],
  img_alt:             ['notice', '图片缺少 alt 文字', 'alt 文字帮助图片搜索和无障碍访问。'],
  slow:                ['notice', '服务器响应慢（超过 3 秒）', '从检测工具到网站服务器的响应时间超过 3 秒（不是完整的页面加载速度）。'],
  robots_missing:      ['notice', '没有 robots.txt', '不是错误，但建议有一个 robots.txt 并写上 sitemap 地址。'],
  robots_no_sitemap:   ['notice', 'robots.txt 没写 sitemap 地址', '在 robots.txt 末尾加一行 Sitemap: https://域名/sitemap.xml。'],
  not_checked:         ['notice', '没检查到的网址', '检测工具处理这些网址时多次中断（工具这边的问题，不代表网站有错），这次没有结果，下次检测会再试。'],
  robots_skipped:      ['notice', '被 robots.txt 屏蔽、没有检查的网址', '按 robots.txt 的规则，这些网址没有检查。确认是不是有意屏蔽。'],
  limit_reached:       ['notice', '达到页面上限，没有全部检查', '网站页面比本次设定的上限多，部分页面没有检查。'],
};

const TITLE_MAX = 60, TITLE_MIN = 10, DESC_MAX = 160, SLOW_MS = 3000;

export async function finalizeScan(env, scan) {
  const si = JSON.parse(scan.site_info || '{}');
  const baseHost = new URL(si.base || scan.start_url).hostname;
  const { results: rows } = await env.DB.prepare(
    `SELECT id, url, kind, state, skip_reason, status, final_url, redirects, error, is_html, title, description, h1_count, canonical,
            noindex, soft404, in_sitemap, dead_buttons, tracking_links, dead_samples, img_total, img_no_alt, mixed, http_links, ms, from_url
     FROM urls WHERE scan_id=?`).bind(scan.id).all();

  const issues = [];
  const add = (code, url, detail, sources) => issues.push({ code, sev: CATALOG[code][0], url: url || null, detail: detail || null, sources: sources || null });

  const pages = rows.filter(r => r.kind === 'internal' && r.state === 'done');
  const byUrl = new Map(rows.map(r => [r.url, r]));
  const html = pages.filter(r => r.is_html);
  const needSources = []; // [issueIndex, targetUrl]
  const redirectTargets = []; // 会跳转一次的站内网址，要看有没有页面链接它

  // ---- 站点级 ----
  const blocked = pages.filter(r => r.status === 403).length;
  if (pages.length >= 5 && blocked / pages.length > 0.5) add('site_blocked', si.base, `${blocked}/${pages.length} 个页面被拒绝`);
  const p = si.probe404 || {};
  if (p.status >= 200 && p.status < 300) {
    add('soft404_site', p.url, p.redirects ? `跳到了 ${p.finalUrl}，返回 ${p.status}` : `返回 ${p.status}（应为 404）`);
  }
  if (!si.robots || si.robots.status !== 200 || !si.robots.text) add('robots_missing', (si.base || '') + '/robots.txt', si.robots?.status ? `状态码 ${si.robots.status}` + (si.robotsIsHtml ? '（返回的是网页，不是 robots 文件）' : '') : '');
  else {
    if (si.robots.blocksGoogle) add('robots_blocks_google', si.base + '/robots.txt');
    if (!si.robots.sitemaps?.length) add('robots_no_sitemap', si.base + '/robots.txt');
  }
  const sm = si.sitemap || {};
  if (!sm.found?.length) add('sitemap_missing', si.base, sm.tried?.length ? '试过：' + sm.tried.map(u => u.replace(si.base, '')).join('、') : '');
  for (const e of sm.errors || []) add('sitemap_file_error', e.url, e.error || `状态码 ${e.status}`);
  const hc = si.httpCheck || {};
  if (hc.status >= 200 && hc.status < 300 && hc.finalUrl?.startsWith('http://')) add('http_no_redirect', `http://${baseHost}/`, '用 http 打开时停留在 http');
  const wc = si.wwwCheck || {};
  if (wc.status >= 200 && wc.status < 300 && !wc.redirects && bareHost(wc.host) === bareHost(baseHost) && new URL(wc.finalUrl).hostname !== baseHost) {
    add('www_duplicate', `https://${wc.host}/`, `https://${wc.host}/ 直接返回 ${wc.status}，没有跳到 https://${baseHost}/`);
  }
  if (si.overLimit) add('limit_reached', null, `本次上限 ${scan.max_pages} 个网址，达到上限后新发现的网址没有检查`);
  const robotsSkipped = rows.filter(r => r.skip_reason === 'robots');
  for (const r of robotsSkipped.slice(0, 50)) add('robots_skipped', r.url, null, r.from_url ? [r.from_url] : null);
  for (const r of rows.filter(r => r.skip_reason === 'crashed')) add('not_checked', r.url, r.error);

  // ---- 站内网址 ----
  for (const r of pages) {
    if (r.error && /死循环|跳转超过/.test(r.error)) { needSources.push([add('redirect_loop', r.url, r.error) , r.url]); continue; }
    if (r.status === 429) { add('rate_limited', r.url, '多次重试仍返回 429'); continue; }
    if (r.status === 0) { needSources.push([add('internal_unreachable', r.url, r.error), r.url]); }
    else if (r.status >= 500) needSources.push([add('internal_5xx', r.url, `状态码 ${r.status}`), r.url]);
    else if (r.status >= 400) needSources.push([add('internal_4xx', r.url, `状态码 ${r.status}` + (r.in_sitemap ? '（也在 sitemap 里）' : '')), r.url]);
    if (r.redirects >= 2) add('redirect_chain', r.url, `跳了 ${r.redirects} 次才到 ${r.final_url}`);
    if (r.in_sitemap && sm.found?.length) {
      if (r.status >= 400 || r.status === 0) add('sitemap_error', r.url, r.status ? `状态码 ${r.status}` : r.error);
      else if (r.redirects) add('sitemap_error', r.url, `会跳转到 ${r.final_url}`);
      else if (r.noindex) add('sitemap_noindex', r.url);
    }
    if (r.redirects === 1 && r.status < 400) redirectTargets.push(r);
  }

  // ---- 页面内容 ----
  const titles = new Map(), descs = new Map();
  for (const r of html) {
    // canonical 指向别的网址的页面（如带参数的变体）不算独立页面，不参与“重复”判断
    const selfCanonical = !r.canonical || r.canonical === r.url || r.canonical.replace(/\/$/, '') === r.url.replace(/\/$/, '');
    const indexable = !r.noindex && r.status >= 200 && r.status < 300 && selfCanonical;
    if (r.soft404) add('soft404_page', r.url, r.title ? `标题：${r.title}` : null);
    if (!r.title) add('title_missing', r.url);
    else {
      if (indexable) { const k = r.title.toLowerCase(); titles.set(k, [...(titles.get(k) || []), r]); }
      if ([...r.title].length > TITLE_MAX) add('title_long', r.url, `${[...r.title].length} 个字符：${r.title}`);
      else if ([...r.title].length < TITLE_MIN) add('title_short', r.url, r.title);
    }
    if (r.description == null || r.description === '') add('desc_missing', r.url);
    else {
      if (indexable) { const k = r.description.toLowerCase(); descs.set(k, [...(descs.get(k) || []), r]); }
      if ([...r.description].length > DESC_MAX) add('desc_long', r.url, `${[...r.description].length} 个字符`);
    }
    if (!r.h1_count) add('h1_missing', r.url);
    else if (r.h1_count > 1) add('h1_multiple', r.url, `${r.h1_count} 个 H1`);
    if (r.noindex) add('noindex', r.url);
    if (!r.canonical) { if (indexable) add('canonical_missing', r.url); }
    else {
      let canon;
      try { canon = new URL(r.canonical).toString(); } catch { canon = r.canonical; }
      if (!canon.startsWith('http')) add('canonical_bad', r.url, `canonical 写的是 ${r.canonical}`);
      else if (bareHost(new URL(canon).hostname) !== bareHost(baseHost)) add('canonical_external', r.url, `指向 ${canon}`);
      else if (canon !== r.url) {
        const t = byUrl.get(canon);
        if (t && t.state === 'done' && (t.status >= 300 || t.status === 0 || t.redirects)) add('canonical_bad', r.url, `指向 ${canon}（${t.redirects ? '会跳转' : '状态码 ' + t.status}）`);
        else add('canonical_elsewhere', r.url, `指向 ${canon}`);
      }
    }
    if (r.dead_buttons) {
      let s = []; try { s = JSON.parse(r.dead_samples || '[]'); } catch {}
      add('dead_button', r.url, `${r.dead_buttons} 个` + (s.length ? `，例如：${s.map(x => `“${x}”`).join('、')}` : ''));
    }
    if (r.mixed) { let m = []; try { m = JSON.parse(r.mixed); } catch {} add('mixed_content', r.url, m.slice(0, 3).join('、') + (m.length > 3 ? ` 等 ${m.length} 个` : '')); }
    if (r.http_links) add('http_internal_links', r.url, `${r.http_links} 个`);
    if (r.tracking_links) add('tracking_links', r.url, `${r.tracking_links} 个链接`);
    if (r.img_no_alt) add('img_alt', r.url, `${r.img_no_alt}/${r.img_total} 张图片没有 alt`);
    if (r.ms > SLOW_MS) add('slow', r.url, `${(r.ms / 1000).toFixed(1)} 秒`);
    if (sm.found?.length && indexable && !r.in_sitemap && !r.soft404) add('not_in_sitemap', r.url);
  }
  for (const [, list] of titles) if (list.length > 1) for (const r of list) add('title_duplicate', r.url, `“${r.title}”，共 ${list.length} 个页面`);
  for (const [, list] of descs) if (list.length > 1) for (const r of list) add('desc_duplicate', r.url, `共 ${list.length} 个页面用同一段描述`);

  // ---- 外部链接 ----
  for (const r of rows.filter(x => x.kind === 'external' && x.state === 'done')) {
    if (r.status === 404 || r.status === 410 || (r.status === 0 && !/超时/.test(r.error || '')) || (r.status >= 500 && r.status < 600)) {
      needSources.push([add('external_dead', r.url, r.status ? `状态码 ${r.status}` : r.error), r.url]);
    } else if (r.status === 0 || [401, 403, 429, 999].includes(r.status) || r.status >= 400) {
      needSources.push([add('external_unsure', r.url, r.status ? `状态码 ${r.status}` : r.error), r.url]);
    }
  }

  // ---- 站内链接指向会跳转的地址（只算真的有页面链接它的） ----
  // 反查要扫描所有页面的链接清单，按页面数控制次数，避免大网站用光数据库读取额度
  let lookups = 0;
  const budget = Math.max(20, Math.min(300, Math.floor(1_500_000 / Math.max(1, html.length))));
  const linkers = async target => {
    lookups++;
    const { results } = await env.DB.prepare(
      `SELECT url FROM urls WHERE scan_id=? AND is_html=1 AND instr(links, ?) > 0 LIMIT 5`).bind(scan.id, JSON.stringify(target)).all();
    return results.map(x => x.url);
  };
  for (const r of redirectTargets.slice(0, Math.floor(budget / 3))) {
    const src = await linkers(r.url);
    if (src.length) issues[add('internal_link_redirect', r.url, `跳到 ${r.final_url}`) - 1].sources = src;
  }

  // ---- 反查“哪些页面链接到了这个网址” ----
  const priority = { critical: 0, warning: 1, notice: 2 };
  needSources.sort((a, b) => priority[issues[a[0] - 1].sev] - priority[issues[b[0] - 1].sev]);
  for (const [n, target] of needSources) {
    const iss = issues[n - 1];
    if (lookups < budget) {
      iss.sources = await linkers(target);
      if (!iss.sources.length) {
        const r = byUrl.get(target);
        if (r?.in_sitemap) iss.sources = ['（来自 sitemap）'];
        else if (r?.from_url) iss.sources = [r.from_url];
      }
    } else {
      const r = byUrl.get(target);
      iss.sources = r?.from_url ? [r.from_url] : null;
    }
  }

  // ---- 写入 ----
  const stmts = [env.DB.prepare(`DELETE FROM issues WHERE scan_id=?`).bind(scan.id)];
  for (let i = 0; i < issues.length; i += 14) {
    const part = issues.slice(i, i + 14);
    stmts.push(env.DB.prepare(`INSERT INTO issues (scan_id, severity, code, url, detail, sources) VALUES ${part.map(() => '(?,?,?,?,?,?)').join(',')}`)
      .bind(...part.flatMap(x => [scan.id, x.sev, x.code, x.url, x.detail, x.sources?.length ? JSON.stringify(x.sources) : null])));
  }
  const count = s => issues.filter(x => x.sev === s).length;
  const codes = {};
  for (const x of issues) codes[x.code] = (codes[x.code] || 0) + 1;
  const ext = rows.filter(x => x.kind === 'external' && x.state === 'done');
  const summary = {
    critical: count('critical'), warning: count('warning'), notice: count('notice'), codes,
    pages: pages.length, htmlPages: html.length,
    ok200: pages.filter(r => r.status >= 200 && r.status < 300 && !r.redirects).length,
    redirects: pages.filter(r => r.redirects).length,
    err4xx: pages.filter(r => r.status >= 400 && r.status < 500 && r.status !== 429).length,
    rateLimited: pages.filter(r => r.status === 429).length, rateLimitHits: si.rateLimited || 0,
    err5xx: pages.filter(r => r.status >= 500).length,
    failed: pages.filter(r => r.status === 0).length,
    externalChecked: ext.length, externalDead: codes.external_dead || 0,
    deadButtons: html.reduce((a, r) => a + (r.dead_buttons || 0), 0),
    avgMs: html.length ? Math.round(html.reduce((a, r) => a + (r.ms || 0), 0) / html.length) : null,
    sitemapUrls: sm.urlCount || 0, robotsSkipped: robotsSkipped.length,
  };
  stmts.push(env.DB.prepare(`UPDATE scans SET status='done', phase='done', summary=?, finished_at=?, updated_at=?, pages_done=? WHERE id=?`)
    .bind(JSON.stringify(summary), now(), now(), pages.length, scan.id));
  for (let i = 0; i < stmts.length; i += 40) await env.DB.batch(stmts.slice(i, i + 40));

}
