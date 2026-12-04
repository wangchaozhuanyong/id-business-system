from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
import os
from contextlib import contextmanager
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import worker


@contextmanager
def fixture_directory():
    previous = Path.cwd()
    with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as root:
        os.chdir(root)
        try:
            yield
        finally:
            os.chdir(previous)


class WorkerTest(unittest.TestCase):
    def test_runtime_requires_private_mounts_and_restricted_identity(self):
        mounts = "\n".join(
            f"1 0 2:3 / {path} {options} - {fs} source rw"
            for path, options, fs in (
                ("/", "ro", "overlay"), ("/profile", "rw", "ext4"),
                ("/run/workspace", "rw", "tmpfs"), ("/tmp", "rw", "tmpfs"),
            )
        )
        status = "CapEff: 0\nCapBnd: 0\nNoNewPrivs: 1\nSeccomp: 2"
        with patch.object(os, "getuid", return_value=10001), patch.object(os, "getgid", return_value=10001):
            worker.check_container(mounts, status)
            with patch.object(os, "getpid", return_value=1), self.assertRaisesRegex(RuntimeError, "tini"):
                worker.check_container(mounts, status)
            for altered in (mounts.replace(" / ro", " / rw"), mounts.replace("/profile", "/fake"),
                            mounts.replace("/tmp rw - tmpfs", "/tmp rw - ext4")):
                with self.subTest(mounts=altered), self.assertRaises(RuntimeError):
                    worker.check_container(altered, status)
            for before, after in (("NoNewPrivs: 1", "NoNewPrivs: 0"), ("Seccomp: 2", "Seccomp: 0"),
                                  ("CapEff: 0", "CapEff: 1"), ("CapBnd: 0", "CapBnd: 1")):
                with self.subTest(before=before), self.assertRaises(RuntimeError):
                    worker.check_container(mounts, status.replace(before, after))

    def test_directory_lock_excludes_duplicate_and_rejects_shared_or_redirected_mount(self):
        with fixture_directory():
            profile = Path("profile")
            profile.mkdir(mode=0o700)
            first = worker.lock_directory(profile)
            try:
                with self.assertRaises(BlockingIOError):
                    worker.lock_directory(profile)
            finally:
                os.close(first)
            os.close(worker.lock_directory(profile))
            Path("link").symlink_to(profile, target_is_directory=True)
            with self.assertRaises(OSError):
                worker.lock_directory(Path("link"))
            profile.chmod(0o755)
            with self.assertRaises(RuntimeError):
                worker.lock_directory(profile)

    def test_socket_recovery_preserves_unrelated_files(self):
        with fixture_directory():
            path = Path("rfb.sock")
            with socket.socket(socket.AF_UNIX) as listener:
                listener.bind(str(path))
            worker.remove_owned_socket(path)
            self.assertFalse(path.exists())
            path.write_text("keep")
            link = Path("link")
            link.symlink_to(path)
            for entry in (path, link):
                with self.assertRaises(RuntimeError):
                    worker.remove_owned_socket(entry)
            self.assertEqual(path.read_text(), "keep")
            self.assertTrue(link.is_symlink())

    def test_first_visit_opens_the_site_and_reopens_leave_chromium_to_restore_tabs(self):
        with fixture_directory(), patch.object(worker, "PROFILE", Path(".")):
            self.assertEqual([arg for arg in worker.browser_command() if arg.startswith("http")], ["https://chatgpt.com/"])
            Path("Local State").touch()
            self.assertFalse(any(arg.startswith("http") for arg in worker.browser_command()))

    def test_history_with_missing_profile_fails_before_chromium_or_egress_starts(self):
        with fixture_directory(), ThreadPoolExecutor(max_workers=1) as pool:
            path = Path('input')
            path.mkdir()
            config = dict(email='fixture@example.test', id='recharge-' + 'a' * 64,
                          runId='996018b7-2c4c-448b-aa57-5145e5718ee5', expectedCountry='PH',
                          expectedIp='1.1.1.1', proxyUrl='http://relay.example.test:8080', existingProfile=True)
            with socket.socket(socket.AF_UNIX) as bootstrap:
                bootstrap.bind(str(path / 'bootstrap.sock'))
                bootstrap.listen(1)
                bootstrap.settimeout(3)

                def broker_exchange():
                    client, _ = bootstrap.accept()
                    with client, client.makefile('rb') as reply:
                        client.settimeout(3)
                        client.sendall(json.dumps(config).encode() + b'\n')
                        return reply.readline()

                receipt = pool.submit(broker_exchange)
                with patch.object(worker, 'INPUT', path), patch.object(worker, 'PROFILE', Path('.')), \
                        patch.object(os, 'statvfs', return_value=Mock(f_flag=os.ST_RDONLY)):
                    with self.assertRaisesRegex(RuntimeError, '缺少原浏览器资料'):
                        with worker.workspace_proxy_context():
                            self.fail('Missing profile was admitted')
                self.assertEqual(json.loads(receipt.result(3)), {'error': 'profile_missing'})

    def test_ordinary_worker_requires_a_listening_relay_and_reports_only_graphical_readiness(self):
        for available in (False, True):
            with self.subTest(available=available), fixture_directory(), ThreadPoolExecutor(max_workers=1) as pool:
                path = Path('input')
                path.mkdir()
                with socket.socket(socket.AF_UNIX) as bootstrap, socket.socket(socket.AF_UNIX) as relay:
                    bootstrap.bind(str(path / 'bootstrap.sock'))
                    bootstrap.listen(1)
                    bootstrap.settimeout(3)
                    if available:
                        relay.bind(str(path / 'egress.sock'))
                        relay.listen(1)
                    def broker_exchange():
                        client, _ = bootstrap.accept()
                        with client, client.makefile('rb') as reply:
                            client.settimeout(3)
                            client.sendall(b'{"mode":"renewal"}\n')
                            return reply.readline()
                    receipt = pool.submit(broker_exchange)
                    with patch.object(worker, 'INPUT', path), patch.object(os, 'statvfs', return_value=Mock(f_flag=os.ST_RDONLY)):
                        if available:
                            with worker.workspace_proxy_context() as (port, report_ready):
                                self.assertGreater(port, 0)
                                self.assertFalse(receipt.done())
                                report_ready()
                            self.assertEqual(json.loads(receipt.result(3)), {'mode': 'renewal', 'ready': True})
                        else:
                            with self.assertRaisesRegex(RuntimeError, '网络连接服务'):
                                with worker.workspace_proxy_context():
                                    self.fail('Worker reported readiness without its relay')
                            self.assertEqual(receipt.result(3), b'')

    def test_socks_worker_emits_unauthenticated_local_connect_and_keeps_original_ip_binding(self):
        body = dict(email='test@example.test', expectedCountry='PH', expectedIp='1.1.1.1',
                    id='recharge-'+'a'*64, runId='996018b7-2c4c-448b-aa57-5145e5718ee5')
        binding = {key: body[key] for key in ('expectedCountry', 'expectedIp', 'runId')}
        for scheme in ('socks', 'socks5', 'socks5h'):
            for auth in ('', 'pinned%3Aroute:pass%40word@'):
                url = scheme + '://' + auth + 'proxy.example:1080'
                data = BytesIO(json.dumps({**body, 'proxyUrl':url}).encode() + b'\n')
                self.assertEqual(worker.workspace_settings(data), ('recharge', None, 'PH', binding, None))
        for auth in ('', 'user@'):
            data = BytesIO(json.dumps({**body, 'proxyUrl':'socks4://' + auth + 'proxy.example:1080'}).encode() + b'\n')
            self.assertEqual(worker.workspace_settings(data), ('recharge', None, 'PH', binding, None))
        for scheme in ('http', 'https'):
            url = scheme + '://user:pass%40word@proxy.example:443'
            data = BytesIO(json.dumps({**body, 'proxyUrl':url}).encode() + b'\n')
            self.assertEqual(worker.workspace_settings(data), ('recharge', ('user', 'pass@word'), 'PH', binding, None))
        data = BytesIO(json.dumps({**body, 'proxyUrl':'socks4://user:password@proxy.example:1080'}).encode() + b'\n')
        with self.assertRaises(RuntimeError):
            worker.workspace_settings(data)

    def test_recharge_session_material_is_bounded_and_reaches_the_browser(self):
        body = dict(email='test@example.test', expectedCountry='PH', expectedIp='1.1.1.1',
                    id='recharge-'+'a'*64, runId='996018b7-2c4c-448b-aa57-5145e5718ee5',
                    proxyUrl='http://user:pass@proxy.example:443',
                    session={'token':'t'*64, 'email':'test@example.test',
                             'cookies':[{'name':'__Secure-next-auth.session-token','value':'v'*32,
                                         'domain':'.chatgpt.com','path':'/','secure':True}]})
        mode, credentials, country, binding, session = worker.workspace_settings(
            BytesIO(json.dumps(body).encode() + b'\n'))
        self.assertEqual((mode, credentials, country), ('recharge', ('user', 'pass'), 'PH'))
        self.assertEqual(binding['runId'], body['runId'])
        self.assertEqual(session['cookies'][0]['name'], '__Secure-next-auth.session-token')
        for broken in ({'token': 1}, {'token': 't', 'other': 'x'}, {'cookies': 'x'},
                       {'cookies': [{'name': 'a'}]}):
            with self.subTest(session=broken), self.assertRaisesRegex(RuntimeError, '代理启动资料'):
                worker.workspace_settings(BytesIO(json.dumps({**body, 'session': broken}).encode() + b'\n'))

    def test_session_cookies_follow_nextauth_chunking_and_prefix_rules(self):
        session = {'token':'t'*8000, 'email':'a@b.test', 'cookies':[],
                   'cookieHeader':'__cf_bm=cf; oai-did=ignored', 'csrfToken':'csrf',
                   'deviceId':'did-2', 'accountId':'acct'}
        specs = worker.session_cookie_specs(session)
        names = [spec['name'] for spec in specs]
        self.assertEqual(names.count('__Secure-next-auth.session-token.0'), 1)
        self.assertEqual(names.count('__Secure-next-auth.session-token.1'), 1)
        first = next(spec for spec in specs if spec['name'].endswith('.0'))
        self.assertEqual(first['value'], 't'*3936)
        self.assertEqual(first['url'], 'https://chatgpt.com/')
        self.assertTrue(first['secure'] and first['httpOnly'])
        did = next(spec for spec in specs if spec['name'] == 'oai-did')
        self.assertEqual((did['value'], did['domain'], did['httpOnly']), ('did-2', '.chatgpt.com', False))
        self.assertIn('__Host-next-auth.csrf-token', names)
        self.assertIn('__cf_bm', names)
        self.assertIn('_account', names)
        self.assertEqual(worker.session_cookie_specs(None), [])
        foreign = {'cookies': [{'name': 'x', 'value': 'y', 'domain': 'evil.example'}]}
        self.assertEqual(worker.session_cookie_specs(foreign), [])
        short = {'token': 'short', 'cookies': []}
        self.assertEqual([spec['name'] for spec in worker.session_cookie_specs(short)],
                         ['__Secure-next-auth.session-token'])

    def test_browser_locale_and_timezone_follow_the_selected_region(self):
        self.assertEqual(worker.workspace_region(None), ('en-US', 'UTC'))
        self.assertIn('--lang=en-PH', worker.browser_command(locale='en-PH'))
        self.assertEqual(worker.REGION_LOCALE['PH'], ('en-PH', 'Asia/Manila'))
        self.assertEqual(worker.REGION_LOCALE['EG'], ('en-US', 'Africa/Cairo'))

    def test_gui_listens_only_on_private_unix_socket_and_disables_clipboard(self):
        args = worker.display_command(Path("rfb.sock"))
        for flag, value in (("-rfbport", "-1"), ("-rfbunixmode", "0600"), ("-nolisten", "tcp"),
                            ("-rfbunixpath", "rfb.sock"), ("-MaxDisconnectionTime", "0")):
            self.assertEqual(args[args.index(flag) + 1], value)
        for flag in ("-AcceptCutText=0", "-SendCutText=0", "-SendPrimary=0", "-SetPrimary=0",
                     "-AllowOverride="):
            self.assertIn(flag, args)
        self.assertIn("-NeverShared", args)
        self.assertIn("-AlwaysShared", worker.display_command(Path("rfb.sock"), shared=True))
        verified = worker.browser_command(12345, verify_first=True)
        self.assertIn("--no-startup-window", verified)
        self.assertNotIn("--restore-last-session", verified)
        self.assertNotIn("https://chatgpt.com/", verified)
        browser = worker.browser_command()
        self.assertIn("--restore-last-session", browser)
        self.assertIn("--user-data-dir=/profile", browser)
        self.assertFalse(any(arg.startswith(("--no-sandbox", "--disable-setuid-sandbox",
                                             "--remote-debugging", "--proxy")) for arg in browser))

    def test_disconnect_reconnect_and_orderly_stop_without_exposing_child_environment(self):
        events = []
        with fixture_directory(), socket.socket(socket.AF_UNIX) as server:
            pending, published = Path(".starting.sock"), Path("rfb.sock")

            def start_child(args, **kwargs):
                binary = Path(args[0]).name
                self.assertNotIn("HOST_PRIVATE_FIXTURE", kwargs["env"])
                process = Mock()
                process.poll.return_value = None
                process.send_signal.side_effect = lambda sig: events.append((binary, sig))
                if binary == "Xtigervnc":
                    server.bind(str(pending))
                    pending.chmod(0o600)
                    server.listen()
                return process

            def run_command(args, **kwargs):
                if args[0].endswith("xprop"):
                    self.assertFalse(published.exists())
                    if args[-1] == "WM_CLASS":
                        props = b'WM_CLASS(STRING) = "chromium-browser (/profile)", "Chromium-browser"\n'
                        return subprocess.CompletedProcess(args, 0, props, b"")
                    return subprocess.CompletedProcess(args, 0, b"window id # 0x400001", b"")
                return subprocess.CompletedProcess(args, 0)

            def reconnect_and_stop(_seconds):
                for _ in range(2):
                    with socket.socket(socket.AF_UNIX) as client:
                        client.connect(str(published))
                        connection, _ = server.accept()
                        connection.close()
                    self.assertEqual(events, [])
                signal.raise_signal(signal.SIGTERM)

            with (patch.object(worker, "SOCKET", published), patch.object(worker, "STAGING_SOCKET", pending),
                  patch.dict(os.environ, HOST_PRIVATE_FIXTURE="synthetic"),
                  patch.object(subprocess, "Popen", side_effect=start_child),
                  patch.object(subprocess, "run", side_effect=run_command),
                  patch.object(worker.time, "sleep", side_effect=reconnect_and_stop)):
                worker.run_desktop(Path("."))
            self.assertFalse(published.exists())
            self.assertEqual(events, [("chromium", signal.SIGINT), ("matchbox-window-manager", signal.SIGTERM),
                                      ("Xtigervnc", signal.SIGTERM)])


if __name__ == "__main__":
    unittest.main()
