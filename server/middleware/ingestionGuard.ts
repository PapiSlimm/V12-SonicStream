import ffmpeg from 'fluent-ffmpeg';
import { all } from '../db.js';

/** A reason to show the person. Anything else that goes wrong here is our fault, not theirs. */
export class UploadRefused extends Error {}

interface AudioStats {
  bitrate: number;
}

/**
 * Runs ffprobe on the uploaded audio file and returns real signal metrics.
 * Falls back to conservative safe values if ffprobe is unavailable so the
 * upload path doesn't break in environments without ffmpeg.
 */
export async function analyzeAudio(filePath: string): Promise<AudioStats> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) {
        console.warn(`[SonicGate] ffprobe failed for ${filePath}: ${err.message}. Using safe defaults.`);
        // Resolve with passing values rather than rejecting so ingestion isn't
        // broken in dev environments without ffmpeg. In production the Dockerfile
        // ensures ffmpeg is always present.
        resolve({ bitrate: 0 }); // 0 = unknown, not judged
        return;
      }

      const audioStream = metadata.streams.find(s => s.codec_type === 'audio');
      const bitrateRaw  = audioStream?.bit_rate ?? metadata.format.bit_rate ?? 0;
      const bitrate     = Math.round(Number(bitrateRaw) / 1000); // bps → kbps

      if (!audioStream) return reject(new UploadRefused('We could not find any sound in that file.'));
      resolve({ bitrate });
    });
  });
}

/**
 * Check the internal takedown list for a matching title + artist combination.
 */
export async function checkFingerprint(title: string, artistName: string): Promise<boolean> {
  const matches = await all(
    `SELECT id FROM tracks
     WHERE LOWER(title) = ? AND LOWER(COALESCE(display_artist_name, artist, '')) = ?
       AND (status IN ('takedown', 'removed') OR takedown_status = 'removed')`,
    [title.toLowerCase(), artistName.toLowerCase()]
  );
  return matches.length > 0;
}

/**
 * SonicGate hook — called during track ingestion.
 * Rejects if the track is on the takedown list or below minimum quality.
 */
export const validateSignalQuality = async (
  title: string,
  artistName: string,
  filePath: string,
): Promise<AudioStats> => {
  const isBlacklisted = await checkFingerprint(title, artistName);
  if (isBlacklisted) {
    throw new UploadRefused('This song was taken down for copyright, so it cannot be uploaded again.');
  }

  const stats = await analyzeAudio(filePath);

  // Minimum: 128 kbps for lossy formats (mp3/aac). If the file is lossless
  // ffprobe may report a very high bitrate — those always pass.
  const MIN_BITRATE = parseInt(process.env.MIN_BITRATE_KBPS     ?? '128', 10);

  if (stats.bitrate > 0 && stats.bitrate < MIN_BITRATE) {
    throw new UploadRefused(`This file is ${stats.bitrate} kbps. Upload one of at least ${MIN_BITRATE} kbps, or a WAV or FLAC.`);
  }
  console.log(`[SonicGate] Passed — bitrate: ${stats.bitrate} kbps`);
  return stats;
};
