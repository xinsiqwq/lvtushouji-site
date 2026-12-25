"""Preheat the public mirror after Wrangler deploy, checking assets against this build."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import hashlib, json, subprocess, sys, time

def manifest():
    dist = Path('dist/client')
    patterns = ('assets/main-*','assets/vendor-react-*','assets/vendor-ogl-*',
                'assets/vendor-icons-*','assets/StarRingCanvas-*','assets/modulepreload-*',
                'fonts/home/*.woff2','fonts/inter-*.woff2','fonts/fonts.css','demo/mountain*',
                'cosmos/planets/*.webp','sandstorm/bundle-*.js')
    assets = {'/'+file.relative_to(dist).as_posix():hashlib.sha256(file.read_bytes()).hexdigest()
              for pattern in patterns for file in dist.glob(pattern) if file.is_file()}
    assert any(p.startswith('/assets/main-') for p in assets)
    return assets

def fetch(item):
    path, expected = item
    host = 'cn.lvtushouji.xyz'
    data = subprocess.check_output(['curl','-fsS','--max-time','20','--retry','1',
        *(['--resolve',host+':443:127.0.0.1'] if loopback else ['--noproxy','*']),'https://'+host+path])
    if expected and hashlib.sha256(data).hexdigest()!=expected:
        raise ValueError('Build mismatch '+path)
    if path=='/' and not all(p.encode() in data for p in assets if p.startswith('/assets/main-')):
        raise ValueError('Unexpected HTML version')

def warm():
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(fetch,assets.items()))
        list(pool.map(fetch,[(url,None) for url in ['/','/api/home','/api/projects','/sandstorm/']]))
    print('Preheated and verified',len(assets),'assets')

if __name__=='__main__':
    if len(sys.argv)!=2:
        sys.exit('Pass SSH destination or --public')
    assets = manifest()
    loopback = False
    if sys.argv[1]=='--public':
        warm()
    else:
        if sys.argv[1].startswith('-'):
            sys.exit('Invalid destination')
        code = Path(__file__).read_text().split("if __name__==")[0]
        code += '\nloopback = True\nassets = '+json.dumps(assets)+'\nwarm()\n'
        result = subprocess.run(['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
                                 '-o','ConnectTimeout=12',sys.argv[1],'python3 -'],input=code.encode())
        if result.returncode == 255:
            print('SSH unavailable, verifying the public HTTPS mirror directly')
            warm()
        else:
            result.check_returncode()
