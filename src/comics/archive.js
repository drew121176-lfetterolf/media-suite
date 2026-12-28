'use strict';
const fs=require('fs'),path=require('path'),zlib=require('zlib');
const {execFile}=require('child_process');
const C=require('./core');
const MAX=4*1024*1024;
const MAX_COVER=16*1024*1024;
const isInfo=n=>/(^|[\\/])comicinfo\.xml$/i.test(n)&&!/(^|[\\/])__MACOSX[\\/]/i.test(n);
const IMAGE_EXT=/\.(jpe?g|png|webp|gif|bmp)$/i;
const isImage=n=>!!n&&!n.endsWith('/')&&!n.endsWith('\\')&&IMAGE_EXT.test(n)&&!/(^|[\\/])__MACOSX[\\/]/i.test(n)&&!/(^|[\\/])\._/i.test(n);
const natSort=(a,b)=>a.localeCompare(b,undefined,{numeric:true,sensitivity:'base'});

function mimeForImage(name,buf) {
 if(buf&&buf.length>=4) {
  if(buf[0]===0xff&&buf[1]===0xd8&&buf[2]===0xff)return 'image/jpeg';
  if(buf[0]===0x89&&buf[1]===0x50&&buf[2]===0x4e&&buf[3]===0x47)return 'image/png';
  if(buf[0]===0x47&&buf[1]===0x49&&buf[2]===0x46)return 'image/gif';
  if(buf[0]===0x42&&buf[1]===0x4d)return 'image/bmp';
  if(buf.length>=12&&buf.subarray(0,4).toString('ascii')==='RIFF'&&buf.subarray(8,12).toString('ascii')==='WEBP')return 'image/webp';
 }
 const ext=path.extname(String(name||'')).toLowerCase();
 if(ext==='.png')return 'image/png';
 if(ext==='.webp')return 'image/webp';
 if(ext==='.gif')return 'image/gif';
 if(ext==='.bmp')return 'image/bmp';
 return 'image/jpeg';
}
function decodeXml(b) {
 if(b[0]===0xff&&b[1]===0xfe)return b.subarray(2).toString('utf16le');
 if(b[0]===0xfe&&b[1]===0xff){const c=Buffer.from(b.subarray(2));c.swap16();return c.toString('utf16le');}
 return b.toString('utf8').replace(/^\uFEFF/,'');
}
function parseComicBookInfo(comment) {
 try {
  const text=String(comment||'').replace(/^\uFEFF/,'').replace(/\0+$/,'').trim();
  if(!text)return {};
  let data;
  try{data=JSON.parse(text);}catch(e){
   const a=text.indexOf('{'),b=text.lastIndexOf('}');
   if(a<0||b<=a)return {};
   data=JSON.parse(text.slice(a,b+1));
  }
  if(!data||typeof data!=='object'||Array.isArray(data))return {};
  const nested=Object.keys(data).find(k=>/^ComicBookInfo(?:\/|$)/i.test(k));
  const info=nested?data[nested]:data;
  if(!info||typeof info!=='object'||Array.isArray(info))return {};
  const out={};
  const str=v=>(typeof v==='string'||typeof v==='number')?String(v).trim():'';
  for(const [k,f] of Object.entries({series:'series',issue:'issue',publisher:'publisher',title:'title',volume:'volume'})) {
   const v=str(info[k]);if(v)out[f]=v;
  }
  if(!out.issue&&str(info.number))out.issue=str(info.number);
  if(out.publisher)out.publisher=C.normalizePublisher(out.publisher);
  const d=C.date(info.publicationYear,info.publicationMonth,info.publicationDay);
  if(d)out.date=d;
  return out;
 }catch(e){return {};}
}
function withZip(file,fn) {
 const fd=fs.openSync(file,'r');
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
  if(e<0)throw new Error('ZIP directory not found');
  const commentLen=tail.readUInt16LE(e+20);
  const comment=commentLen?tail.subarray(e+22,e+22+commentLen).toString('utf8'):'';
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
  if(cdSize>64*1024*1024)throw new Error('ZIP directory too large');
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
  function get(name,maxBytes=MAX) {
   const en=entries.find(x=>x.name===name);if(!en)return null;
   if(en.flags&1)throw new Error('Encrypted archive entry');
   if(en.us>maxBytes||en.cs>maxBytes*2)throw new Error('Archive entry too large');
   const h=read(en.off,30);
   if(h.readUInt32LE(0)!==0x04034b50)throw new Error('Invalid ZIP entry header');
   const raw=read(en.off+30+h.readUInt16LE(26)+h.readUInt16LE(28),en.cs);
   if(en.method===0)return raw;
   if(en.method===8)return zlib.inflateRawSync(raw,{maxOutputLength:maxBytes});
   throw new Error('Unsupported ZIP compression method '+en.method);
  }
  return fn({entries,comment,size,get});
 } finally {fs.closeSync(fd);}
}
function readZip(file) {
 return withZip(file,({entries,comment,get})=>{
  const info=entries.filter(x=>isInfo(x.name)).sort((a,b)=>a.name.split(/[\\/]/).length-b.name.split(/[\\/]/).length)[0];
  if(info){const data=get(info.name);if(data)return {xml:decodeXml(data)};}
  if(comment){const cbi=parseComicBookInfo(comment);if(Object.keys(cbi).length)return {comicBookInfo:cbi};}
  if(/\.epub$/i.test(file)) {
   const container=entries.find(x=>x.name.toLowerCase()==='meta-inf/container.xml');
   if(container) {
    const c=decodeXml(get(container.name)||Buffer.alloc(0));
    const m=c.match(/full-path=["']([^"']+)["']/i);
    const opf=m&&entries.find(x=>x.name===m[1]);
    if(opf) {
     const xml=decodeXml(get(opf.name)||Buffer.alloc(0));
     const tag=k=>{const r=xml.match(new RegExp('<(?:dc:)?'+k+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:dc:)?'+k+'\\s*>','i'));return r?C.decode(r[1]).trim():'';};
     const epub={};
     const title=tag('title'),pub=tag('publisher'),d=C.normalizeDate(tag('date'));
     if(title)epub.series=title;if(pub)epub.publisher=C.normalizePublisher(pub);if(d)epub.date=d;
     return {epub};
    }
   }
  }
  return null;
 });
}
function readTar(file) {
 const fd=fs.openSync(file,'r');
 try {
  const total=fs.fstatSync(fd).size,h=Buffer.alloc(512);let off=0;
  while(off+512<=total) {
   if(fs.readSync(fd,h,0,512,off)<512||h.every(b=>b===0))break;
   const name=h.subarray(0,100).toString('utf8').replace(/\0.*$/,'');
   const prefix=h.subarray(345,500).toString('utf8').replace(/\0.*$/,'');
   const full=prefix?prefix+'/'+name:name;
   const sz=parseInt(h.subarray(124,136).toString('ascii').replace(/\0.*$/,'').trim()||'0',8)||0;
   off+=512;
   if(isInfo(full)&&sz>0&&sz<=MAX) {
    const b=Buffer.alloc(sz);fs.readSync(fd,b,0,sz,off);
    return {xml:decodeXml(b)};
   }
   off+=Math.ceil(sz/512)*512;
  }
  return null;
 } finally {fs.closeSync(fd);}
}
function readTarCover(file) {
 const fd=fs.openSync(file,'r');
 try {
  const total=fs.fstatSync(fd).size,h=Buffer.alloc(512);let off=0;
  const images=[];
  while(off+512<=total) {
   if(fs.readSync(fd,h,0,512,off)<512||h.every(b=>b===0))break;
   const name=h.subarray(0,100).toString('utf8').replace(/\0.*$/,'');
   const prefix=h.subarray(345,500).toString('utf8').replace(/\0.*$/,'');
   const full=prefix?prefix+'/'+name:name;
   const sz=parseInt(h.subarray(124,136).toString('ascii').replace(/\0.*$/,'').trim()||'0',8)||0;
   off+=512;
   if(isImage(full)&&sz>0)images.push({name:full,off,sz});
   off+=Math.ceil(sz/512)*512;
  }
  images.sort((a,b)=>natSort(a.name,b.name));
  if(!images.length)return {pageCount:0,coverName:'',buf:null};
  const first=images[0];
  let buf=null;
  if(first.sz<=MAX_COVER){buf=Buffer.alloc(first.sz);fs.readSync(fd,buf,0,first.sz,first.off);}
  return {pageCount:images.length,coverName:first.name,buf};
 } finally {fs.closeSync(fd);}
}
const {execFileSync}=require('child_process');
const os=require('os');
const crypto=require('crypto');

let _detectedTools=null;
let _detectedResizer=undefined;

function commandExists(cmd) {
 try {
  if(path.isAbsolute(cmd))return fs.existsSync(cmd);
  const whichCmd=process.platform==='win32'?'where':'which';
  execFileSync(whichCmd,[cmd],{stdio:'ignore',timeout:2000,windowsHide:true});
  return true;
 }catch{return false;}
}

function tools() {
 if(_detectedTools!==null)return _detectedTools;
 const candidates=[];
 if(process.platform==='win32') {
  for(const e of ['ProgramFiles','ProgramFiles(x86)'])if(process.env[e]) {
   for(const sub of [['WinRAR','UnRAR.exe'],['7-Zip','7z.exe']]) {
    const p=path.join(process.env[e],...sub);if(fs.existsSync(p))candidates.push(p);
   }
  }
  candidates.push('unrar.exe','7z.exe','tar.exe');
 } else {
  // Prefer real unrar for RAR5, then 7z/7za, then bsdtar, then unrar-free
  candidates.push('unrar','7z','7za','bsdtar','unrar-free');
 }
 _detectedTools=candidates.filter(commandExists);
 return _detectedTools;
}

function detectResizer() {
 if(_detectedResizer!==undefined)return _detectedResizer;
 if(commandExists('vipsthumbnail'))_detectedResizer='vipsthumbnail';
 else if(commandExists('ffmpeg'))_detectedResizer='ffmpeg';
 else _detectedResizer=null;
 return _detectedResizer;
}

function escapeBsdtarPattern(name) {
 return String(name||'').replace(/([\\*?\[\]])/g,'\\$1');
}

function run(cmd,args,maxBuf=MAX*2) {
 return new Promise((resolve,reject)=>execFile(cmd,args,{encoding:'buffer',maxBuffer:maxBuf,timeout:10000,windowsHide:true},(err,out)=>{
  if(err)reject(err);else resolve(out);
 }));
}

function runWithInput(cmd,args,inputBuf,maxBuf=MAX_COVER) {
 return new Promise((resolve,reject)=>{
  const child=execFile(cmd,args,{encoding:'buffer',maxBuffer:maxBuf,timeout:10000,windowsHide:true},(err,out)=>{
   if(err)reject(err);else resolve(out);
  });
  if(child.stdin) {
   child.stdin.on('error',()=>{});
   child.stdin.end(inputBuf);
  }
 });
}

async function resizeCoverBuffer(buf,mimeType,opts={}) {
 if(!buf||!buf.length)return {buf,mimeType};
 const maxWidth=Number(opts.maxWidth)||760;
 const quality=Number(opts.quality)||84;
 const resizer=detectResizer();
 if(!resizer)return {buf,mimeType};
 try {
  if(resizer==='vipsthumbnail') {
   const ext=mimeType==='image/png'?'.png':mimeType==='image/webp'?'.webp':'.jpg';
   const tmpIn=path.join(os.tmpdir(),'cr-cov-'+crypto.randomUUID()+ext);
   const tmpOut=path.join(os.tmpdir(),'cr-cov-'+crypto.randomUUID()+'.jpg');
   try {
    fs.writeFileSync(tmpIn,buf);
    await run('vipsthumbnail',[tmpIn,'--size',maxWidth+'x','-o',tmpOut+'[Q='+quality+',strip]'],MAX_COVER);
    const out=fs.readFileSync(tmpOut);
    if(out&&out.length)return {buf:out,mimeType:'image/jpeg'};
   } finally {
    try{fs.unlinkSync(tmpIn);}catch{}
    try{fs.unlinkSync(tmpOut);}catch{}
   }
  } else if(resizer==='ffmpeg') {
   const qscale=Math.max(2,Math.min(12,Math.round((100-quality)/4)));
   const out=await runWithInput('ffmpeg',[
    '-hide_banner','-loglevel','error',
    '-i','pipe:0',
    '-vf',"scale='min("+maxWidth+",iw)':-2",
    '-frames:v','1',
    '-q:v',String(qscale),
    '-f','image2pipe','-vcodec','mjpeg','pipe:1'
   ],buf,MAX_COVER);
   if(out&&out.length)return {buf:out,mimeType:'image/jpeg'};
  }
 }catch{}
 return {buf,mimeType};
}

async function externalListAndExtract(file,cmds,pickEntry,maxBuf=MAX*2) {
 for(const cmd of cmds) {
  const base=path.basename(cmd).toLowerCase().replace(/\.exe$/,'');
  try {
   let names=[];
   if(base==='unrar') {
    names=(await run(cmd,['lb','-p-','--',file],maxBuf)).toString('utf8').split(/\r?\n/).filter(Boolean);
   } else if(base==='unrar-free') {
    const out=(await run(cmd,['-t',file],maxBuf)).toString('utf8');
    names=out.split(/\r?\n/).map(l=>l.trim()).filter(l=>l&&!/^(unrar|Archive|Pathname|---)/i.test(l));
   } else if(base==='bsdtar'||base==='tar') {
    names=(await run(cmd,['-tf',file],maxBuf)).toString('utf8').split(/\r?\n/).filter(Boolean);
   } else {
    const listing=(await run(cmd,['l','-slt','-ba','-p-',file],maxBuf)).toString('utf8');
    names=listing.split(/\r?\n/).filter(l=>l.startsWith('Path = ')).map(l=>l.slice(7)).filter(Boolean);
   }
   const picked=pickEntry(names);
   if(!picked)return null;
   if(!picked.name)return picked;
   let data=null;
   if(base==='unrar') {
    data=await run(cmd,['p','-inul','-p-','--',file,picked.name],maxBuf);
   } else if(base==='bsdtar'||base==='tar') {
    data=await run(cmd,['-xOf',file,'--',escapeBsdtarPattern(picked.name)],maxBuf);
   } else if(base==='unrar-free') {
    const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'cr-rar-'));
    try {
     await run(cmd,['-x','-f',file,tmpDir],maxBuf);
     const candidate=path.join(tmpDir,picked.name);
     if(fs.existsSync(candidate))data=fs.readFileSync(candidate);
    } finally {
     try{fs.rmSync(tmpDir,{recursive:true,force:true});}catch{}
    }
   } else {
    data=await run(cmd,['e','-so','-spd','-p-',file,picked.name],maxBuf);
   }
   return Object.assign({},picked,{data});
  } catch(e) { /* Try the next installed extractor. */ }
 }
 return null;
}

