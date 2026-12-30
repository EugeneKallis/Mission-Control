#!/usr/bin/env python3
"""Bounded CT110 coordinator for the fixed Plex and verdict endpoints."""
import argparse, datetime, fcntl, hashlib, json, os, re, ssl, stat, tempfile, time, urllib.error, urllib.request
from pathlib import Path

BASE=Path('/etc/mission-control/plex-bad-shuffle'); PIN=BASE/'pin.json'; STATE=Path('/var/lib/mission-control/plex-bad-shuffle/state.json')
PLEX='https://192.168.1.113:19444'; VERDICT='https://192.168.1.199:19443/v1/verdicts'; LABEL='W11ZurgConfirmedBroken'; COLLECTION='Shuffle - Skip Broken'; MIN_AGE=900; MAX_CHANGES=10
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None
def _json_call(url, data, timeout=30):
    ctx=ssl.create_default_context(cafile=str(BASE/'ca.crt')); ctx.check_hostname=True
    ctx.load_cert_chain(str(BASE/'client.crt'),str(BASE/'client.key'))
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect(),urllib.request.HTTPSHandler(context=ctx))
    body=json.dumps(data,separators=(',',':')).encode(); req=urllib.request.Request(url,data=body,method='POST',headers={'Content-Type':'application/json','Accept':'application/json'})
    with opener.open(req,timeout=timeout) as r:
        if r.status!=200: raise RuntimeError('remote_status')
        raw=r.read(2*1024*1024+1)
        if len(raw)>2*1024*1024: raise RuntimeError('response_limit')
    try: return json.loads(raw)
    except Exception: raise RuntimeError('response_shape') from None
def call_plex(op, **kw):
    x=_json_call(PLEX+'/v1/'+op,kw)
    if not isinstance(x,dict) or x.get('ok') is not True: raise RuntimeError('plex_gateway')
    return x
def call_verdict(digests):
    nonce=os.urandom(16).hex(); x=_json_call(VERDICT,{'nonce':nonce,'digests':digests},180)
    if not isinstance(x,dict) or set(x)!={'schema','nonce','snapshot_at','manifest_count','complete','rows'} or x['schema']!=1 or x['nonce']!=nonce or x['complete'] is not True or not isinstance(x['manifest_count'],int) or x['manifest_count']<19000 or not isinstance(x['rows'],dict) or set(x['rows'])!=set(digests): raise RuntimeError('verdict_shape')
    try: age=time.time()-datetime.datetime.fromisoformat(x['snapshot_at'].replace('Z','+00:00')).timestamp()
    except Exception: raise RuntimeError('verdict_age') from None
    if age < -60 or age>300: raise RuntimeError('verdict_age')
    for row in x['rows'].values():
        if not isinstance(row,dict) or set(row)!={'class','fingerprint'} or row['class'] not in ('broken','recoverable','ok','unknown') or not isinstance(row['fingerprint'],str) or not re.fullmatch('[0-9a-f]{64}',row['fingerprint']): raise RuntimeError('verdict_row')
    return x
