// 网站检测工具 · Worker 入口：网页 + 接口 + 队列消费者 + 定时巡检
import { parseStartUrl, sha256, esc } from './util.js';
import { createScan, handleMessage, kickIfStale, watchdog } from './crawler.js';
import { CATALOG, SEVERITY } from './issues.js';
import { layout, loginPage, botPage, overviewPage, scansPage, progressPage, reportPage, pagesPage } from './ui.js';

const COOKIE = 'sc_auth';
const OWN_MAX = 100000;
const token = env => sha256(`site-checker:${env.DASHBOARD_PASSWORD}`);
function readCookie(req, name) {
  const m = (req.headers.get('cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}
async function authed(req, env) { return !!env.DASHBOARD_PASSWORD && readCookie(req, COOKIE) === await token(env); }
const redirect = loc => new Response(null, { status: 303, headers: { location: loc } });
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const ownSites = env => String(env.OWN_SITES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

function csv(rows) {
  const cell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n');
}
const csvResponse = (name, body) => new Response(body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` } });

async function getScan(env, id) {
  return env.DB.prepare(`SELECT * FROM scans WHERE id=?`).bind(Number(id)).first();
}

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === '/bot') return botPage();
  if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain' } });
  if (path === '/login' && req.method === 'POST') {
    const form = await req.formData();
    if (!env.DASHBOARD_PASSWORD) return loginPage('还没有设置访问密码（DASHBOARD_PASSWORD），请先在部署设置里加上。');
    if (form.get('password') !== env.DASHBOARD_PASSWORD) return loginPage('密码不正确，请重试');
    return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': `${COOKIE}=${await token(env)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000` } });
  }
  if (path === '/logout') return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0` } });
  if (!(await authed(req, env))) {
    if (path.startsWith('/api/')) return json({ error: '请先登录' }, 401);
    return loginPage(env.DASHBOARD_PASSWORD ? '' : '还没有设置访问密码（DASHBOARD_PASSWORD），请先在部署设置里加上。');
  }

  // ---- 总览 ----
  if (path === '/' && req.method === 'GET') {
    const own = ownSites(env);
    const { results: latest } = await env.DB.prepare(
      `SELECT s.* FROM scans s JOIN (SELECT host, MAX(id) id FROM scans WHERE status IN ('done','failed') GROUP BY host) m ON s.id=m.id`).all();
    const { results: active } = await env.DB.prepare(`SELECT * FROM scans WHERE status IN ('queued','running') ORDER BY id`).all();
    const { results: recent } = await env.DB.prepare(`SELECT * FROM scans ORDER BY id DESC LIMIT 20`).all();
    for (const s of active) ctx.waitUntil(kickIfStale(env, s));
    return overviewPage({ ownSites: own, latest, active, recent });
  }
  if (path === '/scans') {
    const { results } = await env.DB.prepare(`SELECT * FROM scans ORDER BY id DESC LIMIT 200`).all();
    return scansPage(results);
  }
  let m;
  if ((m = path.match(/^\/site\/([^/]+)$/))) {
    const host = decodeURIComponent(m[1]).toLowerCase();
    const { results } = await env.DB.prepare(`SELECT * FROM scans WHERE host=? ORDER BY id DESC LIMIT 100`).bind(host).all();
    return scansPage(results, `${host} 的检测记录`);
  }

  // ---- 开始检测 ----
  if (path === '/scan' && req.method === 'POST') {
    const form = await req.formData();
    const u = parseStartUrl(form.get('url'), env.ALLOW_LOCAL === '1');
    if (!u) return layout('网址不对', `<div class="card"><p class="bad">网址格式不对：${esc(form.get('url'))}</p><p><a href="/">返回</a></p></div>`);
    if (/\.workers\.dev$/i.test(u.hostname) && u.hostname === url.hostname) return layout('不能检测自己', `<div class="card"><p>不能检测本工具自己。<a href="/">返回</a></p></div>`);
    // 公司自己的网站不限页面数量（全部页面、全部语言版本）
    const own = ownSites(env).some(h => h.replace(/^www\./, '') === u.hostname.replace(/^www\./, ''));
    const max = own ? OWN_MAX : Math.min(Math.max(Number(form.get('max')) || 500, 20), 2000);
    const id = await createScan(env, u, max);
    return redirect(`/scan/${id}`);
  }
  if (path === '/scan-all' && req.method === 'POST') {
    for (const h of ownSites(env)) await createScan(env, parseStartUrl(h), OWN_MAX);
    return redirect('/');
  }

  // ---- 报告 ----
  if ((m = path.match(/^\/api\/scan\/(\d+)$/))) {
    const s = await getScan(env, m[1]);
    if (!s) return json({ error: 'not found' }, 404);
    ctx.waitUntil(kickIfStale(env, s));
    const { id, host, status, phase, pages_found, pages_done, ext_found, ext_done, error } = s;
    return json({ id, host, status, phase, pages_found, pages_done, ext_found, ext_done, error });
  }
  if ((m = path.match(/^\/scan\/(\d+)$/))) {
    const s = await getScan(env, m[1]);
    if (!s) return layout('没找到', '<p>没有这个检测。</p>');
    if (s.status === 'queued' || s.status === 'running') return progressPage(s);
    const { results } = await env.DB.prepare(`SELECT severity, code, url, detail, sources FROM issues WHERE scan_id=? ORDER BY id`).bind(s.id).all();
    return reportPage(s, results);
  }
  if ((m = path.match(/^\/scan\/(\d+)\/pages$/))) {
    const s = await getScan(env, m[1]);
    if (!s) return layout('没找到', '<p>没有这个检测。</p>');
    const { results } = await env.DB.prepare(`SELECT url, state, skip_reason, status, redirects, final_url, title, noindex, ms, in_sitemap FROM urls WHERE scan_id=? AND kind='internal' ORDER BY (status>=400 OR status=0) DESC, url`).bind(s.id).all();
    return pagesPage(s, results);
  }
  if ((m = path.match(/^\/scan\/(\d+)\/issues\.csv$/))) {
    const s = await getScan(env, m[1]);
    if (!s) return new Response('not found', { status: 404 });
    const { results } = await env.DB.prepare(`SELECT severity, code, url, detail, sources FROM issues WHERE scan_id=? ORDER BY id`).bind(s.id).all();
    const rows = [['严重程度', '问题', '网址', '说明', '出现在这些页面']].concat(results.map(i => {
      let src = []; try { src = JSON.parse(i.sources || '[]'); } catch {}
      return [SEVERITY[i.severity]?.name || i.severity, CATALOG[i.code]?.[1] || i.code, i.url, i.detail, src.join(' ')];
    }));
    return csvResponse(`${s.host}-${s.id}-issues.csv`, csv(rows));
  }
  if ((m = path.match(/^\/scan\/(\d+)\/pages\.csv$/))) {
    const s = await getScan(env, m[1]);
    if (!s) return new Response('not found', { status: 404 });
    const { results } = await env.DB.prepare(`SELECT url, kind, state, skip_reason, status, redirects, final_url, ms, title, description, h1_count, canonical, noindex, in_sitemap, dead_buttons, img_no_alt, error FROM urls WHERE scan_id=? ORDER BY kind DESC, url`).bind(s.id).all();
    const head = ['网址', '类型', '状态', '跳过原因', '状态码', '跳转次数', '最终网址', '响应毫秒', '标题', '描述', 'H1 数', 'canonical', 'noindex', '在 sitemap', '#按钮', '缺 alt 图片', '错误'];
    return csvResponse(`${s.host}-${s.id}-urls.csv`, csv([head, ...results.map(r => [r.url, r.kind === 'internal' ? '站内' : '外部', r.state, r.skip_reason, r.status, r.redirects, r.final_url, r.ms, r.title, r.description, r.h1_count, r.canonical, r.noindex, r.in_sitemap, r.dead_buttons, r.img_no_alt, r.error])]));
  }
  return layout('没找到', '<p>页面不存在。<a href="/">返回总览</a></p>');
}

export default {
  async fetch(req, env, ctx) {
    try { return await route(req, env, ctx); }
    catch (e) { console.error(e?.stack || e); return new Response('出错了：' + (e?.message || e), { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } }); }
  },
  async queue(batch, env) {
    for (const msg of batch.messages) await handleMessage(msg, env);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(watchdog(env));
  },
};
