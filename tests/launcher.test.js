// Run the actual npm launcher in a hermetic VM. No command or network request
// is executed; filesystem candidates are mapped into a temporary directory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'bin', 'settings-tui.js'), 'utf8');

function runLauncher(t, setup, spawn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-tui-launcher-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkg = path.join(root, 'package');
  const bin = path.join(pkg, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const launcher = path.join(bin, 'settings-tui.js');
  fs.writeFileSync(launcher, source, { mode: 0o755 });

  const map = (name) => {
    if (name === '/usr/bin/settings-tui' || name === '/usr/local/bin/settings-tui'
      || name === '/usr/bin/settings' || name === '/usr/local/bin/settings') {
      return path.join(root, 'system', name.slice(1));
    }
    if (name.startsWith(root + path.sep)) return name;
    throw new Error('Unexpected filesystem access: ' + name);
  };
  const fixture = {
    bin, pkg, launcher,
    bundled: path.join(bin, 'settings-tui'),
    built: path.join(pkg, 'target', 'release', 'settings-tui'),
    executable(name, executable = true) {
      const actual = map(name);
      fs.mkdirSync(path.dirname(actual), { recursive: true });
      // Only magic bytes are relevant; this is NOT a runnable binary.
      fs.writeFileSync(actual, Buffer.from([0x7f, 0x45, 0x4c, 0x46]), { mode: executable ? 0o755 : 0o644 });
    },
    script(name) {
      const actual = map(name);
      fs.mkdirSync(path.dirname(actual), { recursive: true });
      fs.writeFileSync(actual, '#!/usr/bin/env node\n', { mode: 0o755 });
    },
    symlink(name, target) {
      const actual = map(name);
      fs.mkdirSync(path.dirname(actual), { recursive: true });
      fs.symlinkSync(target, actual);
    },
  };
  setup(fixture);

  const mockFs = {
    constants: fs.constants,
    existsSync: p => fs.existsSync(map(p)),
    statSync: p => fs.statSync(map(p)),
    lstatSync: p => fs.lstatSync(map(p)),
    mkdtempSync: p => fs.mkdtempSync(map(p)),
    rmSync: (p, opts) => fs.rmSync(map(p), opts),
    renameSync: (from, to) => fs.renameSync(map(from), map(to)),
    accessSync: (p, mode) => fs.accessSync(map(p), mode),
    openSync: (p, flags) => fs.openSync(map(p), flags),
    readSync: (...args) => fs.readSync(...args),
    closeSync: fd => fs.closeSync(fd),
    chmodSync: (p, mode) => fs.chmodSync(map(p), mode),
    unlinkSync: p => fs.unlinkSync(map(p)),
  };
  const calls = [];
  const stderr = [];
  let exitCode;
  const EXIT = {};
  const context = {
    __dirname: bin,
    __filename: launcher,
    Buffer,
    require(name) {
      if (name === 'path') return path;
      if (name === 'fs') return mockFs;
      if (name === '../package.json') return { version: '0.1.23' };
      if (name === 'child_process') return {
        spawnSync(command, args) {
          calls.push({ command, args: Array.from(args) });
          return spawn(command, Array.from(args), fixture);
        },
      };
      throw new Error('Unexpected require: ' + name);
    },
    process: {
      argv: ['node', launcher, '--diagnose'],
      stderr: { write: message => stderr.push(String(message)) },
      exit(code) { exitCode = code; throw EXIT; },
    },
    console: { error: (...args) => stderr.push(args.join(' ')) },
  };
  try {
    vm.runInNewContext(source, context, { filename: launcher });
  } catch (error) {
    if (error !== EXIT) throw error;
  }
  return { calls, stderr: stderr.join('\n'), exitCode, fixture };
}

const ok = () => ({ status: 0 });
const fail = () => ({ status: 1 });

test('global npm link back to launcher does not shadow bundled executable', t => {
  const r = runLauncher(t, f => {
    f.symlink('/usr/local/bin/settings-tui', f.launcher);
    f.executable(f.bundled);
  }, ok);
  assert.equal(r.calls[0].command, r.fixture.bundled);
  assert.deepEqual(r.calls[0].args, ['--diagnose']);
  assert.equal(r.exitCode, 0);
});

test('self-linked global shim is skipped before isolated build fallback', t => {
  const r = runLauncher(t, f => f.symlink('/usr/local/bin/settings-tui', f.launcher),
    (command, _args, f) => {
      if (command === 'cargo') f.executable(f.built);
      return { status: 0 };
    });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', r.fixture.built]);
  assert.equal(r.exitCode, 0);
});

test('generic system settings executable is not launched', t => {
  const r = runLauncher(t, f => f.executable('/usr/bin/settings'), fail);
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.equal(r.exitCode, 1);
});

test('non-native bundled script triggers build instead of recursive launch', t => {
  const r = runLauncher(t, f => f.script(f.bundled), (command, _args, f) => {
    if (command === 'cargo') f.executable(f.built);
    return { status: 0 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', r.fixture.built]);
  assert.equal(r.exitCode, 0);
});

test('non-executable native candidate is skipped', t => {
  const r = runLauncher(t, f => f.executable(f.bundled, false), fail);
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.equal(r.exitCode, 1);
});

test('valid system settings-tui executable remains a fallback', t => {
  const r = runLauncher(t, f => f.executable('/usr/bin/settings-tui'), ok);
  assert.equal(r.calls[0].command, '/usr/bin/settings-tui');
  assert.equal(r.exitCode, 0);
});

test('spawn error is not reported as successful exit', t => {
  const r = runLauncher(t, f => f.executable(f.bundled),
    () => ({ status: null, error: new Error('EACCES') }));
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /could not launch.*EACCES/);
});

test('signalled child is not reported as successful exit', t => {
  const r = runLauncher(t, f => f.executable(f.bundled),
    () => ({ status: null, signal: 'SIGTERM' }));
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /SIGTERM/);
});

test('normal child failure exit code is preserved', t => {
  const r = runLauncher(t, f => f.executable(f.bundled), () => ({ status: 17 }));
  assert.equal(r.exitCode, 17);
});

test('reported cargo success with text output is not launched', t => {
  const r = runLauncher(t, () => {}, (command, _args, f) => {
    if (command === 'cargo') { f.script(f.built); return { status: 0 }; }
    return { status: 1 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.equal(r.exitCode, 1);
});

test('failed archive extraction does not launch partial binary', t => {
  const r = runLauncher(t, () => {}, (command, args, f) => {
    if (command === 'curl') {
      fs.writeFileSync(args[args.indexOf('-o') + 1], 'fixture archive');
      return { status: 0 };
    }
    if (command === 'tar') f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'));
    return { status: 1 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'tar']);
  assert.equal(r.exitCode, 1);
  assert.equal(fs.existsSync(r.fixture.bundled), false);
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-download-')), false);
});

test('successful extraction publishes only verified staged candidate', t => {
  const r = runLauncher(t, () => {}, (command, args, f) => {
    if (command === 'cargo') return { status: 1 };
    if (command === 'curl') {
      fs.writeFileSync(args[args.indexOf('-o') + 1], 'fixture archive');
      return { status: 0 };
    }
    if (command === 'tar') {
      f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'));
      return { status: 0 };
    }
    return { status: 0 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'tar', r.fixture.bundled]);
  const tar = r.calls.find(c => c.command === 'tar');
  assert.notEqual(tar.args[tar.args.indexOf('-C') + 1], r.fixture.bin);
  assert.equal(fs.existsSync(r.fixture.bundled), true);
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-download-')), false);
  assert.equal(r.exitCode, 0);
});
test('archive symlink is rejected rather than publishing executable link', t => {
  const r = runLauncher(t, f => f.executable(path.join(f.pkg, 'external-target')), (command, args, f) => {
    if (command === 'cargo') return { status: 1 };
    if (command === 'curl') {
      fs.writeFileSync(args[args.indexOf('-o') + 1], 'fixture archive');
      return { status: 0 };
    }
    if (command === 'tar') {
      f.symlink(path.join(args[args.indexOf('-C') + 1], 'settings-tui'), path.join(f.pkg, 'external-target'));
      return { status: 0 };
    }
    return { status: 0 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'tar']);
  assert.equal(fs.existsSync(r.fixture.bundled), false);
  assert.equal(r.exitCode, 1);
});
