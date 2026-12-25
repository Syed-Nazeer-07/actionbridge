// Presentation metadata; the API registry remains authoritative for capabilities.
// tests/integration/provider-directory.test.ts fails if the counts drift from it.
export const PROVIDERS = [
  { id:'youtube', name:'YouTube', category:'Media', read:9, write:4, connect:'Google sign-in or API key', examples:{ read:['Search videos','Channel analytics','List comments'], write:['Update a video','Post a comment'] } },
  { id:'github', name:'GitHub', category:'Development', read:7, write:3, connect:'OAuth, GitHub App or token', examples:{ read:['List repositories','Search issues','Read a file'], write:['Create an issue','Create a branch'] } },
  { id:'notion', name:'Notion', category:'Productivity', read:3, write:3, connect:'OAuth or token', examples:{ read:['Search pages','Query a data source'], write:['Create a page','Append blocks'] } },
  { id:'slack', name:'Slack', category:'Communication', read:4, write:1, connect:'OAuth or bot token', examples:{ read:['List conversations','Read messages','Search messages'], write:['Send a message'] } },
  { id:'google-calendar', name:'Google Calendar', category:'Productivity', read:4, write:3, connect:'Google sign-in', examples:{ read:['Upcoming events','Check availability'], write:['Create an event','Delete an event'] } },
  { id:'discord', name:'Discord', category:'Communication', read:3, write:1, connect:'Bot token', examples:{ read:['List servers','List channels'], write:['Send a message'] } },
  { id:'telegram', name:'Telegram', category:'Communication', read:1, write:1, connect:'Bot token', examples:{ read:['List chats'], write:['Send a message'] } },
  { id:'todoist', name:'Todoist', category:'Productivity', read:3, write:2, connect:'API token', examples:{ read:['List projects','List tasks'], write:['Create a task','Complete a task'] } },
  { id:'google-drive', name:'Google Drive', category:'Productivity', read:4, write:5, connect:'Google sign-in', examples:{ read:['List app files','Outline a doc'], write:['Add a spreadsheet row','Create a text file'] } },
  { id:'vercel', name:'Vercel', category:'Development', read:1, write:0, connect:'API token', examples:{ read:['List projects'], write:[] } },
  { id:'netlify', name:'Netlify', category:'Development', read:1, write:0, connect:'API token', examples:{ read:['List sites'], write:[] } },
  { id:'railway', name:'Railway', category:'Development', read:1, write:0, connect:'API token', examples:{ read:['List projects'], write:[] } },
  { id:'linear', name:'Linear', category:'Development', read:1, write:0, connect:'API key', examples:{ read:['List teams'], write:[] } },
  { id:'trello', name:'Trello', category:'Productivity', read:1, write:0, connect:'Key and token', examples:{ read:['List boards'], write:[] } },
  { id:'jira', name:'Jira', category:'Productivity', read:1, write:0, connect:'Scoped API token', examples:{ read:['List projects'], write:[] } },
  { id:'gmail', name:'Gmail', category:'Communication', read:1, write:1, connect:'Google sign-in', examples:{ read:['List labels'], write:['Send an email'] } },
  { id:'outlook', name:'Outlook', category:'Communication', read:1, write:0, connect:'Microsoft sign-in', examples:{ read:['List folders'], write:[] } },
] as const;

export const ACTION_COUNT = PROVIDERS.reduce((sum, p) => sum + p.read + p.write, 0);
export const providerName = (id:string) => {
  if (id === 'http') return 'HTTP request';
  const known = PROVIDERS.find(p=>p.id===id)?.name;
  if (known || !id.startsWith('mcp-')) return known ?? id;
  // An added server's id is `mcp-<name>-<4 characters>`; history outlives the server, so read the name from it.
  const words = id.slice(4).replace(/-[0-9a-f]{4}$/, '').replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
export const providerCategory = (id:string) => PROVIDERS.find(p=>p.id===id)?.category ?? 'Other';