async function external(file,cmds) {
 const res=await externalListAndExtract(file,cmds,names=>{
  const name=names.filter(isInfo).sort((a,b)=>a.split(/[\\/]/).length-b.split(/[\\/]/).length)[0];
  return name?{name}:null;
 });
 if(res&&res.data) {
  const meta=C.parseComicInfo(decodeXml(res.data));
  if(Object.keys(meta).length)return {xml:decodeXml(res.data)};
 }
 return null;
}

async function extract(file,opts={}) {
 let magic=Buffer.alloc(8);
 try {const fd=fs.openSync(file,'r');try{fs.readSync(fd,magic,0,8,0);}finally{fs.closeSync(fd);}}catch(e){return {meta:{},source:'',warning:e.message};}
 try {
  let result=null;
  const isZipMagic=magic[0]===0x50&&magic[1]===0x4b;
  const isRarMagic=magic[0]===0x52&&magic[1]===0x61&&magic[2]===0x72&&magic[3]===0x21;
  // Handle ZIP magic bytes first (covers both .cbz and misnamed ZIP files saved with .cbr extension)
  if(isZipMagic)result=readZip(file);
  else if(isRarMagic||/\.(cbr|cb7)$/i.test(file))result=await external(file,opts.commands||tools());
  else if(/\.cbt$/i.test(file))result=readTar(file);
  else if(/\.cbz$/i.test(file))throw new Error('Invalid ZIP archive');
  if(result&&result.xml){const meta=C.parseComicInfo(result.xml);if(Object.keys(meta).length)return {meta,source:'ComicInfo.xml'};}
  if(result&&result.comicBookInfo&&Object.keys(result.comicBookInfo).length)return {meta:result.comicBookInfo,source:'ComicBookInfo'};
  if(result&&result.epub&&Object.keys(result.epub).length)return {meta:result.epub,source:'EPUB'};
  return {meta:{},source:''};
 }catch(e){return {meta:{},source:'',warning:'Could not read embedded metadata; using filename. '+e.message};}
}

