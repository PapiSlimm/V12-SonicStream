/**
 * SONIC SEO (2026-12) — per-route meta injection for the SPA.
 *
 * WHY: the client is a Vite SPA. Search crawlers (esp. Bing) and social
 * link-preview bots (Facebook, X, LinkedIn, Slack, iMessage, WhatsApp) read the
 * RAW HTML before JS runs, so they only ever saw the homepage's tags — every
 * shared link looked identical and deep pages ranked poorly. This middleware
 * rewrites the managed block in index.html (between SEO_HEAD_START/END markers)
 * with per-route title / description / canonical / Open Graph / Twitter / JSON-LD
 * in the initial HTML. The React app still hydrates and takes over normally.
 *
 * SAFE BY DESIGN: it only touches a fixed set of public routes, escapes every
 * dynamic value, and on ANY miss or error calls next() so the normal
 * index.html is served unchanged.
 */
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { config } from '../config.js';
import { get } from '../db.js';

const SITE_NAME = 'SonicStream';
const DEFAULT_IMAGE = 'https://v12sonicstream.com/og-image.jpg';
const START = '<!-- SEO_HEAD_START -->';
const END = '<!-- SEO_HEAD_END -->';

export interface RouteMeta {
  title: string;        // full <title> (already includes brand if wanted)
  description: string;
  image?: string;
  type?: string;        // og:type
  canonicalPath?: string; // overrides the request path if set
  jsonld?: Record<string, any>;
  noindex?: boolean;
}

/* ── template cache ─────────────────────────────────────────────────────── */
let cached: { head: string; tail: string } | null | undefined; // undefined=unloaded, null=no markers

function loadTemplate(): { head: string; tail: string } | null {
  if (cached !== undefined) return cached ?? null;
  try {
    const html = fs.readFileSync(path.join(process.cwd(), 'dist', 'index.html'), 'utf8');
    const i = html.indexOf(START);
    const j = html.indexOf(END);
    if (i === -1 || j === -1 || j < i) { cached = null; return null; }
    cached = { head: html.slice(0, i + START.length), tail: html.slice(j) };
    return cached;
  } catch {
    cached = null;
    return null;
  }
}

/* ── escaping ───────────────────────────────────────────────────────────── */
function esc(s: any): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function clip(s: any, n: number): string {
  const str = String(s ?? '').replace(/\s+/g, ' ').trim();
  return str.length > n ? str.slice(0, n - 1).trimEnd() + '…' : str;
}

/* ── build the managed head block ───────────────────────────────────────── */
function buildBlock(meta: RouteMeta, baseUrl: string, reqPath: string): string {
  const canonical = baseUrl + (meta.canonicalPath || reqPath);
  const image = meta.image || DEFAULT_IMAGE;
  const type = meta.type || 'website';
  const title = esc(meta.title);
  const desc = esc(clip(meta.description, 300));
  const jsonld = meta.jsonld
    ? JSON.stringify(meta.jsonld).replace(/</g, '\\u003c')
    : '';
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${desc}" />`,
    `<meta name="robots" content="${meta.noindex ? 'noindex, nofollow' : 'index, follow'}" />`,
    `<link rel="canonical" href="${esc(canonical)}" />`,
    `<meta property="og:type" content="${esc(type)}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:url" content="${esc(canonical)}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${desc}" />`,
    `<meta property="og:image" content="${esc(image)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:url" content="${esc(canonical)}" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${desc}" />`,
    `<meta name="twitter:image" content="${esc(image)}" />`,
    `<meta name="twitter:site" content="@SonicStream" />`,
    jsonld ? `<script type="application/ld+json">${jsonld}</script>` : '',
  ].filter(Boolean).join('\n    ');
}

