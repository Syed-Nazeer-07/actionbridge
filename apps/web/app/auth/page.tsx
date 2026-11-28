'use client';

import { ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { ApiClientError, apiFetch } from '@/lib/api';

const DASHBOARD_PATHS = new Set(['/overview','/integrations','/mcp','/explorer','/approvals','/workflows','/activity','/settings']);

function safeDestination(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020]/.test(value)) return '/overview';
  try {
    const parsed = new URL(value, 'https://actionbridge.invalid');
    if (parsed.origin !== 'https://actionbridge.invalid' || !DASHBOARD_PATHS.has(parsed.pathname)) return '/overview';
    return parsed.pathname + parsed.search + parsed.hash;
  } catch { return '/overview'; }
}

function AccountForm() {
  const router = useRouter();
  const params = useSearchParams();
  const signup = params.get('mode') === 'signup';
  const destination = safeDestination(params.get('next'));
  const [name,setName] = useState('');
  const [email,setEmail] = useState('');
  const [password,setPassword] = useState('');
  const [showPassword,setShowPassword] = useState(false);
  const [error,setError] = useState<string|null>(null);
  const [submitting,setSubmitting] = useState(false);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const priorMode = useRef(signup);

  // Never retain a password or error across an auth mode change.
  useEffect(() => {
    if (priorMode.current !== signup) {
      priorMode.current = signup;
      setPassword('');
      setShowPassword(false);
      setError(null);
    }
  }, [signup]);

  function switchMode(nextSignup: boolean) {
    if (pending.current || nextSignup === signup) return;
    setPassword('');
    setShowPassword(false);
    setError(null);
    const query = new URLSearchParams({ mode: nextSignup ? 'signup' : 'signin' });
    if (destination !== '/overview') query.set('next', destination);
    window.history.replaceState(null, '', '/auth?' + query.toString());
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending.current) return;
    if (signup && !name.trim()) { setError('Enter your full name.'); return; }
    pending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch(signup ? '/api/auth/register' : '/api/auth/login', {
        method:'POST',
        body:JSON.stringify(signup ? { name:name.trim(), email:email.trim(), password } : { email:email.trim(), password }),
      });
      setPassword('');
      setShowPassword(false);
      router.replace(destination);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to connect. Please try again.');
      pending.current = false;
      setSubmitting(false);
    }
  }

  const prefix = signup ? 'reg' : 'login';
  return <AuthFrame>
    <div className="ab-account-switch" role="group" aria-label="Authentication mode">
      <button type="button" aria-pressed={!signup} aria-label="Switch to sign in" disabled={submitting} onClick={()=>switchMode(false)}>Sign in</button>
      <button type="button" aria-pressed={signup} aria-label="Switch to sign up" disabled={submitting} onClick={()=>switchMode(true)}>Sign up</button>
    </div>
    <div className="ab-account-heading" key={String(signup)}>
      <h1 ref={heading}>{signup ? 'Create your ActionBridge account' : 'Sign in to ActionBridge'}</h1>
      <p>{signup ? 'Start connecting your tools.' : 'Welcome back to your workspace.'}</p>
    </div>
    {error && <div role="alert" className="ab-account-error">{error}</div>}
    <form onSubmit={submit} className="ab-account-form" aria-label={signup?'Create account':'Sign in'} aria-busy={submitting}>
      <fieldset disabled={submitting}>
        {signup && <div className="ab-account-field ab-account-name">
          <label htmlFor="reg-name">Full name</label>
          <input id="reg-name" name="name" autoComplete="name" type="text" required maxLength={120} value={name} onChange={e=>setName(e.target.value)} placeholder="Your name"/>
        </div>}
        <div className="ab-account-field">
          <label htmlFor={prefix+'-email'}>Email address</label>
          <input id={prefix+'-email'} name="email" type="email" autoComplete="email" required maxLength={255} value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com"/>
        </div>
        <div className="ab-account-field">
          <label htmlFor={prefix+'-password'}>Password</label>
          <div className="ab-account-password">
            <input id={prefix+'-password'} key={prefix+'-password'} name="password" type={showPassword?'text':'password'} autoComplete={signup?'new-password':'current-password'} required minLength={signup?8:1} maxLength={200} aria-describedby={signup?'password-hint':undefined} value={password} onChange={e=>setPassword(e.target.value)} placeholder={signup?'Create a password':'Enter your password'}/>
            <button type="button" className="ab-password-toggle" aria-label={showPassword?'Hide password':'Show password'} onClick={()=>setShowPassword(v=>!v)}>{showPassword?<EyeOff size={17}/>:<Eye size={17}/>}</button>
          </div>
          {signup && <p id="password-hint" className="ab-account-hint">Use at least 8 characters.</p>}
        </div>
        <button type="submit" className="ab-primary-button ab-account-submit" disabled={submitting}>{submitting?<><LoaderCircle size={17} className="ab-account-spinner"/>{signup?'Creating account…':'Signing in…'}</>:<>{signup?'Create account':'Sign in'}<ArrowRight size={17}/></>}</button>
      </fieldset>
    </form>
    <div className="ab-account-secure"><LockKeyhole size={14}/> Secure account access</div>
  </AuthFrame>;
}

export default function AuthPage() {
  return <Suspense fallback={<AuthFrame><p role="status" className="text-sm text-[var(--ab-muted-text)]">Loading account access…</p></AuthFrame>}><AccountForm/></Suspense>;
}
