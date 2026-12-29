'use strict';
const fs=require('fs'),path=require('path'),zlib=require('zlib');
const {pipeline}=require('stream/promises');
const {Transform}=require('stream');
const C=require('./core');
const {norm,issueKey}=require('./lookup');

const GCD_MMAP_BYTES=8589934592; // 8 GB mmap so full ~7.2 GB gcd.db stays hot in RAM
const GCD_CACHE_KB=-262144;      // 256 MB SQLite page cache

let _DatabaseSync=null;
function getDatabaseSync() {
 if(_DatabaseSync)return _DatabaseSync;
 const sqlite=require('node:sqlite');
 if(!sqlite||!sqlite.DatabaseSync)throw new Error('SQLite support is unavailable in this runtime.');
 _DatabaseSync=sqlite.DatabaseSync;
 return _DatabaseSync;
}

function applyRamPragmas(db) {
 const pragmas=[
  'PRAGMA mmap_size = '+GCD_MMAP_BYTES,
  'PRAGMA cache_size = '+GCD_CACHE_KB,
  'PRAGMA temp_store = MEMORY'
 ];
 for(const sql of pragmas) {
  try { db.exec(sql); } catch {}
 }
}

function readZipEntryInfo(zipPath) {
 const fd=fs.openSync(zipPath,'r');
 try {
  const size=fs.fstatSync(fd).size;
  const read=(pos,len)=>{
   if(pos<0||len<0||pos+len>size)throw new Error('Invalid ZIP archive');
   const b=Buffer.alloc(len);let n=0;
   while(n<len){const k=fs.readSync(fd,b,n,len-n,pos+n);if(!k)throw new Error('Truncated ZIP archive');n+=k;}
   return b;
  };
  const tailLen=Math.min(size,65557),tail=read(size-tailLen,tailLen);
  let e=-1;
  for(let i=tail.length-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)<=tail.length){e=i;break;}
  if(e<0)throw new Error('Not a valid ZIP file.');
  let count=tail.readUInt16LE(e+10),cdSize=tail.readUInt32LE(e+12),cdOff=tail.readUInt32LE(e+16);
  if(count===0xffff||cdSize===0xffffffff||cdOff===0xffffffff) {
   const end=size-tailLen+e;
   if(end>=20) {
    const loc=read(end-20,20);
    if(loc.readUInt32LE(0)===0x07064b50) {
     const z=read(Number(loc.readBigUInt64LE(8)),56);
     if(z.readUInt32LE(0)!==0x06064b50)throw new Error('Invalid ZIP64 directory');
     count=Number(z.readBigUInt64LE(32));cdSize=Number(z.readBigUInt64LE(40));cdOff=Number(z.readBigUInt64LE(48));
    }
   }
  }
  const cd=read(cdOff,cdSize),entries=[];
  let p=0;
  for(let i=0;i<count&&p+46<=cd.length;i++) {
   if(cd.readUInt32LE(p)!==0x02014b50)throw new Error('Invalid ZIP entry');
   const flags=cd.readUInt16LE(p+8),method=cd.readUInt16LE(p+10);
   let cs=cd.readUInt32LE(p+20),us=cd.readUInt32LE(p+24),off=cd.readUInt32LE(p+42);
   const nl=cd.readUInt16LE(p+28),xl=cd.readUInt16LE(p+30),cl=cd.readUInt16LE(p+32);
   const name=cd.subarray(p+46,p+46+nl).toString('utf8');
   const extra=cd.subarray(p+46+nl,p+46+nl+xl);
   for(let x=0;x+4<=extra.length;) {
    const id=extra.readUInt16LE(x),len=extra.readUInt16LE(x+2);x+=4;
    if(id===1){let q=x;const take=()=>{if(q+8>x+len)throw new Error('Invalid ZIP64 entry');const v=Number(extra.readBigUInt64LE(q));q+=8;return v;};
     if(us===0xffffffff)us=take();if(cs===0xffffffff)cs=take();if(off===0xffffffff)off=take();
    }
    x+=len;
   }
   entries.push({name,flags,method,cs,us,off});p+=46+nl+xl+cl;
  }
  const target=entries.find(en=>/\.(?:db|sqlite3?)$/i.test(en.name)&&!/(^|[\\/])__MACOSX[\\/]/i.test(en.name));
  if(!target)throw new Error('No .db or .sqlite file found inside the ZIP archive.');
  if(target.flags&1)throw new Error('Encrypted ZIP files are not supported.');
  if(target.method!==0&&target.method!==8)throw new Error('Unsupported ZIP compression method '+target.method);
  const lh=read(target.off,30);
  if(lh.readUInt32LE(0)!==0x04034b50)throw new Error('Invalid ZIP entry header');
  const dataStart=target.off+30+lh.readUInt16LE(26)+lh.readUInt16LE(28);
  return {name:target.name,method:target.method,cs:target.cs,us:target.us,dataStart};
 } finally {fs.closeSync(fd);}
}

