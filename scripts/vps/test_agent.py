"""Unit checks without root, live processes, or filesystem mutation."""
import datetime as dt
import hashlib
import hmac
import http.client
import json
import tempfile
import time
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import Mock, patch

spec = spec_from_file_location('lvt', Path(__file__).with_name('lvt-agent.py'))
a = module_from_spec(spec)
spec.loader.exec_module(a)

sse_spec = spec_from_file_location('enable_live_sse', Path(__file__).with_name('enable-live-sse.py'))
sse_mod = module_from_spec(sse_spec)
sse_spec.loader.exec_module(sse_mod)


def make_live_token(secret, origin, exp_ms, nonce='0123456789abcdef0123456789abcdef'):
    msg = f'vps-live-v1:{exp_ms}:{nonce}:{origin}'.encode('utf-8')
    sig = hmac.new(secret.encode('utf-8'), msg, hashlib.sha256).hexdigest()
    return f'v1.{exp_ms}.{nonce}.{sig}'


def view():
    return dict(edge=dict(a.BASE, syncSiteBlocklist=True, extraBlockedIps=[]),
                controlEnabled=True, configHash='a'*16, syncIntervalSec=180,
                blockedIps=[], blockedUserAgents=['Example.Bot'],
                autoBan=dict(enabled=True, windowSec=60, threshold=5, banMinutes=1, ignoreCidrs=[]),
                proxy=dict(enabled=True, blockTorrent=True, autoSuspendAtCap=True,
                           maxConnPerIp=0, monthlyCapGb=10, dailyCapGb=1, allowedCidrs=[]))


