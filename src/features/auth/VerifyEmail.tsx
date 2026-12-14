import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, XCircle, MailCheck, Loader2 } from 'lucide-react';
import { apiFetch } from '../../api/apiFetch';
import { useAuth } from '../../context/AuthContext';

/**
 * Email verification confirm page (route: /verify-email).
 * Opened from the link in the signup email (?token=…). Non-blocking: users can
 * already use the site; this just confirms the address. With no token it shows a
 * "check your inbox" state and a resend button for logged-in users.
 */
type State = 'verifying' | 'success' | 'error' | 'idle';

export const VerifyEmail = () => {
  const [params] = useSearchParams();
  const { user, refreshUser } = useAuth();
  const token = params.get('token');
  const [state, setState] = useState<State>(token ? 'verifying' : 'idle');
  const [message, setMessage] = useState('');
  const [resent, setResent] = useState(false);
  const ran = useRef(false);

  useEffect(() => {
    if (!token || ran.current) return;
    ran.current = true;
    (async () => {
      try {
        await apiFetch('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) });
        setState('success');
        try { await refreshUser(); } catch { /* ignore */ }
      } catch (e: any) {
        setState('error');
        setMessage(e?.message || 'This verification link is invalid or has already been used.');
      }
    })();
  }, [token, refreshUser]);

  const resend = async () => {
    try {
      await apiFetch('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({}) });
      setResent(true);
    } catch {
      setResent(true); // avoid leaking account state; always show the same confirmation
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center px-4">
      <div className="w-full max-w-md bg-zinc-900 border border-white/10 rounded-3xl p-8 text-center space-y-4">
        {state === 'verifying' && (
          <>
            <Loader2 className="mx-auto text-emerald-400 animate-spin" size={40} />
            <h1 className="text-2xl font-black">Confirming your email…</h1>
            <p className="text-zinc-400 text-sm">One moment.</p>
          </>
        )}

        {state === 'success' && (
          <>
            <CheckCircle2 className="mx-auto text-emerald-400" size={44} />
            <h1 className="text-2xl font-black">Email confirmed</h1>
            <p className="text-zinc-400 text-sm">Thanks{user?.name ? `, ${user.name}` : ''} — your email is verified and your account is secured.</p>
            <Link to={user ? '/dashboard' : '/signin'} className="inline-block mt-2 px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-black font-black transition-colors">
              {user ? 'Go to dashboard' : 'Sign in'}
            </Link>
          </>
        )}

        {state === 'error' && (
          <>
            <XCircle className="mx-auto text-red-400" size={44} />
            <h1 className="text-2xl font-black">Link not valid</h1>
            <p className="text-zinc-400 text-sm">{message}</p>
            {user ? (
              resent
                ? <p className="text-emerald-400 text-sm font-bold">A new confirmation email is on its way.</p>
                : <button onClick={resend} className="mt-2 px-6 py-3 rounded-2xl bg-white/10 hover:bg-white/20 font-bold transition-colors">Send a new link</button>
            ) : (
              <Link to="/signin" className="inline-block mt-2 px-6 py-3 rounded-2xl bg-white/10 hover:bg-white/20 font-bold transition-colors">Sign in</Link>
            )}
          </>
        )}

        {state === 'idle' && (
          <>
            <MailCheck className="mx-auto text-emerald-400" size={44} />
            <h1 className="text-2xl font-black">Check your inbox</h1>
            <p className="text-zinc-400 text-sm">We sent a confirmation link to your email. Click it to verify your address. You can keep using SonicStream in the meantime.</p>
            {user && (
              resent
                ? <p className="text-emerald-400 text-sm font-bold">Sent — check your inbox.</p>
                : <button onClick={resend} className="mt-2 px-6 py-3 rounded-2xl bg-white/10 hover:bg-white/20 font-bold transition-colors">Resend the email</button>
            )}
            <div>
              <Link to={user ? '/dashboard' : '/'} className="text-xs text-zinc-500 hover:text-zinc-300 underline">{user ? 'Back to dashboard' : 'Back home'}</Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default VerifyEmail;
