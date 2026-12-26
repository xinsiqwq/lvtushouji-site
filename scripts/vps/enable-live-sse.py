#!/usr/bin/env python3
"""Safely inject /_lvt_live SSE reverse-proxy block into Nginx with isolated test and rollback."""

import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

ROOT = Path('/etc/nginx')
SITE = Path('sites-available/lvtushouji')
ANCHOR = 'include /etc/nginx/snippets/lvt-guard.conf;'

LIVE_SSE_BLOCK = """    # BEGIN LVT_LIVE_SSE
    location = /_lvt_live {
        access_log off;
        limit_req zone=api_req burst=10 nodelay;
        set $lvt_live_gate "${request_method}:${http_authorization}";
        if ($lvt_live_gate !~ "^(OPTIONS:|GET:Bearer v1\\.)") { return 444; }
        proxy_pass http://127.0.0.1:18088/stream;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Lvt-Via-Nginx "1";
        proxy_buffering off;
        proxy_cache off;
        gzip off;
        brotli off;
        proxy_read_timeout 320s;
        proxy_send_timeout 320s;
    }
    location = /_lvt_live_device {
        access_log off;
        limit_req zone=api_req burst=8 nodelay;
        set $lvt_dev_gate "${request_method}:${http_authorization}";
        if ($lvt_dev_gate !~ "^(OPTIONS:|GET:Bearer dev1\\.|POST:Bearer sync1\\.)") { return 444; }
        proxy_pass http://127.0.0.1:18088/device;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Lvt-Via-Nginx "1";
        proxy_buffering off;
        proxy_cache off;
        gzip off;
        brotli off;
        proxy_read_timeout 20s;
        proxy_send_timeout 20s;
    }
    # END LVT_LIVE_SSE"""

_ANCHOR_RE = re.compile(r'^([ \t]*include /etc/nginx/snippets/lvt-guard\.conf;[ \t]*)(?:\r?\n|$)', re.MULTILINE)
_BLOCK_RE = re.compile(
    r'^[ \t]*# BEGIN LVT_LIVE_SSE\r?\n.*?^[ \t]*# END LVT_LIVE_SSE[ \t]*$',
    re.MULTILINE | re.DOTALL,
)


def render_site_with_live_sse(text, update=False):
    """Idempotently inject (or update) the /_lvt_live SSE block in sites-available/lvtushouji."""
    eol = '\r\n' if '\r\n' in text else '\n'
    block = LIVE_SSE_BLOCK.replace('\n', eol)

    if 'location = /_lvt_live' in text:
        if not update:
            return text
        matches = list(_BLOCK_RE.finditer(text))
        if len(matches) != 1:
            raise RuntimeError('Existing /_lvt_live block is missing LVT_LIVE_SSE markers')
        m = matches[0]
        return text[:m.start()] + block + text[m.end():]

    matches = list(_ANCHOR_RE.finditer(text))
    if len(matches) != 1:
        raise RuntimeError('Unexpected site layout: expected exactly one lvt-guard.conf include')
    m = matches[0]
    end_pos = m.end()
    prefix = text[:end_pos]
    if not prefix.endswith(('\n', '\r\n')):
        prefix += eol
    return prefix + block + eol + text[end_pos:]


def _check(*args):
    subprocess.run(args, check=True)


