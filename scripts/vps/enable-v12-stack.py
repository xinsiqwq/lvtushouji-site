#!/usr/bin/env python3
"""Idempotent VPS v1.2 multi-protocol stack upgrade with isolated tests, backup & auto-rollback."""

import argparse
import base64
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
import uuid

NGINX_ROOT = Path('/etc/nginx')
NGINX_SITE = Path('sites-available/lvtushouji')
NGINX_COMMON = Path('conf.d/00-lvtushouji-common.conf')
XRAY_CFG = Path('/usr/local/etc/xray/config.json')
SYSCTL_FILE = Path('/etc/sysctl.d/99-lvt-lowlat.conf')
HYSTERIA_BIN = Path('/usr/local/bin/hysteria')
HYSTERIA_DIR = Path('/etc/hysteria')
HYSTERIA_CFG = HYSTERIA_DIR / 'config.yaml'
HYSTERIA_SERVICE = Path('/etc/systemd/system/hysteria-server.service')
AGENT_SERVICE = Path('/etc/systemd/system/lvt-agent.service')
DEVICES_DIR = Path('/var/lib/lvt-agent/devices')
DEVICES_SYMLINK = Path('/root/xray-devices')

DOMAIN = 'cn.lvtushouji.xyz'
HYSTERIA_PORT = 8443
HYSTERIA_RELEASE_URL = 'https://github.com/apernet/hysteria/releases/latest/download/hysteria-linux-amd64'
CERT_FULLCHAIN = f'/etc/letsencrypt/live/{DOMAIN}/fullchain.pem'
CERT_PRIVKEY = f'/etc/letsencrypt/live/{DOMAIN}/privkey.pem'

SYSCTL_CONTENT = (
    '# LVT v1.2 low-latency TCP pacing & dead-peer detection\n'
    'net.ipv4.tcp_notsent_lowat = 131072\n'
    'net.ipv4.tcp_keepalive_time = 20\n'
    'net.ipv4.tcp_keepalive_intvl = 5\n'
    'net.ipv4.tcp_keepalive_probes = 3\n'
    'net.ipv4.tcp_retries2 = 8\n'
    'net.netfilter.nf_conntrack_udp_timeout_stream = 45\n'
)

HYSTERIA_SERVICE_CONTENT = """[Unit]
Description=Hysteria2 Server (LVT Edge)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/hysteria server -c /etc/hysteria/config.yaml
Restart=on-failure
RestartSec=5
MemoryMax=64M
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=full
ReadOnlyPaths=/etc/hysteria /etc/letsencrypt

[Install]
WantedBy=multi-user.target
"""

_XHTTP_BLOCK_RE = re.compile(
    r'^[ \t]*# BEGIN LVT_XHTTP\r?\n.*?^[ \t]*# END LVT_XHTTP[ \t]*$',
    re.MULTILINE | re.DOTALL,
)
_PROXY_MAP_RE = re.compile(
    r'^[ \t]*# BEGIN LVT_PROXY_MAP\r?\n.*?^[ \t]*# END LVT_PROXY_MAP[ \t]*$',
    re.MULTILINE | re.DOTALL,
)


def _check(*args, timeout=30):
    return subprocess.run(args, check=True, timeout=timeout)


def _run(*args, timeout=15):
    proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout,
                          encoding='utf-8', errors='replace')
    if proc.returncode:
        raise RuntimeError(f'{args[0]} exited {proc.returncode}')
    return proc.stdout.strip()


def _atomic_write(path, content, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode='w', encoding='utf-8', newline='\n') as tmp:
        tmp_path = Path(tmp.name)
        try:
            tmp.write(content)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.close()
            if path.exists() and hasattr(os, 'chown'):
                st = path.stat()
                os.chown(tmp_path, st.st_uid, st.st_gid)
            os.chmod(tmp_path, mode)
            os.replace(tmp_path, path)
        finally:
            tmp_path.unlink(missing_ok=True)


def x25519_public_key_b64url(private_key_b64):
    """Derive RFC 7748 unpadded base64url X25519 public key strictly in-memory."""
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


def _validate_path(path_str, label):
    if not isinstance(path_str, str) or not re.fullmatch(r'/[A-Za-z0-9._/-]{2,120}', path_str):
        raise ValueError(f'Invalid {label}')
    return path_str