async function extractGcdZip(zipPath,destDir,onProgress) {
 const info=readZipEntryInfo(zipPath);
 fs.mkdirSync(destDir,{recursive:true});
 const base=path.basename(info.name).replace(/[^a-zA-Z0-9._-]/g,'_')||'gcd.db';
 const outPath=path.join(destDir,base);
 const tmpPath=outPath+'.extracting';
 let written=0,lastEmit=0;
 const counter=new Transform({
  transform(chunk,enc,cb) {
   written+=chunk.length;
   const now=Date.now();
   if(onProgress&&now-lastEmit>150){lastEmit=now;onProgress({written,total:info.us||0,name:base});}
   cb(null,chunk);
  }
 });
 try {
  const src=fs.createReadStream(zipPath,{start:info.dataStart,end:info.dataStart+info.cs-1});
  const dst=fs.createWriteStream(tmpPath);
  if(info.method===8)await pipeline(src,zlib.createInflateRaw(),counter,dst);
  else await pipeline(src,counter,dst);
  if(onProgress)onProgress({written:info.us||written,total:info.us||written,name:base});
  const verified=verifyGcdDb(tmpPath);
  fs.renameSync(tmpPath,outPath);
  return Object.assign({},verified,{dbPath:outPath});
 }catch(e) {
  try{if(fs.existsSync(tmpPath))fs.unlinkSync(tmpPath);}catch{}
  throw e;
 }
}

function fastTableCount(db,table,useMaxId) {
 // Avoid blocking full-table COUNT(*) scans on multi-million-row gcd_issue table
 if(useMaxId) {
  try {
   const row=db.prepare('SELECT COALESCE(MAX(id), 0) AS c FROM '+table).get();
   if(row&&Number.isFinite(Number(row.c)))return Number(row.c);
  }catch{}
 }
 try {
  return Number((db.prepare('SELECT COUNT(*) AS c FROM '+table).get()||{}).c||0);
 }catch{return 0;}
}

function verifyGcdDb(dbPath) {
 if(!dbPath||!fs.existsSync(dbPath))throw new Error('Database file does not exist.');
 const DatabaseSync=getDatabaseSync();
 let db;
 try {
  db=new DatabaseSync(dbPath,{readOnly:true});
  applyRamPragmas(db);
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map(r=>String(r.name||'').toLowerCase()));
  const required=['gcd_series','gcd_issue','gcd_publisher'];
  const missing=required.filter(t=>!tables.has(t));
  if(missing.length)throw new Error('This file is not a valid Grand Comics Database dump (missing: '+missing.join(', ')+').');
  const seriesCount=fastTableCount(db,'gcd_series',false);
  const issueCount=fastTableCount(db,'gcd_issue',true);
  return {ok:true,dbPath,seriesCount,issueCount};
 } finally {
  if(db){try{db.close();}catch{}}
 }
}

function parseGcdDate(onSale,keyDate,pubDate,dateSource) {
 const tryParse=v=>{
  const s=String(v||'').trim();
  if(!s)return '';
  const n=C.normalizeDate(s);
  if(n)return n;
  const m=s.match(/\b((?:18|19|20|21)\d{2})\b/);
  return m?m[1]:'';
 };
 const order=dateSource==='cover_date'?[keyDate,pubDate,onSale]:[onSale,keyDate,pubDate];
 let best='';
 for(const raw of order) {
  const d=tryParse(raw);
  if(d&&d.length>best.length)best=d;
  if(best.length===10)break;
 }
 return best;
}

