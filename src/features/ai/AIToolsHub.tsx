import { Link } from 'react-router-dom';
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Sparkles, 
  Video, 
  Type, 
  Layers, 
  Lock, 
  Clock,
  Zap,
  Sliders,
  Image as ImageIcon
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { cn } from '../../utils/cn';
import { FEATURES } from '../../core/featureFlags';
import { SonicMotionStudio } from './SonicMotionStudio';
import { FontExplorer } from './FontExplorer';
import { TemplateLibrary } from './TemplateLibrary';
import { EditingPresets } from './EditingPresets';
import { CoverArtGenerator } from './CoverArtGenerator';
import { AIMasteringTool } from '../mastering/AIMasteringTool';
import { LyricsAssistant } from './LyricsAssistant';
import { SongGenerator } from './SongGenerator';
import { VideoRefinementStudio } from './VideoRefinementStudio';
import { AiJobsFeeDashboard } from './AiJobsFeeDashboard';

export const AIToolsHub = () => {
  const { user, isStar, isVisionary, isPro, isEnterprise, isCreatorTier, isAdmin } = useAuth();
  const [activeTool, setActiveTool] = useState<'motion' | 'fonts' | 'templates' | 'presets' | 'cover' | 'mastering' | 'lyrics' | 'refinement' | 'ai_jobs_fees'>('mastering');
  
  const isPaid = isStar || isCreatorTier || isVisionary || isPro || isEnterprise || isAdmin;

  const allTools = [
    { id: 'motion', name: 'SonicMotion', icon: Video, description: 'AI Motion Graphics Studio', restricted: !isPaid || isCreatorTier, feature: 'VIDEO' },
    { id: 'fonts', name: 'Font Explorer', icon: Type, description: 'AI Font Recommendations', restricted: !isPaid || isCreatorTier },
    { id: 'presets', name: 'Presets & Transitions', icon: Zap, description: 'Pro Editing Assets', restricted: (!isPro && !isEnterprise && !isAdmin) || isCreatorTier },
    { id: 'templates', name: 'Templates', icon: Layers, description: 'Pro Video & Music Templates', restricted: (!isPro && !isEnterprise && !isAdmin) || isCreatorTier },
    { id: 'cover', name: 'Cover Art', icon: ImageIcon, description: 'AI Album Artwork Generator', restricted: !isPaid || isCreatorTier },
    { id: 'mastering', name: 'AI Mastering', icon: Sliders, description: 'Neural Audio Mastering', restricted: !isPaid },
    { id: 'lyrics', name: 'Lyrics Assistant', icon: Type, description: 'AI Songwriting & Lyrics', restricted: !isPaid },
    { id: 'song', name: 'Song Generator', icon: Sparkles, description: 'Full AI Songs with Vocals', restricted: !isPaid },
    { id: 'refinement', name: 'Video Refinement', icon: Video, description: 'AI Video Enhancement Studio', restricted: (!isPro && !isEnterprise && !isAdmin) || isCreatorTier, feature: 'VIDEO' },
    { id: 'ai_jobs_fees', name: 'Neural Jobs & Fee Tracking', icon: Sliders, description: 'Track 5.5% AI sales platform royalty', restricted: !isPaid },
  ];

  const tools = allTools.filter(tool => {
    if (tool.feature === 'VIDEO' && !FEATURES.VIDEO) return false;
    return true;
  });

  if (!isPaid) {
    return (
      <div className="max-w-4xl mx-auto px-6 py-20 text-center space-y-8">
        <div className="w-24 h-24 bg-zinc-900 rounded-[32px] flex items-center justify-center mx-auto border border-white/5">
          <Lock size={48} className="text-zinc-600" />
        </div>
        <div className="space-y-4">
          <h1 className="text-4xl font-black text-white">AI Tools Restricted</h1>
          <p className="text-zinc-400 text-lg max-w-md mx-auto">
            AI tools are exclusive to SonicPro and SonicVisionary members. Upgrade your plan to unlock the power of AI.
          </p>
        </div>
        <Link to="/pricing" className="px-8 py-4 bg-zinc-700 text-white font-black rounded-2xl hover:bg-zinc-600 transition-all">View plans</Link>

      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-6 py-12 space-y-12">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-8">
        <div className="space-y-2">
          <div className="flex items-center gap-3 text-emerald-400">
            <Sparkles size={20} />
            <span className="text-sm font-bold uppercase tracking-widest">AI Creative Suite</span>
          </div>
          <h1 className="text-5xl font-black text-white tracking-tighter">SonicAI Studio</h1>
          <p className="text-zinc-400">Professional AI tools for modern creators.</p>
          
        </div>

        { (isVisionary || isStar) && (
          <div className="bg-zinc-900/50 border border-white/5 p-4 rounded-3xl flex items-center gap-4">
            <div className="w-12 h-12 bg-emerald-500/10 rounded-2xl flex items-center justify-center">
              <Clock className="text-emerald-400" size={24} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest">Generations Left</p>
              <p className="text-xl font-black text-white">{(isStar ? 3 : 100) - (user?.aiGenerationsCount || 0)} / {isStar ? 3 : 100}</p>
            </div>
          </div>
        )}
      </header>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {tools.map((tool) => (
          <button
            key={tool.id}
            onClick={() => setActiveTool(tool.id as any)}
            disabled={tool.restricted}
            className={cn(
              "p-6 rounded-[32px] border text-left transition-all relative overflow-hidden group",
              activeTool === tool.id 
                ? "bg-emerald-500/10 border-emerald-500/20" 
                : "bg-zinc-900/50 border-white/5 hover:border-white/10",
              tool.restricted && "opacity-50 cursor-not-allowed"
            )}
          >
            <tool.icon className={cn(
              "mb-4 transition-colors",
              activeTool === tool.id ? "text-emerald-400" : "text-zinc-500 group-hover:text-white"
            )} size={32} />
            <h3 className="font-bold text-white">{tool.name}</h3>
            <p className="text-xs text-zinc-500 mt-1">{tool.description}</p>
            
            {tool.restricted && (
              <div className="absolute top-4 right-4">
                <Lock size={16} className="text-zinc-600" />
              </div>
            )}
          </button>
        ))}
      </div>

      <main className="min-h-[600px] bg-zinc-900/30 border border-white/5 rounded-[48px] p-8">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTool}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.2 }}
          >
            {activeTool === 'motion' && <SonicMotionStudio />}
            {activeTool === 'fonts' && <FontExplorer />}
            {activeTool === 'presets' && <EditingPresets />}
            {activeTool === 'templates' && <TemplateLibrary />}
            {activeTool === 'cover' && <CoverArtGenerator />}
            {activeTool === 'mastering' && <AIMasteringTool />}
            {activeTool === 'lyrics' && <LyricsAssistant />}
            {activeTool === 'song' && <SongGenerator />}
            {activeTool === 'refinement' && <VideoRefinementStudio />}
            {activeTool === 'ai_jobs_fees' && <AiJobsFeeDashboard />}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
};
