// Uses only a fresh throwaway site and synthetic accounts. No real profile or passwords.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';

const code = fileURLToPath(new URL('../', import.meta.url));
const python = process.env.VOCAB_QA_PYTHON || join(code,'.venv/bin/python');
const state = await mkdtemp(join(tmpdir(), 'vocab-hosted-qa-'));
const socket = createServer(); socket.listen(0,'127.0.0.1'); await once(socket,'listening');
const port = socket.address().port; await new Promise(r=>socket.close(r));
const base = 'http://127.0.0.1:'+port;
const env = {...process.env, VOCAB_HOST_ROOT:state,VOCAB_PUBLIC_ORIGIN:base,VOCAB_BIND_ORIGIN:'1'};
const remote = process.env.VOCAB_QA_LINUX === '1';
const runnerName='vocab-smoke-'+randomUUID();
const remotePort=18748;
const image=process.env.VOCAB_QA_IMAGE || 'learn-english-hosted:r20261123-01';
if (!/^learn-english-hosted:[A-Za-z0-9_.-]+$/.test(image)) throw Error('Unexpected QA image');
const site = remote ? spawn('ssh',['-o','BatchMode=yes','-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=10','-L', '127.0.0.1:'+port+':127.0.0.1:'+remotePort, 'archts', 'docker run --rm --name '+runnerName+' --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,size=180m,mode=1777 --tmpfs /state:rw,uid=10001,gid=10001,size=768m,mode=0700 -p 127.0.0.1:'+remotePort+':8000 -e VOCAB_BIND_ORIGIN=1 -e VOCAB_PUBLIC_ORIGIN='+base+' '+image],{stdio:['ignore','ignore','inherit']}) : spawn(python,['-m','uvicorn','hosted.gateway:app','--port',String(port),'--no-access-log'],{cwd:code,env,stdio:['ignore','ignore','inherit']});
let browser;
try {
  for (let n=0;n<100;n++) { if (await fetch(base+'/healthz').then(r=>r.ok).catch(()=>false)) break; if (site.exitCode!==null) throw Error('QA site failed'); await delay(100); }
  const inviteOwner = (remote ? execFileSync('ssh',['-o','BatchMode=yes','archts','docker exec '+runnerName+' python -m hosted.manage invite --owner'],{encoding:'utf8'}) : execFileSync(python,['-m','hosted.manage','invite','--owner'],{cwd:code,env,encoding:'utf8'})).trim();
  const password=randomUUID()+'x';
  browser=await chromium.launch(); const ctx=await browser.newContext(); const page=await ctx.newPage();
  const post = (path, body) => page.evaluate(async ({path,body}) => {
    const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if (!r.ok) throw Error(path+' HTTP '+r.status+' '+(await r.text()).slice(0,160)); return r.json();
  }, {path,body});
  async function register(url,email){
    await page.goto(url); await page.getByLabel('邮箱',{exact:true}).fill(email);
    await page.getByLabel('密码',{exact:true}).fill(password); await page.getByRole('button',{name:'注册账号'}).click();
    await page.locator('[data-view=dashboard]').first().waitFor({timeout:60000});
  }
  await register(inviteOwner,'owner@example.test'); console.log('PASS: invite -> registration -> authenticated learning dashboard');
  const a=await post('/api/items',{text:'journey',item_type:'word',meaning_zh:'旅行',priority:'core',primary_skill:'reading',practice_skills:['reading']});
  const {tasks}=await post('/api/items/'+a.id+'/practice?skill=reading',{});assert.ok(tasks.length);
  const task=tasks[0];const result=await post('/api/practice/'+task.id+'/submit',{user_answer:'旅行',self_rating:'success'});assert.ok(result);
  const read=(path)=>page.evaluate(async p=>{const r=await fetch(p);if(!r.ok)throw Error(p+' '+r.status);return r.json()},path);
  const article=await post('/api/reading/articles',{title:'Only in the first library',content:'An independently saved article about a long journey through the forest.'});
  const video=await page.evaluate(async()=>{
    const f=new FormData(); f.set('file',new File(['synthetic-private-media'], 'private-lesson.webm',{type:'video/webm'}));
    const r=await fetch('/api/learning/video-library',{method:'POST',body:f});if(!r.ok)throw Error('upload '+r.status);return r.json();
  });
  assert.equal(await page.evaluate(async id=>(await fetch('/api/learning/video-library/'+id+'/file')).text(),video.id),'synthetic-private-media');
  const details=await read('/api/items/'+a.id); assert.equal(details.id,a.id); assert.equal(details.practiced_today,true);
  const sets=await post('/api/learning/sets',{name:'私有测试词单',entries:[{text:'journey'}]});
  const settings=await read('/api/settings');const changed=await page.evaluate(async practice=>(await fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({practice:{...practice,cross_skill_scoring_enabled:false}})})).ok,settings.practice);
  assert.ok(changed);assert.equal((await read('/api/settings')).practice.cross_skill_scoring_enabled,false);
  console.log('PASS: real practice submission, private reading material, study set and per-account preference');
  const stale=await ctx.newPage(); await stale.goto(base); await stale.locator('[data-view=dashboard]').first().waitFor();
  await page.bringToFront(); await page.goto(base+'/account');await page.getByRole('button',{name:'创建邀请链接'}).click();
  const friend=await page.locator('#invite-link').inputValue();await page.getByRole('button',{name:'退出登录'}).click();await page.getByRole('heading',{name:'登录',exact:true}).waitFor();
  await register(friend,'friend@example.test');
  assert.equal(await page.evaluate(async id=>(await fetch('/api/learning/video-library/'+id+'/file')).status,video.id),404);
  const their=await read('/api/learning/sets'); assert.ok(their.learning_sets.every(s=>s.id!==sets.id));
  const theirArticles=await read('/api/reading/articles'); assert.ok(!JSON.stringify(theirArticles).includes('Only in the first library'));
  const theirItems=await read('/api/items'); assert.ok(theirItems.items.every(i=>i.id!==a.id)); assert.equal((await read('/api/settings')).practice.cross_skill_scoring_enabled,true);
  const same=await post('/api/items',{text:'journey',item_type:'word',meaning_zh:'旅行',primary_skill:'reading',practice_skills:['reading']});
  assert.equal((await read('/api/items/'+same.id)).practiced_today,false);
  console.log('PASS: both learners choose journey; only the original learner has practiced it today');
  await stale.bringToFront(); await stale.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await stale.getByText('此标签页的登录已失效或账号已切换。',{exact:false}).waitFor();
  console.log('PASS: second learner has independent progress/material/settings, previous tab invalidates');
  await page.bringToFront();await page.goto(base+'/account');assert.equal(await page.getByRole('button',{name:'创建邀请链接'}).count(),0);
  await page.getByRole('button',{name:'退出登录'}).click();await page.goto(friend);
  await page.getByLabel('邮箱',{exact:true}).fill('unused@example.test');await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'注册账号'}).click();await page.getByRole('alert').waitFor();
  await page.goto(base+'/account/login'); await page.getByLabel('邮箱',{exact:true}).fill('owner@example.test'); await page.getByLabel('密码',{exact:true}).fill(password); await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.locator('[data-view=dashboard]').first().waitFor();assert.ok((await read('/api/learning/sets')).learning_sets.some(s=>s.id===sets.id));
  console.log('PASS: single use, owner re-login and persisted learning state');
} finally {
  await browser?.close(); if(remote) { try{execFileSync('ssh',['-o','BatchMode=yes','archts','docker stop '+runnerName],{stdio:'ignore',timeout:45000});}catch{} } if(site.exitCode===null && site.signalCode===null) {const exited=once(site,'exit'); site.kill('SIGTERM'); await exited;}
  await rm(state,{recursive:true,force:true});
}
