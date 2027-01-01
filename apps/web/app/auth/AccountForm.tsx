'use client';

import { Eye, EyeOff, LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { ApiClientError, apiFetch, prefetchWorkspaceRoute, rememberSignIn, type VerifiedWorkspaceUser } from '@/lib/api';

const DASHBOARD_PATHS = new Set(['/overview','/integrations','/mcp','/explorer','/approvals','/workflows','/activity','/settings','/oauth/consent']);

function safeDestination(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020]/.test(value)) return '/overview';
  try {
    const parsed = new URL(value, 'https://actionbridge.invalid');
    if (parsed.origin !== 'https://actionbridge.invalid' || !DASHBOARD_PATHS.has(parsed.pathname)) return '/overview';
    return parsed.pathname + parsed.search + parsed.hash;
  } catch { return '/overview'; }
}

type AuthQuery = { mode: string | null; next: string | null; googleError: string | null };

export function AccountForm({ initialQuery }: { initialQuery: AuthQuery }) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const signup = query.mode === 'signup';
  const destination = safeDestination(query.next);
  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery.mode, initialQuery.next, initialQuery.googleError]);
  useEffect(() => {
    const syncLocation = () => {
      const params = new URLSearchParams(window.location.search);
      setQuery({mode:params.get('mode'),next:params.get('next'),googleError:params.get('google_error')});
    };
    window.addEventListener('popstate', syncLocation);
    return () => window.removeEventListener('popstate', syncLocation);
  }, []);
  const [name,setName] = useState('');
  const [email,setEmail] = useState('');
  const [password,setPassword] = useState('');
  const [showPassword,setShowPassword] = useState(false);
  const [error,setError] = useState<string|null>(null);
  const [submitting,setSubmitting] = useState(false);
  const [google,setGoogle] = useState<{enabled:boolean;origin:string|null}|null>(null);
  const [googleBusy,setGoogleBusy] = useState(false);
  useEffect(()=>{let active=true;apiFetch<{enabled:boolean;origin:string|null}>('/api/auth/google/status').then(value=>{if(active)setGoogle(value)}).catch(()=>{if(active)setGoogle({enabled:false,origin:null})});return()=>{active=false}},[]);
  const [canReset,setCanReset] = useState(false);
  useEffect(()=>{let active=true;apiFetch<{enabled:boolean}>('/api/auth/email').then(value=>{if(active)setCanReset(value.enabled)}).catch(()=>{});return()=>{active=false}},[]);
  const googleError = query.googleError;
  const googleMessages: Record<string,string> = {expired:'Google sign-in expired. Please try again.',cancelled:'Google sign-in was cancelled.',account_exists:'An account with this email already exists. Sign in using your password.',failed:'Google sign-in could not be completed. Please try again.',busy:'Too many new accounts right now. Try again later.'};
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
    setQuery({mode:nextSignup?'signup':'signin',next:query.get('next'),googleError:null});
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
      const result = await apiFetch<{ user: VerifiedWorkspaceUser; csrfToken: string }>(signup ? '/api/auth/register' : '/api/auth/login', {
        method:'POST',
        body:JSON.stringify(signup ? { name:name.trim(), email:email.trim(), password } : { email:email.trim(), password }),
      });
      setPassword('');
      setShowPassword(false);
      rememberSignIn(result);
      prefetchWorkspaceRoute(destination.split(/[?#]/, 1)[0]);
      router.replace(destination);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to connect. Please try again.');
      pending.current = false;
      setSubmitting(false);
    }
  }

  async function continueGoogle() {
    if(pending.current || !google?.enabled || !google.origin) return;
    if(window.location.origin!==google.origin) {
      const query=new URLSearchParams({mode:signup?'signup':'signin',next:destination});
      window.location.assign(google.origin+'/auth?'+query.toString());
      return;
    }
    pending.current=true;setSubmitting(true);setGoogleBusy(true);setError(null);setPassword('');
    try {
      const result=await apiFetch<{authorizeUrl:string}>('/api/auth/google/start',{method:'POST',body:JSON.stringify({mode:signup?'signup':'signin',next:destination})});
      const url=new URL(result.authorizeUrl);
      if(url.origin!=='https://accounts.google.com' || url.pathname!=='/o/oauth2/v2/auth') throw Error('Invalid Google authorization URL');
      window.location.assign(url.toString());
    } catch(err) {
      setError(err instanceof ApiClientError?err.message:'Unable to start Google sign-in.');
      pending.current=false;setSubmitting(false);setGoogleBusy(false);
    }
  }

  const prefix = signup ? 'reg' : 'login';
  return <AuthFrame mode={signup?'signup':'signin'}>
    <div className="ab-account-switch" role="group" aria-label="Authentication mode">
      <button type="button" aria-pressed={!signup} aria-label="Switch to sign in" disabled={submitting} onClick={()=>switchMode(false)}>Sign in</button>
      <button type="button" aria-pressed={signup} aria-label="Switch to sign up" disabled={submitting} onClick={()=>switchMode(true)}>Sign up</button>
    </div>
    <div className="ab-account-heading">
      <h1 ref={heading}>{signup ? 'Create your ActionBridge account' : 'Sign in to ActionBridge'}</h1>
      <p>{signup ? 'Then connect your first app.' : 'Welcome back to your workspace.'}</p>
    </div>
    {(error || (googleError && googleMessages[googleError])) && <div role="alert" className="ab-account-error">{error || (googleError && googleMessages[googleError])}</div>}
    <button type="button" className="ab-google-button" disabled={submitting||!google?.enabled} onClick={continueGoogle}>
      {googleBusy ? <LoaderCircle size={18} className="ab-account-spinner"/> : <svg viewBox="0 0 48 48" width="19" height="19" aria-hidden="true"><path fill="#4285F4" d="M43.6 24.5c0-1.5-.1-3-.4-4.4H24v8.3h11a9.4 9.4 0 0 1-4.1 6.2v5.4h6.7c3.9-3.6 6-8.8 6-15.5Z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.7-5.4c-1.9 1.3-4.2 2-6.8 2-5.3 0-9.8-3.6-11.4-8.4H5.7v5.6A20 20 0 0 0 24 44Z"/><path fill="#FBBC05" d="M12.6 27.3a12 12 0 0 1 0-7.6V14H5.7a20 20 0 0 0 0 18l6.9-4.7Z"/><path fill="#EA4335" d="M24 12.3c3 0 5.6 1 7.7 3l5.8-5.8A19.5 19.5 0 0 0 24 4 20 20 0 0 0 5.7 14l6.9 5.7C14.2 15 18.7 12.3 24 12.3Z"/></svg>}
      {googleBusy?'Connecting…':'Continue with Google'}
    </button>
    {google && !google.enabled && <p className="ab-google-note">Google sign-in is not configured yet.</p>}
    <div className="ab-google-divider"><span>or continue with email</span></div>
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
          {!signup && canReset && <p className="ab-account-hint"><Link href="/forgot-password">Forgot your password?</Link></p>}
        </div>
        <button type="submit" className="ab-primary-button ab-account-submit" disabled={submitting}>{submitting&&!googleBusy?<><LoaderCircle size={17} className="ab-account-spinner"/>{signup?'Creating account…':'Signing in…'}</>:(signup?'Create account':'Sign in')}</button>
      </fieldset>
    </form>
  </AuthFrame>;
}

