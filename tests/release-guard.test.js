'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { releaseVersion } = require('../.github/scripts/check-release-version.js');

const scriptPath = path.resolve(__dirname, '../.github/scripts/check-release-version.js');
const root = '/some/synthetic/Cargo.toml';
const good = { name: 'settings-tui', version: '0.1.23' };
const cargo = (pkg = good, manifest = root) => ({
  packages: [{ ...pkg, manifest_path: manifest }]
});
const tag = 'refs/tags/v0.1.23';

test('exact stable tag matches npm and root Cargo versions', () => {
  assert.equal(releaseVersion(tag, good, cargo(), root), '0.1.23');
});

for (const ref of [
  undefined, '', 'refs/heads/master', 'refs/heads/v0.1.23',
  'refs/pull/13/merge', 'v0.1.23', 'refs/tags/0.1.23',
  'refs/tags/v0.1.23-beta', 'refs/tags/v0.01.23', 'refs/tags/v0.1.23\n',
  'refs/tags/v0.1.24', 'refs/tags/v0.1.23/other'
]) {
  test('rejects ref/version ' + JSON.stringify(ref), () => {
    assert.throws(() => releaseVersion(ref, good, cargo(), root));
  });
}

test('rejects wrong npm package, mismatched Cargo package or missing/ambiguous root metadata', () => {
  for (const pkg of [{ ...good, name: 'other' }, { ...good, version: '1.0.0' }, null]) {
    assert.throws(() => releaseVersion(tag, pkg, cargo(), root));
  }
  for (const metadata of [
    cargo({ ...good, version: '0.1.24' }),
    cargo({ ...good, name: 'other' }),
    cargo(good, '/another/Cargo.toml'), { packages: [] },
    { packages: [...cargo().packages, ...cargo().packages] }, null
  ]) {
    assert.throws(() => releaseVersion(tag, good, metadata, root));
  }
});

test('actual preflight CLI rejects branch refs with no output and accepts matching synthetic tag', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'settings-release-guard-'));
  try {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify(good));
    const invoke = ref => spawnSync(process.execPath, [scriptPath], {
      cwd: dir,
      env: { GITHUB_REF: ref },
      input: JSON.stringify(cargo(good, path.join(dir, 'Cargo.toml'))),
      encoding: 'utf8'
    });
    const denied = invoke('refs/heads/v0.1.23');
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout, '');
    assert.match(denied.stderr, /requires an exact/);
    const allowed = invoke(tag);
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.equal(allowed.stdout, '0.1.23\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workflow gates job by tag and requires validated version before build, publish and asset upload', () => {
  const workflow = readFileSync(path.resolve(__dirname, '../.github/workflows/release-npm.yml'), 'utf8');
  assert.match(workflow, /publish-npm:\n    if: github\.ref_type == 'tag' && startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  const preflight = workflow.indexOf('node .github/scripts/check-release-version.js');
  const build = workflow.indexOf('cargo build --release');
  const publish = workflow.indexOf('npx npm@latest publish');
  const assetsCheck = workflow.indexOf('node .github/scripts/release-assets.js "$CURRENT_VER" --check');
  const upload = workflow.indexOf('node .github/scripts/release-assets.js "$CURRENT_VER" --publish');
  assert.ok(0 < preflight && preflight < build && build < assetsCheck && assetsCheck < publish && publish < upload);
  assert.match(workflow, /cargo metadata --no-deps --format-version 1 --locked --offline/);
  assert.match(workflow, /cargo build --release --all-features --locked/);
  assert.equal((workflow.match(/CURRENT_VER: \$\{\{ steps\.release-version\.outputs\.version \}\}/g) || []).length, 3);
  assert.doesNotMatch(workflow, /--clobber/);
  assert.doesNotMatch(workflow, /require\('\.\/package\.json'\)/);
});
