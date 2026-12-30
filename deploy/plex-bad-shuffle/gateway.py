#!/usr/bin/env python3
"""CT113 authenticated, fixed-operation Plex gateway. No arbitrary Plex paths."""
import hashlib, http.server, json, os, re, ssl, stat, subprocess, threading, urllib.parse, urllib.request, xml.etree.ElementTree as ET

HOST='192.168.1.113'; PORT=19444; SOURCE='192.168.1.110'; BASE='http://127.0.0.1:32400'; PREF='/var/lib/plexmediaserver/Library/Application Support/Plex Media Server/Preferences.xml'; BASEDIR='/etc/mission-control/plex-bad-shuffle'; LABEL='W11ZurgConfirmedBroken'; COLLECTION='Shuffle - Skip Broken'; MAX_BODY=256*1024; MAX_RESPONSE=16*1024*1024; TIMEOUT=12
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None
OPENER=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
COMMIT_LOCK=threading.Lock()
def _local_json(path):
    st=os.stat(path,follow_symlinks=False)
    if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_mode&0o077: raise ValueError('config')
    with open(path) as f:return json.load(f)
def _token():
    token=ET.parse(PREF).getroot().attrib.get('PlexOnlineToken')
    if not token or len(token)>512: raise ValueError('token')
    return token
def _plex(path,method='GET',query=None):
    if not path.startswith('/') or '?' in path or '#' in path: raise ValueError('path')
    url=BASE+path+('?' + urllib.parse.urlencode(query,doseq=True,safe='[]!') if query else '')
    req=urllib.request.Request(url,method=method,headers={'X-Plex-Token':_token(),'Accept':'application/xml'})
    with OPENER.open(req,timeout=TIMEOUT) as r:
        if r.status not in ((200, 204) if method == 'PUT' else (200,)): raise ValueError('plex_status')
        body=r.read(MAX_RESPONSE+1)
        if len(body)>MAX_RESPONSE: raise ValueError('response_limit')
    if method == 'PUT' and not body: return ET.Element('MediaContainer')
    return ET.fromstring(body)
def _identity(machine):
    expected=_local_json(BASEDIR+'/pin.json').get('machineIdentifier')
    actual=_plex('/identity').attrib.get('machineIdentifier')
    if not expected or actual!=expected or machine!=expected: raise ValueError('identity')
    sec=_plex('/library/sections'); found=[x for x in sec.findall('Directory') if x.attrib.get('key')=='1' and x.attrib.get('type')=='movie']
    if len(found)!=1 or [x.attrib.get('path') for x in found[0].findall('Location')]!=['/mnt/zurg/special']: raise ValueError('section')
    return actual
def health():
    try:
        m=subprocess.run(['/usr/bin/findmnt','-rn','-M','/mnt/zurg','-o','SOURCE,FSTYPE,MAJ:MIN'],capture_output=True,text=True,timeout=5,check=True).stdout.split()
        fs=subprocess.run(['/usr/bin/stat','-f','-c','%T','/mnt/zurg'],capture_output=True,text=True,timeout=5,check=True).stdout.strip()
        return {'ok':len(m)==3 and m[:2]==['zurg-magic:','fuse.rclone'] and re.fullmatch(r'\d+:\d+',m[2]) is not None and fs in ('fuse','fuseblk','fuse.rclone')}
    except Exception:return {'ok':False}
def _item(node):
    ident=int(node.attrib['ratingKey']); parts=[p.attrib['file'] for p in node.findall('.//Part')]
    if ident<=0 or not parts or any(not p.startswith('/mnt/zurg/special/') or '\\' in p or '/..' in p for p in parts): raise ValueError('parts')
    return {'id':ident,'parts':[hashlib.sha256(x.encode()).hexdigest() for x in parts]}
