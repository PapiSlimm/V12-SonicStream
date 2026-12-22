/** Fail-closed evidence runner: clean checkout + disposable local service only.
 * This script never installs, deploys, starts the production server, or uses production DB config.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
assert.equal(process.env.SONIC_STUDIO_CERT,'1','Certification requires explicit opt-in in a disposable checkout');
const forbidden=fs.readdirSync(root).filter(n=>/^\.env(?:\.|$)/.test(n)&&n!=='.env.example');
assert.equal(forbidden.length,0,'Refusing checkout containing local environment files');
for(const key of ['DATABASE_URL','STRIPE_SECRET_KEY','JWT_SECRET','GOOGLE_APPLICATION_CREDENTIALS','REDIS_URL']) assert.ok(!process.env[key], 'Refusing inherited '+key+'; use isolated checkout without secrets');
const out=path.resolve(process.argv[2] || path.join(root,'engineering','certification-run'));
fs.mkdirSync(out,{recursive:true});
const results=[];
const env={...process.env,CI:'true',NODE_ENV:'test',SONIC_STUDIO_PG_TEST:'1'};
function record(id,status,detail,log=''){const row={id,status,detail};results.push(row);fs.writeFileSync(path.join(out,id+'.log'),log);console.log(status,id,detail);return status==='PASS';}
function check(id,fn){try{fn();return record(id,'PASS','Assertion passed');}catch(e){return record(id,'FAIL',e.message,String(e.stack||e));}}
function run(id,cmd,args,timeout=120000,moreEnv={}){
 const result=spawnSync(cmd,args,{cwd:root,env:{...env,...moreEnv},encoding:'utf8',timeout,maxBuffer:32*1024*1024});
 const log=(result.stdout||'')+(result.stderr||'')+(result.error?'\n'+result.error.message:'');
 return record(id,result.status===0&&!result.error?'PASS':'FAIL',result.error?.message || 'exit '+result.status,log);
}
const node=process.execPath;
const toolchain=check('platform',()=>{assert.equal(process.platform,'linux');assert.ok(Number(process.versions.node.split('.')[0])>=22);});
check('lockfile',()=>{
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')),lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'));
 for(const field of ['dependencies','devDependencies','optionalDependencies'])assert.deepEqual(pkg[field]||{},lock.packages[''][field]||{},field+' lock mismatch');
});
const rollup=run('native-rollup',node,['--input-type=module','-e',`import {rollup} from 'rollup';const b=await rollup({input:'virtual',plugins:[{name:'probe',resolveId:id=>id,load:()=> 'export const ready=1'}]});await b.generate({format:'es'});await b.close();console.log('Rollup native probe passed');`],30000);
const esbuild=run('native-esbuild',node,['--input-type=module','-e',`import {transform} from 'esbuild';const x=await transform('const n:number=1',{loader:'ts'});if(!x.code.includes('1'))throw Error('esbuild probe');console.log('esbuild native probe passed');`],30000);
const sqlite=run('native-sqlite',node,['--input-type=module','-e',`import sqlite3 from 'sqlite3';await new Promise((resolve,reject)=>{const db=new sqlite3.Database(':memory:',err=>{if(err)return reject(err);db.get('SELECT 1 AS n',(e,row)=>{db.close(()=>{});if(e||row.n!==1)return reject(e||Error('SQLite probe'));resolve();});});});console.log('SQLite native probe passed');`],30000);
const bundler=rollup&&esbuild&&toolchain;
const browser=run('browser-binary',process.env.CHROMIUM||'chromium',['--version'],10000);
run('studio-regression',node,['--test','scripts/test-site-studio.mjs']);
run('studio-editor-types',node,['node_modules/typescript/bin/tsc','--noEmit','--strict','--skipLibCheck','--target','ES2022','--module','ESNext','--moduleResolution','Bundler','--jsx','react-jsx','--esModuleInterop','--types','node,vite/client','src/features/site-builder/studio/StudioEditor.tsx','src/features/site-builder/studio/studioCore.ts','src/features/site-builder/studio/draftRecovery.ts']);
run('studio-backend-types',node,['node_modules/typescript/bin/tsc','--noEmit','--strict','--skipLibCheck','--target','ES2022','--module','NodeNext','--moduleResolution','NodeNext','--types','node','server/routes/sitebuilder.ts','server/routes/publicSites.ts','server/services/SiteStudioMigration.ts','server/middleware/siteStudio.ts']);
run('studio-lint',node,['node_modules/eslint/bin/eslint.js','src/features/site-builder/studio/StudioEditor.tsx','src/features/site-builder/studio/studioCore.ts','src/features/site-builder/studio/draftRecovery.ts','server/services/SiteCompiler.ts','server/services/SiteStudioStore.ts','server/routes/sitebuilder.ts']);
run('full-lint',node,['node_modules/eslint/bin/eslint.js','.','--ext','.ts,.tsx'],120000);
run('full-types',node,['node_modules/typescript/bin/tsc','--noEmit']);
run('postgres',node,['scripts/test-site-studio-postgres.mjs']);
if(browser)run('compiler-browser',node,['--experimental-strip-types','scripts/test-site-studio-browser.mjs']);else record('compiler-browser','BLOCKED','Chromium probe failed');
if(browser&&bundler)run('editor-browser',node,['scripts/test-site-studio-editor-browser.mjs'],180000);else record('editor-browser','BLOCKED','Browser/native/toolchain probe failed');
if(bundler){
 run('full-build','npm',['run','build'],420000,{NODE_ENV:'production'});
 if(sqlite)run('full-vitest',node,['node_modules/vitest/vitest.mjs','run'],360000);else record('full-vitest','BLOCKED','SQLite native driver unavailable');
}else{
 record('full-build','BLOCKED','Native/toolchain probe failed');
 record('full-vitest','BLOCKED','Native/toolchain probe failed');
}
const passed=results.every(r=>r.status==='PASS');
const summary={generatedAt:new Date().toISOString(),node:process.version,platform:process.platform,arch:process.arch,certified:passed,results};
fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');
console.log('CERTIFICATION '+(passed?'PASS':'NOT PASSED'));
process.exitCode=passed?0:1;
