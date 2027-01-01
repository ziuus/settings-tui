// Actual offline npm package lifecycle. No real settings executable is run:
// compile a tiny benign native fixture, stub Cargo/curl, and use isolated homes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION = require('../package.json').version;
const supported = process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch);
const gnuRecovery = supported && process.arch === 'x64'
  && Boolean(process.report.getReport().header.glibcVersionRuntime);

function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-tui-npm-proof-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = path.join(root, 'tools');
  const pkg = path.join(root, 'package');
  const pack = path.join(root, 'pack');
  const prefix = path.join(root, 'prefix');
  for (const dir of [tools, pkg, pack, 'home', 'tmp', 'bin']) {
    fs.mkdirSync(path.isAbsolute(dir) ? dir : path.join(root, dir));
  }
  fs.mkdirSync(path.join(pkg, 'bin'));
  // Do not copy or execute an existing local native binary, even if a developer
  // has one in bin/. All installed native code here is intentionally synthetic.
  for (const name of ['package.json', 'Cargo.toml', 'Cargo.lock', 'README.md', 'LICENSE-MIT', 'src']) {
    fs.cpSync(path.join(ROOT, name), path.join(pkg, name), { recursive: true });
  }
  fs.copyFileSync(path.join(ROOT, 'bin', 'settings-tui.js'), path.join(pkg, 'bin', 'settings-tui.js'));
  fs.chmodSync(path.join(pkg, 'bin', 'settings-tui.js'), 0o755);
  const stateFile = path.join(root, 'home', '.config', 'settings-tui', 'config.json');
  const stateFixture = '{"fixture":"preserve unchanged"}\n';
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, stateFixture);
  const trace = path.join(root, 'executed');
  const buildTrace = path.join(root, 'cargo');
  const curlTrace = path.join(root, 'curl');
  const userConfig = path.join(root, 'user.npmrc');
  const globalConfig = path.join(root, 'global.npmrc');
  fs.writeFileSync(userConfig, '');
  fs.writeFileSync(globalConfig, '');
  const env = {
    PATH: [tools, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    HOME: path.join(root, 'home'), XDG_CONFIG_HOME: path.join(root, 'home', '.config'),
    TMPDIR: path.join(root, 'tmp'), LANG: 'C.UTF-8',
    NPM_CONFIG_CACHE: path.join(root, 'cache'), NPM_CONFIG_USERCONFIG: userConfig,
    NPM_CONFIG_GLOBALCONFIG: globalConfig, NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    NPM_CONFIG_AUDIT: 'false', NPM_CONFIG_FUND: 'false', NPM_CONFIG_FOREGROUND_SCRIPTS: 'true',
    SETTINGS_TEST_EXEC_TRACE: trace, SETTINGS_TEST_BUILD_TRACE: buildTrace,
    SETTINGS_TEST_CURL_TRACE: curlTrace, SETTINGS_TEST_CARGO: 'fail', SETTINGS_TEST_RECOVERY: 'fail',
  };
  function run(command, args, options = {}) {
    return spawnSync(command, args, { cwd: root, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024, ...options });
  }
  function success(result) {
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 0, (result.stdout || '') + (result.stderr || ''));
  }
  function stub(name, text) {
    fs.writeFileSync(path.join(tools, name), text, { mode: 0o755 });
  }
  stub('cargo', `#!/bin/sh
printf '%s\\n' "$*" >> "$SETTINGS_TEST_BUILD_TRACE"
[ "$SETTINGS_TEST_CARGO" = ok ] || exit 49
mkdir -p target/release
cp "$SETTINGS_TEST_ELF" target/release/settings-tui
chmod 755 target/release/settings-tui
`);
  stub('curl', `#!/bin/sh
url=''; output=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    https://github.com/ziuus/settings-tui/releases/download/*) url="$1";;
    -o) shift; output="$1";;
  esac
  shift
done
printf '%s\\n' "$url" >> "$SETTINGS_TEST_CURL_TRACE"
[ "$SETTINGS_TEST_RECOVERY" = ok ] || exit 48
case "$url" in
  *.sha256) cp "$SETTINGS_TEST_CHECKSUM" "$output";;
  *.tar.gz) cp "$SETTINGS_TEST_ARCHIVE" "$output";;
  *) exit 47;;
esac
`);
  const c = path.join(root, 'fixture.c');
  fs.writeFileSync(c, `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifndef FIXTURE_VERSION
#define FIXTURE_VERSION "invalid"
#endif
int main(int argc, char **argv) {
  if (argc != 2) return 91;
  const char *trace = getenv("SETTINGS_TEST_EXEC_TRACE");
  if (!trace) return 92;
  FILE *file = fopen(trace, "a");
  if (!file) return 93;
  fprintf(file, "%s\\n", argv[1]);
  fclose(file);
  if (!strcmp(argv[1], "--version")) {
    puts("settings-tui " FIXTURE_VERSION);
    return 0;
  }
  if (!strcmp(argv[1], "--fixture-probe")) {
    puts("harmless native fixture ran");
    return 0;
  }
  return 94;
}
`);
  function elf(version, name) {
    const file = path.join(root, name);
    success(run('cc', [`-DFIXTURE_VERSION="${version}"`, c, '-o', file]));
    return file;
  }
  function bundle(file) {
    fs.copyFileSync(file, path.join(pkg, 'bin', 'settings-tui'));
    fs.chmodSync(path.join(pkg, 'bin', 'settings-tui'), 0o755);
  }
  function recovery(file) {
    const stage = path.join(root, 'recovery-stage');
    fs.mkdirSync(stage);
    fs.copyFileSync(file, path.join(stage, 'settings-tui'));
    fs.chmodSync(path.join(stage, 'settings-tui'), 0o755);
    const asset = `settings-tui-v${VERSION}-x86_64-unknown-linux-gnu.tar.gz`;
    const archive = path.join(root, asset);
    success(run('tar', ['-czf', archive, '-C', stage, 'settings-tui']));
    const digest = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    const checksum = archive + '.sha256';
    fs.writeFileSync(checksum, digest + '  ' + asset + '\n');
    Object.assign(env, { SETTINGS_TEST_RECOVERY: 'ok', SETTINGS_TEST_ARCHIVE: archive, SETTINGS_TEST_CHECKSUM: checksum });
  }
  function install() {
    const result = run('npm', ['pack', pkg, '--offline', '--ignore-scripts', '--pack-destination', pack, '--json']);
    success(result);
    const files = JSON.parse(result.stdout);
    assert.equal(files.length, 1);
    return run('npm', ['install', '--global', '--prefix', prefix, '--offline', '--no-audit', '--no-fund', path.join(pack, files[0].filename)]);
  }
  function lines(file) {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
  }
  function probeAliases() {
    for (const name of ['settings-tui', 'settings']) {
      const result = run(path.join(prefix, 'bin', name), ['--fixture-probe']);
      success(result);
      assert.equal(result.stdout.trim(), 'harmless native fixture ran');
    }
  }
  function probeVersions() {
    for (const name of ['settings-tui', 'settings']) {
      const result = run(path.join(prefix, 'bin', name), ['--version']);
      success(result);
      assert.equal(result.stdout.trim(), 'settings-tui ' + VERSION);
    }
  }
  function uninstall() {
    success(run('npm', ['uninstall', '--global', '--prefix', prefix, '--offline', '--ignore-scripts', 'settings-tui']));
    for (const name of ['settings-tui', 'settings']) {
      const command = path.join(prefix, 'bin', name);
      assert.throws(() => fs.lstatSync(command), { code: 'ENOENT' });
    }
    assert.equal(fs.readFileSync(stateFile, 'utf8'), stateFixture);
  }
  function installedNative() {
    return path.join(prefix, 'lib', 'node_modules', 'settings-tui', 'bin', 'settings-tui');
  }
  return { root, env, elf, bundle, recovery, install, success, probeAliases, probeVersions, uninstall, installedNative,
    runs: () => lines(trace), builds: () => lines(buildTrace), downloads: () => lines(curlTrace) };
}