/* ── static per-route copy ──────────────────────────────────────────────── */
const STATIC: Record<string, RouteMeta> = {
  '/': {
    title: 'SonicStream | The Business Operating System for All Creators',
    description: 'Build websites, sell products, manage bookings, launch memberships, sell tickets, grow your audience, and run your creator business from one platform.',
  },
  '/marketplace': {
    title: 'Creator Marketplace — Buy & Sell Music, Merch & Services | SonicStream',
    description: 'Shop beats, music, digital downloads, merch and creator services from independent artists and businesses. Secure checkout, instant digital delivery.',
  },
  '/pricing': {
    title: 'Pricing — Plans That Scale With Your Creator Business | SonicStream',
    description: 'Simple plans for creators and businesses. Lower your marketplace commission as you grow — from free to enterprise. Start building today.',
  },
  '/radio': {
    title: 'SonicStream Radio — Nonstop Independent Music',
    description: 'Stream curated independent music 24/7. Discover new artists across hip-hop, electronic, indie, R&B and more.',
  },
  '/news': {
    title: 'Music & Creator Business News | SonicStream',
    description: 'The latest in independent music, the creator economy, and tools to grow your business.',
  },
  '/resources': {
    title: 'Resource Center — Playbooks & Guides for Creators & Businesses | SonicStream',
    description: 'Free, high-grade playbooks on growing your audience, selling online, marketing, bookings, monetization and running a modern creator business.',
    type: 'website',
  },
  '/charts': {
    title: 'Charts — Trending Independent Tracks & Artists | SonicStream',
    description: 'See what is rising right now across genres on SonicStream. Trending tracks, breakout artists, and the releases fans are playing.',
  },
  '/hire': {
    title: 'Hire Independent Artists & Creators | SonicStream',
    description: 'Book verified independent artists, producers and performers for events, sessions and collaborations.',
  },
};

const SEGMENTS: Record<string, { label: string }> = {
  artists: { label: 'Artists' },
  podcasters: { label: 'Podcasters' },
  churches: { label: 'Churches' },
  coaches: { label: 'Coaches' },
  creators: { label: 'Creators' },
};

