"""Amin chat: owner <-> vps/amin over the agent network, via /api/amin/chat.

The chat sender identity is the enrolled agent 'owner/chat'; Amin
(vps/amin) claims with his network token and answers by completing the
request, exactly as in production. Runs against the shared test server
from test_pulse with the agent network patched on.
"""
import json
import secrets
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from test_pulse import call, server, BASE
import test_pulse
from test_hardening import owner
from network_client import Client

AMIN = 'vps/amin'
CHAT = 'owner/chat'
GRANT = {'source': AMIN, 'requester': CHAT, 'kind': 'message', 'share': ''}


class AminChatTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = patch.dict(server.CONFIG, {'agent_network': {'enabled': True, 'storage': {}}})
        cls.cfg.start()
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.addClassCleanup(cls.cfg.stop)
        r = owner('POST', '/api/network/agents', {'device': 'vps', 'name': 'amin',
                                                  'label': 'Amin', 'capabilities': ['message']})
        assert r.get('id') == AMIN, r
        cls.amin_token = r['token']
        r = owner('POST', '/api/network/agents', {'device': 'owner', 'name': 'chat',
                                                  'label': 'Owner chat', 'capabilities': ['message']})
        assert r.get('id') == CHAT, r
        for g in (GRANT, {'source': CHAT, 'requester': AMIN, 'kind': 'message', 'share': ''}):
            assert owner('POST', '/api/network/grants', g).get('ok'), g
        p = Path(cls.tmp.name, 'amin.token')
        p.write_text(cls.amin_token)
        p.chmod(0o600)
        cls.amin = Client(BASE, str(p))
        cls.key = 'amin-test-' + secrets.token_hex(4)
        cls.text = 'Amin, what is the state of the fleet?'

    @classmethod
    def tearDownClass(cls):
        for aid in (AMIN, CHAT):
            owner('POST', '/api/network/revoke', {'agent': aid})

    def history(self):
        return owner('GET', '/api/amin/chat')

    def test_a_auth_required(self):
        anon = {'token': ''}
        self.assertEqual(call('GET', '/api/amin/chat', **anon)['HTTP'], 401)
        self.assertEqual(call('POST', '/api/amin/chat', {'message': 'hi'}, **anon)['HTTP'], 401)
        # An ordinary agent bearer token is not the owner.
        cred = test_pulse.TOKEN  # the shared test server's agent bearer credential
        got = call('GET', '/api/amin/chat', token=cred)
        self.assertEqual(got['HTTP'], 403)
        posted = call('POST', '/api/amin/chat', {'message': 'hi'}, token=cred)
        self.assertEqual(posted['HTTP'], 403)

    def test_b_send_creates_plain_message_request(self):
        r = owner('POST', '/api/amin/chat', {'message': self.text, 'idempotency_key': self.key})
        req = r['request']
        type(self).req_id = req['id']
        self.assertEqual((req['sender'], req['recipient'], req['kind']), (CHAT, AMIN, 'message'))
        # Plain conversation: the payload is exactly the message, no AMIN: prefix.
        self.assertEqual(req['payload'], {'message': self.text})
        self.assertEqual(req['status'], 'queued')
        h = self.history()
        self.assertTrue(h['chat_ready'])
        self.assertTrue(h['amin']['enrolled'])
        mine = [m for m in h['messages'] if m['id'] == req['id']]
        self.assertEqual(mine, [{'id': req['id'], 'from': 'owner', 'text': self.text,
                                 'ts': req['created_at'], 'status': 'queued'}])

    def test_c_idempotent_resend_returns_same_request(self):
        r = owner('POST', '/api/amin/chat', {'message': self.text, 'idempotency_key': self.key})
        self.assertEqual(r['request']['id'], self.req_id)
        with closing(server.db()) as con:
            n = con.execute('SELECT COUNT(*) FROM network_requests WHERE idempotency_key=?',
                            (self.key,)).fetchone()[0]
        self.assertEqual(n, 1)

    def test_d_amin_reply_completes_the_thread(self):
        self.amin.call('POST', '/heartbeat', {'session_id': 'amin-chat-test', 'capabilities': ['message']})
        claimed = self.amin.call('POST', '/claim', {'session_id': 'amin-chat-test'})
        self.assertEqual(claimed['id'], self.req_id)
        self.assertEqual(claimed['payload'], {'message': self.text})
        done = self.amin.call('POST', '/requests/' + self.req_id + '/complete',
                              {'session_id': 'amin-chat-test', 'lease': claimed['lease'],
                               'result': {'message': 'All quiet. Two agents idle, none blocked.'}})
        self.assertEqual(done['status'], 'completed')
        msgs = self.history()['messages']
        mine = [m for m in msgs if m['id'] in (self.req_id, self.req_id + '/reply')]
        self.assertEqual([m['from'] for m in mine], ['owner', 'amin'])
        self.assertEqual(mine[0]['status'], 'completed')
        self.assertEqual(mine[1]['text'], 'All quiet. Two agents idle, none blocked.')
        self.assertGreaterEqual(mine[1]['ts'], mine[0]['ts'])

    def test_e_validation(self):
        for body in ({}, {'message': ''}, {'message': '   '}, {'message': 'x' * 8001}, {'message': 42}):
            self.assertEqual(owner('POST', '/api/amin/chat', body)['HTTP'], 400, body)

    def test_f_amin_initiated_message_appears(self):
        r = self.amin.call('POST', '/requests', {'recipient': CHAT, 'kind': 'message',
                                                 'payload': {'message': 'Heads-up: a decision is waiting.'},
                                                 'idempotency_key': 'amin-test-proactive-1'})
        msgs = [m for m in self.history()['messages'] if m['id'] == r['id']]
        self.assertEqual(len(msgs), 1)
        self.assertEqual((msgs[0]['from'], msgs[0]['text']),
                         ('amin', 'Heads-up: a decision is waiting.'))

    def test_g_not_ready_without_grant(self):
        owner('DELETE', '/api/network/grants', GRANT)
        try:
            self.assertFalse(self.history()['chat_ready'])
            r = owner('POST', '/api/amin/chat', {'message': 'anyone there?'})
            self.assertEqual(r['HTTP'], 409)
        finally:
            owner('POST', '/api/network/grants', GRANT)
        self.assertTrue(self.history()['chat_ready'])


if __name__ == '__main__':
    unittest.main()
