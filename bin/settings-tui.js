#!/usr/bin/env node

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// npm advertises Linux only. Explicitly discriminate known 64-bit Linux
// ELF architectures; the published recovery artifact currently covers x64 GNU.
const elfMachines = { x64: 62, arm64: 183 };
const machine = elfMachines[process.arch];
if (process.platform !== 'linux' || !machine) {
  console.error(`Error: no supported npm launcher target for ${process.platform}/${process.arch}. Use a compatible native source build.`);
  process.exit(1);
}

// npm's global bin links can point back to this JavaScript launcher. A
// candidate must be an executable Linux ELF binary, not just an existing file.
// Prefer the package's own binary so a global shim cannot shadow it.
function isNativeExecutable(candidate) {
  let fd;
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    fd = fs.openSync(candidate, 'r');
    const header = Buffer.alloc(64);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length) return false;
    const elfType = header.readUInt16LE(16);
    return header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
      && header[4] === 2 && header[5] === 1 && header[6] === 1
      && (elfType === 2 || elfType === 3)
      && header.readUInt16LE(18) === machine;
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

let compatibilityFailure = false;

// A matching ELF header does not prove its interpreter is installed. Linux
// may report ENOENT (e.g. GNU loader absent on musl), or ENOEXEC, before
// starting any child. Only those pre-launch failures permit another candidate.
// An actual child exit, signal, permission failure or other error is final;
// do not rerun settings actions that might already have executed.
function tryLaunch(candidate) {
  if (!isNativeExecutable(candidate)) return;
  const child = spawnSync(candidate, process.argv.slice(2), {
    stdio: 'inherit'
  });

  if (child.error) {
    if (child.pid === 0 && child.status === null && !child.signal
        && (child.error.code === 'ENOENT' || child.error.code === 'ENOEXEC')) {
      compatibilityFailure = true;
      console.error(`Could not start settings-tui at ${candidate}: ${child.error.message}. Trying a compatible fallback.`);
      return;
    }
    console.error(`Error: could not launch settings-tui: ${child.error.message}`);
    process.exit(1);
  }
  if (child.status === null) {
    console.error(`Error: settings-tui did not exit normally${child.signal ? ` (signal ${child.signal})` : ''}.`);
    process.exit(1);
  }
  process.exit(child.status);
}

for (const candidate of possiblePaths) {
  tryLaunch(candidate);
}

// No candidate successfully started. A local build may produce an executable
// for this runtime even when a packaged binary requires a different loader.
let builtPath;
try {
  const buildRes = spawnSync('cargo', ['build', '--release'], {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit'
  });
  if (buildRes.status === 0) {
    builtPath = path.join(__dirname, '..', 'target', 'release', 'settings-tui');
  }
} catch (_err) {
  // cargo not found or failed
}
if (builtPath) tryLaunch(builtPath);

function hasGlibcRuntime() {
  try {
    return Boolean(process.report?.getReport()?.header?.glibcVersionRuntime);
  } catch (_err) {
    return false;
  }
}

function readPublishedChecksum(checksumFile, assetName) {
  if (!fs.statSync(checksumFile).isFile() || fs.statSync(checksumFile).size > 1024) {
    throw new Error('Invalid published checksum file.');
  }
  // sha256sum publishes a single digest and the exact release asset filename.
  const match = /^([0-9a-fA-F]{64})[ \t]+\*?([^\r\n]+)\r?\n?$/.exec(fs.readFileSync(checksumFile, 'utf8'));
  if (!match || match[2] !== assetName) throw new Error('Invalid published checksum or unexpected asset filename.');
  return match[1].toLowerCase();
}

// The verified download is attempted at most once, after native candidates
// and local build have failed to start.
let binPath;
const recoverySupported = process.arch === 'x64' && hasGlibcRuntime();
if (!recoverySupported) {
  console.error('No precompiled recovery artifact for this runtime (only Linux x64 GNU is published). Install a compatible native binary or build from source.');
}

if (recoverySupported) {
  let stagingDir;
  try {
    const pkg = require('../package.json');
    const ver = pkg.version;
    if (typeof ver !== 'string' || !/^\d+\.\d+\.\d+$/.test(ver)) {
      throw new Error('Cannot identify an exact stable release for recovery.');
    }
    const assetName = `settings-tui-v${ver}-x86_64-unknown-linux-gnu.tar.gz`;
    const downloadUrl = `https://github.com/ziuus/settings-tui/releases/download/v${ver}/${assetName}`;
    const destDir = path.join(__dirname);
    // Do not expose a partial archive extraction as a future launch candidate.
    stagingDir = fs.mkdtempSync(path.join(destDir, '.settings-tui-download-'));
    const destTar = path.join(stagingDir, 'settings-tui.tar.gz');
    const checksumFile = path.join(stagingDir, 'settings-tui.tar.gz.sha256');
    process.stderr.write('Checking published settings-tui release checksum...\n');
    const checksumRes = spawnSync('curl', ['-fSL', '--max-filesize', '1024', `${downloadUrl}.sha256`, '-o', checksumFile], { stdio: 'inherit' });
    if (checksumRes.status !== 0 || !fs.existsSync(checksumFile)) {
      throw new Error('Published checksum unavailable; refusing unverified download.');
    }
    const expectedHash = readPublishedChecksum(checksumFile, assetName);
    process.stderr.write('Downloading precompiled settings-tui binary...\n');
    const curlRes = spawnSync('curl', ['-fSL', downloadUrl, '-o', destTar], { stdio: 'inherit' });
    if (curlRes.status === 0 && fs.existsSync(destTar)) {
      const actualHash = crypto.createHash('sha256').update(fs.readFileSync(destTar)).digest('hex');
      if (actualHash !== expectedHash) {
        throw new Error('Release archive checksum mismatch; refusing extraction.');
      }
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
  } catch (err) {
    console.error(`Precompiled recovery failed: ${err.message}`);
  } finally {
    if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

if (binPath) tryLaunch(binPath);

console.error(compatibilityFailure
  ? 'Error: no compatible settings-tui binary could be started.'
  : 'Error: settings-tui binary could not be located.');
console.error('Ensure Rust/Cargo is installed or download prebuilt releases from: https://github.com/ziuus/settings-tui/releases');
process.exit(1);
