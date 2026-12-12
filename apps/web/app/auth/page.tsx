import { AccountForm } from './AccountForm';

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | null {
  return typeof value === 'string' ? value : value?.[0] ?? null;
}

export default async function AuthPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  return <AccountForm initialQuery={{
    mode: first(params.mode),
    next: first(params.next),
    googleError: first(params.google_error),
  }}/>;
}
