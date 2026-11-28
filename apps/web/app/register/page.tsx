import { redirect } from 'next/navigation';

export default async function LegacyAuthPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  const params = new URLSearchParams({ mode: 'signup' });
  if (typeof next === 'string') params.set('next', next);
  redirect('/auth?' + params.toString());
}
