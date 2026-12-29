'use strict';
const C=require('./core');
const fs=require('fs');
const norm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu,'');
const issueKey=s=>{
 const m=String(s||'').match(/^(?:annual\s*)?#?\s*(-?\d+)(?:\.(\d+))?([a-z]*)$/i);
 return m?String(Number(m[1]))+(m[2]!==undefined?'.'+m[2]:'')+(m[3]||'').toLowerCase():String(s||'').toLowerCase();
};
const samePub=(a,b)=>!!a&&!!b&&norm(C.normalizePublisher(a))===norm(C.normalizePublisher(b));
const TTL=30*24*60*60*1000;
const pick=(o,fields)=>{const out={};if(o&&typeof o==='object')for(const f of fields)if(o[f]!==undefined&&o[f]!==null&&o[f]!=='')out[f]=o[f];return out;};
const pubName=p=>typeof p==='string'?p:p&&typeof p==='object'?(p.name||''):'';
const gcdId=(s,kind)=>{const m=String(s||'').match(new RegExp('/api/(?:v2/)?'+kind+'/(\\d+)'));return m?m[1]:'';};

function compactResponse(u,b) {
 if(!b||typeof b!=='object')return b;
 const host=u.hostname,p=u.pathname;
 if(host==='comicvine.gamespot.com') {
  const compact=x=>{
   if(!x||typeof x!=='object')return x;
   if(p.includes('/issues/')) {
    const o=pick(x,['id','name','issue_number','cover_date','store_date']);
    if(x.volume)o.volume=pick(x.volume,['id','name']);
    return o;
   }
   const o=pick(x,['id','name','aliases','start_year','count_of_issues']);
   if(x.publisher)o.publisher={name:pubName(x.publisher)};
   return o;
  };
  return {status_code:b.status_code,results:Array.isArray(b.results)?b.results.map(compact):compact(b.results)};
 }
 if(host==='www.comics.org'||host==='comics.org') {
  const list=Array.isArray(b)?b:Array.isArray(b.results)?b.results:null;
  const compact=x=>{
   if(!x)return x;
   if(p.includes('/overview/')||p.includes('/issue/')) {
    const o=pick(x,['issue_id','descriptor','number','publication_date','on_sale_date','key_date','title','series_name','series','variant_of']);
    if(!o.title&&x.longest_story&&x.longest_story.title)o.title=x.longest_story.title;
    return o;
   }
   if(p.includes('/publisher/'))return pick(x,['name','country']);
   const o=pick(x,['api_url','name','country','language','year_began','year_ended','publisher']);
   o.issue_count=Array.isArray(x.active_issues)?x.active_issues.length:Number(x.issue_count)||0;
   return o;
  };
  if(list)return {results:list.map(compact),next:b.next||null};
  return compact(b);
 }
 if(host==='metron.cloud') {
  if(/\/api\/issue\/\d+\/$/.test(p))return {publisher:{name:pubName(b.publisher)}};
  const list=Array.isArray(b)?b:Array.isArray(b.results)?b.results:[];
  return {results:list.map(x=>{
   const o=pick(x,['id','name','series','year_began','year_end','volume','issue_count','cv_id','gcd_id','number','cover_date','store_date','title']);
   if(x.publisher)o.publisher={name:pubName(x.publisher)};
   if(x.series&&typeof x.series==='object')o.series=pick(x.series,['id','name','volume','year_began']);
   return o;
  }),next:b.next||null};
 }
 if(host==='en.wikipedia.org') {
  const pages={};
  for(const [id,pg] of Object.entries((b.query&&b.query.pages)||{})) {
   const text=pg.revisions&&pg.revisions[0]&&pg.revisions[0].slots&&pg.revisions[0].slots.main&&pg.revisions[0].slots.main['*']||'';
   const isComic=/\{\{\s*infobox[^\n]*(comic|graphic novel|superhero|superhero team)/i.test(text)||/comic/i.test(text.slice(0,1500));
   let kept='';
   if(isComic) {
    const lines=text.split(/\r?\n/),out=['comic'];
    for(let i=0;i<lines.length;i++) {
     if(/^\s*\|\s*(publisher|publishers|title|date|publish_date|published|debut)\s*=/i.test(lines[i])) {
      out.push(lines[i]);
      for(let j=i+1;j<lines.length;j++) {
       if(/^\s*\|/.test(lines[j])||/^\s*\}\}/.test(lines[j])||!lines[j].trim())break;
       out.push(lines[j]);
      }
      out.push('');
     }
    }
    kept=out.join('\n');
   }
   pages[id]={title:pg.title,index:pg.index,revisions:[{slots:{main:{'*':kept}}}]};
  }
  return {query:{pages}};
 }
 if(host==='openlibrary.org') {
  return {docs:(b.docs||[]).map(d=>{
   const o=pick(d,['key','title','publisher','first_publish_year','publish_year']);
   if(Array.isArray(d.subject))o.subject=d.subject.filter(s=>/comic|graphic novel|manga|superhero/i.test(s)).slice(0,3);
   return o;
  })};
 }
 return b;
}

// Parse public GCD HTML search results if an HTML response is returned.
function parseGcdHtml(html) {
 const results=[];
 const rows=String(html||'').match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)||[];
 const text=s=>C.decode(String(s||'').replace(/<[^>]+>/g,' ').replace(/&nbsp;/gi,' ')).replace(/\s+/g,' ').trim();
 for(const row of rows) {
  const m=row.match(/href=["'](?:https?:\/\/(?:www\.)?comics\.org)?\/series\/(\d+)\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
  if(!m)continue;
  const cells=[...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x=>text(x[1]));
  const raw=text(m[2]);if(!raw)continue;
  const year=(raw.match(/\((\d{4})(?:\s*[-–]\s*(\d{4}|present|current))?[^)]*\)/i)||[]);
  const name=raw.replace(/\s*\(\d{4}[^)]*\)\s*$/,'').trim();
  const publisher=cells.map(c=>C.publisher(c)).find(Boolean)||'';
  results.push({api_url:'https://www.comics.org/api/series/'+m[1]+'/',name,year_began:year[1]?+year[1]:0,
   year_ended:year[2]&&/^\d+$/.test(year[2])?+year[2]:0,publisher,issue_count:0,language:'en',country:'us'});
 }
 return {results,next:null};
}

