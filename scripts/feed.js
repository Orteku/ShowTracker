'use strict';
// Writes updates/latest.yml, the file the installed app checks for new versions.
// It lives in the repo (not in the release) so the release page only shows the two downloads.
// The installer itself is still downloaded from the GitHub release.
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

const root = path.join(__dirname, '..');
const src = path.join(root, 'dist', 'latest.yml');
const base = `https://github.com/Orteku/ShowTracker/releases/download/v${version}/`;

let yml = fs.readFileSync(src, 'utf8');
if (!yml.includes(`version: ${version}`)) throw new Error(`dist/latest.yml is not for ${version}`);
yml = yml.replace(/^(\s*(?:- )?url: |path: )(?!https?:)(\S+)$/gm, (_, k, f) => k + base + f);
fs.mkdirSync(path.join(root, 'updates'), { recursive: true });
fs.writeFileSync(path.join(root, 'updates', 'latest.yml'), yml);
console.log('updates/latest.yml ->', base);
