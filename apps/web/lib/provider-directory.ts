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
] as const;
export const providerName = (id:string) => PROVIDERS.find(p=>p.id===id)?.name ?? id;
export const providerCategory = (id:string) => PROVIDERS.find(p=>p.id===id)?.category ?? 'Other';