def render_xray_v12(
    raw_json,
    xhttp_path,
    default_xhttp_uuid=None,
    reality_dest=None,
    reality_sni=None,
):
    """Idempotently upgrade Xray config with VLESS-XHTTP, DNS/IPv4, Reality tuning & user stats."""
    _validate_path(xhttp_path, 'xhttp_path')
    obj = json.loads(raw_json)
    inbounds = obj.setdefault('inbounds', [])

    reality_uuid = ''
    has_xhttp = False
    for ib in inbounds:
        if not isinstance(ib, dict):
            continue
        tag = ib.get('tag')
        clients = ib.get('settings', {}).get('clients')
        if tag in ('trojan-ws-443', 'vless-xhttp-443', 'vless-reality-8443') and isinstance(clients, list):
            for c in clients:
                if isinstance(c, dict) and not c.get('email'):
                    c['email'] = 'default'
        if tag == 'vless-reality-8443':
            if isinstance(clients, list):
                for c in clients:
                    if isinstance(c, dict) and c.get('email') == 'default' and c.get('id'):
                        reality_uuid = c['id']
                        break
            ss = ib.setdefault('streamSettings', {})
            rs = ss.setdefault('realitySettings', {})
            existing_dest = rs.get('dest') or rs.get('target') or ''
            existing_snis = rs.get('serverNames') or []
            rs.pop('target', None)
            if reality_dest:
                rs['dest'] = reality_dest
            elif existing_dest:
                rs['dest'] = existing_dest
            else:
                rs['dest'] = 'www.microsoft.com:443'
            if reality_sni:
                rs['serverNames'] = [reality_sni]
            elif existing_snis:
                rs['serverNames'] = list(existing_snis)
            else:
                rs['serverNames'] = ['www.microsoft.com']
            rs['maxTimeDiff'] = 60000
            sockopt = ss.setdefault('sockopt', {})
            sockopt['tcpKeepAliveIdle'] = 15
            sockopt['tcpKeepAliveInterval'] = 5
        elif tag == 'vless-xhttp-443':
            has_xhttp = True

    if not has_xhttp:
        resolved_uuid = default_xhttp_uuid or reality_uuid or str(uuid.uuid4())
        xhttp_inbound = {
            'tag': 'vless-xhttp-443',
            'listen': '127.0.0.1',
            'port': 18090,
            'protocol': 'vless',
            'settings': {
                'clients': [{'id': resolved_uuid, 'email': 'default'}],
                'decryption': 'none',
            },
            'streamSettings': {
                'network': 'xhttp',
                'xhttpSettings': {
                    'path': xhttp_path,
                    'mode': 'auto',
                },
            },
            'sniffing': {
                'enabled': True,
                'destOverride': ['http', 'tls', 'quic'],
                'routeOnly': True,
            },
        }
        # Insert right after trojan-ws-443 if present, else append
        insert_idx = len(inbounds)
        for idx, ib in enumerate(inbounds):
            if isinstance(ib, dict) and ib.get('tag') == 'trojan-ws-443':
                insert_idx = idx + 1
                break
        inbounds.insert(insert_idx, xhttp_inbound)

    obj['dns'] = {'servers': ['1.1.1.1', '8.8.8.8'], 'queryStrategy': 'UseIPv4'}

    outbounds = obj.setdefault('outbounds', [])
    for ob in outbounds:
        if isinstance(ob, dict) and (ob.get('tag') == 'direct' or ob.get('protocol') == 'freedom'):
            ob.setdefault('settings', {})['domainStrategy'] = 'UseIPv4'
            break

    obj.setdefault('stats', {})
    obj.setdefault('api', {'tag': 'api', 'services': ['StatsService']})
    policy = obj.setdefault('policy', {})
    policy.setdefault('system', {}).update(statsInboundUplink=True, statsInboundDownlink=True)
    policy.setdefault('levels', {}).setdefault('0', {}).update(statsUserUplink=True, statsUserDownlink=True)

    if obj == json.loads(raw_json):
        return raw_json
    return json.dumps(obj, indent=2) + '\n'


def _find_location_block(site_text, predicate):
    """Find (start_idx, end_idx, path) of the first nginx location block matching predicate(block_text)."""
    loc_re = re.compile(r'^[ \t]*location\s+(?:=\s+|\^~\s+|~\*?\s+)?([^\s{]+)\s*\{', re.MULTILINE)
    for m in loc_re.finditer(site_text):
        brace_pos = site_text.find('{', m.start())
        depth = 0
        pos = brace_pos
        while pos < len(site_text):
            ch = site_text[pos]
            if ch == '{':
                depth += 1
            elif ch == '}':
                depth -= 1
                if depth == 0:
                    end_pos = pos + 1
                    block = site_text[m.start():end_pos]
                    if predicate(m.group(1), block):
                        return m.start(), end_pos, m.group(1)
                    break
            pos += 1
    return None


def extract_ws_path(site_text):
    """Extract existing WS proxy location path strictly in-memory (never logged)."""
    found = _find_location_block(site_text, lambda path, blk: '127.0.0.1:18089' in blk)
    if found:
        return found[2]
    found = _find_location_block(site_text, lambda path, blk: path.startswith('/ws/'))
    if found:
        return found[2]
    raise RuntimeError('Could not locate existing WS proxy block in Nginx site config')


