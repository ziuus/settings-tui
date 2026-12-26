'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../.github/scripts/release-assets.js');
const version = '0.1.23';
const tag = 'v' + version;
const archive = 'settings-tui-' + tag + '-x86_64-unknown-linux-gnu.tar.gz';
const checksum = archive + '.sha256';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const localBytes = Buffer.from('synthetic candidate archive');
const previousBytes = Buffer.from('previous published synthetic archive');

function putPair(directory, bytes) {
  fs.writeFileSync(path.join(directory, archive), bytes);
  fs.writeFileSync(path.join(directory, checksum), digest(bytes) + '  ' + archive + '\n');
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'settings-release-replay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const assets = path.join(dir, 'mock-public-assets');
  const tools = path.join(dir, 'mock-bin');
  const calls = path.join(dir, 'mock-calls.jsonl');
  fs.mkdirSync(assets); fs.mkdirSync(tools);
  putPair(dir, localBytes);
  fs.writeFileSync(path.join(assets, 'unrelated.txt'), 'do not change unrelated fixture');
  // The sole gh executable on the leading PATH is this local fixture. No
  // real service credentials or account environment are passed to the test.
  fs.writeFileSync(path.join(tools, 'gh'), `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2),assets=process.env.MOCK_ASSETS,mode=process.env.MOCK_MODE;
fs.appendFileSync(process.env.MOCK_CALLS, JSON.stringify(args)+'\\n');
if(args[0]!=='release'||args[2]!==${JSON.stringify(tag)})process.exit(90);
if(args.includes('--clobber')||args.includes('delete'))process.exit(91);
if(args[1]==='view'){
 if(mode==='view-fails')process.exit(1);
 if(mode==='invalid-json'){console.log('not JSON');process.exit(0);}
 console.log(JSON.stringify({assets:fs.readdirSync(assets).map(name=>({name}))}));process.exit(0);
}
if(args[1]==='download'){
 if(mode==='download-fails')process.exit(1);
 const d=args[args.indexOf('--dir')+1];
 for(let i=0;i<args.length;i++)if(args[i]==='--pattern')fs.copyFileSync(path.join(assets,args[i+1]),path.join(d,args[i+1]),fs.constants.COPYFILE_EXCL);
 process.exit(0);
}
if(args[1]==='upload'){
 const files=args.slice(3);
 for(const [i,file] of files.entries()){
  fs.copyFileSync(file,path.join(assets,path.basename(file)),fs.constants.COPYFILE_EXCL);
  if(i===0&&mode==='interrupt-upload')process.exit(1);
  if(i===0&&mode==='partial-success')process.exit(0);
 }
 process.exit(0);
}
process.exit(92);
`, { mode: 0o700 });
  const run = (phase, mode = '', ver = version, ref = 'refs/tags/v' + ver) => spawnSync(process.execPath,
    [script, ver, phase], { cwd: dir, env: { PATH: tools + ':/usr/bin:/bin',
      MOCK_ASSETS: assets, MOCK_CALLS: calls, MOCK_MODE: mode, GITHUB_REF: ref }, encoding: 'utf8', timeout: 10000 });
  const log = () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const uploads = () => log().filter(call => call[1] === 'upload');
  const snapshot = () => Object.fromEntries(fs.readdirSync(assets).sort()
    .map(name => [name, fs.readFileSync(path.join(assets, name)).toString('hex')]));
  return { dir, assets, run, log, uploads, snapshot };
}

test('matching complete pair is a no-op in preflight and publication replay', t => {
  const f = fixture(t); putPair(f.assets, localBytes); const before = f.snapshot();
  for (const phase of ['--check','--publish']) {
    const r = f.run(phase); assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no upload required/);
  }
  assert.deepEqual(f.snapshot(), before); assert.equal(f.uploads().length, 0);
});

test('existing valid conflicting pair is held with original bytes unchanged', t => {
  const f = fixture(t); putPair(f.assets, previousBytes); const before = f.snapshot();
  for (const phase of ['--check','--publish']) {
    const r = f.run(phase); assert.equal(r.status, 1); assert.match(r.stderr, /differs from this build/);
  }
  assert.deepEqual(f.snapshot(), before); assert.equal(f.uploads().length, 0);
});

test('malformed existing checksum is held instead of replaced', t => {
  const f = fixture(t); putPair(f.assets, localBytes);
  fs.writeFileSync(path.join(f.assets, checksum), 'different or invalid checksum');
  const before = f.snapshot(), r = f.run('--publish');
  assert.equal(r.status, 1); assert.match(r.stderr, /checksum/);
  assert.deepEqual(f.snapshot(), before); assert.equal(f.uploads().length, 0);
});