def inventory(machine):
    ident=_identity(machine); root=_plex('/library/sections/1/all',query={'type':1}); items=[_item(x) for x in root.findall('Video')]
    if len({x['id'] for x in items})!=len(items) or int(root.attrib.get('size','-1'))!=len(items): raise ValueError('inventory')
    eq=_plex('/library/sections/1/all',query={'type':1,'label':'2147483640'}); ne=_plex('/library/sections/1/all',query={'type':1,'label!':'2147483640'})
    if eq.findall('Video') or int(eq.attrib.get('size','-1'))!=0 or sorted(int(x.attrib['ratingKey']) for x in ne.findall('Video'))!=sorted(x['id'] for x in items): raise ValueError('filter')
    return {'ok':True,'machine':ident,'section':{'key':'1','type':'movie','root':'/mnt/zurg/special'},'declared':int(root.attrib['size']),'items':items}
def _label_name(node): return node.attrib.get('tag') if node.tag=='Label' else node.attrib.get('title') if node.tag=='Directory' else None
def collection_node():
    found=[x for x in _plex('/library/sections/1/collections').findall('Directory') if x.attrib.get('title')==COLLECTION]
    if len(found)>1 or found and found[0].attrib.get('smart')!='1': raise ValueError('collection_collision')
    return found[0] if found else None
def collection_id():
    c=collection_node(); return int(c.attrib['ratingKey']) if c is not None and c.attrib.get('ratingKey','').isdigit() else None
def labels(machine,ids):
    allids={x['id'] for x in inventory(machine)['items']}
    if not isinstance(ids,list) or len(ids)!=len(set(ids)) or not set(ids)<=allids: raise ValueError('ids')
    opts=_plex('/library/sections/1/label'); found=[x.attrib.get('id') or x.attrib.get('key') for x in opts if _label_name(x)==LABEL]
    if len(found)>1: raise ValueError('label_collision')
    lid=int(found[0]) if found and str(found[0]).isdigit() else None; tagged=[]
    if lid is not None: tagged=[int(x.attrib['ratingKey']) for x in _plex('/library/sections/1/all',query={'type':1,'label':str(lid)}).findall('Video')]
    if len(tagged)!=len(set(tagged)) or not set(tagged)<=allids: raise ValueError('label_members')
    return {'ok':True,'label_id':lid,'tagged':sorted(tagged),'collection_id':collection_id()}
def _writes_enabled():
    s=os.stat(BASEDIR+'/write-enabled',follow_symlinks=False)
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or stat.S_IMODE(s.st_mode)!=0o600: raise ValueError('write_marker')
def commit(machine,mode,baseline,ops,desired,collection_members):
    if mode not in ('pilot','apply') or not isinstance(baseline,dict) or set(baseline)!={'label_id','collection_id','owned'}: raise ValueError('commit_request')
    if not isinstance(ops,list) or len(ops)>(1 if mode=='pilot' else 10) or not isinstance(desired,list) or not isinstance(collection_members,list): raise ValueError('commit_request')
    if any(type(x) is not int or x<=0 for x in desired+collection_members) or len(set(desired))!=len(desired) or len(set(collection_members))!=len(collection_members): raise ValueError('commit_request')
    if not isinstance(baseline['owned'],list) or any(type(x) is not int or x<=0 for x in baseline['owned']): raise ValueError('commit_request')
    _writes_enabled()
    with COMMIT_LOCK:
        allids=sorted(x['id'] for x in inventory(machine)['items'])
        snap=labels(machine,allids)
        if snap['label_id']!=baseline['label_id'] or snap['collection_id']!=baseline['collection_id'] or snap['tagged']!=sorted(baseline['owned']): raise ValueError('baseline_changed')
        if mode=='pilot' and (baseline['label_id'] is not None or baseline['collection_id'] is not None or baseline['owned'] or len(ops)!=1): raise ValueError('pilot_scope')
        if mode=='apply' and (type(baseline['label_id']) is not int or type(baseline['collection_id']) is not int): raise ValueError('apply_scope')
        if set(desired).intersection(collection_members): raise ValueError('membership_shape')
        known={x['id']:x['parts'] for x in inventory(machine)['items']}
        seen=set()
        for op in ops:
            if not isinstance(op,dict) or set(op)!={'id','parts','add'} or type(op['id']) is not int or op['id'] in seen or type(op['add']) is not bool or known.get(op['id'])!=op['parts']: raise ValueError('operation_shape')
            seen.add(op['id'])
            if (op['id'] in desired)!=op['add']: raise ValueError('desired_shape')
        expected=(set(baseline['owned']) | {x['id'] for x in ops if x['add']}) - {x['id'] for x in ops if not x['add']}
        if sorted(expected)!=desired or sorted(set(known)-expected)!=collection_members: raise ValueError('desired_shape')
        for op in ops: change(machine,op['id'],op['parts'],op['add'])
        check=labels(machine,sorted(known))
        if check['tagged']!=desired: raise ValueError('label_verify')
        lid=check['label_id']
        if lid is None: raise ValueError('label_missing')
        if mode=='pilot':
            collection(machine,collection_members,lid,True)
        else:
            if check['collection_id']!=baseline['collection_id']: raise ValueError('collection_changed')
            collection(machine,collection_members,lid,False)
        final=labels(machine,sorted(known))
        if final['tagged']!=desired or final['label_id']!=lid or final['collection_id'] is None: raise ValueError('final_readback')
        c=collection_node()
        children=sorted(int(x.attrib['ratingKey']) for x in _plex(c.attrib['key'].removesuffix('/children')+'/children').findall('Video'))
        if children!=collection_members: raise ValueError('final_readback')
        return {'ok':True,'collection_id':final['collection_id'],'label_id':lid,'owned':final['tagged']}
