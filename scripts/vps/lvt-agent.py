#!/usr/bin/env python3
"""Outbound-only Debian 12 monitor with loopback live SSE."""
import argparse, calendar, copy, datetime as dt, hashlib, hmac, ipaddress, json
import os, queue, re, select, shutil, socket, ssl, stat, subprocess, sys, tempfile
import threading, time, urllib.parse, urllib.request, uuid
from collections import Counter, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CONFIG = Path('/etc/lvt-agent/agent.json')
STATE = Path('/var/lib/lvt-agent/state.json')
PAUSE = STATE.with_name('proxy-paused')
XRAY = Path('/usr/local/etc/xray/config.json')
LOG = Path('/var/log/nginx/lvt-access.log')
CACHE = Path('/var/cache/nginx/lvtushouji')
ORIGIN = 'https://lvtushouji.xyz'
AGENT_VERSION = '1.1.0'
GB = 1024**3
BASE = dict(apiRatePerSec=20, apiBurst=40, downloadConnPerIp=8,
            downloadRateKBps=0, extraBlockedPaths=[], blockScannerPaths=True)

LIVE_BIND_HOST = '127.0.0.1'
LIVE_BIND_PORT = 18088
LIVE_MAX_CLIENTS = 3
LIVE_INTERVAL_SEC = 2
LIVE_ALLOWED_ORIGINS = frozenset({
    'https://lvtushouji.xyz',
    'https://cn.lvtushouji.xyz',
    'https://cn.lvtushouji.dpdns.org',
})
PROXY_INBOUNDS = (
    ('trojan-ws-443', 'Trojan WS · 443', 443),
    ('vless-reality-8443', 'VLESS Reality · 8443', 8443),
)
LIVE_SERVICES = ('nginx', 'xray', 'lvt-agent', 'vnstat')

_LIVE_AUTH_RE = re.compile(r'^Bearer v1\.([0-9]{1,16})\.([0-9a-fA-F]{32})\.([0-9a-fA-F]{64})$')
_SIZE_RE = re.compile(r'(\d+(?:\.\d+)?)\s*([KMGT]?i?B|[BKMGT])\b', re.IGNORECASE)
_UNIT_MB = {
    'B': 1.0 / (1024 * 1024),
    'K': 1.0 / 1024,
    'KB': 1.0 / 1024,
    'KIB': 1.0 / 1024,
    'M': 1.0,
    'MB': 1.0,
    'MIB': 1.0,
    'G': 1024.0,
    'GB': 1024.0,
    'GIB': 1024.0,
    'T': 1024.0 * 1024.0,
    'TB': 1024.0 * 1024.0,
    'TIB': 1024.0 * 1024.0,
}
_REDACT_PATTERNS = (
    (re.compile(r'(?i)\bBearer\s+[^\s"\'`,;]+'), 'Bearer [REDACTED]'),
    (re.compile(r'\bv1\.\d+\.[0-9a-fA-F]{16,}\.[0-9a-fA-F]{32,}\b'), '[REDACTED]'),
    (re.compile(r'(?i)\b(authorization|token|secret|password|apikey|api_key)\s*[:=]\s*[^\s"\'`,;&]+'), r'\1=[REDACTED]'),
)
_DISK_HOTSPOTS_LOCK = threading.Lock()
_DISK_HOTSPOTS_CACHE = {'at': 0.0, 'value': None}
_RECENT_ERRORS_LOCK = threading.Lock()
_RECENT_ERRORS_CACHE = {'at': 0.0, 'value': None}


def run(*args, data=None, timeout=10):
    proc = subprocess.run(args, input=data, capture_output=True, text=True, timeout=timeout,
                          encoding='utf-8', errors='replace')
    if proc.returncode:
        raise RuntimeError(args[0])
    return proc.stdout.strip()


def active(service):
    try:
        return run('systemctl', 'is-active', service) == 'active'
    except RuntimeError:
        return False


def iso(ts=None):
    return dt.datetime.fromtimestamp(time.time() if ts is None else ts, dt.timezone.utc).isoformat()


def atomic(path, content, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode='w', encoding='utf-8') as tmp:
        name = Path(tmp.name)
        try:
            tmp.write(content)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.close()
            if path.exists():
                st = path.stat()
                os.chown(name, st.st_uid, st.st_gid)
            os.chmod(name, mode)
            os.replace(name, path)
        finally:
            name.unlink(missing_ok=True)


def write_files(files):
    for p, content in files.items():
        if not p.exists() or p.read_text() != content:
            atomic(p, content, 0o640 if p == XRAY else 0o600)


def check(condition):
    if not condition:
        raise ValueError('invalid setting')


def validate(v):
    e, b, p = v['edge'], v['autoBan'], v['proxy']
    check(re.fullmatch('[0-9a-f]{16}', v['configHash']))
    for obj, keys in [(v, ['controlEnabled']), (e, ['blockScannerPaths', 'syncSiteBlocklist']),
                      (p, ['enabled', 'blockTorrent', 'autoSuspendAtCap']), (b, ['enabled'])]:
        for k in keys:
            check(type(obj[k]) is bool)
    for x, low, high in [(v['syncIntervalSec'], 60, 600), (e['apiRatePerSec'], 1, 200),
                         (e['apiBurst'], 0, 500), (e['downloadConnPerIp'], 1, 64),
                         (e['downloadRateKBps'], 0, 1048576), (b['windowSec'], 30, 3600),
                         (b['threshold'], 5, 1000), (b['banMinutes'], 1, 10080),
                         (p['maxConnPerIp'], 0, 500)]:
        check(type(x) is int and low <= x <= high)
    check(e['downloadRateKBps'] == 0 or e['downloadRateKBps'] >= 64)
    for x in (p['monthlyCapGb'], p['dailyCapGb']):
        check(type(x) in (float, int) and 0 <= x <= 100000)
    for items, limit in [(p['allowedCidrs'], 50), (b['ignoreCidrs'], 50),
                         (e['extraBlockedIps'], 200), (v['blockedIps'], 500)]:
        check(isinstance(items, list) and len(items) <= limit)
        for x in items:
            check(isinstance(x, str))
            net = ipaddress.IPv4Network(x, strict=False)
            if items is e['extraBlockedIps'] or items is v['blockedIps']:
                check(net.prefixlen >= 8)
    for items in (v['blockedUserAgents'], e['extraBlockedPaths']):
        check(isinstance(items, list) and len(items) <= 30)
        for x in items:
            check(re.fullmatch(r'[A-Za-z0-9 ._/:-]{2,60}', x) and x.strip())
    return v


def nginx_files(e, uas, proxy=None):
    snippets = Path('/etc/nginx/snippets')
    proxy = proxy or {}
    acl = ''.join(f'allow {network(ip)};\n' for ip in proxy.get('allowedCidrs', []))
    if acl:
        acl += 'deny all;\n'
    if proxy.get('maxConnPerIp'):
        acl += f"limit_conn lvt_ws_conn {proxy['maxConnPerIp']};\n"
    conf = ('limit_conn_zone $binary_remote_addr zone=dl_conn:10m;\n'
            f'limit_req_zone $binary_remote_addr zone=api_req:10m rate={60*e["apiRatePerSec"]}r/m;\n')
    for variable, name, items in [('uri', 'path', e['extraBlockedPaths']), ('http_user_agent', 'ua', uas)]:
        conf += 'map $' + variable + ' $lvt_deny_' + name + ' {\n    default 0;\n'
        if name == 'path' and e['blockScannerPaths']:
            conf += r'    "~*(^|/)(\.env|\.git|wp-login|wp-admin|phpmyadmin)([./]|$)|\.php(/|$)" 1;' + '\n'
        for x in items:
            conf += '    "~*' + x.replace('.', r'\.') + '" 1;\n'
        conf += '}\n'
    burst = f' burst={e["apiBurst"]} nodelay' if e['apiBurst'] else ''
    return {
        snippets/'lvt-ws-limit.conf': acl or '# unrestricted\n',
        Path('/etc/nginx/conf.d/03-lvt-dynamic.conf'): conf,
        snippets/'lvt-guard.conf': 'if ($lvt_deny_path) { return 444; }\nif ($lvt_deny_ua) { return 444; }\n',
        snippets/'lvt-api-limit.conf': f'limit_req zone=api_req{burst};\nlimit_req_status 429;\n',
        snippets/'lvt-dl-limit.conf': (f'limit_conn dl_conn {e["downloadConnPerIp"]};\n'
                                       f'limit_conn_status 429;\nlimit_rate {e["downloadRateKBps"]}k;\n'),
    }