def fingerprint(row): return hashlib.sha256(json.dumps(row,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def _read_json(path):
    s=os.stat(path,follow_symlinks=False)
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o077: raise RuntimeError('config_permissions')
    with open(path) as f: return json.load(f)
def _save_state(value):
    STATE.parent.mkdir(mode=0o700,parents=True,exist_ok=True); os.chmod(STATE.parent,0o700); fd,tmp=tempfile.mkstemp(dir=STATE.parent,prefix='.state-')
    try:
        os.fchmod(fd,0o600)
        with os.fdopen(fd,'w') as f: json.dump(value,f,separators=(',',':')); f.flush(); os.fsync(f.fileno())
        os.replace(tmp,STATE); os.chmod(STATE,0o600)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)
def _state():
    try:
        s=os.stat(STATE,follow_symlinks=False)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o077: raise RuntimeError('state_permissions')
        with open(STATE) as f: return json.load(f)
    except FileNotFoundError: return {'observations':{},'pin':None}
def _rows(inv, verdict):
    rows={}
    for item in inv['items']:
        if not isinstance(item,dict) or set(item)!={'id','parts'} or type(item['id']) is not int or item['id']<=0 or not isinstance(item['parts'],list) or not item['parts'] or any(not isinstance(p,str) or not re.fullmatch('[0-9a-f]{64}',p) for p in item['parts']): raise RuntimeError('inventory_shape')
        digests=item['parts']
        classes=[verdict['rows'][d]['class'] for d in digests]; fps=[verdict['rows'][d]['fingerprint'] for d in digests]
        rows[str(item['id'])]={'class':classes[0] if len(classes)==1 else 'unknown','hash':fingerprint([list(zip(classes,fps))])}
    return rows
def _collection(machine,ids,label_id=None,create=False):
    q={'machine':machine,'ids':ids,'create':create}
    if label_id is not None:q['label_id']=label_id
    return call_plex('collection',**q)
def main(argv=None):
    ap=argparse.ArgumentParser(); modes=ap.add_mutually_exclusive_group(); modes.add_argument('--dry-run',action='store_true'); modes.add_argument('--observe',action='store_true'); modes.add_argument('--pilot',action='store_true'); modes.add_argument('--apply',action='store_true'); ap.add_argument('--pilot-id',type=int); a=ap.parse_args(argv)
    mode='pilot' if a.pilot else 'apply' if a.apply else 'observe' if a.observe else 'dry-run'
    lock=None
    try:
        pin=_read_json(PIN); machine=pin.get('machineIdentifier')
        if not isinstance(machine,str) or not machine: raise RuntimeError('pin_shape')
        if mode!='dry-run':
            STATE.parent.mkdir(mode=0o700,parents=True,exist_ok=True); lock=open(STATE.parent/'lock','a'); fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        health=call_plex('health')
        if health.get('ok') is not True: raise RuntimeError('plex_health')
        inv=call_plex('inventory',machine=machine)
        if inv.get('machine')!=machine or inv.get('section')!={'key':'1','type':'movie','root':'/mnt/zurg/special'} or inv.get('declared')!=len(inv.get('items',[])) or len(inv['items'])<900 or len({x.get('id') for x in inv['items'] if isinstance(x,dict)})!=len(inv['items']): raise RuntimeError('plex_inventory')
        digests=sorted({p for x in inv['items'] for p in x.get('parts',[]) if isinstance(p,str)})
        z=call_verdict(digests)
        now=time.time(); st=_state(); old=st.get('observations',{}); cur={}
        rows=_rows(inv,z)
        for ident,row in rows.items():
            prev=old.get(ident,{}) if isinstance(old,dict) else {}; first=prev.get('first') if prev.get('hash')==row['hash'] and now-prev.get('last',0)<=172800 else now
            cur[ident]={'hash':row['hash'],'first':first,'last':now,'class':row['class']}
        eligible={int(i) for i,v in cur.items() if v['class']=='broken' and now-v['first']>=MIN_AGE}; healthy={int(i) for i,v in cur.items() if v['class']=='ok' and now-v['first']>=MIN_AGE}
        if len(eligible)/max(1,len(inv['items']))>.10: raise RuntimeError('eligible_threshold')
        lab=call_plex('labels',machine=machine,ids=sorted(int(i) for i in rows))
        if type(lab.get('tagged')) is not list or any(type(i) is not int or i not in {int(k) for k in rows} for i in lab['tagged']) or len(set(lab['tagged']))!=len(lab['tagged']) or lab.get('label_id') is not None and type(lab['label_id']) is not int or lab.get('collection_id') is not None and type(lab['collection_id']) is not int: raise RuntimeError('label_shape')
        present=set(lab['tagged']); ids=set(int(i) for i in rows)
        desired=set(present)
        for item in inv['items']:
            i=item['id']
            if i in eligible and len(item['parts'])==1: desired.add(i)
            elif i in healthy: desired.discard(i)
        deltas=sorted(desired^present)
        saved=st.get('pin'); current={'collection_id':lab.get('collection_id'),'label_id':lab.get('label_id'),'owned':sorted(present)}
        if mode=='apply' and (not saved or any(saved.get(k)!=current[k] for k in current) or lab.get('label_id') is None): raise RuntimeError('apply_pin')
        if mode=='pilot':
            candidate=a.pilot_id if a.pilot_id is not None else next(iter(sorted(eligible)),None)
            if candidate not in eligible or lab.get('label_id') is not None or lab.get('collection_id') is not None or present: raise RuntimeError('pilot_scope')
            desired=set(present); desired.add(candidate); deltas=[candidate]
        if mode in ('pilot','apply'):
            if mode=='apply':
                deltas=deltas[:MAX_CHANGES]
                desired=(present-set(deltas)) | (set(deltas)&desired) if deltas else present
            if len(deltas)> (1 if mode=='pilot' else MAX_CHANGES): raise RuntimeError('change_cap')
            baseline=lab.get('collection_id'); baseline_members=sorted(ids-present)
            fresh=call_verdict(digests)
            if fresh['manifest_count']!=z['manifest_count'] or any(fresh['rows'][d]!=z['rows'][d] for d in digests): raise RuntimeError('target_changed')
            ops=[]
            for i in deltas:
                item=next(x for x in inv['items'] if x['id']==i)
                ops.append({'id':i,'parts':item['parts'],'add':i in desired})
            c=call_plex('commit',machine=machine,mode=mode,baseline={'label_id':lab.get('label_id'),'collection_id':baseline,'owned':sorted(present)},ops=ops,desired=sorted(desired),collection_members=sorted(ids-desired))
            current={'collection_id':c.get('collection_id'),'label_id':c.get('label_id'),'owned':c.get('owned')}
            if current['owned']!=sorted(desired): raise RuntimeError('label_readback')
            st['pin']=current
        if mode in ('observe','pilot','apply'): st['observations']=cur; _save_state(st)
        excluded=len(desired) if mode in ('pilot','apply') else len(present)
        result={'ok':True,'raw_broken':sum(v['class']=='broken' for v in cur.values()),'confirmed':len(eligible),'recoverable':sum(v['class']=='recoverable' for v in cur.values()),'healthy':sum(v['class']=='ok' for v in cur.values()),'unknown':sum(v['class']=='unknown' for v in cur.values()),'labelled':len(present),'changed':len(deltas) if mode in ('pilot','apply') else 0,'excluded':excluded,'collection_items':len(ids)-excluded,'pending':sum(v['class']=='broken' for v in cur.values())-len(eligible),'total':len(ids),'mode':mode}
        if (st.get('pin') or {}).get('collection_id') is not None: result['collection_id']=st['pin']['collection_id']
        print(json.dumps(result))
        if lock: lock.close()
        return 0
    except Exception as e:
        if lock: lock.close()
        stage=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[a-z0-9_]{1,40}',str(e)) else 'curator_error'
        print(json.dumps({'ok':False,'stage':stage})); return 1
if __name__=='__main__': raise SystemExit(main())
