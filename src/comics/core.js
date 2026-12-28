(function (root) {
'use strict';
const PUBLISHERS = ['DC Comics','Marvel Comics','Image Comics','Dark Horse Comics','IDW Publishing','BOOM! Studios','Dynamite','Valiant','Vertigo'];
const ALIASES = {
 'dc':'DC Comics','dc comics':'DC Comics','dc entertainment':'DC Comics',
 'marvel':'Marvel Comics','marvel comics':'Marvel Comics',
 'image':'Image Comics','image comics':'Image Comics',
 'dark horse':'Dark Horse Comics','dark horse comics':'Dark Horse Comics',
 'idw':'IDW Publishing','idw publishing':'IDW Publishing',
 'boom':'BOOM! Studios','boom studios':'BOOM! Studios','boom comics':'BOOM! Studios',
 'dynamite':'Dynamite','dynamite entertainment':'Dynamite',
 'valiant':'Valiant','valiant comics':'Valiant','valiant entertainment':'Valiant',
 'vertigo':'Vertigo','vertigo comics':'Vertigo',
 'oni':'Oni Press','oni press':'Oni Press','archie':'Archie Comics','archie comics':'Archie Comics',
 'viz':'VIZ Media','viz media':'VIZ Media','kodansha':'Kodansha',
 'fantagraphics':'Fantagraphics','fantagraphics books':'Fantagraphics',
 'aftershock':'AfterShock Comics','aftershock comics':'AfterShock Comics',
 'vault':'Vault Comics','vault comics':'Vault Comics','titan':'Titan Comics','titan comics':'Titan Comics',
 'mad cave':'Mad Cave Studios','mad cave studios':'Mad Cave Studios',
 'wildstorm':'WildStorm','dc black label':'DC Black Label',
 'panini':'Panini Comics','panini comics':'Panini Comics','humanoids':'Humanoids',
 'top cow':'Top Cow','top cow productions':'Top Cow','z2 comics':'Z2 Comics',
 'first second':'First Second','skybound':'Skybound','ablaze':'Ablaze','ablaze comics':'Ablaze',
 'ec comics':'EC Comics','dell comics':'Dell Comics','gold key comics':'Gold Key Comics',
 'yen press':'Yen Press','seven seas entertainment':'Seven Seas Entertainment','tokyopop':'Tokyopop',
 'aftershock comics':'AfterShock Comics','zenescope':'Zenescope Entertainment','zenescope entertainment':'Zenescope Entertainment',
 'aspen':'Aspen Comics','aspen comics':'Aspen Comics','aspen mlt':'Aspen Comics','aspen mlt inc':'Aspen Comics',
 'icon':'Icon Comics','icon comics':'Icon Comics','max comics':'MAX Comics','marvel max':'MAX Comics',
 'malibu':'Malibu Comics','malibu comics':'Malibu Comics','skybound entertainment':'Skybound','skybound comics':'Skybound',
 'wildstorm productions':'WildStorm','dc vertigo':'Vertigo','boom! studios':'BOOM! Studios',
 'archie comic publications':'Archie Comics','avatar':'Avatar Press','avatar press':'Avatar Press',
 'ahoy':'AHOY Comics','ahoy comics':'AHOY Comics','black mask':'Black Mask Studios','black mask studios':'Black Mask Studios',
 'comixology':'comiXology','charlton':'Charlton Comics','charlton comics':'Charlton Comics',
 'fawcett':'Fawcett Comics','fawcett comics':'Fawcett Comics','harvey comics':'Harvey Comics',
 'mirage':'Mirage Studios','mirage studios':'Mirage Studios','archie horizon':'Archie Comics',
 'epic comics':'Epic Comics','atlas comics':'Atlas Comics','timeless comics':'Timeless Comics',
 'drawn and quarterly':'Drawn & Quarterly','drawn & quarterly':'Drawn & Quarterly',
 'seven seas':'Seven Seas Entertainment','viz':'VIZ Media','shonen jump':'Shonen Jump',
 'urban comics':'Urban Comics','editorial televisa':'Editorial Televisa','planeta deagostini':'Planeta DeAgostini',
 'planeta cómic':'Planeta Cómic','planeta comic':'Planeta Cómic','ecc ediciones':'ECC Ediciones',
 'norma editorial':'Norma Editorial','carlsen':'Carlsen','editora abril':'Editora Abril',
 'marvel uk':'Marvel UK','dc comics inc':'DC Comics','marvel worldwide':'Marvel Comics',
 'dstlry':'Dstlry','magnetic press':'Magnetic Press','heavy metal':'Heavy Metal','heavy metal magazine':'Heavy Metal',
 'archie comics publications':'Archie Comics','crossgen':'CrossGen','crossgen comics':'CrossGen',
 'acclaim':'Acclaim Comics','acclaim comics':'Acclaim Comics','milestone':'Milestone Comics','milestone comics':'Milestone Comics'
};
const EXT = /\.(cbz|cbr|cb7|cbt|pdf|epub)$/i;
const DEFAULTS = {
 template:'{series} - {issue} ({publisher}) - {date}', padding:3, dateFormat:'YYYY-MM-DD',
 dateSource:'store_date', recursive:true, online:false, comicVineKey:'', allowIncomplete:true,
 saveLookupCache:true, writeComicInfo:false, metronUser:'', metronPassword:'',
 outputDir:'', unknownPublisherFolder:'_Unknown Publisher', unknownYearFolder:'_Unknown Year',
 unknownDecadeFolder:'_Unknown Decade', removeEmptyFolders:false, gcdDbPath:'',
 coverOcrEngine:'cpu', visualDuplicatesEnabled:true, visualDuplicateSensitivity:'normal'
};
const VALID_TOKENS=['series','issue','volume','publisher','date','year','decade','letter','title'];
const FOLDER_PRESETS=[
 {id:'flat',label:'Flat (same folder)',template:'{series} - {issue} ({publisher}) - {date}'},
 {id:'pub-year',label:'Publisher / Year',template:'{publisher}/{year}/{series} - {issue} ({publisher}) - {date}'},
 {id:'pub-series',label:'Publisher / Series',template:'{publisher}/{series}/{series} - {issue} ({publisher}) - {date}'},
 {id:'pub-letter-series',label:'Publisher / Letter / Series',template:'{publisher}/{letter}/{series}/{series} - {issue} ({publisher}) - {date}'}
];
const FIELDS=['series','issue','volume','publisher','date','title'];
function publisher(s) {
 const k=String(s||'').toLowerCase().replace(/[._]/g,' ').replace(/!/g,'').replace(/\s+/g,' ').trim();
 return Object.prototype.hasOwnProperty.call(ALIASES,k)?ALIASES[k]:'';
}
function normalizePublisher(s){return publisher(s)||String(s||'').trim();}
function date(y,m,d) {
 y=String(y||'').trim(); if(!/^\d{4}$/.test(y)||+y<1800||+y>2199)return '';
 const mm=+m||0, dd=+d||0;
 if(!Number.isInteger(mm)||mm<1||mm>12)return y;
 const ym=y+'-'+String(mm).padStart(2,'0');
 const max=new Date(Date.UTC(+y,mm,0)).getUTCDate();
 if(!Number.isInteger(dd)||dd<1||dd>max)return ym;
 return ym+'-'+String(dd).padStart(2,'0');
}
function normalizeDate(s) {
 s=String(s||'').trim();
 const m=s.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?(?:T.*)?$/);
 return m?date(m[1],m[2],m[3]):'';
}
function validInputDate(s) {
 if(!s)return true;
 return /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(s)&&normalizeDate(s)===s;
}
function decode(s) {
 return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,(_,v)=>v.replace(/&/g,'&amp;').replace(/</g,'&lt;'))
 .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(all,e)=>{
   const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
   if(named[e.toLowerCase()]!==undefined)return named[e.toLowerCase()];
   const n=e[1].toLowerCase()==='x'?parseInt(e.slice(2),16):parseInt(e.slice(1),10);
   try{return String.fromCodePoint(n);}catch{return all;}
 });
}
function parseComicInfo(xml) {
 xml=String(xml||'').replace(/<!--[\s\S]*?-->/g,'');
 const root=xml.match(/<(?:\w+:)?ComicInfo(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?ComicInfo\s*>/i);
 if(!root)return {};
 const get=k=>{const m=root[1].match(new RegExp('<(?:\\w+:)?'+k+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:\\w+:)?'+k+'\\s*>','i'));return m?decode(m[1]).trim():'';};
 const out={};
 for(const [k,f] of Object.entries({Series:'series',Number:'issue',Volume:'volume',Title:'title',Publisher:'publisher'})){const v=get(k);if(v)out[f]=v;}
 if(out.publisher)out.publisher=normalizePublisher(out.publisher);
 const d=date(get('Year'),get('Month'),get('Day'));if(d)out.date=d;
 if(out.issue && /annual/i.test(get('Format')) && !/annual/i.test(out.issue))out.issue='Annual '+out.issue;
 return out;
}
function formatIssue(issue,padding=3) {
 let s=String(issue==null?'':issue).trim().replace(/^#\s*/,'');
 if(!s||/^(one[ -]?shot|oneshot)$/i.test(s))return '';
 const p=Math.max(1,Math.min(6,+padding||3));
 s=s.replace(/^(annual|tpb|trade paperback|vol(?:ume)?|hc|hardcover|gn|graphic novel|omnibus|compendium|special)(?=\s|#|\d|$)\s*#?\s*/i,(_,k)=>{
   const map={annual:'Annual',tpb:'TPB','trade paperback':'TPB',vol:'Vol',volume:'Vol',hc:'HC',hardcover:'HC',gn:'GN','graphic novel':'GN',omnibus:'Omnibus',compendium:'Compendium',special:'Special'};
   return map[k.toLowerCase()]+' ';
 }).trim();
 const m=s.match(/^(Annual |TPB |Vol |HC |GN |Omnibus |Compendium |Special )?(-?)(\d+)(?:\.(\d+))?([a-z]{0,2})$/i);
 if(m)return (m[1]||'')+m[2]+m[3].replace(/^0+(?=\d)/,'').padStart(p,'0')+(m[4]!==undefined?'.'+m[4]:'')+(m[5]||'');
 return s;
}
function sanitize(s) {
 return String(s==null?'':s).replace(/[\x00-\x1f\x7f]/g,'')
 .replace(/\s*:\s*/g,' - ').replace(/[\\/<>"|]/g,'-')
 .replace(/[*?]/g,'').replace(/\s+/g,' ').trim();
}
function clean(s) {
 s=String(s||'').replace(/\(\s*\)|\[\s*\]|\{\s*\}/g,'').replace(/\s+/g,' ');
 for(let i=0;i<4;i++)s=s.replace(/(^|\s)-(\s+-)+(?=\s|$)/g,'$1-');
 s=s.replace(/^\s*(?:[-–—]\s*)+/,'').replace(/(?:\s*[-–—])+\s*$/,'');
 return s.replace(/\s+/g,' ').replace(/[. ]+$/g,'').trim();
}
function seriesLetter(series) {
 let s=String(series||'').trim().replace(/^(?:the|an?)\s+/i,'').trim();
 const m=s.match(/[a-z0-9]/i);
 if(!m)return '#';
 return /[a-z]/i.test(m[0])?m[0].toUpperCase():'#';
}
function yearDecade(year) {
 const y=String(year||'').trim();
 if(!/^\d{4}$/.test(y))return '';
 return y.slice(0,3)+'0s';
}
function sanitizeFolderSegment(s) {
 let v=clean(sanitize(s));
 if(!v||v==='.'||v==='..')return '';
 if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(v))v='_'+v;
 return v;
}
function buildTokenValues(meta,st) {
 let d=normalizeDate(meta.date)||'';
 const fullYear=d.slice(0,4);
 if(st.dateFormat==='YYYY'&&d)d=fullYear;
 const vals={};
 for(const f of FIELDS)vals[f]=sanitize(meta[f]);
 vals.issue=sanitize(formatIssue(meta.issue,st.padding));
 vals.date=d;
 vals.year=fullYear;
 vals.decade=yearDecade(fullYear);
 vals.letter=seriesLetter(meta.series);
 return vals;
}
function renderFilenameSegment(tpl,vals,meta,ext) {
 const t=String(tpl||DEFAULTS.template).replace(/([\[(])([^()\[\]]*)([\])])/g,(all,a,inner)=>{
   const toks=[...inner.matchAll(/\{(\w+)\}/g)];
   return toks.length&&toks.every(m=>!vals[m[1]])?'':all;
 });
 const rendered=t.split(/\s+[-–—]\s+/).map(seg=>{
   const toks=[...seg.matchAll(/\{(\w+)\}/g)];
   if(toks.length&&toks.every(m=>!vals[m[1]]))return '';
   return clean(sanitize(seg.replace(/\{(\w+)\}/g,(all,k)=>Object.prototype.hasOwnProperty.call(vals,k)?vals[k]:'')));
 }).filter(Boolean);
 const segments=t.split(/\s+[-–—]\s+/);
 for(let i=segments.length-1;i>0;i--) {
   const leading=segments[i].match(/^\s*\{(\w+)\}/);
   if(!leading||vals[leading[1]])continue;
   const rest=segments[i].slice(leading[0].length).trim();
   if(!/^[\[(]/.test(rest))continue;
   const value=clean(sanitize(rest.replace(/\{(\w+)\}/g,(all,k)=>vals[k]||'')));
   if(!value)continue;
   const previous=clean(sanitize(segments[i-1].replace(/\{(\w+)\}/g,(all,k)=>vals[k]||'')));
   const idx=rendered.indexOf(previous);
   if(previous&&idx>=0) {
     rendered[idx]+=' '+value;
     const j=rendered.indexOf(value,idx+1);
     if(j>=0)rendered.splice(j,1);
   }
 }
 let name=clean(sanitize(rendered.join(' - ')))||'Untitled Comic';
 const suffix=meta&&meta.suffix?clean(sanitize(meta.suffix)):'';
 if(suffix)name=name+' ('+suffix+')';
 if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))name='_'+name;
 const max=Math.max(20,240-ext.length);
 if(name.length>max){
  const ending=suffix?' ('+suffix+')':'';
  if(ending&&ending.length<max-10)name=clean(name.slice(0,max-ending.length).replace(/[\uD800-\uDBFF]$/,''))+ending;
  else name=clean(name.slice(0,max).replace(/[\uD800-\uDBFF]$/,''));
 }
 return name+ext;
}
function renderFolderSegment(seg,vals,st) {
 const toks=[...seg.matchAll(/\{(\w+)\}/g)].map(m=>m[1]);
 if(toks.length&&toks.every(k=>!vals[k])) {
   if(toks.includes('publisher'))return sanitizeFolderSegment(st.unknownPublisherFolder||'_Unknown Publisher');
   if(toks.includes('year'))return sanitizeFolderSegment(st.unknownYearFolder||'_Unknown Year');
   if(toks.includes('decade'))return sanitizeFolderSegment(st.unknownDecadeFolder||'_Unknown Decade');
   if(toks.includes('series'))return '_Unknown Series';
   return '';
 }
 return sanitizeFolderSegment(seg.replace(/\{(\w+)\}/g,(all,k)=>Object.prototype.hasOwnProperty.call(vals,k)?vals[k]:''));
}
function renderPath(meta,settings={},ext='.cbz') {
 const st=Object.assign({},DEFAULTS,settings);
 const vals=buildTokenValues(meta||{},st);
 const raw=String(st.template||DEFAULTS.template).trim();
 let absolutePrefix='',rest=raw,sep='/';
 const winDrive=rest.match(/^([A-Za-z]:[\\/])/);
 const unc=rest.match(/^(\\\\[^\\]+\\[^\\]+\\?)/);
 if(unc) {
   absolutePrefix=unc[1].endsWith('\\')?unc[1]:unc[1]+'\\';
   rest=rest.slice(unc[1].length);sep='\\';
 } else if(winDrive) {
   absolutePrefix=winDrive[1];
   rest=rest.slice(winDrive[1].length);sep=winDrive[1].endsWith('\\')?'\\':'/';
 } else if(rest.startsWith('/')) {
   absolutePrefix='/';rest=rest.slice(1);sep='/';
 } else if(rest.includes('\\')&&!rest.includes('/')) {
   sep='\\';
 }
 const parts=rest.split(/[\\/]+/).filter(p=>p.length>0);
 if(!parts.length) {
   const filename=renderFilenameSegment(DEFAULTS.template,vals,meta,ext);
   return {absolutePrefix,folders:[],filename,relativePath:filename,hasFolders:!!absolutePrefix,displayPath:absolutePrefix+filename};
 }
 const fileTpl=parts.pop();
 const folders=parts.map(seg=>renderFolderSegment(seg,vals,st)).filter(Boolean);
 const filename=renderFilenameSegment(fileTpl,vals,meta,ext);
 const relativePath=folders.length?folders.join('/')+'/'+filename:filename;
 const displayRel=folders.length?folders.join(sep)+sep+filename:filename;
 const hasFolders=folders.length>0||!!absolutePrefix;
 return {absolutePrefix,folders,filename,relativePath,hasFolders,displayPath:absolutePrefix+displayRel};
}
function render(meta,settings={},ext='.cbz') {
 return renderPath(meta,settings,ext).displayPath;
}
function detectVariantTags(filename) {
 const s=String(filename||'');
 const tags=[],seen=new Set();
 const add=label=>{const k=label.toLowerCase();if(!seen.has(k)){seen.add(k);tags.push(label);}};
 const checks=[
   [/\bc2c\b/i,'c2c'],
   [/\b(\d+)\s*covers?\b/i,m=>m[1]+' covers'],
   [/\b(?:dual|double|two)\s*covers?\b/i,'2 covers'],
   [/\bmultiple\s*covers?\b/i,'Multiple covers'],
   [/\b(?:variant|alt|alternate)\s*cover\b/i,'Variant Cover'],
   [/\bvariant\b/i,'Variant'],
   [/\bdirector'?s\s*cut\b/i,"Director's Cut"],
   [/\bdigital(?:-hd)?\b/i,'Digital'],
   [/\b(?:repack|repacked)\b/i,'Repack'],
   [/\bfixed\b/i,'Fixed'],
   [/\bupscaled\b/i,'Upscaled'],
   [/\bhybrid\b/i,'Hybrid'],
   [/\bhd\b/i,'HD'],
   [/\b(\d+)\s*(?:pg|pgs|pages)\b/i,m=>m[1]+'pg']
 ];
 for(const [re,val] of checks) {
   const m=s.match(re);
   if(m)add(typeof val==='function'?val(m):val);
 }
 return tags;
}
const MONTHS=['january','february','march','april','may','june','july','august','september','october','november','december'];
function titleCase(s) {
 s=s.replace(/\s+/g,' ').trim();
 if(s && (s===s.toLowerCase()||s===s.toUpperCase()) && /[a-z]/i.test(s)) {
   if(s===s.toUpperCase()&&s.length<=4&&!s.includes(' '))return s;
   s=s.toLowerCase().replace(/(^|[\s\-'’(])([a-z])/g,(_,a,b)=>a+b.toUpperCase());
   s=s.replace(/\b(Dc|Idw|Fcbd)\b/g,x=>x.toUpperCase());
 }
 return s;
}
function isReleaseTag(v) {
 return /digital|scan|c2c|dcp|zone|empire|minutemen|son of|fixed|repack|hd|upscaled|web|retail|edition|variant|cover|final|v\d|^\d+|\d{3,4}x/i.test(v);
}
function isScannerTag(v) {
 v=String(v||'').trim();
 return /^(?:c2c(?:[\s,;+_-].*)?|\d+\s*(?:pg|pgs|pages?|p)|(?:\d+|two|dual|double|multiple|alt|alternate|variant)\s*covers?|(?:\d+\s*)?of\s*\d+|digital(?:[\s_-].*)?|minutemen(?:[\s_-].*)?|zone(?:[\s_-].*)?|dcp(?:[\s_-].*)?|son of ultron(?:[\s_-].*)?|empire|webrip|web-dl|hdrip|upscaled|repack(?:ed)?|fixed|scanned|scan|hybrid|hq|hd|\d{3,4}\s*dpi|\d{3,4}x\d{3,4})$/i.test(v)
   || /^(?:[\w]+[-_])?(?:empire|dcp|minutemen|c2c|digital)(?:[-_][\w]+)*$/i.test(v);
}
function parseFilename(filename) {
 const base=String(filename).split(/[\\/]/).pop();
 let s=base.replace(EXT,'');
 s=s.replace(/\(([^()]*)\)|\[([^\[\]]*)\]|\{([^{}]*)\}/g,(all,a,b,c)=>{
   const v=(a!==undefined?a:b!==undefined?b:c)||'';
   if(publisher(v)||/^(18|19|20|21)\d{2}$/.test(v.trim()))return all;
   return isScannerTag(v)?' ':all;
 }).replace(/\s+/g,' ').trim();
 const out={series:'',issue:'',volume:'',publisher:'',date:'',title:''};
 const canonical=s.match(/^(.+?) - (.+?) \(([^()]+)\) - (\d{4}(?:-\d{2}(?:-\d{2})?)?)$/);
 if(canonical && validInputDate(canonical[4]) && /^(?:(?:Annual|TPB|Vol|HC|GN|Omnibus|Compendium|Special)(?:\s+-?\d+(?:\.\d+)?[a-z]*)?|-?\d+(?:\.\d+)?[a-z]*)$/i.test(canonical[2])) {
   return Object.assign(out,{series:canonical[1],issue:canonical[2],publisher:normalizePublisher(canonical[3]),date:canonical[4]});
 }
 const noIssue=s.match(/^(.+?) \(([^()]+)\) - (\d{4}(?:-\d{2}(?:-\d{2})?)?)$/);
 if(noIssue&&validInputDate(noIssue[3]))return Object.assign(out,{series:noIssue[1],publisher:normalizePublisher(noIssue[2]),date:noIssue[3]});

 s=s.replace(/_/g,' ').replace(/(?<!\d)\.|\.(?!\d)/g,' ').replace(/\s+/g,' ').trim();
 let year='';
 const full=s.match(/(?:^|[^\d])((?:18|19|20|21)\d{2})-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/);
 if(full) {
   const d=date(full[1],full[2],full[3]);
   if(d){out.date=d;s=s.replace(full[0],/\d/.test(full[0][0])?' ':full[0][0]+' ');}
 }
 const original=s;
 s=s.replace(/[\[({]([^\[\](){}]*)[\])}]/g,(all,inner,index)=>{
   const v=inner.trim();
   if(!v)return ' ';
   const pub=publisher(v);if(pub){out.publisher=pub;return ' ';}
   if(/^(18|19|20|21)\d{2}$/.test(v)){if(!year)year=v;return ' ';}
   const nd=normalizeDate(v);if(nd){out.date=out.date||nd;return ' ';}
   const md=v.match(/^([a-z]+)\s*,?\s*((?:18|19|20|21)\d{2})$/i);
   if(md){const mi=MONTHS.findIndex(m=>m===md[1].toLowerCase()||m.slice(0,3)===md[1].toLowerCase());if(mi>=0){out.date=out.date||date(md[2],mi+1);return ' ';}}
   if(/^(?:#\s*\d+(?:\.\d+)?|(?:v|vol|volume)\.?\s*\d+|annual(?:\s*\d+)?|tpb(?:\s*\d+)?|one[ -]?shot|hc|gn)$/i.test(v))return ' '+v+' ';
   if(all[0]==='(' && /\s-\s*(?:(?:Annual|TPB|Vol)\s+)?\d+(?:\.\d+)?\s*$/i.test(original.slice(0,index)) && !isReleaseTag(v)) {
      out.publisher=v;return ' ';
   }
   if(all[0]==='('&&!out.publisher&&!isReleaseTag(v)&&/(?:\s|#)(?:\d+(?:\.\d+)?|TPB|Annual|One-Shot)\s*$/i.test(original.slice(0,index))&&/^[\p{L}][\p{L}\p{N} &'!.,-]*$/u.test(v))out.publisher=v;
   return ' ';
 });
 if(!out.date) {
   const named=s.match(new RegExp('\\b('+MONTHS.join('|')+')\\s+((?:18|19|20|21)\\d{2})\\b','i'));
   if(named){out.date=date(named[2],MONTHS.indexOf(named[1].toLowerCase())+1);s=s.replace(named[0],' ');}
 }
 s=s.replace(/\b(?:digital|c2c|dcp|webrip|web-dl|hdrip|fixed|repack|zone-empire|minutemen(?:-[\w-]+)?|empire)\b/gi,' ');
 s=s.replace(/\b(?:\d{2,4}p|\d{3,4}x\d{3,4})\b/gi,' ').replace(/\s+/g,' ').trim();

 const aliasKeys=Object.keys(ALIASES).sort((a,b)=>b.length-a.length);
 for(const a of aliasKeys) {
   const esc=[...a].map(ch=>/[a-z0-9 ]/i.test(ch)?ch:'\\'+ch).join('').replace(/\s+/g,'\\s+');
   const re=new RegExp('(?:^|\\s|-)('+esc+'!?)(?=\\s*(?:$|-|\\s(?:18|19|20|21)\\d{2}\\s*$))','i');
   const m=s.match(re);
   if(m&&m.index>0) {
      const before=s.slice(0,m.index);
      if(/\d\s*-?\s*$|\s-\s*$|\b(?:tpb|annual|one.?shot)\s*$/i.test(before)) {
        out.publisher=out.publisher||ALIASES[a];
        s=before+' '+s.slice(m.index+m[0].length);break;
      }
   }
 }
 if(!out.date) {
   const ym=s.match(/\s((?:19|20)\d{2})\s*$/);
   if(ym && (year||/\d/.test(s.slice(0,ym.index)))) {year=year||ym[1];s=s.slice(0,ym.index);}
 }
 out.date=out.date||year;
 s=s.replace(/\s+/g,' ').replace(/(?:\s+-\s*)+$/,'').trim();

 const vm=s.match(/(?:^|\s)(?:v|vol\.?|volume)\s*(\d+)(?=\s|$|-)/i);
 if(vm&&vm.index>0) {
   out.volume=String(+vm[1]);
   s=(s.slice(0,vm.index)+' '+s.slice(vm.index+vm[0].length)).replace(/\s+/g,' ').trim();
 }
 const num='(-?\\d+(?:\\.\\d+)?[a-z]{0,2})';
 let m;
 const annual=s.match(/\s+(annual)(?:\s*#?\s*(\d+(?:\.\d+)?))?(?=\s|$)/i);
 const trade=s.match(/\s+(tpb|trade paperback|hc|hardcover|gn|graphic novel|omnibus|compendium)(?:\s*#?\s*(\d+))?(?=\s|$)/i);
 const one=s.match(/\s+(one[ -]?shot)(?=\s|$)/i);
 if(annual&&annual.index>0) {
   out.series=s.slice(0,annual.index);out.issue='Annual'+(annual[2]?' '+annual[2]:'');
 } else if(trade&&trade.index>0) {
   out.series=s.slice(0,trade.index);out.issue=trade[1]+(trade[2]?' '+trade[2]:'');
 } else if(one&&one.index>0) {
   out.series=s.slice(0,one.index);
 } else {
   const explicit=s.match(new RegExp('(?:\\s+|^)(?:#\\s*|(?:issue|iss|no\\.?)\\s*#?\\s*)'+num+'(?=\\s|$)','i'));
   if(explicit&&explicit.index>0)m=explicit;
   else {
     const attached=s.match(new RegExp('#\\s*'+num+'(?=\\s|$)','i'));
     if(attached&&attached.index>0)m=attached;
   }
   if(!m) {
     const candidates=[...s.matchAll(/(?:^|\s)(-?\d+(?:\.\d+)?(?:[a-z])?)(?=\s|$)/gi)].filter(x=>x.index>0);
     if(candidates.length)m=candidates.find(x=>/^0\d/.test(x[1]))||candidates[candidates.length-1];
   }
   if(m) {
     out.series=s.slice(0,m.index);out.issue=m[1];
     const rest=s.slice(m.index+m[0].length).replace(/^\s*[-–—:]\s*/,'').trim();
     if(rest) {
       const pub=publisher(rest);
       if(pub)out.publisher=out.publisher||pub;
       else out.title=titleCase(rest);
     }
   } else out.series=s;
 }
 out.series=titleCase(out.series.replace(/(?:\s*[-–—]\s*)+$/,'').replace(/^(?:\s*[-–—]\s*)+/,'').trim());
 return out;
}

const PRIMARY_PUBLISHERS=new Set([
 'DC Comics','Marvel Comics','Image Comics','Dark Horse Comics','IDW Publishing','BOOM! Studios','Dynamite','Valiant',
 'Oni Press','Titan Comics','Skybound','Archie Comics','AfterShock Comics','Vault Comics','Aspen Comics',
 'Zenescope Entertainment','Top Cow','WildStorm','Vertigo','Icon Comics','MAX Comics','Malibu Comics','DC Black Label',
 'Mad Cave Studios','Fantagraphics','Ablaze','EC Comics','Dell Comics','Gold Key Comics','VIZ Media','Kodansha',
 'Humanoids','Z2 Comics','First Second','Yen Press','Seven Seas Entertainment','Tokyopop','Avatar Press','AHOY Comics',
 'Black Mask Studios','comixology','Charlton Comics','Fawcett Comics','Harvey Comics','Mirage Studios','Epic Comics',
 'Atlas Comics','Drawn & Quarterly','Dstlry','Magnetic Press','Heavy Metal','CrossGen','Acclaim Comics','Milestone Comics','Marvel UK'
].map(x=>x.toLowerCase()));
function plain(s){return String(s||'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9\u0080-\uffff]+/g,' ').trim();}
function seriesKey(s){return String(s||'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/&/g,' and ').replace(/[^\p{L}\p{N}]/gu,'');}
function publisherKind(s) {
 const raw=String(s||'').trim();if(!raw)return '';
 const k=plain(raw);
 if(/\b(panini|televisa|urban comics|planeta|editora abril|carlsen|ecc ediciones|norma editorial|salvat|hachette|rw lion|lion comics|star comics|egmont|glenat|panini comics|editorial vid|grupo editorial vid|ediciones zinco|forum|manga line|comic house|dargaud|kana|pika|ivrea|ovnipress|mythos|editora mythos|deagostini|de agostini|condor verlag|ehapa|splittermond|saldapress|bao publishing|kurokawa|soleil)\b/.test(k)) {
   // Hachette is also a general book publisher; classify it as a reprint/book publisher.
   if(/\bhachette\b/.test(k))return 'foreign';
   return 'foreign';
 }
 const canonical=normalizePublisher(raw);
 if(PRIMARY_PUBLISHERS.has(canonical.toLowerCase()))return 'primary';
 if(/^(max|icon comics|marvel comics|dc comics|image comics|dark horse|idw|boom studios|dynamite entertainment|valiant comics|skybound|top cow productions|aspen mlt)\b/.test(k)) {
   if(k==='max'||k.startsWith('max comics')||k!=='max'&&!k.startsWith('max'))return 'primary';
 }
 if(/^(dc|marvel|image|dark horse|idw|boom|dynamite|valiant|oni press|titan comics|skybound|archie|aftershock|vault comics|aspen|zenescope|top cow|wildstorm|vertigo|icon comics|malibu comics)\b/.test(k))return 'primary';
 if(/\b(scholastic|penguin|random house|harpercollins|harper collins|simon schuster|simon and schuster|macmillan|hachette|abrams|titan books|del rey|bantam|tor books|pocket books|ballantine|vintage|knopf|doubleday|little brown|bloomsbury|oxford university press|create ?space|createspace|lulu|book club|time life|reader s digest|library binding|turtleback|perfection learning|gallimard|fabbri)\b/.test(k))return 'book';
 return '';
}
function tabRows(rows,filter) {
 return rows.filter(r=>!filter||filter==='all'||(filter==='missing'?String(r.status||'').startsWith('Missing'):String(r.status||'').toLowerCase()===filter));
}
function visibleRows(rows,filter,query) {
 const q=String(query||'').toLowerCase();
 return tabRows(rows,filter).filter(r=>!q||[r.name,r.proposed,r.meta&&r.meta.publisher,r.meta&&r.meta.series].join(' ').toLowerCase().includes(q));
}
function selectedRows(rows,selected,filter,query='') {
 return visibleRows(rows,filter,query).filter(r=>selected.has(r.id));
}
function setSelection(rows,selected,filter,query,value,id) {
 const scope=visibleRows(rows,filter,query);
 for(const r of scope) {
   if(id!==undefined&&id!==null&&Number(r.id)!==Number(id))continue;
   if(value)selected.add(r.id);else selected.delete(r.id);
 }
 return selected;
}

const api={PUBLISHERS,EXT,DEFAULTS,VALID_TOKENS,FOLDER_PRESETS,FIELDS,publisher,normalizePublisher,publisherKind,seriesKey,seriesLetter,yearDecade,detectVariantTags,tabRows,visibleRows,selectedRows,setSelection,date,normalizeDate,validInputDate,decode,parseComicInfo,formatIssue,sanitize,renderPath,render,parseFilename};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.ComicCore=api;
})(typeof globalThis!=='undefined'?globalThis:this);
