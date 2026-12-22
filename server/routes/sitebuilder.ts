/** SonicStream Site Studio — W1 authenticated, owner-scoped workspace API. */
import { Router } from 'express';
import type { AuthRequest } from '../domains/identity/auth.js';
import { authenticateToken } from '../domains/identity/auth.js';
import { requireSiteStudio } from '../middleware/siteStudio.js';
import { all, get, run, transaction } from '../db.js';
import type { SitePageInput } from '../services/SiteCompiler.js';
import { applySiteDesign, checkedDocument, compileStoredPage, loadCollections, lockPage, lockSite, ownedPage, ownedSite, publishSite, saveDraft, StudioError, textField } from '../services/SiteStudioStore.js';
import type { SiteQueries } from '../services/SiteStudioStore.js';

const router = Router();
const db: SiteQueries = { all, get, run };
const uid = (req: AuthRequest) => String(req.user?.id || '');
const mutate = <T>(fn: (tx: SiteQueries) => Promise<T>) => transaction(fn, true);
const slugify = (v: unknown, max = 60) => typeof v === 'string' ? v.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, max) : '';
const limit = async (tx: SiteQueries, sql: string, params: any[], max: number, label: string) => {
  const row = await tx.get<any>(sql, params);
  if (Number(row?.count) >= max) throw new StudioError(`${label} limit reached`, 409);
};
const unique = (error: any): never => {
  if (error?.code === '23505' || (typeof error?.code === 'string' && error.code.startsWith('SQLITE_CONSTRAINT'))) throw new StudioError('Address or name already exists', 409);
  throw error;
};
router.use(authenticateToken, requireSiteStudio);