def extract_existing_xhttp_path(site_text, xray_raw=''):
    found = _find_location_block(site_text, lambda path, blk: '127.0.0.1:18090' in blk)
    if found:
        return found[2]
    if xray_raw:
        try:
            obj = json.loads(xray_raw)
            for ib in obj.get('inbounds', []):
                if isinstance(ib, dict) and ib.get('tag') == 'vless-xhttp-443':
                    xp = (ib.get('streamSettings') or {}).get('xhttpSettings', {}).get('path', '')
                    if xp:
                        return xp
        except Exception:
            pass
    return ''


def render_common_v12(common_text, ws_path, xhttp_path):
    """Inject WS/XHTTP proxy mapping into map $uri $lvt_group and upgrade log_format lvt to 6 columns."""
    _validate_path(ws_path, 'ws_path')
    _validate_path(xhttp_path, 'xhttp_path')
    eol = '\r\n' if '\r\n' in common_text else '\n'
    text = common_text

    # 1. Inject proxy group mappings in map $uri $lvt_group
    # Note: Nginx `map` exact string match is `<literal> <value>;` (NO `=` prefix!).
    map_block_re = re.compile(r'(map\s+\$uri\s+\$lvt_group\s*\{)(.*?)(\})', re.DOTALL)
    m_map = map_block_re.search(text)
    if not m_map:
        raise RuntimeError('Missing map $uri $lvt_group block in 00-lvtushouji-common.conf')
    body = m_map.group(2)
    xhttp_pat = re.escape(xhttp_path)
    ws_entry = f'    {ws_path} proxy;'
    xhttp_entry = f'    ~^{xhttp_pat} xhttp;'
    managed_lines = (
        f'    # BEGIN LVT_PROXY_MAP{eol}'
        f'{ws_entry}{eol}'
        f'{xhttp_entry}{eol}'
        f'    # END LVT_PROXY_MAP'
    )
    if _PROXY_MAP_RE.search(body):
        new_body = _PROXY_MAP_RE.sub(lambda _: managed_lines, body, count=1)
    else:
        legacy_xhttp_re = re.compile(rf'^([ \t]*)~\^{re.escape(xhttp_pat)}[ \t]+proxy;([ \t]*)$', re.MULTILINE)
        upgraded_body = legacy_xhttp_re.sub(lambda m: f'{m.group(1)}~^{xhttp_pat} xhttp;{m.group(2)}', body)
        missing = []
        if f'{ws_path} proxy;' not in upgraded_body:
            missing.append(ws_entry)
        if f'~^{xhttp_pat} xhttp;' not in upgraded_body:
            missing.append(xhttp_entry)
        if missing:
            snippet = eol.join(['    # BEGIN LVT_PROXY_MAP'] + missing + ['    # END LVT_PROXY_MAP'])
            m_def = re.search(r'^([ \t]*default\s+page;[ \t]*(?:\r?\n)?)', upgraded_body, re.MULTILINE)
            if m_def:
                pos = m_def.end()
                prefix = upgraded_body[:pos]
                if not prefix.endswith(('\n', '\r\n')):
                    prefix += eol
                new_body = prefix + snippet + eol + upgraded_body[pos:]
            else:
                new_body = upgraded_body.rstrip() + eol + snippet + eol
        else:
            new_body = upgraded_body
    text = text[:m_map.start(2)] + new_body + text[m_map.end(2):]

    # 2. Upgrade log_format lvt to append \t$upstream_response_time
    log_re = re.compile(r"(log_format\s+lvt\s+')([^']+)(';)")
    m_log = log_re.search(text)
    if not m_log:
        raise RuntimeError('Missing log_format lvt in 00-lvtushouji-common.conf')
    fmt = m_log.group(2)
    if '$upstream_response_time' not in fmt:
        new_fmt = fmt + r'\t$upstream_response_time'
        text = text[:m_log.start(2)] + new_fmt + text[m_log.end(2):]

    return text


