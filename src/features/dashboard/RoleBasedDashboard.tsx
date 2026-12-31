import { ArrowRight, BarChart3, Calendar, Layout, Music, ShoppingBag, Users, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { UnifiedAnalytics } from '../analytics/UnifiedAnalytics';
import { Meta } from '../../components/SEO/Meta';
import { useAuth } from '../../context/AuthContext';
import { PageHeader } from '../../shared/ui/Page';

const FLOWS: { title: string; description: string; icon: LucideIcon; link: string }[] = [
  { title: 'Build your website', description: 'Design your own page and publish it.', icon: Layout, link: '/site-studio' },
  { title: 'Release your music', description: 'Upload tracks and manage your releases.', icon: Music, link: '/dashboard/distribution' },
  { title: 'Sell products', description: 'List merch, downloads and memberships.', icon: ShoppingBag, link: '/marketplace' },
  { title: 'Events and bookings', description: 'Publish events and answer booking requests.', icon: Calendar, link: '/bookings' },
  { title: 'Know your fans', description: 'Keep your contacts and segments in one place.', icon: Users, link: '/crm' },
  { title: 'Follow the money', description: 'See your earnings and request payouts.', icon: BarChart3, link: '/dashboard/revenue' },
];

export const RoleBasedDashboard = () => {
  const { user } = useAuth();
  const first = user?.name?.trim().split(/\s+/)[0];
  return (
    <div className="space-y-10 py-6">
      <Meta title="Dashboard | SonicStream" description="Your SonicStream dashboard." />
      <PageHeader title={first ? `Welcome, ${first}` : 'Welcome'}>Pick up where you left off, or start something new.</PageHeader>
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-6">
        {FLOWS.map(f => (
          <Link key={f.link} to={f.link} className="group bg-zinc-900/50 border border-white/5 rounded-3xl p-6 space-y-4 hover:border-emerald-500/40 hover:bg-zinc-900 transition-colors">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center"><f.icon size={22} /></div>
            <div>
              <h2 className="text-lg font-bold text-white">{f.title}</h2>
              <p className="text-sm text-zinc-400">{f.description}</p>
            </div>
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-400">Open <ArrowRight size={14} className="group-hover:translate-x-1 transition-transform" /></span>
          </Link>
        ))}
      </div>
      <UnifiedAnalytics />
    </div>
  );
};