class Tests(unittest.TestCase):
    def test_initial_sample_window(self):
        with patch.object(a, 'cpu_net', return_value=(123,)), patch.object(a.time, 'sleep') as sleep, \
                patch.object(a.time, 'monotonic', return_value=123):
            self.assertEqual(a.sample_end((122,)), (123,))
            sleep.assert_called_once_with(2)
            sleep.reset_mock()
            a.sample_end((20,))
            sleep.assert_not_called()

    def test_validation(self):
        a.validate(view())
        for key, value in [('blockedIps', ['invalid']), ('blockedUserAgents', ['bad"']),
                           ('controlEnabled', 1), ('syncIntervalSec', 15)]:
            with self.assertRaises(ValueError):
                a.validate(dict(view(), **{key: value}))
        for key, value in [('apiRatePerSec', True), ('extraBlockedPaths', ['\nabc']),
                           ('downloadRateKBps', 63), ('extraBlockedIps', ['0.0.0.0/0'])]:
            v = view()
            v['edge'][key] = value
            with self.assertRaises(ValueError):
                a.validate(v)

    def test_nginx(self):
        files = a.nginx_files(dict(a.BASE, apiBurst=0), ['Example.Bot'])
        text = ''.join(files.values())
        self.assertIn(r'Example\.Bot', text)
        self.assertNotIn('burst=', text)
        self.assertIn('rate=1200r/m', text)
        self.assertNotIn('/vendor/', text)

    def test_xray(self):
        raw = json.dumps(dict(inbounds=[], routing=dict(rules=[dict(outboundTag='direct')])))
        with_bt = a.xray_config(raw, True)
        self.assertEqual(a.xray_config(with_bt, True), with_bt)
        self.assertIn('127.0.0.1', with_bt)
        self.assertIn('bittorrent', with_bt)
        self.assertNotIn('bittorrent', a.xray_config(with_bt, False))
        self.assertIn('direct', a.xray_config(with_bt, False))
        with self.assertRaises(ValueError):
            a.xray_config(with_bt.replace('127.0.0.1', '0.0.0.0'))

    def test_ban(self):
        w = a.Window()
        now = time.time()
        cfg = view()['autoBan']
        for _ in range(6):
            for item in ['404\tasset', '503\tscan', '429\tapi', '401\tauth']:
                w.add('8.8.8.8\t'+item+'\tMISS\t42')
        self.assertFalse(a.next_bans(w, cfg, {}, [], now))
        for _ in range(5):
            for ip in ['8.8.8.8', '1.1.1.1', '127.0.0.1']:
                w.add(ip+'\t444\tscan\t-\t0')
        current = a.next_bans(w, cfg, {}, ['1.1.1.0/24'], now)
        self.assertEqual(current, {'8.8.8.8': now+60})
        self.assertFalse(a.next_bans(w, cfg, current, [], now+60))
        self.assertEqual(w.report()['requests'], 39)
        self.assertEqual(w.report()['cacheMiss'], 24)

    def test_no_ssh(self):
        v = view()
        v['proxy'].update(maxConnPerIp=2, allowedCidrs=['198.51.100.1'])
        rules = a.rules_for(v, ['192.0.2.1'], ['127.0.0.0/8'])
        self.assertTrue(all('80,443' in r or '8443' in r or 'RETURN' in r for r in rules))
        self.assertNotIn('22', ''.join(rules))

    def test_usage(self):
        s = {}
        a.update_usage(s, '2026-01-01', [100, 200], 'one')
        a.update_usage(s, '2026-01-01', [150, 210], 'one')
        self.assertEqual(s['daily'], 360)
        a.update_usage(s, '2026-01-02', [5, 10], 'two')
        self.assertEqual(s['monthly'], [155, 220])
        self.assertEqual(s['daily'], 15)
        a.update_usage(s, '2026-02-01', [5, 10+a.GB], 'two')
        self.assertEqual(s['monthly'], [0, a.GB])
        self.assertTrue(a.capped(s, view()['proxy']))
        a.update_usage(s, '2026-02-02', None, '')
        self.assertFalse(a.capped(s, view()['proxy']))

    def test_replay(self):
        agent = a.Agent.__new__(a.Agent)
        agent.state = {}
        agent.control = agent.ready = True
        agent.load = agent.save = Mock()
        agent.execute = Mock(return_value='ok')
        cmd = dict(id='cmd_1234', command='restart_nginx', expiresAt=a.iso(time.time()+60))
        agent.command(cmd)
        agent.command(cmd)
        agent.command(dict(cmd, id='cmd_1235', expiresAt=a.iso(time.time()-1)))
        agent.control = False
        agent.command(dict(cmd, id='cmd_1236'))
        agent.execute.assert_called_once()
        self.assertEqual(len(agent.state['pending']), 3)
        self.assertFalse(agent.state['seen']['cmd_1236']['result']['ok'])

    def test_readonly(self):
        agent = a.Agent.__new__(a.Agent)
        agent.local = False
        agent.state = {}
        agent.window = a.Window()
        with patch.object(a, 'apply') as apply:
            agent.reconcile(view())
            self.assertFalse(agent.control)
            self.assertFalse(apply.called)

    def test_rollback(self):
        v = view()
        v['proxy']['enabled'] = False
        snippet = Mock()
        snippet.read_text.return_value = 'old contents'
        with (patch.object(a, 'XRAY') as xray,
              patch.object(a, 'nginx_files', return_value={snippet: 'new contents'}),
              patch.object(a, 'active', return_value=True),
              patch.object(a, 'xray_config', return_value='new'),
              patch.object(a, 'test_xray'),
              patch.object(a, 'set_xray') as service,
              patch.object(a, 'mark_pause') as mark,
              patch.object(a, 'run') as run,
              patch.object(a, 'write_files') as write,
              patch.object(a, 'guard', side_effect=RuntimeError('guard'))):
            xray.read_text.return_value = 'old'
            with self.assertRaisesRegex(RuntimeError, 'guard'):
                a.apply(v, [], False)
            self.assertEqual([c.args[0] for c in write.call_args_list],
                             [{snippet: 'new contents'}, {xray: 'new'}, {xray: 'old'}, {snippet: 'old contents'}])
            self.assertEqual([c.args[0] for c in mark.call_args_list], [True, False])
            service.assert_called_with(True, True)
            run.assert_called_with('systemctl', 'reload', 'nginx')

    def test_offline_boot(self):
        agent = a.Agent.__new__(a.Agent)
        agent.state = dict(view=view(), daily=a.GB, monthly=[0, 0])
        agent.window = a.Window()
        agent.protect = []
        agent.local = agent.control = True
        agent.ready = False
        agent.load = agent.probe = agent.save = Mock()
        agent.dry = False
        agent.report = Mock(return_value={})
        with patch.object(a, 'apply') as apply, patch.object(a, 'sync', side_effect=TimeoutError):
            agent.conf = {}
            with self.assertRaises(TimeoutError):
                agent.tick(True)
            apply.assert_called_once_with(view(), [], True)
            self.assertTrue(agent.state['suspended'])

    def test_window_extra_columns_and_four_state_cache(self):
        w = a.Window()
        # 4-col malformed line ignored
        w.add('8.8.8.8\t200\tpage\tHIT')
        # 5-col classic lines
        w.add('8.8.8.8\t200\tstatic\tHIT\t100')
        w.add('8.8.8.8\t200\tapi\tMISS\t200')
        # 6-col & 7-col future lines (e.g. $upstream_response_time, $request_time)
        w.add('8.8.8.8\t200\tapi\tBYPASS\t300\t0.042')
        w.add('8.8.8.8\t200\tstatic\tEXPIRED\t400\t0.015\t0.016')
        w.add('8.8.8.8\t200\tstatic\tSTALE\t500\t0.008')
        w.add('8.8.8.8\t304\tstatic\tREVALIDATED\t0\t0.004')
        rep = w.report()
        self.assertEqual(rep['requests'], 6)
        self.assertEqual(rep['bytesOut'], 1500)
        self.assertEqual(rep['cacheHit'], 1)
        self.assertEqual(rep['cacheMiss'], 1)
        self.assertEqual(rep['cacheBypass'], 1)
        self.assertEqual(rep['cacheExpired'], 3)
        self.assertEqual(rep['s2xx'], 5)
        self.assertEqual(rep['s3xx'], 1)

    def test_per_inbound_usage_restart_and_rates(self):
        s = {}
        # Initial sample: establishes baselines, rates = 0
        a.update_usage(
            s, '2026-03-10', [300, 600], 'inv-1',
            per_inbound={'trojan-ws-443': [100, 200], 'vless-reality-8443': [200, 400]},
            now=1000.0,
        )
        self.assertEqual(s['inbounds']['trojan-ws-443']['daily'], 300)
        self.assertEqual(s['inbounds']['vless-reality-8443']['daily'], 600)
        self.assertEqual(s['inbounds']['trojan-ws-443']['upBps'], 0.0)

        # 10s later, same InvocationID -> exact deltas & rates
        a.update_usage(
            s, '2026-03-10', [900, 1800], 'inv-1',
            per_inbound={'trojan-ws-443': [300, 600], 'vless-reality-8443': [600, 1200]},
            now=1010.0,
        )
        self.assertEqual(s['inbounds']['trojan-ws-443']['monthly'], [300, 600])
        self.assertEqual(s['inbounds']['trojan-ws-443']['daily'], 900)
        self.assertAlmostEqual(s['inbounds']['trojan-ws-443']['upBps'], 20.0)
        self.assertAlmostEqual(s['inbounds']['trojan-ws-443']['downBps'], 40.0)
        self.assertAlmostEqual(s['inbounds']['vless-reality-8443']['upBps'], 40.0)
        self.assertAlmostEqual(s['inbounds']['vless-reality-8443']['downBps'], 80.0)

        # 5s later, Xray restarted (new InvocationID, counters reset)
        a.update_usage(
            s, '2026-03-10', [150, 250], 'inv-2',
            per_inbound={'trojan-ws-443': [50, 100], 'vless-reality-8443': [100, 150]},
            now=1015.0,
        )
        self.assertEqual(s['inbounds']['trojan-ws-443']['monthly'], [350, 700])
        self.assertEqual(s['inbounds']['trojan-ws-443']['daily'], 1050)
        self.assertEqual(s['inbounds']['vless-reality-8443']['monthly'], [700, 1350])
        self.assertAlmostEqual(s['inbounds']['trojan-ws-443']['upBps'], 10.0)
        self.assertAlmostEqual(s['inbounds']['vless-reality-8443']['downBps'], 30.0)

        inbounds = a.build_proxy_inbounds(s, {'trojan-ws-443': 2, 'vless-reality-8443': 5})
        self.assertEqual([x['tag'] for x in inbounds], ['trojan-ws-443', 'vless-reality-8443'])
        self.assertEqual(inbounds[0]['label'], 'Trojan WS · 443')
        self.assertEqual(inbounds[0]['port'], 443)
        self.assertEqual(inbounds[0]['established'], 2)
        self.assertEqual(inbounds[1]['label'], 'VLESS Reality · 8443')
        self.assertEqual(inbounds[1]['port'], 8443)
        self.assertEqual(inbounds[1]['established'], 5)

        # Next day with xray stopped (values=None) resets daily & rates
        a.update_usage(s, '2026-03-11', None, '')
        self.assertEqual(s['inbounds']['trojan-ws-443']['daily'], 0)
        self.assertEqual(s['inbounds']['trojan-ws-443']['upBps'], 0.0)
        self.assertEqual(s['inbounds']['trojan-ws-443']['monthly'], [350, 700])

    def test_connections_detail_and_compat(self):
        ss_8443 = (
            '0 0 198.51.100.10:8443 203.0.113.5:51001\n'
            '0 0 198.51.100.10:8443 203.0.113.5:51002\n'
            '0 0 198.51.100.10:8443 203.0.113.9:49000'
        )
        ss_18089 = (
            '0 0 127.0.0.1:18089 127.0.0.1:44110\n'
            '0 0 127.0.0.1:18089 127.0.0.1:44111'
        )
        with patch.object(a, 'run', side_effect=[ss_8443, ss_18089, ss_8443, ss_18089]):
            detail = a.connections_detail()
            self.assertEqual(detail['reality_conns'], 3)
            self.assertEqual(detail['ws_conns'], 2)
            self.assertEqual(detail['total'], 5)
            self.assertEqual(detail['unique_ips'], 2)
            self.assertEqual(detail['by_tag'], {'trojan-ws-443': 2, 'vless-reality-8443': 3})
            self.assertEqual(a.connections(), (5, 2))

    def test_disk_hotspots_vnstat_services_and_errors(self):
        self.assertEqual(a.parse_size_mb('Archived and active journals take up 48.0M in the file system.'), 48.0)
        self.assertEqual(a.parse_size_mb('Archived and active journals take up 1.5G in the file system.'), 1536.0)
        self.assertEqual(a.parse_size_mb('Archived and active journals take up 512.0K in the file system.'), 0.5)
        self.assertEqual(a.parse_size_mb('Archived and active journals take up 0B in the file system.'), 0.0)

        with tempfile.TemporaryDirectory() as td:
            cache_dir = Path(td)
            (cache_dir / 'a').write_bytes(b'x' * (2 * 1024 * 1024))
            sub = cache_dir / 'nested'
            sub.mkdir()
            (sub / 'b').write_bytes(b'y' * (1024 * 1024))
            with patch.object(a, 'CACHE', cache_dir), \
                    patch.object(a, 'run', return_value='Archived and active journals take up 64.0M in the file system.') as run_mock:
                first = a.disk_hotspots(force=True)
                second = a.disk_hotspots()
                self.assertEqual(first, {'cacheDirMb': 3.0, 'journalMb': 64.0})
                self.assertEqual(second, first)
                run_mock.assert_called_once()

        # vnStat yesterday + linear monthly projection
        vn_data = {
            'month': [{'date': {'year': 2026, 'month': 4}, 'rx': 10 * a.GB, 'tx': 20 * a.GB}],
            'day': [
                {'date': {'year': 2026, 'month': 4, 'day': 14}, 'rx': 2 * a.GB, 'tx': 3 * a.GB},
                {'date': {'year': 2026, 'month': 4, 'day': 15}, 'rx': 1 * a.GB, 'tx': 1 * a.GB},
            ],
        }
        # Apr 15 12:00 -> elapsed_days = 14.5 / 30 -> 30 / (14.5/30) = 62.07
        parsed_vn = a.parse_vnstat_traffic(vn_data, dt.datetime(2026, 4, 15, 12, 0, 0))
        self.assertEqual(parsed_vn['monthTotalGb'], 30.0)
        self.assertEqual(parsed_vn['todayTotalGb'], 2.0)
        self.assertEqual(parsed_vn['yesterdayTotalGb'], 5.0)
        self.assertEqual(parsed_vn['projectedMonthGb'], 62.07)

        # Day 1 clamp: elapsed_days < 1 clamps to 1 / days_in_month
        vn_day1 = {
            'month': [{'date': {'year': 2026, 'month': 4}, 'rx': 1 * a.GB, 'tx': 0}],
            'day': [{'date': {'year': 2026, 'month': 4, 'day': 1}, 'rx': 1 * a.GB, 'tx': 0}],
        }
        parsed_day1 = a.parse_vnstat_traffic(vn_day1, dt.datetime(2026, 4, 1, 0, 5, 0))
        self.assertEqual(parsed_day1['projectedMonthGb'], 30.0)

        # systemctl show parser
        svc_ok = a.parse_service_show('nginx', 'ActiveState=active\nNRestarts=2\nMemoryCurrent=20971520\n')
        self.assertEqual(svc_ok, {'name': 'nginx', 'active': True, 'restarts': 2, 'memoryMb': 20.0})
        svc_unset = a.parse_service_show('vnstat', 'ActiveState=inactive\nNRestarts=0\nMemoryCurrent=[not set]\n')
        self.assertEqual(svc_unset, {'name': 'vnstat', 'active': False, 'restarts': 0})
        self.assertNotIn('memoryMb', svc_unset)
        svc_inf = a.parse_service_show('xray', 'ActiveState=active\nNRestarts=1\nMemoryCurrent=18446744073709551615\n')
        self.assertNotIn('memoryMb', svc_inf)

        # journalctl error parser + redaction + truncation
        long_secret_msg = (
            'upstream failed Authorization: Bearer v1.1700000000000.'
            + 'a' * 32 + '.' + 'b' * 64 + ' token=supersecret123 ' + ('Z' * 200)
        )
        raw_journal = '\n'.join([
            json.dumps({
                '_SYSTEMD_UNIT': 'nginx.service',
                '__REALTIME_TIMESTAMP': '1735117400000000',
                'MESSAGE': long_secret_msg,
            }),
            json.dumps({
                '_SYSTEMD_UNIT': 'xray.service',
                '__REALTIME_TIMESTAMP': '1735117410000000',
                'MESSAGE': list(b'tls handshake error'),
            }),
        ])
        errs = a.parse_journal_errors(raw_journal)
        self.assertEqual(len(errs), 2)
        self.assertEqual(errs[0]['service'], 'xray')
        self.assertEqual(errs[0]['message'], 'tls handshake error')
        self.assertEqual(errs[1]['service'], 'nginx')
        self.assertLessEqual(len(errs[1]['message']), 160)
        self.assertNotIn('supersecret123', errs[1]['message'])
        self.assertNotIn('a' * 32, errs[1]['message'])
        self.assertIn('[REDACTED]', errs[1]['message'])

    def test_verify_live_token(self):
        secret = 's' * 40
        now_ms = 1_750_000_000_000
        exp_ms = now_ms + 300_000
        nonce = 'abcdef0123456789abcdef0123456789'

        for origin in a.LIVE_ALLOWED_ORIGINS:
            tok = make_live_token(secret, origin, exp_ms, nonce)
            self.assertEqual(a.verify_live_token(secret, 'Bearer ' + tok, origin, now_ms=now_ms), exp_ms)

        valid_tok = make_live_token(secret, 'https://lvtushouji.xyz', exp_ms, nonce)
        # Wrong secret
        self.assertIsNone(a.verify_live_token('x' * 40, 'Bearer ' + valid_tok, 'https://lvtushouji.xyz', now_ms=now_ms))
        # Wrong origin (either not in allowlist or mismatched signed origin)
        self.assertIsNone(a.verify_live_token(secret, 'Bearer ' + valid_tok, 'https://evil.example', now_ms=now_ms))
        self.assertIsNone(a.verify_live_token(secret, 'Bearer ' + valid_tok, 'https://cn.lvtushouji.xyz', now_ms=now_ms))
        # Expired
        expired_tok = make_live_token(secret, 'https://lvtushouji.xyz', now_ms, nonce)
        self.assertIsNone(a.verify_live_token(secret, 'Bearer ' + expired_tok, 'https://lvtushouji.xyz', now_ms=now_ms))
        # Too far in future (> 360_000ms)
        far_tok = make_live_token(secret, 'https://lvtushouji.xyz', now_ms + 360_001, nonce)
        self.assertIsNone(a.verify_live_token(secret, 'Bearer ' + far_tok, 'https://lvtushouji.xyz', now_ms=now_ms))
        # Tampered exp / nonce / sig
        parts = valid_tok.split('.')
        tampered_exp = f'v1.{exp_ms + 1}.{parts[2]}.{parts[3]}'
        tampered_nonce = f'v1.{exp_ms}.{"0" * 32}.{parts[3]}'
        tampered_sig = f'v1.{exp_ms}.{parts[2]}.{"f" * 64}'
        for bad in (tampered_exp, tampered_nonce, tampered_sig):
            self.assertIsNone(a.verify_live_token(secret, 'Bearer ' + bad, 'https://lvtushouji.xyz', now_ms=now_ms))
        # Malformed auth header
        self.assertIsNone(a.verify_live_token(secret, valid_tok, 'https://lvtushouji.xyz', now_ms=now_ms))
        self.assertIsNone(a.verify_live_token(secret, '', 'https://lvtushouji.xyz', now_ms=now_ms))

    def test_live_sse_server_end_to_end(self):
        secret = 'k' * 48
        sample_frame = {
            't': int(time.time() * 1000),
            'intervalSec': 2,
            'host': {
                'hostname': 'test-node', 'uptimeSec': 1000, 'load1': 0.1, 'load5': 0.2, 'load15': 0.3,
                'cpuPct': 12.5, 'memTotalMb': 2048, 'memUsedMb': 512, 'swapUsedMb': 0,
                'diskTotalGb': 40.0, 'diskUsedGb': 10.0, 'netRxBps': 1024, 'netTxBps': 2048,
                'cacheDirMb': 25.5, 'journalMb': 48.0,
            },
            'traffic': {
                'monthRxGb': 10.0, 'monthTxGb': 20.0, 'monthTotalGb': 30.0,
                'todayTotalGb': 1.5, 'yesterdayTotalGb': 2.0, 'projectedMonthGb': 60.0,
            },
            'nginx': {
                'active': True, 'activeConns': 7, 'certDaysLeft': 55,
                'rps': 3.5, 'bytesOutBps': 12345.0,
                's2xx': 6, 's3xx': 1, 's4xx': 0, 's5xx': 0, 'blocked': 0, 'limited': 0,
                'cacheHit': 4, 'cacheMiss': 1, 'cacheBypass': 1, 'cacheExpired': 1,
            },
            'proxy': {
                'installed': True, 'active': True, 'port': 8443, 'established': 4, 'uniqueIps': 2,
                'monthUpGb': 1.0, 'monthDownGb': 3.0, 'todayGb': 0.4,
                'suspendedByCap': False, 'blockTorrent': True,
                'inbounds': [
                    {'tag': 'trojan-ws-443', 'label': 'Trojan WS · 443', 'port': 443, 'established': 1,
                     'upBps': 100.0, 'downBps': 500.0, 'todayGb': 0.1, 'monthUpGb': 0.2, 'monthDownGb': 0.8},
                    {'tag': 'vless-reality-8443', 'label': 'VLESS Reality · 8443', 'port': 8443, 'established': 3,
                     'upBps': 200.0, 'downBps': 900.0, 'todayGb': 0.3, 'monthUpGb': 0.8, 'monthDownGb': 2.2},
                ],
            },
            'services': [{'name': 'nginx', 'active': True, 'restarts': 0, 'memoryMb': 18.5}],
            'recentErrors': [],
        }

        sampler = a.LiveSampler(interval_sec=0.08, max_clients=2, sample_fn=lambda: dict(sample_frame, t=int(time.time() * 1000)))
        srv = a.LiveSseServer(lambda: secret, sampler=sampler, host='127.0.0.1', port=0).start()
        try:
            # Zero clients -> zero sampling
            time.sleep(0.12)
            self.assertEqual(sampler.sample_count, 0)

            def req(method, path, headers=None):
                conn = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                try:
                    conn.request(method, path, headers=headers or {})
                    resp = conn.getresponse()
                    body = resp.read()
                    return resp.status, dict(resp.getheaders()), body
                finally:
                    conn.close()

            # 1. OPTIONS /stream with allowed Origin -> 204 + CORS headers
            status, hdrs, body = req('OPTIONS', '/stream', {'Origin': 'https://lvtushouji.xyz'})
            self.assertEqual(status, 204)
            self.assertEqual(body, b'')
            self.assertEqual(hdrs.get('Access-Control-Allow-Origin'), 'https://lvtushouji.xyz')
            self.assertEqual(hdrs.get('Access-Control-Allow-Methods'), 'GET, OPTIONS')
            self.assertIn('Authorization', hdrs.get('Access-Control-Allow-Headers', ''))
            self.assertEqual(hdrs.get('Vary'), 'Origin')

            # 2. OPTIONS /stream with bad Origin -> 403
            status, _, body = req('OPTIONS', '/stream', {'Origin': 'https://evil.example'})
            self.assertEqual(status, 403)
            self.assertEqual(body, b'')

            # 3. GET /stream unauthorized -> 403
            status, _, body = req('GET', '/stream', {'Origin': 'https://lvtushouji.xyz'})
            self.assertEqual(status, 403)
            self.assertEqual(body, b'')

            # 4. GET / and /local-stream blocked when X-Lvt-Via-Nginx header is present
            status, _, _ = req('GET', '/', {'X-Lvt-Via-Nginx': '1'})
            self.assertEqual(status, 403)
            status, _, _ = req('GET', '/local-stream', {'X-Lvt-Via-Nginx': '1'})
            self.assertEqual(status, 403)

            # 5. GET / allowed directly over loopback (SSH tunnel emergency UI)
            status, hdrs, body = req('GET', '/')
            self.assertEqual(status, 200)
            self.assertIn('text/html', hdrs.get('Content-Type', ''))
            self.assertIn(b'/local-stream', body)

            # 6. GET /stream authorized returns text/event-stream with valid VpsLiveFrame JSON
            exp_ms = int(time.time() * 1000) + 60_000
            tok = make_live_token(secret, 'https://lvtushouji.xyz', exp_ms)
            conn1 = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
            conn2 = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
            resp1 = resp2 = None
            try:
                auth_hdrs = {'Origin': 'https://lvtushouji.xyz', 'Authorization': 'Bearer ' + tok}
                conn1.request('GET', '/stream', headers=auth_hdrs)
                resp1 = conn1.getresponse()
                self.assertEqual(resp1.status, 200)
                self.assertEqual(resp1.getheader('Content-Type'), 'text/event-stream; charset=utf-8')
                self.assertEqual(resp1.getheader('X-Accel-Buffering'), 'no')
                self.assertEqual(resp1.getheader('Access-Control-Allow-Origin'), 'https://lvtushouji.xyz')
                line = resp1.fp.readline().decode('utf-8')
                self.assertTrue(line.startswith('data: '), line)
                frame = json.loads(line[6:])
                self.assertEqual(frame['host']['hostname'], 'test-node')
                self.assertEqual(frame['nginx']['cacheBypass'], 1)
                self.assertEqual(frame['nginx']['cacheExpired'], 1)
                self.assertEqual(len(frame['proxy']['inbounds']), 2)

                # Concurrency cap check (max_clients=2 -> 2nd succeeds, 3rd gets 429)
                conn2.request('GET', '/stream', headers=auth_hdrs)
                resp2 = conn2.getresponse()
                self.assertEqual(resp2.status, 200)
                status3, _, _ = req('GET', '/stream', auth_hdrs)
                self.assertEqual(status3, 429)
            finally:
                if resp1 is not None:
                    resp1.close()
                if resp2 is not None:
                    resp2.close()
                conn1.close()
                conn2.close()

            # Wait briefly for disconnect cleanup -> active_clients returns to 0 and sampling pauses
            for _ in range(40):
                if sampler.active_clients == 0:
                    break
                time.sleep(0.05)
            self.assertEqual(sampler.active_clients, 0)
            count_at_idle = sampler.sample_count
            time.sleep(0.18)
            self.assertEqual(sampler.sample_count, count_at_idle)

            # 7. Token expiration mid-stream emits event: expired cleanly
            short_exp = int(time.time() * 1000) + 220
            short_tok = make_live_token(secret, 'https://cn.lvtushouji.xyz', short_exp)
            conn_exp = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
            resp_exp = None
            try:
                conn_exp.request('GET', '/stream', headers={
                    'Origin': 'https://cn.lvtushouji.xyz',
                    'Authorization': 'Bearer ' + short_tok,
                })
                resp_exp = conn_exp.getresponse()
                self.assertEqual(resp_exp.status, 200)
                full_stream = resp_exp.read().decode('utf-8')
                self.assertIn('data: {', full_stream)
                self.assertIn('event: expired\ndata: {"reason":"token_expired"}\n\n', full_stream)
            finally:
                if resp_exp is not None:
                    resp_exp.close()
                conn_exp.close()
        finally:
            srv.close()

    def test_live_sampler_does_not_mutate_agent_state_or_window(self):
        agent = a.Agent.__new__(a.Agent)
        agent.state_lock = a.threading.RLock()
        agent.state = {
            'month': '2026-04', 'day': '2026-04-15',
            'monthly': [1000, 2000], 'daily': 3000,
            'instance': 'inv-1', 'last': [1000, 2000],
            'suspended': False,
            'inbounds': {
                'trojan-ws-443': {'month': '2026-04', 'day': '2026-04-15', 'monthly': [400, 800],
                                  'daily': 1200, 'last': [400, 800], 'instance': 'inv-1', 'upBps': 0.0, 'downBps': 0.0, 'lastAt': 100.0},
                'vless-reality-8443': {'month': '2026-04', 'day': '2026-04-15', 'monthly': [600, 1200],
                                       'daily': 1800, 'last': [600, 1200], 'instance': 'inv-1', 'upBps': 0.0, 'downBps': 0.0, 'lastAt': 100.0},
            },
        }
        original_state = json.loads(json.dumps(agent.state))
        agent.window = a.Window()
        agent.window.add('8.8.8.8\t200\tapi\tHIT\t50')

        with tempfile.TemporaryDirectory() as td:
            log_path = Path(td) / 'lvt-access.log'
            log_path.write_text('8.8.8.8\t200\tapi\tHIT\t10\n', encoding='utf-8')
            sampler = a.LiveSampler(agent=agent, interval_sec=2)
            fake_host = {
                'hostname': 'edge', 'uptimeSec': 50, 'load1': 0.1, 'load5': 0.1, 'load15': 0.1,
                'cpuPct': 5.0, 'memTotalMb': 1024, 'memUsedMb': 256, 'swapUsedMb': 0,
                'diskTotalGb': 20.0, 'diskUsedGb': 5.0, 'netRxBps': 100.0, 'netTxBps': 200.0,
            }
            with patch.object(a, 'LOG', log_path), \
                    patch.object(a, 'XRAY', Path(td) / 'missing-xray.json'), \
                    patch.object(a, 'cpu_net', side_effect=[(10.0, 100, 90, 0, 0), (10.2, 110, 95, 100, 200), (12.2, 130, 110, 500, 600)]), \
                    patch.object(a, 'host', return_value=dict(fake_host)), \
                    patch.object(a, 'disk_hotspots', return_value={'cacheDirMb': 12.0, 'journalMb': 34.0}), \
                    patch.object(a, 'vnstat', return_value={'monthRxGb': 1.0, 'monthTxGb': 2.0, 'monthTotalGb': 3.0, 'todayTotalGb': 0.5, 'yesterdayTotalGb': 0.4, 'projectedMonthGb': 6.0}), \
                    patch.object(a, 'certificate', return_value=60), \
                    patch.object(a, 'services_status', return_value=[{'name': 'nginx', 'active': True, 'restarts': 0}]), \
                    patch.object(a, 'recent_errors', return_value=[]), \
                    patch.object(a, 'active', return_value=True), \
                    patch.object(a, 'stub', return_value=4), \
                    patch.object(a, 'connections_detail', return_value={'total': 3, 'unique_ips': 2, 'ws_conns': 1, 'reality_conns': 2, 'by_tag': {'trojan-ws-443': 1, 'vless-reality-8443': 2}}), \
                    patch.object(a, 'query_xray_stats', side_effect=[
                        ('inv-1', [1500, 3000], {'trojan-ws-443': [500, 1000], 'vless-reality-8443': [1000, 2000]}),
                        ('inv-1', [2500, 5000], {'trojan-ws-443': [700, 1400], 'vless-reality-8443': [1800, 3600]}),
                    ]):
                frame1 = sampler._sample_live()
                with log_path.open('a', encoding='utf-8') as fh:
                    fh.write('8.8.8.8\t200\tapi\tBYPASS\t400\t0.02\n')
                    fh.write('8.8.8.8\t200\tstatic\tSTALE\t200\t0.01\n')
                frame2 = sampler._sample_live()

            self.assertEqual(agent.state, original_state)
            self.assertEqual(agent.window.report()['requests'], 1)
            self.assertEqual(frame1['host']['cacheDirMb'], 12.0)
            self.assertEqual(frame1['host']['journalMb'], 34.0)
            self.assertEqual(frame2['nginx']['cacheBypass'], 1)
            self.assertEqual(frame2['nginx']['cacheExpired'], 1)
            self.assertEqual(frame2['proxy']['inbounds'][0]['established'], 1)
            self.assertEqual(frame2['proxy']['inbounds'][1]['established'], 2)
            self.assertGreater(frame2['proxy']['inbounds'][0]['upBps'], 0)
            self.assertGreater(frame2['proxy']['inbounds'][1]['downBps'], 0)

    def test_enable_live_sse_render(self):
        sample_site = """server {
    listen 80;
    server_name cn.lvtushouji.xyz dl.lvtushouji.xyz;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name cn.lvtushouji.xyz dl.lvtushouji.xyz;
    client_max_body_size 128m;
    limit_req_status 429;
    limit_conn_status 429;
    include /etc/nginx/snippets/lvt-guard.conf;

    location /api/ {
        proxy_pass https://lvtushouji_origin;
    }
}
"""
        rendered = sse_mod.render_site_with_live_sse(sample_site)
        self.assertIn('# BEGIN LVT_LIVE_SSE', rendered)
        self.assertIn('# END LVT_LIVE_SSE', rendered)
        self.assertIn('location = /_lvt_live {', rendered)
        self.assertIn('set $lvt_live_gate "${request_method}:${http_authorization}";', rendered)
        self.assertIn('if ($lvt_live_gate !~ "^(OPTIONS:|GET:Bearer v1\\.)") { return 444; }', rendered)
        # Ensure single safe return-only `if` (no `if (...) { set ...; }` breaking proxy_pass)
        self.assertEqual(rendered.count('if ($lvt_live_'), 1)
        self.assertIn('proxy_pass http://127.0.0.1:18088/stream;', rendered)
        self.assertIn('proxy_set_header X-Lvt-Via-Nginx "1";', rendered)
        self.assertIn('proxy_buffering off;', rendered)
        self.assertIn('gzip off;', rendered)
        self.assertIn('brotli off;', rendered)
        # Inserted immediately after lvt-guard.conf
        self.assertIn('include /etc/nginx/snippets/lvt-guard.conf;\n    # BEGIN LVT_LIVE_SSE\n', rendered)
        # Idempotent on second call
        self.assertEqual(sse_mod.render_site_with_live_sse(rendered), rendered)
        # --update replaces modified managed block in place
        stale = rendered.replace('proxy_read_timeout 320s;', 'proxy_read_timeout 60s;')
        self.assertEqual(sse_mod.render_site_with_live_sse(stale, update=True), rendered)
        # Missing anchor fails cleanly
        with self.assertRaises(RuntimeError):
            sse_mod.render_site_with_live_sse('server { listen 443 ssl; }\n')
        # Duplicate anchor fails cleanly
        with self.assertRaises(RuntimeError):
            sse_mod.render_site_with_live_sse(
                'include /etc/nginx/snippets/lvt-guard.conf;\ninclude /etc/nginx/snippets/lvt-guard.conf;\n'
            )

    def test_verify_live_endpoints_retries_async_nginx_reload(self):
        old_worker_resp = Mock(returncode=0, stdout='200')
        new_worker_drop = Mock(returncode=52, stdout='000')
        with patch.object(sse_mod.time, 'sleep'), \
                patch.object(sse_mod.subprocess, 'run', side_effect=[old_worker_resp, new_worker_drop]) as run_mock, \
                patch.object(sse_mod, '_check') as check_mock:
            sse_mod._verify_live_endpoints(timeout_sec=2.0, poll_sec=0.01)
            self.assertEqual(run_mock.call_count, 2)
            check_mock.assert_called_once()

        # Persisting HTTP 200 beyond timeout must raise to trigger rollback
        with patch.object(sse_mod.time, 'sleep'), \
                patch.object(sse_mod.subprocess, 'run', return_value=old_worker_resp), \
                patch.object(sse_mod, '_check') as check_mock:
            with self.assertRaisesRegex(RuntimeError, 'unexpected HTTP 200'):
                sse_mod._verify_live_endpoints(timeout_sec=0.0, poll_sec=0.0)
            check_mock.assert_not_called()


if __name__ == '__main__':
    unittest.main()
