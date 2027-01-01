import { Router, type RequestHandler } from 'express';
import { all, get, run } from '../../db.js';
import { authenticateToken, AuthRequest } from '../identity/auth.js';
import { z } from 'zod';
import { generateIsrc } from './codes.service.js';
import { AppError } from '../../middleware/error.js';
import { Track } from '../../types.js';
import path from 'path';
import fs from 'fs';
import { notifyAdmins, notify } from '../social/notification.service.js';
import { validateSignalQuality, UploadRefused } from '../../middleware/ingestionGuard.js';
import { acceptUpload, publicPath } from '../../middleware/upload.js';
import { getWritablePath, getGCSBucket, uploadToGCS } from '../../utils/storage.js';

import { addFFmpegJob, addMasteringJob } from '../../jobs.js';

import { eventBus, EVENTS } from '../../services/EventBus.js';
import { readPolicy, decidePublication } from '../../governance/release-gate.js';

const router = Router();

/** 'mastering' is a released song being remastered. */
export const isReleased = (track: any) => track?.status === 'live' || track?.status === 'mastering';
const uploadSong = acceptUpload('file', 'temp', ['audio', 'video']);
const uploadAny = acceptUpload('file', 'temp', ['audio', 'video', 'image']);

// Persist a freshly-uploaded ORIGINAL to durable storage (R2) so it survives
// redeploys (the local temp dir is ephemeral) and a retried/failed transcode
// always has a source. Updates tracks.file_url to the durable URL and returns it
// for the FFmpeg job to read from. Returns undefined when R2 is unavailable, so
// the caller falls back to the still-present local temp file.
async function persistOriginal(trackId: any, localPath: string, originalName?: string): Promise<string | undefined> {
  try {
    const ext = (path.extname(originalName || localPath) || '.audio').slice(0, 12);
    const url = await uploadToGCS(localPath, `originals/${trackId}/source${ext}`);
    if (url && /^https?:\/\//.test(url)) {
      await run('UPDATE tracks SET file_url = ? WHERE id = ?', [url, trackId]);
      fs.unlink(localPath, () => {}); // the durable copy is what everything reads from now on
      return url;
    }
  } catch (e: any) {
    console.error(`[upload] original R2 persist failed for track ${trackId} (using local temp):`, e?.message);
  }
  return undefined;
}

const trackSchema = z.object({
  title: z.string().min(1),
  genre: z.string(),
  price: z.number().min(0),
  displayArtistName: z.string().max(200).optional(),
  album: z.string().max(200).optional(),
  mood: z.string().max(100).optional(),
  description: z.string().max(5000).optional(),
  lyrics: z.string().max(20000).optional(),
  isrc: z.string().optional(),
  isVideo: z.boolean().default(false),
  contentRating: z.string().optional(),
  categoryTags: z.array(z.string()).optional(),
});

/**
 * Global Stream: The "Invite-Only" Layer
 * Filters tracks to only show those from Verified/Pro users or Featured content.
 */
router.get('/', async (req, res) => {
  const tracks = await all<Track>(`
    SELECT t.* 
    FROM tracks t 
    JOIN users u ON COALESCE(t.owner_user_id, t.user_id) = u.id 
    WHERE t.status = 'live' 
    AND (u.is_verified = 1 OR u.is_pro = 1 OR t.editorial_featured = 1)
  `);
  
  const mappedTracks = tracks.map(t => {
    const isHLS = t.streamUrl?.endsWith('.m3u8');
    return {
      ...t,
      hlsUrl: t.hlsUrl || (isHLS ? t.streamUrl : undefined),
      dashUrl: t.dashUrl,
      streamUrl: isHLS ? t.streamUrl : `/api/tracks/${t.id}/stream`
    };
  });
  res.json(mappedTracks);
});

