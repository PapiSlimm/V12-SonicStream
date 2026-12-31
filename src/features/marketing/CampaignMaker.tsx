import { useEffect, useRef, useState } from 'react';
import { Copy, Download, Film, Music, Sparkles, Square } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiFetch, json } from '../../api/apiFetch';
import { PageHeader, Panel } from '../../shared/ui/Page';
import { makeVideo, videoType } from './makeVideo';

interface Plan {
  scenes: { text: string; picture: string }[];
  posts: { instagram: string; tiktok: string; facebook: string };
  email: { subject: string; body: string };
  schedule: { day: string; action: string }[];
}
const field = 'w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50';
const MOODS = ['High energy', 'Smooth and warm', 'Dark and mysterious', 'Classy', 'Fun', 'Inspiring'];

const CopyBox = ({ title, text }: { title: string; text: string }) => (
  <div className="rounded-2xl bg-black/30 border border-white/5 p-4 space-y-2">
    <div className="flex items-center justify-between">
      <h3 className="font-bold text-white">{title}</h3>
      <button onClick={() => navigator.clipboard.writeText(text).then(() => toast.success('Copied.'))} className="inline-flex items-center gap-1 text-sm text-emerald-400 hover:underline"><Copy size={14} /> Copy</button>
    </div>
    <p className="text-sm text-zinc-300 whitespace-pre-wrap">{text}</p>
  </div>
);

