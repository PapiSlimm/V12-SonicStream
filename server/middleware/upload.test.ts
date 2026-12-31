import { describe, expect, it } from 'vitest';
import path from 'path';
import { kindOf, publicPath } from './upload.js';
import { getWritablePath } from '../utils/storage.js';

describe('uploads', () => {
  it('takes songs, video and pictures', () => {
    expect(kindOf('My Song.WAV', 'audio/wav')).toBe('audio');
    expect(kindOf('voice.m4a', 'video/mp4')).toBe('audio');
    expect(kindOf('song.flac', 'application/octet-stream')).toBe('audio');
    expect(kindOf('clip.mov', 'video/quicktime')).toBe('video');
    expect(kindOf('me.jpg', 'image/jpeg')).toBe('image');
  });
  it('refuses anything that could run as a page, whatever it calls itself', () => {
    for (const [n, m] of [['x.html', 'text/html'], ['x.svg', 'image/svg+xml'], ['x.html', 'image/png'], ['x.png', 'text/html'], ['noextension', 'audio/mpeg'], ['x.exe', 'application/octet-stream']])
      expect(kindOf(n, m)).toBeNull();
  });
  it('gives a web address, not a server path', () => {
    expect(publicPath(path.join(getWritablePath('uploads/temp'), 'a.wav'))).toBe('/uploads/temp/a.wav');
  });
});
