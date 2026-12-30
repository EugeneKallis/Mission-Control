import contextlib, datetime, hashlib, io, json, socket, tempfile, time, unittest
from pathlib import Path
from unittest.mock import patch
import curate, gateway

class CuratorTests(unittest.TestCase):
    def test_plex_accepts_empty_success_only_for_put(self):
        class Response:
            status = 204
            def __enter__(self): return self
            def __exit__(self, *_): pass
            def read(self, _): return b''
        with patch.object(gateway, '_token', return_value='token'), patch.object(gateway.OPENER, 'open', return_value=Response()):
            self.assertEqual(gateway._plex('/library/metadata/1', 'PUT').tag, 'MediaContainer')
            with self.assertRaises(ValueError): gateway._plex('/library/metadata/1', 'GET')
    def test_gateway_health_accepts_fuse_stat_spellings_with_exact_findmnt_match(self):
        findmnt=lambda source='zurg-magic:', fstype='fuse.rclone', device='0:78': type('Result',(),{'stdout':f'{source} {fstype} {device}'})()
        stat=lambda fs: type('Result',(),{'stdout':fs})()
        for fs in ('fuse','fuseblk','fuse.rclone'):
            with patch.object(gateway.subprocess,'run',side_effect=[findmnt(),stat(fs)]): self.assertTrue(gateway.health()['ok'])
        with patch.object(gateway.subprocess,'run',side_effect=[findmnt(source='other:'),stat('fuseblk')]): self.assertFalse(gateway.health()['ok'])

    def test_gateway_handler_setup_uses_socketpair_without_listener(self):
        server_sock, peer_sock = socket.socketpair()
        self.addCleanup(server_sock.close); self.addCleanup(peer_sock.close)
        handler = gateway.Handler.__new__(gateway.Handler)
        handler.request = server_sock
        handler.setup()
        self.assertEqual(handler.connection.gettimeout(), gateway.TIMEOUT)
        handler.rfile.close(); handler.wfile.close()

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        base=Path(self.tmp.name); self.pin=base/'pin.json'; self.pin.write_text('{"machineIdentifier":"pinned"}'); self.pin.chmod(0o600); self.state=base/'state.json'
        self.inv={'ok':True,'machine':'pinned','section':{'key':'1','type':'movie','root':'/mnt/zurg/special'},'declared':900,'items':[{'id':i,'parts':[hashlib.sha256(f'/mnt/zurg/special/Film/{i}.mkv'.encode()).hexdigest()]} for i in range(1,901)]}
        now=datetime.datetime.now(datetime.timezone.utc).isoformat()
        self.verdict={'schema':1,'nonce':'n','snapshot_at':now,'manifest_count':19000,'complete':True,'rows':{x['parts'][0]:{'class':'broken' if x['id']<=12 else 'unknown','fingerprint':'a'*64} for x in self.inv['items']}}
        self.lab={'ok':True,'label_id':None,'tagged':[],'collection_id':None}; self.calls=[]
    def fakeplex(self,op,**kw):
        self.calls.append((op,kw))
        if op=='health':return {'ok':True}
        if op=='inventory':return self.inv
        if op=='labels':return self.lab
        if op=='commit':
            self.assert_machine_payload(kw)
            self.lab={'ok':True,'label_id':9,'tagged':kw['desired'],'collection_id':44}
            return {'ok':True,'collection_id':44,'label_id':9,'owned':kw['desired']}
        raise AssertionError(op)
    def assert_machine_payload(self,kw): self.assertEqual(kw['machine'],'pinned')
    def seed_stable(self):
        row={'class':'broken','fingerprint':'a'*64}; h=curate.fingerprint([[('broken','a'*64)]])
        self.state.write_text(json.dumps({'observations':{'1':{'hash':h,'first':time.time()-1000,'last':time.time()-1000}},'pin':None}));self.state.chmod(0o600)
    def test_dry_run_full_fixture_and_no_state_write(self):
        with patch.object(curate,'PIN',self.pin),patch.object(curate,'STATE',self.state),patch.object(curate,'call_plex',side_effect=self.fakeplex),patch.object(curate,'call_verdict',return_value=self.verdict):
            out=io.StringIO()
            with contextlib.redirect_stdout(out):self.assertEqual(curate.main([]),0)
        self.assertFalse(self.state.exists());self.assertEqual([x[0] for x in self.calls],['health','inventory','labels']);self.assertEqual(json.loads(out.getvalue())['changed'],0)
    def test_pilot_creates_absent_label_and_apply_caps_backlog(self):
        self.seed_stable()
        with patch.object(curate,'PIN',self.pin),patch.object(curate,'STATE',self.state),patch.object(curate,'call_plex',side_effect=self.fakeplex),patch.object(curate,'call_verdict',return_value=self.verdict):
            with contextlib.redirect_stdout(io.StringIO()):self.assertEqual(curate.main(['--pilot']),0)
            self.assertEqual(json.loads(self.state.read_text())['pin'],{'collection_id':44,'label_id':9,'owned':[1]})
            stable=json.loads(self.state.read_text()); h=curate.fingerprint([[('broken','a'*64)]])
            stable['observations']={str(i):{'hash':h,'first':time.time()-1000,'last':time.time()-1000,'class':'broken'} for i in range(1,13)}
            self.state.write_text(json.dumps(stable));self.state.chmod(0o600)
            self.lab={'ok':True,'label_id':9,'tagged':[1],'collection_id':44};self.calls.clear()
            with contextlib.redirect_stdout(io.StringIO()):self.assertEqual(curate.main(['--apply']),0)
        commit=[kw for op,kw in self.calls if op=='commit'][0]
        self.assertEqual(len(commit['ops']),10);self.assertEqual(commit['machine'],'pinned');self.assertEqual(commit['desired'],list(range(1,12)))
        self.assertNotIn('label_id',self.calls[-1][1] if self.calls[-1][0]!='commit' else {})
    def test_gateway_rejects_unknown_operation_and_bad_ids(self):
        with self.assertRaises(ValueError):gateway.dispatch('proxy',{})
        with self.assertRaises(ValueError):gateway.dispatch('change',{})
        with self.assertRaises(ValueError):gateway.dispatch('collection',{'machine':'pinned','ids':[],'label_id':3,'create':True})
        with patch.object(gateway,'inventory',return_value={'items':[{'id':1}]}):
            with self.assertRaises(ValueError):gateway.labels('pinned',[2])
    def test_curator_commit_json_requires_pinned_machine_and_exact_shape(self):
        seen=[]
        with patch.object(curate,'_json_call',side_effect=lambda url,data: seen.append((url,data)) or {'ok':True,'collection_id':44,'label_id':9,'owned':[1]}):
            curate.call_plex('commit',machine='pinned',mode='pilot',baseline={'label_id':None,'collection_id':None,'owned':[]},ops=[{'id':1,'parts':['a'*64],'add':True}],desired=[1],collection_members=[2])
        self.assertEqual(seen[0][0],curate.PLEX+'/v1/commit')
        self.assertEqual(set(seen[0][1]),{'machine','mode','baseline','ops','desired','collection_members'})
        self.assertEqual(seen[0][1]['machine'],'pinned')
    def test_verdict_rejects_partial(self):
        with patch.object(curate,'_json_call',return_value={**self.verdict,'complete':False}):
            with self.assertRaises(RuntimeError):curate.call_verdict([self.inv['items'][0]['parts'][0]])

if __name__=='__main__':unittest.main()
