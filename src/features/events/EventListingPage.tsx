import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Calendar, Inbox, Plus, Ticket } from 'lucide-react';
import toast from 'react-hot-toast';
import { api } from '../../api';
import { apiFetch } from '../../api/apiFetch';
import { useAuth } from '../../context/AuthContext';
import { EmptyState, Loading, PageHeader, Panel, day, money, useRemote } from '../../shared/ui/Page';
import { EventRow, upcoming, useCatalogueEvents } from '../seo/catalogue';

const field = 'mt-2 w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50';
const tab = (on: boolean) => `px-5 py-3 rounded-2xl text-sm font-bold transition-colors ${on ? 'bg-white text-black' : 'bg-white/5 text-zinc-300 hover:bg-white/10'}`;

const NewEvent = ({ onDone }: { onDone: () => void }) => {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    try {
      await api.events.create({
        title: f.title.trim(), description: f.description.trim(), date: f.date, venue: f.venue.trim(), city: f.city.trim(),
        price: f.price === '' ? null : Number(f.price), ticketsAvailable: f.tickets === '' ? null : Number(f.tickets), artistName: user?.name,
      });
      toast.success('Your event is published.');
      onDone();
    } catch { toast.error('The event could not be published. Please try again.'); } finally { setBusy(false); }
  };
  return (
    <Panel title="Publish an event">
      <form onSubmit={submit} className="grid md:grid-cols-2 gap-5 text-sm text-zinc-400">
        <label className="md:col-span-2">Event name<input name="title" required maxLength={200} className={field} /></label>
        <label>Date<input name="date" type="datetime-local" required className={field} /></label>
        <label>Venue<input name="venue" className={field} /></label>
        <label>City<input name="city" className={field} /></label>
        <label>Ticket price in US dollars<input name="price" type="number" min="0" step="0.01" className={field} /></label>
        <label>Tickets available<input name="tickets" type="number" min="0" className={field} /></label>
        <label className="md:col-span-2">Description<textarea name="description" rows={4} className={field} /></label>
        <button disabled={busy} className="md:col-span-2 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200 disabled:opacity-50">{busy ? 'Publishing…' : 'Publish event'}</button>
      </form>
    </Panel>
  );
};

const Listing = () => {
  const { user } = useAuth();
  const { data, loading, error, reload } = useRemote<any>('/api/bookings/listing');
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    try {
      await apiFetch('/api/bookings/listing', { method: 'PUT', body: JSON.stringify({ ...f, price: Number(f.price), hours: Number(f.hours) }) });
      toast.success('Saved. People can now find you and send a booking request.');
      reload();
    } catch (err: any) { toast.error(err?.message || 'That could not be saved. Please try again.'); } finally { setBusy(false); }
  };
  if (loading) return <Loading />;
  if (error) return <Panel><EmptyState icon={Inbox} title="Your booking page could not be loaded" /></Panel>;
  return (
    <Panel title="Let people book you" action={data && <Link to={`/artists/${data.id}`} className="text-sm font-bold text-emerald-400 hover:underline">See your page</Link>}>
      <form onSubmit={save} className="grid md:grid-cols-2 gap-5 text-sm text-zinc-400">
        <label>Name people know you by<input name="name" required maxLength={120} defaultValue={data?.name ?? user?.name} className={field} /></label>
        <label>What you do<input name="genre" maxLength={60} placeholder="DJ, singer, speaker…" defaultValue={data?.genre} className={field} /></label>
        <label>City<input name="location" maxLength={120} defaultValue={data?.location} className={field} /></label>
        <div className="grid grid-cols-2 gap-5">
          <label>Your price in US dollars<input name="price" type="number" required min="1" step="0.01" defaultValue={data?.price} className={field} /></label>
          <label>Hours it covers<input name="hours" type="number" required min="0.5" max="24" step="0.5" defaultValue={data?.duration ? data.duration / 60 : 1} className={field} /></label>
        </div>
        <label className="md:col-span-2">About you<textarea name="bio" rows={4} maxLength={3000} defaultValue={data?.bio} className={field} /></label>
        <button disabled={busy} className="md:col-span-2 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200 disabled:opacity-50">{busy ? 'Saving…' : 'Save my booking page'}</button>
      </form>
    </Panel>
  );
};

