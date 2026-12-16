import { answerQuestion, projectSources } from './answer.mjs';
import { deadlineFor, inputDigest, invocationId, parseRequest, Problem, replyJson, timedOut, unavailable, verifiedIdentity } from './protocol.mjs';
import { assertQuotaKey } from './quota.mjs';

const eightDays = 8*24*60*60*1000;
function handleReserve(result,requestId) {
  if(result.kind==='duplicate_conflict'||result.kind==='conflict')
    return replyJson(409,{requestId,code:'duplicate_conflict',message:'This request ID was already used for different input. Start a new message.'});
  if(result.kind==='pending') return replyJson(202,{requestId,code:'pending',message:'This message is still processing. Wait a moment before retrying.'},{'Retry-After':'2'});
  if(result.kind==='already_processed') return replyJson(409,{requestId,code:'already_processed',message:'This message was already processed or ended. If its reply isn’t in your chat, start a new message.'});
  if(result.kind==='limit') return replyJson(429,{requestId,code:'daily_limit',message:'You reached your daily chat limit. Try again after midnight UTC.'});
  if(result.kind!=='accepted') throw unavailable();
  return null;
}

export function makeChatHandler({catalog, quota, model, modelForInvocation, digestKey, expectedClientId, deadlineMs=20_000, now=Date.now, log=()=>{}}) {
  assertQuotaKey(digestKey);
  return async (event,context) => {
    const id=invocationId(event,context);
    const begin=performance.now();
    const remaining=context?.getRemainingTimeInMillis?.();
    const budget=deadlineFor(Math.max(1,Math.min(deadlineMs,Number.isFinite(remaining)?remaining-1800:deadlineMs)));
    let requestId,active,version,response,output,processingFailure;
    const usage={inputTokens:0,outputTokens:0,modelCalls:0};
    const useModel=modelForInvocation ? modelForInvocation(delta=>{
      usage.inputTokens+=delta.inputTokens; usage.outputTokens+=delta.outputTokens; usage.modelCalls++;
    }) : model;
    const boundedModel={async complete(args) {
      budget.check(800);
      // At most two model invocations. Never pass client-supplied conversation text.
      output=(output??0)+1;
      if(output>2)throw unavailable();
      return budget.abortable(useModel.complete(args));
    }};
    try {
      const subject=verifiedIdentity(event,expectedClientId);
      const request=parseRequest(event);
      requestId=request.requestId;
      const digest=inputDigest(digestKey,request);
      const reservation=await budget.abortable(quota.reserve(subject,requestId,digest,budget));
      const ended=handleReserve(reservation,requestId);
      if(ended) return response=ended;
      active=reservation;
      const data=await budget.abortable(catalog(budget));
      version=data.version;
      const snapshot=data.snapshot;
      const result=await answerQuestion({catalog:snapshot,request,budget,model:boundedModel});
      budget.check();
      const stale=now()-Date.parse(snapshot.generatedAt)>eightDays;
      return response=replyJson(200,{
        requestId,answer:result.answer,sources:projectSources(snapshot,result),catalogUpdatedAt:snapshot.generatedAt,
        allowSpoilers:result.allowSpoilers,stale,
        ...(stale?{notice:'The catalog has not been refreshed in over eight days. Recent picks or ratings may be missing.'}:{}),
      });
    } catch (error) {
      processingFailure=true;
      const e=error instanceof Problem ? error : budget.signal.aborted || error?.name==='AbortError' ? timedOut() : unavailable();
      return response=replyJson(e.status,{code:e.code,message:e.message,...(requestId?{requestId}:{})});
    } finally {
      if(active) {
        // Terminal bookkeeping only; never restarts model or reads catalog after the
        // application deadline. Keep it bounded within the Lambda termination margin.
        const remaining=context?.getRemainingTimeInMillis?.();
        const bookkeeping=deadlineFor(Math.max(1,Math.min(700,Number.isFinite(remaining)?remaining-150:700)));
        try { await bookkeeping.abortable(quota.finish(active,processingFailure?'failed':'complete',bookkeeping)); } catch { /* retained pending record becomes terminal at abandonAt */ }
      }
      log({invocationId:id,latencyMs:Math.round(performance.now()-begin),status:response?.statusCode??503,catalogVersion:version??null,
        inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,modelCalls:output??0});
    }
  };
}