def render_site_v12(site_text, xhttp_path):
    """Idempotently enable TCP keepalive on :443 and inject # BEGIN LVT_XHTTP .. # END LVT_XHTTP."""
    _validate_path(xhttp_path, 'xhttp_path')
    eol = '\r\n' if '\r\n' in site_text else '\n'
    site_text = re.sub(
        r'^([ \t]*listen[ \t]+(?:\[::\]:)?443[ \t]+ssl[ \t]+http2)(?![^;\n]*so_keepalive)([ \t]*;)',
        r'\1 so_keepalive=15s:5s:3\2',
        site_text,
        flags=re.MULTILINE,
    )
    xhttp_block = (
        f'    # BEGIN LVT_XHTTP\n'
        f'    location ^~ {xhttp_path} {{\n'
        f'        include /etc/nginx/snippets/lvt-ws-limit.conf;\n'
        f'        proxy_pass http://127.0.0.1:18090;\n'
        f'        proxy_http_version 1.1;\n'
        f'        proxy_set_header Host $host;\n'
        f'        proxy_set_header X-Forwarded-For $remote_addr;\n'
        f'        proxy_set_header Connection "";\n'
        f'        proxy_buffering off;\n'
        f'        proxy_request_buffering off;\n'
        f'        gzip off;\n'
        f'        brotli off;\n'
        f'        proxy_read_timeout 1h;\n'
        f'        proxy_send_timeout 1h;\n'
        f'    }}\n'
        f'    # END LVT_XHTTP'
    ).replace('\n', eol)

    matches = list(_XHTTP_BLOCK_RE.finditer(site_text))
    if matches:
        if len(matches) != 1:
            raise RuntimeError('Multiple LVT_XHTTP blocks found in Nginx site config')
        m = matches[0]
        return site_text[:m.start()] + xhttp_block + site_text[m.end():]

    ws_loc = _find_location_block(site_text, lambda path, blk: '127.0.0.1:18089' in blk)
    if ws_loc is None:
        ws_loc = _find_location_block(site_text, lambda path, blk: path.startswith('/ws/'))
    if ws_loc is None:
        raise RuntimeError('Could not locate existing WS proxy location block for XHTTP anchor')

    _, end_pos, _ = ws_loc
    # Advance past trailing horizontal whitespace and single newline
    rest = site_text[end_pos:]
    nl_match = re.match(r'[ \t]*\r?\n', rest)
    insert_at = end_pos + (nl_match.end() if nl_match else 0)
    prefix = site_text[:insert_at]
    if not prefix.endswith(('\n', '\r\n')):
        prefix += eol
    return prefix + eol + xhttp_block + eol + site_text[insert_at:]


def render_hysteria_config(default_password, stats_secret, port=HYSTERIA_PORT, domain=DOMAIN):
    """Render clean, deterministic /etc/hysteria/config.yaml."""
    return (
        f'listen: :{int(port)}\n\n'
        f'tls:\n'
        f'  cert: /etc/letsencrypt/live/{domain}/fullchain.pem\n'
        f'  key: /etc/letsencrypt/live/{domain}/privkey.pem\n\n'
        f'auth:\n'
        f'  type: userpass\n'
        f'  userpass:\n'
        f'    # BEGIN LVT_HY2_USERS\n'
        f'    default: {json.dumps(default_password)}\n'
        f'    # END LVT_HY2_USERS\n\n'
        f'masquerade:\n'
        f'  type: proxy\n'
        f'  proxy:\n'
        f'    url: https://{domain}\n'
        f'    rewriteHost: true\n\n'
        f'bandwidth:\n'
        f'  up: 100 mbps\n'
        f'  down: 100 mbps\n\n'
        f'quic:\n'
        f'  maxIdleTimeout: 20s\n\n'
        f'trafficStats:\n'
        f'  listen: 127.0.0.1:19999\n'
        f'  secret: {json.dumps(stats_secret)}\n'
    )


def ensure_hysteria_quic_timeout(hy2_text, timeout='20s'):
    """Idempotently ensure quic.maxIdleTimeout is set in existing Hysteria2 YAML."""
    if not hy2_text or re.search(r'^\s*maxIdleTimeout\s*:', hy2_text, re.MULTILINE):
        return hy2_text
    eol = '\r\n' if '\r\n' in hy2_text else '\n'
    if re.search(r'^quic\s*:', hy2_text, re.MULTILINE):
        return re.sub(r'^(quic\s*:[ \t]*\r?\n)', rf'\1  maxIdleTimeout: {timeout}{eol}', hy2_text, count=1, flags=re.MULTILINE)
    return hy2_text.rstrip() + f'{eol}{eol}quic:{eol}  maxIdleTimeout: {timeout}{eol}'


def render_agent_service_v12(service_text):
    """Ensure ReadWritePaths includes /etc/hysteria while strictly preserving ProtectHome=yes."""
    if 'ProtectHome=yes' not in service_text:
        raise RuntimeError('Expected ProtectHome=yes in lvt-agent.service')
    m = re.search(r'^(ReadWritePaths=)(.+)$', service_text, re.MULTILINE)
    if not m:
        raise RuntimeError('Missing ReadWritePaths in lvt-agent.service')
    paths = m.group(2).strip().split()
    if '/etc/hysteria' in paths:
        return service_text
    paths.append('/etc/hysteria')
    new_line = m.group(1) + ' '.join(paths)
    return service_text[:m.start()] + new_line + service_text[m.end():]


