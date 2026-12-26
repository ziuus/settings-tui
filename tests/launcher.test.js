// Run the actual npm launcher in a hermetic VM. No command or network request
// is executed; filesystem candidates are mapped into a temporary directory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assetName = 'settings-tui-v0.1.23-x86_64-unknown-linux-gnu.tar.gz';
const archiveFixture = 'fixture archive';
const archiveDigest = crypto.createHash('sha256').update(archiveFixture).digest('hex');
const source = fs.readFileSync(path.join(__dirname, '..', 'bin', 'settings-tui.js'), 'utf8');

function runLauncher(t, setup, spawn, runtime = {}) {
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
    executable(name, executable = true, arch = 'x64') {
      const actual = map(name);
      fs.mkdirSync(path.dirname(actual), { recursive: true });
      // Synthetic ELF header, intentionally not a runnable binary.
      const header = Buffer.alloc(64);
      Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(header);
      header[4] = 2; header[5] = 1; header[6] = 1;
      header.writeUInt16LE(3, 16); // PIE
      header.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18);
      fs.writeFileSync(actual, header, { mode: executable ? 0o755 : 0o644 });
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
    copyFileSync: (from, to, flags) => fs.copyFileSync(map(from), map(to), flags),
    accessSync: (p, mode) => fs.accessSync(map(p), mode),
    openSync: (p, flags) => fs.openSync(map(p), flags),
    readSync: (...args) => fs.readSync(...args),
    readFileSync: (p, opts) => fs.readFileSync(map(p), opts),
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
      if (name === 'crypto') return crypto;
      if (name === '../package.json') return { version: runtime.version === undefined ? '0.1.23' : runtime.version };
      if (name === 'child_process') return {
        spawnSync(command, args) {
          calls.push({ command, args: Array.from(args) });
          return spawn(command, Array.from(args), fixture);
        },
      };
      throw new Error('Unexpected require: ' + name);
    },
    process: {
      argv: ['node', launcher, ...(runtime.args || ['--diagnose'])],
      platform: runtime.platform || 'linux',
      arch: runtime.arch || 'x64',
      report: { getReport: () => ({ header: { glibcVersionRuntime: runtime.glibc === false ? undefined : '2.36' } }) },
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
function fixtureCurl(args, digest = archiveDigest, name = assetName, archive = archiveFixture) {
  const output = args[args.indexOf('-o') + 1];
  if (args.some(arg => arg.endsWith('.sha256'))) {
    fs.writeFileSync(output, digest + '  ' + name + '\n');
  } else {
    fs.writeFileSync(output, archive);
  }
  return { status: 0 };
}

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
    if (command === 'curl') return fixtureCurl(args);
    if (command === 'tar') f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'));
    return { status: 1 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'curl', 'tar']);
  assert.equal(r.exitCode, 1);
  assert.equal(fs.existsSync(r.fixture.bundled), false);
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-download-')), false);
});

test('successful extraction publishes only verified staged candidate', t => {
  const r = runLauncher(t, () => {}, (command, args, f) => {
    if (command === 'cargo') return { status: 1 };
    if (command === 'curl') return fixtureCurl(args);
    if (command === 'tar') {
      f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'));
      return { status: 0 };
    }
    return { status: 0 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'curl', 'tar', r.fixture.bundled]);
  const tar = r.calls.find(c => c.command === 'tar');
  assert.notEqual(tar.args[tar.args.indexOf('-C') + 1], r.fixture.bin);
  assert.equal(fs.existsSync(r.fixture.bundled), true);
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-download-')), false);
  assert.equal(r.exitCode, 0);
});
test('archive symlink is rejected rather than publishing executable link', t => {
  const r = runLauncher(t, f => f.executable(path.join(f.pkg, 'external-target')), (command, args, f) => {
    if (command === 'cargo') return { status: 1 };
    if (command === 'curl') return fixtureCurl(args);
    if (command === 'tar') {
      f.symlink(path.join(args[args.indexOf('-C') + 1], 'settings-tui'), path.join(f.pkg, 'external-target'));
      return { status: 0 };
    }
    return { status: 0 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'curl', 'tar']);
  assert.equal(fs.existsSync(r.fixture.bundled), false);
  assert.equal(r.exitCode, 1);
});

test('x64 bundled artifact is skipped on ARM64 in favor of matching native build', t => {
  const r = runLauncher(t, f => f.executable(f.bundled), (command, _args, f) => {
    if (command === 'cargo') f.executable(f.built, true, 'arm64');
    return { status: 0 };
  }, { arch: 'arm64' });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', r.fixture.built]);
  assert.equal(r.exitCode, 0);
});

test('ARM64 missing native build does not download x64 recovery', t => {
  const r = runLauncher(t, () => {}, fail, { arch: 'arm64' });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /only Linux x64 GNU/);
});

test('non-Linux runtime fails before selecting or launching files', t => {
  const r = runLauncher(t, f => f.executable(f.bundled), ok, { platform: 'darwin' });
  assert.deepEqual(r.calls, []);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /darwin\/x64/);
});

