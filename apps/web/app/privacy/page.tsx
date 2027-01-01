import type { Metadata } from 'next';
import Link from 'next/link';
import { ContactLink, LegalPage } from '@/components/LegalPage';

export const metadata: Metadata = { title: 'Privacy policy | ActionBridge' };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy" updated="1 January 2027">
      <p>ActionBridge is an early beta run by Syed Nazeer, an individual developer. It lets AI clients use your apps under rules you set. This page says what it stores, why, and who else handles it. Questions and requests go to <ContactLink />.</p>

      <h2>What is stored</h2>
      <ul>
        <li><strong>Your account:</strong> name, email address and a hash of your password. With Google sign-in: your Google account ID, email address and name, and no password.</li>
        <li><strong>Sign-in sessions:</strong> IP address, browser identification and times of use.</li>
        <li><strong>Connected apps:</strong> the access tokens or keys for each app, encrypted; the account name, ID or email; and the permissions granted. Your AI clients never receive these tokens or keys.</li>
        <li><strong>Settings:</strong> AI client tokens (stored as hashes), rules, automations, custom server addresses, saved keys for requests, and where to send notifications.</li>
        <li><strong>Approval requests:</strong> the full content of each action waiting for your decision, such as the text of a message, with recognised secrets hidden.</li>
        <li><strong>Activity records:</strong> which action ran, when, its result, and a shortened summary of what was sent and received. This can include content from your apps.</li>
        <li><strong>Automation history:</strong> the data that started each run and the result of each step.</li>
      </ul>

      <h2>How it is used</h2>
      <p>Only to run the service: signing you in, carrying out the actions you or your automations ask for, asking for your approval, showing you what happened, sending account and approval messages, and preventing abuse. Your data is not sold, not used for advertising and not used to train AI models. There is no advertising or analytics tracking.</p>
      <p>I do not read the content of your data unless you ask me for help with it, or it is necessary for security or required by law.</p>

      <h2>Who else handles it</h2>
      <ul>
        <li><strong>Hosting:</strong> Vercel (website), Render (server), Supabase (database, in Singapore) and a hosted Redis service (job queue).</li>
        <li><strong>Email:</strong> an email delivery service (Resend or Brevo) for sign-up confirmation and password reset.</li>
        <li><strong>The apps you connect:</strong> actions are sent to them under their own terms and privacy policies. Custom servers and web addresses you add receive what you send to them.</li>
        <li><strong>Your AI client:</strong> results are returned to it, and its provider handles them under its own policy.</li>
        <li><strong>Notifications:</strong> if you turn them on, a summary of the waiting action goes to your Telegram or Slack chat.</li>
      </ul>
      <p>Data may also be disclosed where the law requires it.</p>

      <h2>Google user data</h2>
      <p>ActionBridge&apos;s use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements. Google data is used only to carry out the actions you ask for. It is passed only to your AI client, your notification chat if you set one, and the apps you choose in your own automations.</p>
      <p>The YouTube features use YouTube API Services. By using them you also agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>, and Google&apos;s <a href="https://policies.google.com/privacy">Privacy Policy</a> applies. You can remove ActionBridge&apos;s access at any time from your <a href="https://security.google.com/settings">Google security settings</a>.</p>

      <h2>How long it is kept</h2>
      <ul>
        <li>Activity records and approval requests are deleted after 90 days.</li>
        <li>Expired sessions and sign-in records are removed automatically.</li>
        <li>Everything else is kept until you remove it or delete your account.</li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>Disconnect an app on the <Link href="/integrations">Apps</Link> page. Its stored tokens are deleted.</li>
        <li>Delete an automation to delete its run history.</li>
        <li>Delete your account in <Link href="/settings">Settings</Link>. This removes the account and its stored data and cannot be undone. Where an app supports it, ActionBridge also asks the app to revoke its access.</li>
        <li>To get a copy of your data, correct it or ask anything else, write to <ContactLink />.</li>
      </ul>
      <p>Hosting providers keep their own server logs and copies under their own policies.</p>

      <h2>Cookies and browser storage</h2>
      <p>Cookies are used only to keep you signed in and to protect sign-in and forms. Your browser also stores your theme, layout and unsaved automation drafts.</p>

      <h2>Security</h2>
      <p>Tokens and keys are encrypted, and connections use HTTPS. No service can promise complete security, and ActionBridge has not had an independent security assessment.</p>

      <h2>Changes</h2>
      <p>This page is updated when what the service does changes, with a new date at the top.</p>
    </LegalPage>
  );
}
