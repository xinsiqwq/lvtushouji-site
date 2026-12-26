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

v12_spec = spec_from_file_location('enable_v12_stack', Path(__file__).with_name('enable-v12-stack.py'))
v12_mod = module_from_spec(v12_spec)
v12_spec.loader.exec_module(v12_mod)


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

        with patch.object(a, '_xray_has_tag', return_value=False), \
                patch.object(a, 'HYSTERIA_CFG', Path('/nonexistent/hysteria-test.yaml')):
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
        with patch.object(a, '_xray_has_tag', return_value=False), \
                patch.object(a, 'HYSTERIA_CFG', Path('/nonexistent/hysteria-test.yaml')), \
                patch.object(a, 'run', side_effect=[ss_8443, ss_18089, ss_8443, ss_18089]):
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

    def test_live_sse_same_origin_without_origin_header(self):
        secret = 'm' * 48
        sample_frame = {
            't': int(time.time() * 1000),
            'intervalSec': 2,
            'host': {'hostname': 'same-origin-node', 'cpuPct': 8.0},
            'nginx': {'active': True, 'rps': 1.0},
            'proxy': {'active': True, 'established': 1},
            'services': [],
            'recentErrors': [],
        }
        sampler = a.LiveSampler(
            interval_sec=0.05,
            max_clients=2,
            sample_fn=lambda: dict(sample_frame, t=int(time.time() * 1000)),
        )
        srv = a.LiveSseServer(lambda: secret, sampler=sampler, host='127.0.0.1', port=0).start()
        try:
            exp_ms = int(time.time() * 1000) + 60_000
            cn_tok = make_live_token(secret, 'https://cn.lvtushouji.xyz', exp_ms)
            main_tok = make_live_token(secret, 'https://lvtushouji.xyz', exp_ms)
            evil_tok = make_live_token(secret, 'https://evil.example', exp_ms)

            def req_status(headers):
                conn = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                try:
                    conn.request('GET', '/stream', headers=headers)
                    resp = conn.getresponse()
                    body = resp.read()
                    return resp.status, dict(resp.getheaders()), body
                finally:
                    conn.close()

            # 1. Same-origin GET /stream: NO Origin header + Host: cn.lvtushouji.xyz + valid cn token -> 200 SSE
            conn = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
            resp = None
            try:
                conn.request('GET', '/stream', headers={
                    'Host': 'cn.lvtushouji.xyz',
                    'Authorization': 'Bearer ' + cn_tok,
                })
                resp = conn.getresponse()
                self.assertEqual(resp.status, 200)
                self.assertEqual(resp.getheader('Content-Type'), 'text/event-stream; charset=utf-8')
                self.assertEqual(resp.getheader('Access-Control-Allow-Origin'), 'https://cn.lvtushouji.xyz')
                self.assertEqual(resp.getheader('Vary'), 'Origin')
                line = resp.fp.readline().decode('utf-8')
                self.assertTrue(line.startswith('data: '), line)
                frame = json.loads(line[6:])
                self.assertEqual(frame['host']['hostname'], 'same-origin-node')
            finally:
                if resp is not None:
                    resp.close()
                conn.close()

            # 2. Negative: NO Origin header + Host: cn.lvtushouji.xyz + token signed for https://lvtushouji.xyz -> 403
            status, _, body = req_status({
                'Host': 'cn.lvtushouji.xyz',
                'Authorization': 'Bearer ' + main_tok,
            })
            self.assertEqual(status, 403)
            self.assertEqual(body, b'')

            # 3. Negative: NO Origin header + Host: evil.example -> 403 (both cn token and evil token rejected)
            for tok in (cn_tok, evil_tok):
                status, _, body = req_status({
                    'Host': 'evil.example',
                    'Authorization': 'Bearer ' + tok,
                })
                self.assertEqual(status, 403)
                self.assertEqual(body, b'')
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
                patch.object(
                    sse_mod.subprocess,
                    'run',
                    side_effect=[new_worker_drop, old_worker_resp, new_worker_drop, new_worker_drop],
                ) as run_mock, \
                patch.object(sse_mod, '_check') as check_mock:
            sse_mod._verify_live_endpoints(timeout_sec=2.0, poll_sec=0.01)
            self.assertEqual(run_mock.call_count, 4)
            check_mock.assert_called_once()

        # Persisting HTTP 200 beyond timeout must raise to trigger rollback
        with patch.object(sse_mod.time, 'sleep'), \
                patch.object(sse_mod.subprocess, 'run', return_value=old_worker_resp), \
                patch.object(sse_mod, '_check') as check_mock:
            with self.assertRaisesRegex(RuntimeError, 'unexpected HTTP .*200'):
                sse_mod._verify_live_endpoints(timeout_sec=0.0, poll_sec=0.0)
            check_mock.assert_not_called()

    def test_v12_validation_proxy_devices(self):
        v = view()
        v['proxyDevices'] = [
            dict(id='iphone-1', label='我的手机', enabled=True, protocols=['trojan', 'xhttp', 'reality', 'hysteria2'], monthlyCapGb=50.5, note='主力机'),
            dict(id='ipad_mini', label='iPad', enabled=False, protocols=['reality'], monthlyCapGb=0),
        ]
        a.validate(v)
        # Empty list is valid
        v_empty = view()
        v_empty['proxyDevices'] = []
        a.validate(v_empty)

        bad_cases = [
            [dict(id='default', label='Main', enabled=True, protocols=['trojan'], monthlyCapGb=0)],
            [dict(id='api', label='Api', enabled=True, protocols=['trojan'], monthlyCapGb=0)],
            [dict(id='Bad_Caps', label='Bad', enabled=True, protocols=['trojan'], monthlyCapGb=0)],
            [dict(id='x', label='TooShortId', enabled=True, protocols=['trojan'], monthlyCapGb=0)],
            [dict(id='dup1', label='A', enabled=True, protocols=['trojan'], monthlyCapGb=0),
             dict(id='dup1', label='B', enabled=True, protocols=['reality'], monthlyCapGb=0)],
            [dict(id='dev1', label='   ', enabled=True, protocols=['trojan'], monthlyCapGb=0)],
            [dict(id='dev1', label='A' * 41, enabled=True, protocols=['trojan'], monthlyCapGb=0)],
            [dict(id='dev1', label='Ok', enabled=1, protocols=['trojan'], monthlyCapGb=0)],
            [dict(id='dev1', label='Ok', enabled=True, protocols=[], monthlyCapGb=0)],
            [dict(id='dev1', label='Ok', enabled=True, protocols=['wireguard'], monthlyCapGb=0)],
            [dict(id='dev1', label='Ok', enabled=True, protocols=['trojan'], monthlyCapGb=True)],
            [dict(id='dev1', label='Ok', enabled=True, protocols=['trojan'], monthlyCapGb=-1)],
            [dict(id='dev1', label='Ok', enabled=True, protocols=['trojan'], monthlyCapGb=100001)],
            [dict(id=f'dev{i:02d}', label=f'D{i}', enabled=True, protocols=['trojan'], monthlyCapGb=0) for i in range(21)],
        ]
        for bad in bad_cases:
            vb = view()
            vb['proxyDevices'] = bad
            with self.assertRaises(ValueError, msg=f'expected ValueError for {bad!r}'):
                a.validate(vb)

    def test_v12_window_6col_upstream_latency_and_ip_tracking(self):
        w = a.Window()
        t0 = 1_750_000_000.0
        # 5-column lines have no upstream samples -> upstreamLatency is None
        w.add('203.0.113.10\t200\tpage\tHIT\t500', now=t0)
        self.assertIsNone(w.report()['upstreamLatency'])
        self.assertIn('203.0.113.10', w.web_ips)

        # Proxy group tracked in proxy_ips and excluded from HTTP upstreamLatency
        w.add('203.0.113.20\t101\tproxy\t-\t12000\t45.000', now=t0 + 1)
        self.assertIn('203.0.113.20', w.proxy_ips)
        self.assertIsNone(w.report()['upstreamLatency'])

        # 6-col samples: '-' ignored, single float, comma-separated retries summed, slow >=500ms, >120s ignored
        w.add('203.0.113.10\t200\tapi\tMISS\t100\t-', now=t0 + 2)
        w.add('203.0.113.10\t200\tapi\tMISS\t100\t0.020', now=t0 + 2)          # 20ms
        w.add('203.0.113.10\t200\tapi\tMISS\t100\t0.010, 0.032', now=t0 + 2)   # 42ms
        w.add('203.0.113.10\t200\tapi\tMISS\t100\t-, 0.100', now=t0 + 2)       # 100ms
        w.add('203.0.113.10\t200\tapi\tMISS\t100\t0.620', now=t0 + 2)          # 620ms (slow)
        w.add('203.0.113.10\t200\tapi\tMISS\t100\t150.000', now=t0 + 2)        # >120s ignored

        lat = w.report()['upstreamLatency']
        self.assertIsNotNone(lat)
        self.assertEqual(lat['samples'], 4)
        self.assertEqual(lat['p50Ms'], 71.0)
        self.assertEqual(lat['maxMs'], 620.0)
        self.assertEqual(lat['slowCount'], 1)
        self.assertEqual(lat['slowPct'], 25.0)
        self.assertGreater(lat['p95Ms'], 500.0)

        # reset() clears upstream_ms but preserves proxy_ips & web_ips for 30m classification
        w.reset()
        self.assertIsNone(w.report()['upstreamLatency'])
        self.assertIn('203.0.113.20', w.proxy_ips)
        self.assertIn('203.0.113.10', w.web_ips)

    def test_v12_parse_ss_clients_and_recent_ring(self):
        ss_raw = (
            '0 0 [::ffff:198.51.100.10]:443 [::ffff:203.0.113.5]:51001 users:(("nginx",pid=100,fd=10))\n'
            '\t cubic rtt:150.0/5.0 bytes_sent:500000 bytes_received:120000 segs_out:400 retrans:0/2 busy:20000ms\n'
            '0 0 [::ffff:198.51.100.10]:443 [::ffff:203.0.113.5]:51002 users:(("nginx",pid=100,fd=11))\n'
            '\t cubic rtt:170.0/5.0 bytes_sent:20000 bytes_received:2000 segs_out:30 retrans:0/0\n'
            '0 0 198.51.100.10:8443 203.0.113.9:60012 users:(("xray",pid=200,fd=15))\n'
            '\t bbr rtt:140.4/3.1 bytes_sent:900000 bytes_received:300000 segs_out:700 retrans:0/1\n'
            '0 0 198.51.100.10:22 198.51.100.77:54321 users:(("sshd",pid=300,fd=4))\n'
            '\t cubic rtt:120.0/2.0 bytes_sent:5000 bytes_received:1000 segs_out:10\n'
            '0 0 127.0.0.1:443 127.0.0.1:44444\n'
            '\t cubic rtt:0.1/0.1 bytes_sent:100 bytes_received:100\n'
            '0 0 198.51.100.10:443 203.0.113.88:55555\n'
            '\t cubic rtt:180.0/4.0 bytes_sent:250000 bytes_received:90000 segs_out:200\n'
        )
        now = 1_750_000_100.0
        proxy_seen = {'203.0.113.5': now - 60}
        web_seen = {'203.0.113.5': now - 30}
        prev_bytes = {'203.0.113.9': (now - 10.0, 200000, 500000)}
        hy2_online = {'default': 1, '203.0.113.99': {'conns': 2, 'deviceIds': ['iphone']}}

        clients = a.parse_ss_clients(ss_raw, proxy_seen, web_seen, prev_bytes, now, hysteria_online=hy2_online)
        by_ip = {c['ip']: c for c in clients}
        self.assertNotIn('127.0.0.1', by_ip)
        self.assertNotIn('default', by_ip)

        # Dual-tagged trojan + web client on 443
        c5 = by_ip['203.0.113.5']
        self.assertEqual(c5['channels'], ['trojan', 'web'])
        self.assertEqual(c5['conns'], 2)
        self.assertEqual(c5['proxyConns'], 1)
        self.assertEqual(c5['webConns'], 1)
        self.assertEqual(c5['rttMs'], 160.0)
        self.assertEqual(c5['retrans'], 2)

        # Reality client with delta rxBps / txBps
        c9 = by_ip['203.0.113.9']
        self.assertEqual(c9['channels'], ['reality'])
        self.assertAlmostEqual(c9['rxBps'], 10000.0)
        self.assertAlmostEqual(c9['txBps'], 40000.0)

        # Unlogged high-transfer 443 tunnel classified as trojan
        self.assertEqual(by_ip['203.0.113.88']['channels'], ['trojan'])
        # SSH client
        self.assertEqual(by_ip['198.51.100.77']['channels'], ['ssh'])
        # Hysteria2 peer IP merged with deviceIds
        self.assertEqual(by_ip['203.0.113.99']['channels'], ['hysteria2'])
        self.assertEqual(by_ip['203.0.113.99']['deviceIds'], ['iphone'])
        self.assertEqual(a.parse_ss_segs_out(ss_raw), 1340)

        # Recent 24h ring: keeps firstSeen, zeroes offline clients, expires >24h old
        old_entry = dict(c5, ip='192.0.2.1', lastSeen=a.iso(now - 90000), firstSeen=a.iso(now - 95000))
        keep_entry = dict(c5, ip='192.0.2.2', lastSeen=a.iso(now - 3600), firstSeen=a.iso(now - 7200))
        ring = a.update_recent_clients([old_entry, keep_entry], clients, now=now)
        ring_ips = {c['ip']: c for c in ring}
        self.assertNotIn('192.0.2.1', ring_ips)
        self.assertIn('192.0.2.2', ring_ips)
        self.assertEqual(ring_ips['192.0.2.2']['conns'], 0)
        self.assertEqual(ring_ips['192.0.2.2']['rxBps'], 0.0)
        self.assertEqual(ring_ips['203.0.113.5']['firstSeen'], a.iso(now))

    def test_v12_parse_tc_cake_and_line_health(self):
        tc_out = """qdisc cake 8001: dev ens17 root refcnt 2 bandwidth 100Mbit diffserv4 triple-isolate nonat nowash no-ack-filter split-gso rtt 250ms raw overhead 0
 Sent 987654321 bytes 765432 pkt (dropped 14, overlimits 500 requeues 0)
 backlog 0b 0p requeues 0
 memory used: 65536b of 5000000b

                   Bulk  Best Effort        Video        Voice
  thresh       6250Kbit      100Mbit       50Mbit       25Mbit
  target           5ms          5ms          5ms          5ms
  interval       250ms        250ms        250ms        250ms
  pk_delay        12us       1.85ms        450us         80us
  av_delay         3us        320us        110us         20us
  backlog           0b          4Kb           0b           0b
  drops              0           14            0            0
  sp_flows           0            5            1            0
  bk_flows           0            2            0            0
"""
        cake = a.parse_tc_cake(tc_out)
        self.assertEqual(cake, {
            'bandwidth': '100Mbit',
            'avDelayMs': 0.32,
            'pkDelayMs': 1.85,
            'drops': 14,
            'backlogBytes': 4096,
            'spFlows': 5,
            'bkFlows': 2,
        })
        self.assertIsNone(a.parse_tc_cake('qdisc fq_codel 0: dev ens17 root refcnt 2 limit 10240p\n'))

        sample_clients = [
            {'rttMs': 140.0, 'retrans': 2, 'bytesOut': 100000},
            {'rttMs': 160.0, 'retrans': 3, 'bytesOut': 200000},
            {'rttMs': 200.0, 'retrans': 0, 'bytesOut': 50000},
        ]
        fake_probes = [
            {'name': 'CF 回源', 'target': 'lvtushouji.xyz:443', 'ok': True, 'rttMs': 12.4},
            {'name': 'Cloudflare DNS', 'target': '1.1.1.1:443', 'ok': True, 'rttMs': 2.1},
            {'name': 'Google', 'target': 'www.google.com:443', 'ok': True, 'rttMs': 8.3},
        ]
        with patch.object(a, 'run', return_value=tc_out), \
                patch.object(a, 'run_outbound_probes', return_value=fake_probes):
            lh = a.collect_line_health(sample_clients, total_segs_out=500)
        self.assertEqual(lh['cake']['bandwidth'], '100Mbit')
        self.assertEqual(lh['clientRttP50Ms'], 160.0)
        self.assertGreater(lh['clientRttP95Ms'], 190.0)
        self.assertAlmostEqual(lh['retransRatePct'], 1.0)
        self.assertEqual(len(lh['probes']), 3)

    def test_v12_top_processes_and_ssh_audit(self):
        with tempfile.TemporaryDirectory() as td:
            proc = Path(td)
            # Kernel thread (no VmRSS) should be skipped
            (proc / '2').mkdir()
            (proc / '2' / 'status').write_text('Name:\tkthreadd\n', encoding='utf-8')
            for i in range(1, 9):
                pid_dir = proc / str(100 + i)
                pid_dir.mkdir()
                name = f'worker ({i})' if i == 8 else f'proc{i}'
                (pid_dir / 'status').write_text(f'Name:\t{name}\nVmRSS:\t{i * 10240} kB\n', encoding='utf-8')
                (pid_dir / 'stat').write_text(
                    f'{100 + i} ({name}) S 1 1 1 0 -1 0 0 0 0 0 {i * 10} {i * 5} 0 0 20 0 1 0 100\n',
                    encoding='utf-8',
                )
            with a._PROC_CPU_LOCK:
                a._PROC_CPU_PREV['at'] = 0.0
                a._PROC_CPU_PREV['ticks'] = {}
            top6 = a.collect_top_processes(proc_root=proc, limit=6)
            self.assertEqual(len(top6), 6)
            self.assertEqual(top6[0]['pid'], 108)
            self.assertEqual(top6[0]['name'], 'worker (8)')
            self.assertEqual(top6[0]['memMb'], 80.0)
            self.assertEqual(top6[5]['pid'], 103)

        who_out = (
            'root     pts/0        2026-12-25 18:10 (203.0.113.5)\n'
            'admin    tty1         2026-12-25 12:00\n'
        )
        sessions = a.parse_ssh_sessions(who_out)
        self.assertEqual(sessions, [
            {'user': 'root', 'tty': 'pts/0', 'ip': '203.0.113.5', 'since': '2026-12-25 18:10'},
            {'user': 'admin', 'tty': 'tty1', 'ip': 'local', 'since': '2026-12-25 12:00'},
        ])

        j_out = '\n'.join([
            '2026-12-25T10:00:00+0800 vps sshd[10]: Failed password for root from 198.51.100.1 port 1111 ssh2',
            '2026-12-25T10:05:00+0800 vps sshd[11]: Accepted publickey for root from 203.0.113.5 port 54321 ssh2: ED25519 SHA256:xxx',
            '2026-12-25T11:05:00+0800 vps sshd[12]: Accepted keyboard-interactive/pam for ops from 2001:db8::9 port 60000 ssh2',
        ])
        logins = a.parse_ssh_logins(j_out)
        self.assertEqual(len(logins), 2)
        self.assertEqual(logins[0]['user'], 'ops')
        self.assertEqual(logins[0]['ip'], '2001:db8::9')
        self.assertEqual(logins[0]['at'], '2026-12-25T11:05:00+08:00')
        self.assertEqual(logins[1]['user'], 'root')
        self.assertEqual(logins[1]['method'], 'publickey')

    def test_v12_x25519_rfc7748_and_device_uri_files(self):
        # RFC 7748 Section 6.1 Alice private key -> expected public key
        import base64 as _b64
        alice_priv = _b64.urlsafe_b64encode(bytes.fromhex(
            '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'
        )).rstrip(b'=').decode('ascii')
        expected_pub = _b64.urlsafe_b64encode(bytes.fromhex(
            '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a'
        )).rstrip(b'=').decode('ascii')
        self.assertEqual(a.x25519_public_key_b64url(alice_priv), expected_pub)
        self.assertEqual(v12_mod.x25519_public_key_b64url(alice_priv), expected_pub)

        xray_raw = json.dumps({
            'inbounds': [
                {'tag': 'trojan-ws-443', 'protocol': 'trojan', 'port': 18089,
                 'settings': {'clients': [{'password': 'orig-trojan-pw', 'email': 'default'}]},
                 'streamSettings': {'network': 'ws', 'wsSettings': {'path': '/ws/secret-ws'}}},
                {'tag': 'vless-xhttp-443', 'protocol': 'vless', 'port': 18090,
                 'settings': {'clients': [{'id': '11111111-1111-1111-1111-111111111111', 'email': 'default'}]},
                 'streamSettings': {'network': 'xhttp', 'xhttpSettings': {'path': '/xhttp/secret-xh', 'mode': 'auto'}}},
                {'tag': 'vless-reality-8443', 'protocol': 'vless', 'port': 8443,
                 'settings': {'clients': [{'id': '11111111-1111-1111-1111-111111111111', 'flow': 'xtls-rprx-vision', 'email': 'default'}]},
                 'streamSettings': {'realitySettings': {'privateKey': alice_priv, 'serverNames': ['www.microsoft.com'], 'shortIds': ['abcd1234']}}},
            ],
        })
        hy2_yaml = v12_mod.render_hysteria_config('default-hy2-pw', 'a' * 32)
        with tempfile.TemporaryDirectory() as td:
            dev_dir = Path(td) / 'devices'
            dev_dir.mkdir()
            (dev_dir / 'stale-dev.txt').write_text('old', encoding='utf-8')
            specs = [dict(id='phone', label='iPhone', enabled=True, protocols=['trojan', 'xhttp', 'reality', 'hysteria2'], monthlyCapGb=20)]
            secs = {'phone': {'trojanPassword': 'pw-phone', 'vlessUuid': '22222222-2222-2222-2222-222222222222', 'hy2Password': 'hy2-phone'}}
            with patch.object(a, 'DEVICES_DIR', dev_dir):
                a.write_device_uri_files(specs, secs, xray_raw, hy2_text=hy2_yaml)
            self.assertFalse((dev_dir / 'stale-dev.txt').exists())
            def_txt = (dev_dir / 'default.txt').read_text(encoding='utf-8')
            self.assertIn('trojan://orig-trojan-pw@cn.lvtushouji.xyz:443', def_txt)
            self.assertIn('%3Fed%3D2048', def_txt)
            self.assertIn('type=xhttp', def_txt)
            self.assertIn(f'pbk={expected_pub}', def_txt)
            self.assertIn('hysteria2://default:default-hy2-pw@cn.lvtushouji.xyz:8443/', def_txt)
            ph_txt = (dev_dir / 'phone.txt').read_text(encoding='utf-8')
            self.assertIn('trojan://pw-phone@cn.lvtushouji.xyz:443', ph_txt)
            self.assertIn('vless://22222222-2222-2222-2222-222222222222@cn.lvtushouji.xyz:443', ph_txt)
            self.assertIn('hysteria2://phone:hy2-phone@cn.lvtushouji.xyz:8443/', ph_txt)

    def test_v12_multi_device_reconciliation_and_cap_suspension(self):
        orig_xray = json.dumps({
            'inbounds': [
                {'tag': 'trojan-ws-443', 'listen': '127.0.0.1', 'port': 18089, 'protocol': 'trojan',
                 'settings': {'clients': [{'password': 'KEEP-DEFAULT-TROJAN'}]}},
                {'tag': 'vless-xhttp-443', 'listen': '127.0.0.1', 'port': 18090, 'protocol': 'vless',
                 'settings': {'clients': [{'id': 'KEEP-DEFAULT-UUID'}], 'decryption': 'none'}},
                {'tag': 'vless-reality-8443', 'port': 8443, 'protocol': 'vless',
                 'settings': {'clients': [{'id': 'KEEP-DEFAULT-UUID', 'flow': 'xtls-rprx-vision'}], 'decryption': 'none'}},
            ],
            'routing': {'rules': [{'outboundTag': 'direct'}]},
        })
        secs = {
            'phone': {'trojanPassword': 'pw-p', 'vlessUuid': 'uuid-p', 'hy2Password': 'hy-p'},
            'capped': {'trojanPassword': 'pw-c', 'vlessUuid': 'uuid-c', 'hy2Password': 'hy-c'},
            'disabled': {'trojanPassword': 'pw-d', 'vlessUuid': 'uuid-d', 'hy2Password': 'hy-d'},
        }
        devs = [
            {'id': 'phone', 'protocols': ['trojan', 'reality', 'hysteria2'], 'active': True},
            {'id': 'capped', 'protocols': ['trojan', 'xhttp', 'reality', 'hysteria2'], 'active': False},
            {'id': 'disabled', 'protocols': ['xhttp'], 'active': False},
        ]
        reconciled = json.loads(a.xray_config(orig_xray, True, devices=devs, secrets_map=secs))
        # Policy user stats enabled
        self.assertTrue(reconciled['policy']['levels']['0']['statsUserUplink'])
        self.assertTrue(reconciled['policy']['levels']['0']['statsUserDownlink'])
        by_tag = {ib['tag']: ib for ib in reconciled['inbounds']}
        # Original default preserved with email='default' and untouched credentials
        trojan_clients = by_tag['trojan-ws-443']['settings']['clients']
        self.assertEqual([c['email'] for c in trojan_clients], ['default', 'phone'])
        self.assertEqual(trojan_clients[0]['password'], 'KEEP-DEFAULT-TROJAN')
        # XHTTP does NOT contain 'phone' (not in phone protocols) or 'capped' or 'disabled', keeps default
        xhttp_clients = by_tag['vless-xhttp-443']['settings']['clients']
        self.assertEqual(xhttp_clients, [{'id': 'KEEP-DEFAULT-UUID', 'email': 'default'}])
        # Reality keeps default + adds phone with inherited flow
        real_clients = by_tag['vless-reality-8443']['settings']['clients']
        self.assertEqual([c['email'] for c in real_clients], ['default', 'phone'])
        self.assertEqual(real_clients[1]['flow'], 'xtls-rprx-vision')

        # Hysteria2 YAML reconciliation preserves default password untouched
        hy2_orig = v12_mod.render_hysteria_config('KEEP-DEFAULT-HY2', 'f' * 32)
        hy2_new = a.render_hysteria_userpass(hy2_orig, {'phone': 'hy-p'})
        parsed_hy2 = a.parse_hysteria_config(hy2_new)
        self.assertEqual(parsed_hy2['userpass'], {'default': 'KEEP-DEFAULT-HY2', 'phone': 'hy-p'})
        self.assertEqual(a.render_hysteria_userpass(hy2_new, {'phone': 'hy-p'}), hy2_new)

        # Per-device usage restart safety across Xray + Hysteria2 and cap trigger
        state = {}
        a.update_device_usage(state, '2026-12-25', xray_users={'phone': [100, 200], 'capped': [a.GB, a.GB]},
                              xray_instance='x1', hy2_users={'phone': [50, 50]}, hy2_instance='h1', now=1000.0)
        # Xray restarts (x2: +[40, 60]), Hysteria2 continues (h1: +[20, 40]) -> [150+60, 250+100] = [210, 350]
        a.update_device_usage(state, '2026-12-25', xray_users={'phone': [40, 60]},
                              xray_instance='x2', hy2_users={'phone': [70, 90]}, hy2_instance='h1', now=1010.0)
        self.assertEqual(state['deviceStats']['phone']['monthly'], [210, 350])
        self.assertAlmostEqual(state['deviceStats']['phone']['upBps'], 6.0)
        self.assertAlmostEqual(state['deviceStats']['phone']['downBps'], 10.0)

        spec_capped = {'id': 'capped', 'label': 'Capped', 'enabled': True, 'protocols': ['trojan'], 'monthlyCapGb': 1.5}
        spec_ok = {'id': 'phone', 'label': 'Phone', 'enabled': True, 'protocols': ['trojan'], 'monthlyCapGb': 10}
        self.assertTrue(a.device_capped(state, spec_capped))
        self.assertFalse(a.device_capped(state, spec_ok))

        # Reconcile passes capped_ids to apply() when sub-device exceeds monthlyCapGb
        agent = a.Agent.__new__(a.Agent)
        agent.local = agent.control = agent.ready = True
        agent.protect = []
        agent.window = a.Window()
        v = view()
        v['proxyDevices'] = [spec_ok, spec_capped]
        agent.state = dict(state, view=v, daily=0, monthly=[0, 0], suspended=False, cappedDevices=[])
        with patch.object(a, 'apply') as mock_apply:
            agent.reconcile(v)
            mock_apply.assert_called_once_with(v, [], False, capped_ids=['capped'])
            self.assertEqual(agent.state['cappedDevices'], ['capped'])

        # build_proxy_devices contains ZERO secrets and accurate infoPath
        devs_stat = a.build_proxy_devices(agent.state, view=v, hy2_online={'default': 1, 'phone': 2})
        serialized = json.dumps(devs_stat)
        self.assertNotIn('KEEP-DEFAULT', serialized)
        self.assertNotIn('pw-p', serialized)
        self.assertEqual(devs_stat[0]['id'], 'default')
        self.assertTrue(devs_stat[0]['isDefault'])
        self.assertEqual(devs_stat[0]['infoPath'], '/root/xray-devices/default.txt')
        self.assertEqual(devs_stat[1]['id'], 'phone')
        self.assertEqual(devs_stat[1]['onlineConns'], 2)
        self.assertFalse(devs_stat[1]['suspendedByCap'])
        self.assertTrue(devs_stat[2]['suspendedByCap'])

    def test_v12_commands_vacuum_journal_and_restart_hysteria(self):
        agent = a.Agent.__new__(a.Agent)
        agent.state = dict(view=view(), suspended=False)
        agent.protect = []
        with patch.object(a, 'run', side_effect=['Vacuuming done', 'Archived and active journals take up 48.2M in the file system.']) as m_run:
            msg = agent.execute({'command': 'vacuum_journal'})
            self.assertEqual(msg, '日志已瘦身，当前占用 48.2M')
            self.assertEqual(m_run.call_args_list[0].args, ('journalctl', '--vacuum-size=50M'))

        with tempfile.TemporaryDirectory() as td:
            hy_path = Path(td) / 'config.yaml'
            with patch.object(a, 'HYSTERIA_CFG', hy_path):
                with self.assertRaises(ValueError):
                    agent.execute({'command': 'restart_hysteria'})
                hy_path.write_text('listen: :8443\n', encoding='utf-8')
                with patch.object(a, 'run') as m_run, patch.object(a, 'active', return_value=True), \
                        patch.object(a.time, 'sleep'):
                    msg = agent.execute({'command': 'restart_hysteria'})
                    self.assertIn('Hysteria2', msg)
                    m_run.assert_called_once_with('systemctl', 'restart', 'hysteria-server')

    def test_v12_enable_stack_renderers(self):
        # 1. render_xray_v12
        orig_xray = json.dumps({
            'inbounds': [
                {'tag': 'trojan-ws-443', 'listen': '127.0.0.1', 'port': 18089, 'protocol': 'trojan',
                 'settings': {'clients': [{'password': 'KEEP-TROJAN-PW'}]},
                 'streamSettings': {'network': 'ws', 'wsSettings': {'path': '/ws/abc123'}}},
                {'tag': 'vless-reality-8443', 'port': 8443, 'protocol': 'vless',
                 'settings': {'clients': [{'id': 'orig-uuid-1234', 'flow': 'xtls-rprx-vision'}], 'decryption': 'none'},
                 'streamSettings': {'network': 'tcp', 'security': 'reality',
                                    'realitySettings': {'dest': 'old.example:443', 'serverNames': ['old.example'],
                                                        'privateKey': 'KEEP-PRIV-KEY', 'shortIds': ['deadbeef']}}},
            ],
            'outbounds': [{'tag': 'direct', 'protocol': 'freedom'}],
            'routing': {'rules': []},
        })
        # Preserves existing custom Reality dest/serverNames by default (never silently overwrites e.g. www.usc.edu)
        upgraded = v12_mod.render_xray_v12(orig_xray, '/xhttp/testpath99')
        self.assertEqual(v12_mod.render_xray_v12(upgraded, '/xhttp/testpath99'), upgraded)
        obj = json.loads(upgraded)
        by_tag = {ib['tag']: ib for ib in obj['inbounds']}
        self.assertEqual(by_tag['trojan-ws-443']['settings']['clients'], [{'password': 'KEEP-TROJAN-PW', 'email': 'default'}])
        self.assertEqual(by_tag['vless-xhttp-443']['port'], 18090)
        self.assertEqual(by_tag['vless-xhttp-443']['settings']['clients'], [{'id': 'orig-uuid-1234', 'email': 'default'}])
        self.assertEqual(by_tag['vless-xhttp-443']['streamSettings']['xhttpSettings'], {'path': '/xhttp/testpath99', 'mode': 'auto'})
        rs = by_tag['vless-reality-8443']['streamSettings']['realitySettings']
        self.assertEqual(rs['dest'], 'old.example:443')
        self.assertEqual(rs['serverNames'], ['old.example'])
        self.assertEqual(rs['maxTimeDiff'], 60000)
        self.assertEqual(rs['privateKey'], 'KEEP-PRIV-KEY')
        self.assertEqual(rs['shortIds'], ['deadbeef'])
        self.assertEqual(by_tag['vless-reality-8443']['streamSettings']['sockopt'],
                         {'tcpKeepAliveIdle': 15, 'tcpKeepAliveInterval': 5})
        # Explicit override still updates dest/serverNames cleanly
        overridden = json.loads(v12_mod.render_xray_v12(
            orig_xray, '/xhttp/testpath99', reality_dest='www.usc.edu:443', reality_sni='www.usc.edu'
        ))
        rs_ov = {ib['tag']: ib for ib in overridden['inbounds']}['vless-reality-8443']['streamSettings']['realitySettings']
        self.assertEqual(rs_ov['dest'], 'www.usc.edu:443')
        self.assertEqual(rs_ov['serverNames'], ['www.usc.edu'])
        self.assertEqual(obj['dns'], {'servers': ['1.1.1.1', '8.8.8.8'], 'queryStrategy': 'UseIPv4'})
        self.assertEqual(obj['outbounds'][0]['settings']['domainStrategy'], 'UseIPv4')
        self.assertTrue(obj['policy']['levels']['0']['statsUserUplink'])
        self.assertTrue(obj['policy']['levels']['0']['statsUserDownlink'])

        # 2. render_common_v12 (uses valid Nginx map literal `<ws_path> proxy;` without `=` and `xhttp;` for XHTTP)
        sample_common = """map $uri $lvt_group {
    default page;
    ~^/api/ api;
}
log_format lvt '$remote_addr\\t$status\\t$lvt_group\\t$upstream_cache_status\\t$body_bytes_sent';
"""
        common_new = v12_mod.render_common_v12(sample_common, '/ws/abc123', '/xhttp/testpath99')
        self.assertIn('/ws/abc123 proxy;', common_new)
        self.assertNotIn('= /ws/abc123', common_new)
        self.assertIn('~^/xhttp/testpath99 xhttp;', common_new)
        self.assertNotIn('~^/xhttp/testpath99 proxy;', common_new)
        self.assertIn(r'$body_bytes_sent\t$upstream_response_time', common_new)
        self.assertEqual(v12_mod.render_common_v12(common_new, '/ws/abc123', '/xhttp/testpath99'), common_new)

        # Upgrading an existing managed block that mapped xhttp -> proxy upgrades cleanly & idempotently
        legacy_managed = common_new.replace('~^/xhttp/testpath99 xhttp;', '~^/xhttp/testpath99 proxy;')
        upgraded_managed = v12_mod.render_common_v12(legacy_managed, '/ws/abc123', '/xhttp/testpath99')
        self.assertEqual(upgraded_managed, common_new)

        # Upgrading a bare unmanaged `~^<xhttp_path> proxy;` line outside markers also upgrades cleanly & idempotently
        legacy_bare = """map $uri $lvt_group {
    default page;
    /ws/abc123 proxy;
    ~^/xhttp/testpath99 proxy;
}
log_format lvt '$remote_addr\\t$status\\t$lvt_group\\t$upstream_cache_status\\t$body_bytes_sent\\t$upstream_response_time';
"""
        upgraded_bare = v12_mod.render_common_v12(legacy_bare, '/ws/abc123', '/xhttp/testpath99')
        self.assertIn('~^/xhttp/testpath99 xhttp;', upgraded_bare)
        self.assertNotIn('~^/xhttp/testpath99 proxy;', upgraded_bare)
        self.assertEqual(v12_mod.render_common_v12(upgraded_bare, '/ws/abc123', '/xhttp/testpath99'), upgraded_bare)

        # 3. extract_ws_path & render_site_v12
        sample_site = """server {
    listen 443 ssl http2;
    server_name cn.lvtushouji.xyz;
    include /etc/nginx/snippets/lvt-guard.conf;

    location = /ws/abc123 {
        include /etc/nginx/snippets/lvt-ws-limit.conf;
        proxy_pass http://127.0.0.1:18089;
        proxy_http_version 1.1;
    }

    location /api/ {
        proxy_pass https://lvtushouji_origin;
    }
}
"""
        self.assertEqual(v12_mod.extract_ws_path(sample_site), '/ws/abc123')
        site_new = v12_mod.render_site_v12(sample_site, '/xhttp/testpath99')
        self.assertIn('# BEGIN LVT_XHTTP', site_new)
        self.assertIn('location ^~ /xhttp/testpath99 {', site_new)
        self.assertIn('listen 443 ssl http2 so_keepalive=15s:5s:3;', site_new)
        self.assertIn('proxy_pass http://127.0.0.1:18090;', site_new)
        self.assertIn('proxy_buffering off;', site_new)
        self.assertIn('proxy_request_buffering off;', site_new)
        self.assertIn('brotli off;', site_new)
        # Inserted right after WS block and before /api/
        self.assertLess(site_new.index('127.0.0.1:18089'), site_new.index('# BEGIN LVT_XHTTP'))
        self.assertLess(site_new.index('# END LVT_XHTTP'), site_new.index('location /api/'))
        self.assertEqual(v12_mod.render_site_v12(site_new, '/xhttp/testpath99'), site_new)

        # 4. render_agent_service_v12 preserves ProtectHome=yes and adds /etc/hysteria
        svc = 'ProtectHome=yes\nReadWritePaths=/etc/nginx/conf.d /etc/nginx/snippets /usr/local/etc/xray /etc/letsencrypt\n'
        svc_new = v12_mod.render_agent_service_v12(svc)
        self.assertIn('ProtectHome=yes', svc_new)
        self.assertIn('/etc/hysteria', svc_new)
        self.assertEqual(v12_mod.render_agent_service_v12(svc_new), svc_new)

    def test_v12_apply_hysteria_rollback_and_zero_secret_report(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            xray_path = root / 'xray.json'
            hy2_path = root / 'config.yaml'
            sec_path = root / 'device-secrets.json'
            dev_dir = root / 'devices'
            snip = root / 'lvt-ws-limit.conf'
            snip.write_text('# unrestricted\n', encoding='utf-8')
            orig_xray = json.dumps({
                'inbounds': [
                    {'tag': 'trojan-ws-443', 'listen': '127.0.0.1', 'port': 18089, 'protocol': 'trojan',
                     'settings': {'clients': [{'password': 'SUPER-SECRET-DEFAULT', 'email': 'default'}]},
                     'streamSettings': {'network': 'ws', 'wsSettings': {'path': '/ws/secret-ws'}}},
                    {'tag': 'vless-reality-8443', 'port': 8443, 'protocol': 'vless',
                     'settings': {'clients': [{'id': '11111111-1111-1111-1111-111111111111', 'flow': 'xtls-rprx-vision', 'email': 'default'}], 'decryption': 'none'}},
                ],
                'routing': {'rules': [{'outboundTag': 'direct'}]},
            })
            orig_hy2 = v12_mod.render_hysteria_config('SUPER-SECRET-HY2', 'a' * 32)
            xray_path.write_text(orig_xray, encoding='utf-8')
            hy2_path.write_text(orig_hy2, encoding='utf-8')

            v = view()
            v['proxyDevices'] = [
                {'id': 'laptop', 'label': 'MacBook', 'enabled': True, 'protocols': ['trojan', 'hysteria2'], 'monthlyCapGb': 30},
            ]
            # Failure inside guard() must roll back BOTH Xray and Hysteria2 YAML cleanly
            with (patch.object(a, 'XRAY', xray_path),
                  patch.object(a, 'HYSTERIA_CFG', hy2_path),
                  patch.object(a, 'DEVICE_SECRETS', sec_path),
                  patch.object(a, 'DEVICES_DIR', dev_dir),
                  patch.object(a, 'PAUSE', root / 'proxy-paused'),
                  patch.object(a, 'nginx_files', return_value={snip: '# unrestricted\n'}),
                  patch.object(a, 'active', return_value=True),
                  patch.object(a, 'test_xray'),
                  patch.object(a, 'set_xray'),
                  patch.object(a, 'set_hysteria') as mock_hy2_svc,
                  patch.object(a, 'guard', side_effect=RuntimeError('iptables boom'))):
                with self.assertRaisesRegex(RuntimeError, 'iptables boom'):
                    a.apply(v, [], False, capped_ids=[])
                self.assertEqual(xray_path.read_text(encoding='utf-8'), orig_xray)
                self.assertEqual(hy2_path.read_text(encoding='utf-8'), orig_hy2)
                self.assertEqual(mock_hy2_svc.call_count, 2)

            # Successful apply updates Xray, Hysteria2, local 0600 secrets & URI files
            with (patch.object(a, 'XRAY', xray_path),
                  patch.object(a, 'HYSTERIA_CFG', hy2_path),
                  patch.object(a, 'DEVICE_SECRETS', sec_path),
                  patch.object(a, 'DEVICES_DIR', dev_dir),
                  patch.object(a, 'PAUSE', root / 'proxy-paused'),
                  patch.object(a, 'NGINX_SITE', root / 'missing-site'),
                  patch.object(a, 'nginx_files', return_value={snip: '# unrestricted\n'}),
                  patch.object(a, 'active', return_value=True),
                  patch.object(a, 'test_xray'),
                  patch.object(a, 'set_xray'),
                  patch.object(a, 'set_hysteria'),
                  patch.object(a, 'guard')):
                a.apply(v, [], False, capped_ids=[])
            self.assertTrue((dev_dir / 'default.txt').exists())
            self.assertTrue((dev_dir / 'laptop.txt').exists())
            hy2_parsed = a.parse_hysteria_config(hy2_path.read_text(encoding='utf-8'))
            self.assertIn('laptop', hy2_parsed['userpass'])
            self.assertEqual(hy2_parsed['userpass']['default'], 'SUPER-SECRET-HY2')

            # Agent.report() emits full v1.2 payload with ZERO secrets
            agent = a.Agent.__new__(a.Agent)
            agent.state_lock = a.threading.RLock()
            agent.state = {'view': v, 'monthly': [a.GB, 2 * a.GB], 'daily': a.GB, 'suspended': False}
            agent.window = a.Window()
            agent.window.add('203.0.113.5\t200\tapi\tMISS\t200\t0.045')
            agent.before = (0.0, 100, 90, 0, 0)
            agent.prev_client_bytes = {}
            agent.errors = set()
            agent.control = agent.local = True
            fake_host = {'hostname': 'us-9929', 'uptimeSec': 999, 'load1': 0.1, 'load5': 0.1, 'load15': 0.1,
                         'cpuPct': 5.0, 'memTotalMb': 2048, 'memUsedMb': 400, 'swapUsedMb': 0,
                         'diskTotalGb': 40.0, 'diskUsedGb': 10.0, 'netRxBps': 100.0, 'netTxBps': 200.0}
            with (patch.object(a, 'XRAY', xray_path),
                  patch.object(a, 'HYSTERIA_CFG', hy2_path),
                  patch.object(a, 'sample_end', return_value=(3.0, 130, 115, 300, 600)),
                  patch.object(a, 'host', return_value=fake_host),
                  patch.object(a, 'connections_detail', return_value={'total': 2, 'unique_ips': 1, 'ws_conns': 1, 'reality_conns': 0, 'by_tag': {'trojan-ws-443': 1, 'hysteria2-8443': 1}}),
                  patch.object(a, 'ssh_failures', return_value=a.Counter()),
                  patch.object(a, 'query_hysteria_online', return_value={'laptop': 1}),
                  patch.object(a, 'collect_active_clients', return_value=([{'ip': '203.0.113.5', 'channels': ['trojan'], 'conns': 1, 'proxyConns': 1, 'webConns': 0, 'rxBps': 0.0, 'txBps': 0.0, 'bytesIn': 100, 'bytesOut': 200, 'rttMs': 150.0, 'retrans': 0, 'lastSeen': a.iso()}], 10)),
                  patch.object(a, 'vnstat', return_value=None),
                  patch.object(a, 'certificate', return_value=80),
                  patch.object(a, 'stub', return_value=5),
                  patch.object(a, 'disk_hotspots', return_value={'cacheDirMb': 10.0, 'journalMb': 40.0}),
                  patch.object(a, 'services_status', return_value=[{'name': 'hysteria-server', 'active': True, 'restarts': 0}]),
                  patch.object(a, 'recent_errors', return_value=[]),
                  patch.object(a, 'collect_line_health', return_value={'cake': None, 'clientRttP50Ms': 150.0, 'clientRttP95Ms': 150.0, 'retransRatePct': 0.0, 'probes': []}),
                  patch.object(a, 'collect_top_processes', return_value=[{'pid': 1, 'name': 'xray', 'memMb': 42.0, 'cpuPct': 1.2}]),
                  patch.object(a, 'collect_ssh_audit', return_value=([], [])),
                  patch.object(a, 'active', return_value=True),
                  patch.object(a, 'run', return_value='Status: active')):
                rep = agent.report()
            self.assertEqual(rep['agentVersion'], '1.2.0')
            self.assertEqual(rep['nginx']['window']['upstreamLatency']['samples'], 1)
            self.assertTrue(rep['proxy']['hysteriaActive'])
            self.assertEqual(rep['proxy']['hysteriaPort'], 8443)
            self.assertEqual([d['id'] for d in rep['proxy']['devices']], ['default', 'laptop'])
            self.assertEqual(len(rep['activeClients']), 1)
            self.assertEqual(len(rep['recentClients']), 1)
            self.assertEqual(rep['processes'][0]['name'], 'xray')
            dumped = json.dumps(rep)
            self.assertNotIn('SUPER-SECRET-DEFAULT', dumped)
            self.assertNotIn('SUPER-SECRET-HY2', dumped)
            self.assertNotIn(hy2_parsed['userpass']['laptop'], dumped)

    def test_v12_audit_443_hard_gate_sse_and_xhttp_classification(self):
        now = 1_750_000_200.0
        # 1. trojan_conns=0, xhttp_conns=0 + live SSE IP with 113KB out / 1.7KB in -> strictly ['web'], NEVER 'trojan'
        ss_sse_only = (
            '0 0 [::ffff:198.51.100.10]:443 [::ffff:126.129.24.56]:52001 users:(("nginx",pid=100,fd=12))\n'
            '\t bbr rtt:145.0/4.0 bytes_sent:115712 bytes_received:1740 segs_out:95 busy:45000ms\n'
        )
        clients = a.parse_ss_clients(
            ss_sse_only,
            proxy_ip_seen={'126.129.24.56': now - 30},  # even stale proxy log must be gated!
            web_ip_seen={},
            prev_bytes_map={},
            now=now,
            trojan_conns=0,
            xhttp_conns=0,
            live_sse_ips={'126.129.24.56'},
        )
        self.assertEqual(len(clients), 1)
        self.assertEqual(clients[0]['ip'], '126.129.24.56')
        self.assertEqual(clients[0]['channels'], ['web'])
        self.assertEqual(clients[0]['proxyConns'], 0)
        self.assertEqual(clients[0]['webConns'], 1)

        # 2. SSE IP while ANOTHER user has active Trojan (trojan_conns=1, xhttp_conns=0):
        #    SSE socket (tiny bytes_in ~1.7KB, huge bytes_out 113KB, busy 45s) stays strictly ['web']!
        ss_sse_plus_other = (
            ss_sse_only
            + '0 0 198.51.100.10:443 203.0.113.50:53000 users:(("nginx",pid=100,fd=13))\n'
            '\t bbr rtt:155.0/3.0 bytes_sent:200000 bytes_received:50000 segs_out:180 busy:20000ms\n'
        )
        clients2 = a.parse_ss_clients(
            ss_sse_plus_other,
            proxy_ip_seen={},
            web_ip_seen={},
            prev_bytes_map={},
            now=now,
            trojan_conns=1,
            xhttp_conns=0,
            live_sse_ips={'126.129.24.56'},
        )
        by_ip2 = {c['ip']: c for c in clients2}
        self.assertEqual(by_ip2['126.129.24.56']['channels'], ['web'])
        self.assertEqual(by_ip2['126.129.24.56']['proxyConns'], 0)
        self.assertEqual(by_ip2['126.129.24.56']['webConns'], 1)
        self.assertEqual(by_ip2['203.0.113.50']['channels'], ['trojan'])
        self.assertEqual(by_ip2['203.0.113.50']['proxyConns'], 1)

        # 3. trojan_conns=0, xhttp_conns=1 -> active 443 proxy classified as ['xhttp'], NEVER 'trojan'
        ss_xhttp = (
            '0 0 198.51.100.10:443 203.0.113.60:54001 users:(("nginx",pid=100,fd=14))\n'
            '\t bbr rtt:160.0/3.0 bytes_sent:300000 bytes_received:40000 segs_out:240\n'
            '0 0 198.51.100.10:443 203.0.113.61:54002 users:(("nginx",pid=100,fd=15))\n'
            '\t bbr rtt:162.0/3.0 bytes_sent:120000 bytes_received:25000 segs_out:100\n'
        )
        clients3 = a.parse_ss_clients(
            ss_xhttp,
            proxy_ip_seen={'203.0.113.60': now - 20},  # legacy proxy log group -> still mapped to xhttp
            web_ip_seen={},
            prev_bytes_map={},
            now=now,
            trojan_conns=0,
            xhttp_conns=1,
            live_sse_ips=set(),
        )
        by_ip3 = {c['ip']: c for c in clients3}
        self.assertEqual(by_ip3['203.0.113.60']['channels'], ['xhttp'])
        self.assertEqual(by_ip3['203.0.113.61']['channels'], ['xhttp'])
        self.assertNotIn('trojan', by_ip3['203.0.113.60']['channels'])
        self.assertNotIn('trojan', by_ip3['203.0.113.61']['channels'])

        # 4. Both trojan_conns>0 and xhttp_conns>0: Window.add separates xhttp_ips from proxy_ips cleanly
        w = a.Window()
        w.add('203.0.113.70\t200\txhttp\t-\t50000\t12.0', now=now - 10)
        w.add('203.0.113.71\t101\tproxy\t-\t50000\t12.0', now=now - 10)
        self.assertIn('203.0.113.70', w.xhttp_ips)
        self.assertNotIn('203.0.113.70', w.proxy_ips)
        self.assertIn('203.0.113.71', w.proxy_ips)
        ss_both = (
            '0 0 198.51.100.10:443 203.0.113.70:55001\n\t bbr bytes_sent:80000 bytes_received:20000\n'
            '0 0 198.51.100.10:443 203.0.113.71:55002\n\t bbr bytes_sent:80000 bytes_received:20000\n'
            '0 0 198.51.100.10:443 203.0.113.72:55003\n\t bbr bytes_sent:80000 bytes_received:20000\n'
        )
        clients4 = a.parse_ss_clients(
            ss_both, w.proxy_ips, w.web_ips, {}, now,
            xhttp_ip_seen=w.xhttp_ips, trojan_conns=1, xhttp_conns=1,
        )
        by_ip4 = {c['ip']: c for c in clients4}
        self.assertEqual(by_ip4['203.0.113.70']['channels'], ['xhttp'])
        self.assertEqual(by_ip4['203.0.113.71']['channels'], ['trojan'])
        self.assertEqual(by_ip4['203.0.113.72']['channels'], ['trojan'])

    def test_v12_audit_filter_empty_8443_and_unauth_ssh_scans(self):
        now = 1_750_000_300.0
        ss_scans = (
            # Empty 8443 port scan (0 bytes in / 0 bytes out) -> MUST be skipped
            '0 0 198.51.100.10:8443 198.51.100.200:41000 users:(("xray",pid=200,fd=10))\n'
            '\t bbr rtt:80.0/2.0 bytes_sent:0 bytes_received:0\n'
            # Real 8443 Reality session -> kept
            '0 0 198.51.100.10:8443 203.0.113.15:42000 users:(("xray",pid=200,fd=11))\n'
            '\t bbr rtt:140.0/2.0 bytes_sent:50000 bytes_received:12000\n'
            # Unauthenticated SSH brute-force handshake (~1KB/1KB, not in trusted_ssh_ips) -> MUST be skipped
            '0 0 198.51.100.10:22 192.0.2.99:51111 users:(("sshd",pid=301,fd=4))\n'
            '\t cubic rtt:200.0/5.0 bytes_sent:1000 bytes_received:1000\n'
            # Authenticated SSH session from trusted_ssh_ips (even with small bytes) -> kept
            '0 0 198.51.100.10:22 203.0.113.5:52222 users:(("sshd",pid=302,fd=4))\n'
            '\t cubic rtt:120.0/2.0 bytes_sent:1500 bytes_received:900\n'
            # Heavy established SSH session (>= 16KB transfer) -> kept even if not in list
            '0 0 198.51.100.10:22 203.0.113.8:53333 users:(("sshd",pid=303,fd=4))\n'
            '\t cubic rtt:115.0/2.0 bytes_sent:12000 bytes_received:6000\n'
        )
        trusted = a._trusted_ssh_ips(
            [{'user': 'root', 'tty': 'pts/0', 'ip': '203.0.113.5', 'since': '2026-12-25 18:00'}],
            [{'user': 'root', 'ip': '198.51.100.9', 'method': 'publickey', 'at': '2026-12-25T17:00:00+00:00'}],
        )
        clients = a.parse_ss_clients(ss_scans, {}, {}, {}, now, trusted_ssh_ips=trusted)
        by_ip = {c['ip']: c for c in clients}
        self.assertNotIn('198.51.100.200', by_ip)
        self.assertNotIn('192.0.2.99', by_ip)
        self.assertEqual(by_ip['203.0.113.15']['channels'], ['reality'])
        self.assertEqual(by_ip['203.0.113.5']['channels'], ['ssh'])
        self.assertEqual(by_ip['203.0.113.8']['channels'], ['ssh'])

    def test_v12_audit_hysteria_totals_cap_and_unique_ips(self):
        # State with Xray (0.018 GB today, 0.2/0.8 GB month) + Hysteria2 (0.085 GB today, 0.3/0.7 GB month)
        xray_daily = int(0.018 * a.GB)
        hy2_daily = int(0.085 * a.GB)
        state = {
            'month': '2026-12',
            'day': '2026-12-25',
            'monthly': [int(0.2 * a.GB), int(0.8 * a.GB)],
            'daily': xray_daily,
            'suspended': False,
            'inbounds': {
                'trojan-ws-443': {'month': '2026-12', 'day': '2026-12-25', 'monthly': [int(0.1 * a.GB), int(0.3 * a.GB)], 'daily': int(0.008 * a.GB)},
                'vless-xhttp-443': {'month': '2026-12', 'day': '2026-12-25', 'monthly': [int(0.1 * a.GB), int(0.5 * a.GB)], 'daily': int(0.010 * a.GB)},
                'hysteria2-8443': {'month': '2026-12', 'day': '2026-12-25', 'monthly': [int(0.3 * a.GB), int(0.7 * a.GB)], 'daily': hy2_daily},
            },
        }
        up, down, daily = a.proxy_totals_bytes(state)
        self.assertAlmostEqual(daily / a.GB, 0.103, places=3)
        self.assertAlmostEqual(up / a.GB, 0.5, places=3)
        self.assertAlmostEqual(down / a.GB, 1.5, places=3)

        # capped() triggers when Xray + Hysteria2 exceeds dailyCapGb / monthlyCapGb
        p_cfg = dict(view()['proxy'], dailyCapGb=0.1, monthlyCapGb=10)
        self.assertTrue(a.capped(state, p_cfg))
        p_cfg_month = dict(view()['proxy'], dailyCapGb=10, monthlyCapGb=1.9)
        self.assertTrue(a.capped(state, p_cfg_month))
        p_cfg_ok = dict(view()['proxy'], dailyCapGb=1, monthlyCapGb=5)
        self.assertFalse(a.capped(state, p_cfg_ok))

        # count_proxy_unique_ips reflects XHTTP/Trojan activeClients and Hysteria2 floor
        now_iso = a.iso()
        xhttp_clients = [
            {'ip': '203.0.113.10', 'channels': ['xhttp'], 'conns': 1, 'proxyConns': 1, 'webConns': 0,
             'rxBps': 0.0, 'txBps': 0.0, 'bytesIn': 1000, 'bytesOut': 2000, 'rttMs': 150.0, 'retrans': 0, 'lastSeen': now_iso},
            {'ip': '126.129.24.56', 'channels': ['web'], 'conns': 1, 'proxyConns': 0, 'webConns': 1,
             'rxBps': 0.0, 'txBps': 0.0, 'bytesIn': 1700, 'bytesOut': 115000, 'rttMs': 140.0, 'retrans': 0, 'lastSeen': now_iso},
        ]
        self.assertEqual(a.count_proxy_unique_ips(xhttp_clients, hy2_online={}), 1)
        self.assertEqual(a.count_proxy_unique_ips([{'ip': '126.129.24.56', 'channels': ['web']}], hy2_online={'default': 2}), 1)
        self.assertEqual(a.count_proxy_unique_ips([{'ip': '126.129.24.56', 'channels': ['web']}], hy2_online={'default': 0}), 0)

        # Verify Agent.report() and LiveSampler._sample_live() both include Hysteria2 totals & uniqueIps
        agent = a.Agent.__new__(a.Agent)
        agent.state_lock = a.threading.RLock()
        agent.state = dict(state, view=view())
        agent.window = a.Window()
        agent.before = (0.0, 100, 90, 0, 0)
        agent.prev_client_bytes = {}
        agent.live_sampler = None
        agent.errors = set()
        agent.control = agent.local = True
        fake_host = {'hostname': 'us-9929', 'uptimeSec': 999, 'load1': 0.1, 'load5': 0.1, 'load15': 0.1,
                     'cpuPct': 5.0, 'memTotalMb': 2048, 'memUsedMb': 400, 'swapUsedMb': 0,
                     'diskTotalGb': 40.0, 'diskUsedGb': 10.0, 'netRxBps': 100.0, 'netTxBps': 200.0}
        with tempfile.TemporaryDirectory() as td:
            hy_path = Path(td) / 'config.yaml'
            hy_path.write_text('listen: :8443\n', encoding='utf-8')
            log_path = Path(td) / 'lvt-access.log'
            log_path.write_text('', encoding='utf-8')
            today = dt.date.today().isoformat()
            agent.state['day'] = today
            agent.state['month'] = today[:7]
            for rec in agent.state['inbounds'].values():
                rec['day'] = today
                rec['month'] = today[:7]
            from contextlib import ExitStack
            patches = [
                patch.object(a, 'XRAY', Path(td) / 'missing-xray.json'),
                patch.object(a, 'HYSTERIA_CFG', hy_path),
                patch.object(a, 'LOG', log_path),
                patch.object(a, 'sample_end', return_value=(3.0, 130, 115, 300, 600)),
                patch.object(a, 'cpu_net', side_effect=[(10.0, 100, 90, 0, 0), (10.2, 110, 95, 100, 200)]),
                patch.object(a, 'host', return_value=fake_host),
                patch.object(a, 'connections_detail', return_value={'total': 2, 'unique_ips': 0, 'ws_conns': 0, 'xhttp_conns': 1, 'reality_conns': 0, 'hy2_conns': 1, 'by_tag': {'vless-xhttp-443': 1, 'hysteria2-8443': 1}}),
                patch.object(a, 'ssh_failures', return_value=a.Counter()),
                patch.object(a, 'query_hysteria_online', return_value={'default': 1}),
                patch.object(a, 'query_xray_stats', return_value=None),
                patch.object(a, 'query_hysteria_traffic', return_value=None),
                patch.object(a, 'vnstat', return_value=None),
                patch.object(a, 'certificate', return_value=80),
                patch.object(a, 'stub', return_value=5),
                patch.object(a, 'disk_hotspots', return_value={'cacheDirMb': 10.0, 'journalMb': 40.0}),
                patch.object(a, 'services_status', return_value=[]),
                patch.object(a, 'recent_errors', return_value=[]),
                patch.object(a, 'collect_line_health', return_value=None),
                patch.object(a, 'collect_top_processes', return_value=[]),
                patch.object(a, 'collect_ssh_audit', return_value=([{'user': 'root', 'tty': 'pts/0', 'ip': '203.0.113.5', 'since': 'now'}], [])),
                patch.object(a, 'active', return_value=True),
                patch.object(a, 'run', return_value='Status: active'),
            ]
            with ExitStack() as stack:
                for p in patches:
                    stack.enter_context(p)
                mock_collect = stack.enter_context(patch.object(a, 'collect_active_clients', return_value=(xhttp_clients, 10)))
                rep = agent.report()
                sampler = a.LiveSampler(agent=agent, interval_sec=2)
                sampler._live_sse_ips['126.129.24.56'] = 1
                live_frame = sampler._sample_live()
                live_kwargs = mock_collect.call_args_list[-1].kwargs
        self.assertEqual(rep['proxy']['uniqueIps'], 1)
        self.assertAlmostEqual(rep['proxy']['todayGb'], 0.103, places=3)
        self.assertAlmostEqual(rep['proxy']['monthUpGb'], 0.5, places=3)
        self.assertAlmostEqual(rep['proxy']['monthDownGb'], 1.5, places=3)
        self.assertEqual(live_frame['proxy']['uniqueIps'], 1)
        self.assertAlmostEqual(live_frame['proxy']['todayGb'], 0.103, places=3)
        self.assertAlmostEqual(live_frame['proxy']['monthUpGb'], 0.5, places=3)
        self.assertAlmostEqual(live_frame['proxy']['monthDownGb'], 1.5, places=3)
        self.assertEqual(live_kwargs['trojan_conns'], 0)
        self.assertEqual(live_kwargs['xhttp_conns'], 1)
        self.assertEqual(live_kwargs['live_sse_ips'], {'126.129.24.56'})
        self.assertEqual(live_kwargs['trusted_ssh_ips'], {'203.0.113.5'})

    def test_v12_audit_live_sse_ip_refcount_tracking(self):
        secret = 'r' * 48
        sampler = a.LiveSampler(
            interval_sec=0.05,
            max_clients=3,
            sample_fn=lambda: {'t': int(time.time() * 1000), 'sseIps': sorted(sampler.get_live_sse_ips())},
        )
        srv = a.LiveSseServer(lambda: secret, sampler=sampler, host='127.0.0.1', port=0).start()
        try:
            exp_ms = int(time.time() * 1000) + 60_000
            tok = make_live_token(secret, 'https://cn.lvtushouji.xyz', exp_ms)
            hdrs = {
                'Origin': 'https://cn.lvtushouji.xyz',
                'Authorization': 'Bearer ' + tok,
                'X-Forwarded-For': '126.129.24.56, 127.0.0.1',
            }
            c1 = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
            c2 = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
            r1 = r2 = None
            try:
                c1.request('GET', '/stream', headers=hdrs)
                r1 = c1.getresponse()
                self.assertEqual(r1.status, 200)
                line = r1.fp.readline().decode('utf-8')
                frame = json.loads(line[6:])
                self.assertEqual(frame['sseIps'], ['126.129.24.56'])

                # Second tab from same IP increments refcount
                c2.request('GET', '/stream', headers=hdrs)
                r2 = c2.getresponse()
                self.assertEqual(r2.status, 200)
                self.assertEqual(sampler.get_live_sse_ips(), {'126.129.24.56'})

                # Close first tab -> IP MUST remain tracked while second tab is open
                r1.close()
                c1.close()
                r1 = None
                for _ in range(30):
                    if sampler.active_clients == 1:
                        break
                    time.sleep(0.05)
                self.assertEqual(sampler.active_clients, 1)
                self.assertEqual(sampler.get_live_sse_ips(), {'126.129.24.56'})
            finally:
                if r1 is not None:
                    r1.close()
                if r2 is not None:
                    r2.close()
                c1.close()
                c2.close()
            for _ in range(30):
                if sampler.active_clients == 0:
                    break
                time.sleep(0.05)
            self.assertEqual(sampler.active_clients, 0)
            # Grace TTL keeps recently-closed SSE IP protected against keepalive Trojan false positives
            self.assertEqual(sampler.get_live_sse_ips(), {'126.129.24.56'})
            self.assertEqual(sampler.get_live_sse_ips(grace_sec=0.0), set())
            self.assertEqual(sampler.get_live_sse_ips(now=time.monotonic() + 121.0), set())
        finally:
            srv.close()

    def test_v12_audit_hysteria_tx_rx_direction_and_conntrack_peers(self):
        # 1. Hysteria2 TrafficLogger uses client perspective: tx=uplink, rx=downlink
        with tempfile.TemporaryDirectory() as td:
            hy_path = Path(td) / 'config.yaml'
            hy_path.write_text('listen: :8443\ntrafficStats:\n  listen: 127.0.0.1:19999\n  secret: "s"\n', encoding='utf-8')
            with (patch.object(a, 'HYSTERIA_CFG', hy_path),
                  patch.object(a, 'active', return_value=True),
                  patch.object(a, 'run', return_value='hy-inv-1'),
                  patch.object(a, 'query_hysteria_api', return_value={'default': {'tx': 12345, 'rx': 98765}})):
                inst, totals, per_user = a.query_hysteria_traffic()
            self.assertEqual(inst, 'hy-inv-1')
            self.assertEqual(totals, [12345, 98765])
            self.assertEqual(per_user['default'], [12345, 98765])

        # 2. nf_conntrack UDP peer parser: only [ASSURED] global IPs matching dport
        conntrack_sample = '\n'.join([
            'ipv4     2 udp      17 112 src=110.229.3.239 dst=10.8.14.2 sport=16529 dport=8443 src=10.8.14.2 dst=110.229.3.239 sport=8443 dport=16529 [ASSURED] mark=0 zone=0 use=2',
            'ipv4     2 udp      17 24 src=198.51.100.77 dst=10.8.14.2 sport=15581 dport=8443 src=10.8.14.2 dst=198.51.100.77 sport=8443 dport=15581 mark=0 zone=0 use=2',
            'ipv4     2 udp      17 112 src=192.168.1.5 dst=10.8.14.2 sport=12345 dport=8443 src=10.8.14.2 dst=192.168.1.5 sport=8443 dport=12345 [ASSURED] mark=0 zone=0 use=2',
            'ipv4     2 udp      17 112 src=203.0.113.50 dst=10.8.14.2 sport=55555 dport=443 src=10.8.14.2 dst=203.0.113.50 sport=443 dport=55555 [ASSURED] mark=0 zone=0 use=2',
            'ipv4     2 tcp      6 431999 ESTABLISHED src=203.0.113.60 dst=10.8.14.2 sport=44444 dport=8443 [ASSURED]',
        ])
        self.assertEqual(a.parse_conntrack_udp_peers(conntrack_sample, 8443), {'110.229.3.239': 1})

        with tempfile.TemporaryDirectory() as td:
            ct_path = Path(td) / 'nf_conntrack'
            ct_path.write_text(conntrack_sample, encoding='utf-8')
            # Hard-gated: 0 online Hysteria2 users -> None
            self.assertIsNone(a.collect_hysteria_udp_peers({}, port=8443, conntrack_path=ct_path))
            self.assertIsNone(a.collect_hysteria_udp_peers({'default': 0}, port=8443, conntrack_path=ct_path))
            # Single online user -> attributes deviceIds=['default']
            peers_one = a.collect_hysteria_udp_peers({'default': 1}, port=8443, conntrack_path=ct_path)
            self.assertEqual(peers_one, {'110.229.3.239': {'conns': 1, 'deviceIds': ['default']}})
            # Multiple online users -> omits ambiguous deviceIds
            peers_multi = a.collect_hysteria_udp_peers({'default': 1, 'phone': 1}, port=8443, conntrack_path=ct_path)
            self.assertEqual(peers_multi, {'110.229.3.239': {'conns': 1}})

    def test_v12_audit_default_device_xray_conns_totals_and_udp_guard(self):
        # 1. Default device gets xray_conns + hy2_online when no active sub-devices exist,
        #    and aligns monthly/daily baseline with proxy totals when only default has usage.
        state = {
            'month': '2026-12',
            'day': '2026-12-25',
            'monthly': [10 * a.GB, 20 * a.GB],
            'daily': 2 * a.GB,
            'deviceStats': {
                'default': {'month': '2026-12', 'day': '2026-12-25', 'monthly': [a.GB, a.GB], 'daily': a.GB},
            },
        }
        v_only_default = view()
        with patch.object(a, '_xray_has_tag', return_value=False), \
                patch.object(a, 'HYSTERIA_CFG', Path('/nonexistent/hy2.yaml')):
            devs = a.build_proxy_devices(state, view=v_only_default, hy2_online={'default': 1}, xray_conns=7)
        self.assertEqual(devs[0]['onlineConns'], 8)
        self.assertAlmostEqual(devs[0]['monthUpGb'], 10.0)
        self.assertAlmostEqual(devs[0]['monthDownGb'], 20.0)
        self.assertAlmostEqual(devs[0]['todayGb'], 2.0)

        # With an enabled sub-device, default onlineConns does not over-claim shared Xray sockets
        v_with_sub = view()
        v_with_sub['proxyDevices'] = [
            {'id': 'phone', 'label': 'Phone', 'enabled': True, 'protocols': ['trojan'], 'monthlyCapGb': 0},
        ]
        state['deviceStats']['phone'] = {'month': '2026-12', 'day': '2026-12-25', 'monthly': [a.GB, 0], 'daily': a.GB}
        with patch.object(a, '_xray_has_tag', return_value=False), \
                patch.object(a, 'HYSTERIA_CFG', Path('/nonexistent/hy2.yaml')):
            devs2 = a.build_proxy_devices(state, view=v_with_sub, hy2_online={'default': 1, 'phone': 2}, xray_conns=7)
        self.assertEqual(devs2[0]['onlineConns'], 1)
        self.assertAlmostEqual(devs2[0]['monthUpGb'], 1.0)
        self.assertEqual(devs2[1]['onlineConns'], 2)

        # 2. connections_detail reuses pre-fetched hy2_online without re-querying Hysteria API
        with tempfile.TemporaryDirectory() as td:
            hy_path = Path(td) / 'config.yaml'
            hy_path.write_text('listen: :8443\n', encoding='utf-8')
            with (patch.object(a, 'HYSTERIA_CFG', hy_path),
                  patch.object(a, '_xray_has_tag', return_value=False),
                  patch.object(a, 'run', side_effect=['', '']),
                  patch.object(a, 'query_hysteria_online') as mock_hy2):
                detail = a.connections_detail(hy2_online={'default': 2})
            self.assertEqual(detail['hy2_conns'], 2)
            self.assertEqual(detail['total'], 2)
            mock_hy2.assert_not_called()

            # 3. rules_for adds UDP 8443 rules when Hysteria2 config exists
            v_acl = view()
            v_acl['proxy']['allowedCidrs'] = ['198.51.100.1']
            with patch.object(a, 'HYSTERIA_CFG', hy_path):
                rules = a.rules_for(v_acl, ['192.0.2.9'], ['127.0.0.0/8'])
            self.assertIn('-p udp --dport 8443 -s 192.0.2.9/32 -j DROP', rules)
            self.assertIn('-p udp --dport 8443 -s 198.51.100.1/32 -j RETURN', rules)
            self.assertIn('-p udp --dport 8443 -j DROP', rules)
            self.assertNotIn('22', ''.join(rules))

    def test_v12_zombie_socket_eviction_and_true_last_seen(self):
        now = 1_750_000_500.0
        ss_raw = '\n'.join([
            # 1. Dead 28-minute idle XHTTP client on :443 + loopback :18090 -> MUST be excluded!
            '0 0 10.8.14.2:443 110.229.3.239:16347 users:(("nginx",pid=100,fd=16))',
            '\t bbr rtt:176.7/31.2 bytes_sent:3881 bytes_received:2450 segs_out:8 lastsnd:1705264 lastrcv:1705092 lastack:1705092',
            '0 0 127.0.0.1:18090 127.0.0.1:58232 users:(("xray",pid=200,fd=26))',
            '\t bbr rtt:0.02/0.01 bytes_sent:1121 bytes_received:573 segs_out:2 lastsnd:1705264 lastrcv:1705264 lastack:1705264',
            # 2. Unplugged-cable Reality socket actively stalling (curr_retrans=4, lastack=11s) -> MUST be excluded!
            '0 0 [::ffff:10.8.14.2]:8443 [::ffff:198.51.100.50]:50001 users:(("xray",pid=200,fd=30))',
            '\t bbr rtt:190.0/10.0 bytes_sent:50000 bytes_received:10000 segs_out:40 retrans:4/8 lastsnd:12000 lastrcv:15000 lastack:11000',
            # 3. Unplugged-cable socket with stuck Send-Q > 0 and lastack=14s -> MUST be excluded!
            '0 4096 [::ffff:10.8.14.2]:8443 [::ffff:198.51.100.51]:50002 users:(("xray",pid=200,fd=31))',
            '\t bbr rtt:185.0/10.0 bytes_sent:60000 bytes_received:12000 segs_out:50 retrans:1/2 lastsnd:14000 lastrcv:20000 lastack:14000',
            # 4. Healthy idle keepalive client (lastrcv=120s ago, BUT keepalive ACK reset lastack=6s ago!) -> MUST be kept with lastSeen = now - 6s!
            '0 0 [::ffff:10.8.14.2]:8443 [::ffff:203.0.113.20]:50003 users:(("xray",pid=200,fd=32))',
            '\t bbr rtt:160.0/5.0 bytes_sent:80000 bytes_received:20000 segs_out:70 retrans:0/0 lastsnd:120000 lastrcv:120000 lastack:6000',
        ])
        with patch.object(a, '_xray_has_tag', return_value=True), \
                patch.object(a, 'HYSTERIA_CFG', Path('/nonexistent/hy2.yaml')):
            detail = a.connections_detail(hy2_online={}, ss_raw=ss_raw)
        self.assertEqual(detail['xhttp_conns'], 0)
        self.assertEqual(detail['reality_conns'], 1)
        self.assertEqual(detail['total'], 1)

        clients = a.parse_ss_clients(
            ss_raw, {}, {}, {}, now,
            trojan_conns=detail['ws_conns'], xhttp_conns=detail['xhttp_conns'],
        )
        self.assertEqual([c['ip'] for c in clients], ['203.0.113.20'])
        self.assertEqual(clients[0]['channels'], ['reality'])
        self.assertEqual(clients[0]['lastSeen'], a.iso(now - 6.0))

        # ensure_hysteria_quic_timeout is idempotent
        hy_old = 'listen: :8443\nbandwidth:\n  up: 100 mbps\n'
        hy_new = v12_mod.ensure_hysteria_quic_timeout(hy_old, '20s')
        self.assertIn('maxIdleTimeout: 20s', hy_new)
        self.assertEqual(v12_mod.ensure_hysteria_quic_timeout(hy_new, '20s'), hy_new)

    def test_v12_device_rotation_expiry_direct_export_and_instant_sync(self):
        # 1. Key rotation via keyVersion increment
        spec_v1 = {
            'id': 'phone', 'label': 'My iPhone', 'enabled': True,
            'protocols': ['reality', 'hysteria2'], 'monthlyCapGb': 50,
            'note': 'daily', 'keyVersion': 1,
        }
        secs1, ch1 = a.ensure_device_secrets([spec_v1], {})
        self.assertTrue(ch1)
        self.assertEqual(secs1['phone']['keyVersion'], 1)
        # Re-running at same keyVersion keeps credentials stable
        secs1b, ch1b = a.ensure_device_secrets([spec_v1], secs1)
        self.assertFalse(ch1b)
        self.assertEqual(secs1b['phone'], secs1['phone'])
        # Incrementing keyVersion rotates all 3 credentials
        spec_v2 = dict(spec_v1, keyVersion=2)
        secs2, ch2 = a.ensure_device_secrets([spec_v2], secs1)
        self.assertTrue(ch2)
        self.assertEqual(secs2['phone']['keyVersion'], 2)
        self.assertNotEqual(secs2['phone']['trojanPassword'], secs1['phone']['trojanPassword'])
        self.assertNotEqual(secs2['phone']['vlessUuid'], secs1['phone']['vlessUuid'])
        self.assertNotEqual(secs2['phone']['hy2Password'], secs1['phone']['hy2Password'])

        # 2. Expiration helper + validate() acceptance + build_proxy_devices fields
        past_iso = '2025-01-01T00:00:00Z'
        future_iso = '2099-01-01T00:00:00Z'
        self.assertTrue(a.device_expired({'expiresAt': past_iso}, now=1_750_000_000.0))
        self.assertFalse(a.device_expired({'expiresAt': future_iso}, now=1_750_000_000.0))
        self.assertFalse(a.device_expired({}, now=1_750_000_000.0))

        v = view()
        v['proxyDevices'] = [dict(spec_v2, expiresAt=past_iso)]
        a.validate(v)
        with patch.object(a, '_xray_has_tag', return_value=False), \
                patch.object(a, 'HYSTERIA_CFG', Path('/nonexistent/hy2.yaml')):
            devs = a.build_proxy_devices({'view': v}, view=v)
        self.assertEqual(devs[1]['keyVersion'], 2)
        self.assertEqual(devs[1]['expiresAt'], past_iso)
        self.assertTrue(devs[1]['expired'])

        # 3. Direct VPS /device export (GET dev1.) + replay rejection + instant sync trigger (POST sync1.)
        secret = 'k' * 48
        origin = 'https://lvtushouji.xyz'
        priv_b64 = a.base64.urlsafe_b64encode(bytes(range(1, 33))).rstrip(b'=').decode('ascii')
        sample_xray = json.dumps({
            'inbounds': [
                {
                    'tag': 'trojan-ws-443',
                    'settings': {'clients': [{'password': 'main-trojan-pw', 'email': 'default'}]},
                    'streamSettings': {'wsSettings': {'path': '/ws/testpath'}},
                },
                {
                    'tag': 'vless-xhttp-443',
                    'settings': {'clients': [{'id': '11111111-1111-4111-8111-111111111111', 'email': 'default'}]},
                    'streamSettings': {'xhttpSettings': {'path': '/xhttp/testpath'}},
                },
                {
                    'tag': 'vless-reality-8443',
                    'port': 8443,
                    'settings': {'clients': [{'id': '11111111-1111-4111-8111-111111111111', 'flow': 'xtls-rprx-vision', 'email': 'default'}]},
                    'streamSettings': {'realitySettings': {
                        'serverNames': ['www.usc.edu'], 'shortIds': ['abcdef0123456789'], 'privateKey': priv_b64,
                    }},
                },
            ],
        })
        sample_hy2 = 'listen: :8443\nauth:\n  type: userpass\n  userpass:\n    default: "main-hy2-pw"\n'

        class DummyAgent:
            def __init__(self):
                self.state_lock = a.threading.RLock()
                self.state = {'view': v}
                self.woken = 0

            def request_immediate_sync(self):
                self.woken += 1
                return True

        dummy_agent = DummyAgent()
        srv = a.LiveSseServer(lambda: secret, agent=dummy_agent, host='127.0.0.1', port=0).start()
        try:
            with tempfile.TemporaryDirectory() as td:
                xp = Path(td) / 'xray.json'
                hp = Path(td) / 'hy2.yaml'
                sp = Path(td) / 'secrets.json'
                xp.write_text(sample_xray, encoding='utf-8')
                hp.write_text(sample_hy2, encoding='utf-8')
                sp.write_text(json.dumps(secs2), encoding='utf-8')
                with (patch.object(a, 'XRAY', xp),
                      patch.object(a, 'HYSTERIA_CFG', hp),
                      patch.object(a, 'NGINX_SITE', Path(td) / 'missing-site'),
                      patch.object(a, 'DEVICE_SECRETS', sp)):
                    # CORS preflight
                    c = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                    c.request('OPTIONS', '/device?id=default', headers={'Origin': origin})
                    r_opt = c.getresponse()
                    r_opt.read()
                    self.assertEqual(r_opt.status, 204)
                    self.assertIn('POST', r_opt.getheader('Access-Control-Allow-Methods', ''))
                    c.close()

                    # Build valid dev1 token for default
                    exp_ms = int(time.time() * 1000) + 45_000
                    nonce = 'a' * 32
                    sig = hmac.new(
                        secret.encode('utf-8'),
                        f'vps-dev-export-v1:{exp_ms}:{nonce}:{origin}:default'.encode('utf-8'),
                        hashlib.sha256,
                    ).hexdigest()
                    dev_tok = f'dev1.{exp_ms}.{nonce}.{sig}'

                    # Wrong deviceId with default token -> 403
                    c = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                    c.request('GET', '/device?id=phone', headers={'Origin': origin, 'Authorization': 'Bearer ' + dev_tok})
                    r_wrong = c.getresponse()
                    r_wrong.read()
                    self.assertEqual(r_wrong.status, 403)
                    c.close()

                    # Valid first fetch -> 200 with 4 protocols & Clash YAML
                    c = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                    c.request('GET', '/device?id=default', headers={'Origin': origin, 'Authorization': 'Bearer ' + dev_tok})
                    r_ok = c.getresponse()
                    body = json.loads(r_ok.read().decode('utf-8'))
                    self.assertEqual(r_ok.status, 200)
                    self.assertEqual(r_ok.getheader('Cache-Control'), 'no-store, private')
                    self.assertEqual([p['protocol'] for p in body['protocols']], ['trojan', 'xhttp', 'reality', 'hysteria2'])
                    self.assertIn('servername: "www.usc.edu"', body['clashYaml'])
                    self.assertIn('support-x25519mlkem768: true', body['clashYaml'])
                    self.assertIn('LVT-Reality', body['clashYaml'])
                    c.close()

                    # Replay of same single-use token -> 403
                    c = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                    c.request('GET', '/device?id=default', headers={'Origin': origin, 'Authorization': 'Bearer ' + dev_tok})
                    r_rep = c.getresponse()
                    r_rep.read()
                    self.assertEqual(r_rep.status, 403)
                    c.close()

                    # Valid POST sync trigger -> 200 & wakes agent once; replay -> 403
                    s_nonce = 'b' * 32
                    s_exp = int(time.time() * 1000) + 25_000
                    s_sig = hmac.new(
                        secret.encode('utf-8'),
                        f'vps-sync-v1:{s_exp}:{s_nonce}:{origin}'.encode('utf-8'),
                        hashlib.sha256,
                    ).hexdigest()
                    sync_tok = f'sync1.{s_exp}.{s_nonce}.{s_sig}'
                    c = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                    c.request('POST', '/device', headers={'Origin': origin, 'Authorization': 'Bearer ' + sync_tok})
                    r_sync = c.getresponse()
                    sync_body = json.loads(r_sync.read().decode('utf-8'))
                    self.assertEqual(r_sync.status, 200)
                    self.assertTrue(sync_body['triggered'])
                    self.assertEqual(dummy_agent.woken, 1)
                    c.close()

                    c = http.client.HTTPConnection('127.0.0.1', srv.port, timeout=3)
                    c.request('POST', '/device', headers={'Origin': origin, 'Authorization': 'Bearer ' + sync_tok})
                    r_sync_rep = c.getresponse()
                    r_sync_rep.read()
                    self.assertEqual(r_sync_rep.status, 403)
                    c.close()
        finally:
            srv.close()

        # 4. Nginx enable-live-sse.py injects /_lvt_live_device on --update
        site_before = 'server {\n    include /etc/nginx/snippets/lvt-guard.conf;\n}\n'
        site_after = sse_mod.render_site_with_live_sse(site_before, update=False)
        self.assertIn('location = /_lvt_live', site_after)
        self.assertIn('location = /_lvt_live_device', site_after)
        self.assertIn('GET:Bearer dev1\\.|POST:Bearer sync1\\.', site_after)

    def test_v12_live_applied_snapshot_and_post_reconcile_confirm_sync(self):
        # 1. LiveSampler._snapshot_agent_applied exposes live controlEnabled/localControlAllowed/configHash
        agent = a.Agent.__new__(a.Agent)
        agent.dry = False
        agent.state_lock = a.threading.RLock()
        agent.state = {'hash': 'deadbeef01234567', 'at': '2026-12-26T18:00:00+00:00'}
        agent.control = True
        agent.local = True
        agent.errors = {'sample: warn'}
        sampler = a.LiveSampler(agent=agent, interval_sec=1)
        applied = sampler._snapshot_agent_applied()
        self.assertEqual(applied, {
            'configHash': 'deadbeef01234567',
            'appliedAt': '2026-12-26T18:00:00+00:00',
            'controlEnabled': True,
            'localControlAllowed': True,
            'errors': ['sample: warn'],
        })

        # 2. Agent.tick(due=True) sets confirm_sync_due=True when controlEnabled flips False->True,
        #    and leaves it False on steady-state no-op sync
        v_on = view()
        v_on['controlEnabled'] = True
        agent2 = a.Agent.__new__(a.Agent)
        agent2.dry = False
        agent2.state_lock = a.threading.RLock()
        agent2.state = {'view': dict(v_on, controlEnabled=False), 'hash': '', 'at': ''}
        agent2.window = a.Window()
        agent2.conf = {'endpoint': a.ORIGIN + '/api/vps/agent/sync', 'token': 't' * 40, 'allowControl': True}
        agent2.local = True
        agent2.control = False
        agent2.ready = False
        agent2.errors = set()
        agent2.protect = ['127.0.0.0/8']
        agent2.confirm_sync_due = False
        agent2.before = (0.0, 0, 0, 0, 0)

        def fake_reconcile(new_view):
            agent2.control = bool(new_view['controlEnabled'])
            agent2.state.update(view=new_view, hash=new_view['configHash'], at='2026-12-26T18:00:01+00:00')
            agent2.ready = True

        with (patch.object(agent2, 'load'),
              patch.object(agent2, 'save'),
              patch.object(agent2, 'probe'),
              patch.object(agent2, 'report', return_value={'commandResults': [], 'applied': {'errors': []}}),
              patch.object(a, 'sync', return_value=(v_on, [])),
              patch.object(a, 'cpu_net', return_value=(1.0, 0, 0, 0, 0)),
              patch.object(agent2, 'reconcile', side_effect=fake_reconcile)):
            agent2.tick(True)
            self.assertTrue(agent2.confirm_sync_due)
            # Clear flag and run steady-state sync -> should stay False
            agent2.confirm_sync_due = False
            agent2.tick(True)
            self.assertFalse(agent2.confirm_sync_due)


if __name__ == '__main__':
    unittest.main()
