'use strict';
const fs=require('fs'),path=require('path'),zlib=require('zlib'),crypto=require('crypto');
const C=require('./core');
const isInfo=n=>/(^|[\\/])comicinfo\.xml$/i.test(n)&&!/(^|[\\/])__MACOSX[\\/]/i.test(n);
const MAX=4*1024*1024;

function crc32(buf) {
 if(typeof zlib.crc32==='function')return zlib.crc32(buf)>>>0;
 let c=0xffffffff;
 for(const b of buf){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}
 return (c^0xffffffff)>>>0;
}
function decodeXml(b) {
 if(b[0]===0xff&&b[1]===0xfe)return b.subarray(2).toString('utf16le');
 if(b[0]===0xfe&&b[1]===0xff){const c=Buffer.from(b.subarray(2));c.swap16();return c.toString('utf16le');}
 return b.toString('utf8').replace(/^\uFEFF/,'');
}
function escapeXml(s) {
 return String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
}
function updateXml(existing,meta) {
 let xml=existing&&existing.trim()?existing:'<?xml version="1.0" encoding="utf-8"?>\n<ComicInfo>\n</ComicInfo>\n';
 if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('Unsupported XML declaration in ComicInfo.xml');
 if(/<ComicInfo\b[^>]*\/>/.test(xml))xml=xml.replace(/<ComicInfo\b([^>]*)\/>/,'<ComicInfo$1>\n</ComicInfo>');
 const root=xml.match(/<ComicInfo(?:\s[^>]*)?>([\s\S]*?)<\/ComicInfo\s*>/);
 if(!root)throw new Error('Existing ComicInfo.xml is invalid; archive was left unchanged');
 let body=root[1];
 const fields={};
 for(const [k,f] of Object.entries({Series:'series',Number:'issue',Volume:'volume',Title:'title',Publisher:'publisher'})) {
  if(meta[f]!==undefined&&meta[f]!==null&&String(meta[f]).trim()!=='')fields[k]=String(meta[f]).trim();
 }
 if(fields.Number&&/^annual\s+/i.test(fields.Number)) {
  fields.Number=fields.Number.replace(/^annual\s+/i,'');
  fields.Format='Annual';
 }
 const d=C.normalizeDate(meta.date);
 if(d) {
  const [y,m,day]=d.split('-');
  fields.Year=String(+y);fields.Month=m?String(+m):'-1';fields.Day=day?String(+day):'-1';
 }
 for(const [k,v] of Object.entries(fields)) {
  const replacement='<'+k+'>'+escapeXml(v)+'</'+k+'>';
  const re=new RegExp('<'+k+'(?:\\s[^>]*)?(?:/>|>[\\s\\S]*?</'+k+'\\s*>)');
  if(re.test(body))body=body.replace(re,()=>replacement);
  else body=body.replace(/\s*$/,'')+'\n  '+replacement+'\n';
 }
 xml=xml.slice(0,root.index)+root[0].slice(0,root[0].indexOf('>')+1)+body+'</ComicInfo>'+xml.slice(root.index+root[0].length);
 xml=xml.replace(/^(<\?xml[^>]*encoding\s*=\s*["'])[^"']+(["'][^>]*\?>)/i,'$1utf-8$2');
 return xml;
}

