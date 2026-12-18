'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createMaple}=require('../app/maple-ipc.cjs');
const {mediaResponse}=require('../app/protocol.cjs');
const id='0123456789abcdef0123';

function mock(t,onMessage,options={}){
  const launches=[],requests=[],native=[];
  const start=(exe,args,opts)=>{
    const child=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),kill(){this.killed=true;}
    });
    launches.push({exe,args,opts,child});
    child.stdin.setEncoding('utf8');
    child.stdin.on('data',line=>{
      assert.ok(line.endsWith('\n'));
      const req=JSON.parse(line);
      requests.push(req);
      onMessage(req,child);
    });
    return child;
  };
  const api=createMaple({start,drag:list=>native.push(list),reveal:f=>native.push(f),...options});
  t.after(()=>api.close());
  const media=(url,headers={},method='GET')=>mediaResponse(new Request(url,{method,headers}),
    ()=>{throw Error('No host file grants');},api.media);
  return {...api,media,launches,requests,native};
}

test('one lazy process, JSON lines, UTF-8 boundaries, request ids, backend errors and reconnection',async t=>{
  const api=mock(t,(req,proc)=>{
    if(req.op==='search'){
      const buf=Buffer.from(JSON.stringify({id:req.id,result:{items:['测试']}})+'\n'+
        '{"id":1,"result":{"total":2}}\r\n');
      const i=buf.indexOf(Buffer.from('测'))+1;
      proc.stdout.write(buf.subarray(0,i));proc.stdout.write(buf.subarray(i));
    }else if(req.id===3)proc.stdout.write('{"id":3,"error":"组合不可用"}\n');
    else if(req.id===4)proc.emit('exit',1);
    else if(req.id===5)proc.stdout.write('malformed\n');
    else if(req.id>5)proc.stdout.write(JSON.stringify({id:req.id,result:{total:7}})+'\n');
  });
  assert.equal(api.launches.length,0);
  const pair=await Promise.all([api.request('status'),api.request('search',{q:'发出\n“哐”声'})]);
  assert.deepEqual(pair,[{total:2},{items:['测试']}]);
  assert.equal(api.launches.length,1);
  const {exe,args,opts}=api.launches[0];
  assert.equal(exe,path.join(os.homedir(),'AppData','Local','Programs','Python','Python312','python.exe'));
  assert.deepEqual(args,['-I','-B','-X','utf8','-u','D:/MAPLE声音索引/engine/slate_bridge.py']);
  assert.equal(opts.windowsHide,true);
  assert.equal(opts.shell,false);
  await assert.rejects(api.request('prepare',{combo:'01',mode:'full'}),/组合不可用/);
  await assert.rejects(api.request('status'),/未连接/);
  await assert.rejects(api.request('status'),/格式错误/);
  assert.equal((await api.request('status')).total,7);
  assert.equal(api.launches.length,3);
  api.close();
  assert.ok(api.launches.every(x=>x.child.killed));
});

test('timeout rejects all pending operations and does not replay',async t=>{
  const api=mock(t,()=>{},{timeout:25});
  const pending=await Promise.allSettled([api.request('render',{layers:[{id,gain:-9,offset:0,cut:0,end:1}]}),api.request('status')]);
  assert.ok(pending.every(r=>r.status==='rejected'&&/超时/.test(r.reason.message)));
  assert.equal(api.requests.length,2);
  assert.equal(api.launches.length,1);
  assert.ok(api.launches[0].child.killed);
});

test('untrusted operations, ids, paths and abusive parameters never reach Python',async t=>{
  const api=mock(t,()=>{},{timeout:5});
  for(const [op,d] of [
    ['eval',{}],['status',{path:'x'}],['search',{limit:121}],['search',{filename:'x'}],
    ['prepare',{ids:['D:/private.wav']}],['prepare',{ids:[id],path:'x'}],
    ['prepare',{ids:Array(65).fill(id)}],['prepare',{combo:'02',mode:'omit',slot:3}],
    ['prepare',{combo:'05',mode:'solo',slot:0}],['render',{layers:[{id,gain:13}]}],
    ['render',{layers:[{id,path:'x'}]}],['render',{layers:[{id,cut:-1}]}],
    ['render',{layers:[{id,offset:Infinity}]}],['reveal',{token:'a'.repeat(48)}],
    ['drag',{tokens:['D:/private.wav']}],['drag',{tokens:Array(65).fill('a'.repeat(48))}]
  ])await assert.rejects(api.request(op,d),{code:'EINVAL'});
  assert.equal(api.launches.length,0);
  assert.equal(api.native.length,0);
});

test('token-only stream, range, reveal, native drag; no aliases, hard links, stale or non-audio targets',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'SlateTest-Maple-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const allowed=path.join(dir,'库');
  fs.mkdirSync(allowed);
  const file=path.join(allowed,'测试.wav');
  fs.writeFileSync(file,'abcdefghij');
  let target=file;
  const api=mock(t,(req,p)=>p.stdout.write(JSON.stringify({id:req.id,result:{
    files:[{path:target,name:'展示.wav',duration:2}]}})+'\n'),{locations:[allowed]});
  const select=()=>api.request('prepare',{ids:[id]});
  const result=await select();
  assert.ok(!JSON.stringify(result).includes(dir));
  const [{token,url,name}]=result.files;
  assert.equal(name,'展示.wav');
  assert.equal(url,'slate-media://maple/'+token);
  const range=await api.media(url,{Range:'bytes=3-6'});
  assert.equal(range.status,206);
  assert.equal(range.headers.get('Content-Range'),'bytes 3-6/10');
  assert.equal(await range.text(),'defg');
  assert.equal((await api.media(url,{},'HEAD')).headers.get('Content-Length'),'10');
  assert.equal((await api.media(url,{Range:'bytes=100-'})).status,416);
  assert.equal((await api.media(url+'?path=x')).status,403);
  assert.equal((await api.media('slate-media://maple/'+encodeURIComponent(file))).status,403);
  const dragging=api.request('drag',{tokens:[token]});
  assert.deepEqual(api.native,[[file]]); // Dispatch before the first await.
  await dragging;
  await api.request('reveal',{token});
  assert.equal(api.native.at(-1),file);
  assert.equal(api.requests.length,1);
  fs.writeFileSync(file,'changed');
  await assert.rejects(api.request('reveal',{token}));
  assert.equal((await api.media(url)).status,403);
  for(target of [path.join(dir,'other.wav'),path.join(allowed,'x.exe')]){
    fs.writeFileSync(target,'not media');
    await assert.rejects(select());
  }
  fs.linkSync(file,path.join(dir,'hard.wav'));
  target=file;
  await assert.rejects(select());
  fs.symlinkSync(dir,path.join(allowed,'alias'),'junction');
  target=path.join(allowed,'alias','other.wav');
  await assert.rejects(select());
  api.close();
  assert.equal((await api.media(url)).status,403);
});