def _verify_live_endpoints(timeout_sec=6.0, poll_sec=0.4):
    # systemctl reload nginx is asynchronous: give the master a moment to spawn new workers
    # and poll until the reloaded worker drops unauthenticated /_lvt_live and /_lvt_live_device.
    time.sleep(0.5)
    deadline = time.monotonic() + timeout_sec
    last_code = ''
    while True:
        probe_live = subprocess.run(
            [
                'curl', '-sS', '--max-time', '8',
                '--resolve', 'cn.lvtushouji.xyz:443:127.0.0.1',
                '-o', '/dev/null', '-w', '%{http_code}',
                'https://cn.lvtushouji.xyz/_lvt_live',
            ],
            capture_output=True,
            text=True,
        )
        live_code = (probe_live.stdout or '').strip()
        live_dropped = probe_live.returncode != 0 or live_code in ('403', '444', '000')
        probe_dev = subprocess.run(
            [
                'curl', '-sS', '--max-time', '8',
                '--resolve', 'cn.lvtushouji.xyz:443:127.0.0.1',
                '-o', '/dev/null', '-w', '%{http_code}',
                'https://cn.lvtushouji.xyz/_lvt_live_device?id=default',
            ],
            capture_output=True,
            text=True,
        )
        dev_code = (probe_dev.stdout or '').strip()
        dev_dropped = probe_dev.returncode != 0 or dev_code in ('403', '444', '000')
        if live_dropped and dev_dropped:
            break
        last_code = f'live={live_code},device={dev_code}'
        if time.monotonic() >= deadline:
            raise RuntimeError(f'Unauthenticated /_lvt_live endpoints returned unexpected HTTP {last_code}')
        time.sleep(poll_sec)
    _check(
        'curl', '-fsS', '--retry', '3', '--retry-connrefused', '--max-time', '12',
        '--resolve', 'cn.lvtushouji.xyz:443:127.0.0.1',
        '-o', '/dev/null', 'https://cn.lvtushouji.xyz/api/projects',
    )


def apply_live_sse(backup=None, update=False):
    current = (ROOT / SITE).read_text(encoding='utf-8')
    rendered = render_site_with_live_sse(current, update=update)
    if rendered == current:
        print('No changes needed: /_lvt_live already configured.')
        return False

    with tempfile.TemporaryDirectory(prefix='lvt-live-nginx-') as tmp:
        stage = Path(tmp) / 'nginx'
        shutil.copytree(ROOT, stage, symlinks=True)
        (stage / SITE).write_text(rendered, encoding='utf-8')
        shutil.copymode(ROOT / SITE, stage / SITE)

        test = Path(tmp) / 'test'
        shutil.copytree(stage, test, symlinks=True)
        enabled = test / 'sites-enabled/lvtushouji'
        if not enabled.is_symlink():
            raise RuntimeError('Expected a site symlink at sites-enabled/lvtushouji')
        enabled.unlink()
        enabled.symlink_to(test / SITE)
        for rel in (SITE, Path('nginx.conf')):
            path = test / rel
            path.write_text(path.read_text(encoding='utf-8').replace('/etc/nginx/', str(test) + '/'),
                            encoding='utf-8')
        _check('nginx', '-t', '-c', str(test / 'nginx.conf'))
        if backup is None:
            print('Dry-run ok: isolated nginx -t passed.')
            return True

        backup.mkdir(mode=0o700)
        shutil.copy2(ROOT / SITE, backup / SITE.name)
        try:
            shutil.copy2(stage / SITE, ROOT / SITE)
            _check('nginx', '-t')
            _check('systemctl', 'reload', 'nginx')
            _verify_live_endpoints()
        except BaseException:
            shutil.copy2(backup / SITE.name, ROOT / SITE)
            _check('nginx', '-t')
            _check('systemctl', 'reload', 'nginx')
            raise
    print('Applied /_lvt_live and verified Nginx cleanly.')
    return True


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description='Enable or update /_lvt_live SSE proxy in Nginx.')
    parser.add_argument('--dry-run', action='store_true',
                        help='Validate rendered config in an isolated temp copy without touching /etc/nginx.')
    parser.add_argument('--apply-with-backup', type=Path,
                        help='Back up sites-available/lvtushouji into this new directory, apply, reload, and verify.')
    parser.add_argument('--update', action='store_true',
                        help='Replace an existing LVT_LIVE_SSE managed block in place.')
    args = parser.parse_args()
    if args.dry_run and args.apply_with_backup is not None:
        parser.error('Use either --dry-run or --apply-with-backup, not both.')
    backup = None if args.dry_run else args.apply_with_backup
    apply_live_sse(backup=backup, update=args.update)


if __name__ == '__main__':
    main()
