// Presentation metadata; the API registry remains authoritative for capabilities.
export const PROVIDERS = [
  { id:'youtube', name:'YouTube', category:'Media' },
  { id:'github', name:'GitHub', category:'Development' },
  { id:'notion', name:'Notion', category:'Productivity' },
  { id:'slack', name:'Slack', category:'Communication' },
  { id:'google-calendar', name:'Google Calendar', category:'Productivity' },
  { id:'discord', name:'Discord', category:'Communication' },
  { id:'todoist', name:'Todoist', category:'Productivity' },
  { id:'google-drive', name:'Google Drive', category:'Productivity' },
  { id:'vercel', name:'Vercel', category:'Development' },
  { id:'netlify', name:'Netlify', category:'Development' },
  { id:'railway', name:'Railway', category:'Development' },
  { id:'linear', name:'Linear', category:'Development' },
  { id:'trello', name:'Trello', category:'Productivity' },
  { id:'jira', name:'Jira', category:'Productivity' },
  { id:'gmail', name:'Gmail', category:'Communication' },
  { id:'outlook', name:'Outlook', category:'Communication' },
] as const;
export const providerName = (id:string) => PROVIDERS.find(p=>p.id===id)?.name ?? id;
export const providerCategory = (id:string) => PROVIDERS.find(p=>p.id===id)?.category ?? 'Other';
