'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const browser = require('./helpers/settings-browser');
const H = require('./helpers/movie-staging');
const { sha256File } = require('../src/core/file-ops');

test('headless Chrome: Movies tab applies ready files, confirms yellow files, and shows errors', { timeout: 60000 }, async t => {
  const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => p && fs.existsSync(p));
  if (!chrome || typeof WebSocket === 'undefined') {
    t.skip('Chrome or WebSocket is unavailable');
    return;
  }
  let scan;
  const b = await browser.start(path.join(__dirname, '..'), H.initial(''), {
    fetchFn: H.fetchFn,
    before: ({ mediaRoot }) => { scan = H.populate(mediaRoot); }
  });
  t.after(() => b.close());

  const wait = async (expr) => {
    for (let i = 0; i < 200; i++) {
      if (await b.evaluate(expr)) return;
      await browser.sleep(50);
    }
    throw new Error('Timed out waiting for: ' + expr + '\nToast: ' + await b.evaluate("document.getElementById('toast').textContent"));
  };
  const q = JSON.stringify;

  const set = b.app.scanStore.set.bind(b.app.scanStore);
  b.app.scanStore.set = (id, item) => {
    if (item.filename === H.HUNGER && !item.manualOverride) {
      item.confidence = 'yellow';
      item.approved = false;
    }
    return set(id, item);
  };

  const runScan = async () => {
    await b.evaluate("document.querySelector('.tab[data-tab=\"movies\"]').click()");
    await b.evaluate("document.getElementById('scanPath').value=" + q(scan) + ";document.getElementById('itemsBody').innerHTML='';document.getElementById('btnScan').click()");
    await wait("document.getElementById('btnScan').textContent==='Scan Folder' && document.getElementById('itemsBody').children.length>0");
  };

  const dsrc = path.join(scan, H.DIGGER), hsrc = path.join(scan, H.HUNGER);
  const dh = sha256File(dsrc), hh = sha256File(hsrc);
  await runScan();
  const rows = await b.evaluate("Array.from(document.querySelectorAll('#itemsBody tr[data-id]')).map(r=>({id:r.dataset.id,text:r.innerText,dest:r.querySelector('.dest-path').textContent}))");
  assert.equal(rows.length, 2);
  const d = rows.find(r => r.text.includes(H.DIGGER));
  const h = rows.find(r => r.text.includes(H.HUNGER));
  assert.ok(d.dest.includes(path.join(scan, '_Movie', 'Digger [2026] {tmdb-1248832}', 'Digger [2026] [EN] [2160p WEB-DL x265 HDR AC3 5.1]')));
  assert.ok(!d.dest.includes('\\'));
  assert.ok(!h.text.includes('[Dub]'), h.text);
  assert.equal(await b.evaluate("document.getElementById('cntReady').textContent"), '1');

  await b.evaluate("document.getElementById('toast').textContent='';document.getElementById('btnApplyReady').click()");
  await wait("document.getElementById('toast').textContent.includes('Applied ') && !document.getElementById('btnApplyReady').disabled");
  assert.match(await b.evaluate("document.getElementById('toast').textContent"), /Applied 1 item/);
  assert.equal(fs.existsSync(dsrc), false);
  assert.equal(fs.existsSync(hsrc), true);
  const ddest = d.dest.replace(/^→\s*/, '');
  assert.equal(sha256File(ddest), dh);

  // Keep the already-moved movie out of the second scan.
  const savedDigger = path.join(b.tmp, 'moved-digger.mkv');
  fs.renameSync(ddest, savedDigger);
  await runScan();
  await b.evaluate("document.querySelector(" + q('#itemsBody tr[data-id="' + h.id + '"]') + ").click()");
  await wait("!!document.querySelector('#previewBody [data-override-item]')");
  await b.evaluate("document.querySelector('#previewBody [data-override-item]').click()");
  await wait("document.getElementById('cntReady').textContent==='1'");

  // Remove the source temporarily: the UI must explain why the file did not move.
  const held = hsrc + '.hold';
  fs.renameSync(hsrc, held);
  await b.evaluate("document.getElementById('toast').textContent='';document.getElementById('btnApplyReady').click()");
  await wait("!!document.getElementById('applyResults') && !document.getElementById('applyResults').classList.contains('hidden') && !document.getElementById('btnApplyReady').disabled");
  const errorText = await b.evaluate("document.getElementById('applyResults').innerText");
  assert.ok(errorText.includes(H.HUNGER), errorText);
  assert.match(errorText, /Source file not found/);
  assert.match(await b.evaluate("document.getElementById('toast').textContent"), /Applied 0 item.*[\s\S]*Source file not found/);
  if (process.env.MS_TEST_SCREENSHOT) {
    const shot = await b.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(process.env.MS_TEST_SCREENSHOT, Buffer.from(shot.data, 'base64'));
  }

  fs.renameSync(held, hsrc);
  await b.evaluate("document.getElementById('toast').textContent='';document.getElementById('btnApplyReady').click()");
  await wait("document.getElementById('toast').textContent.includes('Applied 1 item') && !document.getElementById('btnApplyReady').disabled");
  assert.equal(fs.existsSync(hsrc), false);
  const hdest = await b.evaluate("Array.from(document.querySelectorAll('#itemsBody tr[data-id]')).find(r=>r.querySelector('strong')?.textContent === " + q(H.HUNGER) + ").querySelector('.dest-path').textContent.replace(/^→\\s*/, '')");

  assert.ok(hdest.startsWith(path.join(scan, '_Movie', H.HUNGER_TITLE + ' [2026] {tmdb-1002}', H.HUNGER_TITLE + ' [2026] [EN] [2160p WEB-DL x265 DDP 5.1]')), hdest);
  assert.equal(sha256File(hdest), hh);
  assert.equal(await b.evaluate("document.getElementById('applyResults').classList.contains('hidden')"), true);
  assert.equal(sha256File(savedDigger), dh);
  assert.deepEqual(b.errors, []);
});
