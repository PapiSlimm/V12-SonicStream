import { isPostgres, transaction } from '../db.js';

/**
 * Idempotent, transactional and non-destructive W1 schema upgrade.
 * Never guess the owner of a legacy row: unmatched rows remain quarantined.
 */
export async function migrateSiteStudio(): Promise<void> {
  const pg = isPostgres();
  await transaction(async (tx) => {
    if (pg) await tx.exec('SELECT pg_advisory_xact_lock(12001001)');
    const addColumn = async (table: string, column: string, definition: string) => {
      if (pg) await tx.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
      else {
        const columns = await tx.all(`PRAGMA table_info(${table})`);
        if (!columns.some((c: any) => c.name === column)) await tx.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    };
    await addColumn('artist_sites', 'owner_user_id', 'TEXT');
    await addColumn('site_pages', 'revision', 'INTEGER NOT NULL DEFAULT 0');
    // Studio originally stored the authenticated user ID in artist_id.
    await tx.run(`UPDATE artist_sites SET owner_user_id = CAST(artist_id AS TEXT)
      WHERE owner_user_id IS NULL AND layout = 'studio'
        AND EXISTS (SELECT 1 FROM users WHERE users.id = CAST(artist_sites.artist_id AS TEXT))`);
    // Legacy writes stored the artist profile's numeric ID, not a user ID.
    await tx.run(`UPDATE artist_sites SET owner_user_id = (
      SELECT artists.user_id FROM artists WHERE CAST(artists.id AS TEXT) = CAST(artist_sites.artist_id AS TEXT)
      ) WHERE owner_user_id IS NULL AND (layout IS NULL OR layout <> 'studio')
      AND EXISTS (SELECT 1 FROM artists JOIN users ON users.id = artists.user_id
        WHERE CAST(artists.id AS TEXT) = CAST(artist_sites.artist_id AS TEXT))`);
    await tx.exec('CREATE INDEX IF NOT EXISTS idx_site_studio_owner ON artist_sites(owner_user_id)');
    await tx.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_site_studio_page_slug ON site_pages(site_id, slug)');
    await tx.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_site_studio_collection_slug ON site_collections(site_id, slug)');
    await tx.exec('CREATE INDEX IF NOT EXISTS idx_site_studio_revision_page ON site_page_revisions(page_id, id)');
    await tx.exec('CREATE INDEX IF NOT EXISTS idx_site_studio_collection_items ON site_collection_items(collection_id, sort_order, id)');
  }, true);
}
