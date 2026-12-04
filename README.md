# 碰个头 · Meet Halfway

从每个人真实的出发位置出发，用公共交通门到门耗时，找一个"对大家都刚好"的会合地点。不是几何中点，也不编造分钟数。

- 2–6 人、同一城市、公交/地铁/步行
- 支持单人录入与**临时匿名协作房间**（纯内存 2 小时自动销毁，成员互不可见具体出发坐标与上车站）
- 支持**快速模式**（先评估 5 个热门候选）与同出发时段 10 分钟短时算路缓存
- 三种排序：公平优先（60% 最长耗时 + 30% 路程差 + 10% 平均）、省时优先、兴趣优先
- 剔除"对所有人都更慢"的候选；任何人无可用路线，整个地点不入选
- 位置只在本页内存；分享文本不含起点、坐标和路线细节

## 快速开始

要求 Node.js **22.9 及以上**（用到 `--env-file-if-exists` 与 `AbortSignal.any`）。

```bash
npm install          # 没有运行时依赖，此步可跳过
```

在项目根目录创建 `.env`：

```ini
AMAP_WEB_SERVICE_KEY=你的高德Web服务密钥
```

启动：

```bash
npm start
# 碰个头已启动 http://127.0.0.1:4173
```

密钥只在服务端使用，不会下发到浏览器。没有密钥时页面仍可打开，但不会搜索地址、算路或生成真实地图，也不会展示演示数据。

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm start` | 启动本地服务（读取 `.env`） |
| `npm test` | 93 项单元与接口测试 |
| `npm run check` | 语法检查 + 全部单测 |
| `npm run e2e` | 启动真实/替身两个服务，跑 80 项浏览器断言 |

`npm run e2e` 需要 Python 3 与 Playwright 包：

```bash
python -m pip install playwright
```

脚本使用系统已安装的 Chrome（`tests/browser_check.py` 里写死了路径），**不需要** `playwright install` 下载浏览器内核。e2e 全程使用替身供应商，不消耗高德配额。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `4173` | 监听端口 |
| `HOST` | `127.0.0.1` | 绑定地址；本机/反代同机用 `127.0.0.1`，容器云平台设为 `0.0.0.0` |
| `AMAP_WEB_SERVICE_KEY` | 无 | 高德 Web 服务密钥；也可用 `AMAP_KEY` |
| `AMAP_STATIC_BASE` | `https://restapi.amap.com` | 静态图上游地址，测试时指向替身 |
| `STATICMAP_CACHE_DIR` | `.cache/staticmap` | 静态图磁盘缓存目录，需可写 |
| `ALLOWED_HOSTS` | 空 | 逗号分隔的域名；为空时只允许 `127.0.0.1` / `localhost` |
| `PUBLIC_ORIGIN` | 空 | 对外站点完整源，如 `https://meethalfway.cn` |
| `TRUST_PROXY` | `false` | 设为 `true` 时从非本机内网反代读取 `X-Forwarded-For` 做按 IP 限流 |
| `ACCESS_CODE` | 空 | 可选分享口令；设置后前端会显示口令输入框，未输入正确口令无法调用地图接口 |
| `RATE_LIMIT_PER_MIN` | `60` | 单 IP 每分钟 API 请求上限 |
| `DAILY_PLAN_BUDGET` | `0` | 每日规划次数上限；`0` 表示不限。建议设为「高德日配额 ÷ 120」，到 80% 打 `quota_warning` 日志，用完后返回明确文案 |

## 隐私边界

- 精确坐标只存在于请求处理期间的内存，不写数据库、不落盘。
- 静态图走 `POST /api/staticmap`，坐标不进 URL；失败日志只记缓存键前缀、缩放级别、点数与上游错误码。
- 静态图会按坐标哈希缓存 PNG 最多 7 天以节省上游额度；缓存不含文字地址，超期自动清理，目录可用 `STATICMAP_CACHE_DIR` 指定。
- 反向代理需关闭 `/api/*` 的查询串日志（本项目已不再把坐标放进查询串）。
- 浏览器 `localStorage` 只保存兴趣、时长上限、步行/换乘上限、策略、出发时间与上次输入的城市名，不含姓名、地址、坐标。
- 分享与下载文本不含起点、站点、坐标与路线明细。
- 导航链接会打开高德并携带该成员起点，页面中有明确提示。

## 目录结构

```
core.mjs             纯函数：公平成本、排序、校验、地图链接、分享文本
route-service.mjs    高德适配层：坐标转换、POI 归一化、路线归一化、全局限速与短时缓存
rooms.mjs            临时匿名协作房间内存存储与严格隐私脱敏视图
server.mjs           HTTP 服务：静态资源、API、房间路由、并发与限流、静态图缓存
app.mjs              前端：状态、渲染、交互（原生 ESM，无构建步骤）
index.html           页面骨架
styles.css           样式
tests/               单元、接口、浏览器验收脚本
docs/优化规划.md      上线阻断清单与排期
```

## 生产部署要点

1. 单台 Linux + Node 22 + Caddy/Nginx 反向代理；服务只监听 `127.0.0.1`。
2. 设置 `ALLOWED_HOSTS=你的域名`、`PUBLIC_ORIGIN=https://你的域名`。
3. `STATICMAP_CACHE_DIR` 指向可写目录（如 `/var/cache/meethalfway`）。
4. 反向代理负责 TLS、HSTS、gzip/zstd 与 http→https 跳转；透传 `X-Forwarded-For`。
5. 单实例即可。多实例会让内存中的 token、并发计数与限流失效，需要先引入共享存储。
6. 高德侧设置 key 的 IP 白名单为服务器出口 IP，并确认套餐配额与商用条款。

单次规划约 80–160 次上游调用；公开前务必按 `日配额 ÷ 120` 估算每日可承接的规划次数，并设置 `DAILY_PLAN_BUDGET` 做兜底。

完整的 Caddy、systemd、发布与回滚步骤见 [`deploy/README.md`](deploy/README.md)。

### 云平台一键部署（Zeabur / Railway / Render / Fly.io）

1. 将本仓库推送到 GitHub 后在云平台关联仓库，启动命令保持 `npm start`。
2. 在平台环境变量中配置：
   - `HOST=0.0.0.0`、`TRUST_PROXY=true`
   - `AMAP_WEB_SERVICE_KEY=<你的高德 Web 服务密钥>`
   - `ALLOWED_HOSTS=<平台分配域名>`、`PUBLIC_ORIGIN=https://<平台分配域名>`
   - `DAILY_PLAN_BUDGET=40`（按高德日配额估算），以及可选 `ACCESS_CODE=<分享口令>` 防止陌生爬虫消耗额度。

## 已知限制

- 仅支持同一城市；跨城火车、打车、骑行不参与计算。
- 2–6 人；没有账号体系与远程邀请房间，成员位置需本人授权或代为录入。
- 真实地图是服务端代理的静态图，不含实时路况，不能缩放拖拽。
- 时间来自地图估算，不含临时拥堵、安检、找入口等现场变量。
- 结果只比较本次检索到的候选，不代表全市最优。

## 上线计划

公开上线的阻断项、部署选型、合规清单与 Go/No-Go 门禁见 [`docs/优化规划.md`](docs/优化规划.md)。
