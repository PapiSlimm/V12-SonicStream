import { Link } from 'react-router-dom';
import { ArrowRight, Copyright, FileText, Lock, Mail, type LucideIcon } from 'lucide-react';
import { Meta } from '../../components/SEO/Meta';
import { PageHeader, Panel } from '../../shared/ui/Page';

const DOCS: { to: string; icon: LucideIcon; title: string; text: string }[] = [
  { to: '/terms', icon: FileText, title: 'Terms of Service', text: 'The agreement between you and SonicStream.' },
  { to: '/privacy', icon: Lock, title: 'Privacy Policy', text: 'What we collect, why, and the choices you have.' },
  { to: '/legal/dmca', icon: Copyright, title: 'Copyright claims', text: 'Report work of yours that was posted without permission.' },
];

export const PolicyCenter = () => (
  <div className="space-y-8 py-8">
    <Meta title="Policies" description="SonicStream terms, privacy and copyright." />
    <PageHeader eyebrow="Policies" title="How SonicStream works for everyone" />
    <div className="grid md:grid-cols-3 gap-6">
      {DOCS.map(d => (
        <Link key={d.to} to={d.to} className="group bg-zinc-900/50 border border-white/5 rounded-3xl p-6 space-y-4 hover:border-emerald-500/40 transition-colors">
          <d.icon size={24} className="text-emerald-400" />
          <h2 className="text-lg font-bold text-white">{d.title}</h2>
          <p className="text-sm text-zinc-400">{d.text}</p>
          <span className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-400">Read <ArrowRight size={14} /></span>
        </Link>
      ))}
    </div>
    <Panel title="Your data, your account, or a safety concern">
      <p className="text-zinc-300">To get a copy of your data, close your account or report another member, write to us and a person will help you.</p>
      <a href="mailto:support@v12multimedia.com" className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white text-black font-bold hover:bg-zinc-200"><Mail size={18} /> support@v12multimedia.com</a>
    </Panel>
  </div>
);
