#!/usr/bin/env node

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// npm's global bin links can point back to this JavaScript launcher. A
// candidate must be an executable Linux ELF binary, not just an existing file.
// Prefer the package's own binary so a global shim cannot shadow it.
function isNativeExecutable(candidate) {
  let fd;
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    fd = fs.openSync(candidate, 'r');
    const magic = Buffer.alloc(4);
    return fs.readSync(fd, magic, 0, magic.length, 0) === magic.length
      && magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  } catch (_err) {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const possiblePaths = [
  path.join(__dirname, 'settings-tui'),
  path.join(__dirname, 'settings'),
  path.join(__dirname, '..', 'target', 'release', 'settings-tui'),
  path.join(__dirname, '..', 'target', 'release', 'settings'),
  '/usr/bin/settings-tui',
  '/usr/local/bin/settings-tui'
];

let binPath = possiblePaths.find(isNativeExecutable);

if (!binPath) {
  try {
    const buildRes = spawnSync('cargo', ['build', '--release'], {
      cwd: path.join(__dirname, '..'),
      stdio: 'inherit'
    });
    if (buildRes.status === 0) {
      const builtPath = path.join(__dirname, '..', 'target', 'release', 'settings-tui');
      if (isNativeExecutable(builtPath)) {
        binPath = builtPath;
      }
    }
  } catch (_err) {
    // cargo not found or failed
  }
}

if (!binPath) {
  let stagingDir;
  try {
    const pkg = require('../package.json');
    const ver = pkg.version || '0.1.15';
    const downloadUrl = `https://github.com/ziuus/settings-tui/releases/download/v${ver}/settings-tui-v${ver}-x86_64-unknown-linux-gnu.tar.gz`;
    const destDir = path.join(__dirname);
    // Do not expose a partial archive extraction as a future launch candidate.
    stagingDir = fs.mkdtempSync(path.join(destDir, '.settings-tui-download-'));
    const destTar = path.join(stagingDir, 'settings-tui.tar.gz');
    process.stderr.write('Downloading precompiled settings-tui binary...\n');
    const curlRes = spawnSync('curl', ['-fSL', downloadUrl, '-o', destTar], { stdio: 'inherit' });
    if (curlRes.status === 0 && fs.existsSync(destTar)) {
      const tarRes = spawnSync('tar', ['-xzf', destTar, '-C', stagingDir, '--', 'settings-tui'], { stdio: 'inherit' });
      const stagedBin = path.join(stagingDir, 'settings-tui');
      if (tarRes.status === 0 && fs.existsSync(stagedBin) && fs.lstatSync(stagedBin).isFile()) {
        fs.chmodSync(stagedBin, 0o755);
        if (isNativeExecutable(stagedBin)) {
          const downloadedBin = path.join(destDir, 'settings-tui');
          fs.renameSync(stagedBin, downloadedBin);
          binPath = downloadedBin;
        }
      }
    }
  } catch (_err) {
    // download fallback failed
  } finally {
    if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

if (!binPath) {
  console.error('Error: settings-tui binary could not be located.');
  console.error('Ensure Rust/Cargo is installed or download prebuilt releases from: https://github.com/ziuus/settings-tui/releases');
  process.exit(1);
}

const child = spawnSync(binPath, process.argv.slice(2), {
  stdio: 'inherit'
});

if (child.error) {
  console.error(`Error: could not launch settings-tui: ${child.error.message}`);
  process.exit(1);
}
if (child.status === null) {
  console.error(`Error: settings-tui did not exit normally${child.signal ? ` (signal ${child.signal})` : ''}.`);
  process.exit(1);
}
process.exit(child.status);
