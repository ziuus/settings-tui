#!/usr/bin/env node

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const installOnly = process.argv.length === 3 && process.argv[2] === '--install-only';
const packageVersion = require('../package.json').version;
const installedPath = path.join(__dirname, 'settings-tui');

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
  ...(installOnly ? [] : ['/usr/bin/settings-tui', '/usr/local/bin/settings-tui'])
];

let compatibilityFailure = false;

// The native --version path exits before the TUI, config, or settings code.
// A header alone is insufficient for an npm installation: require a regular
// package-owned candidate that actually starts and reports this exact version.
function verifyInstallCandidate(candidate) {
  if (!fs.lstatSync(candidate).isFile()) {
    console.error('Install check refused a non-regular package-local executable.');
    compatibilityFailure = true;
    return false;
  }
  const probe = spawnSync(candidate, ['--version'], {
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 10_000, maxBuffer: 4096
  });
  if (probe.error || probe.status !== 0 || typeof probe.stdout !== 'string'
      || probe.stdout.trim() !== `settings-tui ${packageVersion}`) {
    console.error('Install check failed: candidate did not report the exact runnable settings-tui version.');
    compatibilityFailure = true;
    return false;
  }
  return true;
}

// Publish the checked package-local binary as the launcher's first candidate.
// An incompatible/stale bundled file must not shadow a verified local build.
function finishInstall(candidate) {
  let stage;
  let success = true;
  try {
    if (candidate !== installedPath) {
      stage = fs.mkdtempSync(path.join(__dirname, '.settings-tui-install-'));
      const staged = path.join(stage, 'settings-tui');
      fs.copyFileSync(candidate, staged, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(staged, 0o755);
      fs.renameSync(staged, installedPath);
    }
  } catch (err) {
    console.error(`Could not prepare the package-local settings-tui executable: ${err.message}`);
    success = false;
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
  }
  if (!success) process.exit(1);
  console.error(`settings-tui ${packageVersion} is verified and ready. Run settings-tui.`);
  process.exit(0);
}

// A matching ELF header does not prove its interpreter is installed. Linux
// may report ENOENT (e.g. GNU loader absent on musl), or ENOEXEC, before
// starting any child. Only those pre-launch failures permit another candidate.
// An actual child exit, signal, permission failure or other error is final;
// do not rerun settings actions that might already have executed.
function tryLaunch(candidate) {
  if (!isNativeExecutable(candidate)) return;
  if (installOnly) {
    if (verifyInstallCandidate(candidate)) finishInstall(candidate);
    return;
  }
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
  const buildArgs = installOnly ? ['build', '--release', '--locked'] : ['build', '--release'];
  const buildRes = spawnSync('cargo', buildArgs, {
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
        if (isNativeExecutable(stagedBin) && (!installOnly || verifyInstallCandidate(stagedBin))) {
          fs.renameSync(stagedBin, installedPath);
          binPath = installedPath;
        }
      }
    }
  } catch (err) {
    console.error(`Precompiled recovery failed: ${err.message}`);
  } finally {
    if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

if (binPath) {
  if (installOnly) finishInstall(binPath);
  tryLaunch(binPath);
}

console.error(compatibilityFailure
  ? 'Error: no compatible settings-tui binary could be started.'
  : 'Error: settings-tui binary could not be located.');
console.error('Ensure Rust/Cargo is installed or download prebuilt releases from: https://github.com/ziuus/settings-tui/releases');
process.exit(1);
