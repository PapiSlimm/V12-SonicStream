import { DollarSign, Users, Music, Calendar, BarChart3 } from 'lucide-react';
import { EmptyState, Loading, PageHeader, Panel, Stat, money, useRemote } from '../../shared/ui/Page';
import { useAuth } from '../../context/AuthContext';

interface Analytics { totalStreams: number; monthlyListeners: number }

export const UnifiedAnalytics = () => {
  const { isArtist } = useAuth();
  const plays = useRemote<Analytics>(isArtist ? '/api/artist/analytics' : null);
  const balance = useRemote<{ balance: number; pending: number }>('/api/royalties/balance');
  const events = useRemote<any[]>('/api/events/mine');
  const loading = plays.loading || balance.loading || events.loading;
  const streams = plays.data?.totalStreams ?? 0;

  return (
    <div className="space-y-8 py-6">
      <PageHeader eyebrow="Your numbers" title="Analytics">Counted from your own activity on SonicStream.</PageHeader>
      {loading ? <Loading /> : (
        <>
          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-6">
            <Stat label="Available balance" value={balance.error ? '—' : money(balance.data?.balance)} icon={DollarSign} />
            <Stat label="Plays" value={plays.error ? '—' : streams.toLocaleString()} icon={Music} />
            <Stat label="Listeners" value={plays.error ? '—' : (plays.data?.monthlyListeners ?? 0).toLocaleString()} icon={Users} />
            <Stat label="Events published" value={events.error ? '—' : (events.data?.length ?? 0).toLocaleString()} icon={Calendar} />
          </div>
          {streams === 0 && (
            <Panel>
              <EmptyState icon={BarChart3} title="No plays yet" to="/dashboard/distribution" cta="Publish a release">
                Plays and listeners appear here as soon as people start listening.
              </EmptyState>
            </Panel>
          )}
        </>
      )}
    </div>
  );
};
