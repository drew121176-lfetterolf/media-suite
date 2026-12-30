'use strict';
const fs=require('fs'),os=require('os'),path=require('path');
const {spawn}=require('child_process');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function credentials(){
 return {
  apiKeys:{tmdb:'test-tmdb',tvdb:'test-tvdb',acoustid:'test-acoustid',comicvine:'test-comicvine'},
  metronUser:'test-metron-user',metronPassword:'test-metron-password',
  plex:{url:'http://127.0.0.1:1/plex',token:'test-plex'},
  arr:Object.fromEntries(['sonarr','radarr','lidarr','prowlarr'].map(k=>[k,{url:'http://127.0.0.1:1/'+k,apiKey:'test-'+k}])),
  deluge:{url:'http://127.0.0.1:1/deluge',password:'test-deluge'}
 };
}
const fields={
 setKeyTmdb:['apiKeys','tmdb'],setKeyTvdb:['apiKeys','tvdb'],setKeyAcoustid:['apiKeys','acoustid'],setKeyComicvine:['apiKeys','comicvine'],
 setMetronUser:['metronUser'],setMetronPass:['metronPassword'],setPlexToken:['plex','token'],
 setSonarrKey:['arr','sonarr','apiKey'],setRadarrKey:['arr','radarr','apiKey'],setLidarrKey:['arr','lidarr','apiKey'],setProwlarrKey:['arr','prowlarr','apiKey'],
 setDelugePass:['deluge','password']
};
const get=(o,p)=>p.reduce((a,k)=>a==null?undefined:a[k],o);

async function start(root, initial, extra={}){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ms-keys-'));
 const configDir=path.join(tmp,'config'),mediaRoot=path.join(tmp,'media'),profile=path.join(tmp,'chrome');
 fs.mkdirSync(configDir);fs.mkdirSync(mediaRoot);
 const file=path.join(configDir,'settings.json');
 const backupDir=path.join(tmp,'backups');
 if(initial)fs.writeFileSync(file,JSON.stringify({backup:{dir:backupDir,autoEnabled:false},...initial},null,2));
 if(extra.before)extra.before({tmp,configDir,mediaRoot,backupDir,file});
 const {createApp}=require(path.join(root,'src/server.js'));
 const app=createApp({configDir,mediaRoot,fetchFn:extra.fetchFn||(async()=>{throw new Error('offline test')}),connectionTimeoutMs:extra.connectionTimeoutMs,skipConnectivity:true,docker:{socketPath:path.join(tmp,'none.sock')}});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port;
 const chrome=[process.env.CHROME_PATH,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser'].find(p=>p&&fs.existsSync(p));
 const proc=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=1280,1000','about:blank'],{stdio:'ignore'});
 let child=null;
 let stopped=false;
 const closeOriginal=async()=>{
   if(stopped)return;
   stopped=true;
   app.server.closeAllConnections();
   await app.close();
 };
 const stopChild=async()=>{
   if(!child)return;
   const c=child;child=null;
   if(c.exitCode!==null||c.signalCode!==null)return;
   const exited=new Promise(r=>c.once('exit',r));
   c.kill('SIGTERM');
   await Promise.race([exited,sleep(3000)]);
   if(c.exitCode===null&&c.signalCode===null){c.kill('SIGKILL');await exited;}
 };
 let ws;
 const close=async()=>{
  try{if(ws)ws.close();}catch{}
  if(proc.exitCode===null){const exited=new Promise(r=>proc.once('exit',r));proc.kill('SIGTERM');await Promise.race([exited,sleep(2000)]);if(proc.exitCode===null)proc.kill('SIGKILL');}
  await stopChild();
  await closeOriginal();
  await require('./cleanup').cleanupTemp(tmp);
 };
 try{
 let port;
 for(let i=0;i<100&&!port;i++){try{port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split(String.fromCharCode(10))[0]);}catch{}if(!port)await sleep(100);}
 if(!port)throw new Error('Chrome did not start');
 let targets=[],pageTarget;
 for(let i=0;i<100&&!pageTarget;i++){
   try{targets=await(await fetch('http://127.0.0.1:'+port+'/json')).json();pageTarget=targets.find(x=>x.type==='page');}catch{}
   if(!pageTarget)await sleep(100);
 }
 if(!pageTarget)throw new Error('Chrome page did not open');
 ws=new WebSocket(targets.find(x=>x.type==='page').webSocketDebuggerUrl);
 await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});
 let seq=0;const pending=new Map(),errors=[];
 ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);if(m.error)p.rej(new Error(m.error.message));else p.res(m.result);}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);};
 const send=(method,params={})=>new Promise((res,rej)=>{const id=++seq;pending.set(id,{res,rej});ws.send(JSON.stringify({id,method,params}));});
 const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 await send('Runtime.enable');await send('Page.enable');
 if(extra.init)await send('Page.addScriptToEvaluateOnNewDocument',{source:extra.init});
 const open=async()=>{
  await send('Page.navigate',{url:'about:blank'});
  await send('Page.navigate',{url:base+'/?r='+Date.now()});
  for(let i=0;i<100;i++){
   await sleep(50);
   try{if(await evaluate("document.readyState==='complete' && !!document.getElementById('setSonarrUrl')?.value && !!document.getElementById('btnViewSettings')"))break;}catch{}
  }
  await evaluate("document.getElementById('btnViewSettings').click()");
  await sleep(300);
 };
 await open();
 const values=()=>evaluate("Object.fromEntries("+JSON.stringify(Object.keys(fields))+".map(id=>[id,document.getElementById(id).value]))");
 const disk=()=>JSON.parse(fs.readFileSync(file,'utf8'));
 const count=()=>Object.values(fields).filter(p=>!!get(disk(),p)).length;
 const restart=async()=>{
  await closeOriginal();
  await stopChild();
  const port=new URL(base).port;
  child=spawn(process.execPath,[path.join(__dirname,'restart-server.js'),root,configDir,mediaRoot,tmp,port],{
    stdio:['ignore','ignore','pipe','ipc']
  });
  const c=child;
  let log='';
  c.stderr.on('data',d=>{log+=d;});
  const info=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Restart timed out: '+log)),10000);
    c.once('message',m=>{clearTimeout(timer);resolve(m);});
    c.once('exit',code=>{clearTimeout(timer);reject(new Error('Restarted server exited '+code+': '+log));});
    c.once('error',e=>{clearTimeout(timer);reject(e);});
  });
  await open();
  return info;
 };
 return {tmp,configDir,mediaRoot,backupDir,file,app,base,send,evaluate,open,restart,values,disk,count,errors,close};
 }catch(e){await close();throw e;}
}

module.exports = { start, credentials, fields, get, sleep };
