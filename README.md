# 网站检测工具（site-checker）

输入任意网址，工具会爬遍同一域名下的页面，检查技术性 SEO 问题，出一份按严重程度排序的中文报告。

- 网页地址：https://site-checker.libin926nz.workers.dev （需要访问密码）
- 运行在 Cloudflare：Worker（网页 + 接口）+ Queues（分批爬取）+ D1（数据库 `site-checker`）+ 每 2 分钟一次的巡检

## 第一版检查什么

| 类别 | 检查项 |
| --- | --- |
| 状态码 | 4xx（含 404）、5xx、打不开/超时、跳转死循环、多次跳转 |
| 死链 | 站内死链、外部死链，并列出是哪些页面链接了它 |
| 404 设置 | 随便输一个不存在的网址，是否真的返回 404（软 404） |
| 收录设置 | robots.txt、sitemap（坏网址、跳转网址、noindex 页面、漏放的页面）、canonical、noindex |
| 页面基础 | title 缺失/重复/过长、description 缺失/重复/过长、H1 缺失/多个、图片缺 alt |
| 按钮 | 指向 `#`、空地址、`javascript:void(0)` 的链接和按钮 |
| 安全 | http 是否跳到 https、www 与非 www 是否统一、HTTPS 页面引用 http 资源 |
| 速度 | 服务器响应超过 3 秒（不是完整页面加载速度，PageSpeed 在第二版） |

## 爬取规则

- 遵守 robots.txt；User-Agent 是 `WestShoreSiteChecker/1.0`，说明页在 `/bot`
- 同一网站一次只处理 3 个页面，处理完再继续，速度很慢，不会给网站造成压力
- 不访问可能改变网站数据的链接（加入购物车、退出登录、wp-admin 等），不提交任何表单
- 每次默认最多 500 个站内网址、300 个外部链接

## 部署

推送到 `main` 会自动运行 GitHub Actions「部署」：建表、建队列、部署 Worker、设置访问密码。

需要的 GitHub Secrets：

- `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`
- `DASHBOARD_PASSWORD`：网页访问密码（改了以后重新运行一次「部署」即可生效）

## 本地调试

```bash
npm install
printf 'DASHBOARD_PASSWORD=test\nALLOW_LOCAL=1\n' > .dev.vars
npx wrangler d1 execute site-checker --local --file schema.sql
npx wrangler dev
```

## 文件说明

- `src/index.js`：网页路由、登录、接口
- `src/crawler.js`：检测流程（init → sitemap → crawl → external → finalize）
- `src/fetcher.js`：抓取网址、跟随跳转、解析 HTML
- `src/issues.js`：问题目录（中文说明）和汇总规则
- `src/ui.js`：页面模板
- `schema.sql`：数据库结构
