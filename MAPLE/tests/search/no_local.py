"""Model-free retrieval tests. Run python -B tests/search/no_local.py [--real]."""
import ast
import json
from pathlib import Path
import sqlite3
import sys

sys.dont_write_bytecode=True
root=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(root))
source=(root/'engine/search.py').read_text('utf-8')
tree=ast.parse(source)
allowed=set('json math re sqlite3 time unicodedata collections functools'.split())
for node in ast.walk(tree):
    if isinstance(node,ast.Import):
        assert all(x.name in allowed for x in node.names)
    if isinstance(node,ast.ImportFrom):
        assert node.module in allowed

def guard(event,args):
    if event.startswith(('socket.','subprocess.','os.system','ctypes.dlopen')):
        raise AssertionError(event)
    if event=='import' and args[0].split('.')[0] in {'torch','onnxruntime','numpy','transformers','maple_semantic'}:
        raise AssertionError(args[0])
sys.addaudithook(guard)
from engine import search as s

def protect(c):
    def policy(op,table,*args):
        if op==sqlite3.SQLITE_READ and table not in {'assets','categories','asset_roles','maple_docs','sqlite_master'} and not (table or '').startswith('maple_fts'):
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK
    c.set_authorizer(policy)

c=sqlite3.connect(':memory:')
c.row_factory=sqlite3.Row
c.executescript("""
CREATE TABLE assets(rid INTEGER PRIMARY KEY,id TEXT UNIQUE,sha TEXT,rel TEXT,name TEXT,status TEXT,category TEXT,group_name TEXT,label TEXT,kind TEXT,confidence TEXT,reviewed INTEGER,duration REAL,duplicates INTEGER,transcribed TEXT,has_voice INTEGER,has_music INTEGER,payload TEXT);
CREATE TABLE categories(id TEXT PRIMARY KEY,payload TEXT);
CREATE TABLE asset_roles(sha TEXT,role TEXT,sync REAL,origin TEXT,PRIMARY KEY(sha,role));
""")
for code,label in [('bell','门铃'),('unknown','待听')]:
    c.execute("INSERT INTO categories VALUES(?,?)",(code,json.dumps(dict(id=code,label=label))))
def add(key,sha=None,family=None,hz=1000,dur=1.,silent=False,voice=0,music=0,status='ok',cat='bell'):
    sha=sha or key
    name='门铃'+key+'.wav'
    label,group=('门铃','日常') if cat=='bell' else ('待听','待听')
    tx='今晚一起去看星星' if voice else ''
    d=dict(name=name,id=key,sha=sha,rel=name,label=label,family=family or sha,transcript=tx,duration=dur,
           features=dict(centroid_hz=hz,low_ratio=.1,high_ratio=.5,hits_per_sec=1.,flatness=.16,silent=silent),
           hits=[.1],rms_db=-16.,peak_db=-5.,channels=2,rate=48000)
    c.execute("INSERT INTO assets VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (key,sha,name,name,status,cat,group,label,'音效','high',0,dur,0,tx,voice,music,json.dumps(d)))
add('a')
add('b',hz=1001)
add('c',hz=5600,dur=3.)
add('d',family='a')
add('e',sha='a',family='other')
add('f',silent=True)
add('g',status='bad')
add('h',music=1,cat='unknown')
add('i',voice=1,cat='unknown')
add('j',cat='unknown')
c.execute("INSERT INTO asset_roles VALUES('b','Whoosh',0,'manual')")
s.build(c)
protect(c)
def ids(**args):
    return [d['id'] for d in s.search(c,**args)['items']]
assert ids(similar='a')==['b','c'],ids(similar='a')
assert ids(similar='a',maximum=2)==['b']
assert not ids(similar='missing') and not ids(similar='f')
assert 'h' in ids(voice='no') and 'i' not in ids(voice='no')
assert 'h' not in ids(voice='clean') and ids(voice='speech')==['i']
assert ids(q='“今晚一起去看星星”')==['i']
assert ids(role='woosh')==['b']
assert s._roles('BRAAAM + ambiance')[0]==('Braam','Ambience')
calls=[]
ids(q='屋外响起短促的门铃声',semantic=lambda *a:calls.append(a))
assert not calls
for rid,bits in c.execute('SELECT rid,bits FROM maple_docs').fetchall():
    c.execute("UPDATE maple_docs SET bits=? WHERE rid=?",(json.dumps(json.loads(bits)[:13]),rid))
assert ids(similar='a')[0]=='b'
c.execute("UPDATE assets SET status='bad' WHERE id='b'")
s.update(c,2)
assert 'b' not in ids(similar='a')
print('PASS: isolated search, acoustic order, duplicate exclusion, old schema, roles, quoted speech, voice modes')
if '--real' in sys.argv:
    c=sqlite3.connect((root/'MAPLE.sqlite3').as_uri()+'?mode=ro',uri=True)
    c.row_factory=sqlite3.Row
    protect(c)
    sources=c.execute("""SELECT id,sha,payload FROM assets WHERE status='ok' AND category!='unknown'
        GROUP BY category HAVING count(distinct sha)>=8 ORDER BY count(distinct sha) DESC LIMIT 12""").fetchall()
    hit=0
    for key,sha,raw in sources:
        ref=json.loads(raw)
        results=s.search(c,similar=key,limit=5)['items']
        hit+=bool(results)
        for d in results:
            assert d['id']!=key and d.get('sha')!=sha
            if ref.get('family'):assert ref['family']!=d.get('family')
    assert hit>=10,(hit,len(sources))
    print('PASS: read-only catalogue similarity',hit,'/',len(sources))
