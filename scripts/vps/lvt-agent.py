#!/usr/bin/env python3
"""Outbound-only Debian 12 monitor with loopback live SSE and v1.2 multi-protocol management."""
import argparse, base64, calendar, copy, datetime as dt, hashlib, hmac, ipaddress, json, math
import os, queue, re, secrets, select, shutil, socket, ssl, stat, subprocess, sys, tempfile
import threading, time, urllib.parse, urllib.request, uuid
from collections import Counter, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CONFIG = Path('/etc/lvt-agent/agent.json')
STATE = Path('/var/lib/lvt-agent/state.json')
PAUSE = STATE.with_name('proxy-paused')
DEVICE_SECRETS = Path('/var/lib/lvt-agent/device-secrets.json')
DEVICES_DIR = Path('/var/lib/lvt-agent/devices')
XRAY = Path('/usr/local/etc/xray/config.json')
HYSTERIA_CFG = Path('/etc/hysteria/config.yaml')
HYSTERIA_STATS_URL = 'http://127.0.0.1:19999'
NGINX_SITE = Path('/etc/nginx/sites-available/lvtushouji')
LOG = Path('/var/log/nginx/lvt-access.log')
CACHE = Path('/var/cache/nginx/lvtushouji')
ORIGIN = 'https://lvtushouji.xyz'
PROXY_HOST = 'cn.lvtushouji.xyz'
AGENT_VERSION = '1.2.0'
GB = 1024**3
BASE = dict(apiRatePerSec=20, apiBurst=40, downloadConnPerIp=8,
            downloadRateKBps=0, extraBlockedPaths=[], blockScannerPaths=True)

LIVE_BIND_HOST = '127.0.0.1'
LIVE_BIND_PORT = 18088
LIVE_MAX_CLIENTS = 3
LIVE_INTERVAL_SEC = 1
TCP_STALE_IDLE_MS = 45_000
SSH_STALE_IDLE_MS = 180_000
LIVE_ALLOWED_ORIGINS = frozenset({
    'https://lvtushouji.xyz',
    'https://cn.lvtushouji.xyz',
    'https://cn.lvtushouji.dpdns.org',
})
PROXY_PROTOCOLS = ('trojan', 'xhttp', 'reality', 'hysteria2')
CLIENT_CHANNEL_ORDER = ('trojan', 'xhttp', 'reality', 'hysteria2', 'web', 'ssh')
PROXY_CHANNEL_SET = frozenset({'trojan', 'xhttp', 'reality', 'hysteria2'})
PROXY_INBOUNDS = (
    ('trojan-ws-443', 'Trojan WS · 443', 443),
    ('vless-xhttp-443', 'VLESS XHTTP · 443', 443),
    ('vless-reality-8443', 'VLESS Reality · 8443', 8443),
)
CORE_PROXY_INBOUND_TAGS = frozenset({'trojan-ws-443', 'vless-reality-8443'})
HYSTERIA_INBOUND_META = ('hysteria2-8443', 'Hysteria2 · 8443/udp', 8443)
LIVE_SERVICES = ('nginx', 'xray', 'lvt-agent', 'vnstat')
OUTBOUND_PROBES = (
    ('CF 回源', 'lvtushouji.xyz', 443),
    ('Cloudflare DNS', '1.1.1.1', 443),
    ('Google', 'www.google.com', 443),
)

_LIVE_AUTH_RE = re.compile(r'^Bearer v1\.([0-9]{1,16})\.([0-9a-fA-F]{32})\.([0-9a-fA-F]{64})$')
_DEV_EXPORT_AUTH_RE = re.compile(r'^Bearer dev1\.([0-9]{1,16})\.([0-9a-fA-F]{32})\.([0-9a-fA-F]{64})$')
_SYNC_TRIGGER_AUTH_RE = re.compile(r'^Bearer sync1\.([0-9]{1,16})\.([0-9a-fA-F]{32})\.([0-9a-fA-F]{64})$')
_DEVICE_ID_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{1,23}$')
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
    (re.compile(r'\b(?:v1|dev1|sync1)\.\d+\.[0-9a-fA-F]{16,}\.[0-9a-fA-F]{32,}\b'), '[REDACTED]'),
    (re.compile(r'(?i)\b(authorization|token|secret|password|apikey|api_key)\s*[:=]\s*[^\s"\'`,;&]+'), r'\1=[REDACTED]'),
    (re.compile(r'(?i)\b(trojan|vless|hysteria2|hy2)://[^\s"\'`,;]+'), r'\1://[REDACTED]'),
)
_DISK_HOTSPOTS_LOCK = threading.Lock()
_DISK_HOTSPOTS_CACHE = {'at': 0.0, 'value': None}
_RECENT_ERRORS_LOCK = threading.Lock()
_RECENT_ERRORS_CACHE = {'at': 0.0, 'value': None}
_PROBES_LOCK = threading.Lock()
_PROBES_CACHE = {'at': 0.0, 'value': None}
_CAKE_LOCK = threading.Lock()
_CAKE_CACHE = {'at': 0.0, 'value': None}
_INVOCATION_LOCK = threading.Lock()
_INVOCATION_CACHE = {}
_PROC_CPU_LOCK = threading.Lock()
_PROC_CPU_PREV = {'at': 0.0, 'ticks': {}}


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
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode='w', encoding='utf-8', newline='\n') as tmp:
        name = Path(tmp.name)
        try:
            tmp.write(content)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.close()
            if path.exists() and hasattr(os, 'chown'):
                st = path.stat()
                os.chown(name, st.st_uid, st.st_gid)
            os.chmod(name, mode)
            os.replace(name, path)
        finally:
            name.unlink(missing_ok=True)


def percentile(sorted_vals, pct):
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = (pct / 100.0) * (len(sorted_vals) - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(sorted_vals[lo])
    return float(sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo))


def x25519_public_key_b64url(private_key_b64):
    """Derive unpadded base64url X25519 public key (RFC 7748) strictly in-memory."""
    if not isinstance(private_key_b64, str) or not private_key_b64.strip():
        return ''
    try:
        tok = private_key_b64.strip()
        raw = base64.urlsafe_b64decode(tok + '=' * (-len(tok) % 4))
    except Exception:
        return ''
    if len(raw) != 32:
        return ''
    k = bytearray(raw)
    k[0] &= 248
    k[31] &= 127
    k[31] |= 64
    scalar = int.from_bytes(k, 'little')
    p = (1 << 255) - 19
    a24 = 121665
    x_1 = 9
    x_2, z_2, x_3, z_3 = 1, 0, x_1, 1
    swap = 0
    for t in range(254, -1, -1):
        k_t = (scalar >> t) & 1
        swap ^= k_t
        if swap:
            x_2, x_3 = x_3, x_2
            z_2, z_3 = z_3, z_2
        swap = k_t
        a_sum = (x_2 + z_2) % p
        aa = (a_sum * a_sum) % p
        b_diff = (x_2 - z_2) % p
        bb = (b_diff * b_diff) % p
        e_diff = (aa - bb) % p
        c_sum = (x_3 + z_3) % p
        d_diff = (x_3 - z_3) % p
        da = (d_diff * a_sum) % p
        cb = (c_sum * b_diff) % p
        x_3 = pow(da + cb, 2, p)
        z_3 = (x_1 * pow(da - cb, 2, p)) % p
        x_2 = (aa * bb) % p
        z_2 = (e_diff * (aa + a24 * e_diff)) % p
    if swap:
        x_2, x_3 = x_3, x_2
        z_2, z_3 = z_3, z_2
    u = (x_2 * pow(z_2, p - 2, p)) % p
    return base64.urlsafe_b64encode(u.to_bytes(32, 'little')).rstrip(b'=').decode('ascii')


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
    if 'proxyDevices' in v and v['proxyDevices'] is not None:
        devs = v['proxyDevices']
        check(isinstance(devs, list) and len(devs) <= 20)
        seen_ids = set()
        for d in devs:
            check(isinstance(d, dict))
            did = d.get('id')
            check(isinstance(did, str) and bool(_DEVICE_ID_RE.fullmatch(did))
                  and did not in ('default', 'api') and did not in seen_ids)
            seen_ids.add(did)
            label = d.get('label')
            check(isinstance(label, str) and len(label) <= 40 and bool(label.strip()))
            check(type(d.get('enabled')) is bool)
            protos = d.get('protocols')
            check(isinstance(protos, list) and 1 <= len(protos) <= 4
                  and all(isinstance(x, str) and x in PROXY_PROTOCOLS for x in protos))
            cap = d.get('monthlyCapGb')
            check(type(cap) in (float, int) and 0 <= cap <= 100000)
            if 'note' in d and d['note'] is not None:
                check(isinstance(d['note'], str) and len(d['note']) <= 120)
            if 'createdAt' in d and d['createdAt'] is not None:
                check(isinstance(d['createdAt'], str) and len(d['createdAt']) <= 40)
            if 'expiresAt' in d and d['expiresAt'] is not None:
                check(isinstance(d['expiresAt'], str) and len(d['expiresAt']) <= 40)
            if 'keyVersion' in d and d['keyVersion'] is not None:
                check(type(d['keyVersion']) is int and 1 <= d['keyVersion'] <= 10000)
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


def _unquote_yaml_scalar(val):
    s = (val or '').strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ('"', "'"):
        if s[0] == '"':
            try:
                return json.loads(s)
            except Exception:
                return s[1:-1]
        return s[1:-1]
    return s


def parse_hysteria_config(yaml_text):
    """Parse key sections of /etc/hysteria/config.yaml using pure stdlib."""
    info = dict(port=8443, statsListen='127.0.0.1:19999', statsSecret='', userpass={})
    section = ''
    in_userpass = False
    userpass_indent = 0
    for raw_line in (yaml_text or '').splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith('#'):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(' '))
        if indent == 0:
            in_userpass = False
            if ':' in stripped:
                k, v = stripped.split(':', 1)
                k = k.strip()
                v = v.strip()
                section = k
                if k == 'listen' and v:
                    m = re.search(r':(\d+)$', _unquote_yaml_scalar(v))
                    if m:
                        info['port'] = int(m.group(1))
            continue
        if in_userpass:
            if indent <= userpass_indent:
                in_userpass = False
            elif ':' in stripped:
                u, pw = stripped.split(':', 1)
                u = _unquote_yaml_scalar(u)
                pw = _unquote_yaml_scalar(pw)
                if u and pw:
                    info['userpass'][u] = pw
                continue
        if section == 'auth' and stripped.startswith('userpass:'):
            in_userpass = True
            userpass_indent = indent
        elif section == 'trafficStats' and ':' in stripped:
            k, v = stripped.split(':', 1)
            k = k.strip()
            v = _unquote_yaml_scalar(v)
            if k == 'listen' and v:
                info['statsListen'] = v
            elif k == 'secret' and v:
                info['statsSecret'] = v
    return info


def render_hysteria_userpass(yaml_text, users_map):
    """Idempotently sync auth.userpass while strictly preserving the default user."""
    parsed = parse_hysteria_config(yaml_text)
    existing = dict(parsed.get('userpass', {}))
    desired = {}
    if 'default' in existing:
        desired['default'] = existing['default']
    elif 'default' in users_map:
        desired['default'] = users_map['default']
    for uid in sorted(users_map):
        if uid == 'default':
            continue
        if users_map[uid]:
            desired[uid] = users_map[uid]
    if desired == existing:
        return yaml_text
    eol = '\r\n' if '\r\n' in yaml_text else '\n'
    marker_re = re.compile(
        r'^([ \t]*)# BEGIN LVT_HY2_USERS\r?\n.*?^[ \t]*# END LVT_HY2_USERS[ \t]*$',
        re.MULTILINE | re.DOTALL,
    )
    m = marker_re.search(yaml_text)
    if m:
        ind = m.group(1)
        body_lines = [f'{ind}# BEGIN LVT_HY2_USERS']
        if 'default' in desired:
            body_lines.append(f'{ind}default: {json.dumps(desired["default"])}')
        for uid in sorted(k for k in desired if k != 'default'):
            body_lines.append(f'{ind}{uid}: {json.dumps(desired[uid])}')
        body_lines.append(f'{ind}# END LVT_HY2_USERS')
        return yaml_text[:m.start()] + eol.join(body_lines) + yaml_text[m.end():]
    lines = yaml_text.splitlines(True)
    out = []
    i = 0
    in_auth = False
    replaced = False
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        indent = len(line) - len(line.lstrip(' '))
        if indent == 0 and stripped and not stripped.startswith('#'):
            in_auth = stripped.startswith('auth:')
        if in_auth and stripped.startswith('userpass:') and not replaced:
            out.append(line)
            child_ind = ' ' * (indent + 2)
            out.append(f'{child_ind}# BEGIN LVT_HY2_USERS{eol}')
            if 'default' in desired:
                out.append(f'{child_ind}default: {json.dumps(desired["default"])}{eol}')
            for uid in sorted(k for k in desired if k != 'default'):
                out.append(f'{child_ind}{uid}: {json.dumps(desired[uid])}{eol}')
            out.append(f'{child_ind}# END LVT_HY2_USERS{eol}')
            replaced = True
            i += 1
            while i < len(lines):
                nxt = lines[i]
                ns = nxt.strip()
                ni = len(nxt) - len(nxt.lstrip(' '))
                if ns and ni <= indent:
                    break
                i += 1
            continue
        out.append(line)
        i += 1
    if not replaced:
        raise ValueError('hysteria config missing auth.userpass')
    return ''.join(out)