function writeComicInfo(file,meta) {
 if(!/\.cbz$/i.test(file))return {written:false,skipped:true};
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink())throw new Error('Cannot write metadata to this file');
 const tmp=path.join(path.dirname(file),'.comic-info-'+crypto.randomUUID()+'.tmp');
 let input=null,output=null;
 try {
  input=fs.openSync(file,'r');
  const size=fs.fstatSync(input).size;
  const read=(pos,len)=>{
   if(!Number.isSafeInteger(pos)||!Number.isSafeInteger(len)||pos<0||len<0||pos+len>size)throw new Error('Invalid ZIP archive');
   const b=Buffer.alloc(len);let n=0;
   while(n<len){const k=fs.readSync(input,b,n,len-n,pos+n);if(!k)throw new Error('Truncated ZIP archive');n+=k;}
   return b;
  };
  const tailLen=Math.min(size,65557),tail=read(size-tailLen,tailLen);
  let e=-1;
  for(let i=tail.length-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length){e=i;break;}
  if(e<0)throw new Error('ZIP directory not found');
  const count=tail.readUInt16LE(e+10),cdSize=tail.readUInt32LE(e+12),cdOff=tail.readUInt32LE(e+16);
  if(tail.readUInt16LE(e+4)||tail.readUInt16LE(e+6)||tail.readUInt16LE(e+8)!==count)throw new Error('Multi-part ZIP archives are not supported');
  if(count===0xffff||cdSize===0xffffffff||cdOff===0xffffffff)throw new Error('ZIP64 archives are not supported for metadata writing');
  if(cdOff+cdSize!==size-tailLen+e)throw new Error('Unsupported ZIP archive layout');
  const comment=tail.subarray(e+22);
  const cd=read(cdOff,cdSize),entries=[];
  let p=0;
  for(let i=0;i<count;i++) {
   if(p+46>cd.length||cd.readUInt32LE(p)!==0x02014b50)throw new Error('Invalid ZIP entry');
   const nl=cd.readUInt16LE(p+28),xl=cd.readUInt16LE(p+30),cl=cd.readUInt16LE(p+32);
   const len=46+nl+xl+cl;
   if(p+len>cd.length)throw new Error('Truncated ZIP entry');
   const central=Buffer.from(cd.subarray(p,p+len));
   const flags=central.readUInt16LE(8),method=central.readUInt16LE(10);
   const cs=central.readUInt32LE(20),us=central.readUInt32LE(24),off=central.readUInt32LE(42);
   if(cs===0xffffffff||us===0xffffffff||off===0xffffffff)throw new Error('ZIP64 archives are not supported for metadata writing');
   if(central.readUInt16LE(34))throw new Error('Multi-part ZIP archives are not supported');
   const name=central.subarray(46,46+nl).toString('utf8');
   const h=read(off,30);
   if(h.readUInt32LE(0)!==0x04034b50)throw new Error('Invalid ZIP local header');
   const dataOff=off+30+h.readUInt16LE(26)+h.readUInt16LE(28);
   if(dataOff+cs>cdOff)throw new Error('Invalid ZIP entry size');
   entries.push({central,flags,method,cs,us,off,dataOff,name});
   p+=len;
  }
  if(p!==cd.length)throw new Error('Unsupported ZIP directory data');
  const ordered=entries.slice().sort((a,b)=>a.off-b.off);
  if(ordered.length&&ordered[0].off!==0)throw new Error('Unsupported ZIP archive prefix');
  for(let i=0;i<ordered.length;i++) {
   const en=ordered[i],end=i+1<ordered.length?ordered[i+1].off:cdOff;
   if(end<en.dataOff+en.cs)throw new Error('Overlapping ZIP entries');
   en.end=end;
  }
  const info=entries.filter(x=>isInfo(x.name)).sort((a,b)=>a.name.split('/').length-b.name.split('/').length)[0];
  let existing='';
  if(info) {
   if(info.flags&1)throw new Error('Encrypted ComicInfo.xml');
   if(info.us>MAX||info.cs>MAX)throw new Error('Metadata entry too large');
   const data=read(info.dataOff,info.cs);
   let out;
   if(info.method===0)out=data;
   else if(info.method===8)out=zlib.inflateRawSync(data,{maxOutputLength:MAX});
   else throw new Error('Unsupported ComicInfo.xml compression');
   if(out.length!==info.us||crc32(out)!==info.central.readUInt32LE(16))throw new Error('ComicInfo.xml checksum mismatch');
   existing=decodeXml(out);
  }
  const xml=updateXml(existing,meta);
  if(info&&xml===existing)return {written:false,unchanged:true};
  const raw=Buffer.from(xml,'utf8'),compressed=zlib.deflateRawSync(raw),crc=crc32(raw);
  const name=info?Buffer.from(info.central.subarray(46,46+info.central.readUInt16LE(28))):Buffer.from('ComicInfo.xml');

  output=fs.openSync(tmp,'wx',st.mode&0o777);
  let position=0;
  const write=b=>{
   let n=0;
   while(n<b.length)n+=fs.writeSync(output,b,n,b.length-n);
   position+=b.length;
   if(position>=0xffffffff)throw new Error('Archive is too large for metadata writing');
  };
  const central=[];
  const addInfo=()=>{
   const off=position;
   const local=Buffer.alloc(30);
   local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x0800,6);local.writeUInt16LE(8,8);
   local.writeUInt16LE(0x21,12);
   local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(name.length,26);
   write(local);write(name);write(compressed);
   const c=Buffer.alloc(46);
   c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x0800,8);c.writeUInt16LE(8,10);
   c.writeUInt16LE(0x21,14);c.writeUInt32LE(crc,16);c.writeUInt32LE(compressed.length,20);c.writeUInt32LE(raw.length,24);
   c.writeUInt16LE(name.length,28);c.writeUInt32LE(off,42);
   central.push(c,name);
  };
  const buffer=Buffer.allocUnsafe(1024*1024);
  for(const en of ordered) {
   if(en===info){addInfo();continue;}
   const off=position;
   for(let pos=en.off;pos<en.end;) {
    const len=Math.min(buffer.length,en.end-pos);
    const n=fs.readSync(input,buffer,0,len,pos);
    if(!n)throw new Error('Truncated ZIP archive');
    write(buffer.subarray(0,n));pos+=n;
   }
   en.central.writeUInt32LE(off,42);
   central.push(en.central);
  }
  if(!info)addInfo();
  const newCount=entries.length+(info?0:1);
  if(newCount>=0xffff)throw new Error('Too many ZIP entries');
  const cdStart=position;
  for(const c of central)write(c);
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(newCount,8);end.writeUInt16LE(newCount,10);
  end.writeUInt32LE(position-cdStart,12);end.writeUInt32LE(cdStart,16);end.writeUInt16LE(comment.length,20);
  write(end);write(comment);
  fs.fsyncSync(output);fs.closeSync(output);output=null;
  fs.closeSync(input);input=null;
  const check=require('./archive').readZip(tmp);
  if(!check||check.xml!==xml)throw new Error('Could not verify the updated comic archive');
  const now=fs.statSync(file);
  if(now.size!==st.size||now.mtimeMs!==st.mtimeMs||now.ino!==st.ino)throw new Error('The comic changed while metadata was being written');
  fs.renameSync(tmp,file);
  return {written:true};
 } finally {
  if(input!==null)try{fs.closeSync(input);}catch{}
  if(output!==null)try{fs.closeSync(output);}catch{}
  try{fs.rmSync(tmp,{force:true});}catch{}
 }
}
module.exports={writeComicInfo,updateXml};