def _extract_hy2_default_pw(hy2_text):
    in_up = False
    for line in (hy2_text or '').splitlines():
        s = line.strip()
        if s.startswith('userpass:'):
            in_up = True
            continue
        if in_up and s.startswith('default:'):
            val = s.split(':', 1)[1].strip()
            if val.startswith('"') and val.endswith('"'):
                try:
                    return json.loads(val)
                except Exception:
                    return val[1:-1]
            return val.strip("'")
    return ''


def _render_default_uris(xray_raw, ws_path, xhttp_path, hy2_text='', domain=DOMAIN):
    obj = json.loads(xray_raw)
    trojan_pw = ''
    vless_uuid = ''
    reality_pbk = ''
    reality_sni = 'www.microsoft.com'
    reality_sid = ''
    reality_flow = 'xtls-rprx-vision'
    reality_port = 8443
    for ib in obj.get('inbounds', []):
        if not isinstance(ib, dict):
            continue
        tag = ib.get('tag')
        clients = ib.get('settings', {}).get('clients', [])
        dc = next((c for c in clients if c.get('email') in (None, '', 'default')), clients[0] if clients else None)
        if tag == 'trojan-ws-443' and isinstance(dc, dict):
            trojan_pw = dc.get('password', '')
        elif tag == 'vless-xhttp-443' and isinstance(dc, dict):
            vless_uuid = vless_uuid or dc.get('id', '')
        elif tag == 'vless-reality-8443':
            reality_port = ib.get('port', 8443)
            if isinstance(dc, dict):
                vless_uuid = dc.get('id', '') or vless_uuid
                reality_flow = dc.get('flow', '') or reality_flow
            rs = (ib.get('streamSettings') or {}).get('realitySettings') or {}
            if rs.get('privateKey'):
                reality_pbk = x25519_public_key_b64url(rs['privateKey'])
            if rs.get('serverNames'):
                reality_sni = str(rs['serverNames'][0])
            if rs.get('shortIds'):
                reality_sid = str(rs['shortIds'][0])
    hy2_pw = _extract_hy2_default_pw(hy2_text)
    q = urllib.parse.quote
    lines = [
        '# LVT Edge Proxy Device: 默认主账号 (default)',
        '# Local-only credentials (mode 0600). Keep private.',
        '',
    ]
    if trojan_pw and ws_path:
        pw_q = q(trojan_pw, safe='')
        uri = (f'trojan://{pw_q}@{domain}:443?security=tls&sni={domain}&type=ws'
               f'&host={domain}&path={q(ws_path, safe="")}#LVT-Trojan-default')
        ed_path = ws_path + ('&ed=2048' if '?' in ws_path else '?ed=2048')
        uri_ed = (f'trojan://{pw_q}@{domain}:443?security=tls&sni={domain}&type=ws'
                  f'&host={domain}&path={q(ed_path, safe="")}#LVT-Trojan-ED-default')
        lines.extend([
            '[Trojan-WS-443]',
            uri,
            '# Optional 0-RTT early-data variant (?ed=2048):',
            f'# {uri_ed}',
            '',
        ])
    if vless_uuid and xhttp_path:
        uri = (f'vless://{vless_uuid}@{domain}:443?encryption=none&security=tls&sni={domain}'
               f'&type=xhttp&host={domain}&path={q(xhttp_path, safe="")}&mode=auto#LVT-XHTTP-default')
        lines.extend(['[VLESS-XHTTP-443]', uri, ''])
    if vless_uuid and reality_pbk:
        params = [
            'encryption=none',
            f'flow={q(reality_flow, safe="")}' if reality_flow else '',
            'security=reality',
            f'sni={q(reality_sni, safe="")}',
            'fp=chrome',
            f'pbk={q(reality_pbk, safe="")}',
            f'sid={q(reality_sid, safe="")}' if reality_sid else '',
            'type=tcp',
        ]
        qs = '&'.join(p for p in params if p)
        lines.extend(['[VLESS-REALITY-8443]', f'vless://{vless_uuid}@{domain}:{reality_port}?{qs}#LVT-Reality-default', ''])
    if hy2_pw:
        auth = f'default:{q(hy2_pw, safe="")}'
        lines.extend(['[Hysteria2-UDP-8443]', f'hysteria2://{auth}@{domain}:{HYSTERIA_PORT}/?sni={domain}#LVT-Hy2-default', ''])
    return '\n'.join(lines).rstrip('\n') + '\n'