export const CampaignMaker = () => {
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [link, setLink] = useState('');
  const [tone, setTone] = useState(MOODS[0]);
  const [seconds, setSeconds] = useState<15 | 30>(15);
  const [planning, setPlanning] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [media, setMedia] = useState<(File | null)[]>([]);
  const [song, setSong] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [video, setVideo] = useState<{ url: string; name: string } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => () => { if (video) URL.revokeObjectURL(video.url); }, [video]);

  const start = async () => {
    if (!name.trim() || !about.trim()) { toast.error('Tell us the name and what it is about first.'); return; }
    setPlanning(true);
    try {
      const made = await apiFetch<Plan>('/api/marketing/campaign', { method: 'POST', ...json({ name, about, tone, seconds, link }) });
      setPlan(made); setMedia(made.scenes.map(() => null)); setVideo(null);
    } catch (e: any) { toast.error(e?.message || 'The campaign could not be written. Please try again.'); }
    finally { setPlanning(false); }
  };

  const record = async () => {
    if (!plan || !canvas.current) return;
    stop.current = new AbortController();
    setVideo(null); setProgress(0);
    try {
      const blob = await makeVideo({ canvas: canvas.current, seconds, song, signal: stop.current.signal, onProgress: setProgress, scenes: plan.scenes.map((s, i) => ({ text: s.text, media: media[i] })) });
      setVideo({ url: URL.createObjectURL(blob), name: `${name.replace(/[^\w -]/g, '').trim() || 'campaign'}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}` });
      toast.success('Your video is ready.');
    } catch (e: any) { if (e?.message !== 'Stopped.') toast.error(e?.message || 'The video could not be made.'); }
    finally { setProgress(null); }
  };
  const setText = (i: number, text: string) => setPlan((p) => p && { ...p, scenes: p.scenes.map((s, n) => (n === i ? { ...s, text } : s)) });
  const busy = progress !== null;

  return (
    <div className="space-y-8 py-6">
      <PageHeader eyebrow="Promote" title="Make a campaign">Say what you are promoting. The agent plans the video and writes your posts, then you add your pictures and make the video right here.</PageHeader>

      <Panel title="1. What are you promoting?">
        <div className="grid md:grid-cols-2 gap-5">
          <label className="space-y-2 text-sm text-zinc-300">Name<input className={field} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="My new single" /></label>
          <label className="space-y-2 text-sm text-zinc-300">Link people should visit (if you have one)<input className={field} value={link} onChange={(e) => setLink(e.target.value)} maxLength={300} placeholder="https://" /></label>
          <label className="space-y-2 text-sm text-zinc-300 md:col-span-2">What is it about?<textarea className={field} rows={4} value={about} onChange={(e) => setAbout(e.target.value)} maxLength={1500} placeholder="What it is, who it is for and how it should make people feel" /></label>
          <label className="space-y-2 text-sm text-zinc-300">Mood<select className={field} value={tone} onChange={(e) => setTone(e.target.value)}>{MOODS.map((m) => <option key={m}>{m}</option>)}</select></label>
          <label className="space-y-2 text-sm text-zinc-300">Video length<select className={field} value={seconds} onChange={(e) => setSeconds(Number(e.target.value) as 15 | 30)}><option value={15}>15 seconds</option><option value={30}>30 seconds</option></select></label>
        </div>
        <button onClick={() => void start()} disabled={planning || busy} className="inline-flex items-center gap-2 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-6 py-3 font-bold text-white"><Sparkles size={18} /> {planning ? 'Planning your campaign…' : plan ? 'Plan it again' : 'Start my campaign'}</button>
      </Panel>

      {plan && <>
        <Panel title="2. Make the video">
          <div className="grid lg:grid-cols-[1fr_280px] gap-8 items-start">
            <div className="space-y-4">
              {plan.scenes.map((s, i) => (
                <div key={i} className="rounded-2xl bg-black/30 border border-white/5 p-4 space-y-3">
                  <label className="block space-y-1 text-sm text-zinc-400">Scene {i + 1} words<input className={field} value={s.text} maxLength={90} disabled={busy} onChange={(e) => setText(i, e.target.value)} /></label>
                  <p className="text-sm text-zinc-400">Good picture or clip here: {s.picture}</p>
                  <input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime" aria-label={`Picture or clip for scene ${i + 1}`} disabled={busy}
                    onChange={(e) => { const f = e.target.files?.[0] ?? null; setMedia((m) => m.map((x, n) => (n === i ? f : x))); }}
                    className="block w-full text-sm text-zinc-300 file:mr-3 file:rounded-full file:border-0 file:bg-white/10 file:px-4 file:py-2 file:text-white" />
                </div>
              ))}
              <label className="block rounded-2xl bg-black/30 border border-white/5 p-4 space-y-2 text-sm text-zinc-300">
                <span className="flex items-center gap-2"><Music size={16} /> Your song or beat (use music you own)</span>
                <input type="file" accept="audio/*" disabled={busy} onChange={(e) => setSong(e.target.files?.[0] ?? null)} className="block w-full file:mr-3 file:rounded-full file:border-0 file:bg-white/10 file:px-4 file:py-2 file:text-white" />
              </label>
            </div>
            <div className="space-y-4 lg:sticky lg:top-24">
              <canvas ref={canvas} width={720} height={1280} className={`w-full rounded-2xl bg-black ${video ? 'hidden' : ''}`} aria-label="Video preview" />
              {video && <video src={video.url} controls playsInline className="w-full rounded-2xl bg-black" />}
              {!videoType() ? <p className="text-amber-300 text-sm">This browser cannot make videos. Open this page in Chrome or Edge.</p>
                : busy ? <>
                  <div className="h-2 rounded-full bg-white/10 overflow-hidden" role="progressbar" aria-valuenow={Math.round((progress ?? 0) * 100)} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-emerald-500" style={{ width: `${(progress ?? 0) * 100}%` }} /></div>
                  <p className="text-sm text-zinc-400">Making your video. Keep this page open.</p>
                  <button onClick={() => stop.current?.abort()} className="w-full inline-flex justify-center items-center gap-2 rounded-2xl bg-white/10 px-5 py-3 font-bold text-white"><Square size={16} /> Stop</button>
                </> : <button onClick={() => void record()} className="w-full inline-flex justify-center items-center gap-2 rounded-2xl bg-emerald-600 hover:bg-emerald-500 px-5 py-3 font-bold text-white"><Film size={18} /> {video ? 'Make it again' : 'Make my video'}</button>}
              {video && <a href={video.url} download={video.name} className="w-full inline-flex justify-center items-center gap-2 rounded-2xl bg-white px-5 py-3 font-bold text-black"><Download size={18} /> Download video</a>}
              <p className="text-xs text-zinc-500">A scene without a picture gets a colored background.</p>
            </div>
          </div>
        </Panel>

        <Panel title="3. Post it">
          <div className="grid md:grid-cols-2 gap-4">
            <CopyBox title="Instagram" text={plan.posts.instagram} />
            <CopyBox title="TikTok" text={plan.posts.tiktok} />
            <CopyBox title="Facebook" text={plan.posts.facebook} />
            <CopyBox title="Email" text={`${plan.email.subject}\n\n${plan.email.body}`} />
          </div>
          <ol className="space-y-2">{plan.schedule.map((s, i) => <li key={i} className="text-zinc-300"><b className="text-white">{s.day}:</b> {s.action}</li>)}</ol>
        </Panel>
      </>}
    </div>
  );
};
