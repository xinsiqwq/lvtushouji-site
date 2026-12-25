# 边缘节点运行手册

适用于当前 Debian 12 单节点。后台入口为 [网络与代理](https://lvtushouji.xyz/admin?tab=network)。节点只向主站发送同步请求。Nginx 状态接口和 Xray 统计接口分别监听回环地址的 8081、10085 端口。

## 操作前

- 初次部署默认只读。远程管理同时要求 VPS 本地配置允许、后台开启控制、服务在线。首次开启前先核对代理开关、来源白名单、站点黑名单同步和流量限制，保存时输入当前管理员密码。
- 站点限制保存在 Worker，保存后立即生效。节点配置和指令等待心跳送达，以节点回执为准。关闭远程控制会保留已应用的静态配置，需恢复默认值时先在控制开启时保存并等待回执。
- 默认每 180 秒同步一次，管理页面活跃时下一轮切换为 60 秒。月度或当日 API 使用达 80% 时降到 600 秒。离线期间继续执行上次已保存的本地策略。历史以 5 分钟为一组，保留最近 24 小时，掉线不补造数据。
- 自动封禁默认关闭。开启后仅统计被归为扫描路径的 4xx，只限制网站端口。SSH 仅展示最近 15 分钟失败情况。日志只记地址、响应码、分类、缓存结果和字节数。既有日志由系统原有轮转规则处理。
- vnStat 显示整机网卡收发，Xray 显示启用统计之后的代理入站流量，两者有重叠。流量按 1024³ 字节折算，按 VPS 当地日历切换统计周期。面板的总流量额度是告警参考，计费以服务商为准。

## 检查与恢复

在 VPS 安装脚本目录使用 root 执行。配置和备份含密钥，禁止提交版本库、粘贴到工单或公开日志。

```bash
systemctl is-active nginx xray lvt-agent
nginx -t
python3 -I /opt/lvt-agent/lvt-agent.py --check-only
journalctl -u lvt-agent --since '15 minutes ago' --no-pager
```

仅检查采集使用 `--check-only`。首次上线前的 `--once --dry-run` 会实际发送心跳并报告本地只读，可能令待处理指令失效，不应与运行中的服务并用。

需要紧急停止远程管理时，先执行 `systemctl stop lvt-agent`，在权限为 600 的 `/etc/lvt-agent/agent.json` 中将 `allowControl` 设为 false，再启动服务。需要同时清除专用链、解除代理暂停、恢复默认边缘规则时，在安装目录执行 `bash install.sh recover`。该操作会保留 UFW 及 SSH 设置，完成后复核站点和代理状态，再启动监控。

## 发布与验证

首次接入前备份 Nginx、Xray 和现有 Worker 版本。仅当站点配置仍符合迁移脚本预期时执行一次接入。不要对已接入的站点重复执行 `edge-nginx.py`。

1. 在 Debian 上运行 `python3 -m unittest test_agent` 和 `unshare -n python3 check-isolated.py`。后者使用独立网络空间测试防火墙、Nginx 限流和临时代理的计数、启停。
2. 将新的随机密钥通过标准输入传给 `bash install.sh init`，把同一值设为 Worker 的 VPS_AGENT_TOKEN。更新已有安装时使用 `bash install.sh init </dev/null` 保留现有密钥。
3. 首次安装会创建动态限流区。立即使用 `python3 edge-nginx.py --apply-with-backup /root/选定的新备份目录` 替换旧区并验证。迁移完成前禁止重载旧站点。若预检失败，移出新建的 03-lvt-dynamic.conf，再检查原配置。
4. 在代理空闲时执行 `bash install.sh stats`，配置变化时会重启 Xray。先检查采集，发布 Worker 并配置来源绑定，再试运行心跳。完成本地权限配置后执行 `bash install.sh start`。
5. 确认两次连续心跳、服务状态、缓存命中、图片 MIME 和摘要、条件请求 304、未知 Host 拒绝。未登录访问管理 API 应返回 401。

## 2026-12-23 发布与预热

在项目根目录以 PowerShell 7.3+ 运行 `./scripts/vps/release.ps1 -Mirror <SSH目标> -Message "<发布说明>"`，仅在已获生产发布授权时使用。脚本会跑检查、构建、预演、保留线上变量发布，等待旧 HTML 过期后，使用 SSH 从 VPS 回环地址预热并校验静态资源。若预热失败，先确认线上版本，再单独重试 `uv run --no-project python scripts/vps/warm-release.py <SSH目标>`。预热失败不会自动撤销已上线的 Worker。

当前节点已应用 `network-release.py apply`，依赖 Debian 提供的 libnginx-mod-http-brotli-filter。该迁移只运行一次。紧急回退前应核对备份后是否另有 Nginx 改动，避免覆盖后续配置。用节点上的 `python3 /root/net74/network-release.py restore` 恢复站点和映射。使用 `systemctl disable --now lvt-fair.service` 可恢复 fq_codel。CAKE 参数针对该节点的 ens17 和 100 Mbit/s 配置，迁移前重新核对。

## 2 秒实时 SSE 监控与 SSH 应急本地面板（v1.1.0）

`lvt-agent.py` 常驻服务模式会额外在回环地址 `127.0.0.1:18088` 启动轻量级实时 SSE 服务（`--once` / `--dry-run` / `--check-only` / `--init` / `--stats` / `--recover` 不会监听该端口）。无客户端连接时零采样、零 CPU 占用；有客户端连接时共享 2 秒增量采样，且与主心跳的日志游标和自动封禁状态完全隔离。

### 启用 Nginx `/_lvt_live` 反代

`scripts/vps/enable-live-sse.py` 采用隔离副本 `nginx -t` 预检 + 备份 + 失败自动回滚流程，将 `location = /_lvt_live` 幂等注入 `/etc/nginx/sites-available/lvtushouji`：

```bash
# 仅隔离预检，不修改 /etc/nginx
python3 /opt/lvt-agent/enable-live-sse.py --dry-run

# 备份并应用，自动验证 /api/projects 正常且未认证 /_lvt_live 被拒绝
python3 /opt/lvt-agent/enable-live-sse.py --apply-with-backup /root/lvt-live-sse-backup-$(date +%Y%m%d%H%M)

# 后续如需更新托管块（# BEGIN LVT_LIVE_SSE .. # END LVT_LIVE_SSE）
python3 /opt/lvt-agent/enable-live-sse.py --update --apply-with-backup /root/lvt-live-sse-update-$(date +%Y%m%d%H%M)
```

- 公网请求必须经后台 `POST /api/admin/vps/live-token` 签发短期（5 分钟）HMAC-SHA256 Bearer 令牌（签名串 `vps-live-v1:{exp_ms}:{nonce_hex}:{origin}`），并校验白名单 `Origin`；未携带 `Bearer v1.` 的 `GET /_lvt_live` 会在 Nginx 层直接 `return 444` 断开，最多允许 3 路并发实时连接。

### SSH 隧道本地应急只读面板

当 Cloudflare 或公网管理后台不可达时，可通过 SSH 端口转发直接查看节点 2 秒实时面板（免凭据、纯只读、零外链）：

```bash
ssh -N -L 18088:127.0.0.1:18088 root@<VPS地址>
```

在本地浏览器打开 `http://127.0.0.1:18088/` 即可查看实时主机、vnStat、Nginx 4 态缓存、Xray 分入站速率、在线设备列表、服务重启与近 1 小时报错。通过 Nginx 反代携带 `X-Lvt-Via-Nginx` 请求头访问 `/` 或 `/local-stream` 会被直接拒绝（`403`）。

## v1.2 多协议代理栈、子设备与线路监控（v1.2.0）

`lvt-agent.py` v1.2.0 在完全兼容 v1.1.0 的基础上新增：

- **四协议并行入站**：
  - `trojan-ws-443`（Trojan over WebSocket · 443，Nginx 反代至 `127.0.0.1:18089`）
  - `vless-xhttp-443`（VLESS over XHTTP · 443，Nginx 反代至 `127.0.0.1:18090`）
  - `vless-reality-8443`（VLESS Reality · 8443/tcp，伪装目标 `www.microsoft.com:443`）
  - `hysteria2-8443`（Hysteria2 · 8443/udp，QUIC 拥塞控制，本地流量统计接口 `127.0.0.1:19999`）
- **零密钥外泄多设备管理**：
  - 后台仅保存子设备的元数据（`id`、名称、启用状态、协议列表、月流量上限），严禁向 Worker 传输任何密码、UUID、私钥或客户端 URI。
  - 所有子设备密钥与生成的标准导入链接严格保存在 VPS 本地 `/var/lib/lvt-agent/device-secrets.json` 与 `/var/lib/lvt-agent/devices/<id>.txt`（权限 `0600`，完全遵守 `lvt-agent.service` 的 `ProtectHome=yes` 沙箱）。
  - 迁移脚本会自动建立便捷软链 `/root/xray-devices -> /var/lib/lvt-agent/devices`。在 VPS 上执行 `cat /root/xray-devices/default.txt` 或 `cat /root/xray-devices/<设备id>.txt` 即可复制各协议导入链接（原 `default` 主账号的 Trojan 密码、VLESS UUID 与 WS 路径永不修改或删除）。
- **深度可观测性与远程运维**：
  - Nginx 6 列日志（追加 `$upstream_response_time`）计算回源延迟 P50/P95/慢请求占比，并结合 `ss -Htnpi` 输出实时在线设备显微镜（按通道自动标注 `trojan`/`xhttp`/`reality`/`hysteria2`/`web`/`ssh`）与 24 小时历史活跃环。
  - 采集 9929 线路 CAKE 队列延迟/丢包、客户端 RTT P50/P95、重传率与 3 路出站 TCP 探针（30 秒缓存），以及 Top 6 内存进程与 SSH 会话/登录审计。
  - 新增远程指令：`vacuum_journal`（执行 `journalctl --vacuum-size=50M` 并返回当前占用）与 `restart_hysteria`（重启并校验 `hysteria-server`）。

### 使用 `enable-v12-stack.py` 幂等升级 VPS

```bash
# 1. 隔离预检（执行 xray run -test 与独立临时目录 nginx -t，不改动任何线上配置）
python3 /opt/lvt-agent/enable-v12-stack.py --dry-run

# 2. 备份并一键应用（tcp_notsent_lowat、Xray XHTTP/DNS/用户统计、Nginx 6 列日志与 XHTTP 反代、Hysteria2 8443/udp、/root/xray-devices 软链与 default.txt）
python3 /opt/lvt-agent/enable-v12-stack.py --apply-with-backup /root/lvt-v12-backup-$(date +%Y%m%d%H%M)

# 3. 核验线上 v1.2 运行状态（只读，不输出任何密钥）
python3 /opt/lvt-agent/enable-v12-stack.py --verify
```

- 如暂不部署 Hysteria2，可附加 `--no-hysteria2`。任意步骤校验失败都会自动回滚 Nginx、Xray 与 systemd 配置。
