/**
 * SiteCompiler — SonicStream Site Builder's secure production compiler.
 * (2026-09-22, implements the WEB_BUILDER blueprint server-side.)
 *
 * Design-time state is a layout tree (nodes with per-breakpoint styles,
 * interactive states, optional canvas coordinates, CMS bindings). This module
 * is the "ironclad firebreak" between that user-authored JSON and what gets
 * served to the public:
 *
 *   • Structural enforcement — only ALLOWED_TAGS compile; anything else is a
 *     hard error, never silently rendered.
 *   • Style allowlist — only ALLOWED_STYLES pass (layout, typography, visual,
 *     and the 3D transform set); unknown keys are dropped.
 *   • XSS stripping — javascript:/data:text URLs, on*= handlers, expression(),
 *     and raw angle brackets are neutralized in every string that reaches
 *     markup, styles, or attributes.
 *   • Absolute→flex translation — nodes dropped with canvas coordinates inside
 *     a free-layout container are ordered by position and their offsets become
 *     margins/gap, per the blueprint's coordinate algorithm.
 *   • Breakpoints — styles.base inherits down; styles.tablet / styles.mobile
 *     compile to max-width media queries (1024px / 640px).
 *   • Interactive states — styles.hover / styles.pressed compile to
 *     :hover / :active rules.
 *   • 3D — perspective/transform/transform-style/translateZ pass the allowlist
 *     and the page root establishes a perspective context when any node uses
 *     them; will-change is emitted for transformed nodes.
 *   • CMS bindings — {{collection-slug.field}} in text/src/href interpolates
 *     from provided collections (sanitized), and node.repeat renders the
 *     node's children once per collection item.
 *
 * Output: semantic HTML5 (+ meta/OG head, form wiring, sitemap helper) and a
 * single static stylesheet of atomized `.ss-<nodeid>` classes. No editor
 * runtime, no scripts, except the minimal form-submit handler.
 */

export interface SiteNode {
  id: string;
  type: string;                       // must be in ALLOWED_TAGS
  props?: {
    text?: string;
    src?: string;
    href?: string;
    alt?: string;
    level?: number;                   // heading level 1..3
    formId?: string;
    placeholder?: string;
    name?: string;
    poster?: string;
  };
  /** Per-breakpoint + per-state style maps. base inherits downward. */
  styles?: {
    base?: Record<string, string | number>;
    tablet?: Record<string, string | number>;
    mobile?: Record<string, string | number>;
    hover?: Record<string, string | number>;
    pressed?: Record<string, string | number>;
  };
  /** Free-canvas drop coordinates (design-time); translated, never emitted raw. */
  canvasX?: number;
  canvasY?: number;
  /** Container free-layout flag: children carry canvas coords. */
  freeLayout?: boolean;
  /** Editor-only page-scoped linked component group. */
  componentId?: string;
  /** CMS repeat: render children once per item of this collection slug. */
  repeat?: string;
  children?: SiteNode[];
}

export interface SitePageInput {
  title?: string;
  metaDescription?: string;
  ogImage?: string;
  tree: SiteNode;                     // root node (type 'page' or 'section')
}

export interface CollectionsData {
  /** slug -> array of item field maps */
  [slug: string]: Array<Record<string, string | number>>;
}

const ALLOWED_TAGS = new Set([
  'page', 'section', 'div', 'nav', 'heading', 'text', 'button', 'link',
  'image', 'video', 'form', 'input', 'textarea', 'spacer', 'list', 'listitem',
]);

