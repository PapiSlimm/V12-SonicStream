import { useState } from 'react';
import { motion } from 'framer-motion';
import { X, AlertCircle } from 'lucide-react';
import { useSearchParams, useNavigate } from 'react-router-dom';
// 2026-10-07 — SONIC AUTH: login/signup now run against our own /api/auth
// endpoints. Firebase (suspended GCP project) is no longer in the sign-in path.
// 2026-12-05 — Google sign-in (OAuth) is not wired yet. Rather than showing a
// prominent primary button that just errors, we render it disabled with a clear
// "coming soon" state and steer users to email + password, which fully works.
import * as sonicAuth from '../../lib/sonicAuth';
import { cn } from '../../utils/cn';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** 'signin' (default) or 'signup' - which tab the modal opens on */
  initialMode?: 'signin' | 'signup';
}

export const AuthModal = ({ isOpen, onClose, initialMode = 'signin' }: AuthModalProps) => {
  const [searchParams] = useSearchParams();
  const referralCode = searchParams.get('ref');
  const navigate = useNavigate();
  const isAuthed = !!sonicAuth.getToken();
  const [isLogin, setIsLogin] = useState(initialMode !== 'signup');
  const [formData, setFormData] = useState({ email: '', password: '', name: '', userType: 'listener' });
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);
    try {
      if (isLogin) {
        await sonicAuth.login(formData.email, formData.password);
      } else {
        await sonicAuth.register(
          formData.email,
          formData.password,
          formData.name,
          formData.userType === 'listener' ? 'creator' : formData.userType
        );
      }
      onClose();
    } catch (err: any) {
      console.error('Auth error:', err);
      setError(err.message || 'Authentication failed');
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] overflow-y-auto">
      <motion.div 
        initial={{ opacity: 0 }} 
        animate={{ opacity: 1 }} 
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 bg-black/80 backdrop-blur-sm" 
      />
      {/* Scroll wrapper: centers the card, but lets the whole dialog scroll when
          it is taller than the viewport (tall signup form, zoomed-in, or short
          screens) so the Create Account button is always reachable. */}
      <div className="relative min-h-full flex items-center justify-center p-4">
      <motion.div 
        initial={{ scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.95, opacity: 0 }}
        className="relative w-full max-w-md bg-zinc-900 border border-white/10 rounded-3xl p-6 sm:p-8 shadow-2xl my-6"
      >
        <button onClick={onClose} className="absolute top-6 right-6 text-zinc-500 hover:text-white"><X size={20} /></button>
        <div className="space-y-6">
          <div className="text-center space-y-2">
            <h3 className="text-2xl font-bold">{isLogin ? 'Welcome Back' : 'Join SonicStream'}</h3>
            <p className="text-zinc-500 text-sm">{isLogin ? 'Access your creator business hub' : 'Start building your creator economy'}</p>
          </div>

          {/* Google sign-in is being upgraded. Shown disabled so it no longer
              looks like a working primary action that errors out. */}
          <div className="space-y-2">
            <button 
              type="button"
              disabled
              aria-disabled="true"
              title="Google sign-in is being upgraded — use email and password for now."
              className="w-full bg-white/5 text-zinc-400 py-3 rounded-xl font-bold flex items-center justify-center gap-3 border border-white/10 cursor-not-allowed"
            >
              <svg className="w-5 h-5 opacity-50" viewBox="0 0 24 24">
                <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" />
                <path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Continue with Google
              <span className="ml-1 text-[10px] uppercase tracking-wide bg-white/10 text-zinc-400 px-2 py-0.5 rounded-full">Coming soon</span>
            </button>
            <p className="text-center text-[11px] text-zinc-500">Google sign-in is being upgraded — use email and password below.</p>
          </div>

          <div className="relative">
            <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-white/10"></div></div>
            <div className="relative flex justify-center text-xs uppercase"><span className="bg-zinc-900 px-2 text-zinc-500 font-bold">{isLogin ? 'Sign in with email' : 'Sign up with email'}</span></div>
          </div>

          {error && (
            <div role="alert" className="p-3 bg-red-500/10 border border-red-500/30 text-red-400 text-xs rounded-xl flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span><span className="font-bold">Sign-in error:</span> {error}</span>
            </div>
          )}
          
          <form onSubmit={handleSubmit} className="space-y-4">
            {!isLogin && (
              <>
                <div className="space-y-2">
                  <label className="text-xs font-bold text-zinc-500 uppercase">Full Name</label>
                  <input 
                    type="text" 
                    required
                    value={formData.name}
                    onChange={e => setFormData({...formData, name: e.target.value})}
                    className="w-full bg-black border border-white/10 rounded-xl px-4 py-3 outline-none focus:border-emerald-500 transition-colors" 
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-bold text-zinc-500 uppercase">I am a...</label>
                  <div className="grid grid-cols-3 gap-2 p-1 bg-black border border-white/10 rounded-xl">
                    {([
                      ['creator', 'Creator'],
                      ['artist', 'Artist'],
                      ['organizer', 'Organizer'],
                      ['business', 'Business'],
                      ['church', 'Church'],
                    ] as const).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setFormData({...formData, userType: value as any})}
                        className={cn(
                          "py-2 rounded-lg text-xs font-bold transition-all",
                          formData.userType === value ? "bg-zinc-700 text-white" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            <div className="space-y-2">
              <label className="text-xs font-bold text-zinc-500 uppercase">Email Address</label>
              <input 
                type="email" 
                required
                value={formData.email}
                onChange={e => setFormData({...formData, email: e.target.value})}
                className="w-full bg-black border border-white/10 rounded-xl px-4 py-3 outline-none focus:border-emerald-500 transition-colors" 
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold text-zinc-500 uppercase">Password</label>
              <input 
                type="password" 
                required
                value={formData.password}
                onChange={e => setFormData({...formData, password: e.target.value})}
                className="w-full bg-black border border-white/10 rounded-xl px-4 py-3 outline-none focus:border-emerald-500 transition-colors" 
              />
            </div>
            <button 
              type="submit"
              disabled={isLoading}
              className="w-full bg-emerald-600 text-white py-4 rounded-xl font-bold text-lg hover:bg-emerald-500 transition-all shadow-lg shadow-emerald-900/30 disabled:opacity-50"
            >
              {isLoading ? 'Processing...' : (isLogin ? 'Sign In' : 'Create Account')}
            </button>
          </form>
          <div className="text-center">
            <button 
              onClick={() => setIsLogin(!isLogin)}
              className="text-sm text-zinc-500 hover:text-emerald-400 transition-colors"
            >
              {isLogin ? "Don't have an account? Sign up" : "Already have an account? Sign in"}
            </button>
          </div>
          {/* Always-available escape so a user is never stuck on this screen. If
              they're already signed in, return them to their dashboard; otherwise
              back to the home / landing page. */}
          <div className="text-center pt-1">
            <button
              type="button"
              onClick={() => { if (isAuthed) navigate('/dashboard'); else onClose(); }}
              className="text-xs text-zinc-500 hover:text-white transition-colors inline-flex items-center gap-1"
            >
              {isAuthed ? '← Back to my dashboard' : '← Back to home'}
            </button>
          </div>
        </div>
      </motion.div>
      </div>
    </div>
  );
};