def torrent(rule):
    return rule.get('protocol') == ['bittorrent'] and rule.get('outboundTag') == 'block'


def xray_config(raw, block=None):
    obj = json.loads(raw)
    obj.setdefault('stats', {})
    api = obj.setdefault('api', {'tag': 'api', 'services': ['StatsService']})
    check(api['tag'] == 'api' and api['services'] == ['StatsService'] and 'listen' not in api)
    system = obj.setdefault('policy', {}).setdefault('system', {})
    system.update(statsInboundUplink=True, statsInboundDownlink=True)
    inbound = dict(tag='api', listen='127.0.0.1', port=10085, protocol='dokodemo-door',
                   settings={'address': '127.0.0.1'})
    for item in obj['inbounds']:
        if item.get('tag') == 'api' or item.get('port') == 10085:
            check(item == inbound)
            break
    else:
        obj['inbounds'].append(inbound)
    rules = obj.setdefault('routing', {}).setdefault('rules', [])
    route = dict(type='field', inboundTag=['api'], outboundTag='api')
    if route not in rules:
        rules.insert(0, route)
    if block is not None:
        if block and not any(map(torrent, rules)):
            rules.insert(1, dict(type='field', protocol=['bittorrent'], outboundTag='block'))
        if not block:
            rules[:] = [r for r in rules if not torrent(r)]
    return raw if obj == json.loads(raw) else json.dumps(obj, indent=2) + '\n'


def test_xray(content):
    with tempfile.NamedTemporaryFile(mode='w', suffix='.json') as tmp:
        tmp.write(content)
        tmp.flush()
        run('xray', 'run', '-test', '-config', tmp.name)


def set_xray(enable, changed=False):
    if enable and (changed or not active('xray')):
        run('systemctl', 'restart', 'xray')
        time.sleep(1)
        check(active('xray'))
    elif not enable and active('xray'):
        run('systemctl', 'stop', 'xray')


def mark_pause(paused):
    if paused:
        if not PAUSE.exists():
            atomic(PAUSE, iso())
    else:
        PAUSE.unlink(missing_ok=True)


def install_stats():
    original = XRAY.read_text()
    updated = xray_config(original)
    test_xray(updated)
    if updated != original:
        running = active('xray')
        try:
            write_files({XRAY: updated})
            set_xray(running, True)
        except Exception:
            write_files({XRAY: original})
            set_xray(running, True)
            raise


def network(ip):
    return ipaddress.IPv4Network(ip, strict=False)


def rules_for(v, bans, protected):
    lines = []
    e, p = v['edge'], v['proxy']
    for cidr in protected:
        lines.append(f'-s {network(cidr)} -j RETURN')
    blocked = e['extraBlockedIps'] + (v['blockedIps'] if e['syncSiteBlocklist'] else [])
    for ip in sorted(set(blocked + list(bans))):
        lines.append(f'-p tcp -m multiport --dports 80,443 -s {network(ip)} -j DROP')
    if p['maxConnPerIp']:
        lines.append('-p tcp --dport 8443 --syn -m connlimit --connlimit-mask 32 '
                     f'--connlimit-above {p["maxConnPerIp"]} -j REJECT --reject-with tcp-reset')
    if p['allowedCidrs']:
        for ip in p['allowedCidrs']:
            lines.append(f'-p tcp --dport 8443 -s {network(ip)} -j RETURN')
        lines.append('-p tcp --dport 8443 -j DROP')
    return lines


def guard(lines):
    text = '*filter\n:LVT_GUARD - [0:0]\n-F LVT_GUARD\n'
    text += ''.join('-A LVT_GUARD ' + line + '\n' for line in lines) + 'COMMIT\n'
    run('iptables-restore', '-w', '3', '--noflush', '--test', data=text)
    run('iptables-restore', '-w', '3', '--noflush', data=text)
    jump = ('INPUT', '-p', 'tcp', '-m', 'multiport', '--dports', '80,443,8443', '-j', 'LVT_GUARD')
    try:
        run('iptables', '-w', '3', '-C', *jump)
    except RuntimeError:
        run('iptables', '-w', '3', '-I', *jump)


def apply(v, lines, suspend):
    files = nginx_files(v['edge'], v['blockedUserAgents'] if v['edge']['syncSiteBlocklist'] else [], v['proxy'])
    old = {p: p.read_text() for p in files}
    raw = XRAY.read_text()
    running = active('xray')
    paused = PAUSE.exists()
    new = xray_config(raw, v['proxy']['blockTorrent'])
    if raw != new:
        test_xray(new)
    try:
        if files != old:
            write_files(files)
            run('nginx', '-t')
            run('systemctl', 'reload', 'nginx')
        if raw != new:
            write_files({XRAY: new})
        enabled = v['proxy']['enabled'] and not suspend
        mark_pause(not enabled)
        set_xray(enabled, raw != new)
        guard(lines)
    except Exception:
        write_files({XRAY: raw})
        mark_pause(paused)
        set_xray(running, raw != new)
        if files != old:
            write_files(old)
            run('nginx', '-t')
            run('systemctl', 'reload', 'nginx')
        raise


def top(counts, bad=None):
    return [dict(key=k, count=n, bad=bad[k] if bad else 0) for k, n in counts.most_common(10)]


class Window:
    def __init__(self):
        self.inode = None
        self.offset = 0
        self.scans = deque(maxlen=30000)
        self.reset()

    def reset(self):
        self.started = time.time()
        self.stats = Counter()
        self.ips, self.paths, self.bad = Counter(), Counter(), Counter()

    def read(self):
        with LOG.open('rb') as f:
            info = os.fstat(f.fileno())
            if self.inode is None:
                self.offset = info.st_size
            elif info.st_ino != self.inode or info.st_size < self.offset:
                self.offset = 0
            self.inode = info.st_ino
            f.seek(self.offset)
            for _ in range(30000):
                row = f.readline(1024)
                if not row.endswith(b'\n'):
                    if len(row) == 1024:
                        self.offset = f.tell()
                    break
                self.offset = f.tell()
                self.add(row.decode('ascii', 'replace').rstrip('\n'))

    def add(self, line):
        parts = line.split('\t')
        if len(parts) < 5:
            return
        ip, code, group, cache, size = parts[:5]
        try:
            addr = ipaddress.IPv4Address(ip)
            sent = int(size)
        except ValueError:
            return
        if not re.fullmatch('[1-5][0-9]{2}', code):
            return
        if not re.fullmatch('[a-zA-Z0-9_-]{1,32}', group):
            group = 'other'
        if addr.is_global and group == 'scan' and code.startswith('4'):
            self.scans.append((time.time(), ip))
        self.stats.update(['requests', 's' + code[0] + 'xx'])
        self.stats['bytesOut'] += sent
        self.stats['limited'] += code == '429'
        self.stats['blocked'] += code == '444'
        self.stats['cacheHit'] += cache == 'HIT'
        self.stats['cacheMiss'] += cache == 'MISS'
        self.stats['cacheBypass'] += cache == 'BYPASS'
        self.stats['cacheExpired'] += cache in ('EXPIRED', 'STALE', 'REVALIDATED')
        if len(self.ips) < 20000 or ip in self.ips:
            self.ips[ip] += 1
            self.bad[ip] += code.startswith('4')
        if len(self.paths) < 200:
            self.paths[group] += 1

    def report(self):
        return dict(self.stats,
                    cacheBypass=self.stats['cacheBypass'],
                    cacheExpired=self.stats['cacheExpired'],
                    seconds=max(1, round(time.time()-self.started)),
                    topIps=top(self.ips, self.bad), topPaths=top(self.paths))


