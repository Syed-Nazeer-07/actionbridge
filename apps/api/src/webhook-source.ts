import { AppError } from '@actionbridge/shared';

// Resource identity is compared exactly, never by repository/display name.
// Signed source authorization is separately enforced by the operator binding.
export function webhookResourceId(value:unknown):string {
  if (typeof value==='string' && value.length>0 && value.length<=64) return value;
  if (typeof value==='number' && Number.isSafeInteger(value) && value>0) return String(value);
  return '';
}

export function matchesWebhookFilter(filter:unknown,actual:unknown):boolean {
  // Legacy workflows without a filter retain their existing owner-bound scope.
  if (filter===undefined) return true;
  const expected=webhookResourceId(filter), received=webhookResourceId(actual);
  return expected!=='' && received!=='' && expected===received;
}

export function validateWebhookSource(triggerType:string,config:Record<string,unknown>):void {
  const fail = (field:string)=>{throw new AppError({code:'VALIDATION_ERROR',statusCode:400,safeMessage:'Invalid webhook source filter: '+field+'.'});};
  const check=(field:string,pattern:RegExp)=>{
    if (config[field]!==undefined && (typeof config[field]!=='string' || !pattern.test(config[field] as string))) fail(field);
  };
  if (triggerType==='webhook_github') {
    if(config.sourceMode!==undefined&&config.sourceMode!=='operator'&&config.sourceMode!=='registered') fail('sourceMode');
    if(config.sourceMode==='registered'&&config.event!=='issues') fail('registered source requires event=issues');
    check('repositoryId',/^[1-9][0-9]{0,19}$/);
    check('event',/^[a-z0-9_]{1,64}$/);
    check('action',/^[a-z0-9_]{1,64}$/);
  } else if(triggerType==='webhook_slack') {
    check('teamId',/^T[A-Z0-9]{1,63}$/);
    check('channelId',/^[CGD][A-Z0-9]{1,63}$/);
    check('eventType',/^[a-z0-9_]{1,64}$/);
  }
}
