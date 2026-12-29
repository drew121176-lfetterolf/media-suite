'use strict';
// Started by entrypoint.sh as root, because /var/run/docker.sock is root-only while the app runs as PUID 99.
// Forwards only inspect / start / stop requests; the app enforces the container allowlist.
const http = require('http');
const fs = require('fs');

const upstream = process.argv[2] || '/var/run/docker.sock';
const listen = process.argv[3] || '/run/media-suite-docker.sock';
const uid = Number(process.argv[4] || 99), gid = Number(process.argv[5] || 100);
const ALLOWED = {
  GET: /^\/containers\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\/json$/,
  POST: /^\/containers\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\/(start|stop\?t=5)$/
};

const server = http.createServer((req, res) => {
  const rx = ALLOWED[req.method];
  if (!rx || !rx.test(req.url)) { res.writeHead(403, { 'Content-Type': 'application/json' }); return res.end('{"message":"Not allowed"}'); }
  const up = http.request({ socketPath: upstream, method: req.method, path: req.url, headers: { Host: 'docker' } }, r => {
    let data = '';
    r.on('data', c => { data += c; });
    r.on('end', () => {
      if (req.method === 'GET' && r.statusCode === 200) {
        // Don't leak other containers' environment variables.
        try { const j = JSON.parse(data); data = JSON.stringify({ Id: j.Id, Name: j.Name, State: { Running: !!(j.State && j.State.Running) } }); } catch { data = '{}'; }
      }
      res.writeHead(r.statusCode, { 'Content-Type': 'application/json' });
      res.end(data);
    });
  });
  up.on('error', e => { res.writeHead(502); res.end(JSON.stringify({ message: e.message })); });
  up.end();
});
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 9000)); // let the app send its stop calls
fs.rmSync(listen, { force: true });
server.listen(listen, () => { fs.chownSync(listen, uid, gid); fs.chmodSync(listen, 0o600); });