def collection(machine,ids,label_id,create):
    _identity(machine)
    if type(label_id) is not int or label_id<=0 or not isinstance(ids,list) or len(ids)!=len(set(ids)): raise ValueError('collection_request')
    c=collection_node()
    if c is None and create:
        if not os.path.exists(BASEDIR+'/write-enabled'): raise ValueError('write_disabled')
        uri='server://'+machine+'/com.plexapp.plugins.library/library/sections/1/all?type=1&label%21='+str(label_id)
        _plex('/library/collections','POST',{'type':1,'title':COLLECTION,'smart':1,'sectionId':1,'uri':uri}); c=collection_node()
    if c is None: raise ValueError('collection_missing')
    key=c.attrib.get('key','').removesuffix('/children')
    if not re.fullmatch(r'/library/(?:metadata|collections)/\d+',key): raise ValueError('collection_key')
    children=sorted(int(x.attrib['ratingKey']) for x in _plex(key+'/children').findall('Video'))
    inverse=sorted(int(x.attrib['ratingKey']) for x in _plex('/library/sections/1/all',query={'type':1,'label!':str(label_id)}).findall('Video'))
    if children!=sorted(ids) or inverse!=sorted(ids): raise ValueError('collection_members')
    return {'ok':True,'collection_id':int(c.attrib['ratingKey']),'label_id':label_id}
def change(machine,ident,parts,add):
    if not os.path.exists(BASEDIR+'/write-enabled'): raise ValueError('write_disabled')
    if type(ident) is not int or ident<=0 or type(add) is not bool or not isinstance(parts,list) or not parts or add and len(parts)!=1: raise ValueError('change_request')
    known={x['id']:x['parts'] for x in inventory(machine)['items']}
    if known.get(ident)!=parts: raise ValueError('parts_changed')
    video=_plex('/library/metadata/'+str(ident),query={'includeFields':1}).find('Video')
    if video is None or int(video.attrib.get('ratingKey','-1'))!=ident: raise ValueError('metadata')
    actual=[p.attrib.get('file','') for p in video.findall('.//Part')]
    if [hashlib.sha256(x.encode()).hexdigest() for x in actual]!=parts: raise ValueError('parts_changed')
    names=[_label_name(x) for x in video.findall('.//Label')]
    if any(n is None for n in names) or len(names)!=len(set(names)): raise ValueError('label_duplicate')
    fields=[x for x in video.findall('Field') if x.attrib.get('name')=='label']
    if len(fields)>1: raise ValueError('label_locked')
    locked=fields[0].attrib.get('locked') if fields else video.attrib.get('label.locked','0')
    if locked not in ('0','1'): raise ValueError('label_locked')
    updated=names+[LABEL] if add and LABEL not in names else [n for n in names if n!=LABEL] if not add else names
    if updated!=names:
        q={'type':1,'id':ident,'label.locked':locked}
        if add:
            for i,n in enumerate(updated): q['label[%d].tag.tag'%i]=n
        else:q['label[].tag.tag-']=LABEL
        _plex('/library/sections/1/all','PUT',q)
    got=_plex('/library/metadata/'+str(ident),query={'includeFields':1}).find('Video'); gf=[] if got is None else [x for x in got.findall('Field') if x.attrib.get('name')=='label']
    gl=gf[0].attrib.get('locked') if len(gf)==1 else got.attrib.get('label.locked','0') if got is not None and not gf else None
    if got is None or [hashlib.sha256(p.attrib.get('file','').encode()).hexdigest() for p in got.findall('.//Part')]!=parts or gl!=locked or [_label_name(x) for x in got.findall('.//Label')]!=updated: raise ValueError('label_verify')
    return {'ok':True,'id':ident,'parts':[hashlib.sha256(x.encode()).hexdigest() for x in parts]}