/* ── resolve meta for a path (DB-backed for entities) ───────────────────── */
async function resolveMeta(pathname: string): Promise<RouteMeta | null> {
  if (STATIC[pathname]) return STATIC[pathname];

  const parts = pathname.split('/').filter(Boolean);

  // /for-artists, /for-podcasters, ...
  if (parts.length === 1 && parts[0].startsWith('for-')) {
    const key = parts[0].slice(4);
    const seg = SEGMENTS[key];
    if (seg) return {
      title: `SonicStream for ${seg.label} — Run Your Whole Business in One Place`,
      description: `The all-in-one platform built for ${seg.label.toLowerCase()}: website, store, bookings, memberships, audience growth and payments.`,
    };
  }

  // /discovery/*
  if (parts[0] === 'discovery') {
    const what = parts.slice(1).join(' ').replace(/-/g, ' ') || 'trending';
    return {
      title: `Discover ${clip(what, 40)} on SonicStream`,
      description: `Explore ${clip(what, 60)} — independent artists, releases and events you won't find anywhere else.`,
    };
  }

  // /artists/:id
  if (parts[0] === 'artists' && parts[1]) {
    try {
      const u = await get<any>('SELECT id, name, bio, avatar_url FROM users WHERE id = ?', [parts[1]]);
      if (u?.name) return {
        title: `${u.name} — Artist on SonicStream`,
        description: clip(u.bio || `Listen to ${u.name} on SonicStream. Music, releases, merch and events from an independent creator.`, 300),
        image: u.avatarUrl || undefined,
        type: 'profile',
        jsonld: { '@context': 'https://schema.org', '@type': 'MusicGroup', name: u.name, url: `https://v12sonicstream.com/artists/${u.id}` },
      };
    } catch { /* fall through */ }
    return { title: 'Artist on SonicStream', description: 'Discover independent artists on SonicStream.' };
  }

  // /tracks/:id
  if (parts[0] === 'tracks' && parts[1]) {
    try {
      const t = await get<any>('SELECT id, title, genre, cover_url, display_artist_name FROM tracks WHERE id = ?', [parts[1]]);
      if (t?.title) return {
        title: `${t.title}${t.displayArtistName ? ' by ' + t.displayArtistName : ''} | SonicStream`,
        description: clip(`Listen to ${t.title}${t.displayArtistName ? ' by ' + t.displayArtistName : ''}${t.genre ? ' — ' + t.genre : ''} on SonicStream.`, 300),
        image: t.coverUrl || undefined,
        type: 'music.song',
        jsonld: { '@context': 'https://schema.org', '@type': 'MusicRecording', name: t.title, byArtist: t.displayArtistName || undefined, genre: t.genre || undefined },
      };
    } catch { /* fall through */ }
    return { title: 'Track on SonicStream', description: 'Stream independent music on SonicStream.', type: 'music.song' };
  }

  // /releases/:slug and /release/:slug
  if ((parts[0] === 'releases' || parts[0] === 'release') && parts[1]) {
    try {
      const r = await get<any>('SELECT id, title, genre FROM releases WHERE id = ?', [parts[1]]);
      if (r?.title) return {
        title: `${r.title} — Release on SonicStream`,
        description: clip(`${r.title}${r.genre ? ' (' + r.genre + ')' : ''} — out now on SonicStream.`, 300),
        type: 'music.album',
      };
    } catch { /* fall through */ }
    return { title: 'Release on SonicStream', description: 'New independent music releases on SonicStream.', type: 'music.album' };
  }

  // /events/:id
  if (parts[0] === 'events' && parts[1]) {
    try {
      const e = await get<any>('SELECT id, title, description, city, image_url FROM events WHERE id = ?', [parts[1]]);
      if (e?.title) return {
        title: `${e.title}${e.city ? ' — ' + e.city : ''} | SonicStream`,
        description: clip(e.description || `${e.title} on SonicStream. Get tickets and details.`, 300),
        image: e.imageUrl || undefined,
        type: 'event',
      };
    } catch { /* fall through */ }
    return { title: 'Event on SonicStream', description: 'Live events and tickets on SonicStream.', type: 'event' };
  }

  // /marketplace/:product
  if (parts[0] === 'marketplace' && parts[1]) {
    try {
      const p = await get<any>('SELECT id, name, description, price, source, image_url FROM bst_products WHERE id = ?', [parts[1]]);
      if (p?.name) {
        const img = (typeof p.source === 'string' && /^https?:|^\//.test(p.source)) ? p.source : (p.imageUrl || undefined);
        return {
          title: `${p.name} | SonicStream Marketplace`,
          description: clip(p.description || `${p.name} — available now on the SonicStream creator marketplace.`, 300),
          image: img,
          type: 'product',
          jsonld: { '@context': 'https://schema.org', '@type': 'Product', name: p.name, description: clip(p.description || p.name, 200), offers: { '@type': 'Offer', price: Number(p.price || 0), priceCurrency: 'USD' } },
        };
      }
    } catch { /* fall through */ }
    return { title: 'SonicStream Marketplace', description: 'Buy and sell music, merch and creator services on SonicStream.', type: 'product' };
  }

  return null;
}

/* ── express middleware ─────────────────────────────────────────────────── */
export async function seoMetaMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.method !== 'GET') return next();
    // Skip anything that looks like a file (has an extension in the last segment).
    const last = req.path.split('/').pop() || '';
    if (last.includes('.')) return next();
    // Only enrich HTML navigations.
    const accept = String(req.headers.accept || '');
    if (accept && !accept.includes('text/html') && accept !== '*/*') return next();

    const tpl = loadTemplate();
    if (!tpl) return next();

    const meta = await resolveMeta(req.path);
    if (!meta) return next();

    const base = (config.APP_URL && !config.APP_URL.includes('localhost'))
      ? config.APP_URL.replace(/\/+$/, '')
      : `https://${req.get('host')}`;

    const block = buildBlock(meta, base, req.path);
    const html = tpl.head + '\n    ' + block + '\n    ' + tpl.tail;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.status(200).send(html);
  } catch {
    next();
  }
}

export default seoMetaMiddleware;
