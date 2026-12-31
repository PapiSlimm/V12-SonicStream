import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { useTrack } from '../../context/TrackContext';
import { api } from '../../api';
import toast from 'react-hot-toast';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** The one place sound comes out of: every Play button on the site only sets the current track. */
export const PlayerBar = () => {
  const { currentTrack: track, isPlaying, isPreviewMode, setIsPlaying, nextTrack, previousTrack, clearQueue } = useTrack();
  const audio = useRef<HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const id = track?.id;
  const t = track as any;
  const source: string | undefined = t && ((isPreviewMode && t.previewUrl) || t.hlsUrl || t.streamUrl || t.fileUrl || `/api/tracks/${id}/stream`);
  const backup: string | undefined = t?.fileUrl;

  useEffect(() => {
    const el = audio.current;
    if (!el || !source) return;
    setTime(0); setLength(0);
    let hls: Hls | undefined; let usedBackup = false;
    const fail = () => {
      if (!usedBackup && backup && backup !== source) {
        usedBackup = true; hls?.destroy(); hls = undefined;
        el.src = backup; el.play().catch(() => {});
        return;
      }
      setIsPlaying(false);
      toast.error('This song could not be played.');
    };
    // Safari plays .m3u8 itself; everyone else needs hls.js.
    if (/\.m3u8($|\?)/.test(source) && Hls.isSupported()) {
      hls = new Hls();
      hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) fail(); });
      hls.loadSource(source); hls.attachMedia(el);
    } else el.src = source;
    el.addEventListener('error', fail);
    return () => { el.removeEventListener('error', fail); hls?.destroy(); el.pause(); el.removeAttribute('src'); };
  }, [id, source, backup, setIsPlaying]);

  useEffect(() => {
    const el = audio.current;
    if (!el || !source) return;
    // A browser that blocks the sound rejects play(): show it as paused so one more tap starts it.
    if (isPlaying) el.play().catch(e => { if (e?.name === 'NotAllowedError') setIsPlaying(false); });
    else el.pause();
  }, [isPlaying, source, id, setIsPlaying]);

  useEffect(() => { if (id && isPlaying) void api.tracks.incrementPlays(id); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!track) return null;
  const button = 'p-2 text-zinc-300 hover:text-white';
  return (
    <>
      <div className="h-20" aria-hidden="true" />
      <div role="region" aria-label="Music player" className="fixed inset-x-0 bottom-0 z-50 border-t border-white/10 bg-zinc-950/95 backdrop-blur-xl">
        <audio ref={audio} onTimeUpdate={e => setTime(e.currentTarget.currentTime)}
          onDurationChange={e => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
          onEnded={() => { setIsPlaying(false); nextTrack(); }} />
        <input type="range" aria-label="Position in song" min={0} max={length || 1} step="0.1" value={Math.min(time, length || 1)}
          onChange={e => { if (audio.current) audio.current.currentTime = Number(e.target.value); }}
          className="absolute inset-x-0 -top-1 h-2 w-full cursor-pointer accent-emerald-500" />
        <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-white">{track.title}</p>
            <p className="truncate text-xs text-zinc-400">{track.displayArtistName}</p>
          </div>
          <span className="hidden text-xs tabular-nums text-zinc-400 sm:block">{clock(time)} / {clock(length)}</span>
          <button type="button" aria-label="Previous song" className={button} onClick={previousTrack}><SkipBack size={18} /></button>
          <button type="button" aria-label={isPlaying ? 'Pause song' : 'Resume song'} className="rounded-full bg-white p-3 text-black"
            onClick={() => setIsPlaying(!isPlaying)}>{isPlaying ? <Pause size={18} /> : <Play size={18} />}</button>
          <button type="button" aria-label="Next song" className={button} onClick={nextTrack}><SkipForward size={18} /></button>
          <button type="button" aria-label="Close player" className={button} onClick={clearQueue}><X size={18} /></button>
        </div>
      </div>
    </>
  );
};
