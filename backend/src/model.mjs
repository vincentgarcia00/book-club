import { unavailable } from './protocol.mjs';

const MAX_CONTEXT_BYTES=24_000;
export function bedrockModel({client,ConverseCommand,modelId,projectIdentifier,reportUsage=()=>{}}) {
  if(!modelId) throw new Error('Missing model configuration');
  return {
    async complete({data,system,tools,prior,toolResult,budget}) {
      budget.check(800);
      const encoded=JSON.stringify(data);
      if(Buffer.byteLength(encoded)>MAX_CONTEXT_BYTES) throw unavailable();
      const messages=[{role:'user',content:[{text:encoded}]}];
      if(prior && toolResult) {
        const result=JSON.stringify({records:toolResult.records});
        if(Buffer.byteLength(result)+Buffer.byteLength(encoded)>MAX_CONTEXT_BYTES || !prior.message || prior.message.role!=='assistant') throw unavailable();
        // Put only the single validated call into round two, not model-generated text or extra nested content.
        const call=prior.toolUse[0];
        messages.push({role:'assistant',content:[{toolUse:{toolUseId:call.toolUseId,name:call.name,input:call.input}}]});
        messages.push({role:'user',content:[{toolResult:{toolUseId:toolResult.toolUseId,content:[{json:{records:toolResult.records}}],status:'success'}}]});
      }
      const input={modelId,...(projectIdentifier?{projectIdentifier}:{}),system:[{text:system}],messages,inferenceConfig:{maxTokens:920,temperature:0.2},...(tools?.length?{toolConfig:{tools:tools.map(toolSpec=>({toolSpec}))}}:{})};
      const response=await budget.abortable(client.send(new ConverseCommand(input),{abortSignal:budget.signal}));
      const usage=response.usage??{};
      reportUsage({inputTokens:Number(usage.inputTokens)||0,outputTokens:Number(usage.outputTokens)||0});
      const message=response.output?.message;
      if(!message || !Array.isArray(message.content)) throw unavailable();
      if(!['end_turn','stop_sequence','tool_use'].includes(response.stopReason??'end_turn')) throw unavailable();
      return {message,text:message.content.map(x=>x.text??'').join('\n'),toolUse:message.content.flatMap(x=>x.toolUse?[x.toolUse]:[])};
    },
  };
}
