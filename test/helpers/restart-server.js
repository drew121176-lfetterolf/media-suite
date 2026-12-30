'use strict';
const path=require('path');
const [root,configDir,mediaRoot,tmp,port]=process.argv.slice(2);
const {createApp}=require(path.join(root,'src/server.js'));
const app=createApp({configDir,mediaRoot,fetchFn:async()=>{throw new Error('offline test');},skipConnectivity:true,docker:{socketPath:path.join(tmp,'none.sock')}});
app.server.listen(Number(port),'127.0.0.1',()=>process.send({port:app.server.address().port,pid:process.pid}));
process.on('SIGTERM',()=>{
 app.server.closeAllConnections();
 app.close().then(()=>process.exit(0),()=>process.exit(1));
});
