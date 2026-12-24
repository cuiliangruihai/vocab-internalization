import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { zipSync } from 'fflate';
import { createProfileSnapshots, profileDigest, profileZipOptions } from '../runtime/profileDelta.ts';
import { createProfileJournal } from '../runtime/profileJournal.ts';
import { encodeBytes } from '../runtime/encoding.ts';

function device() {
 const disk=new Map(), writes=[];
 let failing;
 return {disk,writes,setFailure:fn=>{failing=fn;},files:{
  read:async name=>disk.get(name)??null,
  write:async(name,value)=>{writes.push({name,bytes:value.length});if(failing?.(name)){disk.set(name,value.slice(0,20));throw new Error('disk full');}disk.set(name,value);},
  rename:async(from,to)=>{
   if(failing?.('rename'))throw new Error('disk full');
   assert.ok(disk.has(from));
   disk.set(to,disk.get(from));
   disk.delete(from);
   if(failing?.('renamed'))throw new Error('disk full');
  },
  remove:async name=>{disk.delete(name);},
  list:async()=>[...disk.keys()],
 }};
}

test('normal answers persist a small delta and reopen with exactly the acknowledged bytes', async()=>{
 const d=device(), store=createProfileJournal(d.files), capture=await createProfileSnapshots(null);
 assert.equal(await store.read(),null);
 const before={db:randomFillSync(new Uint8Array(2*1024*1024))};
 await store.write(await capture(before));
 d.writes.length=0;
 const after={db:before.db.slice()};after.db[18000]^=1;
 await store.write(await capture(after));
 assert.ok(d.writes.reduce((n,x)=>n+x.bytes,0)<40_000,JSON.stringify(d.writes));
 assert.deepEqual(await createProfileJournal(d.files).read(),after);
});

for(const phase of ['delta','journal']) test(`an interrupted ${phase} write keeps the previous commit recoverable`,async()=>{
 const d=device(), store=createProfileJournal(d.files), capture=await createProfileSnapshots(null);
 await store.read();
 const before={db:new Uint8Array([1,2,3])};
 await store.write(await capture(before));
 d.setFailure(name=>name.includes(phase));
 await assert.rejects(store.write(await capture({db:new Uint8Array([4,5,6])})),/disk full/);
 d.setFailure();
 assert.deepEqual(await createProfileJournal(d.files).read(),before);
});

test('legacy profiles migrate without rewriting the full base and survive compaction cleanup',async()=>{
 const d=device();
 const before={db:randomFillSync(new Uint8Array(70_000)), 'audio/example':new Uint8Array([2])};
 const archive=zipSync(before,profileZipOptions);
 d.disk.set('learning-profile-a.json',JSON.stringify({revision:8,digest:await profileDigest(archive),data:encodeBytes(archive)}));
 const store=createProfileJournal(d.files), restored=await store.read();
 assert.deepEqual(restored,before);
 const capture=await createProfileSnapshots(restored,store.history());
 const after={...before,db:before.db.slice()};after.db[17000]^=1;
 await store.write(await capture(after));
 assert.equal(d.writes.some(w=>w.name.includes('-base-')),false);
 assert.deepEqual(await createProfileJournal(d.files).read(),after);
 const compact=await createProfileSnapshots(after,{count:128,bytes:0,base:store.history().base});
 const next={db:new Uint8Array([9]),empty:new Uint8Array()};
 await store.write(await compact(next));
 const lastCapture=await createProfileSnapshots(next);
 const last={...next,db:new Uint8Array([8])};
 await store.write(await lastCapture(last));
 assert.deepEqual(await createProfileJournal(d.files).read(),last);
 assert.equal(d.disk.has('learning-profile-a.json'),true);
 assert.equal(d.disk.has(d.writes.find(x=>x.name.includes('-delta-')).name),false);
});

const migrationFailures = [
  { phase: 'initial manifest', matches: name => name.endsWith('.tmp') },
  { phase: 'rename', matches: name => name === 'rename' },
  { phase: 'rename acknowledgement', matches: name => name === 'renamed' },
  { phase: 'delta', matches: name => name.includes('-delta-') },
  { phase: 'journal', matches: name => /^learning-journal-[ab]\.json$/.test(name) },
];
for (const revision of [8, 9]) {
  for (const { phase, matches } of migrationFailures) {
    test(`an interrupted revision ${revision} legacy migration ${phase} preserves the original profile and can retry`, async () => {
      const storage = device();
      const before = { db: new Uint8Array([1, 2, 3]), 'audio/example': new Uint8Array([4]) };
      const archive = zipSync(before, profileZipOptions);
      const legacy = JSON.stringify({ revision, digest: await profileDigest(archive), data: encodeBytes(archive) });
      storage.disk.set('learning-profile-a.json', legacy);
      const store = createProfileJournal(storage.files);
      const restored = await store.read();
      const capture = await createProfileSnapshots(restored, store.history());
      const after = { ...before, db: new Uint8Array([5, 6, 7]) };
      storage.setFailure(matches);
      await assert.rejects(store.write(await capture(after)), /disk full/);
      assert.equal(storage.disk.get('learning-profile-a.json'), legacy);
      storage.setFailure();
      const reopened = createProfileJournal(storage.files);
      const recovered = await reopened.read();
      assert.deepEqual(recovered, before);
      const retry = await createProfileSnapshots(recovered, reopened.history());
      await reopened.write(await retry(after));
      assert.deepEqual(await createProfileJournal(storage.files).read(), after);
    });
  }
}