const ALLOWED_STYLES = new Set([
  // layout
  'display', 'flexDirection', 'flexWrap', 'gap', 'justifyContent', 'alignItems',
  'padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight',
  'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight',
  'width', 'height', 'minHeight', 'maxWidth', 'position', 'top', 'left', 'zIndex',
  'gridTemplateColumns', 'gridTemplateRows', 'gridColumn', 'gridRow', 'rowGap', 'columnGap',
  'alignSelf', 'justifyItems', 'justifySelf', 'flexGrow', 'flexShrink', 'flexBasis', 'minWidth', 'overflow',
  '--ss-accent', '--ss-surface', '--ss-text', '--ss-space', '--ss-radius',
  // typography
  'fontSize', 'fontWeight', 'fontFamily', 'lineHeight', 'letterSpacing',
  'textAlign', 'textTransform', 'textDecoration',
  // visual
  'background', 'backgroundColor', 'backgroundImage', 'backgroundSize',
  'backgroundPosition', 'color', 'border', 'borderRadius', 'borderColor',
  'boxShadow', 'opacity', 'objectFit', 'aspectRatio', 'filter', 'backdropFilter',
  'visibility', 'cursor',
  // 3D + motion (the blueprint's spatial set)
  'perspective', 'perspectiveOrigin', 'transform', 'transformStyle',
  'transition', 'willChange',
]);

// Fixed, typed page tokens: no arbitrary custom properties or URL-bearing values.
function validToken(key: string, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (['--ss-accent', '--ss-surface', '--ss-text'].includes(key)) return /^#[0-9a-f]{6}$/i.test(value);
  if (['--ss-space', '--ss-radius'].includes(key)) return /^(?:0|[1-9][0-9]?|1[0-9]{2}|200)px$/.test(value);
  return false;
}

const BP_TABLET = 1024;
const BP_MOBILE = 640;

/* ── sanitization ─────────────────────────────────────────────────────── */

/** Escape both text and attribute contexts, including existing entities. */
export function sanitizeText(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]!);
}

export function safeStyle(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string' || value.length > 400) return false;
  // No declaration injection, escapes, comments, at-rules or HTML delimiters.
  if (Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) || /[;{}<>\\@]/.test(value) || /\/\*|expression\s*\(|javascript:|vbscript:|data:/i.test(value)) return false;
  // The editor supports image URLs; require ordinary HTTP(S) or root-relative paths.
  const withoutUrls = value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (_m, a, b, c) =>
    isSafeUrl(String(a ?? b ?? c).trim(), false) ? '' : 'UNSAFE_URL(');
  return !/url\s*\(/i.test(withoutUrls) && !/UNSAFE_URL/.test(withoutUrls);
}

export function sanitizeStyleValue(value: unknown): string {
  return safeStyle(value) ? String(value) : '';
}

