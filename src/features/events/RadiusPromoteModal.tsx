import React, { useState } from 'react';
import { MapPin, Radar, X, Crosshair } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { api } from '../../api';
import type { SonicEvent } from '../../types';

/** Reads the server's { error, message } out of an ApiError whose message is the raw response body. */
function reason(err: any): string {
  try { const b = JSON.parse(err?.message || '{}'); return b.message || (b.error === 'compliance_rejected' ? 'RadiusIQ compliance flagged the event copy — edit the description and try again.' : b.error) || 'Request failed'; }
  catch { return err?.message || 'Request failed'; }
}

/**
 * Promote an event to people near the venue through RadiusIQ (V12 ecosystem).
 * Creates a PAUSED proximity campaign — the creator reviews and launches it in RadiusIQ.
 */
export const RadiusPromoteModal: React.FC<{ event: SonicEvent; onClose: () => void; onDone: () => void }> = ({ event, onClose, onDone }) => {
  const [zipCode, setZip] = useState('');
  const [lat, setLat] = useState(event.lat != null ? String(event.lat) : '');
  const [lng, setLng] = useState(event.lng != null ? String(event.lng) : '');
  const [radius, setRadius] = useState(2);
  const [busy, setBusy] = useState(false);

  const useMyLocation = () => {
    if (!navigator.geolocation) return toast.error('Location is not available in this browser');
    navigator.geolocation.getCurrentPosition(
      p => { setLat(p.coords.latitude.toFixed(5)); setLng(p.coords.longitude.toFixed(5)); },
      () => toast.error('Could not read your location — enter the venue coordinates instead'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const submit = async () => {
    if (!/^\d{5}$/.test(zipCode)) return toast.error('Enter the venue ZIP code (5 digits)');
    const latitude = Number(lat), longitude = Number(lng);
    if (!lat || !lng || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return toast.error('Enter the venue location');
    setBusy(true);
    try {
      const r = await api.ecosystem.promoteNearby({ eventId: String(event.id), zipCode, latitude, longitude, radiusMiles: radius });
      toast.success(r.deduplicated ? 'Already promoted — your RadiusIQ draft is waiting' : `RadiusIQ draft created (${r.radiusMiles} mi). Launch it in RadiusIQ when ready.`);
      onDone(); onClose();
    } catch (e: any) {
      toast.error(reason(e));
    } finally { setBusy(false); }
  };

  const field = 'w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" role="dialog" aria-modal="true" aria-labelledby="radius-promote-title">
      <div className="w-full max-w-lg bg-zinc-950 border border-white/10 rounded-[32px] p-8 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-400">V12 Ecosystem · RadiusIQ</p>
            <h3 id="radius-promote-title" className="text-2xl font-black uppercase tracking-tight mt-1">Promote to people nearby</h3>
            <p className="text-sm text-zinc-400 mt-2">“{event.title}” becomes a geofenced offer for phones near the venue. It starts paused — nothing is sent until you launch it in RadiusIQ.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2 rounded-xl hover:bg-white/10"><X size={18} /></button>
        </div>

        <label className="block space-y-2">
          <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Venue ZIP code</span>
          <input className={field} inputMode="numeric" maxLength={5} value={zipCode} onChange={e => setZip(e.target.value.replace(/\D/g, ''))} placeholder="30303" />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Latitude</span>
            <input className={field} value={lat} onChange={e => setLat(e.target.value)} placeholder="33.7495" />
          </label>
          <label className="block space-y-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Longitude</span>
            <input className={field} value={lng} onChange={e => setLng(e.target.value)} placeholder="-84.3870" />
          </label>
        </div>
        <button type="button" onClick={useMyLocation} className="flex items-center gap-2 text-xs font-bold text-emerald-400 hover:text-emerald-300">
          <Crosshair size={14} /> I'm at the venue — use my location
        </button>

        <label className="block space-y-2">
          <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Reach: {radius} mile{radius === 1 ? '' : 's'}</span>
          <input type="range" min={0.5} max={10} step={0.5} value={radius} onChange={e => setRadius(Number(e.target.value))} className="w-full accent-emerald-500" />
        </label>

        <button onClick={submit} disabled={busy} className="w-full py-4 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-black rounded-2xl text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2">
          <Radar size={16} /> {busy ? 'Creating draft…' : 'Create RadiusIQ draft'}
        </button>
        <p className="text-[11px] text-zinc-500 flex items-center gap-1"><MapPin size={12} /> Your SonicStream email signs you in to RadiusIQ — no new password.</p>
      </div>
    </div>
  );
};
