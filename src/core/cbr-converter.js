'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { runExec } = require('./media-probe');
const { moveOrLink } = require('./file-ops');
const { normalizeTransferMode } = require('./transfer-mode');

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i;
const isImage = n => !!n && !n.endsWith('/') && IMAGE_EXT.test(n) && !/(^|[\\/])__MACOSX[\\/]/i.test(n) && !/(^|[\\/])\._/i.test(n);

function isZipMagic(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const b = Buffer.alloc(4);
    const n = fs.readSync(fd, b, 0, 4, 0);
    return n >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);
  } finally {
    fs.closeSync(fd);
  }
}

function listZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) <= buf.length) {
      e = i;
      break;
    }
  }
  if (e < 0) throw new Error('Invalid ZIP: missing EOCD');
  const count = buf.readUInt16LE(e + 10);
  const cdSize = buf.readUInt32LE(e + 12);
  const cdOff = buf.readUInt32LE(e + 16);
  if (cdOff + cdSize > buf.length) throw new Error('Invalid ZIP: truncated central directory');
  const entries = [];
  let p = cdOff;
  for (let i = 0; i < count && p + 46 <= cdOff + cdSize; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Invalid ZIP: bad central directory header');
    const compMethod = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    // Verify local file header signature
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw new Error('Invalid ZIP: bad local header for ' + name);
    }
    entries.push({ name, compMethod, crc, compSize, uncompSize });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeStoreZip(files, outPath) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.arcName, 'utf8');
    const data = f.data;
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8
    lh.writeUInt16LE(0, 8); // store (images are already compressed)
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(outPath, Buffer.concat([...localParts, cdBuf, eocd]));
}

function walkFiles(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function scanCbrFolder(folderPath) {
  const all = walkFiles(folderPath);
  const cbrs = all.filter(p => /\.cbr$/i.test(p)).sort();
  return cbrs.map(p => {
    const stat = fs.statSync(p);
    let misnamedZip = false;
    try { misnamedZip = isZipMagic(p); } catch {}
    return {
      path: p,
      name: path.basename(p),
      size: stat.size,
      misnamedZip,
      targetPath: p.replace(/\.cbr$/i, '.cbz')
    };
  });
}

async function convertSingleCbr(srcPath, { backupMode = 'delete', backupDir = '/media/_CBR_Backup', transferMode = 'move', mediaRoot } = {}) {
  // The CBR backup setting decides whether the original is kept, backed up, or deleted.
  // Hardlink must not leave an extra original when that setting says to move it to backup.
  const transfer = normalizeTransferMode(transferMode) === 'atomic' ? 'atomic' : 'move';
  const moveOriginal = (from, to) => moveOrLink(from, to, transfer, { mediaRoot });
  const destPath = srcPath.replace(/\.cbr$/i, '.cbz');
  const tmpDest = destPath + '.ms-tmp-' + crypto.randomBytes(3).toString('hex');

  if (isZipMagic(srcPath)) {
    const entries = listZipEntries(srcPath);
    const pages = entries.filter(e => isImage(e.name)).length;
    if (backupMode === 'keep') {
      fs.copyFileSync(srcPath, tmpDest);
      const verifyEntries = listZipEntries(tmpDest);
      if (verifyEntries.length !== entries.length) throw new Error('ZIP verification mismatch');
      fs.renameSync(tmpDest, destPath);
    } else if (backupMode === 'backup') {
      fs.copyFileSync(srcPath, tmpDest);
      listZipEntries(tmpDest);
      fs.renameSync(tmpDest, destPath);
      fs.mkdirSync(backupDir, { recursive: true });
      moveOriginal(srcPath, path.join(backupDir, path.basename(srcPath)));
    } else {
      moveOriginal(srcPath, destPath);
    }
    return { srcPath, destPath, method: 'instant-zip-swap', pages, verified: true };
  }

  // Real RAR/RAR5 archive: extract with 7z / unrar / bsdtar
  const tmpExtract = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-cbr-'));
  try {
    let extracted = false;
    for (const [cmd, args] of [
      ['unrar', ['x', '-o+', '-idq', srcPath, tmpExtract + path.sep]],
      ['7z', ['x', '-y', '-o' + tmpExtract, srcPath]],
      ['bsdtar', ['-xf', srcPath, '-C', tmpExtract]]
    ]) {
      const r = await runExec(cmd, args, { timeout: 120000 });
      if (r.ok) { extracted = true; break; }
    }
    if (!extracted) throw new Error('No RAR extractor (unrar/7z/bsdtar) succeeded on ' + path.basename(srcPath));

    const extractedFiles = walkFiles(tmpExtract).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const imageCount = extractedFiles.filter(f => isImage(path.relative(tmpExtract, f))).length;
    if (!extractedFiles.length) throw new Error('Archive extracted zero files');

    const zipPayload = extractedFiles.map(f => ({
      arcName: path.relative(tmpExtract, f).split(path.sep).join('/'),
      data: fs.readFileSync(f)
    }));
    writeStoreZip(zipPayload, tmpDest);

    // Verify ZIP integrity + exact page count before touching original
    const verifyEntries = listZipEntries(tmpDest);
    const verifiedImages = verifyEntries.filter(e => isImage(e.name)).length;
    if (verifiedImages !== imageCount || verifyEntries.length !== zipPayload.length) {
      throw new Error(`Verification failed: expected ${imageCount} pages, got ${verifiedImages}`);
    }

    fs.renameSync(tmpDest, destPath);
    if (backupMode === 'backup') {
      fs.mkdirSync(backupDir, { recursive: true });
      moveOriginal(srcPath, path.join(backupDir, path.basename(srcPath)));
    } else if (backupMode === 'delete') {
      fs.unlinkSync(srcPath);
    }
    return { srcPath, destPath, method: 'rar-repack', pages: verifiedImages, verified: true };
  } catch (err) {
    try { if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest); } catch {}
    throw err;
  } finally {
    fs.rmSync(tmpExtract, { recursive: true, force: true });
  }
}

async function convertCbrBatch(files, opts = {}, onProgress = () => {}) {
  const concurrency = Math.max(1, Math.min(opts.workers || Math.min(8, os.cpus().length), files.length || 1));
  const results = [];
  const errors = [];
  let idx = 0;

  async function worker() {
    while (idx < files.length) {
      const i = idx++;
      const file = files[i];
      try {
        const res = await convertSingleCbr(file, opts);
        results.push(res);
      } catch (err) {
        errors.push({ srcPath: file, error: err.message });
      }
      onProgress({ done: results.length + errors.length, total: files.length, lastFile: path.basename(file) });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { converted: results.length, failed: errors.length, results, errors };
}

module.exports = { scanCbrFolder, convertSingleCbr, convertCbrBatch, isZipMagic, listZipEntries, writeStoreZip };
