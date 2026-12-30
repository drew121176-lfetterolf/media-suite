'use strict';
const fs = require('fs');

// Chrome child processes can write to a temporary profile shortly after the main process exits.
async function cleanupTemp(dir) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (err.code !== 'ENOTEMPTY' && err.code !== 'EBUSY' && err.code !== 'EPERM') throw err;
      await new Promise(r => setTimeout(r, 250));
    }
  }
  console.warn('Could not remove temporary browser test directory: ' + dir);
}
module.exports = { cleanupTemp };