function createLocalGcd(initialPath) {
 let dbPath=initialPath||'';
 let db=null,cols=null,statusCache=null;
 let publisherMap=null;
 let seriesIndex=null; // Map<normalizedName, Array<SeriesEntry>>
 let seriesList=null;  // Array<SeriesEntry> for fast prefix fallback
 let seriesById=null;
 let issueStmt=null;
 let barcodeExactStmt=null;
 let barcodeLikeStmt=null;

 function close() {
  if(db){try{db.close();}catch{}}
  db=null;cols=null;statusCache=null;
  publisherMap=null;seriesIndex=null;seriesList=null;seriesById=null;issueStmt=null;barcodeExactStmt=null;barcodeLikeStmt=null;
 }
 function setPath(nextPath) {
  const p=String(nextPath||'').trim();
  if(p===dbPath)return;
  close();
  dbPath=p;
 }
 function buildMemoryIndex(conn) {
  const pMap=new Map();
  for(const row of conn.prepare('SELECT id, name FROM gcd_publisher').all()) {
   pMap.set(row.id,String(row.name||'').trim());
  }
  const sDeleted=cols.series.has('deleted')?' WHERE COALESCE(deleted,0)=0':'';
  const sYearBegan=cols.series.has('year_began')?'year_began':'NULL AS year_began';
  const sIssueCount=cols.series.has('issue_count')?'issue_count':'0 AS issue_count';
  const sPubId=cols.series.has('publisher_id')?'publisher_id':'NULL AS publisher_id';
  const rows=conn.prepare('SELECT id, name, '+sYearBegan+', '+sIssueCount+', '+sPubId+' FROM gcd_series'+sDeleted).all();

  const idx=new Map();
  const byId=new Map();
  const list=[];
  const addKey=(k,entry)=>{
   if(!k)return;
   let arr=idx.get(k);
   if(!arr){arr=[];idx.set(k,arr);}
   arr.push(entry);
  };

  for(const r of rows) {
   const name=String(r.name||'').trim();
   if(!name)continue;
   const normName=norm(name);
   const entry={
    id:r.id,
    name,
    normName,
    year_began:r.year_began,
    issue_count:Number(r.issue_count)||0,
    publisher_name:pMap.get(r.publisher_id)||''
   };
   list.push(entry);
   byId.set(entry.id,entry);
   addKey(normName,entry);
   if(/^the\s+/i.test(name)) {
    const noThe=norm(name.replace(/^the\s+/i,''));
    if(noThe&&noThe!==normName)addKey(noThe,entry);
   }
  }
  publisherMap=pMap;
  seriesIndex=idx;
  seriesList=list;
  seriesById=byId;
 }

 function open() {
  if(!dbPath||!fs.existsSync(dbPath))return null;
  if(db)return db;
  const DatabaseSync=getDatabaseSync();
  db=new DatabaseSync(dbPath,{readOnly:true});
  applyRamPragmas(db);
  const colSet=tbl=>new Set(db.prepare('PRAGMA table_info('+tbl+')').all().map(r=>String(r.name||'').toLowerCase()));
  cols={
   series:colSet('gcd_series'),
   issue:colSet('gcd_issue'),
   publisher:colSet('gcd_publisher')
  };
  buildMemoryIndex(db);
  const iDeleted=cols.issue.has('deleted')?' AND COALESCE(deleted,0)=0':'';
  const iOnSale=cols.issue.has('on_sale_date')?'on_sale_date':'NULL AS on_sale_date';
  const iKeyDate=cols.issue.has('key_date')?'key_date':'NULL AS key_date';
  const iPubDate=cols.issue.has('publication_date')?'publication_date':'NULL AS publication_date';
  const iTitle=cols.issue.has('title')?'title':'NULL AS title';
  issueStmt=db.prepare('SELECT id, number, '+iOnSale+', '+iKeyDate+', '+iPubDate+', '+iTitle+' FROM gcd_issue WHERE series_id=?'+iDeleted);
  if(cols.issue.has('barcode')) {
   barcodeExactStmt=db.prepare('SELECT id, series_id, number, barcode, '+iOnSale+', '+iKeyDate+', '+iPubDate+', '+iTitle+' FROM gcd_issue WHERE barcode=?'+iDeleted+' LIMIT 10');
   barcodeLikeStmt=db.prepare('SELECT id, series_id, number, barcode, '+iOnSale+', '+iKeyDate+', '+iPubDate+', '+iTitle+' FROM gcd_issue WHERE barcode LIKE ?'+iDeleted+' LIMIT 10');
  } else {
   barcodeExactStmt=null;barcodeLikeStmt=null;
  }
  return db;
 }

 function status() {
  if(!dbPath)return {connected:false,dbPath:'',seriesCount:0,issueCount:0,indexLoaded:false};
  if(statusCache)return statusCache;
  try {
   const v=verifyGcdDb(dbPath);
   // Eagerly open & build in-memory series/publisher index so first lookup is instant
   try { open(); } catch {}
   statusCache={
    connected:true,
    dbPath,
    seriesCount:seriesList?seriesList.length:v.seriesCount,
    issueCount:v.issueCount,
    indexLoaded:Boolean(seriesIndex),
    hasBarcodeColumn:Boolean(cols&&cols.issue&&cols.issue.has('barcode')),
    mmapBytes:GCD_MMAP_BYTES
   };
   return statusCache;
  }catch(e) {
   return {connected:false,dbPath,seriesCount:0,issueCount:0,indexLoaded:false,error:e.message};
  }
 }

 function findSeriesMatches(rawSeries) {
  const wantSeries=norm(rawSeries);
  if(!wantSeries||!seriesIndex)return [];
  const seen=new Set();
  const out=[];
  const push=list=>{
   if(!list)return;
   for(const sr of list) {
    if(seen.has(sr.id))continue;
    seen.add(sr.id);
    out.push(sr);
    if(out.length>=30)return;
   }
  };
  push(seriesIndex.get(wantSeries));
  if(out.length<30&&!/^the\s+/i.test(rawSeries)) {
   push(seriesIndex.get(norm('The '+rawSeries)));
  }
  if(out.length<30&&/^the\s+/i.test(rawSeries)) {
   push(seriesIndex.get(norm(rawSeries.replace(/^the\s+/i,''))));
  }
  // Fast in-memory prefix fallback if no exact normalized match
  if(!out.length&&seriesList) {
   for(let i=0;i<seriesList.length&&out.length<30;i++) {
    const sr=seriesList[i];
    if(sr.normName.startsWith(wantSeries)) {
     seen.add(sr.id);
     out.push(sr);
    }
   }
  }
  return out;
 }

 function queryIssue(meta,settings={},queryOverride) {
  const conn=open();
  if(!conn||!issueStmt)return [];
  const rawSeries=String(queryOverride||meta.series||'').trim();
  if(!rawSeries)return [];
  const wantSeries=norm(rawSeries);
  const wantPub=C.normalizePublisher(meta.rememberedPublisher||meta.publisher||'');
  const wantYear=String(meta.date||'').slice(0,4);
  const maxIss=Number(meta.seriesMaxIssue)||0;

  const seriesRows=findSeriesMatches(rawSeries);
  if(!seriesRows.length)return [];

  const wantIssue=issueKey(meta.issue);
  const candidates=[];
  for(const sr of seriesRows) {
   const pub=C.normalizePublisher(sr.publisher_name||'');
   let score=78;
   if(sr.normName===wantSeries)score+=10;
   if(wantPub&&pub&&pub.toLowerCase()===wantPub.toLowerCase())score+=8;
   else if(wantPub&&pub&&pub.toLowerCase()!==wantPub.toLowerCase())score-=12;
   if(maxIss&&sr.issue_count&&Number(sr.issue_count)>=maxIss)score+=4;
   else if(maxIss&&sr.issue_count&&Number(sr.issue_count)<maxIss)score-=8;
   if(wantYear&&sr.year_began&&Number(wantYear)>=Number(sr.year_began)&&Number(wantYear)-Number(sr.year_began)<=80)score+=3;

   if(wantIssue) {
    const issues=issueStmt.all(sr.id);
    const match=issues.find(i=>issueKey(i.number)===wantIssue);
    if(match) {
     const d=parseGcdDate(match.on_sale_date,match.key_date,match.publication_date,settings.dateSource);
     let issueScore=score+6;
     if(wantYear&&d&&d.startsWith(wantYear))issueScore+=6;
     else if(wantYear&&d&&Math.abs(Number(d.slice(0,4))-Number(wantYear))>2)issueScore-=15;
     candidates.push({
      source:'Local GCD',
      id:'gcd-'+match.id,
      score:issueScore,
      startYear:Number(sr.year_began)||0,
      label:sr.name+(sr.year_began?' ('+sr.year_began+')':'')+' #'+match.number+(pub?' — '+pub:''),
      meta:{
       series:sr.name,
       issue:String(match.number||meta.issue||''),
       volume:'',
       publisher:pub,
       date:d,
       title:String(match.title||'').trim()
      }
     });
     continue;
    }
   }
   if(!wantIssue) {
    candidates.push({
     source:'Local GCD',
     id:'gcd-s-'+sr.id,
     score,
     startYear:Number(sr.year_began)||0,
     label:sr.name+(sr.year_began?' ('+sr.year_began+')':'')+(pub?' — '+pub:''),
     meta:{series:sr.name,issue:'',volume:'',publisher:pub,date:sr.year_began?String(sr.year_began):'',title:''}
    });
   }
  }
  candidates.sort((a,b)=>b.score-a.score);
  return candidates.slice(0,10);
 }

 function queryBarcode(rawBarcode,settings={}) {
  const conn=open();
  if(!conn||!barcodeExactStmt||!seriesById)return [];
  const digits=String(rawBarcode||'').replace(/\D/g,'');
  if(digits.length<8)return [];

  const exactKeys=[];
  const addKey=k=>{if(k&&k.length>=8&&!exactKeys.includes(k))exactKeys.push(k);};
  addKey(digits);
  if(digits.length>12)addKey(digits.slice(0,12));
  if(digits.length>=13&&digits.startsWith('0')) {
   addKey(digits.slice(1));
   addKey(digits.slice(1,13));
  }

  const seen=new Set();
  const matchedRows=[];
  for(const k of exactKeys) {
   for(const row of barcodeExactStmt.all(k)) {
    if(!seen.has(row.id)){seen.add(row.id);matchedRows.push({row,exact:true});}
   }
  }
  if(!matchedRows.length&&barcodeLikeStmt) {
   const prefixes=[];
   if(digits.length>=12)prefixes.push(digits.slice(0,12));
   if(digits.length>=13&&digits.startsWith('0'))prefixes.push(digits.slice(1,13));
   if(!prefixes.length)prefixes.push(digits);
   for(const pref of prefixes) {
    for(const row of barcodeLikeStmt.all(pref+'%')) {
     if(!seen.has(row.id)){seen.add(row.id);matchedRows.push({row,exact:false});}
    }
   }
  }

  const candidates=[];
  for(const {row,exact} of matchedRows) {
   const sr=seriesById.get(row.series_id);
   if(!sr)continue;
   const pub=C.normalizePublisher(sr.publisher_name||'');
   const d=parseGcdDate(row.on_sale_date,row.key_date,row.publication_date,settings.dateSource);
   candidates.push({
    source:'Local GCD (Barcode)',
    id:'gcd-bc-'+row.id,
    score:exact?100:95,
    startYear:Number(sr.year_began)||0,
    barcode:String(row.barcode||''),
    label:sr.name+(sr.year_began?' ('+sr.year_began+')':'')+' #'+row.number+(pub?' — '+pub:''),
    meta:{
     series:sr.name,
     issue:String(row.number||''),
     volume:'',
     publisher:pub,
     date:d,
     title:String(row.title||'').trim()
    }
   });
  }
  candidates.sort((a,b)=>b.score-a.score);
  return candidates.slice(0,10);
 }
 return {setPath,status,queryIssue,queryBarcode,close,getPath:()=>dbPath,open};
}

module.exports={readZipEntryInfo,verifyGcdDb,extractGcdZip,createLocalGcd,parseGcdDate,GCD_MMAP_BYTES};
