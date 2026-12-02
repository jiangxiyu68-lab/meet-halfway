# 部署手册（单机 Caddy + systemd）

目标形态：一台 2C2G 境内轻量云，Node 只监听 `127.0.0.1:4173`，Caddy 负责 80/443 与自动 HTTPS。
**境内服务器必须先完成 ICP 备案，否则 80/443 会被拦截；备案前只能用 IP + 高位端口做内测。**

## 1. 首次准备

```bash
# Ubuntu 24.04，安装 Node 22 与 Caddy（Caddy 建议用官方 apt 源）
node -v   # 须 >= 22.9
caddy version

sudo useradd --system --create-home --home-dir /srv/meet-halfway --shell /usr/sbin/nologin meethalfway
sudo mkdir -p /srv/meet-halfway/{releases,src} /var/lib/meet-halfway/staticmap /var/log/caddy
sudo chown -R meethalfway:meethalfway /srv/meet-halfway /var/lib/meet-halfway

# 仓库需先推到可访问的 git 源；没有远端时改用 rsync 上传整个目录
sudo -u meethalfway git clone <你的仓库地址> /srv/meet-halfway/src
```

## 2. 配置密钥与环境变量

```bash
sudo cp /srv/meet-halfway/src/.env.example /etc/meet-halfway.env
sudo nano /etc/meet-halfway.env   # 填 AMAP_WEB_SERVICE_KEY、ALLOWED_HOSTS、PUBLIC_ORIGIN、DAILY_PLAN_BUDGET
sudo chown root:root /etc/meet-halfway.env
sudo chmod 600 /etc/meet-halfway.env
```

`DAILY_PLAN_BUDGET` 建议设为「高德日配额 ÷ 120」，例如日配额 5000 次则填 40。
达到 80% 会打 `quota_warning` 日志，达到上限返回「今日规划额度已用完，请明天再来」。

## 3. 安装 systemd 与 Caddy

```bash
sudo cp /srv/meet-halfway/src/deploy/meet-halfway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable meet-halfway

sudo cp /srv/meet-halfway/src/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile     # 替换 YOUR_DOMAIN
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

## 4. 发布与回滚

```bash
chmod +x /srv/meet-halfway/src/deploy/*.sh
cd /srv/meet-halfway/src
HEALTH_HOST=你的域名 ./deploy/deploy.sh main

# 回滚到上一个 release
HEALTH_HOST=你的域名 ./deploy/rollback.sh
```

发布目录为 `releases/YYYYMMDD-HHMMSS`，`current` 软链指向当前版本，默认保留最近 5 个。
健康检查失败会打印日志并自动回滚；手工检查：

```bash
curl -fsS -H "Host: 你的域名" http://127.0.0.1:4173/api/health
```

必须带 `Host`，因为生产环境 `ALLOWED_HOSTS` 只放行真实域名。

## 5. 上线后检查

```bash
sudo systemctl status meet-halfway
sudo journalctl -u meet-halfway -n 50 --no-pager
sudo tail -f /var/log/caddy/meet-halfway-access.log

# 配额告警是否出现
sudo journalctl -u meet-halfway | grep quota_warning
```

- 防火墙只放行 80/443，4173 不对公网开放。
- 备份 `/etc/meet-halfway.env`、`/etc/caddy/Caddyfile` 与 `releases/` 最近一版；静态图缓存可丢。
- 高德控制台把 key 的 IP 白名单设为服务器出口 IP，并确认商用授权与 QPS。
- 回滚演练：发布一版后立即 `rollback.sh`，确认 30 秒内恢复，再重新发布。
