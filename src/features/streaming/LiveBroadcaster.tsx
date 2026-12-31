import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Mic, MicOff, Radio, Square, Users, Video, VideoOff } from 'lucide-react';
import { io as socketIO, Socket } from 'socket.io-client';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { ShareButtons } from '../../components/social/ShareButtons';
import { PageHeader, Panel } from '../../shared/ui/Page';

/** Broadcasts this browser's camera to everyone on /live/<user id>, peer to peer. The room name matches LiveViewer. */
export const LiveBroadcaster = () => {
  const { user, token } = useAuth();
  const video = useRef<HTMLVideoElement>(null);
  const media = useRef<MediaStream | null>(null);
  const socket = useRef<Socket | null>(null);
  const peers = useRef(new Map<string, RTCPeerConnection>());
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState('');
  const [live, setLive] = useState(false);
  const [viewers, setViewers] = useState(0);
  const [mic, setMic] = useState(true);
  const [camera, setCamera] = useState(true);
  const room = `live-${user?.id}`;
  const link = `${window.location.origin}/live/${user?.id}`;

  const count = () => setViewers([...peers.current.values()].filter(p => p.connectionState === 'connected').length);

  const openCamera = useCallback(async () => {
    setProblem('');
    try {
      media.current = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
      if (video.current) video.current.srcObject = media.current;
      setReady(true);
    } catch { setProblem('We could not reach your camera and microphone. Allow them in your browser, then try again.'); }
  }, []);

  const stop = useCallback(() => {
    socket.current?.emit('webrtc-disconnect-stream', { roomId: room });
    socket.current?.disconnect();
    socket.current = null;
    peers.current.forEach(p => p.close());
    peers.current.clear();
    setViewers(0);
    setLive(false);
  }, [room]);

  useEffect(() => { void openCamera(); }, [openCamera]);
  useEffect(() => () => { stop(); media.current?.getTracks().forEach(t => t.stop()); }, [stop]);

  const start = () => {
    const s = socketIO(window.location.origin, token ? { auth: { token } } : {});
    socket.current = s;
    s.on('connect', () => { s.emit('join-room', room); setLive(true); });
    s.on('connect_error', () => { if (!s.active) { toast.error('The broadcast could not start. Please try again.'); stop(); } });
    s.on('webrtc-new-viewer', async ({ viewerSocketId }) => {
      if (!media.current) return;
      const known = peers.current.get(viewerSocketId);
      if (known && ['connecting', 'connected'].includes(known.connectionState)) return; // viewers repeat their hello until video arrives
      known?.close();
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      peers.current.set(viewerSocketId, pc);
      media.current.getTracks().forEach(t => pc.addTrack(t, media.current!));
      pc.onicecandidate = e => e.candidate && s.emit('webrtc-candidate', { targetSocketId: viewerSocketId, candidate: e.candidate });
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed', 'disconnected'].includes(pc.connectionState) && peers.current.get(viewerSocketId) === pc) peers.current.delete(viewerSocketId);
        count();
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      s.emit('webrtc-offer', { targetSocketId: viewerSocketId, offer });
    });
    s.on('webrtc-answer', ({ senderSocketId, answer }) => {
      peers.current.get(senderSocketId)?.setRemoteDescription(new RTCSessionDescription(answer)).catch(e => console.error('[live] answer refused', e));
    });
    s.on('webrtc-candidate', ({ senderSocketId, candidate }) => {
      peers.current.get(senderSocketId)?.addIceCandidate(new RTCIceCandidate(candidate)).catch(e => console.error('[live] candidate refused', e));
    });
  };

  const flip = (kind: 'audio' | 'video', on: boolean) => {
    media.current?.getTracks().filter(t => t.kind === kind).forEach(t => { t.enabled = on; });
    (kind === 'audio' ? setMic : setCamera)(on);
  };
  const round = 'w-12 h-12 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors';

  return (
    <div className="space-y-8 py-6">
      <PageHeader eyebrow="Live" title="Go live">Broadcast from your camera. Anyone with your link can watch in their browser, no account needed.</PageHeader>
      <div className="grid lg:grid-cols-3 gap-6 items-start">
        <div className="lg:col-span-2 space-y-4">
          <div className="relative aspect-video rounded-3xl overflow-hidden bg-black border border-white/5">
            <video ref={video} autoPlay muted playsInline className="w-full h-full object-cover" />
            {!ready && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
                <Video size={36} className="text-zinc-600" />
                <p className="text-zinc-400 max-w-sm">{problem || 'Waiting for your camera…'}</p>
                {problem && <button onClick={openCamera} className="px-5 py-3 rounded-2xl bg-white text-black font-bold">Try again</button>}
              </div>
            )}
            {live && <span className="absolute top-4 left-4 px-3 py-1 rounded-full bg-red-600 text-white text-xs font-bold">LIVE</span>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={live ? stop : start} disabled={!ready} className={`inline-flex items-center gap-2 px-6 py-3 rounded-2xl font-bold disabled:opacity-40 ${live ? 'bg-red-600 text-white' : 'bg-white text-black'}`}>
              {live ? <><Square size={18} /> End broadcast</> : <><Radio size={18} /> Go live</>}
            </button>
            <button onClick={() => flip('audio', !mic)} aria-label={mic ? 'Mute microphone' : 'Unmute microphone'} className={round}>{mic ? <Mic size={18} /> : <MicOff size={18} />}</button>
            <button onClick={() => flip('video', !camera)} aria-label={camera ? 'Turn camera off' : 'Turn camera on'} className={round}>{camera ? <Video size={18} /> : <VideoOff size={18} />}</button>
          </div>
        </div>
        <Panel title="Your audience">
          <p className="flex items-center gap-3 text-4xl font-black text-white tabular-nums"><Users size={26} className="text-emerald-400" /> {viewers}</p>
          <p className="text-sm text-zinc-400">{live ? 'watching right now' : 'Viewers appear here once you go live.'}</p>
          <div className="space-y-3">
            <p className="text-sm text-zinc-400 break-all">{link}</p>
            <button onClick={() => navigator.clipboard.writeText(link).then(() => toast.success('Link copied.'))} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 text-white text-sm font-bold"><Copy size={16} /> Copy link</button>
            <ShareButtons url={link} title="Watch me live on SonicStream" />
          </div>
        </Panel>
      </div>
    </div>
  );
};
