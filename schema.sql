-- 网站检测工具 · 数据库结构（D1）
-- 每次部署都会执行；只用 IF NOT EXISTS，已有数据不会被清掉。

CREATE TABLE IF NOT EXISTS scans (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  host          TEXT NOT NULL,            -- 被检测网站的域名，如 childcarefurniture.co.nz
  start_url     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued',  -- queued / running / done / failed
  phase         TEXT NOT NULL DEFAULT 'init',    -- init / crawl / external / finalize / done
  max_pages     INTEGER NOT NULL DEFAULT 500,
  chain         TEXT,                     -- 当前处理链的令牌，防止同一个检测被重复处理
  created_at    INTEGER NOT NULL,         -- 毫秒时间戳
  started_at    INTEGER,
  finished_at   INTEGER,
  updated_at    INTEGER,
  pages_found   INTEGER NOT NULL DEFAULT 0,
  pages_done    INTEGER NOT NULL DEFAULT 0,
  ext_found     INTEGER NOT NULL DEFAULT 0,
  ext_done      INTEGER NOT NULL DEFAULT 0,
  site_info     TEXT,                     -- JSON：robots、sitemap、软 404、http/https、www 检查结果
  summary       TEXT,                     -- JSON：各严重程度问题数等
  error         TEXT
);
CREATE INDEX IF NOT EXISTS scans_host ON scans(host, created_at);
CREATE INDEX IF NOT EXISTS scans_status ON scans(status);

-- 检测中发现的每一个网址（站内页面或外部链接）
CREATE TABLE IF NOT EXISTS urls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id       INTEGER NOT NULL,
  url           TEXT NOT NULL,
  kind          TEXT NOT NULL,            -- internal / external
  state         TEXT NOT NULL DEFAULT 'pending',  -- pending / working / done / skipped
  lease         INTEGER,                  -- 开始处理的时间（毫秒）
  attempts      INTEGER NOT NULL DEFAULT 0,
  depth         INTEGER NOT NULL DEFAULT 0,
  in_sitemap    INTEGER NOT NULL DEFAULT 0,
  from_url      TEXT,                     -- 第一次在哪个页面上发现它
  skip_reason   TEXT,                     -- robots / limit / unsafe
  status        INTEGER,                  -- 最终 HTTP 状态码；0 = 打不开
  final_url     TEXT,
  redirects     INTEGER,
  chain         TEXT,                     -- JSON：跳转链 [{url,status}]
  ms            INTEGER,                  -- 响应时间
  ctype         TEXT,
  error         TEXT,
  is_html       INTEGER,
  title         TEXT,
  description   TEXT,
  h1_count      INTEGER,
  h1            TEXT,
  canonical     TEXT,
  noindex       INTEGER,
  soft404       INTEGER,
  links         TEXT,                     -- JSON：页面上的链接（去重后），用来反查“哪个页面链接到了死链”
  dead_buttons  INTEGER,
  dead_samples  TEXT,                     -- JSON：指向 # 或空链接的文字样本
  img_total     INTEGER,
  img_no_alt    INTEGER,
  mixed         TEXT,                     -- JSON：HTTPS 页面里引用的 http:// 资源
  http_links    INTEGER,                  -- 站内链接写成 http:// 的数量
  tracking_links INTEGER,                 -- 站内链接带广告跟踪参数的数量
  UNIQUE(scan_id, url)
);
CREATE INDEX IF NOT EXISTS urls_queue ON urls(scan_id, kind, state, depth, id);

-- 汇总出来的问题清单
CREATE TABLE IF NOT EXISTS issues (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id   INTEGER NOT NULL,
  severity  TEXT NOT NULL,                -- critical / warning / notice
  code      TEXT NOT NULL,
  url       TEXT,
  detail    TEXT,
  sources   TEXT                          -- JSON：链接到这个网址的页面（最多 5 个）
);
CREATE INDEX IF NOT EXISTS issues_scan ON issues(scan_id, severity, code);
