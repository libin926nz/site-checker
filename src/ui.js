// 页面模板（中文）
import { esc } from './util.js';
import { CATALOG, SEVERITY } from './issues.js';

const CSS = `
*{box-sizing:border-box}body{margin:0;font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#1f2933;background:#f5f7fa}
a{color:#1d5fa8;text-decoration:none}a:hover{text-decoration:underline}
header{background:#12355b;color:#fff;padding:12px 24px;display:flex;align-items:center;gap:20px}
header a{color:#fff}header .brand{font-weight:600;font-size:16px}header nav{margin-left:auto;display:flex;gap:16px}
main{max-width:1200px;margin:0 auto;padding:20px 24px 60px}
h1{font-size:22px;margin:4px 0 12px}h2{font-size:17px;margin:28px 0 10px}
.card{background:#fff;border:1px solid #e1e6ec;border-radius:8px;padding:16px;margin:12px 0}
.row{display:flex;gap:12px;flex-wrap:wrap}
.stat{background:#fff;border:1px solid #e1e6ec;border-radius:8px;padding:10px 14px;min-width:120px}
.stat b{display:block;font-size:22px}.stat span{color:#5f6b7a;font-size:12px}
table{width:100%;border-collapse:collapse;background:#fff}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #eef1f4;vertical-align:top}
th{background:#f0f3f7;font-weight:600;font-size:13px}td.num,th.num{text-align:right}
.url{word-break:break-all}.muted{color:#6b7785}.small{font-size:12px}
.sev{display:inline-block;padding:0 8px;border-radius:10px;color:#fff;font-size:12px;line-height:20px}
.pill{display:inline-block;padding:0 8px;border-radius:10px;background:#eef1f4;font-size:12px}
.ok{color:#1e8449}.bad{color:#c0392b}.warn{color:#b9770e}
input[type=text],input[type=password],select{padding:8px 10px;border:1px solid #c5ced8;border-radius:6px;font-size:14px}
button{padding:8px 16px;border:0;border-radius:6px;background:#1d5fa8;color:#fff;font-size:14px;cursor:pointer}
button.secondary{background:#e8edf3;color:#1f2933}
details{background:#fff;border:1px solid #e1e6ec;border-radius:8px;margin:8px 0}
details>summary{padding:10px 14px;cursor:pointer;list-style:none;display:flex;gap:10px;align-items:center}
details>summary::-webkit-details-marker{display:none}
details .body{padding:0 14px 14px}
.bar{height:8px;background:#e1e6ec;border-radius:4px;overflow:hidden}.bar i{display:block;height:100%;background:#1d5fa8}
.checks td:first-child{width:180px;color:#5f6b7a}
`;

