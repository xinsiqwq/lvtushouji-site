"""Upgrade the existing lvtushouji site. Test an isolated copy before reload."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path('/etc/nginx')
SITE = Path('sites-available/lvtushouji')
COMMON = Path('conf.d/00-lvtushouji-common.conf')
PROXY = Path('snippets/lvt-proxy.conf')
LOG = 'access_log /var/log/nginx/lvt-access.log lvt;'

MONITOR = r'''
map $uri $lvt_group {
    default page;
    ~*^/(?:\.env(?:$|[./])|\.git/|wp-login\.php|wp-admin/|phpmyadmin/)|\.php$ scan;
    ~^/api/(?:gdrive/tickets/|vault/download/|gdrive/accel-speed) download;
    ~^/api/atlas/tiles/ tile;
    ~^/api/ api;
    ~^/(?:assets|fonts|atlas|cosmos|demo|stellarium|sandstorm)/ static;
}
log_format lvt '$remote_addr\t$status\t$lvt_group\t$upstream_cache_status\t$body_bytes_sent';
server {
    listen 127.0.0.1:8081;
    access_log off;
    location = /status { stub_status; }
    location / { return 404; }
}
server {
    listen 80 default_server;
    listen 443 ssl http2 default_server;
    ssl_reject_handshake on;
    access_log /var/log/nginx/lvt-access.log lvt;
    return 444;
}
'''


def render(root):
    common = (root / COMMON).read_text()
    if 'log_format lvt ' in common:
        raise RuntimeError('Site already migrated')
    common = ''.join(line for line in common.splitlines(True)
                     if not line.startswith(('limit_conn_zone ', 'limit_req_zone ')))
    (root / COMMON).write_text(common + MONITOR)
    site = (root / SITE).read_text()
    for old, new in [
        ('limit_req zone=api_req burst=40 nodelay;', 'include /etc/nginx/snippets/lvt-api-limit.conf;'),
        ('limit_conn dl_conn 8;', 'include /etc/nginx/snippets/lvt-dl-limit.conf;'),
        ('client_max_body_size 128m;', '''client_max_body_size 128m;
    limit_req_status 429;
    limit_conn_status 429;
    include /etc/nginx/snippets/lvt-guard.conf;'''),
    ]:
        if site.count(old) != 1:
            raise RuntimeError('Unexpected site layout')
        site = site.replace(old, new)
    name = 'server_name cn.lvtushouji.xyz dl.lvtushouji.xyz;'
    if site.count(name) != 2:
        raise RuntimeError('Unexpected hosts')
    site = site.replace(name, name + '\n    ' + LOG + r'''
    if ($http_host !~* "^(cn|dl)\.lvtushouji\.xyz(:80|:443)?$") { return 444; }''')
    # Do not reuse pre-migration cached font stylesheets or SPA fallbacks.
    site = site.replace('"$scheme$request_uri"', '"v2:$host:$request_uri"')
    (root / SITE).write_text(site)
    with (root / PROXY).open('a') as file:
        file.write('''
proxy_ssl_verify on;
proxy_ssl_verify_depth 4;
proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;
''')


def check(*args):
    subprocess.run(args, check=True)


def update(backup):
    with tempfile.TemporaryDirectory(prefix='lvt-nginx-') as tmp:
        stage = Path(tmp) / 'nginx'
        shutil.copytree(ROOT, stage, symlinks=True)
        render(stage)
        for rel in (SITE, COMMON, PROXY):
            (stage / rel).chmod(0o600)
        test = Path(tmp) / 'test'
        shutil.copytree(stage, test, symlinks=True)
        enabled = test / 'sites-enabled/lvtushouji'
        if not enabled.is_symlink():
            raise RuntimeError('Expected a site symlink')
        enabled.unlink()
        enabled.symlink_to(test / SITE)
        for rel in (SITE, Path('nginx.conf')):
            path = test / rel
            path.write_text(path.read_text().replace('/etc/nginx/', str(test) + '/'))
        check('nginx', '-t', '-c', str(test / 'nginx.conf'))
        if backup is None:
            return
        backup.mkdir(mode=0o700)
        for rel in (SITE, COMMON, PROXY):
            shutil.copy2(ROOT / rel, backup / rel.name)
        try:
            for rel in (SITE, COMMON, PROXY):
                shutil.copy2(stage / rel, ROOT / rel)
            check('nginx', '-t')
            check('systemctl', 'reload', 'nginx')
            check('curl', '-fsS', '--retry', '4', '--retry-connrefused', '--max-time', '5',
                  'http://127.0.0.1:8081/status')
            check('curl', '-fsS', '--max-time', '12', '--resolve', 'cn.lvtushouji.xyz:443:127.0.0.1',
                  '-o', '/dev/null', 'https://cn.lvtushouji.xyz/api/projects')
        except BaseException:
            for rel in (SITE, COMMON, PROXY):
                shutil.copy2(backup / rel.name, ROOT / rel)
            (ROOT / 'conf.d/03-lvt-dynamic.conf').rename(backup / '03-lvt-dynamic.conf')
            check('nginx', '-t')
            check('systemctl', 'reload', 'nginx')
            raise


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply-with-backup', type=Path)
    update(parser.parse_args().apply_with_backup)
