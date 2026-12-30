'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const root=path.join(__dirname,'..');
const b=require('./helpers/settings-browser');
const keyImport=require('../src/core/key-import');
const S=require('../src/core/settings-secrets');
const {createApp}=require('../src/server');
const J=JSON.stringify;
function values(prefix){
 return Object.fromEntries(keyImport.FIELDS.map(([name,,,,,type])=>[name,type==='url'?'http://127.0.0.1:1/'+prefix+'/'+name.toLowerCase():prefix+'-'+name.toLowerCase()]));
}

test('supplied Media Suite keys file is the downloadable template and imports with blank credentials preserved',async()=>{
 const supplied=fs.readFileSync(path.join(root,'media-suite-keys.txt'),'utf8');
 const required=['TMDB_API_KEY','TVDB_API_KEY','ACOUSTID_API_KEY','COMICVINE_API_KEY','METRON_USERNAME','METRON_PASSWORD','PLEX_URL','PLEX_TOKEN','OLLAMA_URL','WHISPER_URL','SONARR_URL','SONARR_API_KEY','RADARR_URL','RADARR_API_KEY','LIDARR_URL','LIDARR_API_KEY','PROWLARR_URL','PROWLARR_API_KEY','DELUGE_URL','DELUGE_PASSWORD'];
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ms-template-'));
 let app;
 try{
  const {ConfigStore}=require('../src/core/config');
  const initial=new ConfigStore(tmp);
  initial.save(b.credentials());
  app=createApp({configDir:tmp,mediaRoot:tmp,fetchFn:async()=>{throw new Error('offline');},skipConnectivity:true,docker:{socketPath:path.join(tmp,'none')}});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+app.server.address().port;
  const post=async body=>{
   const r=await fetch(base+'/api/settings/import-keys',{method:'POST',headers:{'Content-Type':'application/json'},body:J(body)});
   return {status:r.status,data:await r.json()};
  };
  assert.equal(await (await fetch(base+'/keys-template.txt')).text(),supplied);
  for(const name of required)assert.ok(supplied.split(/\r?\n/).some(l=>l.startsWith(name+'=')),name);

  const original=keyImport.parse(supplied);
  assert.deepEqual(original.errors,[]);
  assert.equal(original.items.length,8);
  assert.equal(original.items.every(i=>i.name.endsWith('_URL')),true);
  assert.equal((await post({text:supplied,confirm:true})).status,200);
  for(const [name,field,,,,type='secret'] of keyImport.FIELDS){
   const old=S.getAt(b.credentials(),field.split('.'));
   if(old!==undefined&&!name.endsWith('_URL'))assert.equal(S.getAt(app.config.get(),field.split('.')),old,name);
  }

  const v=values('template');
  const filled=supplied.replace(/^([A-Z0-9_]+)=.*$/gm,(line,name)=>name+'='+v[name]);
  const parsed=keyImport.parse(filled);
  assert.deepEqual(parsed.items.map(i=>i.name),required);
  assert.deepEqual(parsed.warnings,[]);
  assert.equal((await post({text:'# TMDB_API_KEY=must-not-import\n'+filled,confirm:true})).data.imported,required.length);
  const saved=new ConfigStore(tmp).get();
  for(const name of required){
   const f=keyImport.FIELDS.find(x=>x[0]===name);
   assert.equal(S.getAt(saved,f[1].split('.')),v[name],name);
  }
 }finally{
  if(app){app.server.closeAllConnections();await app.close();}
  await require('./helpers/cleanup').cleanupTemp(tmp);
 }
});