def _test_xray_json(content):
    with tempfile.NamedTemporaryFile(mode='w', suffix='.json', encoding='utf-8', newline='\n') as tmp:
        tmp.write(content)
        tmp.flush()
        _check('xray', 'run', '-test', '-config', tmp.name, timeout=15)


def _test_nginx_isolated(rendered_common, rendered_site):
    with tempfile.TemporaryDirectory(prefix='lvt-v12-nginx-') as tmp:
        stage = Path(tmp) / 'nginx'
        shutil.copytree(NGINX_ROOT, stage, symlinks=True)
        (stage / NGINX_COMMON).write_text(rendered_common, encoding='utf-8', newline='\n')
        (stage / NGINX_SITE).write_text(rendered_site, encoding='utf-8', newline='\n')
        shutil.copymode(NGINX_ROOT / NGINX_COMMON, stage / NGINX_COMMON)
        shutil.copymode(NGINX_ROOT / NGINX_SITE, stage / NGINX_SITE)

        test = Path(tmp) / 'test'
        shutil.copytree(stage, test, symlinks=True)
        enabled = test / 'sites-enabled/lvtushouji'
        if not enabled.is_symlink():
            raise RuntimeError('Expected a site symlink at sites-enabled/lvtushouji')
        enabled.unlink()
        enabled.symlink_to(test / NGINX_SITE)
        for rel in (NGINX_SITE, NGINX_COMMON, Path('nginx.conf')):
            path = test / rel
            path.write_text(path.read_text(encoding='utf-8').replace('/etc/nginx/', str(test) + '/'),
                            encoding='utf-8', newline='\n')
        _check('nginx', '-t', '-c', str(test / 'nginx.conf'), timeout=15)


def _verify_nginx_live():
    time.sleep(0.6)
    _check(
        'curl', '-fsS', '--retry', '3', '--retry-connrefused', '--max-time', '12',
        '--resolve', f'{DOMAIN}:443:127.0.0.1',
        '-o', '/dev/null', f'https://{DOMAIN}/api/projects',
        timeout=25,
    )


