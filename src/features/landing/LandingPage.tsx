import { memo } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, BarChart3, Calendar, Layout, Music, Printer, ShieldCheck, ShoppingBag, Sparkles, Users, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { FounderOffer } from './FounderOffer';
import { SUBSCRIPTION_TIERS } from '../../constants/pricing';

const TOOLS: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Music, title: 'Release your music', text: 'Upload your tracks and give every release its own page to share.' },
  { icon: Layout, title: 'Build your website', text: 'Design a site for your work without touching code.' },
  { icon: ShoppingBag, title: 'Sell in the marketplace', text: 'List merch, downloads and memberships alongside other creators.' },
  { icon: Calendar, title: 'Book and promote events', text: 'Publish your shows and answer booking requests in one place.' },
  { icon: Users, title: 'Keep your fans close', text: 'Organize your contacts, segments and campaigns.' },
  { icon: Printer, title: 'Print on demand', text: 'Turn your artwork into physical products.' },
  { icon: Sparkles, title: 'Create with AI', text: 'Lyrics, cover art and campaign ideas when you need a start.' },
  { icon: BarChart3, title: 'See what you earn', text: 'Balances, sales and payouts, all from your own activity.' },
];

const STEPS = [
  ['Create your account', 'Sign up with your email and pick the plan that fits.'],
  ['Set up your space', 'Add your music, products, events or website.'],
  ['Share and get paid', 'Send people your link and track every sale.'],
];

