// Presentation metadata; the API registry remains authoritative for capabilities.
// tests/integration/provider-directory.test.ts fails if the counts drift from it.
export const PROVIDERS = [
  { id:'youtube', name:'YouTube', category:'Media', read:12, write:5, connect:'Google sign-in or API key', examples:{ read:['Search videos','Compare videos','Top videos analytics'], write:['Update a video','Reply to a comment'] } },
  { id:'github', name:'GitHub', category:'Development', read:14, write:8, connect:'OAuth, GitHub App or token', examples:{ read:['Inspect PRs & files','List workflow runs','List releases'], write:['Create a PR','Submit PR review'] } },
  { id:'notion', name:'Notion', category:'Productivity', read:7, write:5, connect:'OAuth or token', examples:{ read:['Inspect databases','List blocks & comments'], write:['Create a page','Add a comment'] } },
  { id:'slack', name:'Slack', category:'Communication', read:7, write:4, connect:'OAuth or bot token', examples:{ read:['Read threads','Search messages','List workspace users'], write:['Send a message','Add reaction'] } },
  { id:'google-calendar', name:'Google Calendar', category:'Productivity', read:8, write:4, connect:'Google sign-in', examples:{ read:['Upcoming events','Check availability','Detect conflicts'], write:['Create an event','Quick-add event'] } },
  { id:'discord', name:'Discord', category:'Communication', read:5, write:4, connect:'Bot token', examples:{ read:['Read messages','List active threads'], write:['Send a message','Create a thread'] } },
  { id:'todoist', name:'Todoist', category:'Productivity', read:5, write:5, connect:'API token', examples:{ read:['List tasks & sections','List labels'], write:['Create/update a task','Reopen task'] } },
  { id:'google-drive', name:'Google Drive', category:'Productivity', read:7, write:8, connect:'Google sign-in', examples:{ read:['Read text files','Read Sheets ranges','List permissions'], write:['Move or copy file','Share with user'] } },
  { id:'vercel', name:'Vercel', category:'Development', read:5, write:1, connect:'API token', examples:{ read:['List deployments','Deployment logs'], write:['Redeploy deployment'] } },
  { id:'netlify', name:'Netlify', category:'Development', read:4, write:1, connect:'API token', examples:{ read:['List sites & deploys','Inspect deploy'], write:['Trigger build'] } },
  { id:'railway', name:'Railway', category:'Development', read:3, write:1, connect:'API token', examples:{ read:['Inspect projects','List deployments'], write:['Redeploy deployment'] } },
  { id:'linear', name:'Linear', category:'Development', read:3, write:2, connect:'API key', examples:{ read:['List teams & issues','Get issue'], write:['Create an issue','Update an issue'] } },
  { id:'trello', name:'Trello', category:'Productivity', read:3, write:2, connect:'Key and token', examples:{ read:['List boards & lists','List cards'], write:['Create a card','Move a card'] } },
  { id:'jira', name:'Jira', category:'Productivity', read:3, write:2, connect:'Scoped API token', examples:{ read:['Search issues (JQL)','Get issue'], write:['Create an issue','Add comment'] } },
  { id:'gmail', name:'Gmail', category:'Communication', read:6, write:2, connect:'Google sign-in', examples:{ read:['List messages & threads','Inspect headers'], write:['Send an email','Reply to thread'] } },
  { id:'outlook', name:'Outlook', category:'Communication', read:5, write:0, connect:'Microsoft sign-in', examples:{ read:['List messages & folders','Search headers'], write:[] } },
  { id:'telegram', name:'Telegram', category:'Communication', read:3, write:3, connect:'Bot token', examples:{ read:['List chats','Inspect chat'], write:['Send message','Edit or pin message'] } },
  { id:'supabase', name:'Supabase', category:'Development', read:4, write:2, connect:'Personal access token', examples:{ read:['List projects','Check project health','List edge functions'], write:['Pause project','Restore project'] } },
  { id:'render', name:'Render', category:'Development', read:4, write:2, connect:'API key', examples:{ read:['List services','List deploys','Inspect deploy'], write:['Trigger deploy','Restart service'] } },
  { id:'google-docs', name:'Google Docs', category:'Productivity', read:2, write:3, connect:'Google sign-in', examples:{ read:['List Google Docs','Read document text'], write:['Create document','Append or replace text'] } },
  { id:'spotify', name:'Spotify', category:'Media', read:3, write:2, connect:'Spotify sign-in', examples:{ read:['Get playback state','List playlists','Search tracks'], write:['Create playlist','Add tracks'] } },
  { id:'microsoft-teams', name:'Microsoft Teams', category:'Communication', read:3, write:1, connect:'Microsoft sign-in', examples:{ read:['List joined Teams','List channels','Read messages'], write:['Send channel message'] } },
  { id:'gitlab', name:'GitLab', category:'Development', read:4, write:2, connect:'Personal access token', examples:{ read:['List projects','List merge requests','List CI/CD pipelines'], write:['Create issue','Trigger pipeline'] } },
  { id:'google-meet', name:'Google Meet', category:'Communication', read:2, write:1, connect:'Google sign-in', examples:{ read:['Get Meet space','List conference records'], write:['Create meeting space'] } },
  { id:'dropbox', name:'Dropbox', category:'Productivity', read:2, write:2, connect:'Dropbox sign-in or token', examples:{ read:['List folder','Search files'], write:['Create folder','Create shared link'] } },
  { id:'asana', name:'Asana', category:'Productivity', read:3, write:2, connect:'Personal access token', examples:{ read:['List workspaces','List projects','List tasks'], write:['Create task','Complete task'] } },
  { id:'figma', name:'Figma', category:'Development', read:3, write:1, connect:'Personal access token', examples:{ read:['Inspect design file','List comments','List project files'], write:['Post comment'] } },
  { id:'google-forms', name:'Google Forms', category:'Productivity', read:2, write:1, connect:'Google sign-in', examples:{ read:['Get form details','List responses'], write:['Create form'] } },
  { id:'zoom', name:'Zoom', category:'Communication', read:2, write:1, connect:'Zoom sign-in', examples:{ read:['List meetings','Get meeting details'], write:['Create meeting'] } },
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
