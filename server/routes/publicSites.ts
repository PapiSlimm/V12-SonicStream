/** Published-only renderer and native forms for SonicStream Site Studio. */
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { all, get, run } from '../db.js';
import { renderSitemap, sanitizeText } from '../services/SiteCompiler.js';
import { createHash } from 'crypto';

const router = Router();
const slugPattern = /^[a-z0-9-]{1,60}$/;
const formPattern = /^[a-zA-Z0-9_-]{1,48}$/;
const formLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
router.use((_req, res, next) => {
  // Public creator HTML shares the platform origin; prohibit scripts, browser
  // storage access, plugins and embedding the authenticated app.
  res.setHeader('Content-Security-Policy', "sandbox allow-forms allow-popups allow-top-navigation-by-user-activation; default-src 'none'; style-src 'unsafe-inline'; img-src https: http:; media-src https: http:; font-src https:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
async function liveSite(subdomain: string) {
  if (!slugPattern.test(subdomain)) return undefined;
  return get<any>("SELECT id, subdomain FROM artist_sites WHERE subdomain = ? AND published = 1 AND layout = 'studio' AND owner_user_id IS NOT NULL", [subdomain]);
}
router.get('/:subdomain/sitemap.xml', async (req, res) => {
  const site = await liveSite(req.params.subdomain);
  if (!site) return res.status(404).send('Not found');
  const pages = await all<{ slug: string }>('SELECT slug FROM site_pages WHERE site_id = ? AND published = 1 AND compiled_html IS NOT NULL', [site.id]);
  res.setHeader('Content-Type', 'application/xml');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(renderSitemap(`${req.protocol}://${req.get('host')}/sites/${site.subdomain}`, pages.map(p => p.slug)));
});

// Per published site robots.txt — allow indexing and point crawlers at the sitemap.
// Declared before the catch-all page route so '/<sub>/robots.txt' resolves here.
router.get('/:subdomain/robots.txt', async (req, res) => {
  const site = await liveSite(req.params.subdomain);
  if (!site) return res.status(404).send('Not found');
  const base = `${req.protocol}://${req.get('host')}/sites/${site.subdomain}`;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(`User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n`);
});
router.post('/:subdomain/forms/:formId', formLimiter, async (req, res) => {
  const site = await liveSite(req.params.subdomain);
  const formId = req.params.formId;
  if (!site || !formPattern.test(formId)) return res.status(404).send('Not found');
  const pages = await all<{compiledHtml: string}>('SELECT compiled_html FROM site_pages WHERE site_id = ? AND published = 1 AND compiled_html IS NOT NULL LIMIT 100', [site.id]);
  // The form must actually exist in the live compiled snapshot; draft edits
  // cannot activate a form and arbitrary IDs cannot fill the inbox.
  const formTag = new RegExp(`<form\\b[^>]*\\sdata-form-id="${formId}"[^>]*>`, "i");
  if (!pages.some(p => formTag.test(p.compiledHtml))) return res.status(404).send('Form not found');
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).send('Invalid submission');
  if (!body._hp) {
    const data: Record<string, string> = Object.create(null);
    for (const [k, v] of Object.entries(body)) {
      if (k.startsWith('_')) continue;
      if (!/^[a-zA-Z0-9_-]{1,48}$/.test(k) || typeof v !== 'string' || v.length > 4000 || Object.keys(data).length >= 30) return res.status(400).send('Invalid form fields');
      data[k] = v;
    }
    await run('INSERT INTO site_form_submissions (site_id, form_id, data) VALUES (?, ?, ?)', [site.id, formId, JSON.stringify(data)]);
  }
  res.setHeader('Cache-Control', 'no-store');
  res.send(`<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Thank you</title></head>
<body style="margin:0;display:grid;place-items:center;min-height:100vh;font-family:Inter,system-ui,sans-serif;background:#0b0d15;color:#fff">
<div style="text-align:center"><h1 style="margin:0 0 8px">Message sent ✓</h1><p style="color:#8b90a5">Thanks — you'll hear back soon.</p><a href="/sites/${sanitizeText(site.subdomain)}" style="color:#0d9488;font-weight:700">← Back to site</a></div></body></html>`);
});
router.get('/:subdomain/:slug?', async (req, res) => {
  const site = await liveSite(req.params.subdomain);
  const slug = req.params.slug || 'index';
  if (!site || !slugPattern.test(slug)) return res.status(404).send('Site not found');
  const page = await get<any>('SELECT compiled_html FROM site_pages WHERE site_id = ? AND slug = ? AND published = 1', [site.id, slug]);
  if (!page?.compiledHtml) return res.status(404).send('This page has not been published yet.');
  // Conditional GET + CDN caching: a strong ETag over the compiled HTML lets the
  // browser and the CDN edge serve 304s; s-maxage caches at the edge longer than
  // in the browser, and stale-while-revalidate keeps responses instant on refresh.
  const etag = '"' + createHash('sha1').update(page.compiledHtml).digest('base64').replace(/=+$/, '') + '"';
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=600, stale-while-revalidate=86400');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
  res.send(page.compiledHtml);
});
router.use((err: any, _req: any, res: any, _next: any) => {
  console.error('[PublishedSite] request failed', err?.code || err?.name || 'unknown');
  res.status(503).send('Site temporarily unavailable');
});
export default router;