router.get('/sites', async (req: AuthRequest, res) => {
  res.json(await all("SELECT * FROM artist_sites WHERE owner_user_id = ? AND layout = 'studio' ORDER BY created_at DESC", [uid(req)]));
});
router.post('/sites', async (req: AuthRequest, res) => {
  const { subdomain, theme, siteTitle } = req.body || {};
  const clean = slugify(subdomain);
  if (!clean) throw new StudioError('subdomain is required');
  const title = siteTitle === undefined ? clean : textField(siteTitle, 200, 'site title');
  const siteTheme = theme === undefined ? 'midnight' : textField(theme, 80, 'theme');
  const starter: SitePageInput = {
    title: title,
    tree: {
      id: 'root', type: 'page',
      styles: { base: { background: '#0b0d15', color: '#ffffff', minHeight: '100vh', display: 'flex', flexDirection: 'column' } },
      children: [
        { id: 'hero', type: 'section',
          styles: { base: { padding: '96px 24px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', textAlign: 'center' } },
          children: [
            { id: 'hero_h', type: 'heading', props: { text: title, level: 1 }, styles: { base: { fontSize: '56px', fontWeight: '800' }, mobile: { fontSize: '34px' } } },
            { id: 'hero_p', type: 'text', props: { text: 'Music. Merch. Shows. All in one place.' }, styles: { base: { color: '#8b90a5', fontSize: '18px' } } },
            { id: 'hero_cta', type: 'button', props: { text: 'Listen Now', href: '#music' },
              styles: { base: { background: '#0d9488', color: '#ffffff', padding: '14px 28px', borderRadius: '10px', fontWeight: '700' }, hover: { transform: 'translateY(-2px)', boxShadow: '0 12px 30px rgba(13,148,136,.35)' } } },
          ] },
      ],
    },
  };
  checkedDocument(starter);
  const result = await mutate(async tx => {
    // Keep existing schema's artist_id for legacy profile joins; ownership is
    // always the authenticated user's text ID, even without an artist profile.
    const artist = await tx.get<any>('SELECT id FROM artists WHERE user_id = ?', [uid(req)]);
    const r = await tx.run('INSERT INTO artist_sites (artist_id, owner_user_id, subdomain, theme, layout, components, site_title) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [artist?.id ?? null, uid(req), clean, siteTheme, 'studio', '[]', title]);
    if (r.lastID == null) throw new Error('Site insert returned no ID');
    await tx.run('INSERT INTO site_pages (site_id, slug, title, layout_tree, published) VALUES (?, ?, ?, ?, 0)', [r.lastID, 'index', title, JSON.stringify(starter)]);
    return { id: r.lastID, subdomain: clean, success: true };
  }).catch(unique);
  res.json(result);
});
router.patch('/sites/:id', async (req: AuthRequest, res) => {
  await mutate(async tx => {
    const site = await lockSite(tx, uid(req), req.params.id);
    const { theme, siteTitle, seoDescription } = req.body || {};
    await tx.run('UPDATE artist_sites SET theme = ?, site_title = ?, seo_description = ? WHERE id = ? AND owner_user_id = ?',
      [theme === undefined ? site.theme : textField(theme, 80, 'theme'), siteTitle === undefined ? site.siteTitle : textField(siteTitle, 200, 'title'), seoDescription === undefined ? site.seoDescription : textField(seoDescription, 2000, 'description'), site.id, uid(req)]);
  });
  res.json({ success: true });
});
// Compatibility endpoint: a flag cannot grant entitlement. The middleware already verified it.
router.post('/unlock', (_req, res) => res.json({ success: true }));

router.get('/sites/:id/pages', async (req: AuthRequest, res) => {
  const site = await ownedSite(db, uid(req), req.params.id);
  res.json(await all('SELECT id, site_id, slug, title, published, revision, updated_at FROM site_pages WHERE site_id = ? ORDER BY id', [site.id]));
});
router.post('/sites/:id/pages', async (req: AuthRequest, res) => {
  const clean = slugify(req.body?.slug);
  if (!clean) throw new StudioError('slug is required');
  const title = req.body?.title === undefined ? clean : textField(req.body.title, 200, 'title');
  const starter: SitePageInput = { title, tree: { id: 'root', type: 'page', styles: { base: { minHeight: '60vh', padding: '48px 24px' } }, children: [] } };
  const result = await mutate(async tx => {
    const site = await lockSite(tx, uid(req), req.params.id);
    await limit(tx, 'SELECT COUNT(*) AS count FROM site_pages WHERE site_id = ?', [site.id], 100, 'Page');
    const r = await tx.run('INSERT INTO site_pages (site_id, slug, title, layout_tree, published) VALUES (?, ?, ?, ?, 0)', [site.id, clean, title, JSON.stringify(starter)]);
    return { id: r.lastID, slug: clean, success: true };
  }).catch(unique);
  res.json(result);
});
router.get('/pages/:pageId', async (req: AuthRequest, res) => {
  const page = await ownedPage(db, uid(req), req.params.pageId);
  res.json({ ...page, layoutTree: checkedDocument(JSON.parse(page.layoutTree || '{}')) });
});
router.patch('/pages/:pageId', async (req: AuthRequest, res) => {
  const result = await mutate(async tx => saveDraft(tx, await lockPage(tx, uid(req), req.params.pageId), req.body || {}));
  res.json({ success: true, ...result });
});
router.delete('/pages/:pageId', async (req: AuthRequest, res) => {
  await mutate(async tx => {
    const page = await lockPage(tx, uid(req), req.params.pageId);
    if (page.slug === 'index') throw new StudioError('The home page cannot be deleted');
    await tx.run('DELETE FROM site_page_revisions WHERE page_id = ?', [page.id]);
    await tx.run('DELETE FROM site_pages WHERE id = ?', [page.id]);
  });
  res.json({ success: true });
});
router.get('/pages/:pageId/revisions', async (req: AuthRequest, res) => {
  const page = await ownedPage(db, uid(req), req.params.pageId);
  res.json(await all('SELECT id, saved_at FROM site_page_revisions WHERE page_id = ? ORDER BY id DESC LIMIT 30', [page.id]));
});
router.post('/pages/:pageId/revisions/:revId/restore', async (req: AuthRequest, res) => {
  const result = await mutate(async tx => {
    const page = await lockPage(tx, uid(req), req.params.pageId);
    const rev = await tx.get<any>('SELECT * FROM site_page_revisions WHERE id = ? AND page_id = ?', [req.params.revId, page.id]);
    if (!rev) throw new StudioError('Revision not found', 404);
    return saveDraft(tx, page, { expectedRevision: req.body?.expectedRevision, layoutTree: JSON.parse(rev.layoutTree) });
  });
  res.json({ success: true, ...result });
});

router.get('/sites/:id/collections', async (req: AuthRequest, res) => {
  const site = await ownedSite(db, uid(req), req.params.id);
  const cols = await all<any>('SELECT * FROM site_collections WHERE site_id = ? ORDER BY id', [site.id]);
  for (const c of cols) {
    c.fields = JSON.parse(c.fields || '[]');
    c.itemCount = Number((await get<any>('SELECT COUNT(*) AS c FROM site_collection_items WHERE collection_id = ?', [c.id]))?.c || 0);
  }
  res.json(cols);
});
const safeField = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,59}$/.test(v) && !['constructor','prototype','__proto__'].includes(v);
router.post('/sites/:id/collections', async (req: AuthRequest, res) => {
  const { name, slug, fields = ['title', 'text'] } = req.body || {};
  const clean = slugify(slug || name, 40);
  if (!clean || !name) throw new StudioError('name and slug are required');
  if (!Array.isArray(fields) || !fields.length || fields.length > 20 || !fields.every(safeField) || new Set(fields).size !== fields.length) throw new StudioError('Invalid collection fields');
  const result = await mutate(async tx => {
    const site = await lockSite(tx, uid(req), req.params.id);
    await limit(tx, 'SELECT COUNT(*) AS count FROM site_collections WHERE site_id = ?', [site.id], 50, 'Collection');
    const r = await tx.run('INSERT INTO site_collections (site_id, name, slug, fields) VALUES (?, ?, ?, ?)', [site.id, textField(name, 80, 'collection name'), clean, JSON.stringify(fields)]);
    return { id: r.lastID, slug: clean, success: true };
  }).catch(unique);
  res.json(result);
});
async function ownedCollection(q: SiteQueries, owner: string, id: string | number) {
  const col = await q.get<any>('SELECT c.* FROM site_collections c JOIN artist_sites s ON s.id = c.site_id WHERE c.id = ? AND s.owner_user_id = ? AND s.layout = ?', [id, owner, 'studio']);
  if (!col) throw new StudioError('Collection not found', 404);
  return col;
}
router.post('/collections/:cid/items', async (req: AuthRequest, res) => {
  const result = await mutate(async tx => {
    const col = await ownedCollection(tx, uid(req), req.params.cid);
    await lockSite(tx, uid(req), col.siteId);
    const fields = req.body?.fields;
    const known = JSON.parse(col.fields || '[]');
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.entries(fields).some(([key, value]) => !safeField(key) || !known.includes(key) || !['string','number'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value)))) throw new StudioError('Invalid collection item fields');
    const encoded = JSON.stringify(fields);
    if (encoded.length > 40000) throw new StudioError('Collection item too large', 413);
    const sort = req.body?.sortOrder ?? 0;
    if (!Number.isSafeInteger(sort) || Math.abs(sort) > 1000000) throw new StudioError('Invalid sort order');
    await limit(tx, 'SELECT COUNT(*) AS count FROM site_collection_items WHERE collection_id = ?', [col.id], 200, 'Collection item');
    const r = await tx.run('INSERT INTO site_collection_items (collection_id, fields, sort_order) VALUES (?, ?, ?)', [col.id, encoded, sort]);
    return { id: r.lastID, success: true };
  });
  res.json(result);
});
router.get('/collections/:cid/items', async (req: AuthRequest, res) => {
  const col = await ownedCollection(db, uid(req), req.params.cid);
  const rows = await all<any>('SELECT * FROM site_collection_items WHERE collection_id = ? ORDER BY sort_order, id', [col.id]);
  res.json(rows.map(r => ({ ...r, fields: JSON.parse(r.fields || '{}') })));
});
router.delete('/collections/items/:itemId', async (req: AuthRequest, res) => {
  await mutate(async tx => {
    const item = await tx.get<any>('SELECT i.id, c.site_id FROM site_collection_items i JOIN site_collections c ON c.id = i.collection_id JOIN artist_sites s ON s.id = c.site_id WHERE i.id = ? AND s.owner_user_id = ? AND s.layout = ?', [req.params.itemId, uid(req), 'studio']);
    if (!item) throw new StudioError('Item not found', 404);
    await lockSite(tx, uid(req), item.siteId);
    const r = await tx.run('DELETE FROM site_collection_items WHERE id = ?', [item.id]);
    if (r.changes !== 1) throw new StudioError('Item not found', 404);
  });
  res.json({ success: true });
});
router.post('/pages/:pageId/preview', async (req: AuthRequest, res) => {
  const result = await mutate(async tx => {
    const page = await lockPage(tx, uid(req), req.params.pageId);
    const site = await ownedSite(tx, uid(req), page.siteId);
    const collections = await loadCollections(tx, site.id);
    return compileStoredPage(page, site, collections, req.body?.layoutTree);
  });
  res.json({ ...result, errors: [] });
});
router.post('/pages/:pageId/publish', async (req: AuthRequest, res) => {
  const result = await mutate(async tx => {
    const page = await lockPage(tx, uid(req), req.params.pageId);
    const site = await ownedSite(tx, uid(req), page.siteId);
    return publishSite(tx, site, uid(req), req.body || {}, page.id);
  });
  res.json(result);
});
router.post('/sites/:id/design-sync', async (req: AuthRequest, res) => {
  const result=await mutate(async tx=>{
    const site=await lockSite(tx,uid(req),req.params.id);
    return applySiteDesign(tx,site,req.body || {});
  });
  res.json(result);
});
router.post('/sites/:id/publish', async (req: AuthRequest, res) => {
  const result = await mutate(async tx => {
    const site = await lockSite(tx, uid(req), req.params.id);
    return publishSite(tx, site, uid(req), req.body || {});
  });
  res.json(result);
});
router.get('/sites/:id/forms/submissions', async (req: AuthRequest, res) => {
  const site = await ownedSite(db, uid(req), req.params.id);
  const rows = await all<any>('SELECT * FROM site_form_submissions WHERE site_id = ? ORDER BY id DESC LIMIT 200', [site.id]);
  res.json(rows.map(r => ({ ...r, data: JSON.parse(r.data || '{}') })));
});
// Do not send raw compiler/database errors or log user-authored content.
router.use((err: any, _req: any, res: any, _next: any) => {
  if (err instanceof StudioError) return res.status(err.statusCode).json({ error: err.message });
  console.error('[SiteStudio] request failed', err?.code || err?.name || 'unknown');
  res.status(500).json({ error: 'Site Studio operation failed' });
});
export default router;
