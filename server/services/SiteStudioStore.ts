import { compilePage, renderDocument, validatePage } from './SiteCompiler.js';
import type { CollectionsData, SitePageInput, SiteNode } from './SiteCompiler.js';

export interface SiteQueries {
  get<T = any>(sql: string, params?: any[]): Promise<T | undefined>;
  all<T = any>(sql: string, params?: any[]): Promise<T[]>;
  run(sql: string, params?: any[]): Promise<{ lastID: string | number | null; changes: number }>;
}
export class StudioError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
const now = () => new Date().toISOString();
export function checkedDocument(value: unknown): SitePageInput {
  const errors = validatePage(value);
  if (errors.length) throw new StudioError(errors[0]);
  return value as SitePageInput;
}
export function textField(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || value.length > max) throw new StudioError(`Invalid ${label}`);
  return value;
}
export function revisionNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new StudioError('expectedRevision is required', 400);
  return value;
}
export async function ownedSite(q: SiteQueries, owner: string, id: string | number) {
  const site = await q.get<any>('SELECT * FROM artist_sites WHERE id = ? AND owner_user_id = ? AND layout = ?', [id, owner, 'studio']);
  if (!site) throw new StudioError('Site not found', 404);
  return site;
}
export async function ownedPage(q: SiteQueries, owner: string, id: string | number) {
  const page = await q.get<any>(`SELECT p.*, s.owner_user_id, s.subdomain FROM site_pages p JOIN artist_sites s ON s.id = p.site_id
    WHERE p.id = ? AND s.owner_user_id = ? AND s.layout = 'studio'`, [id, owner]);
  if (!page) throw new StudioError('Page not found', 404);
  return page;
}
/** Site row is the serialization point for *all* Studio mutations. */
export async function lockSite(q: SiteQueries, owner: string, id: string | number) {
  const result = await q.run('UPDATE artist_sites SET owner_user_id = owner_user_id WHERE id = ? AND owner_user_id = ? AND layout = ?', [id, owner, 'studio']);
  if (result.changes !== 1) throw new StudioError('Site not found', 404);
  return ownedSite(q, owner, id);
}
export async function lockPage(q: SiteQueries, owner: string, id: string | number) {
  const page = await ownedPage(q, owner, id);
  await lockSite(q, owner, page.siteId);
  return ownedPage(q, owner, id);
}

