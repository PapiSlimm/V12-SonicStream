import { Link } from 'react-router-dom';
import { ArrowRight, CalendarCheck, Search, UserRound, type LucideIcon } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { EmptyState, Loading, PageHeader, Panel } from '../../shared/ui/Page';
import { ArtistTile, useCatalogueArtists } from './catalogue';

const STEPS: { title: string; text: string; icon: LucideIcon }[] = [
  { title: 'Find an artist', text: 'Browse the artists on SonicStream and listen to their music.', icon: Search },
  { title: 'See their page', text: 'Read about them and check their upcoming shows.', icon: UserRound },
  { title: 'Send a request', text: 'Ask for your date. The artist accepts or declines.', icon: CalendarCheck },
];

export const HireArtistLanding = () => {
  const { data, loading, error } = useCatalogueArtists();
  return (
    <div className="space-y-10 py-8">
      <Meta title="Hire an artist" description="Find independent artists, DJs and performers for your next event on SonicStream." />
      <div className="flex flex-wrap items-end justify-between gap-6">
        <PageHeader eyebrow="Hire" title="The right sound for your event">Work directly with independent artists and performers.</PageHeader>
        <Link to="/bookings" className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200">List your talent <ArrowRight size={16} /></Link>
      </div>
      <div className="grid md:grid-cols-3 gap-6">
        {STEPS.map(s => (
          <div key={s.title} className="bg-zinc-900/50 border border-white/5 rounded-3xl p-6 space-y-3">
            <s.icon size={24} className="text-emerald-400" />
            <h2 className="text-lg font-bold text-white">{s.title}</h2>
            <p className="text-sm text-zinc-400">{s.text}</p>
          </div>
        ))}
      </div>
      {loading ? <Loading /> : data?.length ? <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-6">{data.slice(0, 12).map(a => <ArtistTile key={a.id} artist={a} />)}</div>
        : <Panel><EmptyState icon={UserRound} title={error ? 'Artists could not be loaded' : 'The first artists are joining now'} to="/signup" cta="Join as an artist" /></Panel>}
    </div>
  );
};