async function extractCover(file,opts={}) {
 let size=0,magic=Buffer.alloc(8);
 try {
  size=fs.statSync(file).size;
  const fd=fs.openSync(file,'r');
  try{fs.readSync(fd,magic,0,8,0);}finally{fs.closeSync(fd);}
 }catch(e){return {buffer:null,dataUrl:'',mimeType:'',pageCount:0,size,coverName:'',error:e.message};}
 try {
  let pageCount=0,coverName='',buf=null;
  const isZipMagic=magic[0]===0x50&&magic[1]===0x4b;
  const isRarMagic=magic[0]===0x52&&magic[1]===0x61&&magic[2]===0x72&&magic[3]===0x21;
  if(isZipMagic&&!/\.epub$/i.test(file)) {
   const r=withZip(file,({entries,get})=>{
    const imgs=entries.filter(x=>isImage(x.name)).sort((a,b)=>natSort(a.name,b.name));
    if(!imgs.length)return {pageCount:0,coverName:'',buf:null};
    let data=null;
    try{data=get(imgs[0].name,MAX_COVER);}catch{}
    return {pageCount:imgs.length,coverName:imgs[0].name,buf:data};
   });
   pageCount=r.pageCount;coverName=r.coverName;buf=r.buf;
  } else if(/\.cbt$/i.test(file)) {
   const r=readTarCover(file);
   pageCount=r.pageCount;coverName=r.coverName;buf=r.buf;
  } else if(isRarMagic||/\.(cbr|cb7)$/i.test(file)) {
   const r=await externalListAndExtract(file,opts.commands||tools(),names=>{
    const imgs=names.filter(isImage).sort(natSort);
    return {pageCount:imgs.length,name:imgs[0]||''};
   },MAX_COVER);
   if(r){pageCount=r.pageCount||0;coverName=r.name||'';buf=r.data||null;}
  }
  if(!buf||!buf.length)return {buffer:null,dataUrl:'',mimeType:'',pageCount,size,coverName};
  let mimeType=mimeForImage(coverName,buf);
  let dataUrl='';
  if(typeof opts.resize==='function') {
   try {
    const resized=await opts.resize(buf,mimeType,opts);
    if(resized&&resized.buf){buf=resized.buf;mimeType=resized.mimeType||mimeType;}
    if(resized&&resized.dataUrl){dataUrl=resized.dataUrl;mimeType=resized.mimeType||mimeType;}
   }catch{}
  } else if(opts.maxWidth) {
   const resized=await resizeCoverBuffer(buf,mimeType,{maxWidth:opts.maxWidth,quality:opts.quality});
   if(resized&&resized.buf){buf=resized.buf;mimeType=resized.mimeType||mimeType;}
  }
  if(opts.includeDataUrl&&!dataUrl)dataUrl='data:'+mimeType+';base64,'+buf.toString('base64');
  return {buffer:buf,dataUrl,mimeType,pageCount,size,coverName};
 }catch(e){return {buffer:null,dataUrl:'',mimeType:'',pageCount:0,size,coverName:'',error:e.message};}
}

module.exports={extract,extractCover,readZip,parseComicBookInfo,resizeCoverBuffer,escapeBsdtarPattern,tools,detectResizer};
