'use strict';
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

function xmlEsc(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildMetronInfoXml(meta = {}) {
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<MetronInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="MetronInfo.xsd">'
  ];
  if (meta.metronId || meta.comicvineId || meta.gcdId) {
    lines.push('  <IDS>');
    if (meta.metronId) lines.push(`    <ID source="Metron" primary="true">${xmlEsc(meta.metronId)}</ID>`);
    if (meta.comicvineId) lines.push(`    <ID source="Comic Vine">${xmlEsc(meta.comicvineId)}</ID>`);
    if (meta.gcdId) lines.push(`    <ID source="Grand Comics Database">${xmlEsc(meta.gcdId)}</ID>`);
    lines.push('  </IDS>');
  }
  if (meta.publisher) {
    lines.push('  <Publisher>');
    lines.push(`    <Name>${xmlEsc(meta.publisher)}</Name>`);
    lines.push('  </Publisher>');
  }
  if (meta.series) {
    lines.push('  <Series>');
    lines.push(`    <Name>${xmlEsc(meta.series)}</Name>`);
    if (meta.volume) lines.push(`    <Volume>${xmlEsc(meta.volume)}</Volume>`);
    if (meta.seriesYear) lines.push(`    <StartYear>${xmlEsc(meta.seriesYear)}</StartYear>`);
    lines.push('  </Series>');
  }
  if (meta.issue !== undefined && meta.issue !== '') lines.push(`  <Number>${xmlEsc(meta.issue)}</Number>`);
  if (meta.title) {
    lines.push('  <Stories>');
    lines.push(`    <Story>${xmlEsc(meta.title)}</Story>`);
    lines.push('  </Stories>');
  }
  if (meta.summary) lines.push(`  <Summary>${xmlEsc(meta.summary)}</Summary>`);
  if (meta.coverDate) lines.push(`  <CoverDate>${xmlEsc(meta.coverDate)}</CoverDate>`);
  if (meta.storeDate) lines.push(`  <StoreDate>${xmlEsc(meta.storeDate)}</StoreDate>`);
  if (meta.upc) lines.push(`  <UPC>${xmlEsc(meta.upc)}</UPC>`);
  if (meta.pageCount) lines.push(`  <PageCount>${xmlEsc(meta.pageCount)}</PageCount>`);
  lines.push('  <Notes>Tagged by Media Suite v1.0.3 (MetronInfo + ComicInfo)</Notes>');
  lines.push('</MetronInfo>');
  return lines.join('\n') + '\n';
}

function writeMetronInfoToCbz(cbzPath, meta) {
  return new Promise((resolve) => {
    if (!cbzPath || !/\.cbz$/i.test(cbzPath) || !fs.existsSync(cbzPath)) {
      return resolve({ ok: false, reason: 'Not a CBZ file' });
    }
    const xml = buildMetronInfoXml(meta);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-mi-'));
    const xmlPath = path.join(tmpDir, 'MetronInfo.xml');
    fs.writeFileSync(xmlPath, xml, 'utf8');
    execFile('zip', ['-j', '-q', cbzPath, xmlPath], { timeout: 20000 }, (err) => {
      if (!err) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        return resolve({ ok: true, xml });
      }
      // Fallback to python3 zipfile when zip CLI isn't installed
      const py = 'import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], "a", zipfile.ZIP_DEFLATED) as z:\n  z.write(sys.argv[2], "MetronInfo.xml")\n';
      execFile('python3', ['-c', py, cbzPath, xmlPath], { timeout: 20000 }, (pyErr) => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        if (pyErr) return resolve({ ok: false, reason: pyErr.message });
        resolve({ ok: true, xml });
      });
    });
  });
}

module.exports = { buildMetronInfoXml, writeMetronInfoToCbz };