def load_device_secrets():
    if not DEVICE_SECRETS.exists():
        return {}
    try:
        data = json.loads(DEVICE_SECRETS.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_device_secrets(secrets_map):
    DEVICE_SECRETS.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    atomic(DEVICE_SECRETS, json.dumps(secrets_map, indent=2, sort_keys=True) + '\n', 0o600)


def ensure_device_secrets(specs, secrets_map):
    """Ensure local credentials exist for each sub-device and rotate when keyVersion increments."""
    updated = {k: dict(v) for k, v in (secrets_map or {}).items() if isinstance(v, dict)}
    wanted = {s['id'] for s in specs}
    changed = False
    for stale_id in [k for k in updated if k not in wanted]:
        updated.pop(stale_id, None)
        changed = True
    for spec in specs:
        did = spec['id']
        want_ver = int(spec.get('keyVersion') or 1)
        sec = updated.get(did)
        if not isinstance(sec, dict):
            sec = {}
            updated[did] = sec
            changed = True
        cur_ver = int(sec.get('keyVersion') or 1)
        rotating = want_ver > cur_ver
        if rotating or not sec.get('trojanPassword'):
            sec['trojanPassword'] = secrets.token_urlsafe(24)
            changed = True
        if rotating or not sec.get('vlessUuid'):
            sec['vlessUuid'] = str(uuid.uuid4())
            changed = True
        if rotating or not sec.get('hy2Password'):
            sec['hy2Password'] = secrets.token_urlsafe(24)
            changed = True
        if sec.get('keyVersion') != want_ver:
            sec['keyVersion'] = want_ver
            changed = True
    return updated, changed


def parse_iso_ts(raw):
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    try:
        if s.endswith('Z') or s.endswith('z'):
            s = s[:-1] + '+00:00'
        parsed = dt.datetime.fromisoformat(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.timestamp()
    except ValueError:
        return None


def device_expired(spec, now=None):
    exp_ts = parse_iso_ts(spec.get('expiresAt'))
    if exp_ts is None:
        return False
    return (time.time() if now is None else float(now)) >= exp_ts


def device_capped(state, spec):
    cap = float(spec.get('monthlyCapGb') or 0)
    if cap <= 0:
        return False
    rec = (state.get('deviceStats') or {}).get(spec['id'])
    if not isinstance(rec, dict):
        return False
    monthly = rec.get('monthly', [0, 0])
    total_gb = (monthly[0] + monthly[1]) / GB if isinstance(monthly, list) and len(monthly) == 2 else 0.0
    return total_gb >= cap


def _extract_ws_path_from_site(site_text):
    if not site_text:
        return ''
    m = re.search(r'location\s+(?:=\s+|\^~\s+)?(/[^\s{]+)\s*\{[^{}]*?127\.0\.0\.1:18089', site_text, re.DOTALL)
    if m:
        return m.group(1)
    m = re.search(r'location\s+=\s+(/ws/[^\s{]+)', site_text)
    return m.group(1) if m else ''


def extract_server_uri_meta(xray_raw, site_text='', hy2_text=''):
    """Extract protocol endpoint metadata and default creds strictly in-memory."""
    meta = dict(host=PROXY_HOST, wsPath='', xhttpPath='', realityPort=8443,
                realityPbk='', realitySni='www.microsoft.com', realitySid='',
                realityFlow='xtls-rprx-vision', hy2Port=0)
    default_creds = {}
    try:
        obj = json.loads(xray_raw) if xray_raw else {}
    except Exception:
        obj = {}
    for ib in obj.get('inbounds', []):
        if not isinstance(ib, dict):
            continue
        tag = ib.get('tag')
        clients = ib.get('settings', {}).get('clients', [])
        default_client = next((c for c in clients if c.get('email') in (None, '', 'default')),
                              clients[0] if clients else None)
        ss = ib.get('streamSettings', {}) if isinstance(ib.get('streamSettings'), dict) else {}
        if tag == 'trojan-ws-443':
            ws_path = (ss.get('wsSettings') or {}).get('path', '')
            meta['wsPath'] = ws_path or _extract_ws_path_from_site(site_text)
            if isinstance(default_client, dict) and default_client.get('password'):
                default_creds['trojanPassword'] = default_client['password']
        elif tag == 'vless-xhttp-443':
            meta['xhttpPath'] = (ss.get('xhttpSettings') or {}).get('path', '')
            if isinstance(default_client, dict) and default_client.get('id'):
                default_creds.setdefault('vlessUuid', default_client['id'])
        elif tag == 'vless-reality-8443':
            if isinstance(ib.get('port'), int):
                meta['realityPort'] = ib['port']
            rs = ss.get('realitySettings') or {}
            snames = rs.get('serverNames') or []
            if snames:
                meta['realitySni'] = str(snames[0])
            sids = rs.get('shortIds') or []
            meta['realitySid'] = str(sids[0]) if sids else ''
            if rs.get('privateKey'):
                meta['realityPbk'] = x25519_public_key_b64url(rs['privateKey'])
            if isinstance(default_client, dict):
                if default_client.get('id'):
                    default_creds['vlessUuid'] = default_client['id']
                if default_client.get('flow'):
                    meta['realityFlow'] = default_client['flow']
    if not meta['wsPath'] and site_text:
        meta['wsPath'] = _extract_ws_path_from_site(site_text)
    if hy2_text:
        hy2 = parse_hysteria_config(hy2_text)
        meta['hy2Port'] = hy2.get('port', 8443)
        if 'default' in hy2.get('userpass', {}):
            default_creds['hy2Password'] = hy2['userpass']['default']
    return meta, default_creds


def build_device_protocol_links(dev_id, protocols, creds, meta):
    """Build structured per-protocol share URIs strictly in-memory on VPS."""
    host = meta.get('host') or PROXY_HOST
    q = urllib.parse.quote
    links = []
    if 'trojan' in protocols and creds.get('trojanPassword') and meta.get('wsPath'):
        ws_path = meta['wsPath']
        pw_q = q(creds['trojanPassword'], safe='')
        name_q = q(f'LVT-Trojan-{dev_id}', safe='')
        uri = (f'trojan://{pw_q}@{host}:443?security=tls&sni={host}&type=ws'
               f'&host={host}&path={q(ws_path, safe="")}#{name_q}')
        ed_path = ws_path + ('&ed=2048' if '?' in ws_path else '?ed=2048')
        uri_ed = (f'trojan://{pw_q}@{host}:443?security=tls&sni={host}&type=ws'
                  f'&host={host}&path={q(ed_path, safe="")}#{q(f"LVT-Trojan-ED-{dev_id}", safe="")}')
        links.append(dict(
            protocol='trojan',
            label='Trojan WS',
            port=443,
            transport='TCP · WS + TLS',
            uri=uri,
            earlyDataUri=uri_ed,
        ))
    if 'xhttp' in protocols and creds.get('vlessUuid') and meta.get('xhttpPath'):
        uid = creds['vlessUuid']
        xp = meta['xhttpPath']
        uri = (f'vless://{uid}@{host}:443?encryption=none&security=tls&sni={host}'
               f'&type=xhttp&host={host}&path={q(xp, safe="")}&mode=auto#{q(f"LVT-XHTTP-{dev_id}", safe="")}')
        links.append(dict(
            protocol='xhttp',
            label='VLESS XHTTP',
            port=443,
            transport='TCP · HTTP/2 XHTTP',
            uri=uri,
        ))
    if 'reality' in protocols and creds.get('vlessUuid') and meta.get('realityPbk'):
        uid = creds['vlessUuid']
        rport = int(meta.get('realityPort', 8443))
        sni = meta.get('realitySni') or 'www.microsoft.com'
        pbk = meta['realityPbk']
        sid = meta.get('realitySid', '')
        flow = meta.get('realityFlow') or 'xtls-rprx-vision'
        params = [
            'encryption=none',
            f'flow={q(flow, safe="")}' if flow else '',
            'security=reality',
            f'sni={q(sni, safe="")}',
            'fp=chrome',
            f'pbk={q(pbk, safe="")}',
            f'sid={q(sid, safe="")}' if sid else '',
            'type=tcp',
        ]
        qs = '&'.join(p for p in params if p)
        uri = f'vless://{uid}@{host}:{rport}?{qs}#{q(f"LVT-Reality-{dev_id}", safe="")}'
        links.append(dict(
            protocol='reality',
            label='VLESS Reality',
            port=rport,
            transport=f'TCP · REALITY ({sni})',
            uri=uri,
        ))
    if 'hysteria2' in protocols and creds.get('hy2Password') and meta.get('hy2Port'):
        hport = int(meta['hy2Port'])
        auth = f'{q(dev_id, safe="")}:{q(creds["hy2Password"], safe="")}'
        uri = f'hysteria2://{auth}@{host}:{hport}/?sni={host}#{q(f"LVT-Hy2-{dev_id}", safe="")}'
        links.append(dict(
            protocol='hysteria2',
            label='Hysteria2',
            port=hport,
            transport='UDP · QUIC Hysteria2',
            uri=uri,
        ))
    return links


def render_clash_mihomo_yaml(dev_id, label, protocols, creds, meta):
    """Render ready-to-import Mihomo (Clash.Meta) YAML strictly in-memory on VPS."""
    host = meta.get('host') or PROXY_HOST
    j = json.dumps
    suffix = '' if dev_id == 'default' else f'-{dev_id}'
    proxy_blocks = []
    proxy_names = []

    if 'reality' in protocols and creds.get('vlessUuid') and meta.get('realityPbk'):
        name = f'LVT-Reality{suffix}'
        proxy_names.append(name)
        rport = int(meta.get('realityPort', 8443))
        sni = meta.get('realitySni') or 'www.microsoft.com'
        flow = meta.get('realityFlow') or 'xtls-rprx-vision'
        sid = meta.get('realitySid', '')
        block = [
            f'  - name: {j(name)}',
            '    type: vless',
            f'    server: {j(host)}',
            f'    port: {rport}',
            f'    uuid: {j(creds["vlessUuid"])}',
            '    network: tcp',
            '    udp: true',
            '    tls: true',
        ]
        if flow:
            block.append(f'    flow: {j(flow)}')
        block.extend([
            f'    servername: {j(sni)}',
            '    client-fingerprint: chrome',
            '    reality-opts:',
            f'      public-key: {j(meta["realityPbk"])}',
            f'      short-id: {j(sid)}',
            '      support-x25519mlkem768: true',
        ])
        proxy_blocks.append('\n'.join(block))

    if 'hysteria2' in protocols and creds.get('hy2Password') and meta.get('hy2Port'):
        name = f'LVT-Hy2{suffix}'
        proxy_names.append(name)
        hport = int(meta['hy2Port'])
        hy2_auth = f"{dev_id}:{creds['hy2Password']}"
        block = [
            f'  - name: {j(name)}',
            '    type: hysteria2',
            f'    server: {j(host)}',
            f'    port: {hport}',
            f'    password: {j(hy2_auth)}',
            f'    sni: {j(host)}',
            '    alpn:',
            '      - h3',
            '    skip-cert-verify: false',
        ]
        proxy_blocks.append('\n'.join(block))

    if 'xhttp' in protocols and creds.get('vlessUuid') and meta.get('xhttpPath'):
        name = f'LVT-XHTTP{suffix}'
        proxy_names.append(name)
        block = [
            f'  - name: {j(name)}',
            '    type: vless',
            f'    server: {j(host)}',
            '    port: 443',
            f'    uuid: {j(creds["vlessUuid"])}',
            '    udp: true',
            '    tls: true',
            f'    servername: {j(host)}',
            '    client-fingerprint: chrome',
            '    alpn:',
            '      - h2',
            '      - http/1.1',
            '    network: xhttp',
            '    xhttp-opts:',
            f'      path: {j(meta["xhttpPath"])}',
            f'      host: {j(host)}',
            '      mode: auto',
        ]
        proxy_blocks.append('\n'.join(block))

    if 'trojan' in protocols and creds.get('trojanPassword') and meta.get('wsPath'):
        name = f'LVT-Trojan{suffix}'
        proxy_names.append(name)
        block = [
            f'  - name: {j(name)}',
            '    type: trojan',
            f'    server: {j(host)}',
            '    port: 443',
            f'    password: {j(creds["trojanPassword"])}',
            '    udp: true',
            f'    sni: {j(host)}',
            '    client-fingerprint: chrome',
            '    alpn:',
            '      - http/1.1',
            '    skip-cert-verify: false',
            '    network: ws',
            '    ws-opts:',
            f'      path: {j(meta["wsPath"])}',
            '      headers:',
            f'        Host: {j(host)}',
        ]
        proxy_blocks.append('\n'.join(block))

    select_members = ['      - ♻️ 自动选择'] + [f'      - {j(n)}' for n in proxy_names] + ['      - DIRECT']
    auto_members = [f'      - {j(n)}' for n in proxy_names] or ['      - DIRECT']
    safe_label = re.sub(r'[\r\n]+', ' ', str(label or dev_id)).strip()

    lines = [
        '# =====================================================================',
        f'#  mihomo (Clash.Meta) 配置 · 设备：{safe_label} ({dev_id})',
        '#  适用：Clash Verge Rev / Mihomo Party / FlClash / CMFA / ClashX Meta',
        '#  由 VPS 本地实时生成（零落库），请勿公开分享',
        '# =====================================================================',
        '',
        'mixed-port: 7890',
        'allow-lan: false',
        'bind-address: "*"',
        'mode: rule',
        'log-level: warning',
        'ipv6: true',
        'unified-delay: true',
        'tcp-concurrent: true',
        'find-process-mode: strict',
        'global-client-fingerprint: chrome',
        'external-controller: 127.0.0.1:9090',
        '',
        'profile:',
        '  store-selected: true',
        '  store-fake-ip: true',
        '',
        'geodata-mode: true',
        'geodata-loader: standard',
        'geo-auto-update: true',
        'geo-update-interval: 24',
        'geox-url:',
        '  geoip: "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat"',
        '  geosite: "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat"',
        '  mmdb: "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb"',
        '',
        'sniffer:',
        '  enable: true',
        '  force-dns-mapping: true',
        '  parse-pure-ip: true',
        '  override-destination: true',
        '  sniff:',
        '    HTTP:',
        '      ports: [80, 8080-8880]',
        '    TLS:',
        '      ports: [443, 8443]',
        '    QUIC:',
        '      ports: [443, 8443]',
        '  skip-domain:',
        '    - "Mijia Cloud"',
        '    - "+.push.apple.com"',
        '',
        'tun:',
        '  enable: false',
        '  stack: mixed',
        '  auto-route: true',
        '  auto-redirect: false',
        '  auto-detect-interface: true',
        '  strict-route: true',
        '  dns-hijack:',
        '    - any:53',
        '    - tcp://any:53',
        '',
        'dns:',
        '  enable: true',
        '  listen: 0.0.0.0:1053',
        '  ipv6: true',
        '  respect-rules: true',
        '  enhanced-mode: fake-ip',
        '  fake-ip-range: 198.18.0.1/16',
        '  fake-ip-filter:',
        '    - "geosite:private"',
        '    - "+.lan"',
        '    - "+.local"',
        '    - "+.msftconnecttest.com"',
        '    - "+.msftncsi.com"',
        '    - "localhost.ptlogin2.qq.com"',
        '    - "+.stun.*.*"',
        '    - "+.stun.*.*.*"',
        '    - "time.*.com"',
        '    - "ntp.*.com"',
        '    - "+.market.xiaomi.com"',
        '  default-nameserver:',
        '    - 223.5.5.5',
        '    - 119.29.29.29',
        '  proxy-server-nameserver:',
        '    - https://223.5.5.5/dns-query',
        '    - https://1.12.12.12/dns-query',
        '  nameserver-policy:',
        '    "geosite:cn,private":',
        '      - https://223.5.5.5/dns-query',
        '      - https://1.12.12.12/dns-query',
        '  nameserver:',
        '    - https://1.1.1.1/dns-query',
        '    - https://8.8.8.8/dns-query',
        '',
        'proxies:',
        '\n\n'.join(proxy_blocks) if proxy_blocks else '  []',
        '',
        'proxy-groups:',
        '  - name: 🚀 节点选择',
        '    type: select',
        '    proxies:',
        *select_members,
        '',
        '  - name: ♻️ 自动选择',
        '    type: url-test',
        '    proxies:',
        *auto_members,
        '    url: https://www.gstatic.com/generate_204',
        '    interval: 300',
        '    tolerance: 50',
        '',
        'rules:',
        '  - GEOSITE,private,DIRECT',
        '  - GEOIP,private,DIRECT,no-resolve',
        '  - GEOSITE,cn,DIRECT',
        '  - GEOSITE,geolocation-!cn,🚀 节点选择',
        '  - GEOIP,CN,DIRECT',
        '  - MATCH,🚀 节点选择',
        '',
    ]
    return '\n'.join(lines)


def render_device_uri_file(dev_id, label, protocols, creds, meta, enabled=True, capped_flag=False, expired_flag=False):
    """Render local-only 0600 URI file for a single device (never sent to Worker)."""
    if expired_flag:
        status = 'EXPIRED'
    elif capped_flag:
        status = 'CAPPED'
    elif enabled:
        status = 'ACTIVE'
    else:
        status = 'DISABLED'
    lines = [
        f'# LVT Edge Proxy Device: {label} ({dev_id})',
        f'# Status: {status} | Updated: {iso()}',
        '# Local-only credentials (mode 0600). Keep private.',
        '',
    ]
    section_titles = {
        'trojan': '[Trojan-WS-443]',
        'xhttp': '[VLESS-XHTTP-443]',
        'reality': '[VLESS-REALITY-8443]',
        'hysteria2': '[Hysteria2-UDP-8443]',
    }
    for link in build_device_protocol_links(dev_id, protocols, creds, meta):
        lines.append(section_titles.get(link['protocol'], f'[{link["label"]}]'))
        lines.append(link['uri'])
        if link.get('earlyDataUri'):
            lines.append('# Optional 0-RTT early-data variant (?ed=2048 for Clash/Mihomo/v2rayN/Sing-box):')
            lines.append(f'# {link["earlyDataUri"]}')
        lines.append('')
    return '\n'.join(lines).rstrip('\n') + '\n'


def build_device_export_payload(dev_id, state=None):
    """Build direct-to-admin export payload (URIs + Mihomo YAML) strictly in-memory on VPS."""
    if not isinstance(dev_id, str):
        return None
    dev_id = dev_id.strip()
    if dev_id != 'default' and not _DEVICE_ID_RE.fullmatch(dev_id):
        return None
    xray_raw = XRAY.read_text(encoding='utf-8') if XRAY.exists() else ''
    site_text = NGINX_SITE.read_text(encoding='utf-8') if NGINX_SITE.exists() else ''
    hy2_text = HYSTERIA_CFG.read_text(encoding='utf-8') if HYSTERIA_CFG.exists() else ''
    meta, default_creds = extract_server_uri_meta(xray_raw, site_text=site_text, hy2_text=hy2_text)
    st = state if isinstance(state, dict) else {}
    view = st.get('view') if isinstance(st.get('view'), dict) else {}

    if dev_id == 'default':
        protos = []
        if default_creds.get('trojanPassword') and meta.get('wsPath'):
            protos.append('trojan')
        if default_creds.get('vlessUuid') and meta.get('xhttpPath'):
            protos.append('xhttp')
        if default_creds.get('vlessUuid') and meta.get('realityPbk'):
            protos.append('reality')
        if default_creds.get('hy2Password') and meta.get('hy2Port'):
            protos.append('hysteria2')
        if not protos:
            return None
        proxy_cfg = view.get('proxy') if isinstance(view.get('proxy'), dict) else {}
        enabled = bool(proxy_cfg.get('enabled', True))
        capped_flag = bool(st.get('suspended', False))
        status = 'CAPPED' if capped_flag else ('ACTIVE' if enabled else 'DISABLED')
        label = '默认主账号'
        creds = default_creds
        key_ver = 1
        expired_flag = False
    else:
        secs = load_device_secrets()
        creds = secs.get(dev_id)
        if not isinstance(creds, dict) or not (
            creds.get('trojanPassword') or creds.get('vlessUuid') or creds.get('hy2Password')
        ):
            return None
        specs = [s for s in (view.get('proxyDevices') or []) if isinstance(s, dict)]
        spec = next((s for s in specs if s.get('id') == dev_id), None)
        label = (spec.get('label') if spec else None) or dev_id
        protos = list(spec.get('protocols') or PROXY_PROTOCOLS) if spec else list(PROXY_PROTOCOLS)
        enabled = bool(spec.get('enabled', True)) if spec else True
        capped_flag = device_capped(st, spec) if spec else False
        expired_flag = device_expired(spec) if spec else False
        key_ver = int(creds.get('keyVersion') or (spec.get('keyVersion') if spec else 1) or 1)
        if expired_flag:
            status = 'EXPIRED'
        elif capped_flag:
            status = 'CAPPED'
        elif enabled:
            status = 'ACTIVE'
        else:
            status = 'DISABLED'

    links = build_device_protocol_links(dev_id, protos, creds, meta)
    if not links:
        return None
    clash_yaml = render_clash_mihomo_yaml(dev_id, label, protos, creds, meta)
    raw_text = render_device_uri_file(
        dev_id, label, protos, creds, meta,
        enabled=enabled, capped_flag=capped_flag, expired_flag=expired_flag,
    )
    return dict(
        deviceId=dev_id,
        label=label,
        isDefault=(dev_id == 'default'),
        status=status,
        updatedAt=iso(),
        keyVersion=key_ver,
        protocols=links,
        clashYaml=clash_yaml,
        rawText=raw_text,
    )


def write_device_uri_files(specs, secrets_map, xray_raw, hy2_text='', capped_ids=None, site_text='', expired_ids=None):
    """Write 0600 URI files exclusively under /var/lib/lvt-agent/devices/ (ProtectHome safe)."""
    capped_set = set(capped_ids or ())
    expired_set = set(expired_ids or ())
    DEVICES_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        os.chmod(DEVICES_DIR, 0o700)
    except OSError:
        pass
    meta, default_creds = extract_server_uri_meta(xray_raw, site_text=site_text, hy2_text=hy2_text)
    default_protos = []
    if default_creds.get('trojanPassword') and meta.get('wsPath'):
        default_protos.append('trojan')
    if default_creds.get('vlessUuid') and meta.get('xhttpPath'):
        default_protos.append('xhttp')
    if default_creds.get('vlessUuid') and meta.get('realityPbk'):
        default_protos.append('reality')
    if default_creds.get('hy2Password') and meta.get('hy2Port'):
        default_protos.append('hysteria2')
    if default_protos:
        default_txt = render_device_uri_file('default', '默认主账号', default_protos, default_creds, meta)
        atomic(DEVICES_DIR / 'default.txt', default_txt, 0o600)
    active_files = {'default.txt'}
    for spec in specs:
        did = spec['id']
        sec = (secrets_map or {}).get(did, {})
        fname = f'{did}.txt'
        active_files.add(fname)
        content = render_device_uri_file(
            did, spec.get('label', did), spec.get('protocols', []), sec, meta,
            enabled=bool(spec.get('enabled', True)),
            capped_flag=(did in capped_set),
            expired_flag=(did in expired_set),
        )
        atomic(DEVICES_DIR / fname, content, 0o600)
    for existing in DEVICES_DIR.glob('*.txt'):
        if existing.name not in active_files:
            existing.unlink(missing_ok=True)


def xray_config(raw, block=None, devices=None, secrets_map=None):
    obj = json.loads(raw)
    obj.setdefault('stats', {})
    api = obj.setdefault('api', {'tag': 'api', 'services': ['StatsService']})
    check(api['tag'] == 'api' and api['services'] == ['StatsService'] and 'listen' not in api)
    policy = obj.setdefault('policy', {})
    system = policy.setdefault('system', {})
    system.update(statsInboundUplink=True, statsInboundDownlink=True)
    levels = policy.setdefault('levels', {})
    level0 = levels.setdefault('0', {})
    level0.update(statsUserUplink=True, statsUserDownlink=True)
    inbound = dict(tag='api', listen='127.0.0.1', port=10085, protocol='dokodemo-door',
                   settings={'address': '127.0.0.1'})
    for item in obj['inbounds']:
        if item.get('tag') == 'api' or item.get('port') == 10085:
            check(item == inbound)
            break
    else:
        obj['inbounds'].append(inbound)
    tag_proto = {
        'trojan-ws-443': 'trojan',
        'vless-xhttp-443': 'xhttp',
        'vless-reality-8443': 'reality',
    }
    for item in obj['inbounds']:
        tag = item.get('tag')
        if tag not in tag_proto:
            continue
        clients = item.get('settings', {}).get('clients')
        if not isinstance(clients, list):
            continue
        for c in clients:
            if isinstance(c, dict) and not c.get('email'):
                c['email'] = 'default'
        if devices is not None:
            default_clients = [c for c in clients if isinstance(c, dict) and c.get('email') == 'default']
            default_flow = ''
            if tag == 'vless-reality-8443':
                for dc in default_clients:
                    if dc.get('flow'):
                        default_flow = dc['flow']
                        break
            reconciled = list(default_clients)
            proto_key = tag_proto[tag]
            for dev in devices:
                if not dev.get('active', False):
                    continue
                if proto_key not in (dev.get('protocols') or ()):
                    continue
                did = dev['id']
                sec = (secrets_map or {}).get(did)
                if not isinstance(sec, dict):
                    continue
                if tag == 'trojan-ws-443' and sec.get('trojanPassword'):
                    reconciled.append({'password': sec['trojanPassword'], 'email': did})
                elif tag == 'vless-xhttp-443' and sec.get('vlessUuid'):
                    reconciled.append({'id': sec['vlessUuid'], 'email': did})
                elif tag == 'vless-reality-8443' and sec.get('vlessUuid'):
                    entry = {'id': sec['vlessUuid'], 'email': did}
                    if default_flow:
                        entry['flow'] = default_flow
                    reconciled.append(entry)
            item['settings']['clients'] = reconciled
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
    hy2_port = _read_hysteria_port() if HYSTERIA_CFG.exists() else None
    for ip in sorted(set(blocked + list(bans))):
        lines.append(f'-p tcp -m multiport --dports 80,443 -s {network(ip)} -j DROP')
        if hy2_port:
            lines.append(f'-p udp --dport {hy2_port} -s {network(ip)} -j DROP')
    if p['maxConnPerIp']:
        lines.append('-p tcp --dport 8443 --syn -m connlimit --connlimit-mask 32 '
                     f'--connlimit-above {p["maxConnPerIp"]} -j REJECT --reject-with tcp-reset')
    if p['allowedCidrs']:
        for ip in p['allowedCidrs']:
            lines.append(f'-p tcp --dport 8443 -s {network(ip)} -j RETURN')
            if hy2_port:
                lines.append(f'-p udp --dport {hy2_port} -s {network(ip)} -j RETURN')
        lines.append('-p tcp --dport 8443 -j DROP')
        if hy2_port:
            lines.append(f'-p udp --dport {hy2_port} -j DROP')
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
    udp_ports = sorted({m.group(1) for line in lines for m in [re.search(r'-p udp --dport (\d+)', line)] if m})
    for uport in udp_ports:
        ujump = ('INPUT', '-p', 'udp', '--dport', uport, '-j', 'LVT_GUARD')
        try:
            run('iptables', '-w', '3', '-C', *ujump)
        except RuntimeError:
            run('iptables', '-w', '3', '-I', *ujump)


def set_hysteria(enable, changed=False):
    if not HYSTERIA_CFG.exists():
        return
    if enable and (changed or not active('hysteria-server')):
        run('systemctl', 'restart', 'hysteria-server')
        time.sleep(1)
        check(active('hysteria-server'))
    elif not enable and active('hysteria-server'):
        run('systemctl', 'stop', 'hysteria-server')


def apply(v, lines, suspend, capped_ids=None, expired_ids=None):
    files = nginx_files(v['edge'], v['blockedUserAgents'] if v['edge']['syncSiteBlocklist'] else [], v['proxy'])
    old = {p: p.read_text() for p in files}
    raw = XRAY.read_text()
    running = active('xray')
    paused = PAUSE.exists()
    hy2_exists = HYSTERIA_CFG.exists()
    hy2_old = HYSTERIA_CFG.read_text(encoding='utf-8') if hy2_exists else ''
    hy2_running = active('hysteria-server') if hy2_exists else False

    specs = v.get('proxyDevices')
    dev_entries = None
    sec_map = None
    hy2_new = hy2_old
    if specs is not None:
        capped_set = set(capped_ids or ())
        expired_set = set(expired_ids or ())
        old_secs = load_device_secrets()
        sec_map, sec_changed = ensure_device_secrets(specs, old_secs)
        if sec_changed:
            save_device_secrets(sec_map)
        dev_entries = [
            dict(d, active=bool(d.get('enabled')) and (d['id'] not in capped_set) and (d['id'] not in expired_set))
            for d in specs
        ]
        if hy2_exists:
            hy2_users = {
                d['id']: sec_map[d['id']]['hy2Password']
                for d in dev_entries
                if d['active'] and 'hysteria2' in (d.get('protocols') or ()) and d['id'] in sec_map
            }
            hy2_new = render_hysteria_userpass(hy2_old, hy2_users)

    if dev_entries is not None:
        new = xray_config(raw, v['proxy']['blockTorrent'], devices=dev_entries, secrets_map=sec_map)
    else:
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
        if hy2_exists and hy2_new != hy2_old:
            atomic(HYSTERIA_CFG, hy2_new, 0o600)
        enabled = v['proxy']['enabled'] and not suspend
        mark_pause(not enabled)
        set_xray(enabled, raw != new)
        if hy2_exists:
            set_hysteria(enabled, hy2_new != hy2_old)
        guard(lines)
        if specs is not None:
            site_text = NGINX_SITE.read_text(encoding='utf-8') if NGINX_SITE.exists() else ''
            write_device_uri_files(
                specs, sec_map, new, hy2_text=hy2_new,
                capped_ids=capped_ids, site_text=site_text, expired_ids=expired_ids,
            )
    except Exception:
        write_files({XRAY: raw})
        if hy2_exists and hy2_new != hy2_old:
            atomic(HYSTERIA_CFG, hy2_old, 0o600)
        mark_pause(paused)
        set_xray(running, raw != new)
        if hy2_exists:
            set_hysteria(hy2_running, hy2_new != hy2_old)
        if files != old:
            write_files(old)
            run('nginx', '-t')
            run('systemctl', 'reload', 'nginx')
        raise


def top(counts, bad=None):
    return [dict(key=k, count=n, bad=bad[k] if bad else 0) for k, n in counts.most_common(10)]


def _parse_upstream_ms(raw):
    text = (raw or '').strip()
    if not text or text == '-':
        return None
    total = 0.0
    count = 0
    for tok in text.split(','):
        part = tok.strip()
        if not part or part == '-':
            continue
        try:
            val = float(part)
        except ValueError:
            continue
        if math.isfinite(val) and 0.0 <= val <= 120.0:
            total += val
            count += 1
    if count == 0 or total > 120.0:
        return None
    return total * 1000.0


def compute_upstream_latency(samples_ms):
    if not samples_ms:
        return None
    ordered = sorted(samples_ms)
    n = len(ordered)
    slow = sum(1 for v in ordered if v >= 500.0)
    return dict(
        samples=n,
        p50Ms=round(percentile(ordered, 50), 1),
        p95Ms=round(percentile(ordered, 95), 1),
        maxMs=round(ordered[-1], 1),
        slowCount=slow,
        slowPct=round(slow * 100.0 / n, 1),
    )


class Window:
    def __init__(self):
        self.inode = None
        self.offset = 0
        self.scans = deque(maxlen=30000)
        self.proxy_ips = {}
        self.xhttp_ips = {}
        self.web_ips = {}
        self.reset()

    def reset(self):
        self.started = time.time()
        self.stats = Counter()
        self.ips, self.paths, self.bad = Counter(), Counter(), Counter()
        self.upstream_ms = []

    def _mark_ip(self, mapping, ip_str, ts):
        if len(mapping) >= 20000 and ip_str not in mapping:
            cutoff = ts - 1800.0
            for k in [k for k, t in mapping.items() if t < cutoff]:
                mapping.pop(k, None)
            if len(mapping) >= 20000:
                oldest = min(mapping, key=mapping.get)
                mapping.pop(oldest, None)
        mapping[ip_str] = ts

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

    def add(self, line, now=None):
        parts = line.split('\t')
        if len(parts) < 5:
            return
        ip, code, group, cache, size = parts[:5]
        upstream_time = parts[5] if len(parts) >= 6 else ''
        try:
            addr = ipaddress.ip_address(ip)
            sent = int(size)
        except ValueError:
            return
        if not re.fullmatch('[1-5][0-9]{2}', code):
            return
        if not re.fullmatch('[a-zA-Z0-9_-]{1,32}', group):
            group = 'other'
        ts = time.time() if now is None else now
        ip_norm = str(addr)
        if isinstance(addr, ipaddress.IPv4Address) and addr.is_global and group == 'scan' and code.startswith('4'):
            self.scans.append((ts, ip_norm))
        if group == 'proxy':
            self._mark_ip(self.proxy_ips, ip_norm, ts)
        elif group == 'xhttp':
            self._mark_ip(self.xhttp_ips, ip_norm, ts)
        elif group in ('page', 'api', 'static', 'download', 'tile'):
            self._mark_ip(self.web_ips, ip_norm, ts)
        if upstream_time and group not in ('proxy', 'xhttp') and len(self.upstream_ms) < 2000:
            ms = _parse_upstream_ms(upstream_time)
            if ms is not None:
                self.upstream_ms.append(ms)
        self.stats.update(['requests', 's' + code[0] + 'xx'])
        self.stats['bytesOut'] += sent
        self.stats['limited'] += code == '429'
        self.stats['blocked'] += code == '444'
        self.stats['cacheHit'] += cache == 'HIT'
        self.stats['cacheMiss'] += cache == 'MISS'
        self.stats['cacheBypass'] += cache == 'BYPASS'
        self.stats['cacheExpired'] += cache in ('EXPIRED', 'STALE', 'REVALIDATED')
        if len(self.ips) < 20000 or ip_norm in self.ips:
            self.ips[ip_norm] += 1
            self.bad[ip_norm] += code.startswith('4')
        if len(self.paths) < 200:
            self.paths[group] += 1

    def report(self):
        return dict(self.stats,
                    cacheBypass=self.stats['cacheBypass'],
                    cacheExpired=self.stats['cacheExpired'],
                    seconds=max(1, round(time.time()-self.started)),
                    topIps=top(self.ips, self.bad), topPaths=top(self.paths),
                    upstreamLatency=compute_upstream_latency(self.upstream_ms))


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


def services_status(names=None):
    if names is None:
        names = LIVE_SERVICES + (('hysteria-server',) if HYSTERIA_CFG.exists() else ())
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
    cmd = ['journalctl', '-u', 'nginx', '-u', 'xray']
    if HYSTERIA_CFG.exists():
        cmd.extend(['-u', 'hysteria-server'])
    cmd.extend(['--since', '1 hour ago', '-p', '3..4', '--no-pager', '-n', '8', '-o', 'json'])
    raw = run(*cmd, timeout=5)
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


def _xray_has_tag(tag):
    if not XRAY.exists():
        return False
    try:
        obj = json.loads(XRAY.read_text(encoding='utf-8'))
        return any(isinstance(ib, dict) and ib.get('tag') == tag for ib in obj.get('inbounds', []))
    except Exception:
        return False


def _service_invocation_id(service, max_age_sec=10.0):
    now = time.monotonic()
    if max_age_sec > 0:
        with _INVOCATION_LOCK:
            cached = _INVOCATION_CACHE.get(service)
            if cached is not None and now - cached[0] < max_age_sec:
                return cached[1]
    inst = run('systemctl', 'show', service, '-p', 'InvocationID', '--value', timeout=5)
    with _INVOCATION_LOCK:
        _INVOCATION_CACHE[service] = (now, inst)
    return inst


def query_xray_stats_all(invocation_ttl_sec=0.0):
    instance = _service_invocation_id('xray', max_age_sec=invocation_ttl_sec)
    raw = run('xray', 'api', 'statsquery', '--server=127.0.0.1:10085')
    stats = json.loads(raw).get('stat', [])
    counters = {s['name']: int(s.get('value', 0)) for s in stats}
    names = ['inbound>>>vless-reality-8443>>>traffic>>>' + k for k in ['uplink', 'downlink']]
    check(all(k in counters for k in names))
    per_inbound = {}
    has_xhttp = (
        'inbound>>>vless-xhttp-443>>>traffic>>>uplink' in counters
        or 'inbound>>>vless-xhttp-443>>>traffic>>>downlink' in counters
        or _xray_has_tag('vless-xhttp-443')
    )
    for tag, _, _ in PROXY_INBOUNDS:
        if tag == 'vless-xhttp-443' and not has_xhttp:
            continue
        up_key = 'inbound>>>' + tag + '>>>traffic>>>uplink'
        dn_key = 'inbound>>>' + tag + '>>>traffic>>>downlink'
        per_inbound[tag] = [counters.get(up_key, 0), counters.get(dn_key, 0)]
    per_user = {}
    for k, val in counters.items():
        if k.startswith('user>>>') and '>>>traffic>>>' in k:
            parts = k.split('>>>')
            if len(parts) == 4 and parts[0] == 'user' and parts[2] == 'traffic':
                email, direction = parts[1], parts[3]
                pair = per_user.setdefault(email, [0, 0])
                if direction == 'uplink':
                    pair[0] = val
                elif direction == 'downlink':
                    pair[1] = val
    totals = [
        sum(pair[0] for pair in per_inbound.values()),
        sum(pair[1] for pair in per_inbound.values()),
    ]
    return instance, totals, per_inbound, per_user


_LAST_XRAY_USERS_LOCK = threading.Lock()
_LAST_XRAY_USERS = {'instance': '', 'users': None}


def query_xray_stats(invocation_ttl_sec=0.0):
    instance, totals, per_inbound, per_user = query_xray_stats_all(invocation_ttl_sec=invocation_ttl_sec)
    with _LAST_XRAY_USERS_LOCK:
        _LAST_XRAY_USERS['instance'] = instance
        _LAST_XRAY_USERS['users'] = per_user
    return instance, totals, per_inbound


_ORIG_QUERY_XRAY_STATS = query_xray_stats


def _read_hysteria_port():
    if not HYSTERIA_CFG.exists():
        return 8443
    try:
        return parse_hysteria_config(HYSTERIA_CFG.read_text(encoding='utf-8')).get('port', 8443)
    except Exception:
        return 8443


def query_hysteria_api(endpoint):
    if not HYSTERIA_CFG.exists():
        return None
    try:
        cfg = parse_hysteria_config(HYSTERIA_CFG.read_text(encoding='utf-8'))
        listen = cfg.get('statsListen') or '127.0.0.1:19999'
        url = f'http://{listen}{endpoint}'
        headers = {'Accept': 'application/json'}
        if cfg.get('statsSecret'):
            headers['Authorization'] = cfg['statsSecret']
        req = urllib.request.Request(url, headers=headers)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
        with opener.open(req, timeout=2) as resp:
            return json.loads(resp.read(131072))
    except Exception:
        return None


def query_hysteria_online():
    data = query_hysteria_api('/online')
    if not isinstance(data, dict):
        return {}
    out = {}
    for k, v in data.items():
        if isinstance(k, str) and isinstance(v, (int, float)) and v >= 0:
            out[k] = int(v)
    return out


def query_hysteria_traffic(invocation_ttl_sec=0.0, assume_active=False):
    if not HYSTERIA_CFG.exists() or (not assume_active and not active('hysteria-server')):
        return None
    try:
        instance = _service_invocation_id('hysteria-server', max_age_sec=invocation_ttl_sec)
    except Exception:
        instance = ''
    data = query_hysteria_api('/traffic')
    if not isinstance(data, dict):
        return None
    per_user = {}
    total_up = 0
    total_down = 0
    for user, rec in data.items():
        if not isinstance(user, str) or not isinstance(rec, dict):
            continue
        # Hysteria2 TrafficLogger uses client perspective: tx = client->server (uplink), rx = server->client (downlink)
        up = max(0, int(rec.get('tx', 0) or 0))
        down = max(0, int(rec.get('rx', 0) or 0))
        per_user[user] = [up, down]
        total_up += up
        total_down += down
    return instance, [total_up, total_down], per_user


def update_hysteria_inbound_usage(state, date, hy2_totals, hy2_instance, now=None):
    inbounds = state.setdefault('inbounds', {})
    if not isinstance(inbounds, dict):
        inbounds = {}
        state['inbounds'] = inbounds
    tag = HYSTERIA_INBOUND_META[0]
    rec = inbounds.setdefault(tag, {})
    if rec.get('month') != date[:7]:
        rec.update(month=date[:7], monthly=[0, 0])
    if rec.get('day') != date:
        rec.update(day=date, daily=0)
    if hy2_totals is None:
        rec['upBps'] = 0.0
        rec['downBps'] = 0.0
        return
    ts = time.time() if now is None else now
    same_instance = rec.get('instance') == hy2_instance and hy2_instance != ''
    deltas = [0, 0]
    for i, value in enumerate(hy2_totals):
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
    rec.update(instance=hy2_instance, last=list(hy2_totals), lastAt=ts)


def update_device_usage(state, date, xray_users=None, xray_instance='', hy2_users=None, hy2_instance='', now=None):
    """Update per-device restart-safe traffic stats across Xray and Hysteria2."""
    dev_stats = state.setdefault('deviceStats', {})
    if not isinstance(dev_stats, dict):
        dev_stats = {}
        state['deviceStats'] = dev_stats
    ts = time.time() if now is None else now
    all_ids = set(dev_stats.keys())
    if isinstance(xray_users, dict):
        all_ids.update(xray_users.keys())
    if isinstance(hy2_users, dict):
        all_ids.update(hy2_users.keys())
    for dev_id in all_ids:
        rec = dev_stats.setdefault(dev_id, {})
        if rec.get('month') != date[:7]:
            rec.update(month=date[:7], monthly=[0, 0])
        if rec.get('day') != date:
            rec.update(day=date, daily=0)
        sources = rec.setdefault('sources', {})
        total_delta = [0, 0]
        got_sample = False
        for src_name, src_map, src_inst in (
            ('xray', xray_users, xray_instance),
            ('hy2', hy2_users, hy2_instance),
        ):
            if not isinstance(src_map, dict) or dev_id not in src_map:
                continue
            got_sample = True
            pair = src_map[dev_id]
            srec = sources.setdefault(src_name, {})
            same = srec.get('instance') == src_inst and src_inst != ''
            for i in (0, 1):
                val = max(0, int(pair[i]))
                prev = srec.get('last', [0, 0])[i]
                delta = val - prev if same and val >= prev else val
                delta = max(0, delta)
                total_delta[i] += delta
            srec.update(instance=src_inst, last=[max(0, int(pair[0])), max(0, int(pair[1]))])
        if got_sample:
            rec['monthly'][0] += total_delta[0]
            rec['monthly'][1] += total_delta[1]
            rec['daily'] += total_delta[0] + total_delta[1]
            prev_at = rec.get('lastAt')
            if isinstance(prev_at, (int, float)) and ts > prev_at:
                elapsed = ts - prev_at
                rec['upBps'] = total_delta[0] / elapsed
                rec['downBps'] = total_delta[1] / elapsed
            else:
                rec['upBps'] = 0.0
                rec['downBps'] = 0.0
            rec['lastAt'] = ts
        else:
            rec['upBps'] = 0.0
            rec['downBps'] = 0.0


def build_proxy_inbounds(state, conn_by_tag=None, live_rates=None, active_tags=None):
    conn_by_tag = conn_by_tag or {}
    live_rates = live_rates or {}
    active_tags = set(active_tags or ())
    inbounds = state.get('inbounds') if isinstance(state.get('inbounds'), dict) else {}
    out = []
    entries = list(PROXY_INBOUNDS) + [HYSTERIA_INBOUND_META]
    for tag, label, port in entries:
        if tag not in CORE_PROXY_INBOUND_TAGS:
            present = (
                tag in inbounds
                or tag in conn_by_tag
                or tag in live_rates
                or tag in active_tags
                or (tag == 'vless-xhttp-443' and _xray_has_tag('vless-xhttp-443'))
                or (tag == HYSTERIA_INBOUND_META[0] and HYSTERIA_CFG.exists())
            )
            if not present:
                continue
        rec = inbounds.get(tag) if isinstance(inbounds.get(tag), dict) else {}
        monthly = rec.get('monthly', [0, 0])
        if tag in live_rates:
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


def build_proxy_devices(state, view=None, hy2_online=None, live_dev_rates=None, xray_conns=0):
    """Build VpsProxyDeviceStat[] with zero secrets (only local infoPath)."""
    hy2_online = hy2_online or {}
    live_dev_rates = live_dev_rates or {}
    dev_stats = state.get('deviceStats') if isinstance(state.get('deviceStats'), dict) else {}
    v = view if isinstance(view, dict) else (state.get('view') if isinstance(state.get('view'), dict) else {})
    proxy_cfg = v.get('proxy') if isinstance(v.get('proxy'), dict) else {}
    specs = [s for s in (v.get('proxyDevices') or []) if isinstance(s, dict) and s.get('id')]
    has_active_sub_devices = any(
        bool(s.get('enabled', True)) and not device_capped(state, s) and not device_expired(s)
        for s in specs
    )
    only_default_usage = not any(k != 'default' for k in dev_stats.keys())

    default_protos = ['trojan', 'reality']
    if _xray_has_tag('vless-xhttp-443'):
        default_protos.insert(1, 'xhttp')
    if HYSTERIA_CFG.exists():
        default_protos.append('hysteria2')

    def _entry(dev_id, label, is_default, enabled, is_capped, protos, cap_gb,
               expires_at=None, is_expired=False, key_ver=None):
        rec = dev_stats.get(dev_id) if isinstance(dev_stats.get(dev_id), dict) else {}
        monthly = rec.get('monthly', [0, 0])
        m_up = int(monthly[0]) if isinstance(monthly, list) and len(monthly) == 2 else 0
        m_down = int(monthly[1]) if isinstance(monthly, list) and len(monthly) == 2 else 0
        d_bytes = int(rec.get('daily', 0) or 0)
        if is_default and only_default_usage:
            tot_up, tot_down, tot_daily = proxy_totals_bytes(state)
            if not rec or not state.get('month') or rec.get('month') == state.get('month'):
                m_up = max(m_up, tot_up)
                m_down = max(m_down, tot_down)
            if not rec or not state.get('day') or rec.get('day') == state.get('day'):
                d_bytes = max(d_bytes, tot_daily)
        if dev_id in live_dev_rates:
            up_bps, down_bps = live_dev_rates[dev_id]
        else:
            up_bps = rec.get('upBps', 0.0)
            down_bps = rec.get('downBps', 0.0)
        conns = int(hy2_online.get(dev_id, 0))
        if is_default and not has_active_sub_devices:
            conns += max(0, int(xray_conns or 0))
        item = dict(
            id=dev_id,
            label=label,
            isDefault=is_default,
            enabled=bool(enabled),
            suspendedByCap=bool(is_capped),
            protocols=list(protos),
            onlineConns=conns,
            upBps=round(max(0.0, float(up_bps)), 2),
            downBps=round(max(0.0, float(down_bps)), 2),
            todayGb=d_bytes / GB,
            monthUpGb=m_up / GB,
            monthDownGb=m_down / GB,
            monthlyCapGb=float(cap_gb or 0),
            infoPath=f'/root/xray-devices/{dev_id}.txt',
        )
        if expires_at:
            item['expiresAt'] = expires_at
        if is_expired:
            item['expired'] = True
        if key_ver is not None:
            item['keyVersion'] = int(key_ver)
        return item

    out = [
        _entry(
            'default', '默认主账号', True,
            proxy_cfg.get('enabled', True),
            bool(state.get('suspended', False)),
            default_protos,
            proxy_cfg.get('monthlyCapGb', 0),
        )
    ]
    for spec in specs:
        did = spec['id']
        out.append(_entry(
            did,
            spec.get('label', did),
            False,
            spec.get('enabled', True),
            device_capped(state, spec),
            spec.get('protocols') or [],
            spec.get('monthlyCapGb', 0),
            expires_at=spec.get('expiresAt'),
            is_expired=device_expired(spec),
            key_ver=int(spec.get('keyVersion') or 1),
        ))
    return out


def sample(state):
    today = dt.date.today().isoformat()
    now_ts = time.time()
    update_usage(state, today, None, '')
    xray_users = None
    xray_inst = ''
    if active('xray'):
        xray_inst, totals, per_inbound, xray_users = query_xray_stats_all()
        update_usage(state, today, totals, xray_inst, per_inbound=per_inbound, now=now_ts)
    hy2_users = None
    hy2_inst = ''
    if HYSTERIA_CFG.exists():
        hy2_res = query_hysteria_traffic()
        if hy2_res is not None:
            hy2_inst, hy2_totals, hy2_users = hy2_res
            update_hysteria_inbound_usage(state, today, hy2_totals, hy2_inst, now=now_ts)
        else:
            update_hysteria_inbound_usage(state, today, None, '')
    if xray_users is not None or hy2_users is not None or state.get('deviceStats'):
        update_device_usage(state, today, xray_users=xray_users, xray_instance=xray_inst,
                            hy2_users=hy2_users, hy2_instance=hy2_inst, now=now_ts)


def proxy_totals_bytes(state):
    """Return combined (month_up, month_down, daily) bytes across Xray + Hysteria2."""
    monthly = state.get('monthly')
    up = int(monthly[0]) if isinstance(monthly, list) and len(monthly) == 2 else 0
    down = int(monthly[1]) if isinstance(monthly, list) and len(monthly) == 2 else 0
    daily = int(state.get('daily', 0) or 0)
    inbounds = state.get('inbounds')
    if isinstance(inbounds, dict):
        hy2 = inbounds.get(HYSTERIA_INBOUND_META[0])
        if isinstance(hy2, dict):
            s_month = state.get('month')
            s_day = state.get('day')
            hy2_month = hy2.get('month')
            hy2_day = hy2.get('day')
            if not s_month or not hy2_month or hy2_month == s_month:
                hm = hy2.get('monthly')
                if isinstance(hm, list) and len(hm) == 2:
                    up += int(hm[0] or 0)
                    down += int(hm[1] or 0)
            if not s_day or not hy2_day or hy2_day == s_day:
                daily += int(hy2.get('daily', 0) or 0)
    return up, down, daily


def capped(s, p):
    up, down, daily = proxy_totals_bytes(s)
    return p['enabled'] and p['autoSuspendAtCap'] and (
        0 < p['dailyCapGb'] <= daily / GB or 0 < p['monthlyCapGb'] <= (up + down) / GB)


def certificate():
    out = run('openssl', 'x509', '-in', '/etc/letsencrypt/live/cn.lvtushouji.xyz/fullchain.pem',
              '-noout', '-enddate')
    return int((ssl.cert_time_to_seconds(out.split('=')[1])-time.time()) // 86400)


def ssh_failures():
    text = run('journalctl', '-u', 'ssh', '--since', '15 minutes ago', '--no-pager', '-n', '3000', '-o', 'cat')
    return Counter(re.findall(r'Failed (?:password|publickey).*? from ([0-9.]+) port ', text))


def _parse_ss_socket_liveness(info):
    """Extract kernel TCP peer idle ms and active unacked retransmit count from `ss -i` info."""
    m_rcv = re.search(r'\blastrcv:(\d+)', info)
    m_ack = re.search(r'\blastack:(\d+)', info)
    m_ret = re.search(r'\bretrans:(\d+)/(\d+)', info)
    lastrcv_ms = int(m_rcv.group(1)) if m_rcv else None
    lastack_ms = int(m_ack.group(1)) if m_ack else None
    curr_retrans = int(m_ret.group(1)) if m_ret else 0
    total_retrans = int(m_ret.group(2)) if m_ret else 0
    idle_candidates = [v for v in (lastrcv_ms, lastack_ms) if v is not None]
    peer_idle_ms = min(idle_candidates) if idle_candidates else None
    return peer_idle_ms, lastack_ms, curr_retrans, total_retrans


def _is_stale_tcp_socket(sport, send_q, peer_idle_ms, lastack_ms, curr_retrans):
    """Detect half-open / unplugged-cable zombie sockets before kernel idle eviction."""
    if curr_retrans >= 3 and (lastack_ms is None or lastack_ms >= 8_000):
        return True
    if send_q > 0 and lastack_ms is not None and lastack_ms >= 12_000:
        return True
    if peer_idle_ms is not None:
        limit = SSH_STALE_IDLE_MS if sport == 22 else TCP_STALE_IDLE_MS
        if peer_idle_ms >= limit:
            return True
    return False


def _parse_ss_header_fields(tokens):
    if len(tokens) < 4:
        return None, None, 0
    if tokens[0].isdigit() and tokens[1].isdigit():
        return tokens[2], tokens[3], int(tokens[1])
    if len(tokens) >= 5 and tokens[1].isdigit() and tokens[2].isdigit():
        return tokens[3], tokens[4], int(tokens[2])
    if len(tokens) >= 5:
        return tokens[3], tokens[4], 0
    return None, None, 0


def connections_detail_from_ss(ss_raw, hy2_online=None):
    """Derive live per-inbound connection counts from a single `ss -Htnpi` snapshot, excluding half-open zombies."""
    ws_conns = 0
    xhttp_conns = 0
    reality_ips = []
    for header, info in _iter_ss_records(ss_raw):
        local_ep, peer_ep, send_q = _parse_ss_header_fields(header.split())
        if not local_ep or not peer_ep:
            continue
        _, sport = _split_ss_endpoint(local_ep)
        if sport not in (18089, 18090, 8443):
            continue
        peer_idle_ms, lastack_ms, curr_retrans, _ = _parse_ss_socket_liveness(info)
        if _is_stale_tcp_socket(sport, send_q, peer_idle_ms, lastack_ms, curr_retrans):
            continue
        if sport == 18089:
            ws_conns += 1
        elif sport == 18090:
            xhttp_conns += 1
        elif sport == 8443:
            m_in = re.search(r'\bbytes_received:(\d+)', info)
            m_out = re.search(r'\bbytes_sent:(\d+)', info)
            if (int(m_in.group(1)) if m_in else 0) == 0 and (int(m_out.group(1)) if m_out else 0) == 0:
                continue
            peer_host, _ = _split_ss_endpoint(peer_ep)
            norm = _normalize_peer_ip(peer_host)
            if norm:
                reality_ips.append(norm)
    reality_conns = len(reality_ips)
    by_tag = {'trojan-ws-443': ws_conns, 'vless-reality-8443': reality_conns}
    if xhttp_conns > 0 or _xray_has_tag('vless-xhttp-443'):
        by_tag['vless-xhttp-443'] = xhttp_conns
    hy2_conns = 0
    if HYSTERIA_CFG.exists():
        online_map = hy2_online if isinstance(hy2_online, dict) else query_hysteria_online()
        hy2_conns = sum(online_map.values())
        by_tag[HYSTERIA_INBOUND_META[0]] = hy2_conns
    return dict(
        total=ws_conns + xhttp_conns + reality_conns + hy2_conns,
        unique_ips=len(set(reality_ips)),
        ws_conns=ws_conns,
        xhttp_conns=xhttp_conns,
        reality_conns=reality_conns,
        hy2_conns=hy2_conns,
        by_tag=by_tag,
    )


def connections_detail(hy2_online=None, ss_raw=None):
    if ss_raw is not None:
        return connections_detail_from_ss(ss_raw, hy2_online=hy2_online)
    text = run('ss', '-Htn', 'state', 'established', 'sport', '=', ':8443')
    ips = [line.split()[-1].rsplit(':', 1)[0] for line in text.splitlines() if line.strip()]
    ws_text = run('ss', '-Htn', 'state', 'established', 'sport', '=', ':18089')
    ws_conns = len([line for line in ws_text.splitlines() if line.strip()])
    reality_conns = len(ips)
    by_tag = {'trojan-ws-443': ws_conns, 'vless-reality-8443': reality_conns}
    xhttp_conns = 0
    if _xray_has_tag('vless-xhttp-443'):
        try:
            xhttp_text = run('ss', '-Htn', 'state', 'established', 'sport', '=', ':18090')
            xhttp_conns = len([line for line in xhttp_text.splitlines() if line.strip()])
        except Exception:
            xhttp_conns = 0
        by_tag['vless-xhttp-443'] = xhttp_conns
    hy2_conns = 0
    if HYSTERIA_CFG.exists():
        online_map = hy2_online if isinstance(hy2_online, dict) else query_hysteria_online()
        hy2_conns = sum(online_map.values())
        by_tag[HYSTERIA_INBOUND_META[0]] = hy2_conns
    # The loopback peer is nginx. Never count it as a distinct public client.
    return dict(
        total=ws_conns + xhttp_conns + reality_conns + hy2_conns,
        unique_ips=len(set(ips)),
        ws_conns=ws_conns,
        xhttp_conns=xhttp_conns,
        reality_conns=reality_conns,
        hy2_conns=hy2_conns,
        by_tag=by_tag,
    )


def parse_conntrack_udp_peers(text, dport):
    """Extract [ASSURED] bidirectional UDP peer IPs on `dport` from /proc/net/nf_conntrack."""
    target_dport = f'dport={int(dport)}'
    peers = {}
    for line in (text or '').splitlines():
        if ' udp ' not in line or target_dport not in line or '[ASSURED]' not in line:
            continue
        parts = line.split()
        first_src = None
        first_dport = None
        for tok in parts:
            if first_src is None and tok.startswith('src='):
                first_src = tok[4:]
            elif first_dport is None and tok.startswith('dport='):
                first_dport = tok[6:]
                break
        if first_dport != str(int(dport)) or not first_src:
            continue
        norm = _normalize_peer_ip(first_src)
        if not norm:
            continue
        try:
            if not ipaddress.ip_address(norm).is_global:
                continue
        except ValueError:
            continue
        peers[norm] = peers.get(norm, 0) + 1
    return peers


def collect_hysteria_udp_peers(hy2_online, port=None, conntrack_path=Path('/proc/net/nf_conntrack')):
    """Resolve live Hysteria2 UDP peer IPs via nf_conntrack ONLY when Hysteria2 /online reports active sessions."""
    if not isinstance(hy2_online, dict):
        return None
    active_users = [k for k, v in hy2_online.items() if isinstance(k, str) and isinstance(v, (int, float)) and v > 0]
    if not active_users:
        return None
    if not conntrack_path.is_file():
        return None
    try:
        raw = conntrack_path.read_text(encoding='utf-8', errors='replace')
    except OSError:
        return None
    hy2_port = _read_hysteria_port() if port is None else int(port)
    peers = parse_conntrack_udp_peers(raw, hy2_port)
    if not peers:
        return None
    sole_device = active_users[0] if len(active_users) == 1 else None
    out = {}
    for ip_str, cnt in peers.items():
        entry = {'conns': cnt}
        if sole_device:
            entry['deviceIds'] = [sole_device]
        out[ip_str] = entry
    return out


def connections():
    detail = connections_detail()
    return detail['total'], detail['unique_ips']


def _normalize_peer_ip(host):
    h = (host or '').strip()
    if h.startswith('[') and h.endswith(']'):
        h = h[1:-1]
    if '%' in h:
        h = h.split('%', 1)[0]
    if h.lower().startswith('::ffff:'):
        h = h[7:]
    try:
        addr = ipaddress.ip_address(h)
    except ValueError:
        return None
    if addr.is_loopback or addr.is_unspecified:
        return None
    return str(addr)


def _split_ss_endpoint(token):
    if ':' not in token:
        return None, None
    host, port_s = token.rsplit(':', 1)
    try:
        port = int(port_s)
    except ValueError:
        return None, None
    return host, port


def _iter_ss_records(text):
    header = None
    info_parts = []
    for raw_line in (text or '').splitlines():
        if not raw_line.strip():
            continue
        if raw_line[0] in (' ', '\t'):
            if header is not None:
                info_parts.append(raw_line.strip())
        else:
            if header is not None:
                yield header, ' '.join(info_parts)
            header = raw_line.strip()
            info_parts = []
    if header is not None:
        yield header, ' '.join(info_parts)


def parse_ss_segs_out(text):
    total = 0
    for m in re.finditer(r'\bsegs_out:(\d+)', text or ''):
        total += int(m.group(1))
    return total


def count_proxy_unique_ips(active_clients, hy2_online=None):
    """Count unique proxy peer IPs from activeClients, floored by active Hysteria2 sessions."""
    proxy_ips = {
        c['ip']
        for c in (active_clients or ())
        if isinstance(c, dict)
        and c.get('ip')
        and any(ch in PROXY_CHANNEL_SET for ch in (c.get('channels') or ()))
    }
    hy2_users = 0
    if isinstance(hy2_online, dict):
        hy2_users = sum(
            1 for v in hy2_online.values()
            if (isinstance(v, (int, float)) and v > 0)
            or (isinstance(v, dict) and int(v.get('conns', 0) or 0) > 0)
        )
    return max(len(proxy_ips), min(1, hy2_users))


def _trusted_ssh_ips(ssh_sessions, ssh_logins):
    ips = set()
    for rec in (ssh_sessions or ()):
        if isinstance(rec, dict) and rec.get('ip'):
            norm = _normalize_peer_ip(rec['ip'])
            if norm:
                ips.add(norm)
    for rec in (ssh_logins or ()):
        if isinstance(rec, dict) and rec.get('ip'):
            norm = _normalize_peer_ip(rec['ip'])
            if norm:
                ips.add(norm)
    return ips


def parse_ss_clients(text, proxy_ip_seen, web_ip_seen, prev_bytes_map, now, hysteria_online=None, xhttp_ip_seen=None,
                     trojan_conns=None, xhttp_conns=None, live_sse_ips=None, trusted_ssh_ips=None):
    """Parse `ss -Htnpi` output into per-IP VpsActiveClient entries with channel classification."""
    proxy_ip_seen = proxy_ip_seen or {}
    web_ip_seen = web_ip_seen or {}
    xhttp_ip_seen = xhttp_ip_seen or {}
    allow_trojan = True if trojan_conns is None else (int(trojan_conns) > 0)
    allow_xhttp = True if xhttp_conns is None else (int(xhttp_conns) > 0)
    live_sse_set = set()
    if live_sse_ips:
        for lip in live_sse_ips:
            norm = _normalize_peer_ip(str(lip))
            if norm:
                live_sse_set.add(norm)
    trusted_ssh_set = None
    if trusted_ssh_ips is not None:
        trusted_ssh_set = set()
        for tip in trusted_ssh_ips:
            norm = _normalize_peer_ip(str(tip))
            if norm:
                trusted_ssh_set.add(norm)
    agg = {}

    def _get(ip_str):
        rec = agg.get(ip_str)
        if rec is None:
            rec = dict(
                channels=set(), conns=0, proxyConns=0, webConns=0,
                bytesIn=0, bytesOut=0, rtts=[], retrans=0, deviceIds=set(),
                minIdleMs=None,
            )
            agg[ip_str] = rec
        return rec

    for header, info in _iter_ss_records(text):
        local_ep, peer_ep, send_q = _parse_ss_header_fields(header.split())
        if not local_ep or not peer_ep:
            continue
        _, sport = _split_ss_endpoint(local_ep)
        peer_host, _ = _split_ss_endpoint(peer_ep)
        if sport not in (443, 8443, 22):
            continue
        ip_str = _normalize_peer_ip(peer_host)
        if not ip_str:
            continue

        m_rtt = re.search(r'\brtt:(\d+(?:\.\d+)?)/', info)
        m_in = re.search(r'\bbytes_received:(\d+)', info)
        m_out = re.search(r'\bbytes_sent:(\d+)', info)
        m_busy = re.search(r'\bbusy:(\d+)ms', info)
        peer_idle_ms, lastack_ms, curr_retrans, retrans = _parse_ss_socket_liveness(info)

        if _is_stale_tcp_socket(sport, send_q, peer_idle_ms, lastack_ms, curr_retrans):
            continue

        bytes_in = int(m_in.group(1)) if m_in else 0
        bytes_out = int(m_out.group(1)) if m_out else 0
        busy_ms = int(m_busy.group(1)) if m_busy else 0

        if sport == 8443 and bytes_in == 0 and bytes_out == 0:
            continue
        if sport == 22 and trusted_ssh_set is not None:
            if ip_str not in trusted_ssh_set and (bytes_in + bytes_out) < 16384:
                continue

        rec = _get(ip_str)
        rec['conns'] += 1
        rec['bytesIn'] += bytes_in
        rec['bytesOut'] += bytes_out
        rec['retrans'] += retrans
        if peer_idle_ms is not None:
            if rec['minIdleMs'] is None or peer_idle_ms < rec['minIdleMs']:
                rec['minIdleMs'] = peer_idle_ms
        if m_rtt:
            rec['rtts'].append(float(m_rtt.group(1)))

        if sport == 8443:
            rec['channels'].add('reality')
            rec['proxyConns'] += 1
        elif sport == 22:
            rec['channels'].add('ssh')
        elif sport == 443:
            if not allow_trojan and not allow_xhttp:
                rec['channels'].add('web')
                rec['webConns'] += 1
            else:
                p_seen = ip_str in proxy_ip_seen and (now - proxy_ip_seen[ip_str]) <= 1800.0
                x_seen = ip_str in xhttp_ip_seen and (now - xhttp_ip_seen[ip_str]) <= 1800.0
                w_seen = ip_str in web_ip_seen and (now - web_ip_seen[ip_str]) <= 1800.0
                is_sse = ip_str in live_sse_set
                is_web_like = w_seen or is_sse
                is_proxy = False
                is_web = False

                if allow_xhttp and not allow_trojan:
                    if x_seen or p_seen:
                        rec['channels'].add('xhttp')
                        is_proxy = True
                elif allow_trojan and not allow_xhttp:
                    if p_seen:
                        rec['channels'].add('trojan')
                        is_proxy = True
                else:
                    if x_seen:
                        rec['channels'].add('xhttp')
                        is_proxy = True
                    if p_seen:
                        rec['channels'].add('trojan')
                        is_proxy = True

                if is_web_like:
                    rec['channels'].add('web')
                    is_web = True

                if not is_proxy:
                    heuristic_proxy = False
                    if not is_web_like:
                        if bytes_in + bytes_out >= 32768 or busy_ms >= 10000:
                            heuristic_proxy = True
                    elif is_sse and not w_seen:
                        if bytes_in >= 8192:
                            heuristic_proxy = True
                    elif w_seen:
                        if bytes_in >= 65536 and bytes_out >= 65536:
                            heuristic_proxy = True
                    if heuristic_proxy:
                        if allow_xhttp and not allow_trojan:
                            rec['channels'].add('xhttp')
                        else:
                            rec['channels'].add('trojan')
                        is_proxy = True

                if not is_proxy and not is_web:
                    rec['channels'].add('web')
                    is_web = True

                if is_proxy and not is_web:
                    rec['proxyConns'] += 1
                elif is_web and not is_proxy:
                    rec['webConns'] += 1
                else:
                    if bytes_in >= 32768 or (not is_sse and busy_ms >= 10000) or (is_sse and bytes_in >= 8192):
                        rec['proxyConns'] += 1
                    else:
                        rec['webConns'] += 1

    # Optional merge of Hysteria2 peer IPs if provided (IP-keyed dict or list of IPs/dicts)
    if isinstance(hysteria_online, dict):
        for key, val in hysteria_online.items():
            ip_str = _normalize_peer_ip(str(key))
            if not ip_str:
                continue
            rec = _get(ip_str)
            rec['channels'].add('hysteria2')
            cnt = 1
            if isinstance(val, int) and val > 0:
                cnt = val
            elif isinstance(val, dict):
                cnt = max(1, int(val.get('conns', 1) or 1))
                rec['bytesIn'] += max(0, int(val.get('bytesIn', 0) or 0))
                rec['bytesOut'] += max(0, int(val.get('bytesOut', 0) or 0))
                for did in (val.get('deviceIds') or ()):
                    if isinstance(did, str) and did:
                        rec['deviceIds'].add(did)
                if isinstance(val.get('deviceId'), str) and val['deviceId']:
                    rec['deviceIds'].add(val['deviceId'])
            rec['conns'] += cnt
            rec['proxyConns'] += cnt
            rec['minIdleMs'] = 0
    elif isinstance(hysteria_online, (list, tuple, set)):
        for item in hysteria_online:
            if isinstance(item, str):
                ip_str = _normalize_peer_ip(item)
                if ip_str:
                    rec = _get(ip_str)
                    rec['channels'].add('hysteria2')
                    rec['conns'] += 1
                    rec['proxyConns'] += 1
                    rec['minIdleMs'] = 0
            elif isinstance(item, dict):
                ip_str = _normalize_peer_ip(str(item.get('ip', '')))
                if ip_str:
                    rec = _get(ip_str)
                    rec['channels'].add('hysteria2')
                    cnt = max(1, int(item.get('conns', 1) or 1))
                    rec['conns'] += cnt
                    rec['proxyConns'] += cnt
                    rec['minIdleMs'] = 0
                    if isinstance(item.get('deviceId'), str) and item['deviceId']:
                        rec['deviceIds'].add(item['deviceId'])

    out = []
    for ip_str, rec in agg.items():
        rx_bps = 0.0
        tx_bps = 0.0
        if isinstance(prev_bytes_map, dict):
            prev = prev_bytes_map.get(ip_str)
            if isinstance(prev, tuple) and len(prev) == 3:
                pts, pin, pout = prev
            elif isinstance(prev, dict):
                pts, pin, pout = prev.get('ts', 0.0), prev.get('bytesIn', 0), prev.get('bytesOut', 0)
            else:
                pts, pin, pout = None, 0, 0
            if pts is not None and now > pts:
                dt_sec = max(now - pts, 0.1)
                if rec['bytesIn'] >= pin:
                    rx_bps = round((rec['bytesIn'] - pin) / dt_sec, 2)
                if rec['bytesOut'] >= pout:
                    tx_bps = round((rec['bytesOut'] - pout) / dt_sec, 2)
            prev_bytes_map[ip_str] = (now, rec['bytesIn'], rec['bytesOut'])
        ordered_ch = [c for c in CLIENT_CHANNEL_ORDER if c in rec['channels']]
        rtts = sorted(rec['rtts'])
        rtt_ms = round(percentile(rtts, 50), 1) if rtts else None
        idle_ms = rec['minIdleMs']
        last_seen_ts = now - (idle_ms / 1000.0) if (idle_ms is not None and idle_ms >= 0) else now
        entry = dict(
            ip=ip_str,
            channels=ordered_ch,
            conns=rec['conns'],
            proxyConns=rec['proxyConns'],
            webConns=rec['webConns'],
            rxBps=rx_bps,
            txBps=tx_bps,
            bytesIn=rec['bytesIn'],
            bytesOut=rec['bytesOut'],
            rttMs=rtt_ms,
            retrans=rec['retrans'],
            lastSeen=iso(last_seen_ts),
        )
        if rec['deviceIds']:
            entry['deviceIds'] = sorted(rec['deviceIds'])
        out.append(entry)

    if isinstance(prev_bytes_map, dict):
        stale_cut = now - 600.0
        for k in [k for k, v in prev_bytes_map.items()
                  if (v[0] if isinstance(v, tuple) else v.get('ts', 0.0)) < stale_cut]:
            prev_bytes_map.pop(k, None)

    out.sort(key=lambda c: (
        1 if any(ch in PROXY_CHANNEL_SET for ch in c['channels']) else 0,
        c['rxBps'] + c['txBps'],
        c['bytesIn'] + c['bytesOut'],
        c['conns'],
    ), reverse=True)
    return out[:60]


def collect_ss_snapshot():
    return run(
        'ss', '-Htnpi', 'state', 'established',
        '( sport = :443 or sport = :8443 or sport = :18089 or sport = :18090 or sport = :22 )',
        timeout=5,
    )


def collect_active_clients(proxy_ip_seen, web_ip_seen, prev_bytes_map, now=None, xhttp_ip_seen=None, return_meta=False,
                           trojan_conns=None, xhttp_conns=None, live_sse_ips=None, trusted_ssh_ips=None,
                           hysteria_online=None, ss_raw=None):
    ts = time.time() if now is None else now
    if ss_raw is None:
        try:
            raw = run('ss', '-Htnpi', 'state', 'established', '( sport = :443 or sport = :8443 or sport = :22 )', timeout=5)
        except Exception:
            return ([], 0) if return_meta else []
    else:
        raw = ss_raw
    hy2_online = hysteria_online if hysteria_online is not None else (query_hysteria_online() if HYSTERIA_CFG.exists() else None)
    hy2_peers = hy2_online
    if isinstance(hy2_online, dict) and hy2_online:
        has_ip_keys = any(_normalize_peer_ip(str(k)) for k in hy2_online.keys())
        if not has_ip_keys:
            hy2_peers = collect_hysteria_udp_peers(hy2_online)
    clients = parse_ss_clients(
        raw, proxy_ip_seen, web_ip_seen, prev_bytes_map, ts,
        hysteria_online=hy2_peers, xhttp_ip_seen=xhttp_ip_seen,
        trojan_conns=trojan_conns, xhttp_conns=xhttp_conns,
        live_sse_ips=live_sse_ips, trusted_ssh_ips=trusted_ssh_ips,
    )
    if return_meta:
        return clients, parse_ss_segs_out(raw)
    return clients


def update_recent_clients(recent_list, active_clients, now=None):
    """Maintain 24h recentClients ring (max 50 IPs) merged with current active clients."""
    ts = time.time() if now is None else now
    cutoff = ts - 86400.0
    by_ip = {}
    for item in (recent_list or []):
        if not isinstance(item, dict) or not item.get('ip'):
            continue
        try:
            seen_ts = dt.datetime.fromisoformat(item.get('lastSeen', '')).timestamp()
        except Exception:
            seen_ts = 0.0
        if seen_ts < cutoff:
            continue
        copy_item = dict(item)
        copy_item['conns'] = 0
        copy_item['proxyConns'] = 0
        copy_item['webConns'] = 0
        copy_item['rxBps'] = 0.0
        copy_item['txBps'] = 0.0
        by_ip[copy_item['ip']] = copy_item

    for c in (active_clients or []):
        ip_str = c['ip']
        prev = by_ip.get(ip_str)
        merged_channels = set(c.get('channels') or ())
        if prev:
            merged_channels.update(prev.get('channels') or ())
        entry = dict(c)
        entry['channels'] = [ch for ch in CLIENT_CHANNEL_ORDER if ch in merged_channels]
        entry['firstSeen'] = (prev.get('firstSeen') or prev.get('lastSeen')) if prev else c['lastSeen']
        if prev:
            entry['bytesIn'] = max(prev.get('bytesIn', 0), c.get('bytesIn', 0))
            entry['bytesOut'] = max(prev.get('bytesOut', 0), c.get('bytesOut', 0))
            entry['retrans'] = max(prev.get('retrans', 0), c.get('retrans', 0))
            if entry.get('rttMs') is None and prev.get('rttMs') is not None:
                entry['rttMs'] = prev['rttMs']
        by_ip[ip_str] = entry

    result = sorted(by_ip.values(), key=lambda x: x.get('lastSeen', ''), reverse=True)
    return result[:50]


def _parse_tc_delay_ms(tok):
    m = re.fullmatch(r'(\d+(?:\.\d+)?)(ns|us|ms|s)', (tok or '').strip())
    if not m:
        return 0.0
    val = float(m.group(1))
    unit = m.group(2)
    if unit == 'ns':
        return round(val / 1_000_000.0, 3)
    if unit == 'us':
        return round(val / 1_000.0, 2)
    if unit == 'ms':
        return round(val, 2)
    return round(val * 1_000.0, 2)


def _parse_tc_bytes(tok):
    m = re.fullmatch(r'(\d+(?:\.\d+)?)(b|Kb|Mb|Gb|KiB|MiB|GiB)?', (tok or '').strip())
    if not m:
        return 0
    val = float(m.group(1))
    unit = m.group(2) or 'b'
    mult = {'b': 1, 'Kb': 1024, 'KiB': 1024, 'Mb': 1024**2, 'MiB': 1024**2, 'Gb': 1024**3, 'GiB': 1024**3}
    return int(val * mult.get(unit, 1))


def parse_tc_cake(text):
    """Parse `tc -s qdisc show` CAKE statistics for the Best Effort tin."""
    if not text or 'qdisc cake' not in text:
        return None
    start = text.find('qdisc cake')
    block = text[start:]
    next_q = block.find('\nqdisc ', 10)
    if next_q != -1:
        block = block[:next_q]
    m_bw = re.search(r'\bbandwidth\s+(\S+)', block)
    if not m_bw:
        return None
    bw = m_bw.group(1)
    be_idx = None
    metrics = {}
    for line in block.splitlines():
        if 'Best Effort' in line:
            cols = [c.strip() for c in re.split(r'\s{2,}', line.strip()) if c.strip()]
            if 'Best Effort' in cols:
                be_idx = cols.index('Best Effort')
            continue
        parts = line.split()
        if len(parts) < 2:
            continue
        key = parts[0]
        if key in ('av_delay', 'pk_delay', 'drops', 'backlog', 'sp_flows', 'bk_flows'):
            vals = parts[1:]
            idx = be_idx if (be_idx is not None and be_idx < len(vals)) else (1 if len(vals) >= 2 else 0)
            metrics[key] = vals[idx]
    top_drops = 0
    m_drop = re.search(r'dropped\s+(\d+)', block)
    if m_drop:
        top_drops = int(m_drop.group(1))
    return dict(
        bandwidth=bw,
        avDelayMs=_parse_tc_delay_ms(metrics.get('av_delay', '0ms')),
        pkDelayMs=_parse_tc_delay_ms(metrics.get('pk_delay', '0ms')),
        drops=int(metrics['drops']) if metrics.get('drops', '').isdigit() else top_drops,
        backlogBytes=_parse_tc_bytes(metrics.get('backlog', '0b')),
        spFlows=int(metrics['sp_flows']) if metrics.get('sp_flows', '').isdigit() else 0,
        bkFlows=int(metrics['bk_flows']) if metrics.get('bk_flows', '').isdigit() else 0,
    )


def _tcp_probe(name, host_name, port, timeout=1.5):
    target = f'{host_name}:{port}'
    t0 = time.monotonic()
    try:
        with socket.create_connection((host_name, port), timeout=timeout):
            rtt = round((time.monotonic() - t0) * 1000.0, 1)
            return dict(name=name, target=target, ok=True, rttMs=rtt)
    except Exception:
        return dict(name=name, target=target, ok=False, rttMs=None)


def run_outbound_probes(force=False):
    now = time.monotonic()
    with _PROBES_LOCK:
        if not force and _PROBES_CACHE['value'] is not None and now - _PROBES_CACHE['at'] < 30.0:
            return list(_PROBES_CACHE['value'])
    results = [None] * len(OUTBOUND_PROBES)

    def _worker(idx, spec):
        results[idx] = _tcp_probe(spec[0], spec[1], spec[2], timeout=1.5)

    threads = [threading.Thread(target=_worker, args=(i, spec), daemon=True)
               for i, spec in enumerate(OUTBOUND_PROBES)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=2.0)
    out = [
        r if r is not None else dict(name=spec[0], target=f'{spec[1]}:{spec[2]}', ok=False, rttMs=None)
        for r, spec in zip(results, OUTBOUND_PROBES)
    ]
    with _PROBES_LOCK:
        _PROBES_CACHE['at'] = time.monotonic()
        _PROBES_CACHE['value'] = out
    return list(out)


def collect_line_health(active_clients=None, force_probes=False, total_segs_out=0, cake_ttl_sec=0.0):
    cake = None
    now_mono = time.monotonic()
    use_cached_cake = False
    if cake_ttl_sec > 0.0:
        with _CAKE_LOCK:
            if _CAKE_CACHE['at'] > 0.0 and now_mono - _CAKE_CACHE['at'] < cake_ttl_sec:
                cake = _CAKE_CACHE['value']
                use_cached_cake = True
    if not use_cached_cake:
        try:
            cake = parse_tc_cake(run('tc', '-s', 'qdisc', 'show', timeout=5))
        except Exception:
            cake = None
        if cake_ttl_sec > 0.0:
            with _CAKE_LOCK:
                _CAKE_CACHE['at'] = now_mono
                _CAKE_CACHE['value'] = cake
    clients = active_clients or []
    rtts = sorted(c['rttMs'] for c in clients if c.get('rttMs') is not None)
    p50 = round(percentile(rtts, 50), 1) if rtts else None
    p95 = round(percentile(rtts, 95), 1) if rtts else None
    total_retrans = sum(int(c.get('retrans', 0) or 0) for c in clients)
    total_bytes_out = sum(int(c.get('bytesOut', 0) or 0) for c in clients)
    if total_retrans > 0:
        denom = float(total_segs_out) if total_segs_out > 0 else max(1.0, total_bytes_out / 1400.0)
        retrans_pct = round(min(100.0, total_retrans * 100.0 / denom), 2)
    else:
        retrans_pct = 0.0
    probes = run_outbound_probes(force=force_probes)
    return dict(
        cake=cake,
        clientRttP50Ms=p50,
        clientRttP95Ms=p95,
        retransRatePct=retrans_pct,
        probes=probes,
    )


def collect_top_processes(proc_root=Path('/proc'), limit=6):
    """Read /proc/[pid]/status & stat to return Top N processes by RSS memory."""
    if not proc_root.is_dir():
        return []
    now = time.monotonic()
    try:
        hz = os.sysconf('SC_CLK_TCK') if hasattr(os, 'sysconf') else 100
    except Exception:
        hz = 100
    ncpu = os.cpu_count() or 1
    with _PROC_CPU_LOCK:
        prev_at = _PROC_CPU_PREV['at']
        prev_ticks = dict(_PROC_CPU_PREV['ticks'])
    dt_sec = now - prev_at if prev_at > 0 and now > prev_at + 0.1 else 0.0
    cur_ticks = {}
    items = []
    try:
        entries = list(proc_root.iterdir())
    except OSError:
        return []
    for pdir in entries:
        if not pdir.name.isdigit():
            continue
        pid = int(pdir.name)
        try:
            status_text = (pdir / 'status').read_text(encoding='utf-8', errors='replace')
        except OSError:
            continue
        name = ''
        rss_kb = 0
        for line in status_text.splitlines():
            if line.startswith('Name:'):
                name = line.split(':', 1)[1].strip()
            elif line.startswith('VmRSS:'):
                parts = line.split()
                if len(parts) >= 2 and parts[1].isdigit():
                    rss_kb = int(parts[1])
        if rss_kb <= 0 or not name:
            continue
        cpu_pct = 0.0
        try:
            stat_text = (pdir / 'stat').read_text(encoding='utf-8', errors='replace')
            rp = stat_text.rfind(')')
            if rp != -1:
                fields = stat_text[rp + 1:].split()
                if len(fields) > 12:
                    ticks = int(fields[11]) + int(fields[12])
                    cur_ticks[pid] = ticks
                    if dt_sec > 0 and pid in prev_ticks and ticks >= prev_ticks[pid]:
                        cpu_pct = round(min(100.0 * ncpu, ((ticks - prev_ticks[pid]) / hz) / dt_sec * 100.0), 1)
        except (OSError, ValueError):
            pass
        items.append(dict(pid=pid, name=name[:32], memMb=round(rss_kb / 1024.0, 1), cpuPct=cpu_pct))
    with _PROC_CPU_LOCK:
        _PROC_CPU_PREV['at'] = now
        _PROC_CPU_PREV['ticks'] = cur_ticks
    items.sort(key=lambda x: (x['memMb'], x['cpuPct']), reverse=True)
    return items[:limit]


def parse_ssh_sessions(who_text):
    sessions = []
    for line in (who_text or '').splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        user, tty = parts[0], parts[1]
        rest = parts[2:]
        ip_str = 'local'
        if rest and rest[-1].startswith('(') and rest[-1].endswith(')'):
            ip_str = rest[-1][1:-1] or 'local'
            rest = rest[:-1]
        since = ' '.join(rest)
        sessions.append(dict(user=user[:32], tty=tty[:24], ip=ip_str[:45], since=since[:40]))
    return sessions[:20]


def parse_ssh_logins(journal_text):
    logins = []
    pat = re.compile(
        r'^(\S+)\s+\S+\s+\S+:\s+Accepted (publickey|password|keyboard-interactive(?:/pam)?) '
        r'for (\S+) from ([0-9a-fA-F.:]+)'
    )
    for line in (journal_text or '').splitlines():
        m = pat.search(line.strip())
        if not m:
            continue
        at_raw, method, user, ip_str = m.groups()
        at_norm = re.sub(r'([+-]\d{2})(\d{2})$', r'\1:\2', at_raw)
        logins.append(dict(user=user[:32], ip=ip_str[:45], method=method[:32], at=at_norm[:40]))
    logins.reverse()
    return logins[:10]


def collect_ssh_audit():
    sessions = []
    logins = []
    try:
        sessions = parse_ssh_sessions(run('who', timeout=5))
    except Exception:
        sessions = []
    try:
        raw = run('journalctl', '-u', 'ssh', '--since', '7 days ago', '-n', '500', '--no-pager', '-o', 'short-iso', timeout=5)
        logins = parse_ssh_logins(raw)
    except Exception:
        logins = []
    return sessions, logins


class _NonceReplayGuard:
    """In-memory single-use nonce guard for short-lived direct VPS tokens."""

    def __init__(self, max_entries=2048):
        self._lock = threading.Lock()
        self._seen = {}
        self._max_entries = max_entries

    def consume(self, nonce, exp_ms, now_ms):
        with self._lock:
            expired = [k for k, v in self._seen.items() if v <= now_ms]
            for k in expired:
                self._seen.pop(k, None)
            if nonce in self._seen:
                return False
            if len(self._seen) >= self._max_entries:
                oldest = min(self._seen, key=self._seen.get)
                self._seen.pop(oldest, None)
            self._seen[nonce] = exp_ms
            return True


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


def verify_device_export_token(secret, auth_header, origin, device_id, now_ms=None, replay_guard=None):
    if not isinstance(secret, str) or not secret:
        return None
    if not isinstance(auth_header, str) or not isinstance(origin, str) or not isinstance(device_id, str):
        return None
    origin = origin.strip()
    device_id = device_id.strip()
    if origin not in LIVE_ALLOWED_ORIGINS:
        return None
    if device_id != 'default' and not _DEVICE_ID_RE.fullmatch(device_id):
        return None
    m = _DEV_EXPORT_AUTH_RE.fullmatch(auth_header.strip())
    if not m:
        return None
    exp_ms = int(m.group(1))
    nonce_hex = m.group(2).lower()
    sig_hex = m.group(3)
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    if not (now < exp_ms <= now + 90_000):
        return None
    payload = f'vps-dev-export-v1:{exp_ms}:{nonce_hex}:{origin}:{device_id}'
    expected = hmac.new(secret.encode('utf-8'), payload.encode('utf-8'), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig_hex.lower(), expected):
        return None
    if replay_guard is not None and not replay_guard.consume(f'dev:{nonce_hex}', exp_ms, now):
        return None
    return exp_ms


def verify_sync_trigger_token(secret, auth_header, origin, now_ms=None, replay_guard=None):
    if not isinstance(secret, str) or not secret:
        return None
    if not isinstance(auth_header, str) or not isinstance(origin, str):
        return None
    origin = origin.strip()
    if origin not in LIVE_ALLOWED_ORIGINS:
        return None
    m = _SYNC_TRIGGER_AUTH_RE.fullmatch(auth_header.strip())
    if not m:
        return None
    exp_ms = int(m.group(1))
    nonce_hex = m.group(2).lower()
    sig_hex = m.group(3)
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    if not (now < exp_ms <= now + 60_000):
        return None
    payload = f'vps-sync-v1:{exp_ms}:{nonce_hex}:{origin}'
    expected = hmac.new(secret.encode('utf-8'), payload.encode('utf-8'), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig_hex.lower(), expected):
        return None
    if replay_guard is not None and not replay_guard.consume(f'sync:{nonce_hex}', exp_ms, now):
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
<section class="card" style="margin-bottom:12px"><h2>Online Devices</h2><table><thead><tr><th>IP</th><th>Channels</th><th class="num">Conns</th><th class="num">Rx/s</th><th class="num">Tx/s</th><th class="num">RTT</th><th class="num">Retrans</th></tr></thead><tbody id="clients"></tbody></table></section>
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
  const cb=$('clients');cb.textContent='';
  const cl=f.activeClients||[];
  if(!cl.length){const tr=document.createElement('tr');const td=document.createElement('td');td.colSpan=7;td.className='mut';td.textContent='No active clients.';tr.append(td);cb.append(tr);}
  else for(const c of cl.slice(0,20)){
    const tr=document.createElement('tr');
    const cells=[c.ip,(c.channels||[]).join(','),String(c.conns||0),fmtBps(c.rxBps||0),fmtBps(c.txBps||0),c.rttMs!=null?c.rttMs.toFixed(1)+' ms':'--',String(c.retrans||0)];
    cells.forEach((txt,i)=>{const td=document.createElement('td');if(i>=2)td.className='num';td.textContent=txt;tr.append(td);});
    cb.append(tr);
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
    def __init__(self, channel, client_ip=None):
        self.channel = channel
        self.client_ip = client_ip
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
        self._live_sse_ips = {}
        self._recent_sse_ips = {}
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
        self._prev_hy2 = None
        self._prev_dev_totals = {}
        self._prev_client_bytes = {}
        self._live_upstream_ring = deque(maxlen=2000)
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

    def get_live_sse_ips(self, now=None, grace_sec=120.0):
        ts = time.monotonic() if now is None else now
        with self._lock:
            stale = [ip for ip, seen_at in self._recent_sse_ips.items() if ts - seen_at > grace_sec]
            for ip in stale:
                self._recent_sse_ips.pop(ip, None)
            return set(self._live_sse_ips.keys()) | set(self._recent_sse_ips.keys())

    def subscribe(self, channel='remote', client_ip=None):
        norm_ip = _normalize_peer_ip(client_ip) if client_ip else None
        with self._cond:
            if self._stop.is_set():
                return None
            same_channel = sum(1 for s in self._subscribers if s.channel == channel)
            if same_channel >= self.max_clients:
                return None
            sub = LiveSubscriber(channel, client_ip=norm_ip)
            was_empty = len(self._subscribers) == 0
            self._subscribers.add(sub)
            if norm_ip:
                self._live_sse_ips[norm_ip] = self._live_sse_ips.get(norm_ip, 0) + 1
                self._recent_sse_ips[norm_ip] = time.monotonic()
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
            if sub in self._subscribers:
                self._subscribers.discard(sub)
                if sub.client_ip:
                    self._recent_sse_ips[sub.client_ip] = time.monotonic()
                    rem = self._live_sse_ips.get(sub.client_ip, 0) - 1
                    if rem > 0:
                        self._live_sse_ips[sub.client_ip] = rem
                    else:
                        self._live_sse_ips.pop(sub.client_ip, None)
            if not self._subscribers:
                self._latest_payload = None
                self._latest_at = 0.0
                self._reset_live_state()
            self._cond.notify_all()

    def stop(self):
        self._stop.set()
        with self._cond:
            self._subscribers.clear()
            self._live_sse_ips.clear()
            self._recent_sse_ips.clear()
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
        keys = ('month', 'day', 'monthly', 'daily', 'instance', 'last',
                'inbounds', 'suspended', 'deviceStats', 'recentClients', 'view', 'hash', 'at')
        if self.agent is None:
            return {}
        lock = getattr(self.agent, 'state_lock', None)
        if lock is not None:
            with lock:
                s = self.agent.state
                return copy.deepcopy({k: s[k] for k in keys if k in s})
        s = getattr(self.agent, 'state', {})
        return copy.deepcopy({k: s[k] for k in keys if k in s})

    def _snapshot_agent_applied(self):
        if self.agent is None:
            return None
        lock = getattr(self.agent, 'state_lock', None)
        if lock is not None:
            with lock:
                s = self.agent.state
                return dict(
                    configHash=str(s.get('hash', '') or ''),
                    appliedAt=str(s.get('at', '') or ''),
                    controlEnabled=bool(getattr(self.agent, 'control', False)),
                    localControlAllowed=bool(getattr(self.agent, 'local', False)),
                    errors=sorted(getattr(self.agent, 'errors', ())),
                )
        s = getattr(self.agent, 'state', {})
        return dict(
            configHash=str(s.get('hash', '') or ''),
            appliedAt=str(s.get('at', '') or ''),
            controlEnabled=bool(getattr(self.agent, 'control', False)),
            localControlAllowed=bool(getattr(self.agent, 'local', False)),
            errors=sorted(getattr(self.agent, 'errors', ())),
        )

    def _snapshot_ip_maps(self):
        proxy_ips, xhttp_ips, web_ips = {}, {}, {}
        if self.agent is not None:
            win = getattr(self.agent, 'window', None)
            if win is not None:
                proxy_ips.update(getattr(win, 'proxy_ips', {}))
                xhttp_ips.update(getattr(win, 'xhttp_ips', {}))
                web_ips.update(getattr(win, 'web_ips', {}))
        if self._live_window is not None:
            proxy_ips.update(self._live_window.proxy_ips)
            xhttp_ips.update(self._live_window.xhttp_ips)
            web_ips.update(self._live_window.web_ips)
        return proxy_ips, xhttp_ips, web_ips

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
        now_ts = time.time()
        win_elapsed = max(0.1, now_ts - self._live_window.started)
        win_stats = dict(self._live_window.stats)
        for ms in self._live_window.upstream_ms:
            self._live_upstream_ring.append((now_ts, ms))
        while self._live_upstream_ring and now_ts - self._live_upstream_ring[0][0] > 60.0:
            self._live_upstream_ring.popleft()
        live_upstream = compute_upstream_latency([m for _, m in self._live_upstream_ring])
        self._live_window.reset()

        # 3. Cached slow probes
        traffic = self._cached('vnstat', 30, vnstat, None)
        cert = self._cached('cert', 60, certificate, None)
        services = self._cached('services', 8, services_status, [])
        errs = self._cached('errors', 10, lambda: recent_errors(max_age_sec=10), [])
        block_bt = self._cached('block_torrent', 30, self._read_block_torrent, False)
        processes = self._cached('processes', 8, collect_top_processes, [])
        ssh_sessions, ssh_logins = self._cached('ssh_audit', 8, collect_ssh_audit, ([], []))

        # 4. Fast Nginx + Xray + Hysteria2 + Online Clients probes (single ss snapshot, cached service state)
        svc_active_map = {s['name']: bool(s.get('active')) for s in services if isinstance(s, dict) and s.get('name')}
        nginx_active = svc_active_map['nginx'] if 'nginx' in svc_active_map else self._safe(lambda: active('nginx'), False)
        active_conns = self._safe(stub, 0)
        xray_active = svc_active_map['xray'] if 'xray' in svc_active_map else self._safe(lambda: active('xray'), False)
        hy2_exists = HYSTERIA_CFG.exists()
        hy2_active = (
            svc_active_map['hysteria-server']
            if 'hysteria-server' in svc_active_map
            else (self._safe(lambda: active('hysteria-server'), False) if hy2_exists else False)
        )
        hy2_port = _read_hysteria_port()
        hy2_online = self._safe(query_hysteria_online, {}) if hy2_active else {}
        ss_raw = self._safe(collect_ss_snapshot, None)
        conn_detail = self._safe(
            lambda: connections_detail(hy2_online=hy2_online, ss_raw=ss_raw) if ss_raw is not None else connections_detail(hy2_online=hy2_online),
            dict(total=0, unique_ips=0, ws_conns=0, xhttp_conns=0, reality_conns=0, hy2_conns=0, by_tag={}),
        )

        proxy_ips, xhttp_ips, web_ips = self._snapshot_ip_maps()
        live_sse_ips = self.get_live_sse_ips()
        trusted_ssh = _trusted_ssh_ips(ssh_sessions, ssh_logins)
        active_clients, segs_out = self._safe(
            lambda: collect_active_clients(
                proxy_ips, web_ips, self._prev_client_bytes, now=now_ts,
                xhttp_ip_seen=xhttp_ips, return_meta=True,
                trojan_conns=conn_detail.get('ws_conns', 0),
                xhttp_conns=conn_detail.get('xhttp_conns', 0),
                live_sse_ips=live_sse_ips,
                trusted_ssh_ips=trusted_ssh,
                hysteria_online=hy2_online,
                ss_raw=ss_raw,
            ),
            ([], 0),
        )
        line_health = self._safe(
            lambda: collect_line_health(active_clients, total_segs_out=segs_out, cake_ttl_sec=3.0),
            None,
        )

        state_snap = self._snapshot_agent_state()
        today = dt.date.today().isoformat()
        update_usage(state_snap, today, None, '')
        live_rates = {}
        live_dev_rates = {}
        xray_users = None
        xray_inst = ''
        if xray_active:
            q = self._safe(
                (lambda: query_xray_stats(invocation_ttl_sec=10.0)) if query_xray_stats is _ORIG_QUERY_XRAY_STATS else query_xray_stats,
                None,
            )
            if q is not None:
                instance, totals, per_inbound = q
                xray_inst = instance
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
                if query_xray_stats is _ORIG_QUERY_XRAY_STATS:
                    with _LAST_XRAY_USERS_LOCK:
                        if _LAST_XRAY_USERS['instance'] == instance:
                            xray_users = copy.deepcopy(_LAST_XRAY_USERS['users'])
        else:
            self._prev_xray = None

        hy2_users = None
        hy2_inst = ''
        if hy2_active:
            hq = self._safe(lambda: query_hysteria_traffic(invocation_ttl_sec=10.0, assume_active=True), None)
            if hq is not None:
                hy2_inst, hy2_totals, hy2_users = hq
                update_hysteria_inbound_usage(state_snap, today, hy2_totals, hy2_inst, now=now_ts)
                if self._prev_hy2 is not None:
                    pts, pinst, ptot = self._prev_hy2
                    dt_sec = max(now_ts - pts, 1e-3)
                    if pinst == hy2_inst and hy2_totals[0] >= ptot[0] and hy2_totals[1] >= ptot[1]:
                        du, dd = hy2_totals[0] - ptot[0], hy2_totals[1] - ptot[1]
                    else:
                        du, dd = hy2_totals[0], hy2_totals[1]
                    live_rates[HYSTERIA_INBOUND_META[0]] = (max(0.0, du / dt_sec), max(0.0, dd / dt_sec))
                self._prev_hy2 = (now_ts, hy2_inst, list(hy2_totals))
        else:
            self._prev_hy2 = None

        if xray_users is not None or hy2_users is not None or state_snap.get('deviceStats'):
            update_device_usage(state_snap, today, xray_users=xray_users, xray_instance=xray_inst,
                                hy2_users=hy2_users, hy2_instance=hy2_inst, now=now_ts)
            dev_ids = set()
            if isinstance(xray_users, dict):
                dev_ids.update(xray_users.keys())
            if isinstance(hy2_users, dict):
                dev_ids.update(hy2_users.keys())
            for did in dev_ids:
                cur_x = xray_users.get(did) if isinstance(xray_users, dict) else None
                cur_h = hy2_users.get(did) if isinstance(hy2_users, dict) else None
                prev = self._prev_dev_totals.get(did)
                if prev is not None and now_ts > prev[0]:
                    dt_sec = max(now_ts - prev[0], 1e-3)
                    du = dd = 0
                    if cur_x is not None and prev[1] == xray_inst and prev[2] is not None:
                        du += max(0, cur_x[0] - prev[2][0]) if cur_x[0] >= prev[2][0] else cur_x[0]
                        dd += max(0, cur_x[1] - prev[2][1]) if cur_x[1] >= prev[2][1] else cur_x[1]
                    if cur_h is not None and prev[3] == hy2_inst and prev[4] is not None:
                        du += max(0, cur_h[0] - prev[4][0]) if cur_h[0] >= prev[4][0] else cur_h[0]
                        dd += max(0, cur_h[1] - prev[4][1]) if cur_h[1] >= prev[4][1] else cur_h[1]
                    live_dev_rates[did] = (du / dt_sec, dd / dt_sec)
                self._prev_dev_totals[did] = (
                    now_ts, xray_inst, list(cur_x) if cur_x is not None else None,
                    hy2_inst, list(cur_h) if cur_h is not None else None,
                )

        recent_clients = update_recent_clients(state_snap.get('recentClients'), active_clients, now=now_ts)
        month_up, month_down, daily = proxy_totals_bytes(state_snap)
        unique_ips = count_proxy_unique_ips(active_clients, hy2_online=hy2_online)
        reqs = win_stats.get('requests', 0)
        bytes_out = win_stats.get('bytesOut', 0)
        xray_conns = int(conn_detail.get('ws_conns', 0)) + int(conn_detail.get('xhttp_conns', 0)) + int(conn_detail.get('reality_conns', 0))
        proxy_payload = dict(
            installed=XRAY.exists(),
            active=xray_active,
            port=8443,
            established=conn_detail['total'],
            uniqueIps=unique_ips,
            monthUpGb=month_up / GB,
            monthDownGb=month_down / GB,
            todayGb=daily / GB,
            suspendedByCap=bool(state_snap.get('suspended', False)),
            blockTorrent=block_bt,
            inbounds=build_proxy_inbounds(state_snap, conn_detail.get('by_tag'), live_rates=live_rates or None),
            hysteriaActive=hy2_active,
            hysteriaPort=hy2_port,
            devices=build_proxy_devices(state_snap, hy2_online=hy2_online, live_dev_rates=live_dev_rates or None, xray_conns=xray_conns),
        )
        applied_payload = self._snapshot_agent_applied()
        frame = dict(
            t=int(now_ts * 1000),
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
            upstreamLatency=live_upstream,
            proxy=proxy_payload,
            services=services,
            recentErrors=errs,
            activeClients=active_clients,
            recentClients=recent_clients,
            lineHealth=line_health,
            processes=processes,
            sshSessions=ssh_sessions,
            sshLogins=ssh_logins,
        )
        if applied_payload is not None:
            frame['applied'] = applied_payload
        return frame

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

    def _send_json(self, status, obj, origin=None):
        body = json.dumps(obj, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store, private')
        self.send_header('Pragma', 'no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Connection', 'close')
        if origin:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.end_headers()
        self.wfile.write(body)

    def _resolve_effective_origin(self):
        origin = (self.headers.get('Origin') or '').strip()
        if origin:
            return origin, origin
        host_hdr = (self.headers.get('Host') or '').strip().split(':', 1)[0].lower()
        candidate = f'https://{host_hdr}' if host_hdr else ''
        return '', candidate if candidate in LIVE_ALLOWED_ORIGINS else ''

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
        if path not in ('/stream', '/device'):
            self._send_empty(404)
            return
        origin = (self.headers.get('Origin') or '').strip()
        if origin not in LIVE_ALLOWED_ORIGINS:
            self._send_empty(403)
            return
        methods = 'GET, POST, OPTIONS' if path == '/device' else 'GET, OPTIONS'
        self._send_empty(204, {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': methods,
            'Access-Control-Allow-Headers': 'Authorization, Cache-Control',
            'Access-Control-Max-Age': '600',
            'Vary': 'Origin',
        })

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path != '/device':
            self._send_empty(404)
            return
        origin, effective_origin = self._resolve_effective_origin()
        auth = self.headers.get('Authorization') or ''
        secret = self.server.get_secret()
        exp_ms = verify_sync_trigger_token(
            secret, auth, effective_origin, replay_guard=self.server.replay_guard,
        )
        if exp_ms is None:
            self._send_empty(403, {'Access-Control-Allow-Origin': origin or effective_origin, 'Vary': 'Origin'}
                             if (origin or effective_origin) in LIVE_ALLOWED_ORIGINS else None)
            return
        triggered = False
        agent = getattr(self.server, 'agent', None)
        if agent is not None and hasattr(agent, 'request_immediate_sync'):
            triggered = bool(agent.request_immediate_sync())
        self._send_json(200, {'ok': True, 'triggered': triggered}, origin=origin or effective_origin)

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        if path == '/device':
            origin, effective_origin = self._resolve_effective_origin()
            qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=False)
            dev_id = (qs.get('id') or [''])[0].strip()
            auth = self.headers.get('Authorization') or ''
            secret = self.server.get_secret()
            exp_ms = verify_device_export_token(
                secret, auth, effective_origin, dev_id, replay_guard=self.server.replay_guard,
            )
            if exp_ms is None:
                self._send_empty(403, {'Access-Control-Allow-Origin': origin or effective_origin, 'Vary': 'Origin'}
                                 if (origin or effective_origin) in LIVE_ALLOWED_ORIGINS else None)
                return
            state_snap = self.server.sampler._snapshot_agent_state()
            payload = build_device_export_payload(dev_id, state=state_snap)
            if payload is None:
                self._send_json(
                    404,
                    {'error': '该设备凭据尚未在节点生成，请确认远程控制已开启并等待同步完成后重试'},
                    origin=origin or effective_origin,
                )
                return
            self._send_json(200, payload, origin=origin or effective_origin)
            return
        if path == '/stream':
            origin, effective_origin = self._resolve_effective_origin()
            auth = self.headers.get('Authorization') or ''
            secret = self.server.get_secret()
            exp_ms = verify_live_token(secret, auth, effective_origin)
            if exp_ms is None:
                self._send_empty(403)
                return
            xff_raw = (self.headers.get('X-Forwarded-For') or '').split(',')[0].strip()
            client_ip = _normalize_peer_ip(xff_raw) if xff_raw else None
            sub = self.server.sampler.subscribe(channel='remote', client_ip=client_ip)
            if sub is None:
                self._send_empty(429, {
                    'Access-Control-Allow-Origin': origin or effective_origin,
                    'Vary': 'Origin',
                })
                return
            self._stream_sse(sub, origin=origin or effective_origin, exp_ms=exp_ms)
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
        self.replay_guard = _NonceReplayGuard()
        self.httpd = _LiveHttpServer((host, port), _LiveRequestHandler)
        self.httpd.get_secret = get_secret
        self.httpd.sampler = self.sampler
        self.httpd.agent = agent
        self.httpd.replay_guard = self.replay_guard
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
    agent.live_sampler = server.sampler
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
        self.wake_event = threading.Event()
        self._last_wake_at = 0.0
        self.confirm_sync_due = False
        self.state = json.loads(STATE.read_text()) if STATE.exists() else {}
        self.window = Window()
        self.prev_client_bytes = {}
        self.live_sampler = None
        self.before = cpu_net()
        self.errors = set()
        self.ready = False
        self.protected = ['127.0.0.0/8'] + [ip for ip in run('hostname', '-I').split() if ':' not in ip]
        self.load()
        if self.state.get('view'):
            validate(self.state['view'])

    def request_immediate_sync(self, min_interval_sec=2.0):
        now = time.monotonic()
        if now - self._last_wake_at < min_interval_sec:
            self.wake_event.set()
            return False
        self._last_wake_at = now
        self.wake_event.set()
        return True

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

    def probe(self, fn, default=None, label=None):
        try:
            return fn()
        except Exception as exc:
            self.errors.add((label or fn.__name__) + ': ' + type(exc).__name__)
            return default

    def report(self):
        s = self.state
        after = sample_end(self.before)
        now_ts = time.time()
        hy2_exists = HYSTERIA_CFG.exists()
        hy2_active = active('hysteria-server') if hy2_exists else False
        hy2_port = _read_hysteria_port()
        hy2_online = self.probe(query_hysteria_online, {}) if hy2_active else {}
        ss_raw = self.probe(collect_ss_snapshot, None, label='ss_snapshot')
        conn_detail = self.probe(
            lambda: connections_detail(hy2_online=hy2_online, ss_raw=ss_raw) if ss_raw is not None else connections_detail(hy2_online=hy2_online),
            dict(total=0, unique_ips=0, ws_conns=0, xhttp_conns=0, reality_conns=0, hy2_conns=0, by_tag={}),
            label='connections_detail',
        )
        count = conn_detail['total']
        ssh = self.probe(ssh_failures, Counter())
        ssh_sessions, ssh_logins = self.probe(collect_ssh_audit, ([], []))
        prev_map = getattr(self, 'prev_client_bytes', None)
        if prev_map is None:
            prev_map = {}
            self.prev_client_bytes = prev_map
        live_sampler = getattr(self, 'live_sampler', None)
        live_sse_ips = live_sampler.get_live_sse_ips() if live_sampler is not None else set()
        trusted_ssh = _trusted_ssh_ips(ssh_sessions, ssh_logins)
        active_clients, segs_out = self.probe(
            lambda: collect_active_clients(
                self.window.proxy_ips, self.window.web_ips, prev_map, now=now_ts,
                xhttp_ip_seen=self.window.xhttp_ips, return_meta=True,
                trojan_conns=conn_detail.get('ws_conns', 0),
                xhttp_conns=conn_detail.get('xhttp_conns', 0),
                live_sse_ips=live_sse_ips,
                trusted_ssh_ips=trusted_ssh,
                hysteria_online=hy2_online,
                ss_raw=ss_raw,
            ),
            ([], 0),
            label='active_clients',
        )
        unique = count_proxy_unique_ips(active_clients, hy2_online=hy2_online)
        xray_conns = int(conn_detail.get('ws_conns', 0)) + int(conn_detail.get('xhttp_conns', 0)) + int(conn_detail.get('reality_conns', 0))
        lock = getattr(self, 'state_lock', None)
        if lock is not None:
            with lock:
                up, down, daily = proxy_totals_bytes(s)
                suspended = s.get('suspended', False)
                inbounds = build_proxy_inbounds(s, conn_detail.get('by_tag'))
                devices = build_proxy_devices(s, hy2_online=hy2_online, xray_conns=xray_conns)
                recent_clients = update_recent_clients(s.get('recentClients'), active_clients, now=now_ts)
                s['recentClients'] = recent_clients
        else:
            up, down, daily = proxy_totals_bytes(s)
            suspended = s.get('suspended', False)
            inbounds = build_proxy_inbounds(s, conn_detail.get('by_tag'))
            devices = build_proxy_devices(s, hy2_online=hy2_online, xray_conns=xray_conns)
            recent_clients = update_recent_clients(s.get('recentClients'), active_clients, now=now_ts)
            s['recentClients'] = recent_clients
        traffic = self.probe(vnstat)
        cert = self.probe(certificate)
        current = self.probe(stub, 0)
        hotspots = self.probe(disk_hotspots, {})
        services = self.probe(services_status, [])
        errs = self.probe(recent_errors, [])
        line_health = self.probe(lambda: collect_line_health(active_clients, total_segs_out=segs_out),
                                 None, label='line_health')
        processes = self.probe(collect_top_processes, [])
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
                               inbounds=inbounds, hysteriaActive=hy2_active, hysteriaPort=hy2_port,
                               devices=devices),
                    firewall=dict(ufwActive=run('ufw', 'status').startswith('Status: active'),
                                  guardRules=s.get('guardRules', 0), bans=bans,
                                  sshFailures=sum(ssh.values()), sshTopIps=top(ssh)),
                    services=services,
                    recentErrors=errs,
                    activeClients=active_clients,
                    recentClients=recent_clients,
                    lineHealth=line_health,
                    processes=processes,
                    sshSessions=ssh_sessions,
                    sshLogins=ssh_logins,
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
        capped_devs = sorted(d['id'] for d in (view.get('proxyDevices') or []) if device_capped(s, d))
        expired_devs = sorted(d['id'] for d in (view.get('proxyDevices') or []) if device_expired(d))
        lines = rules_for(view, bans, self.protect)
        needs_apply = (
            not self.ready
            or view != s.get('view')
            or suspend != s.get('suspended')
            or capped_devs != s.get('cappedDevices', [])
            or expired_devs != s.get('expiredDevices', [])
        )
        if needs_apply:
            if view.get('proxyDevices') is not None:
                if expired_devs:
                    apply(view, lines, suspend, capped_ids=capped_devs, expired_ids=expired_devs)
                else:
                    apply(view, lines, suspend, capped_ids=capped_devs)
            else:
                apply(view, lines, suspend)
            s.update(
                view=view, hash=view['configHash'], at=iso(),
                suspended=suspend, cappedDevices=capped_devs, expiredDevices=expired_devs,
            )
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
        elif name == 'restart_hysteria':
            check(HYSTERIA_CFG.exists())
            check(self.state['view']['proxy']['enabled'] and not self.state.get('suspended'))
            run('systemctl', 'restart', 'hysteria-server')
            time.sleep(1)
            check(active('hysteria-server'))
            return 'Hysteria2 服务已重启'
        elif name == 'vacuum_journal':
            run('journalctl', '--vacuum-size=50M', timeout=30)
            usage = run('journalctl', '--disk-usage', timeout=5)
            with _DISK_HOTSPOTS_LOCK:
                _DISK_HOTSPOTS_CACHE['at'] = 0.0
                _DISK_HOTSPOTS_CACHE['value'] = None
            m = _SIZE_RE.search(usage or '')
            size_str = f'{m.group(1)}{m.group(2)}' if m else f'{parse_size_mb(usage):.1f}M'
            return f'日志已瘦身，当前占用 {size_str}'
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
        has_dev_cap = bool(v and any((d.get('monthlyCapGb') or 0) > 0 for d in (v.get('proxyDevices') or [])))
        if due or (self.control and v and (v['proxy']['monthlyCapGb'] or v['proxy']['dailyCapGb'] or has_dev_cap)):
            self.probe(self.sample_now)
        if v and self.control and (not due or not self.ready):
            old = (s.get('bans'), s.get('suspended'), s.get('at'), s.get('cappedDevices'), s.get('expiredDevices'))
            self.reconcile(v)
            if old != (s.get('bans'), s.get('suspended'), s.get('at'), s.get('cappedDevices'), s.get('expiredDevices')):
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
        prev_state_sig = (
            self.control,
            s.get('hash', ''),
            s.get('suspended'),
            tuple(s.get('cappedDevices', [])),
            tuple(s.get('expiredDevices', [])),
        )
        self.reconcile(view)
        self.save()
        ran_commands = False
        if self.control:
            for cmd in commands[:5]:
                self.command(cmd)
                ran_commands = True
        next_state_sig = (
            self.control,
            s.get('hash', ''),
            s.get('suspended'),
            tuple(s.get('cappedDevices', [])),
            tuple(s.get('expiredDevices', [])),
        )
        if not self.dry and (next_state_sig != prev_state_sig or ran_commands):
            self.confirm_sync_due = True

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
                if getattr(agent, 'confirm_sync_due', False):
                    agent.confirm_sync_due = False
                    deadline = time.monotonic() + 1.5
                else:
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
        rem_deadline = max(0.5, deadline - time.monotonic())
        sleep_sec = min(max(1.0, 5.0 - (time.monotonic() - now)), rem_deadline)
        if agent.wake_event.wait(timeout=sleep_sec):
            agent.wake_event.clear()
            deadline = 0


if __name__ == '__main__':
    main()