def _install_hysteria_binary():
    if HYSTERIA_BIN.exists():
        return False
    with tempfile.NamedTemporaryFile(dir=HYSTERIA_BIN.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        req = urllib.request.Request(HYSTERIA_RELEASE_URL, headers={'User-Agent': 'lvt-v12-installer/1.0'})
        with urllib.request.urlopen(req, timeout=60) as resp, tmp_path.open('wb') as out:
            shutil.copyfileobj(resp, out)
        head = tmp_path.read_bytes()[:4]
        if head != b'\x7fELF' or tmp_path.stat().st_size < 1_000_000:
            raise RuntimeError('Downloaded hysteria binary failed ELF validation')
        os.chmod(tmp_path, 0o755)
        os.replace(tmp_path, HYSTERIA_BIN)
        return True
    finally:
        tmp_path.unlink(missing_ok=True)


def verify_stack(with_hysteria2=True):
    """Read-only verification of all v1.2 stack components (prints zero secrets)."""
    checks = []
    lowat = _run('sysctl', '-n', 'net.ipv4.tcp_notsent_lowat')
    if lowat != '131072':
        raise RuntimeError(f'tcp_notsent_lowat={lowat}, expected 131072')
    checks.append('sysctl:tcp_notsent_lowat=131072')

    xray_obj = json.loads(XRAY_CFG.read_text(encoding='utf-8'))
    tags = [ib.get('tag') for ib in xray_obj.get('inbounds', []) if isinstance(ib, dict)]
    if 'vless-xhttp-443' not in tags:
        raise RuntimeError('Xray missing vless-xhttp-443 inbound')
    if not xray_obj.get('policy', {}).get('levels', {}).get('0', {}).get('statsUserUplink'):
        raise RuntimeError('Xray missing policy.levels.0.statsUserUplink')
    if _run('systemctl', 'is-active', 'xray') != 'active':
        raise RuntimeError('xray service is not active')
    checks.append('xray:active+xhttp+user-stats')

    common_text = (NGINX_ROOT / NGINX_COMMON).read_text(encoding='utf-8')
    site_text = (NGINX_ROOT / NGINX_SITE).read_text(encoding='utf-8')
    if '$upstream_response_time' not in common_text:
        raise RuntimeError('Nginx log_format lvt missing $upstream_response_time')
    if '# BEGIN LVT_XHTTP' not in site_text:
        raise RuntimeError('Nginx site missing LVT_XHTTP block')
    _verify_nginx_live()
    checks.append('nginx:active+6col-log+xhttp')

    if with_hysteria2:
        if not HYSTERIA_CFG.exists():
            raise RuntimeError('Missing /etc/hysteria/config.yaml')
        if _run('systemctl', 'is-active', 'hysteria-server') != 'active':
            raise RuntimeError('hysteria-server is not active')
        checks.append('hysteria2:active')

    if not (DEVICES_DIR / 'default.txt').exists():
        raise RuntimeError('Missing /var/lib/lvt-agent/devices/default.txt')
    if not DEVICES_SYMLINK.is_symlink():
        raise RuntimeError('Missing /root/xray-devices symlink')
    checks.append('devices:ready')
    print('Verify OK:', ', '.join(checks))


def apply_stack(backup=None, with_hysteria2=True, xhttp_path_arg='',
                reality_dest=None, reality_sni=None):
    xray_orig = XRAY_CFG.read_text(encoding='utf-8')
    site_orig = (NGINX_ROOT / NGINX_SITE).read_text(encoding='utf-8')
    common_orig = (NGINX_ROOT / NGINX_COMMON).read_text(encoding='utf-8')
    agent_svc_orig = AGENT_SERVICE.read_text(encoding='utf-8') if AGENT_SERVICE.exists() else ''

    ws_path = extract_ws_path(site_orig)
    xhttp_path = xhttp_path_arg or extract_existing_xhttp_path(site_orig, xray_orig) or f'/xhttp/{secrets.token_hex(12)}'

    xray_new = render_xray_v12(xray_orig, xhttp_path, reality_dest=reality_dest, reality_sni=reality_sni)
    common_new = render_common_v12(common_orig, ws_path, xhttp_path)
    site_new = render_site_v12(site_orig, xhttp_path)
    agent_svc_new = render_agent_service_v12(agent_svc_orig) if agent_svc_orig else ''

    # Pre-flight validations (isolated — zero live changes yet)
    _test_xray_json(xray_new)
    _test_nginx_isolated(common_new, site_new)

    if backup is None:
        print('Dry-run OK: xray -test & isolated nginx -t passed.')
        print(f'  sysctl: write {SYSCTL_FILE}')
        print(f'  xray: {"update" if xray_new != xray_orig else "no-op"}')
        print(f'  nginx: common={"update" if common_new != common_orig else "no-op"}, '
              f'site={"update" if site_new != site_orig else "no-op"}')
        print(f'  hysteria2: {"enabled" if with_hysteria2 else "skipped"}')
        return False

    backup.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(backup, 0o700)
    if (backup / 'xray-config.json').exists() or (backup / NGINX_SITE.name).exists():
        raise RuntimeError(f'Backup directory already contains config backups: {backup}')
    shutil.copy2(XRAY_CFG, backup / 'xray-config.json')
    shutil.copy2(NGINX_ROOT / NGINX_COMMON, backup / NGINX_COMMON.name)
    shutil.copy2(NGINX_ROOT / NGINX_SITE, backup / NGINX_SITE.name)
    if AGENT_SERVICE.exists():
        shutil.copy2(AGENT_SERVICE, backup / AGENT_SERVICE.name)
    if HYSTERIA_CFG.exists():
        shutil.copy2(HYSTERIA_CFG, backup / 'hysteria-config.yaml')

    xray_changed = False
    nginx_changed = False
    svc_changed = False
    hy2_created = False
    try:
        # 1. Kernel tcp_notsent_lowat & dead-peer TCP/UDP keepalive timeouts
        _atomic_write(SYSCTL_FILE, SYSCTL_CONTENT, 0o644)
        _check('sysctl', '--load=' + str(SYSCTL_FILE), timeout=10)

        # 2. Xray
        if xray_new != xray_orig:
            _atomic_write(XRAY_CFG, xray_new, 0o640)
            xray_changed = True
            _check('systemctl', 'restart', 'xray', timeout=20)
            time.sleep(1)
            if _run('systemctl', 'is-active', 'xray') != 'active':
                raise RuntimeError('xray failed to start after v1.2 update')

        # 3. Nginx
        if common_new != common_orig or site_new != site_orig:
            _atomic_write(NGINX_ROOT / NGINX_COMMON, common_new, 0o600)
            _atomic_write(NGINX_ROOT / NGINX_SITE, site_new, 0o600)
            nginx_changed = True
            _check('nginx', '-t', timeout=15)
            _check('systemctl', 'reload', 'nginx', timeout=15)
            _verify_nginx_live()

        # 4. Hysteria2 (optional, default on)
        hy2_text = ''
        if with_hysteria2:
            _install_hysteria_binary()
            HYSTERIA_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
            hy2_updated = False
            if HYSTERIA_CFG.exists():
                hy2_orig = HYSTERIA_CFG.read_text(encoding='utf-8')
                hy2_text = ensure_hysteria_quic_timeout(hy2_orig)
                if hy2_text != hy2_orig:
                    _atomic_write(HYSTERIA_CFG, hy2_text, 0o600)
                    hy2_updated = True
            else:
                hy2_text = render_hysteria_config(secrets.token_urlsafe(24), secrets.token_hex(16))
                _atomic_write(HYSTERIA_CFG, hy2_text, 0o600)
                hy2_created = True
            _atomic_write(HYSTERIA_SERVICE, HYSTERIA_SERVICE_CONTENT, 0o644)
            if agent_svc_orig and agent_svc_new != agent_svc_orig:
                _atomic_write(AGENT_SERVICE, agent_svc_new, 0o644)
                svc_changed = True
            _check('systemctl', 'daemon-reload', timeout=15)
            _check('ufw', 'allow', f'{HYSTERIA_PORT}/udp', 'comment', 'Hysteria2 UDP Proxy', timeout=15)
            _check('systemctl', 'enable', '--now', 'hysteria-server', timeout=20)
            if hy2_updated:
                _check('systemctl', 'restart', 'hysteria-server', timeout=20)
            time.sleep(1)
            if _run('systemctl', 'is-active', 'hysteria-server') != 'active':
                raise RuntimeError('hysteria-server failed to start')
        elif HYSTERIA_CFG.exists():
            hy2_text = HYSTERIA_CFG.read_text(encoding='utf-8')

        # 5. Devices directory + symlink + default.txt (strictly local 0600)
        DEVICES_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(DEVICES_DIR, 0o700)
        if not DEVICES_SYMLINK.exists() and not DEVICES_SYMLINK.is_symlink():
            os.symlink(str(DEVICES_DIR), str(DEVICES_SYMLINK))
        default_txt = _render_default_uris(xray_new, ws_path, xhttp_path, hy2_text=hy2_text)
        _atomic_write(DEVICES_DIR / 'default.txt', default_txt, 0o600)

        print('Applied v1.2 stack cleanly. Default URIs written to /var/lib/lvt-agent/devices/default.txt (symlinked at /root/xray-devices/default.txt).')
        return True
    except BaseException:
        if hy2_created:
            subprocess.run(['systemctl', 'disable', '--now', 'hysteria-server'], check=False)
            HYSTERIA_CFG.unlink(missing_ok=True)
            HYSTERIA_SERVICE.unlink(missing_ok=True)
        if nginx_changed:
            shutil.copy2(backup / NGINX_COMMON.name, NGINX_ROOT / NGINX_COMMON)
            shutil.copy2(backup / NGINX_SITE.name, NGINX_ROOT / NGINX_SITE)
            subprocess.run(['nginx', '-t'], check=False)
            subprocess.run(['systemctl', 'reload', 'nginx'], check=False)
        if xray_changed:
            shutil.copy2(backup / 'xray-config.json', XRAY_CFG)
            subprocess.run(['systemctl', 'restart', 'xray'], check=False)
        if svc_changed and (backup / AGENT_SERVICE.name).exists():
            shutil.copy2(backup / AGENT_SERVICE.name, AGENT_SERVICE)
            subprocess.run(['systemctl', 'daemon-reload'], check=False)
        raise


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description='Upgrade VPS to LVT v1.2 multi-protocol stack.')
    parser.add_argument('--dry-run', action='store_true',
                        help='Run isolated Xray & Nginx pre-flight checks without modifying live files.')
    parser.add_argument('--apply-with-backup', type=Path,
                        help='Back up live configs into this new directory, apply, and verify with auto-rollback.')
    parser.add_argument('--verify', action='store_true',
                        help='Verify live v1.2 stack health without making changes.')
    parser.add_argument('--with-hysteria2', action=argparse.BooleanOptionalAction, default=True,
                        help='Install and enable Hysteria2 on 8443/udp (default: enabled).')
    parser.add_argument('--xhttp-path', default='',
                        help='Optional custom VLESS-XHTTP path (auto-generated or reused if omitted).')
    parser.add_argument('--reality-dest', default=None,
                        help='Optional Reality masquerade dest host:port (preserves existing dest if omitted).')
    parser.add_argument('--reality-sni', default=None,
                        help='Optional Reality SNI serverName (preserves existing serverNames if omitted).')
    args = parser.parse_args()
    modes = sum(bool(x) for x in (args.dry_run, args.apply_with_backup is not None, args.verify))
    if modes != 1:
        parser.error('Specify exactly one of --dry-run, --apply-with-backup, or --verify.')
    if args.verify:
        verify_stack(with_hysteria2=args.with_hysteria2)
        return
    backup = None if args.dry_run else args.apply_with_backup
    apply_stack(
        backup=backup,
        with_hysteria2=args.with_hysteria2,
        xhttp_path_arg=args.xhttp_path,
        reality_dest=args.reality_dest,
        reality_sni=args.reality_sni,
    )


if __name__ == '__main__':
    main()
