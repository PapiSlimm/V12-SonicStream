import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import * as sonicAuth from '../../lib/sonicAuth';

/** /reset-password: asks for an email, or for a new password when opened from the emailed link (?token=…). */
export const ResetPassword = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token');
  const [value, setValue] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (token) {
        await sonicAuth.resetPassword(token, value);
        navigate('/', { replace: true });
      } else {
        await sonicAuth.requestPasswordReset(value);
        setSent(true);
      }
    } catch (err: any) {
      setError(err?.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center px-4">
      <div className="w-full max-w-md bg-zinc-900 border border-white/10 rounded-3xl p-8 space-y-5">
        {sent ? (
          <div className="text-center space-y-3" role="status">
            <MailCheck className="mx-auto text-emerald-400" size={44} />
            <h1 className="text-2xl font-black">Check your inbox</h1>
            <p className="text-zinc-400 text-sm">If {value} has an account, a link to set a new password is on its way. It expires in one hour.</p>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <h1 className="text-2xl font-black text-center">{token ? 'Choose a new password' : 'Reset your password'}</h1>
            {error && <p role="alert" className="p-3 bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl">{error}</p>}
            <div className="space-y-2">
              <label htmlFor="reset-value" className="text-sm font-bold text-zinc-400">{token ? 'New password (at least 8 characters)' : 'Your email address'}</label>
              <input
                key={token ? 'password' : 'email'}
                id="reset-value"
                type={token ? 'password' : 'email'}
                autoComplete={token ? 'new-password' : 'email'}
                minLength={token ? 8 : undefined}
                required
                value={value}
                onChange={e => setValue(e.target.value)}
                className="w-full bg-black border border-white/10 rounded-xl px-4 py-3 outline-none focus:border-emerald-500 transition-colors"
              />
            </div>
            <button type="submit" disabled={busy} className="w-full bg-emerald-600 hover:bg-emerald-500 text-white py-4 rounded-xl font-bold disabled:opacity-50">
              {busy ? 'One moment…' : token ? 'Save and sign in' : 'Email me a link'}
            </button>
          </form>
        )}
        <div className="text-center">
          {token && error
            ? <Link to="/reset-password" className="text-sm text-emerald-400 underline">Request a new link</Link>
            : <Link to="/signin" className="text-sm text-zinc-500 hover:text-white">Back to sign in</Link>}
        </div>
      </div>
    </div>
  );
};

export default ResetPassword;