def dispatch(op,q):
    if op=='health':return health()
    if op not in ('inventory','labels','commit'):raise ValueError('operation')
    machine=q.get('machine'); _identity(machine)
    if op=='inventory':return inventory(machine)
    if op=='labels':return labels(machine,q.get('ids'))
    if op=='commit':return commit(machine,q.get('mode'),q.get('baseline'),q.get('ops'),q.get('desired'),q.get('collection_members'))
    raise ValueError('operation')
class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'; server_version='PlexScopedGateway'; sys_version=''
    def log_message(self,*args):pass
    def setup(self):
        self.request.settimeout(TIMEOUT)
        super().setup()
    def reply(self,status,obj):
        b=json.dumps(obj,separators=(',',':')).encode(); self.send_response(status); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(b))); self.send_header('Connection','close'); self.end_headers(); self.wfile.write(b); self.close_connection=True
    def do_POST(self):
        path=self.path
        if path not in ('/v1/health','/v1/inventory','/v1/labels','/v1/commit'):return self.reply(404,{'ok':False,'stage':'not_found'})
        if self.client_address[0]!=SOURCE or not self.connection.getpeercert():return self.reply(403,{'ok':False,'stage':'forbidden'})
        try:
            if self.headers.get('Transfer-Encoding') or not re.fullmatch('[0-9]{1,6}',self.headers.get('Content-Length','')):raise ValueError()
            n=int(self.headers['Content-Length'])
            if n>MAX_BODY:return self.reply(413,{'ok':False,'stage':'too_large'})
            q=json.loads(self.rfile.read(n).decode()); op=path.rsplit('/',1)[-1]
            allowed={'health':set(),'inventory':{'machine'},'labels':{'machine','ids'},'commit':{'machine','mode','baseline','ops','desired','collection_members'}}[op]
            if not isinstance(q,dict) or set(q)!=allowed:raise ValueError()
            self.reply(200,dispatch(op,q))
        except Exception:self.reply(400,{'ok':False,'stage':'request_failed'})
    def do_GET(self):self.reply(405,{'ok':False,'stage':'method'})
    def do_PUT(self):self.reply(405,{'ok':False,'stage':'method'})
    def do_DELETE(self):self.reply(405,{'ok':False,'stage':'method'})
    def do_PATCH(self):self.reply(405,{'ok':False,'stage':'method'})
    def do_OPTIONS(self):self.reply(405,{'ok':False,'stage':'method'})
def main():
    srv=http.server.HTTPServer((HOST,PORT),Handler); srv.request_queue_size=8; srv.timeout=TIMEOUT
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.minimum_version=ssl.TLSVersion.TLSv1_2; ctx.load_cert_chain(BASEDIR+'/server.crt',BASEDIR+'/server.key'); ctx.load_verify_locations(BASEDIR+'/client-ca.crt'); ctx.verify_mode=ssl.CERT_REQUIRED
    srv.tls_context=ctx
    original_get_request=srv.get_request
    def get_request():
        sock,addr=original_get_request(); sock.settimeout(TIMEOUT)
        try:return ctx.wrap_socket(sock,server_side=True),addr
        except Exception:sock.close(); raise
    srv.get_request=get_request
    srv.serve_forever(poll_interval=.5)
if __name__=='__main__':main()
