import { useEffect, useRef, useState, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { io as socketIO, Socket } from 'socket.io-client';
import { Radio, Play, ArrowRight, Volume2, VolumeX, Maximize, Loader2 } from 'lucide-react';
import { ShareButtons } from '../../components/social/ShareButtons';
import { useAuth } from '../../context/AuthContext';

/**
 * Public live-broadcast viewer (route: /live/:id).
 *
 * Connects to the SonicStream socket.io signaling server as a WebRTC viewer and
 * plays the broadcaster's live feed peer-to-peer. The room is `live-<id>`, which
 * matches the room LiveBroadcaster joins (keyed on the creator's user id), so a
 * shared /live/:id link resolves to the real stream.
 *
 * Intentionally PUBLIC: anonymous guests are allowed to connect (the server
 * grants token-less sockets a guest identity) so anyone with the link can watch
 * without logging in.
 */

type ViewerStatus = 'connecting' | 'waiting' | 'live';

export const LiveViewer = () => {
  const { id } = useParams<{ id: string }>();
  const { token } = useAuth();
  const handle = id || 'studio-b';
  const roomId = `live-${handle}`;

  const shareUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}/live/${handle}`;
  const shareTitle = '🔴 LIVE now on SonicStream — come watch the broadcast!';

  const videoRef = useRef<HTMLVideoElement>(null);
  const socketRef = useRef<Socket | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const announceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [status, setStatus] = useState<ViewerStatus>('connecting');
  const [muted, setMuted] = useState(true);

  const teardownPeers = useCallback(() => {
    pcsRef.current.forEach(pc => { try { pc.close(); } catch { /* already closed */ } });
    pcsRef.current.clear();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const socket = socketIO(window.location.origin, token ? { auth: { token } } : {});
    socketRef.current = socket;

    const announce = () => socket.emit('webrtc-join-as-viewer', { roomId });

    socket.on('connect', () => {
      if (cancelled) return;
      socket.emit('join-room', roomId);
      announce();
      announceTimerRef.current = setInterval(() => {
        const hasLive = Array.from(pcsRef.current.values()).some(pc => pc.connectionState === 'connected');
        if (!hasLive) announce();
      }, 4000);
    });

    socket.on('webrtc-offer', async ({ offer, senderSocketId }) => {
      if (cancelled || !senderSocketId) return;
      try {
        let pc = pcsRef.current.get(senderSocketId);
        if (!pc) {
          pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
          pcsRef.current.set(senderSocketId, pc);

          pc.ontrack = (event) => {
            const [remoteStream] = event.streams;
            if (videoRef.current && remoteStream) {
              videoRef.current.srcObject = remoteStream;
              setStatus('live');
              videoRef.current.play().catch(() => { /* autoplay guarded; muted */ });
            }
          };
          pc.onicecandidate = (event) => {
            if (event.candidate) {
              socket.emit('webrtc-candidate', { targetSocketId: senderSocketId, candidate: event.candidate, roomId });
            }
          };
          pc.onconnectionstatechange = () => {
            const st = pc!.connectionState;
            if (st === 'failed' || st === 'disconnected' || st === 'closed') {
              pcsRef.current.delete(senderSocketId);
              try { pc!.close(); } catch { /* noop */ }
              if (!cancelled && pcsRef.current.size === 0) setStatus('waiting');
            }
          };
        }
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('webrtc-answer', { targetSocketId: senderSocketId, answer, roomId });
      } catch (err) {
        console.error('[WebRTC viewer] Failed to answer broadcaster offer:', err);
      }
    });

    socket.on('webrtc-candidate', async ({ candidate, senderSocketId }) => {
      const pc = pcsRef.current.get(senderSocketId);
      if (pc && candidate) {
        try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); }
        catch (err) { console.error('[WebRTC viewer] addIceCandidate error:', err); }
      }
    });

    socket.on('webrtc-streamer-disconnected', () => {
      if (cancelled) return;
      teardownPeers();
      if (videoRef.current) videoRef.current.srcObject = null;
      setStatus('waiting');
    });

    socket.on('connect_error', () => {
      if (!cancelled) setStatus(s => (s === 'connecting' ? 'waiting' : s));
    });

    const firstWait = setTimeout(() => {
      if (!cancelled) setStatus(s => (s === 'connecting' ? 'waiting' : s));
    }, 3500);

    return () => {
      cancelled = true;
      clearTimeout(firstWait);
      if (announceTimerRef.current) clearInterval(announceTimerRef.current);
      teardownPeers();
      socket.disconnect();
      socketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, token]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (videoRef.current) {
      videoRef.current.muted = next;
      if (!next) videoRef.current.play().catch(() => { /* noop */ });
    }
  };

  const goFullscreen = () => {
    const el = videoRef.current;
    if (el && el.requestFullscreen) el.requestFullscreen().catch(() => { /* noop */ });
  };

  const isLive = status === 'live';

  return (
    <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center px-4 py-16">
      <div className="w-full max-w-3xl">
        <div className="relative rounded-3xl overflow-hidden border border-white/10 bg-gradient-to-br from-zinc-900 to-black aspect-video flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={muted}
            className={`w-full h-full object-contain bg-black transition-opacity duration-500 ${isLive ? 'opacity-100' : 'opacity-0'}`}
          />

          <div className="absolute top-4 left-4 flex items-center gap-2 px-3 py-1 rounded-full"
               style={{ background: isLive ? '#dc2626' : 'rgba(39,39,42,0.9)' }}>
            <span className={`w-2 h-2 rounded-full ${isLive ? 'bg-white animate-pulse' : 'bg-zinc-500'}`} />
            <span className="text-xs font-black uppercase tracking-widest">
              {isLive ? 'Live' : status === 'connecting' ? 'Connecting' : 'Offline'}
            </span>
          </div>

          {!isLive && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center px-6">
                {status === 'connecting'
                  ? <Loader2 size={44} className="mx-auto text-red-500 mb-3 animate-spin" />
                  : <Radio size={48} className="mx-auto text-red-500 mb-3" />}
                <p className="text-sm text-zinc-400">Broadcast by</p>
                <p className="text-2xl font-black tracking-tight">@{handle}</p>
                <p className="mt-3 text-xs text-zinc-500 max-w-xs mx-auto">
                  {status === 'connecting'
                    ? 'Connecting to the live channel…'
                    : 'The broadcaster is offline right now. This page starts playing automatically the moment they go live.'}
                </p>
              </div>
            </div>
          )}

          {isLive && (
            <div className="absolute bottom-4 right-4 flex items-center gap-2">
              <button onClick={toggleMute}
                className="w-10 h-10 flex items-center justify-center rounded-full bg-black/60 hover:bg-black/80 backdrop-blur border border-white/10 transition-colors"
                aria-label={muted ? 'Unmute' : 'Mute'}>
                {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
              <button onClick={goFullscreen}
                className="w-10 h-10 flex items-center justify-center rounded-full bg-black/60 hover:bg-black/80 backdrop-blur border border-white/10 transition-colors"
                aria-label="Fullscreen">
                <Maximize size={18} />
              </button>
            </div>
          )}

          {isLive && muted && (
            <button onClick={toggleMute}
              className="absolute bottom-4 left-4 flex items-center gap-2 px-3 py-1.5 rounded-full bg-white text-black text-xs font-black uppercase tracking-widest hover:bg-zinc-200 transition-colors">
              <VolumeX size={14} /> Tap to unmute
            </button>
          )}
        </div>

        <div className="mt-6 flex flex-col sm:flex-row gap-3">
          <Link to="/live-stream"
            className="flex-1 inline-flex items-center justify-center gap-2 py-3.5 bg-red-600 hover:bg-red-500 text-white font-black uppercase tracking-widest text-sm rounded-2xl transition-colors">
            <Play size={16} /> Open the full studio
          </Link>
          <Link to="/"
            className="inline-flex items-center justify-center gap-2 py-3.5 px-5 bg-zinc-800 hover:bg-zinc-700 text-white font-bold text-sm rounded-2xl transition-colors">
            Explore SonicStream <ArrowRight size={16} />
          </Link>
        </div>

        <div className="mt-6 bg-zinc-900/50 border border-white/5 rounded-2xl p-5">
          <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2">Share this broadcast</p>
          <ShareButtons url={shareUrl} title={shareTitle} />
        </div>

        <p className="mt-6 text-center text-xs text-zinc-600">Powered by SonicStream · V12 Multimedia</p>
      </div>
    </div>
  );
};

export default LiveViewer;
