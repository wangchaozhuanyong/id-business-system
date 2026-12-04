import threading
import unittest

import session_apply


class FakeProof:
    """Minimal stand-in for worker.BrowserProof: records CDP calls in order."""

    def __init__(self, session):
        self.session = session
        self.config = {'expectedCountry': 'PH'}
        self.startup_target = 'old-target'
        self.lock = threading.Lock()
        self.calls = []

    def command(self, method, params, deadline, session=None):
        self.calls.append((method, params, session))
        if method == 'Target.createTarget':
            return {'targetId': 'new-target'}
        if method == 'Target.attachToTarget':
            return {'sessionId': 'page-1'}
        return {}


class SessionApplyTest(unittest.TestCase):
    def test_history_reopens_the_profile_after_proof_without_replaying_an_external_url(self):
        proof = FakeProof({})
        proof.config['existingProfile'] = True
        self.assertTrue(session_apply.apply_workspace_session(proof))
        self.assertEqual(proof.calls, [('Target.createTarget', {'url': 'chrome://history/'}, None),
                                      ('Target.closeTarget', {'targetId': 'old-target'}, None)])
        self.assertIsNone(proof.startup_target)

    def test_injection_precedes_navigation_and_closes_the_probe_target(self):
        proof = FakeProof({'token': 't' * 64, 'deviceId': 'did', 'accountId': 'acct'})
        self.assertTrue(session_apply.apply_workspace_session(proof))
        methods = [call[0] for call in proof.calls]
        self.assertEqual(methods[:3], ['Target.createTarget', 'Target.attachToTarget', 'Network.enable'])
        self.assertIn('Page.addScriptToEvaluateOnNewDocument', methods)
        self.assertLess(methods.index('Page.addScriptToEvaluateOnNewDocument'), methods.index('Page.navigate'))
        diagnostic = next(call for call in proof.calls if call[0] == 'Page.addScriptToEvaluateOnNewDocument')
        self.assertIn('Checkout could not be completed', diagnostic[1]['source'])
        self.assertIn('"PH"', diagnostic[1]['source'])
        self.assertIn('PHP', diagnostic[1]['source'])
        self.assertIn('Network.setCookie', methods)
        self.assertLess(max(index for index, name in enumerate(methods) if name == 'Network.setCookie'),
                        methods.index('Page.navigate'))
        navigation = next(call for call in proof.calls if call[0] == 'Page.navigate')
        self.assertEqual(navigation[1]['url'], 'https://chatgpt.com/')
        self.assertEqual(proof.calls[-1][0], 'Target.closeTarget')
        self.assertEqual(proof.calls[-1][1], {'targetId': 'old-target'})
        self.assertIsNone(proof.calls[-1][2], 'closing a target is browser-scoped')
        self.assertIsNone(proof.startup_target)
        for call in proof.calls[2:-1]:
            self.assertEqual(call[2], 'page-1', 'per-page CDP commands use the attached session')

    def test_no_pending_probe_target_means_no_injection(self):
        proof = FakeProof({'token': 't' * 64})
        proof.startup_target = None
        self.assertFalse(session_apply.apply_workspace_session(proof))
        self.assertEqual(proof.calls, [])

    def test_a_rejected_cookie_does_not_stop_navigation(self):
        proof = FakeProof({'token': 't' * 8000})
        original = proof.command

        def flaky(method, params, deadline, session=None):
            if method == 'Network.setCookie' and str(params.get('name', '')).endswith('.0'):
                raise KeyError('no result')
            return original(method, params, deadline, session)

        proof.command = flaky
        self.assertTrue(session_apply.apply_workspace_session(proof))
        self.assertIn('Page.navigate', [call[0] for call in proof.calls])

    def test_session_cookie_chunking_and_prefix_rules(self):
        session = {'token': 't' * 8000, 'email': 'a@b.test', 'cookies': [],
                   'cookieHeader': '__cf_bm=cf; oai-did=ignored', 'csrfToken': 'csrf',
                   'deviceId': 'did-2', 'accountId': 'acct'}
        specs = session_apply.session_cookie_specs(session)
        names = [spec['name'] for spec in specs]
        self.assertIn('__Secure-next-auth.session-token.0', names)
        self.assertIn('__Secure-next-auth.session-token.1', names)
        first = next(spec for spec in specs if spec['name'].endswith('.0'))
        self.assertEqual(first['value'], 't' * 3936)
        self.assertEqual(first['url'], 'https://chatgpt.com/')
        did = next(spec for spec in specs if spec['name'] == 'oai-did')
        self.assertEqual((did['value'], did['domain'], did['httpOnly']), ('did-2', '.chatgpt.com', False))
        self.assertIn('__Host-next-auth.csrf-token', names)
        self.assertIn('__cf_bm', names)
        self.assertEqual(session_apply.session_cookie_specs(None), [])
        foreign = {'cookies': [{'name': 'x', 'value': 'y', 'domain': 'evil.example'}]}
        self.assertEqual(session_apply.session_cookie_specs(foreign), [])


if __name__ == '__main__':
    unittest.main()