// Log play history
router.post('/:id/play', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { duration } = req.body;
  const userId = req.user?.id;

  try {
    const track = await get<Track>('SELECT * FROM tracks WHERE id = ?', [id]);
    
    await run(
      'INSERT INTO play_history (user_id, track_id, duration) VALUES (?, ?, ?)',
      [userId, id, duration || 0]
    );
    // Increment total plays on track
    await run('UPDATE tracks SET plays = plays + 1 WHERE id = ?', [id]);

    // EMIT CROSS-DOMAIN EVENT
    if (track) {
      eventBus.emit(EVENTS.TRACK_PLAYED, {
        userId,
        trackId: id,
        artistId: track.userId,
        duration: duration || 0
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Play log error:', err);
    res.status(500).json({ error: 'Failed to log play' });
  }
});

// Handle likes
router.post('/:id/like', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { type = 'track' } = req.body;
  const userId = req.user?.id;

  try {
    const existing = await get('SELECT id FROM likes WHERE user_id = ? AND target_id = ? AND target_type = ?', [userId, id, type]);
    if (existing) {
      await run('DELETE FROM likes WHERE id = ?', [existing.id]);
      return res.json({ success: true, liked: false });
    } else {
      await run(
        'INSERT INTO likes (user_id, target_id, target_type) VALUES (?, ?, ?)',
        [userId, id, type]
      );
      return res.json({ success: true, liked: true });
    }
  } catch {
    res.status(500).json({ error: 'Failed to toggle like' });
  }
});

/** The signed-in member's own uploads, including ones still being prepared or reviewed. */
router.get('/mine', authenticateToken, async (req: AuthRequest, res) => {
  res.json(await all<Track>('SELECT * FROM tracks WHERE user_id = ? OR owner_user_id = ? ORDER BY created_at DESC', [req.user?.id, req.user?.id]));
});

// Songs waiting for review (or refused) answer "not found" to everyone except their owner and administrators. Ids are
// counting numbers, so without this anybody could walk through unreleased music.
const signedInIfAble: RequestHandler = (req, res, next) => req.headers.authorization ? authenticateToken(req as AuthRequest, res, next) : next();
function mayHear(track: any, req: AuthRequest) {
  return isReleased(track) || (!!req.user && ([track.userId, track.ownerUserId].includes(req.user.id) || req.user.userType === 'admin'));
}

router.get('/:id', signedInIfAble, async (req: AuthRequest, res) => {
  const track = await get<Track>('SELECT * FROM tracks WHERE id = ?', [req.params.id]);
  if (!track || !mayHear(track, req)) throw new AppError('Track not found', 404);
  res.json(track);
});

router.get('/:id/stream', signedInIfAble, async (req: AuthRequest, res) => {
  const track = await get<Track>('SELECT * FROM tracks WHERE id = ?', [req.params.id]);
  if (!track || !mayHear(track, req)) throw new AppError('Track not found', 404);
  
  // If HLS is ready, redirect to it, otherwise serve the raw file
  const streamPath = track.streamUrl || track.fileUrl;
  if (!streamPath) throw new AppError('No stream available', 404);
  
  res.redirect(streamPath);
});

// Upload is open to any signed-in user (2026-12). Moderation still gates what
// goes public; auth is still required.
router.post('/upload-file', authenticateToken, uploadAny, async (req: AuthRequest, res) => {
  if (!req.file) throw new AppError((req as any).uploadProblem || 'File is required', 400);
  
  // Kept in durable storage: the server's own disk is wiped on every deploy.
  if (getGCSBucket()) {
    const url = await uploadToGCS(req.file.path, `files/${req.user!.id}/${path.basename(req.file.path)}`);
    fs.unlink(req.file.path, () => {});
    return res.json({ url });
  }
  res.json({ url: publicPath(req.file.path) });
});

router.post('/upload', authenticateToken, uploadSong, async (req: AuthRequest, res) => {
  if (!req.file) throw new AppError((req as any).uploadProblem || 'File is required', 400);

  const title = req.body.title || 'Untitled Track';
  const genre = req.body.genre || 'Electronic';
  const price = parseFloat(req.body.price) || 0.99;
  const isVideo = (req.body.isVideo === 'true' || req.body.is_video === 'true');
  
  // V12 Sonic-Gate: Automated Moderation
  try {
    await validateSignalQuality(title, req.user?.name || '', req.file.path);
  } catch (err: any) {
    if (err instanceof UploadRefused) throw new AppError(err.message, 400);
    throw err;
  }

  const isrc = req.body.isrc || generateIsrc();
  const relativePath = publicPath(req.file.path);
  

  // The release gate — the ONE place a track becomes public. Publication to
  // this feed is a release under §13.3(1); before this existed, three call
  // sites each decided `live` on their own and the moderation queue could
  // never receive anything.
  // AuthRequest.user does not DECLARE isVerified, though the token carries it
  // at runtime — which is why the INSERT below is already one of this file's
  // sixteen TS2339s. Read it through an explicit narrow type so the gate adds
  // no new type errors to a file that has plenty.
  const actor = req.user as (NonNullable<typeof req.user> & { isVerified?: boolean }) | undefined;
  const decision = decidePublication(
    { actorVerified: Boolean(actor?.isVerified), actorId: actor?.id ?? null },
    readPolicy(),
  );
  if (decision.status === null) {
    throw new AppError(`${decision.reason} ${decision.humanPath}`, 451);
  }

  const result = await run(
    'INSERT INTO tracks (owner_user_id, primary_artist_id, display_artist_name, user_id, artist, title, genre, price, is_video, status, file_url, stream_url, isrc, moderation_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user?.id, req.user?.id, req.body.displayArtistName || req.user?.name, req.user?.id, req.user?.name, title, genre, price, isVideo ? 1 : 0, decision.status ?? 'pending', relativePath, relativePath, isrc, req.user?.isVerified ? 'verified_creator' : 'pending']
  );

  const trackId = result.lastID;

  // Notify admins
  await notifyAdmins('new_track', `New track submission: "${title}" by ${req.user?.name}`);

  // Persist the ORIGINAL to durable storage (R2) and transcode from it, so a
  // redeploy or a retried/failed transcode never loses the source audio.
  const durableUrl = await persistOriginal(trackId, req.file.path, req.file.originalname);
  // Queue FFmpeg processing (worker reads fileUrl || filePath).
  addFFmpegJob({
    trackId,
    fileUrl: durableUrl,
    filePath: req.file.path,
    outputDir: `uploads/streams/${trackId}`,
    isVideo
  }).catch(err => console.error('Failed to queue FFmpeg job:', err));

  res.json({ 
    id: trackId, 
    isrc, 
    url: relativePath,
    message: 'Track uploaded and submitted for distribution.' 
  });
});

router.post('/', authenticateToken, uploadSong, async (req: AuthRequest, res) => {
  if (!req.file) throw new AppError((req as any).uploadProblem || 'File is required', 400);
  let details: unknown;
  try { details = JSON.parse(req.body.data || '{}'); } catch { throw new AppError('The song details could not be read.', 400); }
  const parsed = trackSchema.safeParse(details);
  if (!parsed.success) throw new AppError('Give your song a title, a genre and a price of 0 or more.', 400);
  const validated = parsed.data;

  // V12 Sonic-Gate: Automated Moderation
  try {
    await validateSignalQuality(validated.title, req.user?.name || '', req.file.path);
  } catch (err: any) {
    if (err instanceof UploadRefused) throw new AppError(err.message, 400);
    throw err;
  }

  const isrc = validated.isrc || generateIsrc();
  
  // Store the relative path for serving
  const relativePath = publicPath(req.file.path);
  

  // The release gate — the ONE place a track becomes public. Publication to
  // this feed is a release under §13.3(1); before this existed, three call
  // sites each decided `live` on their own and the moderation queue could
  // never receive anything.
  // AuthRequest.user does not DECLARE isVerified, though the token carries it
  // at runtime — which is why the INSERT below is already one of this file's
  // sixteen TS2339s. Read it through an explicit narrow type so the gate adds
  // no new type errors to a file that has plenty.
  const actor = req.user as (NonNullable<typeof req.user> & { isVerified?: boolean }) | undefined;
  const decision = decidePublication(
    { actorVerified: Boolean(actor?.isVerified), actorId: actor?.id ?? null },
    readPolicy(),
  );
  if (decision.status === null) {
    throw new AppError(`${decision.reason} ${decision.humanPath}`, 451);
  }

  const result = await run(
    'INSERT INTO tracks (owner_user_id, primary_artist_id, display_artist_name, user_id, artist, title, genre, price, is_video, status, file_url, stream_url, isrc, moderation_status, album, mood, description, lyrics) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user?.id, req.user?.id, validated.displayArtistName || req.user?.name, req.user?.id, req.user?.name, validated.title, validated.genre, validated.price, validated.isVideo ? 1 : 0, decision.status ?? 'pending', relativePath, relativePath, isrc, req.user?.isVerified ? 'verified_creator' : 'pending', validated.album || null, validated.mood || null, validated.description || null, validated.lyrics || null]
  );

  const trackId = result.lastID;
  
  // Notify admins
  await notifyAdmins('new_track', `New track submission: "${validated.title}" by ${req.user?.name}`);

  // Notify followers, once it is really out.
  if (decision.published) try {
    const artist = await get<any>('SELECT id, name FROM artists WHERE user_id = ?', [req.user?.id]);
    if (artist) {
      const followersList = await all<{ userId?: string; user_id?: string }>('SELECT user_id FROM followers WHERE artist_id = ?', [artist.id]);
      const artistName = artist.name || req.user?.name || 'An artist';
      for (const follower of followersList) {
        const fId = follower.userId || follower.user_id;
        if (fId) {
          await notify(fId, 'new_content', `New track "${validated.title}" has been released by ${artistName}!`);
        }
      }
    }
  } catch (err) {
    console.error('Failed to notify followers for new track:', err);
  }

  // Persist the ORIGINAL to durable storage (R2) and transcode from it, so a
  // redeploy or a retried/failed transcode never loses the source audio.
  const durableUrl = await persistOriginal(trackId, req.file.path, req.file.originalname);
  // Queue FFmpeg processing (worker reads fileUrl || filePath; updates stream_url to HLS later).
  addFFmpegJob({
    trackId,
    fileUrl: durableUrl,
    filePath: req.file.path,
    outputDir: `uploads/streams/${trackId}`,
    isVideo: validated.isVideo
  }).catch(err => console.error('Failed to queue FFmpeg job:', err));

  res.json({ id: trackId, isrc, message: decision.published ? 'Your song is up. We are preparing it for streaming, which takes a minute or two.' : 'Your song is uploaded and waiting for review.' });
});

router.post('/:id/master', authenticateToken, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { settings, profile } = req.body;
  
  const track = await get<Track>('SELECT * FROM tracks WHERE id = ?', [id]);
  if (!track) throw new AppError('Track not found', 404);
  if (![track.userId, (track as any).ownerUserId].includes(req.user!.id)) throw new AppError('Only the owner of a track can master it.', 403);
  
  const masteredPath = `uploads/mastered/${id}_mastered.mp3`;
  
  await addMasteringJob({
    trackId: id,
    inputPath: track.fileUrl,
    outputPath: masteredPath,
    settings,
    profile
  });
  
  await run("UPDATE tracks SET status = 'mastering' WHERE id = ? AND status = 'live'", [id]); // a song in review stays in review
  
  res.json({ message: 'Mastering job queued' });
});

export default router;
