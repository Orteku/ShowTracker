'use strict';
const path = require('node:path');
const fs = require('node:fs');

// Folder where a portable build keeps its data, or null for the installed build / dev.
// - Single-exe portable: the NSIS stub sets PORTABLE_EXECUTABLE_DIR (folder of the .exe).
// - ZIP portable: a packaged app with no uninstaller next to it.
function portableDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  const { app } = require('electron');
  if (!app.isPackaged) return null;
  const dir = path.dirname(process.execPath);
  const installed = fs.readdirSync(dir).some(f => /^Uninstall .*\.exe$/i.test(f));
  return installed ? null : dir;
}

module.exports = { portableDir };