test('actual npm install fails when neither a package-local build nor verified recovery is available', { skip: !supported }, t => {
  const f = createFixture(t);
  const result = f.install();
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.error, undefined);
  assert.equal(fs.existsSync(f.installedNative()), false);
  assert.deepEqual(f.builds(), ['build --release --locked']);
  assert.deepEqual(f.runs(), []);
});

test('actual npm install skips Cargo and verifies only version for a matching bundled native binary', { skip: !supported }, t => {
  const f = createFixture(t);
  const native = f.elf(VERSION, 'matching-elf');
  f.bundle(native);
  f.success(f.install());
  assert.deepEqual(f.runs(), ['--version']);
  assert.deepEqual(f.builds(), []);
  assert.deepEqual(f.downloads(), []);
  assert.deepEqual(fs.readFileSync(f.installedNative()), fs.readFileSync(native));
  f.probeAliases();
  assert.deepEqual(f.runs(), ['--version', '--fixture-probe', '--fixture-probe']);
  f.uninstall();
});

test('actual npm install replaces stale bundled binary with exact verified locked build', { skip: !supported }, t => {
  const f = createFixture(t);
  const staleVersion = VERSION === '0.0.0' ? '0.0.1' : '0.0.0';
  f.bundle(f.elf(staleVersion, 'stale-elf'));
  const native = f.elf(VERSION, 'matching-elf');
  Object.assign(f.env, { SETTINGS_TEST_CARGO: 'ok', SETTINGS_TEST_ELF: native });
  f.success(f.install());
  assert.deepEqual(f.builds(), ['build --release --locked']);
  assert.deepEqual(f.downloads(), []);
  assert.deepEqual(f.runs(), ['--version', '--version']);
  assert.deepEqual(fs.readFileSync(f.installedNative()), fs.readFileSync(native));
  f.probeAliases();
});

