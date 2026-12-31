import { useState } from 'react';
import { motion } from 'framer-motion';
import { X, AlertCircle } from 'lucide-react';
import { useSearchParams, useNavigate, Link } from 'react-router-dom';
// 2026-10-07 — SONIC AUTH: login/signup now run against our own /api/auth
// endpoints. Firebase (suspended GCP project) is no longer in the sign-in path.
import * as sonicAuth from '../../lib/sonicAuth';
import { cn } from '../../utils/cn';
import { FounderOffer } from '../landing/FounderOffer';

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
  const [formData, setFormData] = useState({ email: '', password: '', name: '', userType: 'creator' });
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
          formData.userType,
          referralCode || sonicAuth.getReferral()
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
            {!isLogin && <FounderOffer className="w-full justify-center text-sm" />}
          </div>

          {error && (
            <div role="alert" className="p-3 bg-red-500/10 border border-red-500/30 text-red-400 text-xs rounded-xl flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          
          <form onSubmit={handleSubmit} className="space-y-4">
            {!isLogin && (
              <>
                <div className="space-y-2">
                  <label htmlFor="auth-name" className="text-xs font-bold text-zinc-500 uppercase">Full Name</label>
                  <input 
                    id="auth-name"
                    type="text"
                    autoComplete="name"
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
              <label htmlFor="auth-email" className="text-xs font-bold text-zinc-500 uppercase">Email Address</label>
              <input 
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={formData.email}
                onChange={e => setFormData({...formData, email: e.target.value})}
                className="w-full bg-black border border-white/10 rounded-xl px-4 py-3 outline-none focus:border-emerald-500 transition-colors" 
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="auth-password" className="text-xs font-bold text-zinc-500 uppercase">Password</label>
                {isLogin
                  ? <Link to="/reset-password" className="text-xs text-emerald-400 hover:text-emerald-300">Forgot password?</Link>
                  : <span className="text-xs text-zinc-500">At least 8 characters</span>}
              </div>
              <input 
                id="auth-password"
                type="password"
                autoComplete={isLogin ? 'current-password' : 'new-password'}
                minLength={isLogin ? undefined : 8}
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
              onClick={() => { setIsLogin(!isLogin); setError(''); }}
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
