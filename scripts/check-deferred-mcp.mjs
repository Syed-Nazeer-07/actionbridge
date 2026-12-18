// The MCP SDK must not be resolved while ordinary API modules are loaded.
// This is a module-graph regression guard; it is not a latency guarantee.
import { registerHooks } from 'node:module';
const resolved=new Set();
const hook=registerHooks({resolve(specifier,context,nextResolve){
  const result=nextResolve(specifier,context);
  if(specifier.startsWith('@modelcontextprotocol/')||result.url.includes('/node_modules/@modelcontextprotocol/'))resolved.add(specifier);
  return result;
}});
const started=performance.now();
try{
  await import('../apps/api/dist/app.js');
  if(resolved.size)throw new Error('MCP SDK was loaded during API module evaluation: '+[...resolved].join(', '));
  console.log('Deferred MCP module graph verified in '+Math.round(performance.now()-started)+' ms (not a hosted startup measurement).');
}finally{hook.deregister();}