function isSafeUrl(s: string, allowLinks = true): boolean {
  if (Array.from(s).some(c => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127) || /[\\<>"']/.test(s) || s.length > 2000) return false;
  if (s.startsWith('/') && !s.startsWith('//')) return true;
  if (allowLinks && (s.startsWith('#') || /^(mailto:|tel:)/i.test(s))) return true;
  try {
    const url = new URL(s);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

export function sanitizeUrl(value: unknown): string {
  const s = String(value ?? '').trim();
  return isSafeUrl(s) ? sanitizeText(s) : '#';
}

const STYLE_LAYERS = new Set(['base', 'tablet', 'mobile', 'hover', 'pressed']);
const CONTAINERS = new Set(['page', 'section', 'div', 'nav', 'form', 'list', 'listitem']);
const PROPS = new Set(['text','src','href','alt','level','formId','placeholder','name','poster']);
const identifier = /^[a-zA-Z0-9_-]{1,48}$/;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** Strict bounded schema for every save, preview, restore and publish. */
export function validatePage(value: unknown): string[] {
  const errors: string[] = [];
  const fail = (message: string) => { if (errors.length === 0) errors.push(message); };
  if (!record(value) || !record(value.tree)) return ['Layout must contain a root tree'];
  if (Object.keys(value).some(k => !['tree','title','metaDescription','ogImage'].includes(k))) return ['Unknown page property'];
  for (const k of ['title','metaDescription','ogImage']) {
    const v = value[k];
    if (v !== undefined && (typeof v !== 'string' || v.length > (k === 'title' ? 200 : 2000))) return ['Invalid page metadata'];
  }
  if (!['page','section'].includes(String(value.tree.type)) || value.tree.id !== 'root') return ['Invalid root node'];
  const seen = new Set<string>();
  const forms = new Set<string>();
  let count = 0;
  function visit(node: unknown, depth: number, inForm: boolean): void {
    if (errors.length) return;
    if (++count > 1000 || depth > 40) return fail('Layout exceeds node or nesting limit');
    if (!record(node)) return fail('Invalid node');
    if (Object.keys(node).some(k => !['id','type','props','styles','canvasX','canvasY','freeLayout','repeat','children','componentId'].includes(k))) return fail('Unknown node property');
    if (typeof node.id !== 'string' || !identifier.test(node.id) || seen.has(node.id)) return fail('Invalid or duplicate node ID');
    seen.add(node.id);
    if (typeof node.type !== 'string' || !ALLOWED_TAGS.has(node.type) || (node.type === 'page' && depth !== 0)) return fail('Unsupported node type');
    if (node.componentId !== undefined && (depth === 0 || typeof node.componentId !== 'string' || !identifier.test(node.componentId))) return fail('Invalid component group');
    if (node.freeLayout !== undefined && typeof node.freeLayout !== 'boolean') return fail('Invalid free layout');
    for (const k of ['canvasX','canvasY']) {
      const v = node[k]; if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 100000)) return fail('Invalid canvas coordinates');
    }
    if (node.repeat !== undefined && (typeof node.repeat !== 'string' || (node.repeat !== '' && !identifier.test(node.repeat)) || !['page','section','div','nav','list','listitem'].includes(node.type))) return fail('Invalid CMS repeat');
    if (node.props !== undefined) {
      if (!record(node.props)) return fail('Invalid props');
      for (const [k,v] of Object.entries(node.props)) {
        if (!PROPS.has(k)) return fail('Unknown node property');
        if (k === 'level') {
          if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 3) return fail('Invalid heading level');
        } else if (typeof v !== 'string' || v.length > (k === 'text' ? 20000 : 2000)) return fail('Invalid node property value');
        else if ((k === 'formId' || k === 'name') && v && !identifier.test(v)) return fail('Invalid form identifier');
        else if (['href','src','poster'].includes(k) && v && !v.includes('{{') && !isSafeUrl(v.trim())) return fail('Unsafe URL');
      }
    }
    if (node.type === 'form') {
      const id = String((node.props as Record<string, unknown> | undefined)?.formId || node.id);
      if (inForm || forms.has(id)) return fail('Nested or duplicate form');
      forms.add(id);
    }
    if (node.styles !== undefined) {
      if (!record(node.styles)) return fail('Invalid styles');
      for (const [layer, map] of Object.entries(node.styles)) {
        if (!STYLE_LAYERS.has(layer) || !record(map)) return fail('Invalid style layer');
        for (const [k,v] of Object.entries(map)) if (!ALLOWED_STYLES.has(k) || !safeStyle(v) || (k.startsWith('--') && (depth !== 0 || layer !== 'base' || !validToken(k, v)))) return fail('Unsupported or unsafe style');
      }
    }
    if (node.children !== undefined) {
      if (!Array.isArray(node.children) || (node.children.length > 0 && !CONTAINERS.has(node.type))) return fail('Invalid children');
      for (const child of node.children) { visit(child, depth+1, inForm || node.type === 'form'); if (errors.length) break; }
    }
  }
  visit(value.tree, 0, false);
  if (!errors.length && JSON.stringify(value).length > 900000) fail('Layout too large');
  return errors;
}

const kebab = (k: string) => k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
const cleanId = (id: string) => String(id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'n';

/* ── CMS binding interpolation ────────────────────────────────────────── */

function interpolate(raw: string, scope: Record<string, string | number> | null, collections: CollectionsData): string {
  return String(raw).replace(/\{\{\s*([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)(?:\[(\d+)\])?\s*\}\}/g, (_m, slug, field, idx) => {
    if (scope && slug === 'item') return String(Object.hasOwn(scope, field) ? scope[field] ?? '' : '');
    const items = Object.hasOwn(collections, slug) ? collections[slug] : undefined;
    if (!items || !items.length) return '';
    const item = items[Math.min(Number(idx || 0), items.length - 1)];
    return String(item && Object.hasOwn(item, field) ? item[field] ?? '' : '');
  });
}

/* ── absolute → flex ordering (the blueprint's coordinate algorithm) ──── */

function orderFreeChildren(children: SiteNode[]): SiteNode[] {
  const positioned = children.map((c, i) => ({
    c, i,
    x: typeof c.canvasX === 'number' ? c.canvasX : i * 10_000,
    y: typeof c.canvasY === 'number' ? c.canvasY : i * 10_000,
  }));
  // Column flow: order by Y midline, X as tiebreaker.
  positioned.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  let prevBottomY = 0;
  return positioned.map(({ c, x, y }) => {
    const styles = { ...(c.styles || {}) };
    const base = { ...(styles.base || {}) };
    if (typeof c.canvasX === 'number' || typeof c.canvasY === 'number') {
      // Residual offsets become margins; raw top/left never ship.
      const gapY = Math.max(0, Math.round(y - prevBottomY));
      if (gapY > 0 && base.marginTop === undefined) base.marginTop = `${Math.min(gapY, 400)}px`;
      if (x > 0 && base.marginLeft === undefined) base.marginLeft = `${Math.min(Math.round(x), 800)}px`;
      prevBottomY = y + 40; // conservative flow estimate; real height unknown server-side
    }
    styles.base = base;
    const { canvasX, canvasY, ...rest } = c;
    return { ...rest, styles };
  });
}

/* ── style compilation ────────────────────────────────────────────────── */

function styleBlock(map: Record<string, string | number> | undefined): string {
  if (!map) return '';
  const out: string[] = [];
  for (const [k, v] of Object.entries(map)) {
    if (!ALLOWED_STYLES.has(k)) continue;
    const val = sanitizeStyleValue(v);
    if (!val) continue;
    out.push(`${kebab(k)}:${val}`);
  }
  return out.join(';');
}

/* ── the compiler ─────────────────────────────────────────────────────── */

export interface CompileResult {
  html: string;
  css: string;
  errors: string[];
  uses3d: boolean;
}

export function compilePage(page: SitePageInput, collections: CollectionsData = {}, opts: { formAction?: (formId: string) => string } = {}): CompileResult {
  const cssRules: string[] = [];
  const errors = validatePage(page);
  if (errors.length) return { html: '', css: '', errors, uses3d: false };
  let renderedNodes = 0;
  let renderedChars = 0;
  const emittedCss = new Set<string>();
  let uses3d = false;

  const emitNodeCss = (node: SiteNode) => {
    const cls = `ss-${cleanId(node.id)}`;
    if (emittedCss.has(cls)) return cls;
    emittedCss.add(cls);
    const s = node.styles || {};
    const base = styleBlock(s.base);
    const anyTransform = /transform|perspective/.test(base + styleBlock(s.hover) + styleBlock(s.pressed));
    if (anyTransform) uses3d = true;
    const baseFinal = base + (anyTransform && !/will-change/.test(base) ? ';will-change:transform;transform-style:preserve-3d' : '');
    if (baseFinal) cssRules.push(`.${cls}{${baseFinal}}`);
    const hover = styleBlock(s.hover);
    if (hover) cssRules.push(`.${cls}:hover{${hover}}`);
    const pressed = styleBlock(s.pressed);
    if (pressed) cssRules.push(`.${cls}:active{${pressed}}`);
    const tablet = styleBlock(s.tablet);
    if (tablet) cssRules.push(`@media (max-width:${BP_TABLET}px){.${cls}{${tablet}}}`);
    const mobile = styleBlock(s.mobile);
    if (mobile) cssRules.push(`@media (max-width:${BP_MOBILE}px){.${cls}{${mobile}}}`);
    return cls;
  };

  const renderNode = (node: SiteNode, scope: Record<string, string | number> | null, depth: number, inForm = false): string => {
    if (++renderedNodes > 5000) throw new Error('CMS expansion exceeds 5000 nodes');
    if (depth > 40) { errors.push('Max nesting depth exceeded'); return ''; }
    if (!ALLOWED_TAGS.has(node.type)) { errors.push(`Unauthorized node type: ${sanitizeText(node.type)}`); return ''; }

    // CMS repeat: children render once per collection item.
    if (node.repeat) {
      const cls = emitNodeCss(node);
      const inner = (Object.hasOwn(collections, node.repeat) ? collections[node.repeat] : [])
        .slice(0, 200)
        .map((item) => (node.children || []).map((c) => renderNode(c, item, depth + 1, inForm || node.type === 'form')).join(''))
        .join('');
      return `<div class="${cls}" data-repeat="${sanitizeText(node.repeat)}">${inner}</div>`;
    }

    const cls = emitNodeCss(node);
    const p = node.props || {};
    const kids = () => {
      const children = node.freeLayout ? orderFreeChildren(node.children || []) : (node.children || []);
      return children.map((c) => renderNode(c, scope, depth + 1, inForm || node.type === 'form')).join('');
    };
    const txt = () => {
      const text = sanitizeText(interpolate(p.text ?? '', scope, collections));
      renderedChars += text.length;
      if (renderedChars > 2_000_000) throw new Error('Compiled text exceeds limit');
      return text;
    };
    const url = (raw: unknown) => sanitizeUrl(interpolate(String(raw ?? ''), scope, collections));

    switch (node.type) {
      case 'page':
      case 'section': return `<section class="${cls}">${kids()}</section>`;
      case 'div':     return `<div class="${cls}">${kids()}</div>`;
      case 'nav':     return `<nav class="${cls}">${kids()}</nav>`;
      case 'list':    return `<ul class="${cls}">${kids()}</ul>`;
      case 'listitem':return `<li class="${cls}">${kids()}</li>`;
      case 'heading': {
        const lvl = Math.min(3, Math.max(1, Number(p.level) || 2));
        return `<h${lvl} class="${cls}">${txt()}</h${lvl}>`;
      }
      case 'text':    return `<p class="${cls}">${txt()}</p>`;
      case 'button':  return p.href
        ? `<a class="${cls}" href="${url(p.href)}" role="button">${txt()}</a>`
        : `<button class="${cls}" type="${inForm ? 'submit' : 'button'}">${txt()}</button>`;
      case 'link':    return `<a class="${cls}" href="${url(p.href)}">${txt()}</a>`;
      case 'image':   return `<img class="${cls}" src="${url(p.src)}" alt="${sanitizeText(interpolate(p.alt ?? '', scope, collections))}" loading="lazy"/>`;
      case 'video':   return `<video class="${cls}" src="${url(p.src)}" ${p.poster ? `poster="${url(p.poster)}"` : ''} controls playsinline></video>`;
      case 'spacer':  return `<div class="${cls}" aria-hidden="true"></div>`;
      case 'form': {
        const formId = cleanId(p.formId || node.id);
        const action = opts.formAction ? opts.formAction(formId) : `#`;
        // Honeypot field + native POST; the public router validates + stores.
        return `<form class="${cls}" method="POST" action="${sanitizeUrl(action)}" data-form-id="${formId}">` +
               `<input type="text" name="_hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true"/>` +
               `${kids()}</form>`;
      }
      case 'input': {
        const name = cleanId(p.name || 'field');
        return `<input class="${cls}" name="${name}" placeholder="${sanitizeText(p.placeholder ?? '')}" />`;
      }
      case 'textarea': {
        const name = cleanId(p.name || 'message');
        return `<textarea class="${cls}" name="${name}" placeholder="${sanitizeText(p.placeholder ?? '')}"></textarea>`;
      }
      default: return '';
    }
  };

  let body: string;
  try { body = renderNode(page.tree, null, 0); }
  catch (err) { return { html: '', css: '', errors: [err instanceof Error ? err.message : 'Compilation failed'], uses3d: false }; }
  const rootPerspective = uses3d
    ? `.ss-site-root{perspective:1200px;perspective-origin:50% 50%;transform-style:preserve-3d}`
    : '';
  const reset = `*,*::before,*::after{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}img,video{max-width:100%;display:block}a{text-decoration:none;color:inherit}button{font:inherit;cursor:pointer;border:none;background:none}input,textarea{font:inherit}`;
  const css = [reset, rootPerspective, ...cssRules].filter(Boolean).join('\n');

  if (body.length + css.length > 2_000_000) return { html: '', css: '', errors: ['Compiled document exceeds limit'], uses3d: false };
  return { html: `<div class="ss-site-root">${body}</div>`, css, errors, uses3d };
}

/** Full standalone document (what the public router serves). */
export function renderDocument(page: SitePageInput, compiled: CompileResult, siteTitle: string, canonicalUrl: string): string {
  const title = sanitizeText(page.title || siteTitle || 'Untitled');
  const desc = sanitizeText(page.metaDescription || '');
  const og = page.ogImage ? sanitizeUrl(page.ogImage) : '';
  const canonical = sanitizeUrl(canonicalUrl);
  const site = sanitizeText(siteTitle || title);
  // Per-page indexing control; defaults to indexable, honoured when the editor sets `noindex`.
  const robots = (page as any)?.noindex === true ? 'noindex,nofollow' : 'index,follow';
  // schema.org WebPage structured data for rich results. Every value is already
  // HTML-escaped by sanitizeText/sanitizeUrl, so no markup can break out of the
  // JSON-LD <script> block.
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: title,
    ...(desc ? { description: desc } : {}),
    url: canonical,
    ...(site ? { isPartOf: { '@type': 'WebSite', name: site, url: canonical } } : {}),
    ...(og ? { primaryImageOfPage: og } : {}),
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
${desc ? `<meta name="description" content="${desc}"/>` : ''}
<meta name="robots" content="${robots}"/>
<meta name="theme-color" content="#0b0d15"/>
<link rel="canonical" href="${canonical}"/>
<meta property="og:type" content="website"/>
<meta property="og:title" content="${title}"/>
${desc ? `<meta property="og:description" content="${desc}"/>` : ''}
<meta property="og:url" content="${canonical}"/>
<meta property="og:site_name" content="${site}"/>
${og ? `<meta property="og:image" content="${og}"/>` : ''}
<meta name="twitter:card" content="${og ? 'summary_large_image' : 'summary'}"/>
<meta name="twitter:title" content="${title}"/>
${desc ? `<meta name="twitter:description" content="${desc}"/>` : ''}
${og ? `<meta name="twitter:image" content="${og}"/>` : ''}
<script type="application/ld+json">${jsonLd}</script>
<style>${compiled.css}</style>
</head>
<body>
${compiled.html}
<footer style="text-align:center;padding:28px 12px;color:#8b90a5;font-size:12px">Built with SonicStream Site Builder</footer>
</body>
</html>`;
}

/** sitemap.xml for a site's published pages. */
export function renderSitemap(baseUrl: string, slugs: string[]): string {
  const urls = slugs.map((s) =>
    `<url><loc>${sanitizeUrl(`${baseUrl}${s === 'index' ? '' : '/' + s}`)}</loc></url>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`;
}
