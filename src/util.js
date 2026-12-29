// 通用小工具：网址规范化、站内判断、robots.txt 解析、不安全链接过滤

export const UA_TOKEN = 'WestShoreSiteChecker';
export function userAgent(env) {
  const home = env.PUBLIC_URL || 'https://site-checker.libin926nz.workers.dev';
  return `Mozilla/5.0 (compatible; ${UA_TOKEN}/1.0; +${home}/bot)`;
}

export const now = () => Date.now();

// 把用户输入变成一个可用的起始网址
export function parseStartUrl(input, allowLocal = false) {
  let s = String(input || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (!allowLocal && !u.hostname.includes('.')) return null;
  if (!allowLocal && /^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)) return null;
  u.hash = '';
  if (!u.pathname) u.pathname = '/';
  return u;
}

// 去掉 www. 用来判断“同一个网站”
export const bareHost = h => String(h || '').toLowerCase().replace(/^www\./, '');

export function isInternal(url, host) {
  try { return bareHost(new URL(url).hostname) === bareHost(host); } catch { return false; }
}

// 广告和统计用的跟踪参数：去掉后再比较，避免同一页面被当成很多个
const TRACKING = /^(utm_[a-z]+|gad_[a-z]+|gclid|gbraid|wbraid|fbclid|msclkid|srsltid|_gl|_ga|mc_cid|mc_eid|yclid|ttclid|li_fat_id)$/i;
export function stripTracking(u) {
  let hit = false;
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) { u.searchParams.delete(k); hit = true; }
  if (hit && ![...u.searchParams.keys()].length) u.search = '';
  return hit;
}

// 解析页面上的 href，返回规范化后的绝对网址；不是 http(s) 的返回 null
export function normalizeLink(href, base, onTracking) {
  if (href == null) return null;
  const h = String(href).trim();
  if (!h || h.startsWith('#')) return null;
  if (/^(mailto|tel|sms|javascript|data|whatsapp|skype|viber|fax|callto|about|blob):/i.test(h)) return null;
  let u;
  try { u = new URL(h, base); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
  if (u.search && stripTracking(u) && onTracking) onTracking();
  return u.toString();
}

// “死按钮”：href 为 #、空、javascript: 之类，点了不会去任何地方
export function isDeadHref(href) {
  if (href == null) return false;           // 没有 href 的 <a> 不算（常见于锚点、JS 组件）
  const h = String(href).trim().toLowerCase();
  if (h === '' || h === '#' || h === '#!' || h === '#0') return true;
  if (/^javascript:\s*(void\s*\(?\s*0?\s*\)?\s*;?|;?|\(\s*\)\s*;?)$/.test(h)) return true;
  return false;
}

// 这些链接点了可能会改变网站上的东西（加购物车、退出登录等），检测工具一律不访问
const UNSAFE = [
  /[?&](add-to-cart|add_to_wishlist|remove_item|undo_item|action|_wpnonce|replytocom|wc-ajax|customer-logout)=/i,
  /\/wp-login\.php/i, /\/wp-admin\//i, /\/wp-json\//i, /\/xmlrpc\.php/i,
  /\/(cart|checkout|my-account|logout|log-out|sign-out|login)\/?(\?|$)/i,
  /\/feed\/?$/i, /\/comments\/feed/i, /\/trackback\/?$/i,
  /[?&](s|share|print|orderby|filter_[a-z_]+)=/i,
];
export function unsafeReason(url) {
  if (/\/cdn-cgi\//i.test(url)) return 'system';   // Cloudflare 系统地址（如邮箱保护），不是真页面
  return UNSAFE.some(re => re.test(url)) ? 'unsafe' : null;
}

// 不需要当网页解析、只看能不能打开的文件
export const ASSET_RE = /\.(pdf|jpe?g|png|gif|webp|svg|ico|zip|rar|7z|docx?|xlsx?|pptx?|mp4|mp3|mov|avi|webm|woff2?|ttf|eot|css|js|json|xml|txt|csv)(\?|$)/i;

export async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- robots.txt ----------
// 返回 { groups:[{agents:[],rules:[{allow,path}]}], sitemaps:[] }
export function parseRobots(text) {
  const groups = []; const sitemaps = [];
  let cur = null; let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([a-zA-Z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(); const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (cur) cur.rules.push({ allow: key === 'allow', path: val });
      lastWasAgent = false;
    } else if (key === 'sitemap') {
      sitemaps.push(val);
    } else {
      lastWasAgent = false;
    }
  }
  return { groups, sitemaps };
}

function groupFor(robots, agent) {
  const a = agent.toLowerCase();
  const specific = robots.groups.filter(g => g.agents.some(x => x !== '*' && a.includes(x)));
  if (specific.length) return specific.flatMap(g => g.rules);
  return robots.groups.filter(g => g.agents.includes('*')).flatMap(g => g.rules);
}

function ruleMatches(path, rulePath) {
  if (rulePath === '') return false;
  const anchored = rulePath.endsWith('$');
  const body = anchored ? rulePath.slice(0, -1) : rulePath;
  const re = new RegExp('^' + body.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (anchored ? '$' : ''));
  return re.test(path);
}

// 按 Google 的规则：匹配路径最长的那条生效，一样长时 Allow 优先
export function robotsAllowed(robots, agent, url) {
  if (!robots) return true;
  let path;
  try { const u = new URL(url); path = u.pathname + u.search; } catch { return true; }
  let best = null;
  for (const r of groupFor(robots, agent)) {
    if (!ruleMatches(path, r.path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}
