import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceSpeech } from '../runtime/deviceSpeech.ts';

function deferred() { let resolve; const promise=new Promise(done=>{resolve=done;});return {promise,resolve}; }
const localVoices=[{lang:'en-US',localService:false},{lang:'zh-CN',localService:true},{lang:'en-GB',localService:true}];
function device(overrides={}) {
 const spoken=[], stopped=[], ended=deferred();
 return {spoken,stopped,ended,engine:{getSupportedVoices:async()=>({voices:localVoices}),speak:async value=>{spoken.push(value);await ended.promise;},stop:async()=>{stopped.push(true);},...overrides}};
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('English playback prefers a local voice and settles when a card closes even if the engine never resolves cancelled speech',async()=>{
 const d=device(), speech=createDeviceSpeech(d.engine), controller=new AbortController(), playing=[];
 const run=speech.play('orchard',{signal:controller.signal,onPlayingChange:value=>playing.push(value)});
 await turn();
 assert.equal(d.spoken.length,1);
 assert.equal(d.spoken[0].voice,2);
 assert.equal(d.spoken[0].lang,'en-GB');
 assert.deepEqual(playing,[true]);
 controller.abort();
 await run;
 assert.deepEqual(playing,[true,false]);
 assert.equal(d.stopped.length,2);
});

test('closing while voice discovery waits never starts speech or leaves a pending playback',async()=>{
 const waiting=deferred(), d=device({getSupportedVoices:()=>waiting.promise}), speech=createDeviceSpeech(d.engine), controller=new AbortController();
 const run=speech.play('abandon',{signal:controller.signal});
 await turn();controller.abort();await run;
 waiting.resolve({voices:localVoices});await turn();
 assert.deepEqual(d.spoken,[]);
});

test('the newest word wins when earlier native stop callbacks arrive late',async()=>{
 const firstStop=deferred();let stops=0;
 const d=device({stop:async()=>{if(++stops===1)await firstStop.promise;}}), speech=createDeviceSpeech(d.engine);
 const old=speech.play('old',{}), latest=speech.play('latest',{});
 await turn();assert.deepEqual(d.spoken.map(value=>value.text),['latest']);
 firstStop.resolve();await old;
 assert.deepEqual(d.spoken.map(value=>value.text),['latest']);
 d.ended.resolve();await latest;
});

test('an old card cancellation cannot stop the next word',async()=>{
 const d=device(), speech=createDeviceSpeech(d.engine), oldCard=new AbortController();
 const old=speech.play('old',{signal:oldCard.signal});await turn();
 const next=speech.play('next',{});await turn();await old;
 const before=d.stopped.length;oldCard.abort();await turn();
 assert.equal(d.stopped.length,before);
 assert.deepEqual(d.spoken.map(value=>value.text),['old','next']);
 d.ended.resolve();await next;
});

test('unavailable offline English voices produce installation guidance without choosing another language or a network voice',async()=>{
 const d=device({getSupportedVoices:async()=>({voices:localVoices.slice(0,2)})});
 await assert.rejects(createDeviceSpeech(d.engine).play('apple',{}),/手机尚未安装英语语音/);
 assert.deepEqual(d.spoken,[]);
});

test('normal speech completion clears playing state and removes its abort listener',async()=>{
 const d=device(), speech=createDeviceSpeech(d.engine), controller=new AbortController(), playing=[];
 const run=speech.play('apple',{signal:controller.signal,onPlayingChange:value=>playing.push(value)});await turn();
 d.ended.resolve();await run;const stops=d.stopped.length;controller.abort();await turn();
 assert.deepEqual(playing,[true,false]);assert.equal(d.stopped.length,stops);
});