export function layout(title, body, { nav = true } = {}) {
  return new Response(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} · 网站检测</title><style>${CSS}</style></head><body>
<header><a class="brand" href="/">网站检测工具</a>${nav ? '<nav><a href="/">总览</a><a href="/scans">全部检测</a><a href="/logout">退出</a></nav>' : ''}</header>
<main>${body}</main></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

export const fmtTime = ms => ms ? new Date(ms).toLocaleString('zh-CN', { timeZone: 'Pacific/Auckland', hour12: false }).replace(/\//g, '-') : '';
const sevBadge = s => `<span class="sev" style="background:${SEVERITY[s].color}">${SEVERITY[s].name}</span>`;
const PHASE = { init: '检查 robots 和基础设置', sitemap: '读取 sitemap', crawl: '爬取站内页面', external: '检查外部链接', finalize: '汇总问题', done: '完成' };
const STATUS = { queued: '排队中', running: '检测中', done: '完成', failed: '失败' };
const statusHtml = s => `<span class="${s.status === 'done' ? 'ok' : s.status === 'failed' ? 'bad' : 'warn'}">${STATUS[s.status] || s.status}</span>`;
const sum = s => { try { return JSON.parse(s.summary || '{}'); } catch { return {}; } };

export function loginPage(msg) {
  return layout('登录', `<div class="card" style="max-width:380px;margin:60px auto">
<h1>请输入访问密码</h1>${msg ? `<p class="bad">${esc(msg)}</p>` : ''}
<form method="post" action="/login"><p><input type="password" name="password" autofocus style="width:100%"></p><button>进入</button></form></div>`, { nav: false });
}

export function botPage() {
  return layout('关于检测工具', `<h1>WestShoreSiteChecker</h1><div class="card"><p>这是 West Shore 内部使用的网站技术检测工具，用来检查网页状态码、死链和基础 SEO 设置。</p>
<p>它遵守 robots.txt，每个网站同一时间只开一个连接、速度很慢，只读取公开页面，不提交任何表单。</p>
<p>如果你希望它不要访问你的网站，在 robots.txt 里加上：<br><code>User-agent: WestShoreSiteChecker<br>Disallow: /</code></p></div>`, { nav: false });
}

function scanForm(ownSites) {
  return `<div class="card"><form method="post" action="/scan" class="row" style="align-items:center">
<input type="text" name="url" placeholder="输入网址，例如 childcarefurniture.co.nz" style="flex:1;min-width:260px" required>
<select name="max"><option value="100">最多 100 个网址</option><option value="300">最多 300 个网址</option><option value="500" selected>最多 500 个网址</option><option value="1000">最多 1000 个网址</option></select>
<button>开始检测</button></form>
<p class="small muted">工具会从首页和 sitemap 出发，爬遍同一域名下的页面（遵守 robots.txt，不提交任何表单），检查状态码、死链、404、跳转、标题和描述、H1、canonical、noindex、sitemap、“#”按钮等。公司自己的网站不限数量，会检查全部页面和全部语言版本；其他网站按上面选的数量。500 个网址大约 10 分钟，可以关掉页面稍后再看。</p>
${ownSites.length ? `<form method="post" action="/scan-all" onsubmit="return confirm('把 ${ownSites.length} 个公司网站全部重新检测一遍？会逐个排队进行。')"><button class="secondary">全部公司网站重新检测</button></form>` : ''}
</div>`;
}

function progressCell(s) {
  if (s.error && (s.status === 'queued' || s.status === 'running')) return `<span class="warn small">${esc(s.error)}</span>`;
  if (s.status === 'queued') return '<span class="muted">排队中</span>';
  if (s.status !== 'running') return '';
  const pct = s.phase === 'crawl' && s.pages_found ? Math.round(100 * s.pages_done / s.pages_found) : s.phase === 'external' && s.ext_found ? Math.round(100 * s.ext_done / s.ext_found) : 0;
  return `${PHASE[s.phase] || s.phase}${s.phase === 'crawl' ? `（${s.pages_done}/${s.pages_found}）` : s.phase === 'external' ? `（${s.ext_done}/${s.ext_found}）` : ''}<div class="bar"><i style="width:${pct}%"></i></div>`;
}

export function overviewPage({ ownSites, latest, active, recent }) {
  const latestByHost = new Map(latest.map(s => [s.host.replace(/^www\./, ''), s]));
  const rows = ownSites.map(h => {
    const s = latestByHost.get(h.replace(/^www\./, ''));
    if (!s) return `<tr><td><b>${esc(h)}</b></td><td colspan="9" class="muted">还没有检测记录</td></tr>`;
    const m = sum(s);
    if (s.status === 'failed') return `<tr><td><a href="/scan/${s.id}"><b>${esc(h)}</b></a></td><td class="small">${fmtTime(s.finished_at || s.created_at)}</td><td colspan="8" class="bad small">${esc(s.error || '失败')}</td></tr>`;
    const c = m.codes || {};
    return `<tr><td><a href="/scan/${s.id}"><b>${esc(h)}</b></a></td><td class="small">${fmtTime(s.finished_at)}</td>
<td class="num">${m.pages ?? ''}</td><td class="num ${m.err4xx ? 'bad' : ''}">${m.err4xx ?? ''}</td><td class="num ${(m.err5xx + m.failed) ? 'bad' : ''}">${(m.err5xx || 0) + (m.failed || 0)}</td>
<td class="num ${m.externalDead ? 'warn' : ''}">${m.externalDead ?? ''}</td><td class="num">${c.dead_button || 0}</td>
<td class="num"><b style="color:${SEVERITY.critical.color}">${m.critical}</b></td><td class="num" style="color:${SEVERITY.warning.color}">${m.warning}</td><td class="small">${topIssues(m)}</td></tr>`;
  }).join('');
  return layout('总览', `<h1>网站检测总览</h1>${scanForm(ownSites)}
${active.length ? `<h2>正在进行</h2><table><tr><th>网站</th><th>开始时间</th><th>进度</th></tr>${active.map(s => `<tr><td><a href="/scan/${s.id}">${esc(s.host)}</a></td><td class="small">${fmtTime(s.started_at || s.created_at)}</td><td>${progressCell(s)}</td></tr>`).join('')}</table>` : ''}
<h2>公司网站最新结果</h2>
<table><tr><th>网站</th><th>检测时间</th><th class="num">网址数</th><th class="num">4xx</th><th class="num">5xx/打不开</th><th class="num">外部死链</th><th class="num">“#”按钮页面</th><th class="num">严重</th><th class="num">警告</th><th>主要问题</th></tr>${rows}</table>
<p class="small muted">“4xx”“5xx/打不开”是站内网址的数量；“严重”“警告”是问题条数，点网站名看完整报告。</p>
<h2>最近的检测</h2>${scanTable(recent)}`);
}

function topIssues(m) {
  const codes = Object.entries(m.codes || {}).filter(([c]) => CATALOG[c] && CATALOG[c][0] !== 'notice')
    .sort((a, b) => SEVERITY[CATALOG[a[0]][0]].order - SEVERITY[CATALOG[b[0]][0]].order || b[1] - a[1]).slice(0, 3);
  return codes.map(([c, n]) => `${esc(CATALOG[c][1])}（${n}）`).join('；');
}

export function scanTable(list) {
  if (!list.length) return '<p class="muted">还没有检测记录。</p>';
  return `<table><tr><th>#</th><th>网站</th><th>时间</th><th>状态</th><th class="num">网址数</th><th class="num">严重</th><th class="num">警告</th><th class="num">提示</th></tr>${list.map(s => {
    const m = sum(s);
    return `<tr><td><a href="/scan/${s.id}">${s.id}</a></td><td><a href="/site/${esc(s.host)}">${esc(s.host)}</a></td><td class="small">${fmtTime(s.created_at)}</td><td>${statusHtml(s)} ${progressCell(s)}</td>
<td class="num">${m.pages ?? s.pages_done ?? ''}</td><td class="num">${m.critical ?? ''}</td><td class="num">${m.warning ?? ''}</td><td class="num">${m.notice ?? ''}</td></tr>`;
  }).join('')}</table>`;
}

export function scansPage(list, title = '全部检测') {
  return layout(title, `<h1>${esc(title)}</h1>${scanTable(list)}`);
}

export function progressPage(s) {
  return layout(`检测中 ${s.host}`, `<h1>${esc(s.host)}</h1><div class="card" id="prog">
<p>状态：<b id="st">${STATUS[s.status]}</b> · <span id="ph">${PHASE[s.phase] || ''}</span></p>
<div class="bar"><i id="bar" style="width:0"></i></div>
<p class="small muted" id="cnt"></p>
${s.error ? `<p class="warn">${esc(s.error)}</p>` : ''}<p class="small muted">检测在服务器上进行，可以关掉这个页面，稍后在总览里看结果。</p></div>
<script>
const P=${JSON.stringify(PHASE)};const S=${JSON.stringify(STATUS)};
async function tick(){try{const r=await fetch('/api/scan/${s.id}');const d=await r.json();
document.getElementById('st').textContent=S[d.status]||d.status;document.getElementById('ph').textContent=P[d.phase]||'';
let pct=0,txt='';if(d.phase==='crawl'){pct=d.pages_found?100*d.pages_done/d.pages_found:0;txt='站内网址 '+d.pages_done+' / '+d.pages_found;}
else if(d.phase==='external'){pct=d.ext_found?100*d.ext_done/d.ext_found:0;txt='站内网址 '+d.pages_done+' 个已完成；外部链接 '+d.ext_done+' / '+d.ext_found;}
else if(d.status==='queued'){txt='前面还有检测在进行，轮到时会自动开始';}
document.getElementById('bar').style.width=pct+'%';document.getElementById('cnt').textContent=txt;
if(d.status==='done'||d.status==='failed'){location.reload();return;}}catch(e){}setTimeout(tick,4000);}
tick();
</script>`);
}

export function reportPage(s, issues, extra) {
  const m = sum(s);
  const si = (() => { try { return JSON.parse(s.site_info || '{}'); } catch { return {}; } })();
  const dur = s.finished_at && s.started_at ? Math.max(1, Math.round((s.finished_at - s.started_at) / 60000)) : null;
  const head = `<h1>${esc(s.host)} 检测报告</h1>
<p class="muted">起始网址 <a class="url" href="${esc(s.start_url)}" target="_blank" rel="noopener">${esc(s.start_url)}</a> · ${fmtTime(s.finished_at || s.created_at)}${dur ? ` · 用时约 ${dur} 分钟` : ''} · ${statusHtml(s)}
 · <a href="/site/${esc(s.host)}">历史记录</a></p>`;
  if (s.status === 'failed') {
    return layout(`${s.host} 检测失败`, `${head}<div class="card"><p class="bad"><b>检测没有完成：</b>${esc(s.error || '')}</p>${basicChecks(si)}</div>`);
  }
  const stats = [
    ['检查的站内网址', m.pages], ['正常（200）', m.ok200], ['会跳转', m.redirects], ['4xx（含 404）', m.err4xx, m.err4xx ? 'bad' : ''],
    ['5xx / 打不开', (m.err5xx || 0) + (m.failed || 0), (m.err5xx + m.failed) ? 'bad' : ''], ['检查的外部链接', m.externalChecked], ['外部死链', m.externalDead, m.externalDead ? 'warn' : ''],
    ['“#”空按钮', m.deadButtons, m.deadButtons ? 'warn' : ''], ...(m.rateLimitHits ? [['被限流（429）次数', m.rateLimitHits, 'warn']] : []), ['平均响应', m.avgMs != null ? (m.avgMs / 1000).toFixed(1) + ' 秒' : '—'],
  ].map(([k, v, c]) => `<div class="stat"><b class="${c || ''}">${v ?? '—'}</b><span>${k}</span></div>`).join('');
  const sevStats = ['critical', 'warning', 'notice'].map(k => `<div class="stat"><b style="color:${SEVERITY[k].color}">${m[k] ?? 0}</b><span>${SEVERITY[k].name}问题</span></div>`).join('');

  const groups = new Map();
  for (const i of issues) { if (!groups.has(i.code)) groups.set(i.code, []); groups.get(i.code).push(i); }
  const sorted = [...groups.entries()].sort((a, b) => SEVERITY[CATALOG[a[0]]?.[0] || 'notice'].order - SEVERITY[CATALOG[b[0]]?.[0] || 'notice'].order || b[1].length - a[1].length);
  const LIMIT = 200;
  const blocks = sorted.map(([code, list]) => {
    const [sev, title, why] = CATALOG[code] || ['notice', code, ''];
    const hasSrc = list.some(i => i.sources);
    const rows = list.slice(0, LIMIT).map(i => {
      let src = []; try { src = JSON.parse(i.sources || '[]'); } catch {}
      return `<tr><td class="url">${i.url ? (i.url.startsWith('http') ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.url)}</a>` : esc(i.url)) : '—'}</td><td>${esc(i.detail || '')}</td>${hasSrc ? `<td class="url small">${src.map(u => u.startsWith('http') ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>` : esc(u)).join('<br>')}</td>` : ''}</tr>`;
    }).join('');
    return `<details${sev === 'critical' ? ' open' : ''}><summary>${sevBadge(sev)} <b>${esc(title)}</b> <span class="pill">${list.length}</span></summary><div class="body">
<p class="small muted">${esc(why)}</p><table><tr><th>网址</th><th>说明</th>${hasSrc ? '<th>出现在这些页面</th>' : ''}</tr>${rows}</table>
${list.length > LIMIT ? `<p class="small muted">只显示前 ${LIMIT} 条，完整清单请下载 CSV。</p>` : ''}</div></details>`;
  }).join('');

  return layout(`${s.host} 检测报告`, `${head}
<div class="row">${sevStats}</div><div class="row" style="margin-top:12px">${stats}</div>
<p><a href="/scan/${s.id}/pages">查看全部网址和状态码</a> · <a href="/scan/${s.id}/issues.csv">下载问题清单 CSV</a> · <a href="/scan/${s.id}/pages.csv">下载网址清单 CSV</a></p>
<h2>基础设置</h2><div class="card">${basicChecks(si)}</div>
<h2>问题清单（按严重程度）</h2>${blocks || '<p class="ok">没有发现问题。</p>'}
${extra || ''}`);
}

