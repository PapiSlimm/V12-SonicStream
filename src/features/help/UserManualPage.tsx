import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import { apiFetch, json } from '../../api/apiFetch';
import { useAuth } from '../../context/AuthContext';
import { Printer } from 'lucide-react';
import { PageHeader } from '../../shared/ui/Page';

/** Only what the app really does today. Change this page in the same commit as the feature it describes. */
const SECTIONS: { id: string; title: string; steps: string[]; to: string; go: string }[] = [
  { id: 'start', title: 'Get started', to: '/settings', go: 'Open settings', steps: [
    'Create an account with your email and a password.',
    'Open the email we send you and press the link to confirm your address. If you cannot find it, look in spam, then use the resend button on the confirmation page.',
    'The first 200 members get everything free on the Pro plan. It is added to your account by itself.',
    'Add your name, picture and bio in Settings so people know who you are.',
  ] },
  { id: 'music', title: 'Upload your music', to: '/dashboard/distribution', go: 'Upload music', steps: [
    'From the dashboard, open Release your music.',
    'Choose the song file. WAV, FLAC, AIFF, MP3, M4A and OGG work, up to 200 MB.',
    'Add the title, genre and cover, then upload. New songs can be checked before everyone sees them.',
  ] },
  { id: 'sell', title: 'Sell a beat, song or merch', to: '/marketplace', go: 'Open the marketplace', steps: [
    'Open the Marketplace and press Sell Product.',
    'Add a name, a price and what kind of product it is.',
    'For a digital download, add the file buyers will get: the beat, the song, a ZIP of stems, a video or artwork. It goes on sale once the file is in.',
    'Add a picture and publish. Your own name is shown as the seller.',
    'If a listing says it is not on sale yet, press Add the file on it. Until then only you can see it.',
  ] },
  { id: 'buy', title: 'Get what you bought', to: '/purchases', go: 'Open my purchases', steps: [
    'After paying you are taken to My Purchases. The item appears as soon as the payment is confirmed.',
    'Press Download. You can come back and download it again at any time.',
  ] },
  { id: 'campaign', title: 'Make a marketing campaign with a video', to: '/campaign', go: 'Make a campaign', steps: [
    'Open Make a campaign, say what you are promoting and press Start my campaign.',
    'The agent writes the words for each scene, says which picture fits, and writes your Instagram, TikTok, Facebook and email posts with a five-day plan.',
    'Change any words you like, add your own pictures or clips and your song.',
    'Press Make my video and keep the page open while it records. Then download it and post it.',
  ] },
  { id: 'ai', title: 'Use AI Studio', to: '/ai', go: 'Open AI Studio', steps: [
    'Mastering, lyrics, fonts and templates are ready to use.',
    'Tools marked Coming soon are not switched on yet.',
  ] },
  { id: 'site', title: 'Build your own page', to: '/site-studio', go: 'Open Site Builder', steps: [
    'Open Site Builder, choose a layout and change the words and pictures.',
  ] },
  { id: 'live', title: 'Go live and get booked', to: '/live-stream', go: 'Go live', steps: [
    'Live Broadcast uses your camera and microphone. Allow them when the browser asks.',
    'Bookings is where events are listed and booking requests come in.',
  ] },
  { id: 'billing', title: 'Plans and paying', to: '/pricing', go: 'Plans and billing', steps: [
    'Plans & billing in the menu shows every plan and what it costs. Payment is taken by Stripe.',
    'Your plan also sets the commission on your marketplace sales.',
  ] },
];

const Contact = () => {
  const { user } = useAuth();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  if (!user) return <p className="text-zinc-300"><Link to="/signin" className="text-emerald-400 underline">Sign in</Link> to send us a question.</p>;
  const send = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try { await apiFetch('/api/support/tickets', { method: 'POST', ...json({ subject, message }) }); setSubject(''); setMessage(''); toast.success('Sent. We have your question.'); }
    catch { toast.error('That did not send. Please try again.'); } finally { setBusy(false); }
  };
  const field = 'w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 text-white';
  return (
    <form onSubmit={(e) => void send(e)} className="space-y-4 max-w-xl">
      <label className="block space-y-1 text-sm text-zinc-300">What is it about?<input required maxLength={200} className={field} value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
      <label className="block space-y-1 text-sm text-zinc-300">Your question<textarea required rows={4} maxLength={5000} className={field} value={message} onChange={(e) => setMessage(e.target.value)} /></label>
      <button disabled={busy} className="rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-6 py-3 font-bold text-white">{busy ? 'Sending…' : 'Send'}</button>
    </form>
  );
};

export const UserManualPage = () => {
  const { hash } = useLocation();
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  return (
  <div className="max-w-4xl mx-auto px-6 py-10 space-y-10">
    <PageHeader eyebrow="Help" title="User manual">How to do each thing on SonicStream, step by step.</PageHeader>
    <button onClick={() => window.print()} className="print:hidden inline-flex items-center gap-2 rounded-2xl bg-white/10 hover:bg-white/20 px-5 py-3 font-bold text-white"><Printer size={18} /> Print or save as PDF</button>
    <nav aria-label="Manual sections" className="print:hidden flex flex-wrap gap-2">
      {SECTIONS.map((s) => <a key={s.id} href={`#${s.id}`} className="rounded-full bg-zinc-900 border border-white/10 px-4 py-2 text-sm text-zinc-200 hover:text-white">{s.title}</a>)}
    </nav>
    {SECTIONS.map((s) => (
      <section key={s.id} id={s.id} className="scroll-mt-24 space-y-4 border-t border-white/10 pt-8">
        <h2 className="text-2xl font-bold text-white">{s.title}</h2>
        <ol className="list-decimal pl-6 space-y-2 text-zinc-300">{s.steps.map((t) => <li key={t}>{t}</li>)}</ol>
        <Link to={s.to} className="print:hidden inline-block font-bold text-emerald-400 hover:underline">{s.go}</Link>
      </section>
    ))}
    <section id="contact" className="print:hidden scroll-mt-24 space-y-4 border-t border-white/10 pt-8">
      <h2 className="text-2xl font-bold text-white">Ask us something</h2>
      <Contact />
    </section>
  </div>
  );
};
