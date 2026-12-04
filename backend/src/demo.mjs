import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {fixtureSnapshot} from '../catalog/fixtures.mjs';
import {createCatalogLoader} from './catalog.mjs';
import {makeChatHandler} from './handler.mjs';
import {memoryQuota} from './quota.mjs';
import {MAX_BODY} from './protocol.mjs';

export const DEMO_TOKEN='fixture-member';
const DEMO_CLIENT='local-fixture-only';
const DEMO_KEY='local-fixture-key-not-for-production-do-not-use';
const model = {
  async complete({purpose,data,budget,toolResult}) {
    budget.check();
    let value;
    const {book}=data;
    if(purpose==='recommend'){
      value={recommendations:[
        {title:'The Briar Atlas',author:'Kit Stone',reason:'Already on the synthetic list, so this is deliberately filtered.'},
        {title:'The Long Way to a Small, Angry Planet',author:'Becky Chambers',reason:'Try it for a character-led, exploratory story and a gentler pace.'},
        {title:'Piranesi',author:'Susanna Clarke',reason:'A compact story about an uncanny world and what its inhabitant can know.'},
      ]};
    } else if (book && purpose!=='general') {
      const safeIntro=book.synopsis.split(/(?<=[.!?])\s+At the end,/iu)[0];
      if(purpose==='recap'&&book.synopsis) value={answer:book.synopsis,source:'club'};
      else if(purpose==='overview'&&safeIntro) value={answer:safeIntro,source:'club'};
      else if(purpose==='discussion'||purpose==='spoilerDiscussion') value={
        answer:'1. What makes the premise inviting or unsettling?\n2. What does the setting suggest about the characters’ choices?\n3. Which early assumption would you question?\n4. What do you hope the group notices about the book’s style?',
        source:book.synopsis?'club':'general',
      };
      else if (book.title==='An Empty Station') value={answer:'In this synthetic example, a traveler reaches a railway stop that does not appear on any map. The fixture has no verified ending.',source:'general'};
      else value={answer:'This fixture only mimics a bounded model response. It has no independently verified synopsis for this title.',source:'unknown'};
    } else {
      return {text:toolResult?.records?.length ? 'These are the matching book records in the synthetic catalog.' : 'Try asking for the current read, the highest-rated books, or a specific title.',toolUse:[]};
    }
    return {text:JSON.stringify(value),toolUse:[]};
  },
};
function response(res,status,data,headers={}) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});
  res.end(JSON.stringify(data));
}

export function createDemoServer({snapshot=fixtureSnapshot(),allowOrigin=process.env.BOOKCLUB_DEMO_ORIGIN,logger=()=>{}}={}) {
  if(allowOrigin && !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/u.test(allowOrigin)) throw new Error('Demo origin must be on loopback');
  const origins=new Set(allowOrigin?[allowOrigin]:['http://localhost:3000','http://127.0.0.1:3000']);
  const load=createCatalogLoader({read:async()=>({snapshot,version:'synthetic'})});
  const handle=makeChatHandler({catalog:load,quota:memoryQuota({key:DEMO_KEY}),model,digestKey:DEMO_KEY,expectedClientId:DEMO_CLIENT,log:logger});
  return createServer(async (req,res) => {
    const origin=req.headers.origin;
    if (origin&&!origins.has(origin)) return response(res,403,{code:'forbidden',message:'Local demo origin not allowed.'});
    const headers=origin?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Authorization,Content-Type','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Vary':'Origin'}:{};
    if(req.method==='OPTIONS'&&['/chat','/demo-books'].includes(req.url)) {res.writeHead(204,headers);res.end();return;}
    if(req.method==='GET'&&req.url==='/health')return response(res,200,{ok:true,mode:'synthetic-demo'},headers);
    if(req.method==='GET'&&req.url==='/demo-books'){
      const books=snapshot.records.filter(r=>r.siteId).map(r=>({
        id:r.siteId,title:r.title,author:r.author,series:r.series??'',year:r.year??undefined,
        isCurrentlyReading:r.status==='current',isUpcoming:r.status==='upcoming',
        picked_by:r.pickedBy??'',goodreads_link:'',genres:r.genres,
      }));
      return response(res,200,{books},headers);
    }
    if(req.method!=='POST'||req.url!=='/chat')return response(res,404,{code:'not_found',message:'Use POST /chat.'},headers);
    const auth=req.headers.authorization===`Bearer ${DEMO_TOKEN}`;
    if(!auth)return response(res,401,{code:'unauthenticated',message:'Sign in to the local fixture demo.'},headers);
    try {
      const chunks=[];
      let bytes=0;
      for await(const chunk of req) {
        bytes+=chunk.length;
        if(bytes>MAX_BODY) {
          response(res,400,{code:'invalid_request',message:'Send a request no larger than 16 KiB.'},headers);
          return;
        }
        chunks.push(chunk);
      }
      const out=await handle({
        body:Buffer.concat(chunks).toString('utf8'),
        requestContext:{authorizer:{jwt:{scopes:['bookclub/chat'],claims:{sub:'fixture-reader',token_use:'access',client_id:DEMO_CLIENT}}}},
      });
      res.writeHead(out.statusCode,{...out.headers,...headers});
      res.end(out.body);
    } catch {
      if(!res.headersSent)response(res,503,{code:'unavailable',message:'Demo could not read the request.'},headers);
    }
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.BOOKCLUB_DEMO_PORT??8787);
  if(!Number.isInteger(port)||port < 1 || port > 65535)throw new Error('Invalid local demo port');
  createDemoServer().listen(port,'127.0.0.1',()=>console.log(`Synthetic Ask the Book Club API: http://127.0.0.1:${port}`));
}