export async function loadCollections(q: SiteQueries, siteId: string | number): Promise<CollectionsData> {
  const cols = await q.all<any>('SELECT * FROM site_collections WHERE site_id = ? ORDER BY id LIMIT 51', [siteId]);
  if (cols.length > 50) throw new StudioError('Too many CMS collections');
  const out: CollectionsData = Object.create(null);
  let totalBytes = 0;
  for (const c of cols) {
    const items = await q.all<any>('SELECT fields FROM site_collection_items WHERE collection_id = ? ORDER BY sort_order, id LIMIT 201', [c.id]);
    if (items.length > 200) throw new StudioError('CMS collection exceeds 200 items');
    out[c.slug] = items.map(i => {
      totalBytes += String(i.fields || '').length;
      if (totalBytes > 2_000_000) throw new StudioError('CMS content exceeds compilation budget');
      const value = JSON.parse(i.fields || '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StudioError('Invalid stored CMS data');
      return value;
    });
  }
  return out;
}
export async function saveDraft(q: SiteQueries, page: any, payload: any) {
  const expected = revisionNumber(payload?.expectedRevision);
  if (Number(page.revision) !== expected) throw new StudioError('Page changed in another session; reload before saving', 409);
  const original = JSON.parse(page.layoutTree || '{}');
  const doc = checkedDocument(payload.layoutTree === undefined ? original : payload.layoutTree);
  const title = payload.title === undefined ? doc.title ?? page.title ?? '' : textField(payload.title, 200, 'title');
  const metaDescription = payload.metaDescription === undefined ? doc.metaDescription ?? page.metaDescription ?? '' : textField(payload.metaDescription, 2000, 'description');
  const updated = { ...doc, title, metaDescription };
  const stored = JSON.stringify(updated);
  checkedDocument(updated);
  const oldDoc = { ...original, title: original.title ?? page.title ?? '', metaDescription: original.metaDescription ?? page.metaDescription ?? '' };
  if (JSON.stringify(oldDoc) === stored && title === (page.title ?? '') && metaDescription === (page.metaDescription ?? '')) return { revision: expected, changed: false };
  const result = await q.run('UPDATE site_pages SET layout_tree = ?, title = ?, meta_description = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
    [stored, title, metaDescription, now(), page.id, expected]);
  if (result.changes !== 1) throw new StudioError('Page changed in another session; reload before saving', 409);
  await q.run('INSERT INTO site_page_revisions (page_id, layout_tree, saved_at) VALUES (?, ?, ?)', [page.id, JSON.stringify(oldDoc), now()]);
  await q.run('DELETE FROM site_page_revisions WHERE page_id = ? AND id NOT IN (SELECT id FROM site_page_revisions WHERE page_id = ? ORDER BY id DESC LIMIT 30)', [page.id, page.id]);
  return { revision: expected + 1, changed: true };
}

export function compileStoredPage(page: any, site: any, collections: CollectionsData, draft?: unknown) {
  const input = checkedDocument(draft === undefined ? JSON.parse(page.layoutTree || '{}') : draft);
  const compiled = compilePage(input, collections, { formAction: fid => `/sites/${site.subdomain}/forms/${fid}` });
  if (compiled.errors.length) throw new StudioError(`Page "${page.slug}": ${compiled.errors[0]}`);
  const liveUrl = `/sites/${site.subdomain}${page.slug === 'index' ? '' : '/' + page.slug}`;
  return { html: renderDocument(input, compiled, page.title || site.siteTitle, liveUrl), uses3d: compiled.uses3d, liveUrl };
}

/** Caller owns the transaction and site lock. Stage every document before any live writes. */
export async function publishSite(q: SiteQueries, site: any, owner: string, payload: any, onlyPageId?: string | number) {
  let revision: number | undefined;
  if (payload?.draft !== undefined) {
    const page = await ownedPage(q, owner, payload.draft.pageId);
    if (String(page.siteId) !== String(site.id) || (onlyPageId != null && String(page.id) !== String(onlyPageId))) throw new StudioError('Page not found', 404);
    revision = (await saveDraft(q, page, payload.draft)).revision;
  }
  const pages = await q.all<any>('SELECT * FROM site_pages WHERE site_id = ? ORDER BY id LIMIT 101', [site.id]);
  if (!pages.length || pages.length > 100) throw new StudioError('Site must contain between 1 and 100 pages');
  const selected = onlyPageId == null ? pages : pages.filter(p => String(p.id) === String(onlyPageId));
  if (!selected.length) throw new StudioError('Page not found', 404);
  const collections = await loadCollections(q, site.id);
  let bytes = 0;
  const staged = selected.map(page => {
    const result = compileStoredPage(page, site, collections);
    bytes += result.html.length;
    if (bytes > 10_000_000) throw new StudioError('Site compilation exceeds 10 MB');
    return { page, ...result };
  });
  const timestamp = now();
  for (const entry of staged) {
    const r = await q.run('UPDATE site_pages SET compiled_html = ?, published = 1, published_at = ? WHERE id = ? AND site_id = ? AND revision = ?',
      [entry.html, timestamp, entry.page.id, site.id, entry.page.revision]);
    if (r.changes !== 1) throw new StudioError('Page changed during publish', 409);
  }
  const r = await q.run('UPDATE artist_sites SET published = 1 WHERE id = ? AND owner_user_id = ?', [site.id, owner]);
  if (r.changes !== 1) throw new StudioError('Site not found', 404);
  return { success: true, published: staged.map(e => e.page.slug), liveUrl: onlyPageId == null ? `/sites/${site.subdomain}` : staged[0].liveUrl, revision };
}

/** Explicit, draft-only design system operation. Caller holds the site lock. */
const DESIGN_TOKENS = ['--ss-accent','--ss-surface','--ss-text','--ss-space','--ss-radius'] as const;
function componentSafe(node: SiteNode, top = true): boolean {
  return node.type !== 'form' && !node.repeat && (top || !node.componentId)
    && (node.children || []).every(c=>componentSafe(c,false));
}
function findComponent(root: SiteNode, id: string, blocked = false): SiteNode | undefined {
  if (root.id === id) {
    if (blocked || root.id === 'root' || !root.componentId || !componentSafe(root)) throw new StudioError('Component is not eligible for cross-page reuse');
    return root;
  }
  for (const c of root.children || []) {
    const found=findComponent(c,id,blocked || !!root.componentId || !!root.repeat || root.type==='form');
    if(found) return found;
  }
}
function cloneComponent(source: SiteNode, id?: string, top = true): SiteNode {
  const result: SiteNode={...source,id:id ?? 'cmp_'+crypto.randomUUID().replace(/-/g,''),children:(source.children || []).map(c=>cloneComponent(c,undefined,false))};
  if(!top) delete result.componentId;
  return result;
}
function syncComponentTree(root: SiteNode, source: SiteNode, blocked = false): SiteNode {
  if(root.componentId===source.componentId){
    if(blocked || root.id==='root' || !componentSafe(root)) throw new StudioError('Target contains an ineligible linked instance');
    return cloneComponent(source,root.id);
  }
  if(!root.children) return root;
  const kids=root.children.map(c=>syncComponentTree(c,source,blocked || !!root.componentId || !!root.repeat || root.type==='form'));
  return kids.some((c,i)=>c!==root.children![i])?{...root,children:kids}:root;
}
export async function applySiteDesign(q: SiteQueries, site: any, payload: any) {
  const mode=payload?.mode;
  if(!['tokens','component-copy','component-sync'].includes(mode) || !Array.isArray(payload.expectedPages) || payload.expectedPages.length>100) throw new StudioError('Invalid design operation');
  const expected=new Map<number,number>();
  for(const item of payload.expectedPages) {
    if(!item || !Number.isSafeInteger(item.pageId) || item.pageId<=0 || expected.has(item.pageId)) throw new StudioError('Invalid page revision list');
    expected.set(item.pageId,revisionNumber(item.revision));
  }
  const pages=await q.all<any>('SELECT * FROM site_pages WHERE site_id = ? ORDER BY id LIMIT 101',[site.id]);
  if(!pages.length || pages.length>100) throw new StudioError('Invalid site page count');
  if(expected.size!==pages.length || pages.some(p=>expected.get(Number(p.id))!==Number(p.revision))) throw new StudioError('Site pages changed; reload before synchronizing',409);
  const source=pages.find(p=>p.id===payload.sourcePageId);
  if(!source) throw new StudioError('Source page not found',404);
  const input=checkedDocument(JSON.parse(source.layoutTree || '{}'));
  const tokenMap: Record<string,string|number>={};
  let component: SiteNode | undefined;
  if(mode==='tokens'){
    for(const key of DESIGN_TOKENS){
      const value=input.tree.styles?.base?.[key];
      if(value!==undefined) tokenMap[key]=value;
    }
    if(!Object.keys(tokenMap).length) throw new StudioError('Activate at least one source token first');
  }else{
    if(typeof payload.sourceNodeId!=='string') throw new StudioError('Select a linked source component');
    component=findComponent(input.tree,payload.sourceNodeId);
    if(!component) throw new StudioError('Source component not found',404);
    if(mode==='component-copy' && !pages.some(p=>p.id===payload.targetPageId && p.id!==source.id)) throw new StudioError('Target page not found',404);
  }
  const staged: Array<{page:any;doc:SitePageInput}>=[];
  let bytes=0;
  for(const page of pages){
    if(page.id===source.id || (mode==='component-copy' && page.id!==payload.targetPageId)) continue;
    const original=checkedDocument(JSON.parse(page.layoutTree || '{}'));
    let tree=original.tree;
    if(mode==='tokens'){
      const base=tree.styles?.base || {};
      if(Object.entries(tokenMap).every(([k,v])=>base[k]===v)) continue;
      tree={...tree,styles:{...tree.styles,base:{...base,...tokenMap}}};
    }else if(mode==='component-copy'){
      if(tree.repeat || tree.freeLayout) throw new StudioError('Target page has an incompatible root layout');
      tree={...tree,children:[...(tree.children || []),cloneComponent(component!)]};
    }else{
      tree=syncComponentTree(tree,component!);
      if(tree===original.tree) continue;
    }
    const doc=checkedDocument({...original,tree});
    bytes+=JSON.stringify(doc).length;
    if(bytes>10_000_000) throw new StudioError('Design update exceeds 10 MB');
    staged.push({page,doc});
  }
  const updated: Array<{pageId:number;revision:number}>=[];
  for(const {page,doc} of staged){
    const result=await saveDraft(q,page,{layoutTree:doc,expectedRevision:expected.get(Number(page.id))});
    if(result.changed) updated.push({pageId:Number(page.id),revision:result.revision});
  }
  return {success:true,updated};
}
