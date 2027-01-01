import type { Metadata } from 'next';
import Link from 'next/link';
import { ContactLink, LegalPage } from '@/components/LegalPage';

export const metadata: Metadata = { title: 'Terms of use | ActionBridge' };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of use" updated="1 January 2027">
      <p>These terms apply when you use the hosted ActionBridge service, run by Syed Nazeer, an individual developer. By creating an account or using it, you agree to them. You must be old enough to agree to a contract where you live.</p>

      <h2>A free early beta</h2>
      <p>The service is free and still being built. It may be slow, change, lose data, stop working or be closed. Not every app has been checked with a real account. Do not rely on it for anything where a failure would cause serious harm, and keep your own copies of what matters.</p>

      <h2>Your account and your actions</h2>
      <ul>
        <li>Keep your password and AI client tokens private. Revoke a token you think has leaked.</li>
        <li>You are responsible for the rules you set, the actions you approve, your automations, and what your AI clients do through your account. Read a request before you approve it.</li>
        <li>Connect only accounts you are allowed to use, and follow the terms of each connected app.</li>
      </ul>

      <h2>Not allowed</h2>
      <ul>
        <li>Breaking the law, sending spam, or harming or deceiving other people.</li>
        <li>Reaching data or systems you have no permission for.</li>
        <li>Attacking, overloading or getting around the limits of the service.</li>
      </ul>
      <p>An account that does this may be suspended or removed.</p>

      <h2>Code and privacy</h2>
      <p>The source code is available under the <a href="https://github.com/Syed-Nazeer-07/actionbridge/blob/main/LICENSE">MIT licence</a>. The <Link href="/privacy">Privacy policy</Link> says how your data is handled.</p>

      <h2>No warranty and limited liability</h2>
      <p>The service is provided as it is, without warranties. To the extent the law allows, I am not liable for lost data, lost profit or other damage arising from its use, including actions performed in your connected apps. Nothing here removes rights the law does not let you give up.</p>

      <h2>Ending and changes</h2>
      <p>You can delete your account at any time in <Link href="/settings">Settings</Link>. These terms may change, with a new date at the top. Questions go to <ContactLink />.</p>
    </LegalPage>
  );
}
