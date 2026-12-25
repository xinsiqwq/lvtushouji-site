"""Run via unshare -n on Debian. Never use the production network namespace."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import time

if os.stat('/proc/self/ns/net').st_ino == os.stat('/proc/1/ns/net').st_ino:
    raise RuntimeError('Requires unshare -n')

agent = runpy.run_path(str(Path(__file__).with_name('lvt-agent.py')))
run = agent['run']
run('ip', 'link', 'set', 'lo', 'up')
guard = agent['guard']
guard(agent['rules_for']({
    'edge': {'extraBlockedIps': [], 'syncSiteBlocklist': False},
    'proxy': {'maxConnPerIp': 10, 'allowedCidrs': ['192.0.2.1']},
}, ['198.51.100.33'], ['127.0.0.0/8']))
assert 'DROP' in run('iptables', '-S', 'LVT_GUARD')
guard([])
assert 'DROP' not in run('iptables', '-S', 'LVT_GUARD')
print('Firewall add/remove ok')


def get(path, port=8082):
    return subprocess.run(['curl', '--noproxy', '*', '-s', '-m', '2', '-w', '%{http_code}',
                           '-o', '/dev/null', f'http://127.0.0.1:{port}{path}'],
                          text=True, capture_output=True).stdout


with tempfile.TemporaryDirectory() as directory:
    d = Path(directory)
    d.chmod(0o711)
    (d / 'sample').write_text('test\n' * 1024)
    (d / 'sample').chmod(0o644)
    files = agent['nginx_files'](dict(agent['BASE'], apiRatePerSec=1, apiBurst=0), [])
    parts = {p.name: body for p, body in files.items()}
    (d / 'nginx.conf').write_text(f"""
daemon off;
pid {d}/nginx.pid;
error_log {d}/error.log;
events {{}}
http {{
    access_log off;
    {parts['03-lvt-dynamic.conf']}
    server {{
        listen 127.0.0.1:8082;
        root {d};
        {parts['lvt-guard.conf']}
        location = /sample {{ {parts['lvt-api-limit.conf']} }}
        location / {{ return 200 'ok'; }}
    }}
}}
""")
    config = agent['xray_config'](json.dumps({
        'inbounds': [{'tag': 'vless-reality-8443', 'listen': '127.0.0.1', 'port': 8443,
                      'protocol': 'dokodemo-door', 'settings': {'address': '127.0.0.1', 'port': 8082}}],
        'outbounds': [{'protocol': 'freedom', 'tag': 'direct'}, {'protocol': 'blackhole', 'tag': 'block'}],
    }), True)
    (d / 'test.json').write_text(config)
    processes = []

    def start(*args):
        proc = subprocess.Popen(args, cwd=d, stdout=subprocess.DEVNULL)
        processes.append(proc)
        time.sleep(.35)
        assert proc.poll() is None
        return proc

    try:
        start('nginx', '-p', directory, '-c', str(d / 'nginx.conf'))
        assert get('/stellarium/vendor/a.js') == '200'
        assert get('/sample') == '200'
        assert get('/sample') == '429'
        print('Nginx limit and vendor path ok')
        for _ in range(2):
            proxy = start('xray', 'run', '-config', str(d / 'test.json'))
            assert get('/', 8443) == '200'
            time.sleep(1.2)
            stats = json.loads(run('xray', 'api', 'statsquery', '--server=127.0.0.1:10085'))
            traffic = [int(s.get('value', 0)) for s in stats['stat']
                       if s['name'].startswith('inbound>>>vless-reality-8443>>>traffic>>>')]
            assert len(traffic) == 2 and min(traffic) > 0, traffic
            print('Xray counters', traffic)
            proxy.terminate()
            proxy.wait(timeout=3)
            assert get('/', 8443) == '000' and get('/') == '200'
        print('Proxy stop/start independent of website ok')
    finally:
        for proc in processes:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=4)
