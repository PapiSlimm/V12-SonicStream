import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Rocket, DollarSign, Megaphone, ShoppingBag, CalendarDays, Palette,
  Search, Settings2, ArrowRight, BookOpen, TrendingUp, Users, Sparkles
} from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { ShareButtons } from '../../components/social/ShareButtons';

/**
 * Business Resource Center — an evergreen, SEO-oriented content hub that
 * positions SonicStream as an authority for creators and businesses. Public
 * route (/resources); the server also serves correct per-route meta for it.
 */

const PILLARS = [
  { icon: Rocket, title: 'Grow Your Audience', color: 'from-violet-500/20 to-fuchsia-500/10', accent: 'text-violet-400',
    blurb: 'Turn listeners and visitors into a loyal following across every channel.' },
  { icon: DollarSign, title: 'Monetize Your Work', color: 'from-emerald-500/20 to-teal-500/10', accent: 'text-emerald-400',
    blurb: 'Sell products, memberships, tickets and services — keep more of what you earn.' },
  { icon: Megaphone, title: 'Marketing & Promotion', color: 'from-rose-500/20 to-orange-500/10', accent: 'text-rose-400',
    blurb: 'Campaigns, social, email and AI tools that actually move the needle.' },
  { icon: ShoppingBag, title: 'Sell Online', color: 'from-sky-500/20 to-blue-500/10', accent: 'text-sky-400',
    blurb: 'Launch a storefront, run a marketplace, and ship digital or physical goods.' },
  { icon: CalendarDays, title: 'Bookings & Events', color: 'from-amber-500/20 to-yellow-500/10', accent: 'text-amber-400',
    blurb: 'Fill your calendar, sell tickets, and manage gigs without the back-and-forth.' },
  { icon: Palette, title: 'Brand & Content', color: 'from-pink-500/20 to-purple-500/10', accent: 'text-pink-400',
    blurb: 'Build an identity that stands out and content that compounds over time.' },
  { icon: Search, title: 'SEO & Discovery', color: 'from-cyan-500/20 to-emerald-500/10', accent: 'text-cyan-400',
    blurb: 'Get found on search engines and recommended to the right audience.' },
  { icon: Settings2, title: 'Operations & Payments', color: 'from-zinc-500/20 to-slate-500/10', accent: 'text-zinc-300',
    blurb: 'Invoicing, payouts, taxes and the systems that keep your business running.' },
];

const FEATURED = [
  { title: 'The Independent Creator Growth Playbook', tag: 'Growth', minutes: 12,
    desc: 'A step-by-step system to go from zero to a repeatable audience engine — content cadence, collaborations, and compounding channels.',
    href: '/guides/growth' },
  { title: 'Pricing & Monetization Field Guide', tag: 'Monetize', minutes: 9,
    desc: 'How to price products, memberships and services, bundle offers, and stack revenue streams without burning out your audience.',
    href: '/guides/monetization' },
  { title: 'Launch a Storefront That Converts', tag: 'Commerce', minutes: 11,
    desc: 'From first product to first sale: catalog, checkout, fulfillment and the trust signals that turn browsers into buyers.',
    href: '/guides/storefront' },
  { title: 'Get Found: SEO for Creators & Businesses', tag: 'SEO', minutes: 10,
    desc: 'The practical SEO that works for a modern web business — titles, structured data, shareable pages, and social previews that earn clicks.',
    href: '/guides/seo' },
  { title: 'Fill Your Calendar: Bookings & Ticketing', tag: 'Events', minutes: 8,
    desc: 'Set availability, sell tickets, and run events end-to-end — with deposits, reminders and zero double-bookings.',
    href: '/guides/bookings' },
  { title: 'Marketing on Autopilot with AI', tag: 'Marketing', minutes: 7,
    desc: 'Use AI to draft captions, plan campaigns, and generate on-brand content — a weekly workflow you can actually keep.',
    href: '/guides/ai-marketing' },
];

const SEGMENTS = [
  { label: 'Artists', href: '/for-artists' },
  { label: 'Podcasters', href: '/for-podcasters' },
  { label: 'Churches', href: '/for-churches' },
  { label: 'Coaches', href: '/for-coaches' },
  { label: 'Creators', href: '/for-creators' },
];

