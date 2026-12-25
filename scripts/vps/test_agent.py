"""Unit checks without root, live processes, or filesystem mutation."""
import json
import time
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import Mock, patch

spec = spec_from_file_location('lvt', Path(__file__).with_name('lvt-agent.py'))
a = module_from_spec(spec)
spec.loader.exec_module(a)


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


if __name__ == '__main__':
    unittest.main()
