/** Optional real Chromium check of standalone compiler output (not editor E2E). Requires Node >=22 and Chromium. */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { compilePage, renderDocument } from '../server/services/SiteCompiler.ts';
const dir=mkdtempSync(join(tmpdir(),'ss-w2-'));
try {
  const page={tree:{id:'root',type:'page',styles:{base:{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))','--ss-space':'20px','--ss-accent':'#123456',gap:'var(--ss-space)'},tablet:{gridTemplateColumns:'repeat(2,minmax(0,1fr))'},mobile:{gridTemplateColumns:'1fr'}},children:['a','b','c'].map(id=>({id,type:'text',props:{text:id},styles:{base:{color:'var(--ss-accent)'}}}))}};
  const result=compilePage(page);
  assert.deepEqual(result.errors,[]);
  const file=join(dir,'page.html');
  // Instrumentation added only in the temporary test document.
  const probe='<script>const s=getComputedStyle(document.querySelector(".ss-root"));const p=getComputedStyle(document.querySelector(".ss-a"));document.body.dataset.probe=[s.display,s.gridTemplateColumns.split(" ").length,s.gap,p.color,innerWidth].join("|")</script>';
  writeFileSync(file,renderDocument(page,result,'test','/sites/test').replace('</body>',probe+'</body>'));
  for (const [width,count] of [[1280,3],[800,2],[500,1]]) {
    const html=execFileSync(process.env.CHROMIUM || 'chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir='+join(dir,'profile-'+width),'--window-size='+width+',800','--dump-dom',pathToFileURL(file).href],{encoding:'utf8',timeout:30000,stdio:['ignore','pipe','ignore']});
    const match=html.match(/data-probe="([^"]+)"/);
    assert.ok(match,'Missing browser probe at '+width);
    assert.equal(match[1],['grid',count,'20px','rgb(18, 52, 86)',width].join('|'));
    console.log('PASS Chromium '+width+'px: '+match[1]);
  }
} finally { rmSync(dir,{recursive:true,force:true}); }
