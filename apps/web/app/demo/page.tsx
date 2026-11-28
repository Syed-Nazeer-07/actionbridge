import { redirect } from 'next/navigation';

// Preserve old bookmarks without maintaining a separate public demo page.
export default function DemoPage() { redirect('/#platform'); }