const Bookings = ({ rows, onAnswer }: { rows: any[]; onAnswer?: (id: string, yes: boolean) => void }) => (
  <ul className="divide-y divide-white/5">
    {rows.map(b => (
      <li key={b.id} className="py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="font-bold text-white">{onAnswer ? b.customerName : b.artistName || `Booking ${b.id}`}</p>
          <p className="text-sm text-zinc-400">{day(b.startTime)} · {money(b.totalAmount)}</p>
        </div>
        {onAnswer && b.status === 'pending' ? (
          <div className="flex gap-2">
            <button onClick={() => onAnswer(String(b.id), true)} className="px-4 py-2 rounded-xl bg-white text-black text-sm font-bold">Accept</button>
            <button onClick={() => onAnswer(String(b.id), false)} className="px-4 py-2 rounded-xl bg-white/5 text-zinc-300 text-sm font-bold">Decline</button>
          </div>
        ) : <span className="text-sm text-zinc-400 capitalize">{b.status}</span>}
      </li>
    ))}
  </ul>
);

export const EventListingPage = () => {
  const [view, setView] = useState<'events' | 'mine' | 'requests' | 'bookings' | 'listing'>('events');
  const [adding, setAdding] = useState(false);
  const all = useCatalogueEvents();
  const mine = useRemote<any[]>('/api/events/mine');
  const requests = useRemote<any[]>('/api/bookings/artist/bookings');
  const bookings = useRemote<any[]>('/api/bookings/my-bookings');

  const answer = async (id: string, yes: boolean) => {
    try {
      await apiFetch(`/api/bookings/${id}/${yes ? 'confirm' : 'reject'}`, { method: 'POST' });
      toast.success(yes ? 'Booking accepted.' : 'Booking declined.');
      requests.reload();
    } catch { toast.error('That did not go through. Please try again.'); }
  };

  const tabs = [['events', 'Upcoming events'], ['mine', 'My events'], ['requests', 'Booking requests'], ['bookings', 'My bookings'], ['listing', 'Get booked']] as [typeof view, string][];
  const source = { events: all, mine, requests, bookings, listing: bookings }[view];
  const rows = view === 'events' ? upcoming(all.data) : source.data ?? [];
  const empty = { events: 'No upcoming events yet', mine: 'You have not published an event yet', requests: 'No booking requests yet', bookings: 'You have no bookings yet', listing: '' }[view];

  return (
    <div className="space-y-8 py-6">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <PageHeader eyebrow="Live" title="Events and bookings">Publish your shows, answer booking requests and keep track of what you have booked.</PageHeader>
        <button onClick={() => setAdding(a => !a)} className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200"><Plus size={18} /> {adding ? 'Close' : 'New event'}</button>
      </div>
      {adding && <NewEvent onDone={() => { setAdding(false); setView('mine'); all.reload(); mine.reload(); }} />}
      <nav className="flex flex-wrap gap-3">{tabs.map(([id, label]) => <button key={id} onClick={() => setView(id)} className={tab(view === id)}>{label}</button>)}</nav>
      {view === 'listing' ? <Listing /> : source.loading ? <Loading /> : (
        <Panel>
          {!rows.length ? <EmptyState icon={view === 'requests' ? Inbox : view === 'bookings' ? Ticket : Calendar} title={source.error ? 'This list could not be loaded' : empty} />
            : view === 'events' || view === 'mine' ? <ul>{rows.map(e => <EventRow key={e.id} event={e} />)}</ul>
              : <Bookings rows={rows} onAnswer={view === 'requests' ? answer : undefined} />}
        </Panel>
      )}
    </div>
  );
};