function createLookup(fetchImpl=globalThis.fetch,options={}) {
 const cache=new Map(),pending=new Map();
 const cacheFile=options.cacheFile||'';
 let persist=!!cacheFile&&options.persist!==false;
 let dirty=false,generation=0,cacheError='';
 const paceMs=Math.max(0,Number(options.paceMs)||0);
 const sleep=options.sleep||((ms)=>new Promise(r=>setTimeout(r,ms)));
 let notify=()=>{};
 let cancelled=()=>false;
 const blocked=new Map();
 let paceQueue=Promise.resolve();
 const last=new Map();

 function loadCache() {
  if(!cacheFile||!persist)return;
  try {
   const data=JSON.parse(fs.readFileSync(cacheFile,'utf8'));
   if(!data||data.version!==1||!Array.isArray(data.entries))return;
   for(const e of data.entries) {
    if(!Array.isArray(e)||typeof e[0]!=='string'||!e[1]||typeof e[1]!=='object')continue;
    if(Date.now()-(e[1].t||0)>TTL)continue;
    cache.set(e[0],e[1]);
   }
  }catch(e){if(e.code!=='ENOENT')cacheError='The saved lookup cache could not be read; new lookups will rebuild it.';}
 }
 function flush() {
  if(!persist||!cacheFile||!dirty)return;
  try {
   while(cache.size>30000)cache.delete(cache.keys().next().value);
   const entries=[...cache].filter(([,v])=>!v.m&&Date.now()-(v.t||0)<=TTL);
   fs.writeFileSync(cacheFile+'.tmp',JSON.stringify({version:1,entries}),{mode:0o600});
   fs.renameSync(cacheFile+'.tmp',cacheFile);
   dirty=false;cacheError='';
  }catch(e){cacheError='Could not save lookup cache: '+e.message;}
 }
 function setPersistence(on) {
  const next=!!cacheFile&&!!on;
  if(persist===next)return;
  persist=next;
  if(persist){dirty=true;flush();}
  else {
   try{fs.rmSync(cacheFile,{force:true});fs.rmSync(cacheFile+'.tmp',{force:true});}catch(e){cacheError='Could not remove lookup cache: '+e.message;}
   dirty=false;
  }
 }
 function clearCache() {
  generation++;cache.clear();pending.clear();dirty=false;
  if(cacheFile){fs.rmSync(cacheFile,{force:true});fs.rmSync(cacheFile+'.tmp',{force:true});}
  cacheError='';
 }
 function cached(k) {
  const e=cache.get(k);
  if(!e)return undefined;
  if(Date.now()-e.t>TTL){cache.delete(k);dirty=true;return undefined;}
  return e.v;
 }
 function put(k,v,gen=generation) {
  if(gen!==generation)return;
  cache.delete(k);cache.set(k,{t:Date.now(),v});dirty=true;
 }
 loadCache();

 async function pace(host) {
  const gap=Math.max(paceMs,Number(options.hostPace&&options.hostPace[host])||0);
  if(!gap)return;
  const run=async()=>{
   const wait=(last.get(host)||0)+gap-Date.now();
   if(wait>0)await sleep(wait);
   last.set(host,Date.now());
  };
  const p=paceQueue.then(run,run);paceQueue=p.catch(()=>{});return p;
 }
 function header(r,name) {
  try{return r.headers&&typeof r.headers.get==='function'?r.headers.get(name):r.headers&&(r.headers[name]||r.headers[name.toLowerCase()])||null;}catch{return null;}
 }
 function rateError(message){const e=new Error(message);e.code='RATE_LIMIT';return e;}
 function cacheKey(u) {
  const c=new URL(u.toString());c.searchParams.delete('api_key');return c.toString();
 }
 async function get(base,params,extra={}) {
  const u=new URL(base);
  for(const [k,v] of Object.entries(params||{}))if(v!==undefined&&v!==null&&v!=='')u.searchParams.set(k,String(v));
  const key=cacheKey(u);
  const hit=cached(key);
  if(hit!==undefined)return hit;
  if(pending.has(key))return pending.get(key);
  const isCV=u.hostname==='comicvine.gamespot.com';
  const isGCD=u.hostname==='www.comics.org'||u.hostname==='comics.org';
  const bucket=isCV?'Comic Vine '+u.pathname.split('/')[2]:isGCD?'GCD':u.hostname;
  const until=blocked.get(bucket)||0;
  if(until>Date.now()) {
   const reason=blockedReasons.get(bucket);
   throw reason||rateError((isCV?'Comic Vine':u.hostname)+' is temporarily unavailable; using other sources.');
  }
  const gen=generation;
  const promise=(async()=>{
   for(let attempt=0;attempt<2;attempt++) {
    if((blocked.get(bucket)||0)>Date.now())throw blockedReasons.get(bucket)||rateError('Lookup source is temporarily unavailable.');
    if(isCV||isGCD||u.hostname==='metron.cloud')await pace(u.hostname);
    let r;
    const headers={'User-Agent':'MediaSuite/1.0.2 (personal comic metadata organizer)',Accept:'application/json'};
    if(extra.headers)Object.assign(headers,extra.headers);
    try {r=await fetchImpl(u.toString(),{headers,signal:AbortSignal.timeout(isGCD?12000:9000)});}
    catch(e){
     const err=new Error('Could not reach '+u.hostname+'.');err.code='NETWORK';
     if(!isCV)block(bucket,err,60000);
     throw err;
    }
    let b,parsed=false;
    let limited=r.status===420||r.status===429;
    if(r.ok) {
     try {
      const ct=String(header(r,'content-type')||'');
      if(isGCD&&/text\/html/i.test(ct)&&typeof r.text==='function'){b=parseGcdHtml(await r.text());}
      else b=await r.json();
      parsed=true;
     }catch{throw new Error('Invalid response from '+u.hostname+'.');}
     if(isCV&&b&&(Number(b.status_code)===107||(b.status_code!==1&&/rate.?limit/i.test(String(b.error||'')))))limited=true;
    }
    if(limited) {
     const name=isCV?'Comic Vine':isGCD?'Grand Comics Database':u.hostname==='metron.cloud'?'Metron':u.hostname;
     const retry=header(r,'retry-after');
     let delay=options.retryMs!==undefined?options.retryMs:1500;
     if(retry) {
      const n=Number(retry);
      const ms=Number.isFinite(n)?n*1000:Date.parse(retry)-Date.now();
      if(Number.isFinite(ms)&&ms>=0)delay=ms;
     }
     if(attempt===0&&delay<=5000&&!cancelled()) {
      notify(name+' rate limit reached; retrying in '+Math.max(1,Math.ceil(delay/1000))+' s…');
      await sleep(delay);
      continue;
     }
     const err=rateError(name+' rate limit reached; using other metadata sources.');
     block(bucket,err,isCV?5*60*1000:5*60*1000);
     notify(err.message);
     throw err;
    }
    if(!r.ok) {
     const err=new Error(u.hostname+' returned HTTP '+r.status+'.');err.status=r.status;
     if(!isCV&&[401,403,500,502,503,504].includes(r.status))block(bucket,err,5*60*1000);
     throw err;
    }
    if(isCV&&(!b||b.status_code!==1))throw new Error('Comic Vine: '+((b&&b.error)||'request failed'));
    if(!parsed)throw new Error('Invalid response from '+u.hostname+'.');
    const value=compactResponse(u,b);
    put(key,value,gen);
    if(gen===generation&&((isCV&&u.pathname.includes('/issues/'))||(isGCD&&u.pathname.includes('/overview/'))||(u.hostname==='metron.cloud'&&u.pathname.includes('/issue/')))) {
     const entry=cache.get(key);if(entry)entry.m=1;
    }
    return value;
   }
  })();
  pending.set(key,promise);
  try{return await promise;}finally{if(pending.get(key)===promise)pending.delete(key);}
 }
 const blockedReasons=new Map();
 function block(bucket,err,ms){blocked.set(bucket,Date.now()+ms);blockedReasons.set(bucket,err);}

 async function cv(endpoint,params,key) {
  const b=await get('https://comicvine.gamespot.com/api/'+endpoint+'/',Object.assign({api_key:key,format:'json'},params));
  if(b.status_code!==1)throw new Error('Comic Vine: '+(b.error||'request failed'));
  return b.results||[];
 }
 function searchSeries(meta) {
  if(/^annual(?:\s|$)/i.test(meta.issue||'')&&!/annual$/i.test(meta.series||''))return meta.series+' Annual';
  return meta.series||'';
 }
 function numericIssue(meta) {
  const s=String(meta.issue||'').trim();
  const m=s.match(/^(?:annual\s*)?#?\s*(-?\d+(?:\.\d+)?[a-z]*)$/i);
  return m?m[1]:'';
 }
 function scoreVolume(v,meta,query,seriesMaxIssue) {
  const name=norm(v.name),q=norm(query);
  let score=name===q?100:name.includes(q)||q.includes(name)?35:0;
  if(v.aliases&&String(v.aliases).split('\n').some(a=>norm(a)===q))score=Math.max(score,90);
  const pub=v.publisher&&v.publisher.name;
  if(meta.publisher&&pub)score+=samePub(pub,meta.publisher)?25:-40;
  if(meta.rememberedPublisher&&pub)score+=samePub(pub,meta.rememberedPublisher)?35:-35;
  const kind=C.publisherKind(pub);
  // Publisher and volume-size preferences break ties without making unrelated titles exact matches.
  if(score>0) {
   if(kind==='primary')score+=6;
   else if(kind==='foreign'&&!samePub(pub,meta.publisher)&&!samePub(pub,meta.rememberedPublisher))score-=14;
   else if(kind==='book')score-=8;
   const count=Number(v.count_of_issues)||0;
   const n=parseFloat(numericIssue(meta));
   if(count>0) {
    if(Number.isFinite(n)&&n>0) {
     if(count<n)score-=count===1||count<n/2?60:40;
     else score+=3;
    }
    score+=Math.min(3,Math.log10(count+1));
    const maxIssue=Number(seriesMaxIssue||meta.seriesMaxIssue)||0;
    if(maxIssue>0&&count<maxIssue) {
     const year=+String(meta.date||'').slice(0,4);
     // An explicitly dated file from this volume's start may belong to a separate reboot.
     const datedReboot=year&&+v.start_year&&Math.abs(year-+v.start_year)<=1&&(!Number.isFinite(n)||n<=count);
     if(!datedReboot)score-=100;
    }
   }
  }
  const y=+String(meta.date||'').slice(0,4),start=+v.start_year||0;
  if(y&&start) {
   if(y===start)score+=issueKey(numericIssue(meta))==='1'?40:15;
   else if(y<start-1)score-=100;
   else score+=Math.max(0,15-(y-start));
  }
  return score;
 }
 async function findVolumes(query,key) {
  const seriesCache='cvseries:'+C.seriesKey(query);
  const hit=cached(seriesCache);
  if(hit!==undefined)return hit;
  const params={limit:25,field_list:'id,name,aliases,start_year,publisher,count_of_issues'};
  const settled=await Promise.allSettled([
   cv('volumes',Object.assign({filter:'name:'+query},params),key),
   cv('search',Object.assign({query,resources:'volume'},params),key)
  ]);
  if(settled.every(r=>r.status==='rejected'))throw settled[0].reason;
  const merged=new Map();
  for(const r of settled)if(r.status==='fulfilled'&&Array.isArray(r.value)) {
   for(const v of r.value) {
    if(!v||v.id===undefined||v.id===null)continue;
    const id=String(v.id);
    merged.set(id,merged.has(id)?Object.assign({},v,merged.get(id)):v);
   }
  }
  const result=[...merged.values()];
  if(settled.every(r=>r.status==='fulfilled'))put(seriesCache,result);
  return result;
 }
 const ISSUE_FIELDS='id,name,issue_number,cover_date,store_date,volume';
 function chooseDate(cover,store,settings) {
  cover=C.normalizeDate(cover);store=C.normalizeDate(store);
  return settings.dateSource==='cover_date'?(cover||store):(store||cover);
 }
 function cvIssueRecord(volumeId,num) {
  return cached('cvissue:'+volumeId+':'+issueKey(num));
 }
 function recordIssues(issues,volumes,numbers,complete) {
  const grouped=new Map();
  for(const i of issues) {
   if(!i||!i.volume)continue;
   const k='cvissue:'+i.volume.id+':'+issueKey(i.issue_number);
   if(!grouped.has(k))grouped.set(k,[]);
   const arr=grouped.get(k);
   if(!arr.some(x=>String(x.id)===String(i.id)))arr.push(i);
  }
  for(const [k,v] of grouped)put(k,v);
  if(complete&&numbers)for(const v of volumes)for(const n of numbers) {
   const k='cvissue:'+v+':'+issueKey(n);
   if(!grouped.has(k))put(k,[]);
  }
 }
 // Fetch a set of issues across candidate volumes, reusing previously cached issues.
 async function fetchCVIssues(volumes,numbers,settings,wholeVolume=false) {
  const key=settings.comicVineKey;
  const ids=volumes.map(v=>String(v.id));
  const wanted=[...new Set(numbers.map(issueKey).filter(Boolean))];
  const missing=wanted.filter(n=>ids.some(id=>cvIssueRecord(id,n)===undefined));
  if(!missing.length)return collectCV(ids,wanted);
  let error=null;
  const collected=[];
  try {
   if(wholeVolume) {
    // Paginate the winning volume; stop once every requested issue has been found.
    for(const id of ids) {
     const need=new Set(wanted.filter(n=>cvIssueRecord(id,n)===undefined));
     if(!need.size)continue;
     const seen=new Set();
     for(let offset=0,page=0;page<60;offset+=100,page++) {
      if(cancelled())break;
      const issues=await cv('issues',{filter:'volume:'+id,limit:100,offset,field_list:ISSUE_FIELDS},key);
      const valid=issues.filter(i=>i.volume&&String(i.volume.id)===id);
      let fresh=0;
      for(const i of valid){const sig=String(i.id)+':'+i.issue_number;if(!seen.has(sig)){seen.add(sig);fresh++;}}
      recordIssues(valid,[id],null,false);
      collected.push(...valid);
      for(const i of valid)need.delete(issueKey(i.issue_number));
      if(issues.length<100) {
       for(const n of need)put('cvissue:'+id+':'+n,[]);
       break;
      }
      if(!need.size||!fresh)break;
     }
    }
   } else {
    // Comic Vine accepts alternatives separated by a pipe.
    const chunkSize=Math.max(1,Math.min(20,Math.floor(100/Math.max(1,ids.length))));
    for(let start=0;start<missing.length;start+=chunkSize) {
     if(cancelled())break;
     const chunk=missing.slice(start,start+chunkSize);
     const seen=new Set();
     for(let offset=0,page=0;page<60;offset+=100,page++) {
      const params={filter:'volume:'+ids.join('|')+',issue_number:'+chunk.join('|'),limit:100,field_list:ISSUE_FIELDS};
      if(offset)params.offset=offset;
      const issues=await cv('issues',params,key);
      let fresh=0;
      for(const i of issues){const sig=String(i.id)+':'+i.issue_number+':'+(i.volume&&i.volume.id);if(!seen.has(sig)){seen.add(sig);fresh++;}}
      recordIssues(issues,ids,chunk,issues.length<100);
      collected.push(...issues);
      if(issues.length<100||!fresh)break;
     }
    }
   }
  }catch(e){error=e;}
  const result=collectCV(ids,wanted);
  for(const i of collected)if(!result.includes(i)&&!result.some(x=>x.id===i.id&&x.volume&&i.volume&&String(x.volume.id)===String(i.volume.id))) {
   // Ignore unrelated issues returned by an overly broad response.
  }
  if(error) {
   if(!result.length)throw error;
   result.partialError=error;
  }
  return result;
 }
 function collectCV(ids,wanted) {
  const out=[];
  for(const id of ids)for(const n of wanted) {
   const v=cvIssueRecord(id,n);
   if(Array.isArray(v))out.push(...v);
  }
  return out;
 }
 function rankedVolumes(volumes,meta,query) {
  return volumes.slice().sort((a,b)=>scoreVolume(b,meta,query)-scoreVolume(a,meta,query));
 }
 function cvCandidates(meta,settings,query,chosen,issues) {
  const out=[],num=numericIssue(meta);
  for(const v of chosen) {
   const matches=issues.filter(i=>i.volume&&String(i.volume.id)===String(v.id)&&issueKey(i.issue_number)===issueKey(num));
   for(const i of matches) {
    const cover=C.normalizeDate(i.cover_date),store=C.normalizeDate(i.store_date);
    const date=chooseDate(cover,store,settings);
    const annual=/^annual(?:\s|$)/i.test(meta.issue||'')&&/ annual$/i.test(v.name);
    const y=+String(meta.date||'').slice(0,4);
    let score=scoreVolume(v,meta,query);
    if(y&&date&&Math.abs(+date.slice(0,4)-y)>1)score-=100;
    out.push({source:'ComicVine',id:i.id,volumeId:v.id,startYear:+v.start_year||0,score,label:v.name+' #'+i.issue_number+(v.start_year?' ('+v.start_year+')':''),
      coverDate:cover,storeDate:store,
      meta:{series:annual?v.name.replace(/ annual$/i,''):v.name,issue:annual?'Annual '+i.issue_number:String(i.issue_number),
       volume:meta.volume||'',publisher:C.normalizePublisher(v.publisher&&v.publisher.name),date,title:i.name||''}});
   }
  }
  // Collected editions and one-shots may not correspond to a numbered issue.
  if(!num)for(const v of chosen) {
   out.push({source:'ComicVine',id:v.id,volumeId:v.id,startYear:+v.start_year||0,score:scoreVolume(v,meta,query),seriesOnly:true,
    label:v.name+(v.start_year?' ('+v.start_year+')':''),
    meta:{series:v.name,issue:meta.issue||'',volume:meta.volume||'',publisher:C.normalizePublisher(v.publisher&&v.publisher.name),date:meta.date||'',title:meta.title||''}});
  }
  return out.sort((a,b)=>b.score-a.score);
 }
 async function comicVine(meta,settings,queryOverride) {
  const query=queryOverride||searchSeries(meta);
  if(!query)return [];
  const volumes=await findVolumes(query,settings.comicVineKey);
  const chosen=rankedVolumes(volumes,meta,query).slice(0,10),num=numericIssue(meta);
  if(!chosen.length)return [];
  const issues=num?await fetchCVIssues(chosen,[num],settings):[];
  const out=cvCandidates(meta,settings,query,chosen,issues);
  if(issues.partialError)out.partialError=issues.partialError;
  return out;
 }
 async function prepareSeries(metas,settings) {
  const prepared={results:new Map(),errors:new Map()};
  if(!settings.comicVineKey||!metas.length)return prepared;
  const query=searchSeries(metas[0]);
  if(!query)return prepared;
  try {
   const volumes=await findVolumes(query,settings.comicVineKey);
   if(!volumes.length){metas.forEach((_,i)=>prepared.results.set(i,[]));return prepared;}
   const rankings=metas.map(m=>rankedVolumes(volumes,m,query).slice(0,10));
   const numbers=[...new Set(metas.map(m=>issueKey(numericIssue(m))).filter(Boolean))];
   let issues=[],partial=null;
   if(numbers.length===1) {
    const union=new Map();
    for(const rank of rankings)for(const v of rank)union.set(String(v.id),v);
    issues=await fetchCVIssues([...union.values()],numbers,settings);
    partial=issues.partialError||null;
   } else if(numbers.length>1) {
    // Determine which volumes are preferred by the files in this series.
    const winners=new Map();
    rankings.forEach((rank,i)=>{
     if(rank[0]&&numericIssue(metas[i])) {
      const id=String(rank[0].id);
      if(!winners.has(id))winners.set(id,{v:rank[0],numbers:new Set()});
      winners.get(id).numbers.add(issueKey(numericIssue(metas[i])));
     }
    });
    const byKey=new Map();
    const add=list=>{for(const i of list)byKey.set(String(i.volume&&i.volume.id)+':'+String(i.id)+':'+i.issue_number,i);};
    try {
     if(numbers.length<=5) {
      const union=new Map();
      for(const rank of rankings)for(const v of rank)union.set(String(v.id),v);
      const list=await fetchCVIssues([...union.values()],numbers,settings);
      add(list);partial=list.partialError||null;
     } else {
      for(const {v,numbers:nums} of winners.values()) {
       if(cancelled())break;
       const list=await fetchCVIssues([v],[...nums],settings,true);
       add(list);if(list.partialError)partial=list.partialError;
      }
      // Only query other volumes for issues absent from their preferred volume.
      const missing=new Set(),alternatives=new Map();
      metas.forEach((m,i)=>{
       const n=issueKey(numericIssue(m));if(!n)return;
       const top=rankings[i][0];
       const found=top&&cvIssueRecord(top.id,n);
       if(!found||!found.length) {
        missing.add(n);
        for(const v of rankings[i].slice(1))alternatives.set(String(v.id),v);
       }
      });
      if(missing.size&&alternatives.size&&!cancelled()) {
       const alt=[...alternatives.values()].slice(0,10);
       const list=await fetchCVIssues(alt,[...missing],settings);
       add(list);if(list.partialError)partial=list.partialError;
      }
     }
    }catch(e) {
     if(!byKey.size)throw e;
     partial=e;
    }
    issues=[...byKey.values()];
   }
   metas.forEach((m,i)=>prepared.results.set(i,cvCandidates(m,settings,query,rankings[i],issues)));
   if(partial)metas.forEach((_,i)=>prepared.errors.set(i,partial.message));
  }catch(e) {
   metas.forEach((_,i)=>{prepared.results.set(i,[]);prepared.errors.set(i,e.message);});
  }
  return prepared;
 }
 function wikiClean(s) {
  return C.decode(String(s||'').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi,'').replace(/<ref[^>]*\/>/gi,'')
   .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g,'$1').replace(/<br\s*\/?>/gi,'\n')
   .replace(/\{\{(?:plainlist|ubl|unbulleted list|flatlist)\|([\s\S]*?)\}\}/gi,(_,v)=>v.split('|')[0])
   .replace(/\{\{[^{}]*\}\}/g,'').replace(/<[^>]+>/g,'').replace(/''/g,'').replace(/^\s*\*\s*/gm,'')).trim();
 }
 function yearOf(meta) {
  const m=String(meta&&meta.date||'').match(/\b((?:18|19|20|21)\d{2})\b/);
  return m?+m[1]:0;
 }
 function fallbackPublisherScore(pub,meta) {
  const kind=C.publisherKind(pub);
  let score=kind==='primary'?8:kind==='foreign'?-14:kind==='book'?-35:0;
  if(meta.rememberedPublisher)score+=samePub(pub,meta.rememberedPublisher)?35:-35;
  else if(meta.publisher)score+=samePub(pub,meta.publisher)?10:0;
  return score;
 }
 function yearScore(y,start,end,firstIssue) {
  if(!y||!start)return 0;
  if(y<start-1)return -60;
  if(end&&y>end+1)return -45;
  if(end)return 18;
  if(y===start)return firstIssue?20:12;
  if(Math.abs(y-start)<=1)return 8;
  return Math.max(-15,5-Math.floor((y-start)/3));
 }
 async function wikipedia(meta,queryOverride) {
  const query=queryOverride||meta.series;
  const b=await get('https://en.wikipedia.org/w/api.php',{action:'query',generator:'search',gsrsearch:query+' comics',gsrlimit:5,
   prop:'revisions',rvprop:'content',rvslots:'main',rvsection:0,format:'json',redirects:1});
  const pages=Object.values((b.query&&b.query.pages)||{}).sort((a,b)=>(a.index||0)-(b.index||0));
  const out=[];
  const y=yearOf(meta),firstIssue=!meta.issue||issueKey(meta.issue)==='1';
  for(const p of pages) {
   const text=p.revisions&&p.revisions[0]&&p.revisions[0].slots&&p.revisions[0].slots.main&&p.revisions[0].slots.main['*']||'';
   if(!/\{\{\s*infobox[^\n]*(comic|graphic novel|superhero|superhero team)/i.test(text)&&!/comic/i.test(text.slice(0,1500)))continue;
   const rawField=k=>{
    const lines=text.split(/\r?\n/);
    const re=new RegExp('^\\s*\\|\\s*'+k+'\\s*=(.*)$','i');
    for(let i=0;i<lines.length;i++) {
     const m=lines[i].match(re);if(!m)continue;
     let value=m[1];
     for(let j=i+1;j<lines.length;j++) {
      if(/^\s*\|/.test(lines[j])||/^\s*\}\}/.test(lines[j])||!lines[j].trim())break;
      value+='\n'+lines[j];
     }
     return value;
    }
    return '';
   };
   const clean=v=>wikiClean(String(v||'')
    .replace(/\{\{\s*(?:start date|end date|start date and age|end date and age)\s*\|([^}]*)\}\}/gi,(_,a)=>a.split('|').filter(x=>/^\d+$/.test(x.trim())).join('-'))
    .replace(/\{\{\s*(?:plainlist|unbulleted list|flatlist|ubl|hlist)\s*\|/gi,'')
    .replace(/\{\{[^{}]*\}\}/g,'')
    .replace(/[ \t]*\n[ \t]*[*#]+[ \t]*/g,'\n')
    .replace(/\|/g,'\n'));
   const field=k=>clean(rawField(k));
   const rawPub=rawField('publisher')||rawField('publishers');
   if(!rawPub)continue;
   const publishers=clean(rawPub).split(/\n|;\s*|,\s*(?=[A-Z])/).map(x=>x.trim()).filter(Boolean);
   if(!publishers.length)continue;
   const title=(field('title')||p.title.replace(/\s*\((?:comics?|comic book|comic strip|graphic novel|manga)\)\s*$/i,'')).trim();
   const start=field('date')||field('publish_date')||field('published')||field('debut');
   const years=start.match(/\b(?:18|19|20|21)\d{2}\b/g)||[];
   const titleYears=String(p.title||'').match(/\(([^)]*)\)\s*$/);
   const disambiguation=titleYears?(titleYears[1].match(/\b(?:18|19|20|21)\d{2}\b/g)||[]):[];
   const ym=years.length?[years[0]]:disambiguation.length?[disambiguation[0]]:null;
   const seriesStart=ym?+ym[0]:0;
   const ongoing=/present|current|ongoing|now/i.test(start);
   const seriesEnd=!ongoing&&years.length>1?+years[years.length-1]:0;
   const exact=norm(title)===norm(query)||norm(p.title.replace(/\s*\([^)]*\)\s*$/,''))===norm(query);
   let date=meta.date||'';
   // Series start dates describe the series, not every individual issue.
   if(!date&&firstIssue&&ym) {
    date=ym[0];
    const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
    const mm=start.match(new RegExp('\\b('+months.join('|')+')\\s+(?:(\\d{1,2}),?\\s+)?(\\d{4})','i'));
    if(mm)date=C.date(mm[3],months.indexOf(mm[1].toLowerCase())+1,mm[2]);
   }
   const candidates=[];
   for(let i=0;i<publishers.length;i++) {
    const entry=publishers[i];
    const entryYears=entry.match(/\b(?:18|19|20|21)\d{2}\b/g)||[];
    const pub=entry.replace(/\s*\([^)]*(?:18|19|20|21)\d{2}[^)]*\)\s*/g,' ').replace(/\s+/g,' ').trim();
    if(!pub)continue;
    let ps=seriesStart,pe=seriesEnd;
    if(entryYears.length) {
     ps=+entryYears[0];
     pe=entryYears.length>1?+entryYears[entryYears.length-1]:0;
     if(!pe&&!/present|current|ongoing/i.test(entry)&&i+1<publishers.length) {
      const next=publishers[i+1].match(/\b(?:18|19|20|21)\d{2}\b/);
      if(next)pe=+next[0];
     }
    }
    let score=(exact?100:40)+fallbackPublisherScore(pub,meta);
    if(y)score+=yearScore(y,ps,pe,firstIssue);
    if(i>0&&!y&&!meta.rememberedPublisher)score-=i;
    if(!exact)score=Math.min(score,89);
    candidates.push({source:'Wikipedia',seriesOnly:true,score,label:p.title,
     meta:{series:queryOverride||meta.series||title,issue:meta.issue||'',volume:meta.volume||'',publisher:C.normalizePublisher(pub),date,title:meta.title||''}});
   }
   candidates.sort((a,b)=>b.score-a.score);
   // Preserve the original single result when there is no year or saved publisher.
   if(y||meta.rememberedPublisher)out.push(...candidates);
   else if(candidates.length)out.push(candidates[0]);
  }
  return out.sort((a,b)=>b.score-a.score);
 }
 async function openLibrary(meta,queryOverride) {
  const query=queryOverride||meta.series;
  const b=await get('https://openlibrary.org/search.json',{title:query,limit:10,fields:'key,title,publisher,first_publish_year,publish_year,subject'});
  const out=[];
  const y=yearOf(meta),firstIssue=!meta.issue||issueKey(meta.issue)==='1';
  for(const d of b.docs||[]) {
   const subjects=(d.subject||[]).join(' ');
   const pubs=d.publisher||[];
   const known=pubs.map(p=>C.publisher(p)).find(Boolean);
   if(!known&&!/comic|graphic novel|manga|superhero/i.test(subjects))continue;
   const rank=p=>fallbackPublisherScore(p,meta)+(C.publisher(p)?4:0);
   const ranked=pubs.filter(Boolean).map((p,i)=>({p,i})).sort((a,b)=>rank(b.p)-rank(a.p)||a.i-b.i);
   const pub=ranked.length?ranked[0].p:'';
   if(!pub)continue;
   const exact=norm(d.title)===norm(query);
   let score=(exact?90:35)+fallbackPublisherScore(pub,meta);
   if(y) {
    const first=+d.first_publish_year||0;
    const published=(Array.isArray(d.publish_year)?d.publish_year:[]).map(Number);
    let adjustment=yearScore(y,first,0,firstIssue);
    if(published.includes(y)&&(!first||y>=first-1))adjustment=Math.max(adjustment,first===y?12:10);
    else if(published.some(v=>Math.abs(v-y)<=1)&&(!first||y>=first-1))adjustment=Math.max(adjustment,4);
    score+=adjustment;
   }
   if(/comic|graphic novel|manga|superhero/i.test(subjects))score+=2;
   if(!exact)score=Math.min(score,89);
   out.push({source:'OpenLibrary',seriesOnly:true,score,label:d.title+(d.first_publish_year?' ('+d.first_publish_year+')':''),
    meta:{series:queryOverride||meta.series||d.title,issue:meta.issue||'',volume:meta.volume||'',publisher:C.normalizePublisher(pub),
     date:meta.date||(firstIssue&&d.first_publish_year?String(d.first_publish_year):''),title:meta.title||''}});
  }
  return out.sort((a,b)=>b.score-a.score);
 }
 async function metron(meta,queryOverride) {
  const query=queryOverride||searchSeries(meta);
  const b=await get('https://metron.cloud/api/series/',{name:query});
  const rows=Array.isArray(b)?b:(b.results||[]);
  return rows.slice(0,5).map(v=>({source:'Metron',seriesOnly:true,score:norm(metronName(v))===norm(query)?100:40,label:metronName(v),
   meta:{series:meta.series,issue:meta.issue||'',volume:meta.volume||'',publisher:C.normalizePublisher(typeof v.publisher==='string'?v.publisher:v.publisher&&v.publisher.name),
    date:meta.date||'',title:meta.title||''}}));
 }
 let metronUnavailableUntil=0;
 async function fallback(meta,queryOverride) {
  const errors=[];
  const settled=await Promise.allSettled([wikipedia(meta,queryOverride),openLibrary(meta,queryOverride)]);
  let results=[];
  for(const r of settled){if(r.status==='fulfilled')results.push(...r.value);else errors.push(r.reason.message);}
  results.sort((a,b)=>b.score-a.score);
  if(false&&!results.length&&Date.now()>metronUnavailableUntil) {
   try{results=await metron(meta,queryOverride);}catch(e){metronUnavailableUntil=Date.now()+30*60*1000;errors.push('Metron requires authentication or is unavailable.');}
  }
  return {results,errors};
 }
 function gcdDate(s) {
  s=String(s||'').trim();
  const iso=s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(iso)return C.date(iso[1],+iso[2],+iso[3]);
  const y=s.match(/\b((?:18|19|20|21)\d{2})\b/);
  if(!y)return '';
  const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
  const lower=s.toLowerCase();
  let month=0;
  for(let i=0;i<12;i++)if(new RegExp('\\b(?:'+months[i]+'|'+months[i].slice(0,3)+')\\b').test(lower)){month=i+1;break;}
  return C.date(y[1],month,0);
 }
 function secondaryScore(v,meta,query,primary) {
  const name=norm(v.name),q=norm(query);
  if(!name||name!==q)return -1000;
  let score=100;
  if(v.language&&v.language!=='en')score-=60;
  if(v.country&&v.country!=='us')score-=12;
  const count=Number(v.count)||0;
  const n=parseFloat(numericIssue(meta));
  const max=Math.max(Number.isFinite(n)?n:0,Number(meta.seriesMaxIssue)||0);
  if(count>0) {
   if(Number.isFinite(n)&&n>count)score-=100;
   else if(max>count) {
    const y=yearOf(meta);
    if(!(y&&+v.start&&Math.abs(y-+v.start)<=1))score-=70;
   }
   score+=Math.min(3,Math.log10(count+1));
  }
  const start=+v.start||0,end=+v.end||0;
  if(primary&&primary.startYear&&start)score+=primary.startYear===start?45:-Math.min(30,Math.abs(primary.startYear-start)+5);
  const y=yearOf(meta)||(primary?yearOf(primary.meta):0);
  if(y&&start) {
   if(y<start-1)score-=100;
   else if(end&&y>end+1)score-=80;
   else score+=Math.max(0,12-Math.floor((y-start)/3));
  }
  return score;
 }
 async function gcd(meta,settings,queryOverride,primary) {
  try {
   const query=queryOverride||searchSeries(meta);
   if(!query)return [];
   const base='https://www.comics.org/api/';
   let series=[];
   for(let page=1;page<=2;page++) {
    const b=await get(base+'series/name/'+encodeURIComponent(query)+'/',{format:'json',page:page>1?page:undefined});
    series.push(...(b.results||[]));
    if(!b.next||series.some(s=>norm(s.name)===norm(query)))break;
   }
   const ranked=series.map(s=>({s,score:secondaryScore({name:s.name,language:s.language,country:s.country,count:s.issue_count,start:s.year_began,end:s.year_ended},meta,query,primary)}))
    .filter(x=>x.score>=60).sort((a,b)=>b.score-a.score);
   const num=numericIssue(meta);
   const out=[];
   for(const {s,score} of ranked.slice(0,3)) {
    if(cancelled())break;
    const id=gcdId(s.api_url,'series');if(!id)continue;
    let publisher=typeof s.publisher==='string'&&!/^https?:/.test(s.publisher)?s.publisher:'';
    const pid=gcdId(s.publisher,'publisher');
    if(pid) {
     try{const p=await get(base+'publisher/'+pid+'/',{format:'json'});publisher=p.name||'';}
     catch(e){if(e.code==='RATE_LIMIT'||e.code==='NETWORK'||e.status===403)throw e;}
    }
    publisher=C.normalizePublisher(publisher);
    const expected=(primary&&primary.meta.publisher)||meta.rememberedPublisher||'';
    if(expected&&publisher&&!samePub(expected,publisher))continue;
    let found=null;
    if(num) {
     const ik='gcdissue:'+id+':'+issueKey(num);
     const hit=cached(ik);
     if(hit!==undefined)found=hit;
     else {
      // A single issue can be retrieved from the series overview, which also serves neighboring issues.
      for(let page=1;page<=40;page++) {
       if(cancelled())break;
       const b=await get(base+'series/'+id+'/overview/',{format:'json',page:page>1?page:undefined});
       for(const i of b.results||[]) {
        const n=issueKey(i.number!==undefined?i.number:i.descriptor);
        const k='gcdissue:'+id+':'+n;
        if(cached(k)===undefined||!/\[/.test(String(i.descriptor||'')))put(k,i);
       }
       found=cached(ik)||null;
       if(found||!b.next)break;
      }
      if(!found&&!cancelled())put(ik,null);
     }
     if(!found)continue;
    }
    const cover=found?(gcdDate(found.key_date)||gcdDate(found.publication_date)):'';
    const store=found?gcdDate(found.on_sale_date):'';
    const date=chooseDate(cover,store,settings);
    const y=yearOf(meta);
    if(y&&date&&Math.abs(+date.slice(0,4)-y)>1)continue;
    const annual=/^annual(?:\s|$)/i.test(meta.issue||'')&&/ annual$/i.test(s.name);
    out.push({source:'GCD',id:found&&found.issue_id,startYear:+s.year_began||0,score:Math.min(score,130),
     seriesOnly:!found,label:s.name+(found?' #'+(found.number||found.descriptor):'')+(s.year_began?' ('+s.year_began+')':''),
     meta:{series:annual?s.name.replace(/ annual$/i,''):s.name,issue:meta.issue||'',volume:meta.volume||'',publisher,date,title:found&&found.title||''}});
    break;
   }
   return out;
  }catch(e){throw e;}
 }
 function metronHeaders(settings) {
  const user=String(settings&&settings.metronUser||'').trim();
  const pass=String(settings&&settings.metronPassword||'');
  if(user&&pass)return {Authorization:'Basic '+Buffer.from(user+':'+pass,'utf8').toString('base64')};
  if(!user&&pass)return {Authorization:'Bearer '+pass};
  return {};
 }
 function metronName(v) {
  return String(v.name||v.series&&typeof v.series==='string'&&v.series.replace(/\s*\(\d{4}\)\s*$/,'')||'').trim();
 }
 async function metronIssues(meta,settings,queryOverride,primary) {
  const query=queryOverride||searchSeries(meta);
  const headers=metronHeaders(settings);
  const params={name:query};
  if(primary&&primary.volumeId)params.cv_id=primary.volumeId;
  let b=await get('https://metron.cloud/api/series/',params,{headers});
  let rows=Array.isArray(b)?b:(b.results||[]);
  if(!rows.length&&params.cv_id) {
   b=await get('https://metron.cloud/api/series/',{name:query},{headers});
   rows=Array.isArray(b)?b:(b.results||[]);
  }
  const ranked=rows.map(v=>{
   const name=metronName(v),publisher=C.normalizePublisher(pubName(v.publisher));
   let score=secondaryScore({name,count:v.issue_count,start:v.year_began,end:v.year_end},meta,query,primary);
   if(primary&&primary.volumeId&&String(v.cv_id||'')===String(primary.volumeId))score+=30;
   score+=fallbackPublisherScore(publisher,meta);
   return {v,name,publisher,score};
  }).filter(x=>x.score>=60).sort((a,b)=>b.score-a.score);
  const expected=(primary&&primary.meta.publisher)||meta.rememberedPublisher||'';
  const num=numericIssue(meta);
  for(const x of ranked.slice(0,3)) {
   if(expected&&x.publisher&&!samePub(expected,x.publisher))continue;
   let found=null;
   if(num) {
    for(let page=1;page<=40;page++) {
     if(cancelled())break;
     const ik='metronissue:'+x.v.id+':'+issueKey(num);
     const hit=cached(ik);
     if(hit!==undefined){found=hit;break;}
     const data=await get('https://metron.cloud/api/issue/',{series_id:x.v.id,page:page>1?page:undefined},{headers});
     for(const i of data.results||[]) {
      if(i.series&&typeof i.series==='object'&&i.series.id!==undefined&&String(i.series.id)!==String(x.v.id))continue;
      put('metronissue:'+x.v.id+':'+issueKey(i.number),i);
     }
     found=cached(ik)||null;
     if(found||!data.next)break;
    }
    if(!found){put('metronissue:'+x.v.id+':'+issueKey(num),null);continue;}
   }
   const date=found?chooseDate(found.cover_date,found.store_date,settings):'';
   const y=yearOf(meta);
   if(y&&date&&Math.abs(+date.slice(0,4)-y)>1)continue;
   return [{source:'Metron',id:found?found.id:x.v.id,score:Math.min(x.score,130),seriesOnly:!found,
    label:x.name+(found?' #'+found.number:'')+(x.v.year_began?' ('+x.v.year_began+')':''),
    meta:{series:x.name,issue:meta.issue||'',volume:meta.volume||'',publisher:x.publisher,date,title:found&&found.title||''}}];
  }
  return [];
 }
 function compatible(primary,secondary,meta) {
  if(!secondary||secondary.score<90)return false;
  const a=primary&&primary.meta||{};
  const b=secondary.meta||{};
  if(a.publisher&&b.publisher&&!samePub(a.publisher,b.publisher))return false;
  const ad=a.date||meta.date||'',bd=b.date||'';
  if(ad&&bd&&Math.abs(+ad.slice(0,4)-+bd.slice(0,4))>1)return false;
  if(primary&&primary.startYear&&secondary.startYear&&Math.abs(primary.startYear-secondary.startYear)>1)return false;
  return true;
 }
 function combine(primary,secondary) {
  const out=Object.assign({},primary,{meta:Object.assign({},primary.meta)});
  let changed=false;
  for(const f of ['publisher','date','title']) {
   const v=secondary.meta[f];
   if(!v)continue;
   if(!out.meta[f]||(f==='date'&&v.length>out.meta[f].length&&v.startsWith(out.meta[f]))) {
    out.meta[f]=v;changed=true;
   }
  }
  if(changed) {
   const sources=String(out.source).split(' + ');
   for(const s of String(secondary.source).split(' + '))if(!sources.includes(s))sources.push(s);
   out.source=sources.join(' + ');
  }
  return out;
 }
 function incomplete(c,meta) {
  if(!c)return true;
  const publisher=c.meta.publisher||meta.rememberedPublisher||meta.publisher;
  const date=c.meta.date||meta.date;
  return !publisher||!date;
 }
 async function search(meta,settings,queryOverride,prepared) {
  if(!meta.series&&!queryOverride)return {results:[],errors:['Enter a series name to search.']};
  let errors=[];
  let results=[];
  if(settings.comicVineKey) {
   try {
    if(prepared) {
     results=prepared.results||[];
     if(prepared.error)errors.push(prepared.error);
    } else {
     results=await comicVine(meta,settings,queryOverride);
     if(results.partialError)errors.push(results.partialError.message);
    }
    if(!results.length&&!errors.length)errors.push('No matching Comic Vine issue found; showing free fallback results.');
   }catch(e){errors.push(e.message);}
  }
  const primaryIndex=results.findIndex(c=>c.score>=90);
  let best=primaryIndex>=0?results[primaryIndex]:null;
  if(best&&!incomplete(best,meta))return {results,errors};
  if(cancelled())return {results,errors};

  const secondaryErrors=[];
  const alternatives=[];
  const query=queryOverride||searchSeries(meta);
  const run=async(name,fn)=>{
   if(cancelled())return [];
   if(best)notify('Checking '+name+' for missing metadata…');
   else notify('Checking '+name+' for '+query+'…');
   try{return await fn();}
   catch(e){secondaryErrors.push(name==='Metron'?'Metron requires authentication or is unavailable.':e.message);return [];}
  };
  const absorb=list=>{
   for(const c of list) {
    if(!best) {
     if(c.score>=90)best=Object.assign({},c,{meta:Object.assign({},c.meta)});
     else alternatives.push(c);
    } else if(c!==best) {
     if(compatible(best,c,meta))best=combine(best,c);
     else alternatives.push(c);
    }
   }
  };

  const g=await run('GCD',()=>gcd(meta,settings,queryOverride,best));
  absorb(g);
  if(incomplete(best,meta)) {
   const m=await run('Metron',()=>metronIssues(meta,settings,queryOverride,best));
   absorb(m);
  }
  if(incomplete(best,meta)) {
   if(cancelled())return {results,errors};
   notify('Checking Wikipedia and Open Library for '+query+'…');
   const f=await fallback(meta,queryOverride);
   secondaryErrors.push(...f.errors);
   // Wikipedia and Open Library describe a series; do not treat copied local dates as new data.
   const cleaned=f.results.map(c=>Object.assign({},c,{meta:Object.assign({},c.meta,{
    date:c.meta.date&&c.meta.date!==meta.date?c.meta.date:'',
    title:c.meta.title&&c.meta.title!==meta.title?c.meta.title:''
   })}));
   if(!best) {
    // Preserve the original fallback ordering and metadata when no comic database matched.
    const original=f.results;
    const combined=results.concat(original);
    if(!original.length)combined.push(...alternatives);
    return {results:combined,errors:errors.concat(secondaryErrors)};
   }
   absorb(cleaned);
  }
  if(best) {
   const rest=results.filter((c,i)=>i!==primaryIndex);
   const seen=new Set();
   const others=rest.concat(alternatives).filter(c=>{
    const k=c.source+'|'+c.label+'|'+c.meta.publisher+'|'+c.meta.date;
    if(seen.has(k))return false;seen.add(k);return true;
   });
   // Keep optional-source failures quiet when metadata was found.
   const reported=incomplete(best,meta)?secondaryErrors.filter(e=>!/Metron requires/.test(e)):[];
   return {results:[best,...others],errors:[...new Set(errors.concat(reported))]};
  }
  return {results:results.concat(alternatives),errors:[...new Set(errors.concat(secondaryErrors))]};
 }
 async function batchSearch(query,settings,seriesMaxIssue) {
  query=String(query||'').trim();
  if(!query)return {results:[],errors:['Enter a series name to search.']};
  const errors=[];let results=[];
  if(settings.comicVineKey) {
   try {
    const volumes=await findVolumes(query,settings.comicVineKey);
    // Do not favor the existing publisher: the user may be correcting a wrong one.
    const meta={series:query,seriesMaxIssue:seriesMaxIssue||0};
    results=volumes.slice().sort((a,b)=>scoreVolume(b,meta,query)-scoreVolume(a,meta,query)).slice(0,12).map(v=>({
     source:'ComicVine',id:v.id,volumeId:v.id,seriesOnly:true,score:scoreVolume(v,meta,query),
     label:v.name+(v.start_year?' ('+v.start_year+')':''),
     meta:{series:v.name,publisher:C.normalizePublisher(v.publisher&&v.publisher.name),date:'',issue:'',volume:'',title:''}
    }));
    if(!results.length)errors.push('No Comic Vine series found; showing free fallback results.');
   }catch(e){errors.push(e.message);}
  }
  if(!results.length) {
   const f=await fallback({series:query},query);
   errors.push(...f.errors);
   const words=query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>1);
   const relevant=f.results.filter(r=>r.score>=90||words.some(w=>String(r.label).toLowerCase().includes(w)));
   results=(relevant.length?relevant:f.results).map(r=>{
    let series=r.meta.series;
    if(r.source==='Wikipedia'||r.source==='OpenLibrary') {
     series=String(r.label||series).replace(/\s+\(\d{4}\)$/,'').replace(/\s+\((?:comics?|comic book|comic strip|graphic novel|manga|\d{4} comics?)\)\s*$/i,'').trim();
    }
    return Object.assign({},r,{meta:Object.assign({},r.meta,{series})});
   });
  }
  return {results,errors};
 }
 async function volumeDates(volumeId,items,settings,context={}) {
  if(!settings.comicVineKey)throw new Error('Enter a Comic Vine API key in Settings to re-fetch issue dates.');
  if(!/^\d+$/.test(String(volumeId||'')))throw new Error('Choose a Comic Vine series to re-fetch issue dates.');
  const wanted=new Set(items.map(r=>issueKey(numericIssue(r.meta))).filter(Boolean));
  const found=new Map(),sources=new Map(),warnings=new Set();
  let failure=null;
  try {
   const issues=wanted.size?await fetchCVIssues([{id:String(volumeId)}],[...wanted],settings,true):[];
   if(issues.partialError)warnings.add(issues.partialError.message);
   for(const i of issues) {
    const k=issueKey(i.issue_number);
    const d=chooseDate(i.cover_date,i.store_date,settings);
    if(d&&!found.has(k)){found.set(k,d);sources.set(k,'ComicVine');}
   }
  }catch(e){failure=e;}
  if(failure&&failure.code!=='RATE_LIMIT')throw failure;
  if(failure)warnings.add(failure.message);

  for(let index=0;index<items.length;index++) {
   const r=items[index],k=issueKey(numericIssue(r.meta));
   if(!k||found.has(k))continue;
   if(cancelled())break;
   const meta=Object.assign({},r.meta);
   if(context.series)meta.series=context.series;
   if(context.publisher)meta.publisher=context.publisher;
   // The user chose a specific volume, so an old local date should not prevent finding its date.
   meta.date='';
   const primary={source:'ComicVine',volumeId:Number(volumeId),startYear:context.startYear||0,
    meta:{publisher:context.publisher||meta.publisher||''}};
   notify('Checking other sources for '+(meta.series||'comic')+' #'+k+'…');
   for(const fn of [()=>gcd(meta,settings,undefined,primary),()=>metronIssues(meta,settings,undefined,primary)]) {
    try {
     const list=await fn();
     const c=list.find(x=>x.meta.date&&compatible(primary,x,meta));
     if(c){found.set(k,c.meta.date);sources.set(k,c.source);break;}
    }catch(e){if(e.code==='RATE_LIMIT')warnings.add(e.message);}
   }
  }
  if(failure&&!found.size)throw failure;
  const dates={},missing=[],dateSources={};
  for(const r of items) {
   const k=issueKey(numericIssue(r.meta)),d=found.get(k);
   if(d){dates[r.id]=d;dateSources[r.id]=sources.get(k);}else missing.push(r.id);
  }
  return {dates,missing,dateSources,warnings:[...warnings]};
 }
 async function testKey(key) {
  // Always contact Comic Vine when the user explicitly tests a key.
  const u=new URL('https://comicvine.gamespot.com/api/volumes/');
  u.searchParams.set('api_key',key);u.searchParams.set('format','json');u.searchParams.set('limit','1');u.searchParams.set('field_list','id,name');
  cache.delete(cacheKey(u));
  for(const b of [...blocked.keys()])if(b.startsWith('Comic Vine ')){blocked.delete(b);blockedReasons.delete(b);}
  await cv('volumes',{limit:1,field_list:'id,name'},key);
  return true;
 }
 function begin(opts={}) {
  notify=opts.notify||(()=>{});
  cancelled=opts.cancelled||(()=>false);
  // Retry transient network failures on a new user operation.
  for(const [b,e] of blockedReasons)if(e&&e.code==='NETWORK'){blocked.delete(b);blockedReasons.delete(b);}
 }
 function end(){flush();notify=()=>{};cancelled=()=>false;}
 function resetMetron(){blocked.delete('metron.cloud');blockedReasons.delete('metron.cloud');}
 // One filtered request instead of paging through a whole series (Metron allows 20 requests/minute).
 async function metronSearch(meta,settings) {
  const query=searchSeries(meta),num=numericIssue(meta),headers=metronHeaders(settings);
  if(!query||!headers.Authorization)return [];
  const b=await get('https://metron.cloud/api/issue/',{series_name:query,number:num||undefined},{headers});
  const y=yearOf(meta);
  const rows=(b.results||[]).filter(i=>i.series&&typeof i.series==='object'&&norm(i.series.name)===norm(query)&&(!num||issueKey(i.number)===issueKey(num))).map(i=>{
   const date=chooseDate(i.cover_date,i.store_date,settings);
   let score=95;
   if(y&&date){const d=Math.abs(+date.slice(0,4)-y);score+=d===0?5:d<=1?0:-30;}
   return {i,date,score};
  }).filter(r=>r.score>=80).sort((a,b)=>b.score-a.score).slice(0,5);
  const out=[];
  for(const [idx,r] of rows.entries()) {
   let publisher=C.normalizePublisher(pubName(r.i.publisher)||'');
   if(!publisher&&idx===0) {
    try{const d=await get('https://metron.cloud/api/issue/'+r.i.id+'/',{},{headers});publisher=C.normalizePublisher(pubName(d&&d.publisher)||'');}catch{}
   }
   out.push({source:'Metron',id:r.i.id,score:r.score,label:r.i.series.name+' #'+r.i.number,meta:{series:r.i.series.name,issue:String(r.i.number||meta.issue||''),publisher,date:r.date}});
  }
  return out;
 }
 return {comicVine,metronSearch,metronHeaders,search,testKey,batchSearch,volumeDates,prepareSeries,flush,setPersistence,clearCache,begin,end,resetMetron,
  cacheError:()=>cacheError};
}
function mergeOnline(meta,source,candidate) {
 const out=Object.assign({},meta);
 if(String(candidate.source||'').split(' + ')[0]==='ComicVine') {
  // Preserve complete embedded metadata; use Comic Vine to fill or refine partial dates.
  for(const f of C.FIELDS) {
   const v=candidate.meta[f];
   if(v===undefined||v===null||v==='')continue;
   if(source==='ComicInfo.xml') {
    if(!out[f])out[f]=v;
    else if(f==='date'&&v.length>out[f].length&&v.startsWith(out[f].slice(0,4)))out[f]=v;
   } else out[f]=v;
  }
  return out;
 }
 for(const f of ['publisher','date']) {
  if(!out[f]&&candidate.meta[f])out[f]=candidate.meta[f];
  else if(f==='date'&&out[f]&&candidate.meta[f]&&candidate.meta[f].length>out[f].length&&candidate.meta[f].startsWith(out[f]))out[f]=candidate.meta[f];
 }
 if(!out.title&&candidate.meta.title)out.title=candidate.meta.title;
 return out;
}
module.exports={createLookup,mergeOnline,norm,issueKey,parseGcdHtml};
