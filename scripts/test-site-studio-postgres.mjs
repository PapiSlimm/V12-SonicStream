/** Isolated PostgreSQL release gate. Intentionally fixed to disposable loopback CI DB.
 * Uses production db.ts, Studio migration, routes and store; only auth/config/registry
 * are replaced in the temporary module tree. Never points at DATABASE_URL.
 */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import ts from 'typescript';
import pg from 'pg';
import express from 'express';
import 'express-async-errors';
assert.equal(process.env.SONIC_STUDIO_PG_TEST,'1','Enable only with a disposable local PostgreSQL fixture');
const url='postgresql://studio_test:studio_test@localhost:55432/studio_test';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tmp=mkdtempSync(path.join(root,'.studio-pg-test-'));
const probe=new pg.Client({connectionString:url,connectionTimeoutMillis:3000});
let db,server;
try {
  await probe.connect();
  const check=await probe.query("SELECT current_database() AS name, count(*)::int AS tables FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') GROUP BY current_database()");
  // Count query has no row on empty schema; disallow any existing user table.
  assert.ok(!check.rows.length || check.rows[0].tables===0,'Refusing nonempty test database; recreate disposable fixture');
  await probe.end();
  function write(file,value){const full=path.join(tmp,file);mkdirSync(path.dirname(full),{recursive:true});writeFileSync(full,value);}
  const files=['server/db.ts','server/utils/naming.ts','server/services/SiteCompiler.ts','server/services/SiteStudioPolicy.ts','server/services/SiteStudioStore.ts','server/services/SiteStudioMigration.ts','server/middleware/siteStudio.ts','server/routes/sitebuilder.ts','server/routes/publicSites.ts'];
  for(const file of files){
    const result=ts.transpileModule(readFileSync(path.join(root,file),'utf8'),{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
    assert.equal((result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file);
    write(file.replace(/\.ts$/,'.js'),result.outputText);
  }
  write('package.json','{"type":"module"}');
  write('server/config.js','export const config={DATABASE_URL:'+JSON.stringify(url)+'};');
  write('server/services/ServiceRegistry.js','export const registry={register(){}};');
  write('server/domains/identity/auth.js',"export const authenticateToken=(req,res,next)=>{if(!req.headers['x-test-user'])return res.sendStatus(401);req.user={id:req.headers['x-test-user']};next()};");
  const load=name=>import(pathToFileURL(path.join(tmp,name)).href);
  db=await load('server/db.js');
  await db.initDB();
  assert.equal(db.isPostgres(),true);
  const ddl=readFileSync(path.join(root,'server/services/MigrationService.ts'),'utf8');
  for(const table of ['users','artists','artist_sites','site_pages','site_page_revisions','site_collections','site_collection_items','site_form_submissions']){
    const sql=ddl.match(new RegExp('CREATE TABLE IF NOT EXISTS '+table+' \\([\\s\\S]*?\\n\\s*\\);'))?.[0];
    assert.ok(sql,table);
    await db.exec(sql.replace(/INTEGER PRIMARY KEY AUTOINCREMENT/gi,'SERIAL PRIMARY KEY').replace(/\bDATETIME\b/gi,'TIMESTAMP'));
  }
  for(const [table,column,definition] of [['artist_sites','site_title','TEXT'],['artist_sites','seo_description','TEXT'],['artist_sites','published','INTEGER DEFAULT 0'],['users','subscription_status','TEXT'],['users','subscription_period_end','TIMESTAMP'],['users','stripe_subscription_id','TEXT'],['users','founder','INTEGER DEFAULT 0']]) await db.exec('ALTER TABLE '+table+' ADD COLUMN IF NOT EXISTS '+column+' '+definition);
  for(const id of ['alice','bob']) await db.run('INSERT INTO users(id,email,name,user_type,subscription_tier,subscription_status,subscription_period_end,stripe_subscription_id) VALUES(?,?,?,?,?,?,?,?)',[id,id+'@example.invalid',id,'artist','visionary','active',new Date(Date.now()+86400000).toISOString(),'sub_test']);
  await db.run('INSERT INTO artists(user_id,name) VALUES(?,?)',['alice','Artist']);
  const migration=await load('server/services/SiteStudioMigration.js');
  await migration.migrateSiteStudio(); await migration.migrateSiteStudio();
  console.log('PASS PostgreSQL migration idempotence');
  const studio=(await load('server/routes/sitebuilder.js')).default;
  const publicSites=(await load('server/routes/publicSites.js')).default;
  const app=express(); app.use(express.json()); app.use('/api/site-builder',studio); app.use('/sites',publicSites);
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+server.address().port;
  const call=async (url,method='GET',body,user='alice')=>{
    const r=await fetch(base+url,{method,headers:{'x-test-user':user,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const raw=await r.text();let data;try{data=JSON.parse(raw)}catch{data=raw}return {status:r.status,data};
  };
  const api=(route,...args)=>call('/api/site-builder'+route,...args);
  const doc=text=>({title:'Test',tree:{id:'root',type:'page',children:[{id:'h',type:'heading',props:{text,level:1}}]}}); 
  const created=await api('/sites','POST',{subdomain:'w4-postgres'}); assert.equal(created.status,200,JSON.stringify(created.data));
  const site=created.data.id, pages=await api('/sites/'+site+'/pages');assert.equal(pages.status,200);
  const page=pages.data[0].id;
  assert.equal((await api('/pages/'+page,'GET',undefined,'bob')).status,404);
  const results=await Promise.all(['A','B'].map(x=>api('/pages/'+page,'PATCH',{layoutTree:doc(x),expectedRevision:0})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  console.log('PASS PostgreSQL owner authorization and concurrent revision guard');
  let pub=await api('/sites/'+site+'/publish','POST',{draft:{pageId:page,layoutTree:doc('Live'),expectedRevision:1}});
  assert.equal(pub.status,200,JSON.stringify(pub.data)); assert.equal(pub.data.revision,2);
  assert.match((await call('/sites/w4-postgres')).data,/Live/);
  const second=await api('/sites/'+site+'/pages','POST',{slug:'shows'}); assert.equal(second.status,200);
  // Force PostgreSQL itself to reject publication of the second page, after earlier writes.
  const other=Number(second.data.id); assert.ok(Number.isSafeInteger(other) && other>0);
  await db.exec('ALTER TABLE site_pages ADD CONSTRAINT w4_fail_publish CHECK (id <> '+other+' OR published=0)');
  pub=await api('/sites/'+site+'/publish','POST',{draft:{pageId:page,layoutTree:doc('NOT LIVE'),expectedRevision:2}});
  assert.notEqual(pub.status,200);
  const draft=await api('/pages/'+page);
  assert.equal(draft.data.revision,2); assert.equal(draft.data.layoutTree.tree.children[0].props.text,'Live');
  const live=await call('/sites/w4-postgres');assert.match(live.data,/Live/);assert.ok(!live.data.includes('NOT LIVE'));
  assert.equal((await api('/pages/'+page+'/revisions')).data.length,2);
  console.log('PASS PostgreSQL atomic publish rollback, draft revision and live HTML preserved');
  const design=doc('Design'); design.tree.styles={base:{'--ss-accent':'#123456'}}; design.tree.children[0].componentId='cmp_pg';
  const saved=await api('/pages/'+page,'PATCH',{layoutTree:design,expectedRevision:2}); assert.equal(saved.status,200);
  const revisions=async()=> (await api('/sites/'+site+'/pages')).data.map(p=>({pageId:p.id,revision:p.revision}));
  const endpoint='/sites/'+site+'/design-sync';
  const sync=async(mode,extra={})=>api(endpoint,'POST',{mode,sourcePageId:page,expectedPages:await revisions(),...extra});
  const copied=await sync('component-copy',{sourceNodeId:'h',targetPageId:other});assert.equal(copied.status,200,JSON.stringify(copied.data));
  const tokens=await sync('tokens');assert.equal(tokens.status,200,JSON.stringify(tokens.data));
  const target=(await api('/pages/'+other)).data.layoutTree.tree;
  assert.equal(target.styles.base['--ss-accent'],'#123456');assert.ok(target.children.some(n=>n.componentId==='cmp_pg'));
  assert.equal((await call('/sites/w4-postgres')).data,live.data);
  console.log('PASS PostgreSQL design sync drafts only');

} finally {
  if(server) await new Promise(r=>server.close(r));
  if(db) await db.closeDB();
  await probe.end().catch(()=>{});
  rmSync(tmp,{recursive:true,force:true});
}