for (const name of [archive, checksum]) test('existing lone asset is preserved: ' + name, t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.assets,name), previousBytes); const before = f.snapshot();
  for (const phase of ['--check','--publish']) {
    const r = f.run(phase); assert.equal(r.status, 1); assert.match(r.stderr, /Incomplete/);
  }
  assert.deepEqual(f.snapshot(), before); assert.equal(f.uploads().length, 0);
});

test('absent pair is read-only at preflight; upload once then verify and replay without replacing anything', t => {
  const f = fixture(t); const before = f.snapshot();
  const check = f.run('--check'); assert.equal(check.status, 0, check.stderr);
  assert.deepEqual(f.snapshot(), before); assert.equal(f.uploads().length,0);
  const publish = f.run('--publish'); assert.equal(publish.status,0,publish.stderr);
  assert.deepEqual(fs.readFileSync(path.join(f.assets,archive)), localBytes);
  assert.equal(f.uploads().length,1); const after=f.snapshot();
  assert.equal(after['unrelated.txt'],before['unrelated.txt']);
  const replay=f.run('--publish'); assert.equal(replay.status,0,replay.stderr);
  assert.deepEqual(f.snapshot(),after); assert.equal(f.uploads().length,1);
});

test('interrupted first upload preserves unrelated and partial assets; replay holds, no deletion or second upload', t => {
  const f = fixture(t), before=f.snapshot();
  const interrupted=f.run('--publish','interrupt-upload');assert.equal(interrupted.status,1);
  const partial=f.snapshot();assert.equal(partial['unrelated.txt'],before['unrelated.txt']);
  assert.ok(archive in partial);assert.ok(!(checksum in partial));
  const replay=f.run('--publish');assert.equal(replay.status,1);assert.match(replay.stderr,/Incomplete/);
  assert.deepEqual(f.snapshot(),partial);assert.equal(f.uploads().length,1);
});

test('even a false successful partial upload is held after readback', t => {
  const f=fixture(t);
  const r=f.run('--publish','partial-success');assert.equal(r.status,1);assert.match(r.stderr,/Incomplete/);
  const after=f.snapshot();assert.ok(archive in after);assert.ok(!(checksum in after));
  assert.equal(f.run('--publish').status,1);assert.deepEqual(f.snapshot(),after);assert.equal(f.uploads().length,1);
});

for (const mode of ['view-fails','invalid-json','download-fails']) test('release inspection failure holds: ' + mode,t=>{
  const f=fixture(t);putPair(f.assets,localBytes);const before=f.snapshot();
  for(const phase of ['--check','--publish']) assert.equal(f.run(phase,mode).status,1);
  assert.deepEqual(f.snapshot(),before);assert.equal(f.uploads().length,0);
});

test('malformed local checksum and unverified version fail before any gh call', t => {
  const f=fixture(t);fs.writeFileSync(path.join(f.dir,checksum),'bad');
  assert.equal(f.run('--check').status,1);
  putPair(f.dir,localBytes);assert.equal(f.run('--publish','','refs/heads/master').status,1);
  assert.equal(f.run('--publish','','0.1.23\n').status,1);
  assert.equal(f.run('--publish','',version,'refs/heads/v0.1.23').status,1);
  assert.deepEqual(f.log(),[]);
});

test('actual workflow archive commands produce identical bytes despite source file mtime', t => {
  const f=fixture(t);
  const workflow=fs.readFileSync(path.resolve(__dirname,'../.github/workflows/release-npm.yml'),'utf8');
  const block=workflow.split('      - name: Prepare and verify immutable release assets (no upload)')[1]
    .split('        run: |\n')[1].split('          node .github/scripts/release-assets.js')[0]
    .split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n');
  const bin=path.join(f.dir,'bin');fs.mkdirSync(bin);
  const binary=path.join(bin,'settings-tui');fs.writeFileSync(binary,'synthetic binary',{mode:0o755});
  function pack(mtime) {
    fs.utimesSync(binary,mtime,mtime);
    const r=spawnSync('/bin/bash',['-c',block],{cwd:f.dir,env:{PATH:'/usr/bin:/bin',CURRENT_VER:version},encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    return fs.readFileSync(path.join(f.dir,archive));
  }
  assert.deepEqual(pack(100000),pack(200000));
  assert.deepEqual(f.log(),[]);
});