function basicChecks(si) {
  if (!si.origin) return '<p class="muted">没有基础检查数据。</p>';
  const y = (ok, t) => `<span class="${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'}</span> ${esc(t)}`;
  const r = si.robots || {};
  const sm = si.sitemap || {};
  const p = si.probe404 || {};
  const h = si.httpCheck || {};
  const w = si.wwwCheck || {};
  const rows = [
    ['首页', si.home ? `${si.home.status || si.home.error}${si.home.redirects ? `，跳到 ${si.home.finalUrl}` : ''}` : ''],
    ['robots.txt', r.status === 200 && r.text ? y(!r.blocksGoogle, r.blocksGoogle ? '存在，但禁止了 Google 抓取全站' : `存在${r.sitemaps?.length ? `，写了 ${r.sitemaps.length} 个 sitemap` : '，没写 sitemap'}`) : y(false, `没有（状态码 ${r.status || r.error || '—'}）`)],
    ['sitemap', sm.found?.length ? y(true, `找到 ${sm.found.length} 个 sitemap 文件，共 ${sm.urlCount} 个网址${sm.outsideHost ? `（其中 ${sm.outsideHost} 个不是本域名）` : ''}${sm.errors?.length ? `；${sm.errors.length} 个 sitemap 文件打不开` : ''}`) : y(false, '没有找到')],
    ['不存在的网址', p.status ? y(p.status === 404 || p.status === 410, `返回 ${p.status}${p.redirects ? `（先跳到 ${p.finalUrl}）` : ''}`) : esc(p.error || '—')],
    ['http → https', h.status ? y(String(h.finalUrl || '').startsWith('https://'), String(h.finalUrl || '').startsWith('https://') ? `会跳到 ${h.finalUrl}` : `停留在 ${h.finalUrl}（${h.status}）`) : esc(h.error || '—')],
    [`${w.host || 'www'} 版本`, w.status ? y(w.redirects > 0 || w.status >= 400, w.redirects ? `会跳到 ${w.finalUrl}` : `直接返回 ${w.status}`) : `<span class="muted">打不开（${esc(w.error || '')}），一般表示没有配置这个版本</span>`],
  ];
  return `<table class="checks">${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}</table>`;
}

