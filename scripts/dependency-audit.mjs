// Report both runtime and full dependency exposure from the installed lockfile.
// Do not mutate dependency versions or run npm audit fix automatically.
import { spawnSync } from 'node:child_process';
import { readFileSync,writeFileSync } from 'node:fs';

function report(args,label){
  const result=spawnSync(process.platform==='win32'?'npm.cmd':'npm',['audit',...args,'--json'],{encoding:'utf8',maxBuffer:20*1024*1024,timeout:120000});
  let data;
  try{data=JSON.parse(result.stdout??'');}catch{throw new Error('npm audit did not return a usable '+label+' report.');}
  if(result.error||!data.metadata?.vulnerabilities||data.error)throw new Error('npm audit was unavailable for '+label+'.');
  const vulnerabilities=Object.entries(data.vulnerabilities??{}).map(([name,item])=>({
    name,severity:item.severity,isDirect:!!item.isDirect,range:item.range,nodes:item.nodes??[],
    via:(item.via??[]).map(x=>typeof x==='string'?x:{source:x.source,title:x.title,url:x.url,severity:x.severity,range:x.range}),
    fixAvailable:item.fixAvailable,
  }));
  const summary={scope:label,counts:data.metadata.vulnerabilities,vulnerabilities};
  console.log('DEPENDENCY AUDIT '+JSON.stringify(summary));
  return summary;
}
const runtime=report(['--omit=dev'],'runtime'),full=report([],'full');
const lock=JSON.parse(readFileSync('package-lock.json','utf8'));
const packages=Object.entries(lock.packages??{}).filter(([name])=>name.includes('node_modules/')).map(([path,entry])=>({
  path,version:entry.version??null,license:entry.license??null,dev:!!entry.dev,
}));
const unknownLicense=packages.filter(x=>!x.license).length;
console.log('LICENSE INVENTORY: '+packages.length+' locked package entries; '+unknownLicense+' missing license metadata. Manual review required.');
writeFileSync('dependency-audit.json',JSON.stringify({runtime,full,licenseInventory:packages,unknownLicense},null,2)+'\n');
// Advisory findings are visible in verification logs and release artifacts.
// Report mode allows a remediation PR to establish a baseline; a measured
// vulnerability is not a security pass. Tool/report failure above is fatal.
