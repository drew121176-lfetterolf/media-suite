'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DIGGER = 'Digger.2026.2160p.WEB-DL.H.265.HDR.mkv';
const HUNGER = 'The.Hunger.Games.Sunrise.on.the.Reaping.2026.2160p.MA.WEB-DL.DDP5.1.Atmos.H.265-BYNDR.mkv';
const HUNGER_TITLE = 'The Hunger Games Sunrise on the Reaping';
const LEGACY_TEMPLATE = '{title} ({year}){tmdbTag}/{title} ({year}){editionTag}{specTag}.{ext}';
const LEGACY_DEST = 'Video Editing\\Needs To Be Edited\\_Movie';
let fixtures;

function makeFixtures() {
  if (fixtures) return fixtures;
  const out = {
    digger: path.join(__dirname, '../fixtures/movie-digger.mkv'),
    hunger: path.join(__dirname, '../fixtures/movie-hunger.mkv')
  };
  // CI runners may not have ffmpeg. Use recorded probe data there; use real ffprobe locally.
  const available = execFileSync('/bin/sh', ['-c', 'command -v ffprobe || true'], { encoding: 'utf8' }).trim();
  if (!available) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-probe-'));
    const shim = path.join(dir, 'ffprobe');
    fs.writeFileSync(shim, '#!' + process.execPath + '\n' +
      "const fs=require('fs');\n" +
      "const data=JSON.parse(fs.readFileSync(" + JSON.stringify(path.join(__dirname,'../fixtures/movie-probe.json')) + ",'utf8'));\n" +
      "const f=fs.readFileSync(process.argv[process.argv.length-1]);\n" +
      "const d=fs.readFileSync(" + JSON.stringify(out.hunger) + ");\n" +
      "process.stdout.write(JSON.stringify(f.equals(d)?data.hunger:data.digger));\n", { mode: 0o755 });
    process.env.PATH = dir + path.delimiter + process.env.PATH;
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  }
  fixtures = out;
  return out;
}

function populate(mediaRoot) {
  const f = makeFixtures();
  const scan = path.join(mediaRoot, 'Video Editing', 'Needs To Be Edited');
  fs.mkdirSync(scan, { recursive: true });
  fs.copyFileSync(f.digger, path.join(scan, DIGGER));
  fs.copyFileSync(f.hunger, path.join(scan, HUNGER));
  return scan;
}

function initial(backupDir) {
  return {
    settingsVersion: 4,
    transferModeMigratedV103: true,
    mode: 'move',
    outputMode: { movies: 'staging' },
    destinations: { movies: LEGACY_DEST },
    templates: { movies: LEGACY_TEMPLATE },
    apiKeys: { tmdb: 'test-tmdb' },
    metronUser: 'test-user',
    metronPassword: 'test-password',
    freeLookups: false,
    backup: { dir: backupDir, autoEnabled: false }
  };
}

async function fetchFn(url) {
  const u = new URL(String(url));
  if (u.hostname === 'api.themoviedb.org' && u.pathname.endsWith('/search/movie')) {
    const q = u.searchParams.get('query');
    const hunger = /hunger/i.test(q);
    const results = hunger
      ? [{ id: 1002, title: HUNGER_TITLE, release_date: '2026-11-20' }]
      : [{ id: 1248832, title: 'Digger', release_date: '2026-10-02' }];
    return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error('offline test');
}

// Reproduce the reported yellow match while keeping real scanned files.
function markYellow(app) {
  for (const item of app.scanStore.values()) {
    if (item.filename === HUNGER) {
      item.confidence = 'yellow';
      item.approved = false;
    }
  }
}

module.exports = { markYellow, DIGGER, HUNGER, HUNGER_TITLE, LEGACY_TEMPLATE, LEGACY_DEST, populate, initial, fetchFn };
