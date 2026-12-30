'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const root=path.join(__dirname,'..');
const b=require('./helpers/settings-browser');
const keyImport=require('../src/core/key-import');
const S=require('../src/core/settings-secrets');
const {createApp}=require('../src/server');
const chrome=[process.env.CHROME_PATH,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser'].some(p=>p&&fs.existsSync(p));
const browserOpts={timeout:120000,skip:!chrome?'Chrome unavailable':false};
const J=JSON.stringify;

function migrated(){
 const old=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/settings-v1.0.2.json'),'utf8'));
 for(const k of ['arr','deluge','outputMode','customFutureSetting'])delete old[k];
 for(const p of Object.values(b.fields)){
   const parent=p.length===1?old:old[p[0]];
   if(parent&&typeof parent==='object'&&Object.hasOwn(parent,p.at(-1)))parent[p.at(-1)]='';
 }
 return old;
}
function values(prefix='new'){
 const out={};
 for(const [name,field,id,, ,type] of keyImport.FIELDS){
   if(type==='boolean')out[name]='true';
   else if(type==='url')out[name]='http://127.0.0.1:1/'+prefix+'/'+name.toLowerCase();
   else if(name==='OLLAMA_NUM_CTX')out[name]=prefix==='new'?'8192':'4096';
   else out[name]=prefix+'-'+name.toLowerCase();
 }
 return out;
}
function patch(v=values()){
 const out={};
 for(const [name,field,,,,type] of keyImport.FIELDS){
   const parts=field.split('.');let cur=out;
   for(const p of parts.slice(0,-1))cur=cur[p]||(cur[p]={});
   cur[parts.at(-1)]=type==='boolean'?v[name]==='true':v[name];
 }
 return out;
}
const textFile=v=>Object.entries(v).map(([k,val])=>k+'='+val).join('\n');

async function waitFor(t,expression,label=expression){
 for(let i=0;i<100;i++){
   if(await t.evaluate(expression))return;
   await b.sleep(50);
 }
 throw new Error('Timed out waiting for '+label+'; page state: '+await t.evaluate("JSON.stringify({toast:document.getElementById('toast')?.textContent,import:document.getElementById('keyImportMessage')?.textContent,restore:document.getElementById('backupRestoreMessage')?.textContent})"));
}
async function fill(t,v){
 for(const [name,,id,,,type] of keyImport.FIELDS){
   if(type==='boolean'){
     const checked=await t.evaluate("document.getElementById("+J(id)+").checked");
     if(checked!==(v[name]==='true'))await t.evaluate("document.getElementById("+J(id)+").click()");
   }else{
     await t.evaluate("(()=>{const e=document.getElementById("+J(id)+");e.focus();e.select();})()");
     await t.send('Input.insertText',{text:v[name]});
   }
 }
}
async function check(t,v,label){
 await t.evaluate("document.getElementById('btnViewSettings').click()");
 const disk=t.disk();
 const api=await (await fetch(t.base+'/api/settings')).json();
 for(const [name,field,id,,,type] of keyImport.FIELDS){
   const expected=type==='boolean'?v[name]==='true':v[name];
   assert.equal(S.getAt(disk,field.split('.')),expected,label+' disk '+name);
   assert.equal(S.getAt(api,field.split('.')),expected,label+' API '+name);
   const ui=await t.evaluate("(()=>{const e=document.getElementById("+J(id)+");return e.type==='checkbox'?e.checked:e.value;})()");
   assert.equal(ui,expected,label+' UI '+name);
 }
}
async function save(t,selector){
 await t.evaluate("document.getElementById('settingsSaveError').textContent='';document.getElementById('toast').textContent='';document.querySelector("+J(selector)+").click()");
 await waitFor(t,"['Settings saved'].includes(document.getElementById('toast').textContent)||document.getElementById('settingsSaveError').textContent.length>0",'save result');
 return t.evaluate("document.getElementById('toast').textContent");
}
async function upload(t,input,filename,content){
 const file=path.join(t.tmp,filename);
 fs.writeFileSync(file,content);
 await t.evaluate("window.confirm=()=>true");
 const doc=await t.send('DOM.getDocument');
 const node=await t.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#'+input});
 await t.send('DOM.setFileInputFiles',{nodeId:node.nodeId,files:[file]});
}
async function verifyReloadRestart(t,v){
 await t.open();await check(t,v,'after reload');
 const info=await t.restart();
 assert.notEqual(info.pid,process.pid);
 await check(t,v,'after server restart');
}

for(const kind of ['fresh','migrated from v1.0.2']){
 for(const [position,selector] of [['top','[data-save]'],['bottom','#btnSaveSettings']]){
  test('headless Chrome: '+position+' Save Settings stores every new credential on '+kind+' config',browserOpts,async()=>{
   const t=await b.start(root,kind==='fresh'?null:migrated());
   try{
    if(kind!=='fresh')assert.equal(t.count(),0);
    const v=values();
    await fill(t,v);
    await t.evaluate("document.querySelector('[data-test=\"sonarr\"]').click()");
    await b.sleep(150);
    assert.equal(await save(t,selector),'Settings saved');
    await check(t,v,'after save');
    await verifyReloadRestart(t,v);

    // Blank credentials in either form preserve everything already saved.
    await t.evaluate(J(Object.keys(b.fields))+".forEach(id=>document.getElementById(id).value='')");
    assert.equal(await save(t,selector),'Settings saved');
    for(const [name,field,,,,type='secret'] of keyImport.FIELDS){
      if(type==='secret')assert.equal(S.getAt(t.disk(),field.split('.')),v[name],name);
    }
    assert.deepEqual(t.errors,[]);
   }finally{await t.close();}
  });
 }
}

test('headless Chrome: failed and unverified saves show an error and keep form entries',browserOpts,async()=>{
 const t=await b.start(root,null);
 try{
  await fill(t,values());
  for(const mode of ['http','network','invalid','dropped','write']){
   await t.evaluate("(()=>{window.originalFetch=window.originalFetch||window.fetch;const mode="+J(mode)+";window.fetch=async(u,o)=>{if(String(u)==='/api/settings'&&o&&o.method==='POST'&&mode!=='write'){if(mode==='http')return new Response(JSON.stringify({error:'simulated disk error'}),{status:500});if(mode==='network')throw new Error('simulated network error');if(mode==='invalid')return new Response('<html>bad gateway</html>',{status:502});if(mode==='dropped')return window.originalFetch('/api/settings');}return window.originalFetch(u,o);};})()");
   let restoreWrite=null;
   if(mode==='write'){
    restoreWrite=t.app.config.writeSettings;
    t.app.config.writeSettings=()=>{throw Object.assign(new Error('Could not save settings: simulated write failure'),{status:500});};
   }
   await t.evaluate("document.getElementById('settingsSaveError').textContent='';document.getElementById('toast').textContent=''");
   const message=await save(t,mode==='network'?'#btnSaveSettings':'[data-save]');
   if(restoreWrite)t.app.config.writeSettings=restoreWrite;
   assert.match(message,/^Settings save failed:/,mode);
   assert.equal(await t.evaluate("!document.getElementById('settingsSaveError').classList.contains('hidden')&&!document.getElementById('settingsSaveErrorBottom').classList.contains('hidden')"),true,mode);
   assert.equal(await t.evaluate("document.getElementById('setSonarrKey').value"),values().SONARR_API_KEY);
   assert.equal(fs.existsSync(t.file),false,mode+' should not partially save');
  }
  await t.evaluate("window.fetch=window.originalFetch;document.getElementById('setKeyTmdb').value='********'");
  assert.match(await save(t,'[data-save]'),/masked placeholder.*TMDB API Key/);
  assert.equal(fs.existsSync(t.file),false);
  await t.evaluate("document.getElementById('setKeyTmdb').value="+J(values().TMDB_API_KEY));
  assert.equal(await save(t,'#btnSaveSettings'),'Settings saved');
  await check(t,values(),'retry');
  assert.equal(await t.evaluate("document.getElementById('settingsSaveError').classList.contains('hidden')"),true);
  assert.deepEqual(t.errors,[]);
 }finally{await t.close();}
});

test('headless Chrome: settings arriving late do not erase newly typed credentials',browserOpts,async()=>{
 const init="const f=window.fetch;window.fetch=async(u,o)=>{const r=await f(u,o);if(String(u)==='/api/settings'&&(!o||!o.method||o.method==='GET'))await new Promise(r=>setTimeout(r,1200));return r;};";
 const t=await b.start(root,null,{init});
 try{
  // The helper may already have waited for loading; delay an explicit reload and edit during it.
  await t.evaluate("window.pendingReload=Promise.all([window.MediaSuiteReloadSettings(),window.MediaSuiteReloadConnections()]);0");
  await fill(t,values());
  await t.evaluate('window.pendingReload');
  assert.equal(await save(t,'#btnSaveSettings'),'Settings saved');
  await check(t,values(),'delayed load');
  assert.deepEqual(t.errors,[]);
 }finally{await t.close();}
});

test('key import parser: comments, case, aliases, equals signs, blanks, unknown names and errors',()=>{
 const parsed=keyImport.parse('\uFEFF# comment\r\n\r\n  tmdb_api_key = abc=def#ghi  \r\nmetro = bad\r\nSonarr-Key=sonarr-value\r\nRADARR_API_KEY=\r\nexport PLEX_URL = http://127.0.0.1:1/plex\r\ngrayven_fallback=true\r\nnot a setting\r\n');
 assert.deepEqual(parsed.patch,{apiKeys:{tmdb:'abc=def#ghi'},arr:{sonarr:{apiKey:'sonarr-value'}},plex:{url:'http://127.0.0.1:1/plex'},grayvenFallback:true});
 assert.equal(parsed.items.length,4);
 assert.match(parsed.warnings.join(' '),/unknown name metro/);
 assert.match(parsed.warnings.join(' '),/RADARR_API_KEY is blank/);
 assert.match(parsed.warnings.join(' '),/Line 9/);
 assert.deepEqual(parsed.errors,[]);
 const preview=keyImport.preview(parsed);
 assert.equal(J(preview).includes('abc=def'),false);
 assert.equal(J(preview).includes('sonarr-value'),false);
 assert.equal(keyImport.parse('TMDB_API_KEY=one\nTMDB_KEY=two').errors.length,1);
 assert.equal(keyImport.parse('TMDB_API_KEY=first\nTMDB_KEY=first').items.length,1);
 assert.equal(keyImport.parse('DELUGE_PASSWORD=********').errors.length,1);
 assert.equal(keyImport.parse('SONARR_URL=ftp://example').errors.length,1);
 assert.equal(keyImport.parse('GRAYVEN_FALLBACK=maybe').errors.length,1);
 const template=fs.readFileSync(path.join(root,'keys-template.txt'),'utf8');
 assert.equal(template,keyImport.template());
 assert.equal(template,fs.readFileSync(path.join(root,'media-suite-keys.txt'),'utf8'));
 assert.equal(keyImport.parse(template.replace(/^([A-Z0-9_]+)=.*$/gm,'$1=')).items.length,0);
 const names=new Set(keyImport.FIELDS.map(f=>f[0]));
 for(const p of Object.values(b.fields)){
   assert.ok(keyImport.FIELDS.some(f=>f[1]===p.join('.')),'missing credential '+p.join('.'));
 }
 assert.equal(names.size,keyImport.FIELDS.length);
});

for(const kind of ['fresh','migrated from v1.0.2']){
 test('headless Chrome: Import Keys previews, cancels, saves and persists on '+kind+' config',browserOpts,async()=>{
  const t=await b.start(root,kind==='fresh'?null:migrated());
  try{
   const template=await fetch(t.base+'/keys-template.txt');
   assert.equal(template.status,200);
   assert.match(template.headers.get('content-disposition'),/attachment/);
   assert.equal(await template.text(),fs.readFileSync(path.join(root,'keys-template.txt'),'utf8'));
   assert.equal(await t.evaluate("document.getElementById('downloadKeysTemplate').getAttribute('href')"),'/keys-template.txt');
   const v=values();
   const content='# imported keys\r\n\r\n'+Object.entries(v).map(([k,val])=>'  '+k.toLowerCase()+' = '+val+'  ').join('\r\n')+'\r\nUNKNOWN_SERVICE=ignored\r\n';
   await upload(t,'keyImportFile','keys.txt',content);
   await waitFor(t,"!document.getElementById('keyImportPreview').classList.contains('hidden')");
   const preview=await t.evaluate("document.getElementById('keyImportPreview').textContent");
   assert.match(preview,/unknown name UNKNOWN_SERVICE/);
   for(const [name,,,, ,type='secret'] of keyImport.FIELDS){
     if(type==='secret')assert.equal(preview.includes(v[name]),false,'preview masks '+name);
   }
   assert.equal(await t.evaluate("document.querySelectorAll('#keyImportItems .key-import-row').length"),keyImport.FIELDS.length);
   if(kind==='fresh')assert.equal(fs.existsSync(t.file),false);
   else assert.equal(t.count(),0);
   await t.evaluate("document.getElementById('btnCancelKeyImport').click()");
   assert.equal(await t.evaluate("document.getElementById('keyImportPreview').classList.contains('hidden')"),true);
   if(kind==='fresh')assert.equal(fs.existsSync(t.file),false);

   // A failed write is reported and leaves the preview available for retry.
   await upload(t,'keyImportFile','keys.txt',content);
   await waitFor(t,"!document.getElementById('keyImportPreview').classList.contains('hidden')");
   const original=t.app.config.writeSettings;
   t.app.config.writeSettings=()=>{throw Object.assign(new Error('simulated import write failure'),{status:500});};
   await t.evaluate("document.getElementById('btnConfirmKeyImport').click()");
   await waitFor(t,"document.getElementById('keyImportMessage').textContent.includes('Import failed')");
   t.app.config.writeSettings=original;

   await t.evaluate("window.statusRefreshes=0;const oldRefresh=window.MediaSuiteConnections.refresh;window.MediaSuiteConnections.refresh=()=>{window.statusRefreshes++;return oldRefresh();};document.getElementById('btnConfirmKeyImport').click()");
   await waitFor(t,"document.getElementById('keyImportMessage').textContent.startsWith('Imported')");
   assert.equal(await t.evaluate("document.getElementById('keyImportMessage').textContent"),'Imported '+keyImport.FIELDS.length+' keys');
   assert.equal(await t.evaluate('window.statusRefreshes'),1);
   await check(t,v,'import');
   await verifyReloadRestart(t,v);

   // A later partial import with blanks preserves all other credentials.
   await upload(t,'keyImportFile','partial.txt','TMDB_KEY=changed-tmdb\nPLEX_TOKEN=\n');
   await waitFor(t,"!document.getElementById('keyImportPreview').classList.contains('hidden')");
   await t.evaluate("document.getElementById('btnConfirmKeyImport').click()");
   await waitFor(t,"document.getElementById('keyImportMessage').textContent==='Imported 1 keys'");
   v.TMDB_API_KEY='changed-tmdb';
   await check(t,v,'partial import');
   assert.ok(fs.readdirSync(path.join(t.configDir,'settings-backups')).some(n=>n.includes('before-key-import')));
   assert.deepEqual(t.errors,[]);
  }finally{await t.close();}
 });

 test('headless Chrome: uploaded backup restores every credential on '+kind+' config',browserOpts,async()=>{
  const t=await b.start(root,kind==='fresh'?null:migrated());
  try{
   const v=values('restored');
   const settings={...patch(v),backup:{dir:t.backupDir,autoEnabled:false,keepDays:7,includeApiKeys:true}};
   const backup={format:'media-suite-backup',schemaVersion:1,appVersion:'1.0.3',createdAt:new Date().toISOString(),includeApiKeys:true,settings};
   await upload(t,'backupUploadFile','bad.json','{invalid');
   await waitFor(t,"document.getElementById('backupRestoreMessage').textContent.includes('not valid JSON')");

   await upload(t,'backupUploadFile','backup.json',J(backup));
   await waitFor(t,"document.getElementById('backupRestoreMessage').textContent==='Settings restored!'");
   await check(t,v,'uploaded restore');
   await verifyReloadRestart(t,v);

   // Restore a backup created by Media Suite from the saved-backups list.
   const created=await (await fetch(t.base+'/api/backup/now',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).json();
   assert.equal(created.ok,true);
   for(const p of Object.values(b.fields)){
    const r=await fetch(t.base+'/api/settings/clear-secret',{method:'POST',headers:{'Content-Type':'application/json'},body:J({field:p.join('.'),confirm:true})});
    assert.equal(r.status,200);
   }
   assert.equal(t.count(),0);
   await t.open();
   await waitFor(t,"document.querySelectorAll('[data-restore]').length>0");
   await t.evaluate("window.confirm=()=>true;document.querySelector('[data-restore]').click()");
   await waitFor(t,"document.getElementById('backupRestoreMessage').textContent==='Settings restored!'");
   await check(t,v,'listed restore');
   await verifyReloadRestart(t,v);

   // Restoring a backup without keys keeps the current keys.
   await upload(t,'backupUploadFile','redacted.json',J({format:'media-suite-backup',includeApiKeys:false,settings:{apiKeys:{tmdb:''}}}));
   await waitFor(t,"document.getElementById('backupRestoreMessage').textContent==='Settings restored!'");
   await check(t,v,'redacted restore');
   assert.deepEqual(t.errors,[]);
  }finally{await t.close();}
 });
}

test('API: save, import and restore all credentials on fresh and migrated configs across restarts',async()=>{
 for(const kind of ['fresh','migrated']){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ms-api-keys-'));
  const configDir=path.join(tmp,'config'),mediaRoot=path.join(tmp,'media');
  fs.mkdirSync(configDir);fs.mkdirSync(mediaRoot);
  if(kind==='migrated')fs.writeFileSync(path.join(configDir,'settings.json'),J(migrated()));
  let app,base;
  const start=async()=>{
   app=createApp({configDir,mediaRoot,fetchFn:async()=>{throw new Error('offline');},skipConnectivity:true,docker:{socketPath:path.join(tmp,'none')}});
   await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
   base='http://127.0.0.1:'+app.server.address().port;
  };
  const stop=async()=>{if(app){app.server.closeAllConnections();await app.close();app=null;}};
  const call=async(url,body)=>{
   const r=await fetch(base+url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:J(body)});
   return {status:r.status,data:await r.json()};
  };
  const verify=async v=>{
   const disk=JSON.parse(fs.readFileSync(path.join(configDir,'settings.json'),'utf8'));
   const api=(await call('/api/settings')).data;
   for(const [name,field,,,,type] of keyImport.FIELDS){
    const expected=type==='boolean'?v[name]==='true':v[name];
    assert.equal(S.getAt(disk,field.split('.')),expected,kind+' '+name);
    assert.equal(S.getAt(api,field.split('.')),expected,kind+' API '+name);
   }
  };
  try{
   await start();
   const first=values();
   assert.equal((await call('/api/settings',patch(first))).status,200);
   await stop();await start();await verify(first);

   // Android-style partial save must not overwrite omitted connections.
   assert.equal((await call('/api/settings',{apiKeys:{tmdb:''},metronPassword:null,ollamaModel:first.OLLAMA_MODEL})).status,200);
   await verify(first);
   const invalid=await fetch(base+'/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:'[]'});
   assert.equal(invalid.status,400);

   const second=values('imported');
   const pre=await call('/api/settings/import-keys',{text:textFile(second)});
   assert.equal(pre.status,200);
   assert.equal(J(pre.data).includes(second.TMDB_API_KEY),false);
   await verify(first);
   const imported=await call('/api/settings/import-keys',{text:textFile(second),confirm:true});
   assert.equal(imported.status,200);
   assert.equal(imported.data.imported,keyImport.FIELDS.length);
   await stop();await start();await verify(second);

   for(const text of ['', '# nothing', 'TMDB_API_KEY=a\nTMDB_API_KEY=b', 'UNKNOWN=value']){
     assert.equal((await call('/api/settings/import-keys',{text,confirm:true})).status,400);
     await verify(second);
   }

   for(const p of Object.values(b.fields))assert.equal((await call('/api/settings/clear-secret',{field:p.join('.'),confirm:true})).status,200);
   const backup={format:'media-suite-backup',schemaVersion:1,includeApiKeys:true,settings:patch(first),
     learnedRules:[{tab:'movies',pattern:'example',mapping:{title:'Example'},createdAt:123}],
     libraryLocations:{}};
   const restored=await call('/api/backup/upload',{backup,filename:'backup.json'});
   assert.equal(restored.status,200,J(restored.data));
   await stop();await start();await verify(first);

   const made=await call('/api/backup/now',{dir:path.join(tmp,'backups')});
   assert.equal(made.status,200);
   const exported=JSON.parse(fs.readFileSync(made.data.filePath,'utf8'));
   assert.equal(exported.learnedRules.length,1);
   assert.equal(exported.learnedRules[0].mapping.title,'Example');

   assert.equal((await call('/api/settings',patch(second))).status,200);
   assert.equal((await call('/api/backup/restore',{filePath:made.data.filePath})).status,200);
   await stop();await start();await verify(first);

   const before=fs.readFileSync(path.join(configDir,'settings.json'),'utf8');
   for(const bad of [null,{}, {format:'media-suite-backup',settings:[]},
      {format:'media-suite-backup',settings:{apiKeys:{tmdb:'********'}}},
      {format:'media-suite-backup',settings:{arr:'invalid'}}]){
      assert.equal((await call('/api/backup/upload',{backup:bad})).status,400);
      assert.equal(fs.readFileSync(path.join(configDir,'settings.json'),'utf8'),before);
   }
   const original=app.config.writeSettings;
   app.config.writeSettings=()=>{throw Object.assign(new Error('Could not save settings: disk full'),{status:500});};
   assert.equal((await call('/api/settings',patch(second))).status,500);
   assert.equal((await call('/api/backup/upload',{backup})).status,500);
   app.config.writeSettings=original;
   assert.equal(fs.readFileSync(path.join(configDir,'settings.json'),'utf8'),before);
  }finally{
   await stop();
   await require('./helpers/cleanup').cleanupTemp(tmp);
  }
 }
});