export const ResourceCenter = () => {
  const shareUrl = typeof window !== 'undefined' ? window.location.href : 'https://v12sonicstream.com/resources';

  return (
    <div className="max-w-6xl mx-auto px-4 py-10 space-y-16">
      <Meta
        title="Resource Center — Playbooks & Guides for Creators & Businesses"
        description="Free, high-grade playbooks on growing your audience, selling online, marketing, bookings, monetization and running a modern creator business."
        url={shareUrl}
      />

      {/* Hero */}
      <header className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-zinc-900 via-zinc-900 to-black p-8 sm:p-12">
        <div className="absolute -top-24 -right-24 w-72 h-72 bg-violet-600/20 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-24 -left-24 w-72 h-72 bg-emerald-600/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative space-y-5 max-w-2xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-[11px] font-black uppercase tracking-widest text-violet-300">
            <BookOpen size={13} /> Resource Center
          </div>
          <h1 className="text-4xl sm:text-5xl font-black tracking-tight leading-[1.05]">
            Everything you need to build a <span className="text-transparent bg-clip-text bg-gradient-to-r from-violet-400 to-emerald-400">10/10 creator business</span>.
          </h1>
          <p className="text-zinc-400 text-lg leading-relaxed">
            Practical, no-fluff playbooks on growth, monetization, marketing, commerce and operations —
            written for independent artists, creators and businesses who want to win on excellence.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link to="/pricing" className="px-5 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 font-bold text-white transition-colors">
              Start building free
            </Link>
            <Link to="/marketplace" className="px-5 py-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 font-bold text-zinc-200 transition-colors">
              Explore the marketplace
            </Link>
            <ShareButtons url={shareUrl} title="The SonicStream Resource Center — playbooks for creators & businesses" />
          </div>
        </div>
      </header>

      {/* Pillars */}
      <section className="space-y-6">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-black">Browse by topic</h2>
            <p className="text-zinc-500 text-sm mt-1">Eight pillars that cover the whole business.</p>
          </div>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {PILLARS.map((p) => (
            <motion.div
              key={p.title}
              whileHover={{ y: -4 }}
              className={`rounded-3xl border border-white/10 bg-gradient-to-br ${p.color} p-5 flex flex-col gap-3`}
            >
              <p.icon className={p.accent} size={24} />
              <div className="font-bold text-white">{p.title}</div>
              <div className="text-xs text-zinc-400 leading-relaxed">{p.blurb}</div>
            </motion.div>
          ))}
        </div>
      </section>

      {/* Featured playbooks */}
      <section className="space-y-6">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-black">Featured playbooks</h2>
            <p className="text-zinc-500 text-sm mt-1">Start here — the guides that move businesses forward fastest.</p>
          </div>
          <TrendingUp className="text-emerald-400 shrink-0" size={22} />
        </div>
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {FEATURED.map((g) => (
            <Link
              key={g.title}
              to={g.href}
              className="group rounded-3xl border border-white/10 bg-zinc-900/60 hover:bg-zinc-900 p-6 flex flex-col gap-3 transition-colors"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-widest text-violet-300 bg-violet-500/10 px-2 py-1 rounded-full">{g.tag}</span>
                <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">{g.minutes} min read</span>
              </div>
              <h3 className="font-bold text-lg text-white leading-snug group-hover:text-emerald-300 transition-colors">{g.title}</h3>
              <p className="text-sm text-zinc-400 leading-relaxed flex-1">{g.desc}</p>
              <span className="inline-flex items-center gap-1 text-sm font-bold text-emerald-400">
                Read the playbook <ArrowRight size={15} className="group-hover:translate-x-1 transition-transform" />
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* By business type */}
      <section className="space-y-6">
        <div>
          <h2 className="text-2xl font-black">Built for your kind of business</h2>
          <p className="text-zinc-500 text-sm mt-1">Tailored guidance by who you are.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          {SEGMENTS.map((s) => (
            <Link
              key={s.label}
              to={s.href}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 font-bold text-zinc-200 transition-colors"
            >
              <Users size={16} className="text-violet-400" /> For {s.label}
            </Link>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="rounded-3xl border border-white/10 bg-gradient-to-br from-violet-600/20 via-zinc-900 to-emerald-600/10 p-8 sm:p-12 text-center space-y-4">
        <Sparkles className="mx-auto text-violet-300" size={28} />
        <h2 className="text-3xl font-black">Ready to run your whole business in one place?</h2>
        <p className="text-zinc-400 max-w-xl mx-auto">
          Website, store, bookings, memberships, ticketing, audience growth and payments — all under one roof.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Link to="/pricing" className="px-6 py-3 rounded-2xl bg-white text-black font-black hover:bg-zinc-200 transition-colors">
            See the plans
          </Link>
          <Link to="/signup" className="px-6 py-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 font-bold text-white transition-colors">
            Create your account
          </Link>
        </div>
      </section>
    </div>
  );
};

export default ResourceCenter;
