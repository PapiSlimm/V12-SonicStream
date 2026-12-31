/**
 * Makes a finished video in the member's own browser from their pictures, clips and song. Nothing is uploaded and
 * there is no per-video charge. It records in real time, so a 15-second video takes 15 seconds.
 */
export interface Scene { text: string; media?: File | null }
export interface VideoJob {
  canvas: HTMLCanvasElement;
  scenes: Scene[];
  seconds: number;
  song?: File | null;
  onProgress?: (share: number) => void;
  signal?: AbortSignal;
}
type Picture = { source: CanvasImageSource; width: number; height: number; play?: () => Promise<void>; stop: () => void };

const TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
export const videoType = () => (typeof MediaRecorder === 'undefined' ? '' : TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '');

async function open(file: File): Promise<Picture> {
  if (file.type.startsWith('image/')) {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, stop: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.loop = true; v.playsInline = true; v.src = url;
  await new Promise<void>((ok, no) => { v.onloadeddata = () => ok(); v.onerror = () => no(new Error(`"${file.name}" cannot be played in this browser.`)); });
  return { source: v, width: v.videoWidth, height: v.videoHeight, play: () => v.play(), stop: () => { v.pause(); URL.revokeObjectURL(url); } };
}

/** Breaks words into lines that fit. */
export function wrap(text: string, max: number, width: (s: string) => number): string[] {
  const lines: string[] = [];
  let now = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = now ? `${now} ${word}` : word;
    if (now && width(next) > max) { lines.push(now); now = word; } else now = next;
  }
  if (now) lines.push(now);
  return lines;
}

const BACKDROPS = [['#7f1d1d', '#0a0a0a'], ['#312e81', '#0a0a0a'], ['#064e3b', '#0a0a0a'], ['#78350f', '#0a0a0a']];

function draw(ctx: CanvasRenderingContext2D, scene: Scene, pic: Picture | null, index: number, t: number) {
  const { width: W, height: H } = ctx.canvas;
  ctx.globalAlpha = 1;
  if (pic) {
    const scale = Math.max(W / pic.width, H / pic.height) * (1 + 0.08 * (index % 2 ? 1 - t : t)); // a slow push in, then out
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(pic.source, (W - pic.width * scale) / 2, (H - pic.height * scale) / 2, pic.width * scale, pic.height * scale);
  } else {
    const [a, b] = BACKDROPS[index % BACKDROPS.length];
    const g = ctx.createRadialGradient(W * (0.3 + 0.4 * t), H * 0.35, 0, W / 2, H / 2, H * 0.75);
    g.addColorStop(0, a); g.addColorStop(1, b);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  const shade = ctx.createLinearGradient(0, H * 0.45, 0, H);
  shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,.8)');
  ctx.fillStyle = shade; ctx.fillRect(0, 0, W, H);

  const size = Math.round(W * 0.095), enter = Math.min(1, t * 5);
  ctx.font = `900 ${size}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  const lines = wrap(scene.text, W * 0.84, (s) => ctx.measureText(s).width);
  const top = (pic ? H * 0.82 : H * 0.54) - (lines.length - 1) * size * 1.12;
  ctx.globalAlpha = enter;
  ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = size * 0.25; ctx.fillStyle = '#fff';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, top + i * size * 1.12 + (1 - enter) * size * 0.5));
  ctx.shadowBlur = 0; ctx.globalAlpha = 1;
}

export async function makeVideo({ canvas, scenes, seconds, song, onProgress, signal }: VideoJob): Promise<Blob> {
  const mimeType = videoType();
  if (!mimeType) throw new Error('This browser cannot make videos. Chrome, Edge or a recent Safari can.');
  const ctx = canvas.getContext('2d')!;
  const pics: (Picture | null)[] = [];
  let audio: AudioContext | null = null;
  try {
    for (const s of scenes) pics.push(s.media ? await open(s.media) : null);
    const stream = canvas.captureStream(30);
    let player: AudioBufferSourceNode | null = null;
    if (song) {
      audio = new AudioContext();
      const buffer = await audio.decodeAudioData(await song.arrayBuffer()).catch(() => { throw new Error(`"${song.name}" is not a sound file this browser can read.`); });
      await audio.resume();
      const out = audio.createMediaStreamDestination(), gain = audio.createGain();
      player = audio.createBufferSource(); player.buffer = buffer; player.loop = buffer.duration < seconds;
      player.connect(gain).connect(out);
      gain.gain.setValueAtTime(1, audio.currentTime + seconds - 1); gain.gain.linearRampToValueAtTime(0, audio.currentTime + seconds);
      stream.addTrack(out.stream.getAudioTracks()[0]);
    }
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const done = new Promise<void>((ok, no) => { recorder.onstop = () => ok(); recorder.onerror = () => no(new Error('The recording stopped unexpectedly.')); });

    draw(ctx, scenes[0], pics[0], 0, 0);
    for (const p of pics) await p?.play?.();
    recorder.start(1000); player?.start();
    const began = performance.now(), each = seconds / scenes.length;
    await new Promise<void>((ok, no) => {
      // A timer, not animation frames: those stop completely when the tab is hidden.
      const timer = setInterval(() => {
        if (signal?.aborted) { clearInterval(timer); no(new Error('Stopped.')); return; }
        const at = (performance.now() - began) / 1000;
        if (at >= seconds) { clearInterval(timer); ok(); return; }
        const i = Math.min(scenes.length - 1, Math.floor(at / each));
        draw(ctx, scenes[i], pics[i], i, (at - i * each) / each);
        onProgress?.(at / seconds);
      }, 1000 / 30);
    }).finally(() => { if (recorder.state !== 'inactive') recorder.stop(); });
    await done;
    return new Blob(parts, { type: mimeType.split(';')[0] });
  } finally {
    pics.forEach((p) => p?.stop());
    void audio?.close();
  }
}
