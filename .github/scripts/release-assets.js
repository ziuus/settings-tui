'use strict';

const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, lstatSync, mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');

function gh(args, failure) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(failure);
  return result.stdout;
}

function readRegular(file) {
  if (!lstatSync(file).isFile()) throw new Error('Expected a regular release asset file.');
  return readFileSync(file);
}

function verifyPair(directory, archive) {
  const bytes = readRegular(path.join(directory, archive));
  const checksum = readRegular(path.join(directory, archive + '.sha256')).toString('utf8');
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (checksum !== digest + '  ' + archive + '\n') {
    throw new Error('Archive checksum is missing, malformed, or does not match. Publication held.');
  }
  return digest;
}

function existingAssets(tag, archive) {
  const json = gh(['release', 'view', tag, '--json', 'assets'],
    'Cannot inspect the GitHub release. Publication held; verify the tagged release exists and is accessible.');
  const release = JSON.parse(json);
  if (!Array.isArray(release?.assets) || release.assets.some(asset => typeof asset?.name !== 'string')) {
    throw new Error('Invalid release asset metadata. Publication held.');
  }
  const names = release.assets.map(asset => asset.name);
  const tarCount = names.filter(name => name === archive).length;
  const checksumCount = names.filter(name => name === archive + '.sha256').length;
  if (tarCount === 0 && checksumCount === 0) return 'empty';
  if (tarCount === 1 && checksumCount === 1) return 'complete';
  throw new Error('Incomplete or ambiguous existing release asset pair. Publication held; existing assets were not changed.');
}

function verifyExisting(tag, archive, localDigest) {
  const temp = mkdtempSync(path.join(tmpdir(), 'settings-release-assets-'));
  try {
    gh(['release', 'download', tag, '--pattern', archive, '--pattern', archive + '.sha256', '--dir', temp],
      'Could not download the existing release asset pair for verification. Publication held.');
    const digest = verifyPair(temp, archive);
    if (digest !== localDigest) {
      throw new Error('Existing release pair differs from this build. Publication held; existing assets were not changed.');
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function releaseAssets(version, mode) {
  const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.exec(version || '');
  if (!stable || stable[0] !== version || process.env.GITHUB_REF !== 'refs/tags/v' + version ||
      !['--check', '--publish'].includes(mode)) {
    throw new Error('Expected verified stable version and --check or --publish.');
  }
  const tag = 'v' + version;
  const archive = 'settings-tui-' + tag + '-x86_64-unknown-linux-gnu.tar.gz';
  const localDigest = verifyPair(process.cwd(), archive);
  const state = existingAssets(tag, archive);
  if (state === 'complete') {
    verifyExisting(tag, archive, localDigest);
    console.log('Existing release assets match this build exactly; no upload required.');
    return;
  }
  if (mode === '--check') {
    console.log('Release has neither target asset; publication may proceed.');
    return;
  }

  // Never replace or delete an asset. If an upload is interrupted, the next
  // run will detect the partial pair and hold it for manual review.
  gh(['release', 'upload', tag, archive, archive + '.sha256'],
    'Asset upload failed or was interrupted. Existing assets were not deleted; inspect the release before retrying.');
  if (existingAssets(tag, archive) !== 'complete') {
    throw new Error('Upload returned success but the release pair is incomplete. Publication held.');
  }
  verifyExisting(tag, archive, localDigest);
  console.log('Published and verified both new release assets.');
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('Expected verified stable version and --check or --publish.');
    releaseAssets(process.argv[2], process.argv[3]);
  } catch (error) {
    console.error('Release assets: ' + error.message);
    process.exitCode = 1;
  }
}