test('unknown Linux architecture does not trigger native or recovery commands', t => {
  const r = runLauncher(t, () => {}, fail, { arch: 'riscv64' });
  assert.deepEqual(r.calls, []);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /linux\/riscv64/);
});

test('GNU recovery is skipped when glibc runtime cannot be established', t => {
  const r = runLauncher(t, () => {}, fail, { glibc: false });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /only Linux x64 GNU/);
});

test('truncated ELF magic is not a complete native executable header', t => {
  const r = runLauncher(t, f => {
    fs.writeFileSync(f.bundled, Buffer.from([0x7f, 0x45, 0x4c, 0x46]), { mode: 0o755 });
  }, fail);
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.equal(r.exitCode, 1);
});

test('missing official checksum stops before downloading the archive', t => {
  const r = runLauncher(t, () => {}, fail);
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.match(r.calls[1].args.join(' '), /settings-tui-v0\.1\.23-x86_64-unknown-linux-gnu\.tar\.gz\.sha256/);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /Published checksum unavailable/);
});

test('malformed published checksum stops before archive download', t => {
  const r = runLauncher(t, () => {}, (command, args) => {
    if (command === 'curl') return fixtureCurl(args, 'wronghash');
    return { status: 1 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /Invalid published checksum/);
});

test('checksum naming a different archive is rejected', t => {
  const r = runLauncher(t, () => {}, (command, args) => {
    if (command === 'curl') return fixtureCurl(args, archiveDigest, 'other.tar.gz');
    return { status: 1 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /unexpected asset filename/);
});

test('archive digest mismatch stops before extraction and leaves no published binary', t => {
  const r = runLauncher(t, () => {}, (command, args) => {
    if (command === 'curl') return fixtureCurl(args, archiveDigest, assetName, 'different bytes');
    return { status: 1 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'curl']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /checksum mismatch/);
  assert.equal(fs.existsSync(r.fixture.bundled), false);
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-download-')), false);
});

test('non-stable version cannot trigger recovery URL guessing', t => {
  const r = runLauncher(t, () => {}, fail, { version: '0.1.23-dev' });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /exact stable release/);
});

test('matching checksum but wrong ELF architecture is not published', t => {
  const r = runLauncher(t, () => {}, (command, args, f) => {
    if (command === 'curl') return fixtureCurl(args);
    if (command === 'tar') {
      f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'), true, 'arm64');
      return { status: 0 };
    }
    return { status: 1 };
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'curl', 'tar']);
  assert.equal(r.exitCode, 1);
  assert.equal(fs.existsSync(r.fixture.bundled), false);
});


function prelaunchError(code) {
  return { pid: 0, status: null, signal: null, error: Object.assign(new Error('fixture ' + code), { code }) };
}

test('matching bundled ELF with missing interpreter tries existing compatible fallback', t => {
  const r = runLauncher(t, f => {
    f.executable(f.bundled);
    f.executable('/usr/bin/settings-tui');
  }, (command, _args, f) => command === f.bundled ? prelaunchError('ENOENT') : ok(),
  { glibc: false });
  assert.deepEqual(r.calls.map(c => c.command), [r.fixture.bundled, '/usr/bin/settings-tui']);
  assert.equal(r.exitCode, 0);
  assert.match(r.stderr, /ENOENT.*Trying a compatible fallback/);
});

test('missing interpreter permits native Cargo fallback even on non-GNU Linux', t => {
  const r = runLauncher(t, f => f.executable(f.bundled), (command, _args, f) => {
    if (command === f.bundled) return prelaunchError('ENOENT');
    if (command === 'cargo') f.executable(f.built);
    return ok();
  }, { glibc: false });
  assert.deepEqual(r.calls.map(c => c.command), [r.fixture.bundled, 'cargo', r.fixture.built]);
  assert.deepEqual(r.calls.at(-1).args, ['--diagnose']);
  assert.equal(r.exitCode, 0);
});

test('kernel exec-format rejection does not loop or request GNU recovery on non-GNU runtime', t => {
  const r = runLauncher(t, f => f.executable(f.bundled),
    (command, _args, f) => command === f.bundled ? prelaunchError('ENOEXEC') : fail(),
    { glibc: false });
  assert.deepEqual(r.calls.map(c => c.command), [r.fixture.bundled, 'cargo']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /no compatible settings-tui binary could be started/);
});

test('started child exit 127 is preserved, not retried through another binary', t => {
  const r = runLauncher(t, f => {
    f.executable(f.bundled);
    f.executable('/usr/bin/settings-tui');
  }, () => ({ status: 127 }));
  assert.deepEqual(r.calls.map(c => c.command), [r.fixture.bundled]);
  assert.equal(r.exitCode, 127);
});

test('permission failure is final rather than falling through to another settings executable', t => {
  const r = runLauncher(t, f => {
    f.executable(f.bundled);
    f.executable('/usr/bin/settings-tui');
  }, () => prelaunchError('EACCES'));
  assert.deepEqual(r.calls.map(c => c.command), [r.fixture.bundled]);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /could not launch.*EACCES/);
});

test('verified recovered binary with missing interpreter is not redownloaded or rerun', t => {
  const r = runLauncher(t, () => {}, (command, args, f) => {
    if (command === 'cargo') return fail();
    if (command === 'curl') return fixtureCurl(args);
    if (command === 'tar') {
      f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'));
      return ok();
    }
    return prelaunchError('ENOENT');
  });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl', 'curl', 'tar', r.fixture.bundled]);
  assert.equal(r.exitCode, 1);
});


test('nonzero child PID makes even a compatibility-like error final', t => {
  const r = runLauncher(t, f => {
    f.executable(f.bundled);
    f.executable('/usr/bin/settings-tui');
  }, () => ({ ...prelaunchError('ENOENT'), pid: 42 }));
  assert.deepEqual(r.calls.map(c => c.command), [r.fixture.bundled]);
  assert.equal(r.exitCode, 1);
});

test('install mode validates bundled exact version without starting settings or building', t => {
  const r = runLauncher(t, f => f.executable(f.bundled),
    () => ({ status: 0, stdout: 'settings-tui 0.1.23\n' }), { args: ['--install-only'] });
  assert.deepEqual(r.calls, [{ command: r.fixture.bundled, args: ['--version'] }]);
  assert.equal(r.exitCode, 0);
  assert.match(r.stderr, /verified and ready/);
});

test('install mode refuses to count a system-wide executable or local symlink as package proof', t => {
  const r = runLauncher(t, f => {
    const local = path.join(f.pkg, 'linked-target');
    f.executable(local);
    f.symlink(f.bundled, local);
    f.executable('/usr/bin/settings-tui');
  }, fail, { args: ['--install-only'] });
  assert.deepEqual(r.calls.map(c => c.command), ['cargo', 'curl']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /non-regular package-local executable/);
});

test('install mode replaces stale bundled candidate with verified locked native build', t => {
  const r = runLauncher(t, f => f.executable(f.bundled), (command, args, f) => {
    if (command === f.bundled) return { status: 0, stdout: 'settings-tui 0.1.22\n' };
    if (command === 'cargo') {
      assert.deepEqual(args, ['build', '--release', '--locked']);
      f.executable(f.built);
      fs.appendFileSync(f.built, 'verified-build-fixture');
      return ok();
    }
    return { status: 0, stdout: 'settings-tui 0.1.23\n' };
  }, { args: ['--install-only'] });
  assert.deepEqual(r.calls.map(c => c.command), [r.fixture.bundled, 'cargo', r.fixture.built]);
  assert.equal(r.exitCode, 0);
  assert.deepEqual(fs.readFileSync(r.fixture.bundled), fs.readFileSync(r.fixture.built));
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-install-')), false);
});

test('install mode refuses verified-digest recovery with wrong version before publishing it', t => {
  const r = runLauncher(t, () => {}, (command, args, f) => {
    if (command === 'cargo') return fail();
    if (command === 'curl') return fixtureCurl(args);
    if (command === 'tar') {
      f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'));
      return ok();
    }
    return { status: 0, stdout: 'settings-tui 0.1.22\n' };
  }, { args: ['--install-only'] });
  assert.equal(r.exitCode, 1);
  assert.equal(fs.existsSync(r.fixture.bundled), false);
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-download-')), false);
  assert.deepEqual(r.calls.at(-1).args, ['--version']);
});

test('install mode verifies staged recovery exactly once and only then publishes and succeeds', t => {
  const r = runLauncher(t, () => {}, (command, args, f) => {
    if (command === 'cargo') return fail();
    if (command === 'curl') return fixtureCurl(args);
    if (command === 'tar') {
      f.executable(path.join(args[args.indexOf('-C') + 1], 'settings-tui'));
      return ok();
    }
    return { status: 0, stdout: 'settings-tui 0.1.23\n' };
  }, { args: ['--install-only'] });
  assert.equal(r.exitCode, 0);
  assert.equal(fs.existsSync(r.fixture.bundled), true);
  assert.equal(r.calls.filter(c => c.args.includes('--version')).length, 1);
  assert.equal(fs.readdirSync(r.fixture.bin).some(n => n.startsWith('.settings-tui-download-')), false);
});