test('corrupted committed migration manifests cannot resurrect an older legacy profile', async () => {
  const storage = device();
  const archive = zipSync({ db: new Uint8Array([1]) }, profileZipOptions);
  storage.disk.set('learning-profile-a.json', JSON.stringify({ revision: 8, digest: await profileDigest(archive), data: encodeBytes(archive) }));
  const store = createProfileJournal(storage.files);
  const restored = await store.read();
  const capture = await createProfileSnapshots(restored, store.history());
  await store.write(await capture({ db: new Uint8Array([2]) }));
  storage.disk.set('learning-journal-a.json', 'corrupt');
  storage.disk.set('learning-journal-b.json', 'corrupt');
  await assert.rejects(createProfileJournal(storage.files).read(), /校验失败/);
});

test('a missing or corrupted latest data file falls back to the older complete generation',async()=>{
 for(const corrupt of [false,true]){
  const d=device(),store=createProfileJournal(d.files),capture=await createProfileSnapshots(null);
  await store.read();const before={db:new Uint8Array([1])};await store.write(await capture(before));
  await store.write(await capture({db:new Uint8Array([2])}));
  const delta=d.writes.find(x=>x.name.includes('-delta-')).name;
  if(corrupt)d.disk.set(delta,'broken');else d.disk.delete(delta);
  assert.deepEqual(await createProfileJournal(d.files).read(),before);
 }
});

test('corrupt-only manifests or transient read failures never open an empty or stale profile',async()=>{
 const d=device();d.disk.set('learning-journal-a.json','corrupt');
 const store=createProfileJournal(d.files);
 await assert.rejects(store.read(),/校验失败/);
 await assert.rejects(store.write({kind:'snapshot',data:new Uint8Array(),from:'',to:''}),/先打开/);
 await assert.rejects(createProfileJournal({...d.files,read:async()=>{throw new Error('read failed');}}).read(),/read failed/);
});

test('a data read error is reported even when an older generation is readable', async()=>{
 const d=device(),store=createProfileJournal(d.files),capture=await createProfileSnapshots(null);
 await store.read();await store.write(await capture({db:new Uint8Array([1])}));
 await store.write(await capture({db:new Uint8Array([2])}));
 const read=d.files.read;
 await assert.rejects(createProfileJournal({...d.files,read:async name=>{if(name.includes('-delta-'))throw new Error('read denied');return read(name);}}).read(),/read denied/);
});

for(const phase of ['delta','journal']) test(`interrupted compaction ${phase} preserves the complete delta history`,async()=>{
 const d=device(),store=createProfileJournal(d.files),capture=await createProfileSnapshots(null);
 await store.read();await store.write(await capture({db:new Uint8Array([1])}));
 const before={db:new Uint8Array([2])};await store.write(await capture(before));
 const compact=await createProfileSnapshots(before,{count:128,bytes:0,base:store.history().base});
 d.setFailure(name=>name.includes(phase));
 await assert.rejects(store.write(await compact({db:new Uint8Array([3])})),/disk full/);
 d.setFailure();assert.deepEqual(await createProfileJournal(d.files).read(),before);
});

test('more than 128 learning writes squash their deltas, retain the base, and still recover the previous commit',async()=>{
 const d=device(),store=createProfileJournal(d.files),capture=await createProfileSnapshots(null);
 await store.read();let content={db:randomFillSync(new Uint8Array(256*1024))};
 await store.write(await capture(content));
 let previous;
 for(let i=0;i<132;i++){
  previous=content;
  content={db:content.db.slice()};content.db[i*17]^=1;
  await store.write(await capture(content));
 }
 assert.equal(d.writes.filter(x=>x.name.includes('-base-')).length,1);
 assert.ok(d.writes.filter(x=>x.name.includes('-delta-')).every(x=>x.bytes<30_000));
 assert.ok(store.history().count<10);
 assert.deepEqual(await createProfileJournal(d.files).read(),content);
 const latest=d.writes.filter(x=>x.name.includes('-delta-')).at(-1).name;
 d.disk.set(latest,'broken');
 assert.deepEqual(await createProfileJournal(d.files).read(),previous);
});

test('cleanup stays bounded per answer and resumes safely after reopening',async()=>{
 const d=device(),store=createProfileJournal(d.files),capture=await createProfileSnapshots(null);
 await store.read();await store.write(await capture({db:new Uint8Array([1])}));
 await store.write(await capture({db:new Uint8Array([2])}));
 for(let i=0;i<20;i++)d.disk.set(`learning-profile-delta-99-${i.toString(16)}.json`,'orphan');
 d.disk.set('learner-document.json','keep');
 const reopened=createProfileJournal(d.files);let content=await reopened.read();
 const next=await createProfileSnapshots(content,reopened.history());
 await reopened.write(await next({db:new Uint8Array([3])}));
 assert.equal([...d.disk.keys()].filter(x=>x.startsWith('learning-profile-delta-99-')).length,16);
 for(let i=0;i<5;i++){
  const s=createProfileJournal(d.files);content=await s.read();
  const c=await createProfileSnapshots(content,s.history());
  await s.write(await c({db:new Uint8Array([4+i])}));
 }
 assert.equal([...d.disk.keys()].filter(x=>x.startsWith('learning-profile-delta-99-')).length,0);
 assert.equal(d.disk.get('learner-document.json'),'keep');
});
