#!/usr/bin/env python3
"""Outbound-only Debian 12 monitor."""
import argparse, datetime as dt, ipaddress, json, os, re, shutil, socket, ssl
import subprocess, sys, tempfile, time, urllib.request, uuid
from collections import Counter, deque
from pathlib import Path

CONFIG = Path('/etc/lvt-agent/agent.json')
STATE = Path('/var/lib/lvt-agent/state.json')
PAUSE = STATE.with_name('proxy-paused')
XRAY = Path('/usr/local/etc/xray/config.json')
LOG = Path('/var/log/nginx/lvt-access.log')
CACHE = Path('/var/cache/nginx/lvtushouji')
ORIGIN = 'https://lvtushouji.xyz'
GB = 1024**3
BASE = dict(apiRatePerSec=20, apiBurst=40, downloadConnPerIp=8,
            downloadRateKBps=0, extraBlockedPaths=[], blockScannerPaths=True)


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
        if len(parts) != 5:
            return
        ip, code, group, cache, size = parts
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
        if len(self.ips) < 20000 or ip in self.ips:
            self.ips[ip] += 1
            self.bad[ip] += code.startswith('4')
        if len(self.paths) < 200:
            self.paths[group] += 1

    def report(self):
        return dict(self.stats, seconds=max(1, round(time.time()-self.started)),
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
    mem = {row.split(':')[0]: int(row.split()[1]) / 1024
           for row in Path('/proc/meminfo').read_text().splitlines()}
    disk = shutil.disk_usage('/')
    one, five, fifteen = os.getloadavg()
    return dict(hostname=socket.gethostname(), uptimeSec=int(time.clock_gettime(time.CLOCK_BOOTTIME)),
                load1=one, load5=five, load15=fifteen, cpuPct=100*(ticks-idle)/max(ticks, 1),
                memTotalMb=mem['MemTotal'], memUsedMb=mem['MemTotal']-mem['MemAvailable'],
                swapUsedMb=mem['SwapTotal']-mem['SwapFree'], diskTotalGb=disk.total/GB,
                diskUsedGb=disk.used/GB, netRxBps=max(rx, 0)/elapsed, netTxBps=max(tx, 0)/elapsed)


def vnstat():
    iface = run('ip', '-4', 'route', 'show', 'default').split(' dev ')[1].split()[0]
    data = json.loads(run('vnstat', '-i', iface, '--json'))['interfaces'][0]['traffic']
    today = dt.date.today()
    def totals(kind):
        for item in reversed(data[kind]):
            d = item['date']
            if (d['year'], d['month'], d.get('day', today.day)) == (today.year, today.month, today.day):
                return item['rx']/GB, item['tx']/GB
        return 0, 0
    rx, tx = totals('month')
    return dict(monthRxGb=rx, monthTxGb=tx, monthTotalGb=rx+tx, todayTotalGb=sum(totals('day')))


def update_usage(state, date, values, instance):
    if state.get('month') != date[:7]:
        state.update(month=date[:7], monthly=[0, 0])
    if state.get('day') != date:
        state.update(day=date, daily=0)
    if values is None:
        return
    for i, value in enumerate(values):
        prev = state.get('last', [0, 0])[i]
        delta = value-prev if state.get('instance') == instance and value >= prev else value
        state['monthly'][i] += delta
        state['daily'] += delta
    state.update(instance=instance, last=values)


def sample(state):
    today = dt.date.today().isoformat()
    update_usage(state, today, None, '')
    if active('xray'):
        instance = run('systemctl', 'show', 'xray', '-p', 'InvocationID', '--value')
        raw = run('xray', 'api', 'statsquery', '--server=127.0.0.1:10085')
        stats = json.loads(raw).get('stat', [])
        counters = {s['name']: int(s.get('value', 0)) for s in stats}
        names = ['inbound>>>vless-reality-8443>>>traffic>>>' + k for k in ['uplink', 'downlink']]
        check(all(k in counters for k in names))
        update_usage(state, today, [counters[k] + counters.get(k.replace('vless-reality-8443', 'trojan-ws-443'), 0)
                                    for k in names], instance)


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


def connections():
    text = run('ss', '-Htn', 'state', 'established', 'sport', '=', ':8443')
    ips = [line.split()[-1].rsplit(':', 1)[0] for line in text.splitlines()]
    ws = run('ss', '-Htn', 'state', 'established', 'sport', '=', ':18089')
    # The loopback peer is nginx. Never count it as a distinct public client.
    return len(ips) + len(ws.splitlines()), len(set(ips))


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
        'User-Agent': 'Lvtushouji-Edge-Agent/1.0.0 (+https://lvtushouji.xyz)', 'Accept': 'application/json'})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    with opener.open(req, timeout=12) as r:
        obj = json.loads(r.read(131072))
        check(obj['ok'] is True)
        return validate(obj['view']), obj['commands']


class Agent:
    def __init__(self, dry=False):
        self.dry = dry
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
            atomic(STATE, json.dumps(self.state))

    def probe(self, fn, default=None):
        try:
            return fn()
        except Exception as exc:
            self.errors.add(fn.__name__ + ': ' + type(exc).__name__)
            return default

    def report(self):
        s = self.state
        after = sample_end(self.before)
        count, unique = self.probe(connections, (0, 0))
        ssh = self.probe(ssh_failures, Counter())
        up, down = s['monthly']
        traffic = self.probe(vnstat)
        cert = self.probe(certificate)
        current = self.probe(stub, 0)
        rules = json.loads(XRAY.read_text()).get('routing', {}).get('rules', [])
        bans = [dict(ip=ip, until=iso(end), source='auto', reason='扫描路径异常请求')
                for ip, end in s.get('bans', {}).items()]
        return dict(agentVersion='1.0.0', nodeTime=iso(), host=host(self.before, after), traffic=traffic,
                    nginx=dict(active=active('nginx'), activeConns=current, certDaysLeft=cert,
                               window=self.window.report()),
                    proxy=dict(installed=XRAY.exists(), active=active('xray'), port=8443, established=count,
                               uniqueIps=unique, monthUpGb=up/GB, monthDownGb=down/GB, todayGb=s['daily']/GB,
                               suspendedByCap=s.get('suspended', False), blockTorrent=any(map(torrent, rules))),
                    firewall=dict(ufwActive=run('ufw', 'status').startswith('Status: active'),
                                  guardRules=s.get('guardRules', 0), bans=bans,
                                  sshFailures=sum(ssh.values()), sshTopIps=top(ssh)),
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

