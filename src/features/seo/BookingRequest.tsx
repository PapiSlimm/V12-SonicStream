import { useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { apiFetch } from '../../api/apiFetch';
import { useAuth } from '../../context/AuthContext';
import { Panel, money } from '../../shared/ui/Page';

/** Asks an artist for a date. They answer under Bookings; nothing is charged here. */
export const BookingRequest = ({ artist }: { artist: any }) => {
  const { user } = useAuth();
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const hours = Number(artist.duration) / 60;
  if (!(Number(artist.price) > 0) || !hours || user?.id === artist.userId) return null;

  const send = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const start = new Date(String(new FormData(e.currentTarget).get('start')));
    setState('sending');
    try {
      await apiFetch('/api/bookings/bookings', { method: 'POST', body: JSON.stringify({
        artistId: Number(artist.id), customerName: user!.name || user!.email, customerEmail: user!.email,
        startTime: start.toISOString(), endTime: new Date(start.getTime() + hours * 3_600_000).toISOString(),
      }) });
      setState('sent');
    } catch (err: any) { toast.error(err?.message || 'Your request could not be sent. Please try again.'); setState('idle'); }
  };

  return (
    <Panel title={`Book ${artist.name}`}>
      <p className="text-zinc-300">{money(artist.price)} for {hours} {hours === 1 ? 'hour' : 'hours'}. You are not charged when you send a request.</p>
      {!user ? <Link to={`/signin?next=/artists/${artist.id}`} className="inline-flex px-6 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200">Sign in to send a request</Link>
        : state === 'sent' ? <p className="text-emerald-400 font-bold">Your request was sent. Follow it under <Link to="/bookings" className="underline">Bookings</Link>.</p>
          : (
            <form onSubmit={send} className="flex flex-wrap items-end gap-4">
              <label className="text-sm text-zinc-400">Date and start time<input name="start" type="datetime-local" required className="mt-2 block bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50" /></label>
              <button disabled={state === 'sending'} className="px-6 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200 disabled:opacity-50">{state === 'sending' ? 'Sending…' : 'Send request'}</button>
            </form>
          )}
    </Panel>
  );
};
