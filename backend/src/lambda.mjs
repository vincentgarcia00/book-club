import {S3Client,GetObjectCommand} from '@aws-sdk/client-s3';
import {DynamoDBClient,GetItemCommand,TransactWriteItemsCommand,UpdateItemCommand} from '@aws-sdk/client-dynamodb';
import {BedrockRuntimeClient,ConverseCommand} from '@aws-sdk/client-bedrock-runtime';
import {createCatalogLoader,s3Read} from './catalog.mjs';
import {makeChatHandler} from './handler.mjs';
import {bedrockModel} from './model.mjs';
import {dynamoQuota} from './quota.mjs';

let application;
function makeApplication() {
  const cfg=process.env;
  if(!cfg.CATALOG_BUCKET)throw new Error('Missing catalog configuration');
  const digestKey=cfg.REQUEST_DIGEST_KEY;
  const s3=new S3Client({maxAttempts:2});
  const db=new DynamoDBClient({maxAttempts:1});
  const bedrock=new BedrockRuntimeClient({region:cfg.BEDROCK_REGION??cfg.AWS_REGION??'us-east-2',maxAttempts:1});
  const catalog=createCatalogLoader({read:s3Read({client:s3,GetObjectCommand,bucket:cfg.CATALOG_BUCKET,key:cfg.CATALOG_KEY??'catalog/current.json'})});
  const quota=dynamoQuota({client:db,commands:{GetItemCommand,TransactWriteItemsCommand,UpdateItemCommand},table:cfg.QUOTA_TABLE,key:digestKey,limit:Number(cfg.DAILY_QUOTA??20)});
  return makeChatHandler({catalog,quota,digestKey,expectedClientId:cfg.EXPECTED_CLIENT_ID,log:entry=>console.info(JSON.stringify(entry)),
    modelForInvocation:reportUsage=>bedrockModel({client:bedrock,ConverseCommand,modelId:cfg.BEDROCK_MODEL_ID??'us.amazon.ergo-1.0',projectIdentifier:cfg.BEDROCK_PROJECT_IDENTIFIER,reportUsage}),
  });
}

export async function handler(event,context) {
  try {
    application??=makeApplication();
  } catch {
    // Never log configuration, request bodies, tokens, or SDK errors.
    console.error(JSON.stringify({invocationId:context?.awsRequestId,status:503,code:'invalid_configuration'}));
    return {statusCode:503,headers:{'Content-Type':'application/json','Cache-Control':'no-store'},body:JSON.stringify({code:'unavailable',message:'Chat is temporarily unavailable. Try again shortly.'})};
  }
  return application(event,context);
}
