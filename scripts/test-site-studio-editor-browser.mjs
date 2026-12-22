/** Real Chromium + actual React StudioEditor, isolated mock HTTP boundary.
 * No production URLs/credentials. Requires clean Vite dependencies and Chrome.
 */
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fixture=mkdtempSync(path.join(root,'.studio-editor-test-'));
const profile=mkdtempSync(path.join(tmpdir(),'studio-chrome-'));
const pageDoc=text=>({title:'Fixture',tree:{id:'root',type:'page',children:[{id:'start',type:'heading',props:{level:1,text}}]}});
let doc=pageDoc('Initial fixture'),revision=0,writes=0,server,chrome,socket;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=15000){const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await pause(100);}throw new Error('Timed out: '+label+' ('+String(last)+')');}
const json=(res,data,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
try {
  writeFileSync(path.join(fixture,'index.html'),'<!doctype html><html><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>');
  writeFileSync(path.join(fixture,'entry.tsx'),`import React from 'react'; import {createRoot} from 'react-dom/client'; import StudioEditor from '../src/features/site-builder/studio/StudioEditor'; window.confirm=()=>true;createRoot(document.getElementById('root')!).render(<StudioEditor accountId="fixture-account"/>);`);
  server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0,strictPort:true},plugins:[{name:'studio-fixture',configureServer(vite){vite.middlewares.use(async(req,res,next)=>{
    if(!req.url?.startsWith('/api/site-builder/'))return next();
    const route=req.url.slice('/api/site-builder'.length);
    if(route==='/sites')return json(res,[{id:1,subdomain:'fixture'}]);
    if(route==='/sites/1/pages')return json(res,[{id:1,slug:'index',revision,published:0}]);
    if(route==='/sites/1/collections')return json(res,[]);
    if(route==='/pages/1' && req.method==='GET')return json(res,{id:1,revision,layoutTree:doc});
    if(route==='/pages/1' && req.method==='PATCH'){
      let body='';for await(const chunk of req)body+=chunk;
      const payload=JSON.parse(body);
      if(payload.expectedRevision!==revision)return json(res,{error:'Page changed in another session'},409);
      doc=payload.layoutTree;revision++;writes++;return json(res,{success:true,revision});
    }
    return json(res,{error:'Unexpected fixture request '+route},404);
  });}}]});
  await server.listen();
  const port=server.httpServer.address().port;
  chrome=spawn(process.env.CHROMIUM || 'chromium',['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','ignore']});
  let launchError;chrome.on('error',e=>{launchError=e;});
  const cdpPort=await until(()=>{if(launchError)throw launchError;if(chrome.exitCode!==null)throw new Error('Chromium exited '+chrome.exitCode);const f=path.join(profile,'DevToolsActivePort');return existsSync(f)&&readFileSync(f,'utf8').split('\n')[0];},'Chrome debug port');
  const targets=await (await fetch('http://127.0.0.1:'+cdpPort+'/json/list')).json();
  const target=targets.find(t=>t.type==='page');assert.ok(target);
  socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  let seq=0;const pending=new Map();
  socket.addEventListener('message',e=>{const response=JSON.parse(e.data);const entry=pending.get(response.id);if(entry){pending.delete(response.id);clearTimeout(entry.timer);if(response.error)entry.reject(new Error(response.error.message));else entry.resolve(response.result);}});
  const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout '+method));},10000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  const clickText=async text=>assert.equal(await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled);if(!b)return false;b.click();return true})()`),true,'Click '+text);
  const addHeading=async()=>assert.equal(await evaluate("(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.lastElementChild?.textContent==='Heading');if(!b)return false;b.click();return true})()"),true);
  const hasText=text=>evaluate('document.body.innerText.includes('+JSON.stringify(text)+')');
  await cdp('Page.enable');
  await cdp('Page.navigate',{url:'http://127.0.0.1:'+port+'/'+path.basename(fixture)+'/index.html'});
  await until(()=>hasText('Initial fixture'),'editor hydrated');
  await addHeading();
  await until(()=>hasText('Save changes'),'dirty state');
  await clickText('Save changes');
  await until(()=>writes===1 && doc.tree.children.length===2,'saved new element');
  await until(()=>evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Save'&&!b.disabled)"),'save complete');
  console.log('PASS browser palette insertion and revision-guarded save');
  assert.equal(await evaluate("(()=>{const label=[...document.querySelectorAll('label')].find(l=>l.textContent.includes('Local backup'));const box=label?.querySelector('input');if(!box||box.disabled)return false;box.click();return box.checked})()"),true);
  await addHeading();
  await until(()=>evaluate("localStorage.getItem('sonic-studio-draft:v1:fixture-account:1')!==null"),'local draft backup');
  revision++;doc=pageDoc('External revision');
  await clickText('Save changes');
  await until(()=>hasText('Server revision changed'),'conflict banner');
  assert.equal(writes,1);
  assert.equal(await evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Save changes'&&b.disabled)"),true);
  await clickText('Reload saved page');
  await until(()=>hasText('External revision'),'reload new server revision');
  await until(()=>hasText('Export JSON'),'stale backup offered without applying it');
  assert.equal(await evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Restore draft'&&b.disabled)"),true);
  console.log('PASS browser local backup, conflict pause, explicit reload and stale recovery guard');
} finally {
  if(socket)socket.close();
  if(chrome && chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),pause(2000)]);}
  if(server)await server.close();
  rmSync(fixture,{recursive:true,force:true});rmSync(profile,{recursive:true,force:true});
}