export function pagesPage(s, rows) {
  const st = r => r.state === 'skipped' ? `<span class="muted">没检查（${{ robots: 'robots 屏蔽', system: 'Cloudflare 系统地址', crashed: '检测工具多次中断' }[r.skip_reason] || '可能改变网站数据的链接'}）</span>` :
    r.status === 0 ? `<span class="bad">打不开</span>` : `<span class="${r.status >= 400 ? 'bad' : r.status >= 300 || r.redirects ? 'warn' : 'ok'}">${r.status ?? ''}${r.redirects ? ` · 跳 ${r.redirects} 次` : ''}</span>`;
  return layout(`${s.host} 全部网址`, `<h1>${esc(s.host)} 全部站内网址</h1><p><a href="/scan/${s.id}">← 返回报告</a> · <a href="/scan/${s.id}/pages.csv">下载 CSV</a></p>
<table><tr><th>网址</th><th>状态</th><th>标题</th><th class="num">响应</th><th>sitemap</th></tr>${rows.map(r => `<tr><td class="url small"><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a>${r.redirects ? `<br><span class="muted">→ ${esc(r.final_url)}</span>` : ''}</td>
<td>${st(r)}</td><td class="small">${esc(r.title || '')}${r.noindex ? ' <span class="pill">noindex</span>' : ''}</td><td class="num small">${r.ms ? (r.ms / 1000).toFixed(1) + 's' : ''}</td><td>${r.in_sitemap ? '✓' : ''}</td></tr>`).join('')}</table>`);
}
