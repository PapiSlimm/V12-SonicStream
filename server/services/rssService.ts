import { run, all, db, getDB, isPostgres } from '../db.js';

// 2026-10-07 FIX (Render prod): this file used SQLite-only SQL unconditionally —
// AUTOINCREMENT in CREATE TABLE and datetime('now','-N minutes') — which threw
// "syntax error at or near AUTOINCREMENT" on Postgres every refresh cycle.
// Both are now dialect-aware.
const minutesAgo = (mins: number): string =>
  isPostgres() ? `NOW() - INTERVAL '${mins} minutes'` : `datetime('now', '-${mins} minutes')`;
import { registry } from './ServiceRegistry.js';
import { logger } from '../middleware/error.js';

let rssInterval: NodeJS.Timeout | null = null;

export function stopRSSAutomation() {
  if (rssInterval) {
    clearInterval(rssInterval);
    rssInterval = null;
    logger.info('[RSS Service] Automation interval stopped.');
  }
}

/**
 * The News Wall shows what really happened on SonicStream. Until 2026-12-30 it was also filled with AI-written "news"
 * and adverts for products nobody sells. Nothing writes those any more; rows already stored are kept but not shown.
 */
export const REAL_FEED_ITEMS = `COALESCE(author_id, '') <> 'system_marketing'
  AND NOT (author_id IS NULL AND category IN ('Entertainment News', 'Industry News', 'Marketing Advice', 'Learning', 'Company News'))`;

export async function refreshRSSFeeds() {
  console.log('Refreshing RSS feeds...');
  
  try {
    // Ensure rss_feeds table exists before we perform any operations on it
    await run(`
      CREATE TABLE IF NOT EXISTS rss_feeds (
        id ${isPostgres() ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
        title TEXT,
        content TEXT,
        type TEXT,
        category TEXT,
        media_url TEXT,
        author_id TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 1. Fetch internal releases
    const releases = await all<any>(`
      SELECT r.*, u.name as artist_name 
      FROM releases r 
      JOIN users u ON r.user_id = u.id 
      WHERE UPPER(r.status) IN ('LIVE', 'SUBMITTED', 'DISTRIBUTED') AND r.created_at > ${minutesAgo(1440)}
    `);
    
    for (const release of releases) {
      const relTitle = typeof release.title === 'string' ? release.title : 'Untitled Release';
      const artistName = typeof release.artist_name === 'string' ? release.artist_name : (typeof release.artistName === 'string' ? release.artistName : 'Unknown Artist');
      const relType = typeof release.type === 'string' ? release.type : 'Single';
      const userId = typeof release.user_id === 'string' ? release.user_id : (typeof release.userId === 'string' ? release.userId : null);

      await run(`
        INSERT INTO rss_feeds (title, content, type, category, author_id)
        VALUES (?, ?, 'release', 'New Release', ?)
      `, [`New Release: ${relTitle} by ${artistName}`, `New ${relType} out now!`, userId]);
    }

    // 2. Recently published songs and videos. Looking back a day catches ones that were published after a review;
    // the clean-up below keeps only the first copy of each.
    const videos = await all<any>(`
      SELECT * FROM tracks WHERE status = 'live' AND created_at > ${minutesAgo(1440)}
    `);
    for (const video of videos) {
      const trackTitle = typeof video.title === 'string' ? video.title : 'Untitled Video';
      const trackArtist = video.displayArtistName || video.artist || 'a SonicStream artist';
      const fileUrl = typeof video.file_url === 'string' ? video.file_url : (typeof video.fileUrl === 'string' ? video.fileUrl : '');

      await run(`
        INSERT INTO rss_feeds (title, content, type, category, media_url)
        VALUES (?, ?, ?, ?, ?)
      `, Number(video.isVideo) ? [`New Video: ${trackTitle}`, `Check out the latest video from ${trackArtist}`, 'video', 'New Video', fileUrl]
        : [`New song: ${trackTitle} by ${trackArtist}`, 'Listen now on SonicStream.', 'release', 'New Release', video.coverUrl || null]);
    }

    // Deduplication logic
    await run(`
      DELETE FROM rss_feeds 
      WHERE id NOT IN (
        SELECT MIN(id) 
        FROM rss_feeds 
        GROUP BY title, content
      )
    `);

    console.log('RSS feeds refreshed successfully.');
  } catch (err) {
    console.error('Error refreshing RSS feeds:', err);
  }
}

// Start the automation with safe global try-catch wrapping
export async function startRSSAutomation() {
  try {
    // Wait for the database service registry ready signal
    await registry.waitFor('database');

    // Startup guard
    const activeDB = getDB();
    if (!db || !activeDB) {
      throw new Error(
        'RSS Automation started before database initialization'
      );
    }

    // Initial refresh
    refreshRSSFeeds().catch(err => {
      logger.error('RSS Automation: background generation failed on startup iteration:', err);
    });
    
    // Register rss service in ServiceRegistry
    registry.register('rss', {
      refresh: refreshRSSFeeds
    });

    // Refresh every 20 minutes (re-check/generates daily)
    rssInterval = setInterval(() => {
      try {
        refreshRSSFeeds().catch(err => {
          logger.error('RSS Automation: background iteration failed:', err);
        });
      } catch (err) {
        logger.error('RSS Automation: setInterval task execution threw immediately:', err);
      }
    }, 20 * 60 * 1000);
  } catch (err) {
    logger.error('RSS Automation: failed to initialize intervals:', err);
  }
}
