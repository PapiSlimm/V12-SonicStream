/**
 * W1 isolated HTTP + SQL regression suite. Node >=22.13 (node:sqlite).
 * Real Express routing, actual Studio TS modules, real SQLite DDL/queries.
 * Auth is intentionally stubbed; the entitlement middleware is real.
 * Nothing contacts Stripe, Firebase or a deployed URL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import ts from 'typescript';
import express from 'express';
import 'express-async-errors';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(path.join(root, '.w1-test-'));
const sourceFiles = [
  'server/services/SiteCompiler.ts', 'server/services/SiteStudioPolicy.ts', 'server/services/SiteStudioStore.ts',
  'server/services/SiteStudioMigration.ts', 'server/middleware/siteStudio.ts',
  'server/routes/sitebuilder.ts', 'server/routes/publicSites.ts', 'server/utils/naming.ts',
  'src/features/site-builder/studio/studioCore.ts', 'src/features/site-builder/studio/draftRecovery.ts',
];
function write(file, value) { const full = path.join(tmp,file); mkdirSync(path.dirname(full),{recursive:true}); writeFileSync(full,value); }
for (const file of sourceFiles) {
  const result = ts.transpileModule(readFileSync(path.join(root,file),'utf8'), { fileName:file, reportDiagnostics:true, compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.ESNext } });
  assert.equal((result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file);
  write(file.replace(/\.ts$/,'.js'), result.outputText);
}
write('package.json','{"type":"module"}');
write('server/db.js',`
  import { snakeToCamel } from './utils/naming.js';
  export const isPostgres = () => false;
  export const get = async (sql, p=[]) => { const row=globalThis.w1db.prepare(sql).get(...p); return row ? snakeToCamel({...row}) : undefined; };
  export const all = async (sql, p=[]) => snakeToCamel(globalThis.w1db.prepare(sql).all(...p).map(row=>({...row})));
  export const run = async (sql, p=[]) => { const r=globalThis.w1db.prepare(sql).run(...p); return {lastID:Number(r.lastInsertRowid),changes:Number(r.changes)}; };
  export const exec = async sql => globalThis.w1db.exec(sql);
  let queue=Promise.resolve();
  export async function transaction(fn) {
    const work=queue.then(async()=>{ await exec('BEGIN IMMEDIATE'); try { const r=await fn({get,all,run,exec}); await exec('COMMIT'); return r; } catch(e) { await exec('ROLLBACK'); throw e; } });
    queue=work.catch(()=>{}); return work;
  }
`);
write('server/domains/identity/auth.js',`export const authenticateToken = (req,res,next) => { if (!req.headers['x-test-user']) return res.sendStatus(401); req.user={id:req.headers['x-test-user']}; next(); };`);
const load = name => import(pathToFileURL(path.join(tmp,name)).href);
const compiler = await load('server/services/SiteCompiler.js');
const policy = await load('server/services/SiteStudioPolicy.js');
const history = await load('src/features/site-builder/studio/studioCore.js');
const recovery = await load('src/features/site-builder/studio/draftRecovery.js');
const migration = await load('server/services/SiteStudioMigration.js');
const studio = (await load('server/routes/sitebuilder.js')).default;
const publicSites = (await load('server/routes/publicSites.js')).default;
const doc = (text='Hello') => ({title:'Test',tree:{id:'root',type:'page',children:[{id:'h',type:'heading',props:{text,level:1}}]}});
const future = new Date(Date.now()+86_400_000).toISOString();
const subscribed = {subscriptionTier:'visionary', subscriptionStatus:'active', stripeSubscriptionId:'sub_test', subscriptionPeriodEnd:future};

test('entitlement: active paid evidence, admin, expired/canceled/free and forged tier',()=>{
  assert.equal(policy.canUseSiteStudio(subscribed),true);
  assert.equal(policy.canUseSiteStudio({...subscribed,subscriptionStatus:'trialing'}),true);
  assert.equal(policy.canUseSiteStudio({userType:'admin'}),true);
  assert.equal(policy.canUseSiteStudio({subscriptionTier:'pro',subscriptionStatus:'active',founder:1}),true); // free founders have no Stripe subscription
  for (const u of [{...subscribed,subscriptionTier:'star'},{...subscribed,subscriptionStatus:'canceled'},{...subscribed,subscriptionStatus:'past_due'},{...subscribed,subscriptionPeriodEnd:'2000-01-01'},{...subscribed,stripeSubscriptionId:null},{...subscribed,subscriptionPeriodEnd:null},{subscriptionTier:'pro',subscriptionStatus:'active'},undefined]) assert.equal(policy.canUseSiteStudio(u),false);
});
test('all palette components and responsive/3D styling validate and compile',()=>{
  const rootDoc={tree:{id:'root',type:'page',children:history.PALETTE.map(p=>p.make())}};
  assert.deepEqual(compiler.validatePage(rootDoc),[]);
  const result=compiler.compilePage(rootDoc);
  assert.deepEqual(result.errors,[]);
  assert.match(result.html,/type="submit">Send/);
  assert.match(result.css,/@media/);
  assert.match(result.css,/:hover/);
});
test('schema rejects malformed/duplicate/unauthorized nodes, bad CSS and bad URLs',()=>{
  const cases=[
    null, {tree:{id:'root',type:'script'}},
    {tree:{id:'root',type:'page',children:[{id:'root',type:'text'}]}},
    {tree:{id:'root',type:'page',children:{}}},
    {tree:{id:'root',type:'page',styles:{base:{position:'fixed;z-index:999'}}}},
    {tree:{id:'root',type:'page',styles:{base:{background:'url(javascript:alert(1))'}}}},
    {tree:{id:'root',type:'page',children:[{id:'x',type:'link',props:{href:'javascript:alert(1)'}}]}},
    {tree:{id:'root',type:'page',children:[{id:'x',type:'text',props:{text:42}}]}},
    {tree:{id:'root',type:'page',children:[{id:'x',type:'text',props:{onClick:'evil'}}]}},
  ];
  for (const bad of cases) assert.ok(compiler.validatePage(bad).length,JSON.stringify(bad));
  let deep={id:'deep',type:'div'}; for(let i=0;i<42;i++) deep={id:'n'+i,type:'div',children:[deep]};
  assert.ok(compiler.validatePage({tree:{id:'root',type:'page',children:[deep]}}).length);
});
test('compiler escapes metadata, text, attributes and CMS; bounds nested repeats',()=>{
  const d={title:'" onload="bad&',tree:{id:'root',type:'page',children:[{id:'i',type:'image',props:{src:'https://example.com/a?x=1&y=2',alt:'" onerror="bad'}},{id:'l',type:'link',props:{href:'{{posts.href}}',text:'{{posts.title}}'}}]}};
  const c=compiler.compilePage(d,{posts:[{href:'javascript:alert(1)',title:'<script>bad</script>'}]});
  assert.deepEqual(c.errors,[]);
  const rendered=compiler.renderDocument(d,c,'','/sites/test');
  assert.match(rendered,/&quot; onerror=&quot;bad/); assert.match(rendered,/x=1&amp;y=2/);
  assert.match(rendered,/href="#"/); assert.ok(!rendered.includes('<script>'));
  assert.match(rendered,/content="&quot; onload=&quot;bad&amp;"/);
  const nested={tree:{id:'root',type:'page',repeat:'posts',children:[{id:'r',type:'div',repeat:'posts',children:[{id:'x',type:'text',props:{text:'x'}}]}]}};
  assert.ok(compiler.compilePage(nested,{posts:Array.from({length:200},()=>({}))}).errors.length);
});
test('editor undo/redo: grouped changes, discrete edits, and form clone IDs',()=>{
  let s=history.initialHistory(doc('A'));
  s=history.historyReducer(s,{type:'update',fn:()=>doc('B')});
  s=history.historyReducer(s,{type:'update',fn:()=>doc('C')});
  s=history.historyReducer(s,{type:'commit'});
  s=history.historyReducer(s,{type:'undo'});
  assert.equal(s.present.tree.children[0].props.text,'A');
  s=history.historyReducer(s,{type:'redo'});
  assert.equal(s.present.tree.children[0].props.text,'C');
  s=history.historyReducer(s,{type:'edit',fn:()=>doc('D')});
  s=history.historyReducer(s,{type:'undo'});
  assert.equal(s.present.tree.children[0].props.text,'C');
  const form=history.PALETTE.find(p=>p.type==='form').make();
  const clone=history.cloneWithIds(form); assert.notEqual(form.props.formId,clone.props.formId);
});

test('W2 design tokens, responsive grid, and interaction style cascade',()=>{
  const d=doc();
  d.tree.styles={base:{'--ss-accent':'#112233','--ss-space':'24px',display:'grid',gridTemplateColumns:'repeat(3, minmax(0, 1fr))',gap:'var(--ss-space)'},tablet:{gridTemplateColumns:'repeat(2, minmax(0, 1fr))'},mobile:{gridTemplateColumns:'1fr'}};
  d.tree.children[0].styles={base:{color:'var(--ss-accent)',gridColumn:'span 1'},tablet:{fontSize:'20px'},mobile:{fontSize:'16px'},hover:{color:'#ffffff'},pressed:{color:'#000000'}};
  const c=compiler.compilePage(d);
  assert.deepEqual(c.errors,[]);
  assert.match(c.css,/--ss-accent:#112233/);
  assert.match(c.css,/gap:var\(--ss-space\)/);
  assert.match(c.css,/max-width:640px.*grid-template-columns:1fr/);
  assert.equal(history.resolveNodeStyles(d.tree.children[0],'mobile','hover').color,'#ffffff');
  assert.equal(history.resolveNodeStyles(d.tree.children[0],'mobile','hover').fontSize,'16px');
  assert.equal(history.resolveNodeStyles(d.tree.children[0],'tablet').fontSize,'20px');
  for(const [key,value] of [['--ss-accent','url(https://example.com)'],['--ss-space','201px'],['--other','red'],['--ss-radius','10px;position:fixed']]){
    const bad=structuredClone(d); bad.tree.styles.base[key]=value;
    assert.ok(compiler.validatePage(bad).length,key);
  }
  const bad=structuredClone(d); bad.tree.children[0].styles.base['--ss-accent']='#aabbcc';
  assert.ok(compiler.validatePage(bad).length);
});
test('W2 row-major insertion handles second row and empty grid',()=>{
  const r=(left,top)=>({left,top,bottom:top+80,width:100});
  const rects=[r(0,0),r(110,0),r(0,100),r(110,100)];
  assert.equal(history.calculateGridInsertionIndex(rects,{x:5,y:140}),2);
  assert.equal(history.calculateGridInsertionIndex(rects,{x:205,y:140}),4);
  assert.equal(history.calculateGridInsertionIndex(rects,{x:205,y:30}),2);
  assert.equal(history.calculateGridInsertionIndex([],{x:0,y:0}),0);
});

test('W3 linked instances synchronize explicitly, detach, and keep distinct IDs',()=>{
  const d=doc('original');
  const result=history.duplicateLinked(d.tree,'h');
  assert.ok(result); assert.notEqual(result.id,'h');
  const a=history.findNode(result.tree,'h'), b=history.findNode(result.tree,result.id);
  assert.equal(a.componentId,b.componentId);
  assert.equal(history.cloneWithIds(a).componentId,undefined);
  const edited=history.updateNode(result.tree,'h',n=>({...n,props:{...n.props,text:'changed'}}));
  assert.equal(history.findNode(edited,result.id).props.text,'original');
  const synced=history.syncLinked(edited,'h');
  assert.equal(history.findNode(synced,result.id).props.text,'changed');
  assert.deepEqual(compiler.validatePage({...d,tree:synced}),[]);
  assert.ok(!compiler.compilePage({...d,tree:synced}).html.includes(a.componentId));
  const detached=history.detachLinked(synced,result.id);
  assert.equal(history.findNode(detached,result.id).componentId,undefined);
  assert.equal(history.syncLinked(detached,'h'),null);
  const invalid=structuredClone(d); invalid.tree.componentId='bad';
  assert.ok(compiler.validatePage(invalid).length);
  const form=history.PALETTE.find(p=>p.type==='form').make();
  assert.equal(history.duplicateLinked({...d.tree,children:[form]},form.id),null);
  const section={id:'section',type:'section',children:[{id:'child',type:'text',props:{text:'one'}}]};
  const nested=history.duplicateLinked({...d.tree,children:[section]},section.id);
  assert.ok(nested);
  const peer=history.findNode(nested.tree,nested.id);
  assert.notEqual(peer.children[0].id,'child');
  assert.equal(history.componentEligible(nested.tree,peer.children[0].id),false);
  const changed=history.updateNode(nested.tree,'child',n=>({...n,props:{text:'two'}}));
  const syncedTree=history.syncLinked(changed,section.id);
  assert.equal(history.findNode(syncedTree,nested.id).children[0].props.text,'two');
  assert.notEqual(history.findNode(syncedTree,nested.id).children[0].id,'child');
  let state=history.initialHistory({...d,tree:changed});
  state=history.historyReducer(state,{type:'edit',fn:v=>({...v,tree:syncedTree})});
  state=history.historyReducer(state,{type:'undo'});
  assert.equal(history.findNode(state.present.tree,nested.id).children[0].props.text,'one');

});
test('W3 recovery validates bounded records, scopes keys, rejects stale revisions and conflicting writes',()=>{
  const original=doc('draft');
  const raw=recovery.encodeBackup(original,4,compiler.validatePage);
  const backup=recovery.decodeBackup(raw,compiler.validatePage);
  assert.deepEqual(backup.doc,original);
  assert.equal(recovery.canRestore(backup,4),true);
  assert.equal(recovery.canRestore(backup,5),false);
  assert.notEqual(recovery.draftKey('alice',1),recovery.draftKey('bob',1));
  assert.notEqual(recovery.draftKey('alice',1),recovery.draftKey('alice',2));
  assert.equal(recovery.decodeBackup('broken',compiler.validatePage),null);
  assert.equal(recovery.decodeBackup('x'.repeat(950001),compiler.validatePage),null);
  assert.equal(recovery.encodeBackup({tree:{id:'root',type:'script'}},4,compiler.validatePage),null);
  const map=new Map(), storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const key=recovery.draftKey('alice',1);
  assert.equal(recovery.writeBackup(storage,key,null,raw),true);
  assert.equal(recovery.writeBackup(storage,key,null,'overwrite'),false);
  assert.equal(storage.getItem(key),raw);
  assert.equal(recovery.writeBackup(storage,key,raw,null),true);
  assert.equal(storage.getItem(key),null);
});

test('W4 safe structural moves preserve identity, avoid cycles and handle same-parent insertion',()=>{
  const root={id:'root',type:'page',children:[{id:'a',type:'section',children:[{id:'child',type:'text'}]},{id:'b',type:'text'},{id:'c',type:'div',children:[]}]};
  for(const target of ['missing','b','child','a']) assert.equal(history.moveNode(root,'a',target,0),null);
  assert.equal(history.moveNode(root,'root','c',0),null);
  assert.equal(history.moveNode(root,'a','root',1),root);
  assert.deepEqual(history.reorderSibling(root,'a',1).children.map(n=>n.id),['b','a','c']);
  assert.equal(history.reorderSibling(root,'a',-1),null);
  const moved=history.moveNode(root,'a','c',0);
  assert.deepEqual(moved.children.map(n=>n.id),['b','c']);
  assert.equal(history.findNode(moved,'a').children[0].id,'child');
  assert.deepEqual(compiler.validatePage({tree:moved}),[]);
  const forms={id:'root',type:'page',children:[{id:'f1',type:'form'},{id:'f2',type:'form'}]};
  assert.ok(compiler.validatePage({tree:history.moveNode(forms,'f1','f2',0)}).length);
  assert.equal(root.children.length,3);
});
test('W4 explicit spacing snap preserves CSS expressions and unrelated styles',()=>{
  const input={padding:'9px 15px',margin:'-5px 0px',gap:'var(--ss-space)',width:'13px',rowGap:'3.5px',columnGap:'10%'};
  assert.deepEqual(history.snapSpacing(input,8),{padding:'8px 16px',margin:'-8px 0px',gap:'var(--ss-space)',width:'13px',rowGap:'0px',columnGap:'10%'});
  assert.equal(input.padding,'9px 15px');
});

test('real HTTP/SQLite Studio regression workflow', async t=>{
  const db = new DatabaseSync(path.join(tmp,'regression.sqlite')); globalThis.w1db=db;
  const schema=readFileSync(path.join(root,'server/services/MigrationService.ts'),'utf8');
  for(const table of ['users','artists','artist_sites','site_pages','site_page_revisions','site_collections','site_collection_items','site_form_submissions']) {
    const ddl=schema.match(new RegExp('CREATE TABLE IF NOT EXISTS '+table+' \\([\\s\\S]*?\\n\\s*\\);'))?.[0];
    assert.ok(ddl,table);
    db.exec(ddl);
  }
  for(const [table,column,definition] of [['artist_sites','site_title','TEXT'],['artist_sites','seo_description','TEXT'],['artist_sites','published','INTEGER DEFAULT 0'],['users','subscription_status','TEXT'],['users','subscription_period_end','TEXT'],['users','stripe_subscription_id','TEXT'],['users','founder','INTEGER DEFAULT 0']]) {
    if(!db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===column)) db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);
  }
  const makeUser=db.prepare('INSERT INTO users(id,email,name,user_type,subscription_tier,subscription_status,subscription_period_end,stripe_subscription_id) VALUES(?,?,?,?,?,?,?,?)');
  for(const [id,tier,status,sub] of [['alice','visionary','active','sub_a'],['bob','pro','active','sub_b'],['free','free','active',null],['forged','pro','active',null],['past','pro','past_due','sub_c']]) makeUser.run(id,id+'@example.invalid',id,'artist',tier,status,future,sub);
  db.prepare('INSERT INTO artists(id,user_id,name) VALUES(?,?,?)').run(101,'alice','Artist');
  db.prepare('INSERT INTO artist_sites(artist_id,subdomain,layout) VALUES(?,?,?)').run(101,'legacy','{}');
  db.prepare('INSERT INTO artist_sites(artist_id,subdomain,layout) VALUES(?,?,?)').run('alice','old-studio','studio');
  db.prepare('INSERT INTO artist_sites(artist_id,subdomain,layout) VALUES(?,?,?)').run('unknown','unmatched','studio');
  await migration.migrateSiteStudio(); await migration.migrateSiteStudio();
  assert.deepEqual(db.prepare('SELECT owner_user_id FROM artist_sites ORDER BY id').all().map(r=>r.owner_user_id),['alice','alice',null]);
  const app=express(); app.use(express.json()); app.use('/api/site-builder',studio); app.use('/sites',express.urlencoded({extended:false}),publicSites);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{await new Promise(r=>server.close(r)); db.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const call=async(url,{user='alice',method='GET',body}={})=>{
    const r=await fetch(base+url,{method,headers:{...(user?{'x-test-user':user}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const raw=await r.text(); let json; try{json=JSON.parse(raw)}catch{json=raw} return {status:r.status,data:json,headers:r.headers};
  };
  const api=(url,opts)=>call('/api/site-builder'+url,opts);
  let siteId,pageId,secondId,rev=0;
  await t.test('auth and entitlement enforced on list, unlock and create',async()=>{
    assert.equal((await api('/sites',{user:null})).status,401);
    for(const user of ['free','forged','past']) {
      assert.equal((await api('/sites',{user})).status,403);
      assert.equal((await api('/unlock',{user,method:'POST'})).status,403);
      assert.equal((await api('/sites',{user,method:'POST',body:{subdomain:'denied'}})).status,403);
    }
    assert.equal((await api('/unlock',{method:'POST'})).status,200);
  });
  await t.test('site creation atomic and duplicates rejected; string owner distinct from artist ID',async()=>{
    db.exec("CREATE TRIGGER reject_home BEFORE INSERT ON site_pages BEGIN SELECT RAISE(ABORT,'injected home failure'); END");
    assert.notEqual((await api('/sites',{method:'POST',body:{subdomain:'broken'}})).status,200);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM artist_sites WHERE subdomain='broken'").get().n,0);
    db.exec('DROP TRIGGER reject_home');
    const r=await api('/sites',{method:'POST',body:{subdomain:'w1-test',siteTitle:'Test'}});
    assert.equal(r.status,200,JSON.stringify(r.data)); siteId=r.data.id;
    const owner=db.prepare('SELECT owner_user_id,artist_id FROM artist_sites WHERE id=?').get(siteId);
    assert.equal(owner.owner_user_id,'alice'); assert.equal(owner.artist_id,101);
    assert.notEqual((await api('/sites',{method:'POST',body:{subdomain:'w1-test'}})).status,200);
    const pages=await api('/sites/'+siteId+'/pages'); pageId=pages.data[0].id; assert.equal(pages.data.length,1);
    assert.equal((await call('/sites/w1-test')).status,404);
  });
  await t.test('foreign user cannot read, edit, preview, publish or restore',async()=>{
    for(const [url,method,body] of [
      ['/sites/'+siteId+'/pages','GET'],['/pages/'+pageId,'GET'],['/pages/'+pageId,'PATCH',{layoutTree:doc(),expectedRevision:0}],
      ['/pages/'+pageId+'/preview','POST',{layoutTree:doc()}],['/sites/'+siteId+'/publish','POST',{}],
      ['/pages/'+pageId+'/revisions/1/restore','POST',{expectedRevision:0}],['/sites/'+siteId+'/forms/submissions','GET']
    ]) assert.equal((await api(url,{user:'bob',method,body})).status,404,url);
  });
  await t.test('save validates layout, tracks revisions and rejects stale writes; DB failure rolls back',async()=>{
    assert.equal((await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:{tree:{id:'root',type:'script'}},expectedRevision:0}})).status,400);
    assert.equal((await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:doc()}})).status,400);
    db.exec("CREATE TRIGGER reject_revision BEFORE INSERT ON site_page_revisions BEGIN SELECT RAISE(ABORT,'fail'); END");
    assert.notEqual((await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:doc(),expectedRevision:0}})).status,200);
    assert.equal(db.prepare('SELECT revision FROM site_pages WHERE id=?').get(pageId).revision,0);
    db.exec('DROP TRIGGER reject_revision');
    const r=await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:doc('First'),expectedRevision:0}}); assert.equal(r.status,200,JSON.stringify(r.data)); rev=r.data.revision; assert.equal(rev,1);
    assert.equal((await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:doc('stale'),expectedRevision:0}})).status,409);
    assert.equal((await api('/pages/'+pageId+'/revisions')).data.length,1);
  });
  await t.test('publish failure on second page keeps draft, prior revisions and live snapshot unchanged',async()=>{
    const r=await api('/sites/'+siteId+'/pages',{method:'POST',body:{slug:'shows'}}); assert.equal(r.status,200); secondId=r.data.id;
    const design=doc('Live'); design.tree.children[0].componentId='cmp_test'; design.tree.styles={base:{display:'grid','--ss-space':'16px',gap:'var(--ss-space)'},mobile:{gridTemplateColumns:'1fr'}};
    let pub=await api('/sites/'+siteId+'/publish',{method:'POST',body:{draft:{pageId,layoutTree:design,expectedRevision:rev}}});
    assert.equal(pub.status,200,JSON.stringify(pub.data)); rev=pub.data.revision;
    assert.match((await call('/sites/w1-test')).data,/Live/);
    assert.match((await call('/sites/w1-test')).data,/--ss-space:16px/);
    assert.deepEqual((await api('/pages/'+pageId)).data.layoutTree.tree.styles,design.tree.styles);
    assert.equal((await api('/pages/'+pageId)).data.layoutTree.tree.children[0].componentId,'cmp_test');
    db.exec('CREATE TRIGGER fail_second_publish BEFORE UPDATE OF compiled_html ON site_pages WHEN OLD.id='+secondId+" BEGIN SELECT RAISE(ABORT,'second page failure'); END");
    pub=await api('/sites/'+siteId+'/publish',{method:'POST',body:{draft:{pageId,layoutTree:doc('NOT LIVE'),expectedRevision:rev}}});
    assert.notEqual(pub.status,200);
    assert.equal((await api('/pages/'+pageId)).data.revision,rev);
    assert.match((await call('/sites/w1-test')).data,/Live/);
    assert.ok(!(await call('/sites/w1-test')).data.includes('NOT LIVE'));
    db.exec('DROP TRIGGER fail_second_publish');
    db.prepare('UPDATE site_pages SET layout_tree=? WHERE id=?').run(JSON.stringify({tree:{id:'root',type:'script'}}),secondId);
    pub=await api('/sites/'+siteId+'/publish',{method:'POST',body:{draft:{pageId,layoutTree:doc('NOT LIVE'),expectedRevision:rev}}});
    assert.equal(pub.status,400);
    assert.equal((await api('/pages/'+pageId)).data.revision,rev);
    db.prepare('UPDATE site_pages SET layout_tree=? WHERE id=?').run(JSON.stringify(doc('Shows')),secondId);
  });
  await t.test('draft saves do not change published snapshots; restore is revision guarded',async()=>{
    const r=await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:doc('New draft'),expectedRevision:rev}}); assert.equal(r.status,200); rev=r.data.revision;
    assert.match((await call('/sites/w1-test')).data,/Live/);
    const revisions=(await api('/pages/'+pageId+'/revisions')).data;
    assert.equal((await api('/pages/'+pageId+'/revisions/'+revisions[0].id+'/restore',{method:'POST',body:{expectedRevision:rev-1}})).status,409);
    const restore=await api('/pages/'+pageId+'/revisions/'+revisions[0].id+'/restore',{method:'POST',body:{expectedRevision:rev}}); assert.equal(restore.status,200); rev=restore.data.revision;
    assert.equal((await api('/pages/'+pageId)).data.layoutTree.tree.children[0].props.text,'Live');
  });
  await t.test('two concurrent saves with the same revision cannot both succeed',async()=>{
    const results=await Promise.all(['Concurrent A','Concurrent B'].map(text=>api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:doc(text),expectedRevision:rev}})));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    rev=results.find(r=>r.status===200).data.revision;
    assert.equal((await api('/pages/'+pageId)).data.revision,rev);
  });
  await t.test('W5 site-wide tokens and cross-page components are owner-scoped, atomic and revision guarded',async()=>{
    const third=await api('/sites/'+siteId+'/pages',{method:'POST',body:{slug:'merch'}});assert.equal(third.status,200);
    const thirdId=third.data.id;
    const source=doc('Design source');
    source.tree.styles={base:{'--ss-accent':'#123456','--ss-space':'24px'}};
    source.tree.children[0].componentId='cmp_site';
    let r=await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:source,expectedRevision:rev}});
    assert.equal(r.status,200);rev=r.data.revision;
    const snapshot=async()=> (await api('/sites/'+siteId+'/pages')).data.map(p=>({pageId:p.id,revision:p.revision}));
    const endpoint='/sites/'+siteId+'/design-sync';
    const sync=async (mode,extra={},user='alice',expectedPages=undefined)=>api(endpoint,{user,method:'POST',body:{mode,sourcePageId:pageId,expectedPages:expectedPages??await snapshot(),...extra}});
    assert.equal((await sync('tokens',{},'bob')).status,404);
    const stale=await snapshot();stale[0].revision--;
    assert.equal((await sync('tokens',{},'alice',stale)).status,409);
    assert.equal((await sync('tokens',{},'alice',stale.slice(0,-1))).status,409);
    const before=await snapshot();
    db.exec('CREATE TRIGGER w5_fail BEFORE UPDATE OF layout_tree ON site_pages WHEN OLD.id='+thirdId+" BEGIN SELECT RAISE(ABORT,'fail'); END");
    assert.notEqual((await sync('tokens')).status,200);
    assert.deepEqual(await snapshot(),before);
    db.exec('DROP TRIGGER w5_fail');
    const live=(await call('/sites/w1-test')).data;
    r=await sync('tokens');assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.updated.length,2);
    for(const id of [secondId,thirdId]) assert.equal((await api('/pages/'+id)).data.layoutTree.tree.styles.base['--ss-accent'],'#123456');
    assert.equal((await call('/sites/w1-test')).data,live);
    r=await sync('tokens');assert.equal(r.data.updated.length,0);
    assert.equal((await sync('component-copy',{sourceNodeId:'h',targetPageId:999999})).status,404);
    r=await sync('component-copy',{sourceNodeId:'h',targetPageId:secondId});
    assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.updated.length,1);
    const clone=(await api('/pages/'+secondId)).data.layoutTree.tree.children.find(n=>n.componentId==='cmp_site');
    assert.ok(clone);assert.notEqual(clone.id,'h');assert.equal(clone.props.text,'Design source');
    r=await sync('component-copy',{sourceNodeId:'h',targetPageId:thirdId});assert.equal(r.status,200);
    const changed=structuredClone(source);changed.tree.children[0].props.text='Updated shared component';
    r=await api('/pages/'+pageId,{method:'PATCH',body:{layoutTree:changed,expectedRevision:rev}});assert.equal(r.status,200);rev=r.data.revision;
    const beforeSync=await snapshot();
    db.exec('CREATE TRIGGER w5_fail_sync BEFORE UPDATE OF layout_tree ON site_pages WHEN OLD.id='+thirdId+" BEGIN SELECT RAISE(ABORT,'fail'); END");
    assert.notEqual((await sync('component-sync',{sourceNodeId:'h'})).status,200);
    assert.deepEqual(await snapshot(),beforeSync);
    assert.equal((await api('/pages/'+secondId)).data.layoutTree.tree.children.find(n=>n.componentId==='cmp_site').props.text,'Design source');
    db.exec('DROP TRIGGER w5_fail_sync');
    r=await sync('component-sync',{sourceNodeId:'h'});assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.updated.length,2);
    const updated=(await api('/pages/'+secondId)).data.layoutTree.tree.children.find(n=>n.componentId==='cmp_site');
    assert.equal(updated.id,clone.id);assert.equal(updated.props.text,'Updated shared component');
    assert.equal((await call('/sites/w1-test')).data,live);
  });
  await t.test('CMS item schema, ownership and limits',async()=>{
    const c=await api('/sites/'+siteId+'/collections',{method:'POST',body:{name:'Shows',fields:['title']}}); assert.equal(c.status,200);
    const id=c.data.id;
    assert.equal((await api('/collections/'+id+'/items',{user:'bob'})).status,404);
    assert.equal((await api('/collections/'+id+'/items',{method:'POST',body:{fields:{wrong:'foo'}}})).status,400);
    assert.equal((await api('/collections/'+id+'/items',{method:'POST',body:{fields:{title:'x'.repeat(41000)}}})).status,413);
    assert.equal((await api('/collections/'+id+'/items',{method:'POST',body:{fields:{title:'Concert'}}})).status,200);
  });
  await t.test('public form requires a published form, CSP, and real write acknowledgement',async()=>{
    const form=history.PALETTE.find(p=>p.type==='form').make();
    const d=doc(); d.tree.children.push(form);
    const r=await api('/sites/'+siteId+'/publish',{method:'POST',body:{draft:{pageId,layoutTree:d,expectedRevision:rev}}}); assert.equal(r.status,200,JSON.stringify(r.data)); rev=r.data.revision;
    assert.match((await call('/sites/w1-test')).headers.get('content-security-policy'),/sandbox allow-forms/);
    assert.equal((await call('/sites/w1-test/forms/nonexistent',{method:'POST',body:{email:'test'}})).status,404);
    const formUrl='/sites/w1-test/forms/'+form.props.formId;
    db.exec("CREATE TRIGGER fail_submission BEFORE INSERT ON site_form_submissions BEGIN SELECT RAISE(ABORT,'fail'); END");
    assert.equal((await call(formUrl,{method:'POST',body:{email:'test'}})).status,503);
    db.exec('DROP TRIGGER fail_submission');
    assert.equal((await call(formUrl,{method:'POST',body:{email:'test'}})).status,200);
    assert.equal((await api('/sites/'+siteId+'/forms/submissions')).data.length,1);
    const native=await fetch(base+formUrl,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'native@example.invalid',message:'Hello'})});
    assert.equal(native.status,200); assert.match(await native.text(),/Message sent/);
    assert.equal((await api('/sites/'+siteId+'/forms/submissions')).data.length,2);
    assert.equal((await call(formUrl,{method:'POST',body:{email:'bot',_hp:'filled'}})).status,200);
    assert.equal((await api('/sites/'+siteId+'/forms/submissions')).data.length,2);
  });
});
test.after(()=>rmSync(tmp,{recursive:true,force:true}));