def next_bans(window, settings, bans, protected, now):
    if not settings['enabled']:
        window.scans.clear()
        return {}
    skip = [network(x) for x in protected + settings['ignoreCidrs']]
    def allowed(ip):
        return not any(ipaddress.IPv4Address(ip) in net for net in skip)
    current = {ip: end for ip, end in bans.items() if end > now and allowed(ip)}
    while window.scans and window.scans[0][0] < now-settings['windowSec']:
        window.scans.popleft()
    for ip, count in Counter(x for _, x in window.scans).most_common(100):
        if count >= settings['threshold'] and allowed(ip) and len(current) < 100:
            current.setdefault(ip, now + settings['banMinutes']*60)
    window.scans = deque(((t, ip) for t, ip in window.scans if ip not in current and allowed(ip)), maxlen=30000)
    return current


def cpu_net():
    cpu = list(map(int, Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
    rx = tx = 0
    for line in Path('/proc/net/dev').read_text().splitlines()[2:]:
        dev, data = line.split(':')
        if dev.strip() != 'lo':
            values = data.split()
            rx += int(values[0])
            tx += int(values[8])
    return time.monotonic(), sum(cpu), cpu[3]+cpu[4], rx, tx


def sample_end(before):
    # The startup sync can otherwise measure only the first few busy scheduler ticks.
    remaining = 3 - (time.monotonic() - before[0])
    if remaining > 0:
        time.sleep(remaining)
    return cpu_net()


def host(before, after):
    elapsed, ticks, idle, rx, tx = [a-b for a, b in zip(after, before)]
    elapsed = max(elapsed, 1e-6)
    mem = {row.split(':')[0]: int(row.split()[1]) / 1024
           for row in Path('/proc/meminfo').read_text().splitlines()}
    disk = shutil.disk_usage('/')
    one, five, fifteen = os.getloadavg()
    return dict(hostname=socket.gethostname(), uptimeSec=int(time.clock_gettime(time.CLOCK_BOOTTIME)),
                load1=one, load5=five, load15=fifteen, cpuPct=100*(ticks-idle)/max(ticks, 1),
                memTotalMb=mem['MemTotal'], memUsedMb=mem['MemTotal']-mem['MemAvailable'],
                swapUsedMb=mem['SwapTotal']-mem['SwapFree'], diskTotalGb=disk.total/GB,
                diskUsedGb=disk.used/GB, netRxBps=max(rx, 0)/elapsed, netTxBps=max(tx, 0)/elapsed)


def parse_size_mb(text):
    m = _SIZE_RE.search(text or '')
    if not m:
        return 0.0
    val = float(m.group(1))
    unit = m.group(2).upper()
    return round(val * _UNIT_MB.get(unit, 0.0), 2)


def dir_size_mb(path):
    total = 0
    try:
        if not path.is_dir() or path.is_symlink():
            return 0.0
        for root, _, files in os.walk(path, followlinks=False):
            for name in files:
                try:
                    st = os.lstat(os.path.join(root, name))
                    if stat.S_ISREG(st.st_mode):
                        total += st.st_size
                except OSError:
                    continue
    except OSError:
        return 0.0
    return round(total / (1024 * 1024), 2)


def disk_hotspots(force=False):
    now = time.monotonic()
    with _DISK_HOTSPOTS_LOCK:
        if not force and _DISK_HOTSPOTS_CACHE['value'] is not None and now - _DISK_HOTSPOTS_CACHE['at'] < 60:
            return dict(_DISK_HOTSPOTS_CACHE['value'])
    cache_mb = dir_size_mb(CACHE)
    journal_mb = 0.0
    try:
        journal_mb = parse_size_mb(run('journalctl', '--disk-usage', timeout=5))
    except Exception:
        journal_mb = 0.0
    result = dict(cacheDirMb=cache_mb, journalMb=journal_mb)
    with _DISK_HOTSPOTS_LOCK:
        _DISK_HOTSPOTS_CACHE['at'] = now
        _DISK_HOTSPOTS_CACHE['value'] = result
    return dict(result)


def parse_vnstat_traffic(data, now_dt=None):
    now_dt = now_dt or dt.datetime.now()
    today = now_dt.date()
    yesterday = today - dt.timedelta(days=1)

    def totals_for(kind, target):
        for item in reversed(data.get(kind, [])):
            d = item.get('date', {})
            if (d.get('year'), d.get('month'), d.get('day', target.day)) == (target.year, target.month, target.day):
                return item.get('rx', 0) / GB, item.get('tx', 0) / GB
        return 0.0, 0.0

    rx, tx = totals_for('month', today)
    month_total = rx + tx
    today_total = sum(totals_for('day', today))
    yesterday_total = sum(totals_for('day', yesterday))
    days_in_month = calendar.monthrange(today.year, today.month)[1]
    elapsed_days = (now_dt.day - 1) + (now_dt.hour * 3600 + now_dt.minute * 60 + now_dt.second) / 86400.0
    fraction = min(1.0, max(elapsed_days / days_in_month, 1.0 / days_in_month))
    projected = round(month_total / fraction, 2) if month_total > 0 else 0.0
    return dict(monthRxGb=rx, monthTxGb=tx, monthTotalGb=month_total,
                todayTotalGb=today_total, yesterdayTotalGb=yesterday_total,
                projectedMonthGb=projected)


def vnstat():
    iface = run('ip', '-4', 'route', 'show', 'default').split(' dev ')[1].split()[0]
    data = json.loads(run('vnstat', '-i', iface, '--json'))['interfaces'][0]['traffic']
    return parse_vnstat_traffic(data)


def parse_service_show(name, raw):
    props = {}
    for line in (raw or '').splitlines():
        if '=' in line:
            k, v = line.split('=', 1)
            props[k.strip()] = v.strip()
    is_active = props.get('ActiveState') == 'active'
    try:
        restarts = max(0, int(props.get('NRestarts', '0')))
    except ValueError:
        restarts = 0
    item = dict(name=name, active=is_active, restarts=restarts)
    mem_raw = props.get('MemoryCurrent', '')
    if mem_raw.isdigit():
        mem_bytes = int(mem_raw)
        if 0 <= mem_bytes < (1 << 60):
            item['memoryMb'] = round(mem_bytes / (1024 * 1024), 2)
    return item


def services_status(names=LIVE_SERVICES):
    out = []
    for name in names:
        try:
            raw = run('systemctl', 'show', name, '-p', 'ActiveState,NRestarts,MemoryCurrent', timeout=5)
            out.append(parse_service_show(name, raw))
        except Exception:
            out.append(dict(name=name, active=False, restarts=0))
    return out


def sanitize_log_message(message, limit=160):
    if isinstance(message, list):
        text = bytes(x for x in message if isinstance(x, int) and 0 <= x <= 255).decode('utf-8', 'replace')
    else:
        text = str(message or '')
    text = re.sub(r'[\x00-\x1f\x7f]+', ' ', text).strip()
    for pat, repl in _REDACT_PATTERNS:
        text = pat.sub(repl, text)
    return text[:limit]


def parse_journal_errors(raw):
    entries = []
    for line in (raw or '').splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        unit = str(obj.get('_SYSTEMD_UNIT') or obj.get('SYSLOG_IDENTIFIER') or 'system')
        if unit.endswith('.service'):
            unit = unit[:-8]
        unit = re.sub(r'[^a-zA-Z0-9_.-]', '', unit)[:32] or 'system'
        ts_raw = obj.get('__REALTIME_TIMESTAMP')
        try:
            at = iso(int(ts_raw) / 1_000_000.0)
        except (TypeError, ValueError):
            at = iso()
        msg = sanitize_log_message(obj.get('MESSAGE', ''), 160)
        if not msg:
            continue
        entries.append(dict(service=unit, at=at, message=msg))
    entries.reverse()
    return entries[:8]


def recent_errors(max_age_sec=0):
    now = time.monotonic()
    if max_age_sec > 0:
        with _RECENT_ERRORS_LOCK:
            if _RECENT_ERRORS_CACHE['value'] is not None and now - _RECENT_ERRORS_CACHE['at'] < max_age_sec:
                return list(_RECENT_ERRORS_CACHE['value'])
    raw = run('journalctl', '-u', 'nginx', '-u', 'xray', '--since', '1 hour ago',
              '-p', '3..4', '--no-pager', '-n', '8', '-o', 'json', timeout=5)
    entries = parse_journal_errors(raw)
    with _RECENT_ERRORS_LOCK:
        _RECENT_ERRORS_CACHE['at'] = now
        _RECENT_ERRORS_CACHE['value'] = entries
    return list(entries)


def update_usage(state, date, values, instance, per_inbound=None, now=None):
    if state.get('month') != date[:7]:
        state.update(month=date[:7], monthly=[0, 0])
    if state.get('day') != date:
        state.update(day=date, daily=0)
    if values is not None:
        for i, value in enumerate(values):
            prev = state.get('last', [0, 0])[i]
            delta = value-prev if state.get('instance') == instance and value >= prev else value
            state['monthly'][i] += delta
            state['daily'] += delta
        state.update(instance=instance, last=list(values))
    inbounds = state.get('inbounds')
    if per_inbound is not None:
        if not isinstance(inbounds, dict):
            inbounds = {}
            state['inbounds'] = inbounds
        ts = time.time() if now is None else now
        for tag, pair in per_inbound.items():
            rec = inbounds.setdefault(tag, {})
            if rec.get('month') != date[:7]:
                rec.update(month=date[:7], monthly=[0, 0])
            if rec.get('day') != date:
                rec.update(day=date, daily=0)
            same_instance = rec.get('instance') == instance and instance != ''
            deltas = [0, 0]
            for i, value in enumerate(pair):
                prev = rec.get('last', [0, 0])[i]
                delta = value - prev if same_instance and value >= prev else value
                deltas[i] = max(0, delta)
                rec['monthly'][i] += deltas[i]
                rec['daily'] += deltas[i]
            prev_at = rec.get('lastAt')
            if isinstance(prev_at, (int, float)) and ts > prev_at:
                elapsed = ts - prev_at
                rec['upBps'] = deltas[0] / elapsed
                rec['downBps'] = deltas[1] / elapsed
            else:
                rec['upBps'] = 0.0
                rec['downBps'] = 0.0
            rec.update(instance=instance, last=list(pair), lastAt=ts)
    elif isinstance(inbounds, dict):
        for rec in inbounds.values():
            if not isinstance(rec, dict):
                continue
            if rec.get('month') != date[:7]:
                rec.update(month=date[:7], monthly=[0, 0])
            if rec.get('day') != date:
                rec.update(day=date, daily=0)
            if values is None:
                rec['upBps'] = 0.0
                rec['downBps'] = 0.0


def query_xray_stats():
    instance = run('systemctl', 'show', 'xray', '-p', 'InvocationID', '--value')
    raw = run('xray', 'api', 'statsquery', '--server=127.0.0.1:10085')
    stats = json.loads(raw).get('stat', [])
    counters = {s['name']: int(s.get('value', 0)) for s in stats}
    names = ['inbound>>>vless-reality-8443>>>traffic>>>' + k for k in ['uplink', 'downlink']]
    check(all(k in counters for k in names))
    per_inbound = {}
    for tag, _, _ in PROXY_INBOUNDS:
        up_key = 'inbound>>>' + tag + '>>>traffic>>>uplink'
        dn_key = 'inbound>>>' + tag + '>>>traffic>>>downlink'
        per_inbound[tag] = [counters.get(up_key, 0), counters.get(dn_key, 0)]
    totals = [
        sum(pair[0] for pair in per_inbound.values()),
        sum(pair[1] for pair in per_inbound.values()),
    ]
    return instance, totals, per_inbound


def build_proxy_inbounds(state, conn_by_tag=None, live_rates=None):
    conn_by_tag = conn_by_tag or {}
    inbounds = state.get('inbounds') if isinstance(state.get('inbounds'), dict) else {}
    out = []
    for tag, label, port in PROXY_INBOUNDS:
        rec = inbounds.get(tag) if isinstance(inbounds.get(tag), dict) else {}
        monthly = rec.get('monthly', [0, 0])
        if live_rates and tag in live_rates:
            up_bps, down_bps = live_rates[tag]
        else:
            up_bps = rec.get('upBps', 0.0)
            down_bps = rec.get('downBps', 0.0)
        out.append(dict(
            tag=tag,
            label=label,
            port=port,
            established=int(conn_by_tag.get(tag, 0)),
            upBps=round(max(0.0, float(up_bps)), 2),
            downBps=round(max(0.0, float(down_bps)), 2),
            todayGb=rec.get('daily', 0) / GB,
            monthUpGb=monthly[0] / GB,
            monthDownGb=monthly[1] / GB,
        ))
    return out


def sample(state):
    today = dt.date.today().isoformat()
    update_usage(state, today, None, '')
    if active('xray'):
        instance, totals, per_inbound = query_xray_stats()
        update_usage(state, today, totals, instance, per_inbound=per_inbound)


def capped(s, p):
    return p['enabled'] and p['autoSuspendAtCap'] and (
        0 < p['dailyCapGb'] <= s['daily']/GB or 0 < p['monthlyCapGb'] <= sum(s['monthly'])/GB)


def certificate():
    out = run('openssl', 'x509', '-in', '/etc/letsencrypt/live/cn.lvtushouji.xyz/fullchain.pem',
              '-noout', '-enddate')
    return int((ssl.cert_time_to_seconds(out.split('=')[1])-time.time()) // 86400)


def ssh_failures():
    text = run('journalctl', '-u', 'ssh', '--since', '15 minutes ago', '--no-pager', '-n', '3000', '-o', 'cat')
    return Counter(re.findall(r'Failed (?:password|publickey).*? from ([0-9.]+) port ', text))


def connections_detail():
    text = run('ss', '-Htn', 'state', 'established', 'sport', '=', ':8443')
    ips = [line.split()[-1].rsplit(':', 1)[0] for line in text.splitlines() if line.strip()]
    ws_text = run('ss', '-Htn', 'state', 'established', 'sport', '=', ':18089')
    ws_conns = len([line for line in ws_text.splitlines() if line.strip()])
    reality_conns = len(ips)
    # The loopback peer is nginx. Never count it as a distinct public client.
    return dict(
        total=ws_conns + reality_conns,
        unique_ips=len(set(ips)),
        ws_conns=ws_conns,
        reality_conns=reality_conns,
        by_tag={'trojan-ws-443': ws_conns, 'vless-reality-8443': reality_conns},
    )


def connections():
    detail = connections_detail()
    return detail['total'], detail['unique_ips']


def verify_live_token(secret, auth_header, origin, now_ms=None):
    if not isinstance(secret, str) or not secret:
        return None
    if not isinstance(auth_header, str) or not isinstance(origin, str):
        return None
    origin = origin.strip()
    if origin not in LIVE_ALLOWED_ORIGINS:
        return None
    m = _LIVE_AUTH_RE.fullmatch(auth_header.strip())
    if not m:
        return None
    exp_ms = int(m.group(1))
    nonce_hex = m.group(2)
    sig_hex = m.group(3)
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    if not (now < exp_ms <= now + 360_000):
        return None
    payload = 'vps-live-v1:' + str(exp_ms) + ':' + nonce_hex + ':' + origin
    expected = hmac.new(secret.encode('utf-8'), payload.encode('utf-8'), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig_hex.lower(), expected):
        return None
    return exp_ms


EMERGENCY_UI_HTML = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>LVT Edge Live (SSH Local)</title>
<style>
:root{color-scheme:dark;--bg:#0b1120;--card:#111827;--bd:#1f2937;--fg:#e5e7eb;--mut:#94a3b8;--ok:#22c55e;--warn:#f59e0b;--bad:#ef4444;--acc:#38bdf8}
*{box-sizing:border-box}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid var(--bd)}
h1{margin:0;font-size:16px;color:var(--acc)}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:var(--card);border:1px solid var(--bd);font-size:12px}
.dot{width:8px;height:8px;border-radius:50%;background:var(--warn)}
.dot.ok{background:var(--ok)}.dot.bad{background:var(--bad)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:12px}
.card{background:var(--card);border:1px solid var(--bd);border-radius:8px;padding:12px}
.card h2{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--mut)}
.kv{display:flex;justify-content:space-between;gap:8px;padding:2px 0;border-bottom:1px dashed rgba(148,163,184,.12)}
.kv:last-child{border-bottom:0}.v{font-weight:600;text-align:right}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{padding:5px 6px;border-bottom:1px solid var(--bd);text-align:left}
th{color:var(--mut);font-weight:500}.num{text-align:right}
.ok{color:var(--ok)}.bad{color:var(--bad)}.mut{color:var(--mut)}
.errs{max-height:200px;overflow:auto;font-size:12px}
.err-row{padding:4px 0;border-bottom:1px dashed rgba(148,163,184,.15);word-break:break-word}
</style>
</head>
<body>
<header>
  <h1>LVT Edge Live · SSH Local</h1>
  <div class="pill"><span id="dot" class="dot"></span><span id="status">connecting...</span></div>
  <div class="pill"><span id="meta">--</span></div>
</header>
<div class="grid">
  <section class="card"><h2>Host</h2><div id="host"></div></section>
  <section class="card"><h2>Traffic (vnStat)</h2><div id="traffic"></div></section>
  <section class="card"><h2>Nginx (2s)</h2><div id="nginx"></div></section>
  <section class="card"><h2>Proxy (Xray)</h2><div id="proxy"></div></section>
</div>
<div class="grid">
  <section class="card"><h2>Proxy Inbounds</h2><table><thead><tr><th>Inbound</th><th class="num">Conns</th><th class="num">Up/s</th><th class="num">Down/s</th><th class="num">Today</th><th class="num">Month</th></tr></thead><tbody id="inbounds"></tbody></table></section>
  <section class="card"><h2>Services</h2><table><thead><tr><th>Service</th><th>State</th><th class="num">Restarts</th><th class="num">Mem</th></tr></thead><tbody id="services"></tbody></table></section>
</div>
<section class="card"><h2>Recent Errors (1h)</h2><div id="errors" class="errs"></div></section>
<script>
const $=id=>document.getElementById(id);
const fmtBps=b=>b>=1048576?(b/1048576).toFixed(2)+' MB/s':b>=1024?(b/1024).toFixed(1)+' KB/s':Math.round(b)+' B/s';
const fmtGb=g=>(Number(g)||0).toFixed(2)+' GB';
const fmtUp=s=>{s=Math.floor(s||0);const d=Math.floor(s/86400),h=Math.floor((s%86400)/3600),m=Math.floor((s%3600)/60);return d+'d '+h+'h '+m+'m';};
function kv(el,rows){el.textContent='';for(const[k,v]of rows){const r=document.createElement('div');r.className='kv';const a=document.createElement('span');a.className='mut';a.textContent=k;const b=document.createElement('span');b.className='v';b.textContent=v;r.append(a,b);el.append(r);}}
function render(f){
  const h=f.host||{},t=f.traffic,n=f.nginx||{},p=f.proxy||{};
  $('meta').textContent=(h.hostname||'node')+' · up '+fmtUp(h.uptimeSec)+' · '+new Date(f.t||Date.now()).toLocaleTimeString();
  kv($('host'),[
    ['CPU',((h.cpuPct||0).toFixed(1))+'%'],
    ['Load',`${(h.load1||0).toFixed(2)} / ${(h.load5||0).toFixed(2)} / ${(h.load15||0).toFixed(2)}`],
    ['RAM',`${Math.round(h.memUsedMb||0)} / ${Math.round(h.memTotalMb||0)} MB (swap ${Math.round(h.swapUsedMb||0)} MB)`],
    ['Disk',`${fmtGb(h.diskUsedGb)} / ${fmtGb(h.diskTotalGb)}`],
    ['Cache / Journal',`${(h.cacheDirMb||0).toFixed(1)} MB / ${(h.journalMb||0).toFixed(1)} MB`],
    ['NIC Rx / Tx',`${fmtBps(h.netRxBps||0)} / ${fmtBps(h.netTxBps||0)}`],
  ]);
  kv($('traffic'),t?[
    ['Today / Yesterday',`${fmtGb(t.todayTotalGb)} / ${fmtGb(t.yesterdayTotalGb)}`],
    ['Month Total',fmtGb(t.monthTotalGb)],
    ['Month Rx / Tx',`${fmtGb(t.monthRxGb)} / ${fmtGb(t.monthTxGb)}`],
    ['Projected Month',fmtGb(t.projectedMonthGb)],
  ]:[['Status','unavailable']]);
  kv($('nginx'),[
    ['State',n.active?'active':'inactive'],
    ['Active Conns',String(n.activeConns||0)],
    ['RPS / Out',`${(n.rps||0).toFixed(1)} /s · ${fmtBps(n.bytesOutBps||0)}`],
    ['Status',`2xx:${n.s2xx||0} 3xx:${n.s3xx||0} 4xx:${n.s4xx||0} 5xx:${n.s5xx||0}`],
    ['Guard',`444:${n.blocked||0} 429:${n.limited||0}`],
    ['Cache',`H:${n.cacheHit||0} M:${n.cacheMiss||0} B:${n.cacheBypass||0} E:${n.cacheExpired||0}`],
    ['Cert Days',n.certDaysLeft==null?'--':String(n.certDaysLeft)+' d'],
  ]);
  kv($('proxy'),[
    ['State',p.active?'active':(p.suspendedByCap?'suspended (cap)':'stopped')],
    ['Established / IPs',`${p.established||0} / ${p.uniqueIps||0}`],
    ['Today',fmtGb(p.todayGb)],
    ['Month Up / Down',`${fmtGb(p.monthUpGb)} / ${fmtGb(p.monthDownGb)}`],
  ]);
  const ib=$('inbounds');ib.textContent='';
  for(const x of (p.inbounds||[])){
    const tr=document.createElement('tr');
    const cells=[x.label||x.tag,String(x.established||0),fmtBps(x.upBps||0),fmtBps(x.downBps||0),fmtGb(x.todayGb),fmtGb((x.monthUpGb||0)+(x.monthDownGb||0))];
    cells.forEach((txt,i)=>{const td=document.createElement('td');if(i>0)td.className='num';td.textContent=txt;tr.append(td);});
    ib.append(tr);
  }
  const sb=$('services');sb.textContent='';
  for(const s of (f.services||[])){
    const tr=document.createElement('tr');
    const td1=document.createElement('td');td1.textContent=s.name;
    const td2=document.createElement('td');td2.textContent=s.active?'active':'inactive';td2.className=s.active?'ok':'bad';
    const td3=document.createElement('td');td3.className='num';td3.textContent=String(s.restarts||0);
    const td4=document.createElement('td');td4.className='num';td4.textContent=s.memoryMb!=null?s.memoryMb.toFixed(1)+' MB':'--';
    tr.append(td1,td2,td3,td4);sb.append(tr);
  }
  const er=$('errors');er.textContent='';
  const list=f.recentErrors||[];
  if(!list.length){const d=document.createElement('div');d.className='mut';d.textContent='No errors in the last hour.';er.append(d);}
  else for(const e of list){const d=document.createElement('div');d.className='err-row';d.textContent=`[${e.service}] ${e.at} ${e.message}`;er.append(d);}
}
const es=new EventSource('/local-stream');
es.onopen=()=>{$('dot').className='dot ok';$('status').textContent='live (2s)';};
es.onerror=()=>{$('dot').className='dot bad';$('status').textContent='reconnecting...';};
es.onmessage=ev=>{try{render(JSON.parse(ev.data));}catch(_){}};
</script>
</body>
</html>
"""


class LiveSubscriber:
    def __init__(self, channel):
        self.channel = channel
        self.queue = queue.Queue(maxsize=4)


class LiveSampler:
    """Shared on-demand 2s telemetry sampler. Does zero work when active_clients == 0."""

    def __init__(self, agent=None, interval_sec=LIVE_INTERVAL_SEC, max_clients=LIVE_MAX_CLIENTS, sample_fn=None):
        self.agent = agent
        self.interval_sec = interval_sec
        self.max_clients = max_clients
        self.sample_fn = sample_fn
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._subscribers = set()
        self._latest_payload = None
        self._latest_at = 0.0
        self._stop = threading.Event()
        self._thread = None
        self._sample_count = 0
        self._reset_live_state()

    def _reset_live_state(self):
        self._live_window = None
        self._prev_cpu = None
        self._prev_xray = None
        self._slow_cache = {}

    def _ensure_thread_locked(self):
        if self._thread is None or not self._thread.is_alive():
            self._thread = threading.Thread(target=self._run, name='lvt-live-sampler', daemon=True)
            self._thread.start()

    @property
    def active_clients(self):
        with self._lock:
            return len(self._subscribers)

    @property
    def sample_count(self):
        with self._lock:
            return self._sample_count

    def subscribe(self, channel='remote'):
        with self._cond:
            if self._stop.is_set():
                return None
            same_channel = sum(1 for s in self._subscribers if s.channel == channel)
            if same_channel >= self.max_clients:
                return None
            sub = LiveSubscriber(channel)
            was_empty = len(self._subscribers) == 0
            self._subscribers.add(sub)
            if self._latest_payload is not None and (time.monotonic() - self._latest_at) <= self.interval_sec * 1.5:
                try:
                    sub.queue.put_nowait(self._latest_payload)
                except queue.Full:
                    pass
            if was_empty:
                self._reset_live_state()
                self._ensure_thread_locked()
            self._cond.notify_all()
            return sub

    def unsubscribe(self, sub):
        with self._cond:
            self._subscribers.discard(sub)
            if not self._subscribers:
                self._latest_payload = None
                self._latest_at = 0.0
                self._reset_live_state()
            self._cond.notify_all()

    def stop(self):
        self._stop.set()
        with self._cond:
            self._subscribers.clear()
            self._cond.notify_all()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=2.0)

    def _cached(self, key, ttl_sec, fn, default):
        now = time.monotonic()
        entry = self._slow_cache.get(key)
        if entry is not None and now - entry[0] < ttl_sec:
            return entry[1]
        try:
            val = fn()
        except Exception:
            val = entry[1] if entry is not None else default
        self._slow_cache[key] = (now, val)
        return val

    def _safe(self, fn, default):
        try:
            return fn()
        except Exception:
            return default

    def _snapshot_agent_state(self):
        if self.agent is None:
            return {}
        lock = getattr(self.agent, 'state_lock', None)
        if lock is not None:
            with lock:
                s = self.agent.state
                return copy.deepcopy({
                    k: s[k] for k in ('month', 'day', 'monthly', 'daily', 'instance', 'last', 'inbounds', 'suspended')
                    if k in s
                })
        s = getattr(self.agent, 'state', {})
        return copy.deepcopy({
            k: s[k] for k in ('month', 'day', 'monthly', 'daily', 'instance', 'last', 'inbounds', 'suspended')
            if k in s
        })

    def _read_block_torrent(self):
        try:
            rules = json.loads(XRAY.read_text()).get('routing', {}).get('rules', []) if XRAY.exists() else []
            return any(map(torrent, rules))
        except Exception:
            return False

    def _sample_live(self):
        # 1. Host CPU/net using LiveSampler's independent prev snapshot
        if self._prev_cpu is None:
            before = cpu_net()
            if self._stop.wait(0.15):
                after = cpu_net()
            else:
                after = cpu_net()
        else:
            before = self._prev_cpu
            after = cpu_net()
        self._prev_cpu = after
        host_data = host(before, after)
        hotspots = self._safe(disk_hotspots, {})
        if isinstance(hotspots, dict):
            host_data.update(hotspots)

        # 2. Independent Nginx log window (never touches Agent.window)
        if self._live_window is None:
            self._live_window = Window()
            self._safe(self._live_window.read, None)
            self._live_window.reset()
        else:
            self._safe(self._live_window.read, None)
        win_elapsed = max(0.1, time.time() - self._live_window.started)
        win_stats = dict(self._live_window.stats)
        self._live_window.reset()

        # 3. Cached slow probes
        traffic = self._cached('vnstat', 30, vnstat, None)
        cert = self._cached('cert', 60, certificate, None)
        services = self._cached('services', 15, services_status, [])
        errs = self._cached('errors', 10, lambda: recent_errors(max_age_sec=10), [])
        block_bt = self._cached('block_torrent', 30, self._read_block_torrent, False)

        # 4. Fast Nginx + Xray probes (read-only snapshot of Agent.state)
        nginx_active = self._safe(lambda: active('nginx'), False)
        active_conns = self._safe(stub, 0)
        xray_active = self._safe(lambda: active('xray'), False)
        conn_detail = self._safe(connections_detail, dict(total=0, unique_ips=0, ws_conns=0, reality_conns=0, by_tag={}))

        state_snap = self._snapshot_agent_state()
        today = dt.date.today().isoformat()
        update_usage(state_snap, today, None, '')
        live_rates = {}
        if xray_active:
            q = self._safe(query_xray_stats, None)
            if q is not None:
                instance, totals, per_inbound = q
                now_ts = time.time()
                update_usage(state_snap, today, totals, instance, per_inbound=per_inbound, now=now_ts)
                if self._prev_xray is not None:
                    prev_ts, prev_inst, prev_map = self._prev_xray
                    dt_sec = max(now_ts - prev_ts, 1e-3)
                    for tag, pair in per_inbound.items():
                        prev_pair = prev_map.get(tag, [0, 0])
                        if prev_inst == instance and pair[0] >= prev_pair[0] and pair[1] >= prev_pair[1]:
                            du, dd = pair[0] - prev_pair[0], pair[1] - prev_pair[1]
                        else:
                            du, dd = pair[0], pair[1]
                        live_rates[tag] = (max(0.0, du / dt_sec), max(0.0, dd / dt_sec))
                self._prev_xray = (now_ts, instance, copy.deepcopy(per_inbound))
        else:
            self._prev_xray = None

        monthly = state_snap.get('monthly', [0, 0])
        daily = state_snap.get('daily', 0)
        reqs = win_stats.get('requests', 0)
        bytes_out = win_stats.get('bytesOut', 0)
        return dict(
            t=int(time.time() * 1000),
            intervalSec=self.interval_sec,
            host=host_data,
            traffic=traffic,
            nginx=dict(
                active=nginx_active,
                activeConns=active_conns,
                certDaysLeft=cert,
                rps=round(reqs / win_elapsed, 2),
                bytesOutBps=round(bytes_out / win_elapsed, 2),
                s2xx=win_stats.get('s2xx', 0),
                s3xx=win_stats.get('s3xx', 0),
                s4xx=win_stats.get('s4xx', 0),
                s5xx=win_stats.get('s5xx', 0),
                blocked=win_stats.get('blocked', 0),
                limited=win_stats.get('limited', 0),
                cacheHit=win_stats.get('cacheHit', 0),
                cacheMiss=win_stats.get('cacheMiss', 0),
                cacheBypass=win_stats.get('cacheBypass', 0),
                cacheExpired=win_stats.get('cacheExpired', 0),
            ),
            proxy=dict(
                installed=XRAY.exists(),
                active=xray_active,
                port=8443,
                established=conn_detail['total'],
                uniqueIps=conn_detail['unique_ips'],
                monthUpGb=monthly[0] / GB,
                monthDownGb=monthly[1] / GB,
                todayGb=daily / GB,
                suspendedByCap=bool(state_snap.get('suspended', False)),
                blockTorrent=block_bt,
                inbounds=build_proxy_inbounds(state_snap, conn_detail.get('by_tag'), live_rates=live_rates or None),
            ),
            services=services,
            recentErrors=errs,
        )

    def _run(self):
        while not self._stop.is_set():
            with self._cond:
                while not self._subscribers and not self._stop.is_set():
                    self._cond.wait()
                if self._stop.is_set():
                    return
            started = time.monotonic()
            try:
                frame = self.sample_fn() if self.sample_fn is not None else self._sample_live()
                payload = json.dumps(frame, separators=(',', ':'), ensure_ascii=False)
            except Exception:
                payload = None
            now = time.monotonic()
            with self._cond:
                if payload is not None and self._subscribers:
                    self._sample_count += 1
                    self._latest_payload = payload
                    self._latest_at = now
                    for sub in list(self._subscribers):
                        if sub.queue.full():
                            try:
                                sub.queue.get_nowait()
                            except queue.Empty:
                                pass
                        try:
                            sub.queue.put_nowait(payload)
                        except queue.Full:
                            pass
            next_tick = started + self.interval_sec
            while not self._stop.is_set():
                with self._cond:
                    if not self._subscribers:
                        break
                    rem = next_tick - time.monotonic()
                    if rem <= 0:
                        break
                    self._cond.wait(timeout=rem)


class _LiveHttpServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class _LiveRequestHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, format, *args):
        return

    def _send_empty(self, status, extra_headers=None):
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', '0')
        self.send_header('Connection', 'close')
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()

    def _write_sse(self, data):
        self.wfile.write(data)
        self.wfile.flush()

    def _client_disconnected(self):
        try:
            r, _, _ = select.select([self.connection], [], [], 0)
            if r:
                return self.connection.recv(1, socket.MSG_PEEK) == b''
        except (OSError, ValueError):
            return True
        return False

    def _stream_sse(self, sub, origin=None, exp_ms=None):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Accel-Buffering', 'no')
        self.send_header('Connection', 'close')
        if origin:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.end_headers()
        self.close_connection = True
        try:
            while not self.server.stopping.is_set():
                if self._client_disconnected():
                    break
                if exp_ms is not None:
                    remaining_ms = exp_ms - int(time.time() * 1000)
                    if remaining_ms <= 0:
                        self._write_sse(b'event: expired\ndata: {"reason":"token_expired"}\n\n')
                        break
                    wait_sec = min(remaining_ms / 1000.0, 0.5)
                else:
                    wait_sec = 0.5
                try:
                    payload = sub.queue.get(timeout=wait_sec)
                except queue.Empty:
                    continue
                if self._client_disconnected():
                    break
                if exp_ms is not None and int(time.time() * 1000) >= exp_ms:
                    self._write_sse(b'event: expired\ndata: {"reason":"token_expired"}\n\n')
                    break
                self._write_sse(('data: ' + payload + '\n\n').encode('utf-8'))
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            self.server.sampler.unsubscribe(sub)

    def do_OPTIONS(self):
        path = urllib.parse.urlsplit(self.path).path
        if path != '/stream':
            self._send_empty(404)
            return
        origin = (self.headers.get('Origin') or '').strip()
        if origin not in LIVE_ALLOWED_ORIGINS:
            self._send_empty(403)
            return
        self._send_empty(204, {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Cache-Control',
            'Access-Control-Max-Age': '600',
            'Vary': 'Origin',
        })

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == '/stream':
            origin = (self.headers.get('Origin') or '').strip()
            auth = self.headers.get('Authorization') or ''
            secret = self.server.get_secret()
            exp_ms = verify_live_token(secret, auth, origin)
            if exp_ms is None:
                self._send_empty(403)
                return
            sub = self.server.sampler.subscribe(channel='remote')
            if sub is None:
                self._send_empty(429, {
                    'Access-Control-Allow-Origin': origin,
                    'Vary': 'Origin',
                })
                return
            self._stream_sse(sub, origin=origin, exp_ms=exp_ms)
            return
        if path in ('/', '/local-stream'):
            if 'X-Lvt-Via-Nginx' in self.headers:
                self._send_empty(403)
                return
            if path == '/':
                body = EMERGENCY_UI_HTML.encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.send_header('Content-Security-Policy',
                                 "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'")
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Connection', 'close')
                self.end_headers()
                self.wfile.write(body)
                return
            sub = self.server.sampler.subscribe(channel='local')
            if sub is None:
                self._send_empty(429)
                return
            self._stream_sse(sub)
            return
        self._send_empty(404)


class LiveSseServer:
    def __init__(self, get_secret, sampler=None, agent=None, host=LIVE_BIND_HOST,
                 port=LIVE_BIND_PORT, max_clients=LIVE_MAX_CLIENTS, interval_sec=LIVE_INTERVAL_SEC):
        self.sampler = sampler or LiveSampler(agent=agent, interval_sec=interval_sec, max_clients=max_clients)
        self.stopping = threading.Event()
        self.httpd = _LiveHttpServer((host, port), _LiveRequestHandler)
        self.httpd.get_secret = get_secret
        self.httpd.sampler = self.sampler
        self.httpd.stopping = self.stopping
        self._thread = None

    @property
    def port(self):
        return self.httpd.server_address[1]

    def start(self):
        self._thread = threading.Thread(target=self.httpd.serve_forever, kwargs={'poll_interval': 0.25},
                                        name='lvt-live-http', daemon=True)
        self._thread.start()
        return self

    def close(self):
        self.stopping.set()
        self.sampler.stop()
        self.httpd.shutdown()
        self.httpd.server_close()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2.0)


def start_live_server(agent, host=LIVE_BIND_HOST, port=LIVE_BIND_PORT):
    server = LiveSseServer(lambda: (agent.conf or {}).get('token', ''), agent=agent, host=host, port=port)
    return server.start()


def stub():
    with urllib.request.urlopen('http://127.0.0.1:8081/status', timeout=2) as r:
        return int(r.read(512).split()[2])


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def sync(conf, report):
    check(conf['endpoint'] == ORIGIN+'/api/vps/agent/sync')
    check(len(conf['token']) >= 32)
    body = dict(ts=int(time.time()*1000), nonce=uuid.uuid4().hex, report=report)
    req = urllib.request.Request(conf['endpoint'], json.dumps(body).encode(), headers={
        'Authorization': 'Bearer '+conf['token'], 'Origin': ORIGIN, 'Content-Type': 'application/json',
        'User-Agent': f'Lvtushouji-Edge-Agent/{AGENT_VERSION} (+https://lvtushouji.xyz)', 'Accept': 'application/json'})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    with opener.open(req, timeout=12) as r:
        obj = json.loads(r.read(131072))
        check(obj['ok'] is True)
        return validate(obj['view']), obj['commands']


class Agent:
    def __init__(self, dry=False):
        self.dry = dry
        self.state_lock = threading.RLock()
        self.state = json.loads(STATE.read_text()) if STATE.exists() else {}
        self.window = Window()
        self.before = cpu_net()
        self.errors = set()
        self.ready = False
        self.protected = ['127.0.0.0/8'] + [ip for ip in run('hostname', '-I').split() if ':' not in ip]
        self.load()
        if self.state.get('view'):
            validate(self.state['view'])

    def load(self):
        check(CONFIG.stat().st_mode & 0o077 == 0 and CONFIG.stat().st_uid == 0)
        self.conf = json.loads(CONFIG.read_text())
        self.local = self.conf.get('allowControl') is True and not self.dry
        protect = self.protected + self.conf.get('protectedCidrs', [])
        if getattr(self, 'protect', None) != protect:
            self.ready = False
        self.protect = protect
        self.control = self.local and (self.state.get('view') or {}).get('controlEnabled', False)

    def save(self):
        if not self.dry:
            lock = getattr(self, 'state_lock', None)
            if lock is not None:
                with lock:
                    payload = json.dumps(self.state)
            else:
                payload = json.dumps(self.state)
            atomic(STATE, payload)

    def probe(self, fn, default=None):
        try:
            return fn()
        except Exception as exc:
            self.errors.add(fn.__name__ + ': ' + type(exc).__name__)
            return default

    def report(self):
        s = self.state
        after = sample_end(self.before)
        conn_detail = self.probe(connections_detail, dict(total=0, unique_ips=0, ws_conns=0, reality_conns=0, by_tag={}))
        count, unique = conn_detail['total'], conn_detail['unique_ips']
        ssh = self.probe(ssh_failures, Counter())
        lock = getattr(self, 'state_lock', None)
        if lock is not None:
            with lock:
                up, down = s.get('monthly', [0, 0])
                daily = s.get('daily', 0)
                suspended = s.get('suspended', False)
                inbounds = build_proxy_inbounds(s, conn_detail.get('by_tag'))
        else:
            up, down = s.get('monthly', [0, 0])
            daily = s.get('daily', 0)
            suspended = s.get('suspended', False)
            inbounds = build_proxy_inbounds(s, conn_detail.get('by_tag'))
        traffic = self.probe(vnstat)
        cert = self.probe(certificate)
        current = self.probe(stub, 0)
        hotspots = self.probe(disk_hotspots, {})
        services = self.probe(services_status, [])
        errs = self.probe(recent_errors, [])
        host_info = host(self.before, after)
        if isinstance(hotspots, dict):
            host_info.update(hotspots)
        rules = json.loads(XRAY.read_text()).get('routing', {}).get('rules', []) if XRAY.exists() else []
        bans = [dict(ip=ip, until=iso(end), source='auto', reason='扫描路径异常请求')
                for ip, end in s.get('bans', {}).items()]
        return dict(agentVersion=AGENT_VERSION, nodeTime=iso(), host=host_info, traffic=traffic,
                    nginx=dict(active=active('nginx'), activeConns=current, certDaysLeft=cert,
                               window=self.window.report()),
                    proxy=dict(installed=XRAY.exists(), active=active('xray'), port=8443, established=count,
                               uniqueIps=unique, monthUpGb=up/GB, monthDownGb=down/GB, todayGb=daily/GB,
                               suspendedByCap=suspended, blockTorrent=any(map(torrent, rules)),
                               inbounds=inbounds),
                    firewall=dict(ufwActive=run('ufw', 'status').startswith('Status: active'),
                                  guardRules=s.get('guardRules', 0), bans=bans,
                                  sshFailures=sum(ssh.values()), sshTopIps=top(ssh)),
                    services=services,
                    recentErrors=errs,
                    applied=dict(configHash=s.get('hash', ''), appliedAt=s.get('at', ''),
                                 controlEnabled=self.control, localControlAllowed=self.local,
                                 errors=sorted(self.errors)),
                    commandResults=[s['seen'][k]['result'] for k in s.get('pending', [])][:20])

    def reconcile(self, view):
        s = self.state
        if not (self.local and view['controlEnabled']):
            # Revoke transient bans when leaving management mode. Static policy remains in force.
            if self.local and self.control and s.get('bans'):
                guard(rules_for(s['view'], {}, self.protect))
                s['bans'] = {}
            s.update(view=view, hash='', at='')
            self.control = False
            self.ready = False
            self.window.scans.clear()
            return
        bans = next_bans(self.window, view['autoBan'], s.get('bans', {}), self.protect, time.time())
        suspend = capped(s, view['proxy'])
        lines = rules_for(view, bans, self.protect)
        if not self.ready or view != s.get('view') or suspend != s.get('suspended'):
            apply(view, lines, suspend)
            s.update(view=view, hash=view['configHash'], at=iso(), suspended=suspend)
            self.ready = True
        elif bans != s.get('bans'):
            guard(lines)
        self.control = True
        s.update(bans=bans, guardRules=len(lines))

    def execute(self, cmd):
        name = cmd['command']
        if name in ('unban', 'flush_bans'):
            bans = dict(self.state.get('bans', {}))
            if name == 'unban':
                bans.pop(str(ipaddress.IPv4Address(cmd['arg'])), None)
            else:
                bans.clear()
            lines = rules_for(self.state['view'], bans, self.protect)
            guard(lines)
            self.state.update(bans=bans, guardRules=len(lines))
        elif name in ('restart_nginx', 'reload_nginx'):
            run('nginx', '-t')
            run('systemctl', name.split('_')[0], 'nginx')
            check(active('nginx'))
        elif name == 'restart_xray':
            check(self.state['view']['proxy']['enabled'] and not self.state.get('suspended'))
            test_xray(XRAY.read_text())
            set_xray(True, True)
        elif name == 'renew_cert':
            run('certbot', 'renew', '--cert-name', 'cn.lvtushouji.xyz', '--non-interactive', timeout=180)
            return '证书续期检查完成，未到期会跳过'
        elif name == 'purge_cache':
            check(CACHE.resolve() == CACHE and CACHE.is_dir())
            for root, _, files in os.walk(CACHE, followlinks=False):
                for file in files:
                    if re.fullmatch('[0-9a-f]{32}', file):
                        (Path(root)/file).unlink(missing_ok=True)
        else:
            raise ValueError('unknown command')
        return '已执行'

    def command(self, cmd):
        key = cmd['id']
        check(re.fullmatch('[A-Za-z0-9_-]{4,64}', key))
        seen = self.state.setdefault('seen', {})
        pending = self.state.setdefault('pending', [])
        if key not in pending:
            pending.append(key)
        if key in seen:
            return
        result = dict(id=key, ok=False, message='执行中断，未重试')
        seen[key] = dict(ts=time.time(), result=result)
        self.save()  # crash fence before invoking a side effect
        try:
            self.load()
            check(self.control and self.ready)
            expires = dt.datetime.fromisoformat(cmd['expiresAt']).timestamp()
            check(0 < expires-time.time() <= 2100)
            result.update(message=self.execute(cmd), ok=True)
        except Exception as exc:
            result.update(message='本地权限、有效期或执行检查失败 ' + type(exc).__name__)
        self.save()

    def tick(self, due, check_only=False):
        self.load()
        self.probe(self.window.read)
        s = self.state
        v = s.get('view')
        if due or (self.control and (v['proxy']['monthlyCapGb'] or v['proxy']['dailyCapGb'])):
            self.probe(self.sample_now)
        if v and self.control and (not due or not self.ready):
            old = (s.get('bans'), s.get('suspended'), s.get('at'))
            self.reconcile(v)
            if old != (s.get('bans'), s.get('suspended'), s.get('at')):
                self.save()
        if not due:
            return
        self.save()
        report = self.report()
        if self.dry:
            print('probes:', report['applied']['errors'], 'nginx:', report['nginx']['active'],
                  'proxy:', report['proxy']['active'], 'certDays:', report['nginx']['certDaysLeft'])
        if check_only:
            check(not self.errors)
            return
        view, commands = sync(self.conf, report)
        if self.dry:
            print('sync ok, interval:', view['syncIntervalSec'])
            check(not self.errors)
            return
        self.errors.clear()
        self.before = cpu_net()
        self.window.reset()
        s['pending'] = s.get('pending', [])[len(report['commandResults']):]
        s['seen'] = {k: rec for k, rec in s.get('seen', {}).items()
                     if time.time()-rec['ts'] < 86400 or k in s['pending']}
        self.reconcile(view)
        self.save()
        if self.control:
            for cmd in commands[:5]:
                self.command(cmd)

    def sample_now(self):
        lock = getattr(self, 'state_lock', None)
        if lock is not None:
            with lock:
                sample(self.state)
        else:
            sample(self.state)


def main():
    parser = argparse.ArgumentParser()
    for flag in ['once', 'dry-run', 'check-only', 'init', 'stats', 'recover']:
        parser.add_argument('--'+flag, action='store_true')
    args = parser.parse_args()
    if args.init:
        token = sys.stdin.read().strip()
        if token:
            check(len(token) >= 32)
            conf = json.loads(CONFIG.read_text()) if CONFIG.exists() else dict(
                allowControl=False, protectedCidrs=[], endpoint=ORIGIN+'/api/vps/agent/sync')
            conf.update(token=token)
            atomic(CONFIG, json.dumps(conf, indent=2))
        check(CONFIG.exists())
        write_files({p: text for p, text in nginx_files(BASE, []).items() if not p.exists()})
        return
    if args.stats:
        install_stats()
        return
    if args.recover:
        conf = json.loads(CONFIG.read_text())
        conf.update(allowControl=False)
        atomic(CONFIG, json.dumps(conf, indent=2))
        guard([])
        if PAUSE.exists():
            mark_pause(False)
            set_xray(True)
        write_files(nginx_files(BASE, []))
        run('nginx', '-t')
        run('systemctl', 'reload', 'nginx')
        if STATE.exists():
            state = json.loads(STATE.read_text())
            state.update(view=None, hash='', at='', bans={}, guardRules=0)
            atomic(STATE, json.dumps(state))
        return
    agent = Agent(args.dry_run or args.check_only)
    if args.once or agent.dry:
        agent.tick(True, args.check_only)
        return
    try:
        start_live_server(agent)
    except Exception as exc:
        msg = 'live_sse: ' + type(exc).__name__
        print(msg, file=sys.stderr, flush=True)
        agent.errors.add(msg)
    deadline = 0
    backoff = 60
    while True:
        now = time.monotonic()
        due = now >= deadline
        try:
            agent.tick(due)
            if due:
                deadline = now + agent.state['view']['syncIntervalSec']
                backoff = 60
        except Exception as exc:
            code = str(getattr(exc, 'code', ''))
            msg = 'agent: ' + type(exc).__name__ + ' ' + code
            if msg not in agent.errors:
                print(msg, file=sys.stderr, flush=True)
            agent.errors.add(msg)
            if due:
                deadline = now + backoff
                backoff = min(backoff*2, 600)
        time.sleep(max(1, 5-(time.monotonic()-now)))


if __name__ == '__main__':
    main()