test('actual npm install accepts exact verified recovery and runs both installed aliases', { skip: !gnuRecovery }, t => {
  const f = createFixture(t);
  const native = f.elf(VERSION, 'matching-elf');
  f.recovery(native);
  f.success(f.install());
  assert.deepEqual(f.builds(), ['build --release --locked']);
  assert.equal(f.downloads().length, 2);
  assert.match(f.downloads()[0], /\.sha256$/);
  assert.match(f.downloads()[1], /\.tar\.gz$/);
  assert.deepEqual(f.runs(), ['--version']);
  assert.deepEqual(fs.readFileSync(f.installedNative()), fs.readFileSync(native));
  f.probeAliases();
});

test('actual npm install rejects wrong-version downloaded ELF despite valid archive digest', { skip: !gnuRecovery }, t => {
  const f = createFixture(t);
  f.recovery(f.elf(VERSION === '0.0.0' ? '0.0.1' : '0.0.0', 'stale-elf'));
  const result = f.install();
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.error, undefined);
  assert.deepEqual(f.runs(), ['--version']);
  assert.equal(fs.existsSync(f.installedNative()), false);
});

// The Rust CI job supplies its own freshly compiled exact candidate. Only
// --version is run, never settings UI or a backend. The same synthetic config,
// offline npm prefix, and stub tools apply to this real native package.
test('actual compiled binary npm install, version-only aliases and uninstall preserve config',
  { skip: !process.env.SETTINGS_NATIVE_PROOF }, t => {
    const f = createFixture(t);
    const native = path.resolve(process.env.SETTINGS_NATIVE_PROOF);
    assert.equal(fs.statSync(native).isFile(), true);
    f.bundle(native);
    f.success(f.install());
    assert.deepEqual(f.builds(), []);
    assert.deepEqual(f.downloads(), []);
    assert.deepEqual(f.runs(), []);
    assert.deepEqual(fs.readFileSync(f.installedNative()), fs.readFileSync(native));
    f.probeVersions();
    f.uninstall();
  });