export const LandingPage = memo(() => {
  const { user } = useAuth();
  return (
    <div className="min-h-screen bg-[#050507] text-zinc-100 overflow-hidden">
      {/* --- HERO SECTION WITH IDENTITY & POSITIONING --- */}
      <header className="relative pt-24 pb-20 px-6 max-w-7xl mx-auto border-b border-white/5 text-center">

        {/* VIDEO INSERT — brand reveal, sits above all typographic content below it */}
        <div className="max-w-4xl mx-auto mb-12 rounded-[32px] overflow-hidden border border-white/10 shadow-2xl shadow-black/50">
          <video
            className="w-full h-auto block motion-reduce:hidden"
            autoPlay
            muted
            loop
            playsInline
            poster="/media/sonicstream-hero-poster.jpg"
          >
            <source src="/media/sonicstream-hero.webm" type="video/webm" />
            <source src="/media/sonicstream-hero.mp4" type="video/mp4" />
          </video>
          <img
            src="/media/sonicstream-hero-poster.jpg"
            alt="V12 SonicStream — Where Creators Thrive"
            className="hidden motion-reduce:block w-full h-auto"
          />
        </div>

        <div className="max-w-5xl mx-auto space-y-8">
          
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5 }}
            className="inline-flex items-center gap-2 px-4 py-1.5 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full text-[11px] font-black uppercase tracking-[0.2em] mx-auto"
          >
            <Sparkles size={12} className="animate-spin text-emerald-400" />
            <span>THE CREATOR OPERATING SYSTEM</span>
          </motion.div>

          <motion.h1
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.1 }}
            className="text-4xl sm:text-6xl md:text-8xl font-black text-white tracking-tighter leading-[0.95] uppercase"
          >
            SonicStream
          </motion.h1>

          <motion.h2
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.2 }}
            className="text-lg sm:text-2xl md:text-3xl font-extrabold text-emerald-400 tracking-tight max-w-3xl mx-auto"
          >
            “AI-Powered Platform For Entrepreneurs, Creators, & Independent Artists”
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.3 }}
            className="text-sm sm:text-base text-zinc-400 max-w-2xl mx-auto font-medium leading-relaxed"
          >
            We are <span className="text-white font-bold">NOT</span> another music distributor or generic passive streaming app. SonicStream is the ultimate Business Operating System for All Creators—featuring a Website Builder, a global Marketplace, Booking system, Printing, Ticketing, Memberships, Fan CRM, Affiliate Programs, AI Marketing, and integrated Commerce.
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.35 }}
            className="flex flex-wrap justify-center items-center gap-3 pt-2"
          >
            <span className="inline-flex items-center gap-2 px-4 py-2 bg-white/[0.03] border border-white/10 rounded-full text-xs font-bold text-zinc-300">
              <ShoppingBag size={13} className="text-emerald-400" />
              Global Marketplace
            </span>
            <span className="inline-flex items-center gap-2 px-4 py-2 bg-white/[0.03] border border-white/10 rounded-full text-xs font-bold text-zinc-300">
              <Sparkles size={13} className="text-emerald-400" />
              Reach Fans &amp; Buyers Worldwide
            </span>
            <span className="inline-flex items-center gap-2 px-4 py-2 bg-white/[0.03] border border-white/10 rounded-full text-xs font-bold text-zinc-300">
              <ShieldCheck size={13} className="text-emerald-400" />
              Built-In Global Payouts
            </span>
          </motion.div>

          {!user && <div className="pt-4"><FounderOffer /></div>}

          <motion.div
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.4 }}
            className="flex flex-col sm:flex-row justify-center items-center gap-4 pt-4"
          >
            {user ? (
              <Link
                to="/dashboard"
                className="w-full sm:w-auto px-8 py-4 bg-zinc-700 hover:bg-zinc-600 text-white rounded-2xl font-bold uppercase tracking-wider transition-all hover:scale-[1.02] active:scale-95 shadow-xl shadow-black/10 inline-flex items-center justify-center gap-2"
              >
                <span>Open your dashboard</span>
                <ArrowRight size={18} />
              </Link>
            ) : (
              <>
                <Link
                  to="/signup"
                  className="w-full sm:w-auto px-8 py-4 bg-zinc-700 hover:bg-zinc-600 text-white rounded-2xl font-bold uppercase tracking-wider transition-all hover:scale-[1.02] active:scale-95 shadow-xl shadow-black/10 inline-flex items-center justify-center gap-2"
                >
                  <span>Create your account</span>
                  <ArrowRight size={18} />
                </Link>
                <Link
                  to="/signin"
                  className="w-full sm:w-auto px-8 py-4 bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-white rounded-2xl font-semibold transition-all hover:scale-[1.02] inline-flex items-center justify-center gap-2"
                >
                  <span>Sign in</span>
                </Link>
              </>
            )}
          </motion.div>
        </div>
      </header>


      {/* --- TIER PACKAGES: choose a plan to unlock the platform --- */}
      <section id="pricing" className="py-16 px-6 max-w-7xl mx-auto border-b border-white/5">
        <div className="text-center space-y-3 mb-10">
          <p className="text-[10px] text-emerald-400 uppercase tracking-widest font-black">Choose Your Package</p>
          <h3 className="text-3xl sm:text-5xl font-black text-white uppercase tracking-tight">Pick a plan, unlock everything</h3>
          <p className="text-zinc-400 max-w-xl mx-auto text-sm">Every creator starts by choosing a tier. Your package sets your access and your marketplace commission — upgrade anytime.</p>
          {!user && <FounderOffer />}
        </div>
        <div className="grid gap-5 md:grid-cols-3 lg:grid-cols-5">
          {Object.values(SUBSCRIPTION_TIERS).map((t: any) => {
            const planHref = user ? ((user as any).onboarded === 0 ? '/select-plan' : '/pricing') : '/signup';
            const isFree = t.id === 'free';
            return (
              <div key={t.id} className="flex flex-col rounded-2xl border border-white/10 bg-zinc-900/60 p-5 hover:border-emerald-500/40 transition-colors">
                <h4 className="text-lg font-black text-white">{t.name}</h4>
                <div className="mt-2 mb-1">
                  <span className="text-3xl font-black font-mono text-white">${t.price}</span>
                  <span className="text-xs text-zinc-500">/mo</span>
                </div>
                <p className="text-[11px] text-emerald-400 font-bold mb-3">{t.limits?.marketplaceCommission}% marketplace commission</p>
                <ul className="space-y-1.5 text-xs text-zinc-300 flex-1">
                  {(t.features || []).slice(0, 4).map((f: string, i: number) => (<li key={i} className="leading-snug">• {f}</li>))}
                </ul>
                <Link
                  to={planHref}
                  onClick={() => { try { localStorage.setItem('ss_intended_plan', t.id); } catch { /* ignore */ } }}
                  className={`mt-4 w-full py-3 rounded-xl text-[11px] font-black uppercase tracking-widest transition-colors text-center ${isFree ? 'bg-white/10 hover:bg-white/20 text-white' : 'bg-emerald-500 hover:bg-emerald-400 text-black'}`}
                >
                  {isFree ? 'Start Free' : `Choose ${t.name}`}
                </Link>
              </div>
            );
          })}
        </div>
      </section>

      <section className="py-20 px-6 max-w-7xl mx-auto border-b border-white/5 space-y-12">
        <div className="text-center space-y-3">
          <h3 className="text-3xl md:text-5xl font-black text-white tracking-tight">Everything your work needs, in one place</h3>
          <p className="text-zinc-400 max-w-2xl mx-auto">For musicians, podcasters, coaches, churches and anyone building something of their own.</p>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {TOOLS.map(t => (
            <div key={t.title} className="bg-white/[0.03] border border-white/5 rounded-3xl p-6 space-y-4">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center"><t.icon size={20} /></div>
              <h4 className="text-lg font-bold text-white">{t.title}</h4>
              <p className="text-sm text-zinc-400 leading-relaxed">{t.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="py-20 px-6 max-w-7xl mx-auto border-b border-white/5 grid lg:grid-cols-3 gap-10">
        {STEPS.map(([title, text], i) => (
          <div key={title} className="space-y-3">
            <span className="text-5xl font-black text-emerald-500/50">{i + 1}</span>
            <h4 className="text-xl font-bold text-white">{title}</h4>
            <p className="text-zinc-400">{text}</p>
          </div>
        ))}
      </section>

      <section id="about" className="py-20 px-6 max-w-4xl mx-auto">
        <h2 className="text-3xl md:text-5xl font-black text-white tracking-tight">Built by someone who lived it</h2>
        <p className="mt-6 text-lg text-zinc-400">
          SonicStream was created by Papi, who has worked in entertainment since 1996. He studied radio, television, film and
          media production at several colleges, and has owned record labels. It is part of V12 Multimedia.
        </p>
      </section>

      <section className="py-24 px-6 text-center space-y-6">
        <h3 className="text-3xl md:text-5xl font-black text-white tracking-tight">Be one of the first creators here</h3>
        <p className="text-zinc-400 max-w-xl mx-auto">SonicStream is opening its doors. Join now and help shape what comes next.</p>
        <Link to={user ? '/dashboard' : '/signup'} className="inline-flex items-center gap-2 px-8 py-4 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200 transition-colors">
          {user ? 'Open your dashboard' : 'Create your account'} <ArrowRight size={18} />
        </Link>
      </section>

      <footer className="border-t border-white/5 px-6 py-12 max-w-7xl mx-auto flex flex-col md:flex-row gap-8 justify-between text-sm text-zinc-400">
        <p>© {new Date().getFullYear()} V12 Multimedia. SonicStream is part of the V12 family.</p>
        <nav className="flex flex-wrap gap-x-6 gap-y-3">
          {[['/pricing', 'Pricing'], ['/marketplace', 'Marketplace'], ['/resources', 'Resources'], ['/terms', 'Terms'], ['/privacy', 'Privacy']].map(([to, label]) => <Link key={to} to={to} className="hover:text-white">{label}</Link>)}
        </nav>
      </footer>
    </div>
  );
});

LandingPage.displayName = 'LandingPage';
