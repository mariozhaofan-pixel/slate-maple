'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseRange,mediaResponse}=require('../app/protocol.cjs');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
test('HTTP range boundaries, suffixes and files above 4GiB',()=>{
  assert.deepEqual(parseRange('bytes=4294967297-',4294967300),{start:4294967297,end:4294967299});
  assert.deepEqual(parseRange('bytes=-3',12),{start:9,end:11});
  assert.deepEqual(parseRange('bytes=0-100',12),{start:0,end:11});
  for(const v of ['bytes=-0','other=0-1','bytes=4-3','bytes=5-','bytes=0-1,2-4'])assert.equal(parseRange(v,5),null);
});
test('media handler streams only scoped local media and validates byte ranges',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'SlateRange-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const name=path.join(dir,'片段 01 #100%.mp4');
  fs.writeFileSync(name,'0123456789');
  const q=(f,headers={},method='GET')=>mediaResponse(new Request('slate-media://local/'+encodeURIComponent(f),{headers,method}),p=>{
    if(p!==name)throw Error('denied');return p;
  });
  const r=await q(name,{range:'bytes=2-4'});
  assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 2-4/10');
  assert.equal(await r.text(),'234');
  assert.equal((await q(name,{range:'bytes=99-'})).status,416);
  assert.equal((await q(name,{},'HEAD')).headers.get('content-length'),'10');
  assert.equal((await q('C:/test.exe')).status,403);
  assert.equal((await q(name,{},'POST')).status,403);
});
