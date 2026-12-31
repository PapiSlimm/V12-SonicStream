/**
 * The one way files come in. Each route says what it takes; everything else is refused before it is kept.
 * HTML and SVG are never accepted: both can carry script, and uploads are served from this site's own address.
 */
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import multer from 'multer';
import type { RequestHandler } from 'express';
import { getWritablePath } from '../utils/storage.js';

const KINDS = {
  audio: ['.wav', '.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aif', '.aiff'],
  video: ['.mp4', '.mov', '.webm', '.mkv', '.m4v'],
  image: ['.jpg', '.jpeg', '.png', '.webp', '.gif'],
  archive: ['.zip'],
} as const;
export type UploadKind = keyof typeof KINDS;
export const MAX_MB: Record<UploadKind, number> = { audio: 200, video: 500, image: 10, archive: 500 };

export function kindOf(name: string, mime: string): UploadKind | null {
  const ext = path.extname(name).toLowerCase();
  const kind = (Object.keys(KINDS) as UploadKind[]).find(k => (KINDS[k] as readonly string[]).includes(ext));
  // Browsers sometimes send no useful type for FLAC or AIFF, so an unknown type passes on its extension.
  return kind && (mime === 'application/octet-stream' || mime.startsWith(`${kind}/`) || (kind === 'audio' && mime.startsWith('video/')) || (kind === 'archive' && /^application\/(x-)?zip/.test(mime))) ? kind : null;
}

/** `/uploads/...` for a file we stored, wherever this server keeps its files. */
export const publicPath = (filePath: string) =>
  '/uploads/' + path.relative(getWritablePath('uploads'), path.resolve(filePath)).split(path.sep).join('/');

export function acceptUpload(field: string, folder: string, kinds: UploadKind[]): RequestHandler {
  const dir = getWritablePath(path.join('uploads', folder));
  const single = multer({
    limits: { fileSize: Math.max(...kinds.map(k => MAX_MB[k])) * 1024 * 1024, files: 1 },
    storage: multer.diskStorage({
      destination: (_q, _f, cb) => fs.mkdir(dir, { recursive: true }, e => cb(e, dir)),
      filename: (_q, f, cb) => cb(null, crypto.randomUUID() + path.extname(f.originalname).toLowerCase()),
    }),
    fileFilter: (_q, f, cb) => { const k = kindOf(f.originalname, f.mimetype); cb(null, !!k && kinds.includes(k)); },
  }).single(field);
  const wanted = kinds.join(' or ');
  return (req, res, next) => single(req, res, (err: any) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `That file is too big. The limit is ${Math.max(...kinds.map(k => MAX_MB[k]))} MB.` });
    if (err) return next(err);
    const file = (req as any).file;
    if (file) {
      const kind = kindOf(file.originalname, file.mimetype)!;
      if (file.size > MAX_MB[kind] * 1024 * 1024) { fs.unlink(file.path, () => {}); return res.status(413).json({ error: `That ${kind} file is too big. The limit is ${MAX_MB[kind]} MB.` }); }
    } else if (/multipart/.test(req.headers['content-type'] || '')) {
      (req as any).uploadProblem = `Choose a file we can use: ${wanted} (${kinds.flatMap(k => KINDS[k]).join(', ')}).`;
    }
    next();
  });
}
