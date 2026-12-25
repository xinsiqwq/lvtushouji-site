"""Apply once on Debian after installing libnginx-mod-http-brotli-filter. Keep backup private."""
from pathlib import Path
import os, shutil, subprocess, sys, time

site = Path('/etc/nginx/sites-available/lvtushouji')
maps = Path('/etc/nginx/conf.d/05-lvt-cache.conf')
backup = Path('/root/net74/site.before')
rules = r'''
map "$request_method:$args:$http_authorization:$http_range:$http_upgrade" $lvt_dynamic {
    default 1;
    ~^(GET|HEAD)::::$ 0;
}
map $http_cookie $lvt_login {
    default 0;
    ~*travel_(user_session|session|setup)= 1;
}
map $upstream_http_cache_control $lvt_private {
    default 1;
    ~*(private|no-store|no-cache) 1;
    ~*public 0;
}
map "$uri:$upstream_http_x_lvt_public:$upstream_http_content_type" $lvt_deny {
    default 1;
    ~^/api/(home|projects):1:application/json 0;
    ~^/(sandstorm/|projects|arcade)?::text/html 0;
}
map "$upstream_http_content_encoding:$upstream_http_content_type" $lvt_invalid_asset {
    default 1;
    ~*^:text/html 1;
    ~^:.+ 0;
}
map $upstream_cache_status $lvt_timing {
    HIT "mirror;desc=HIT";
    default $upstream_http_server_timing;
}
'''
short = r'''
    location ~ ^/(api/(home|projects)|sandstorm/|projects|arcade)?$ {
        include /etc/nginx/snippets/lvt-proxy.conf;
        include /etc/nginx/snippets/lvt-api-limit.conf;
        proxy_set_header Connection "";
        proxy_set_header Accept-Encoding identity;
        proxy_pass https://lvtushouji_origin;
        proxy_cache lvtushouji_cache;
        proxy_cache_key "public3:$host:$uri";
        proxy_cache_lock on;
        proxy_cache_lock_timeout 5s;
        proxy_cache_bypass $lvt_dynamic $lvt_login;
        proxy_no_cache $lvt_dynamic $lvt_login $lvt_private $lvt_deny $upstream_http_set_cookie $upstream_http_content_encoding;
        proxy_ignore_headers Cache-Control Expires;
        proxy_cache_valid 200 20s;
        proxy_hide_header X-Lvt-Public;
        proxy_hide_header Server-Timing;
        add_header Server-Timing $lvt_timing always;
        add_header X-VPS-Cache $upstream_cache_status always;
    }
'''
def run(*args):
    subprocess.run(args, check=True)

def reload():
    run('nginx','-t')
    run('systemctl','reload','nginx')

def restore():
    shutil.copy2(backup,site)
    maps.unlink(missing_ok=True)
    reload()

def apply():
    os.umask(0o077)
    if backup.exists() or maps.exists():
        raise RuntimeError('Check existing release before applying')
    cfg = site.read_text()
    key = 'proxy_cache_key "v2:$host:$request_uri";'
    if cfg.count(key)!=2 or cfg.count('gzip_types text/plain')!=1:
        raise RuntimeError('Unexpected layout')
    cfg = cfg.replace(key,'''proxy_cache_key "v3:$host:$request_uri";
        proxy_set_header Accept-Encoding identity;
        proxy_no_cache $lvt_invalid_asset;''')
    cfg = cfg.replace('gzip_types text/plain','''keepalive_timeout 90s;
    keepalive_requests 1500;
    gzip_proxied any;
    gzip_comp_level 4;
    brotli on;
    brotli_comp_level 5;
    brotli_min_length 1024;
    brotli_types text/plain text/javascript text/css application/javascript application/json image/svg+xml application/wasm;
    gzip_types text/javascript text/plain''')
    cfg = cfg.replace('bundle-|assets/|lib/', 'bundle-|assets/|lib/|css/|js/')
    cfg = cfg.replace('    location ~* ^/(assets',short+'\n    location ~* ^/(assets')
    shutil.copy2(site,backup)
    backup.chmod(0o600)
    try:
        maps.write_text(rules)
        site.write_text(cfg)
        reload()
        time.sleep(1)
        for url in ['/', '/api/home','/api/projects','/api/library','/sw.js']:
            run('curl','--resolve','cn.lvtushouji.xyz:443:127.0.0.1','-fsS','--max-time','15','-o','/dev/null','https://cn.lvtushouji.xyz'+url)
    except BaseException:
        restore()
        raise

if __name__=='__main__':
    {'apply':apply, 'restore':restore}[sys.argv[1]]()
