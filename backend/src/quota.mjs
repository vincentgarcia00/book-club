import { keyedDigest, Problem, unavailable } from './protocol.mjs';

export const IDEMPOTENCY_HOURS = 72;
const seconds = ms => Math.floor(ms / 1000);
const memberKey = (key, subject) => keyedDigest(key,'member-key-v1',subject);
const parts = (key, subject, requestId, now) => {
  const member = memberKey(key,subject);
  const day = new Date(now).toISOString().slice(0,10);
  return {requestKey:`request#${member}#${requestId}`, dayKey:`day#${member}#${day}`, expiresAt:seconds(now+IDEMPOTENCY_HOURS*3600_000)};
};
export function duplicateResult(record, digest, now) {
  if (record.digest !== digest) return 'conflict';
  if (record.status === 'pending' && record.abandonAt > seconds(now)) return 'pending';
  return 'already_processed';
}
export function assertQuotaKey(key) {
  if (typeof key !== 'string' || Buffer.byteLength(key) < 32) throw new Error('Request digest key must be at least 32 bytes');
}
export function memoryQuota({key, limit = 20, now = Date.now} = {}) {
  assertQuotaKey(key);
  const requests = new Map();
  const counters = new Map();
  return {
    async reserve(subject, requestId, digest, budget) {
      budget.check();
      const ts = now();
      const ids = parts(key, subject, requestId, ts);
      const prior = requests.get(ids.requestKey);
      if (prior && prior.expiresAt > seconds(ts)) return {kind:duplicateResult(prior,digest,ts)};
      const count = counters.get(ids.dayKey) ?? 0;
      if (count >= limit) return {kind:'limit'};
      counters.set(ids.dayKey,count+1);
      requests.set(ids.requestKey,{digest,status:'pending',expiresAt:ids.expiresAt,abandonAt:seconds(ts+30_000)});
      return {kind:'accepted',key:ids.requestKey,digest};
    },
    async finish(reservation,status,budget) {
      budget?.check();
      const record = requests.get(reservation.key);
      if (record?.status === 'pending' && record.digest === reservation.digest) record.status=status;
    },
    inspect() { return {requests:[...requests.values()], counts:[...counters.values()]}; },
  };
}
const S = value => ({S:value});
const N = value => ({N:String(value)});
const readRecord = value => value ? {digest:value.digest?.S,status:value.status?.S,abandonAt:Number(value.abandonAt?.N)} : null;
export function dynamoQuota({client, commands, table, key, limit = 20, now = Date.now}) {
  assertQuotaKey(key);
  if (!table || !Number.isInteger(limit) || limit <= 0) throw new Error('Invalid quota configuration');
  const send = (cmd,budget) => {
    budget.check();
    return budget.abortable(client.send(cmd,{abortSignal:budget.signal}));
  };
  const get = async (pk,budget) => (await send(new commands.GetItemCommand({TableName:table,Key:{pk:S(pk)},ConsistentRead:true}),budget)).Item;
  return {
    async reserve(subject, requestId, digest, budget) {
      const ts = now();
      const ids = parts(key, subject, requestId, ts);
      const existing = readRecord(await get(ids.requestKey,budget));
      if (existing) return {kind:duplicateResult(existing,digest,ts)};
      for (let attempt=0; attempt<4; attempt++) {
        try {
          await send(new commands.TransactWriteItemsCommand({TransactItems:[
            {Put:{TableName:table,Item:{pk:S(ids.requestKey),digest:S(digest),status:S('pending'),expiresAt:N(ids.expiresAt),abandonAt:N(seconds(ts+30_000))},ConditionExpression:'attribute_not_exists(pk)'}},
            {Update:{TableName:table,Key:{pk:S(ids.dayKey)},UpdateExpression:'SET expiresAt = if_not_exists(expiresAt, :expires) ADD #count :one',ConditionExpression:'attribute_not_exists(#count) OR #count < :limit',ExpressionAttributeNames:{'#count':'count'},ExpressionAttributeValues:{':expires':N(ids.expiresAt),':one':N(1),':limit':N(limit)}}},
          ]}),budget);
          return {kind:'accepted',key:ids.requestKey,digest};
        } catch(e) {
          if (e instanceof Problem) throw e;
          // An in-flight transaction may have won even if the acknowledgement failed.
          // Only this invocation's confirmed successful transaction authorizes model work.
          const duplicate = readRecord(await get(ids.requestKey,budget));
          if (duplicate) return {kind:duplicateResult(duplicate,digest,now())};
          const current = await get(ids.dayKey,budget);
          if (Number(current?.count?.N ?? 0)>=limit) return {kind:'limit'};
          const reasons=e.CancellationReasons?.map(r=>r.Code) ?? [];
          if (e.name !== 'TransactionConflictException' && !(e.name === 'TransactionCanceledException' && (!reasons.length || reasons.some(code=>code === 'TransactionConflict')))) throw unavailable();
          budget.check(100);
          await budget.abortable(new Promise(resolve=>setTimeout(resolve,15+Math.random()*30*(attempt+1))));
        }
      }
      throw unavailable();
    },
    async finish(reservation,status,budget) {
      await send(new commands.UpdateItemCommand({
        TableName:table,Key:{pk:S(reservation.key)},UpdateExpression:'SET #status = :status',
        ConditionExpression:'#status = :pending AND digest = :digest',
        ExpressionAttributeNames:{'#status':'status'},
        ExpressionAttributeValues:{':status':S(status),':pending':S('pending'),':digest':S(reservation.digest)},
      }),budget);
    },
  };
}
