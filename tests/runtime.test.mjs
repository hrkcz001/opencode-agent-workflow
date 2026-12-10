import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const cli = resolve('tools/workflow.mjs');
function fixture(t, sourceFiles = { 'source.txt': 'baseline\n' }) {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'workflow-test-')).replaceAll('\\', '/');
  const env = { ...process.env, PWD: dir };
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', cwd: dir, env });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  git('init', '-q'); git('config', 'core.autocrlf', 'false'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test');
  for (const [file, content] of Object.entries(sourceFiles)) writeFileSync(join(dir, file), content);
  git('add', '.'); git('commit', '-qm', 'baseline');
  const base = git('rev-parse', 'HEAD');
  function run(...args) {
    const r = spawnSync(process.execPath, [cli, '--repo', dir, ...args], { encoding: 'utf8', cwd: dir, env });
    return { code: r.status, text: r.stdout + r.stderr, data: r.status === 0 ? JSON.parse(r.stdout) : null };
  }
  let n = 0;
  function add(id, changes = {}) {
    // Specs live outside the worktree so they cannot pollute the baseline.
    const spec = join(dir, '.git', `spec-${n++}.json`);
    writeFileSync(spec, JSON.stringify({ id, workdir: dir, base, files: Object.keys(sourceFiles),
      dependsOn: [], resources: [], checks: [{ id: 'test', command: [process.execPath, '-e', 'process.stdout.write("real evidence")'] }], ...changes }));
    return run('add', spec);
  }
  function amend(id, files, reason = 'Approved additive scope') {
    const list = join(dir, '.git', `amend-${n++}.json`);
    writeFileSync(list, JSON.stringify(files));
    return run('amend', id, '--files-from', list, '--reason', reason);
  }
  const stateBytes = () => readFileSync(join(dir, '.git', 'workflow-runtime', 'state.json'));
  return { dir, git, base, run, add, amend, stateBytes };
}
function ok(result) { assert.equal(result.code, 0, result.text); return result.data; }
test('WF-02: ticket IDs must be explicit strings before registration can change state', t => {
  const f = fixture(t); ok(f.add('Existing'));
  const statePath = join(f.dir, '.git', 'workflow-runtime', 'state.json');
  const before = readFileSync(statePath);
  for (const id of [undefined, null, 42, true, ['ArrayID'], { value: 'ObjectID' }, [],
    '', '__proto__', 'constructor', 'prototype', 'Existing']) {
    bad(f.add(id), /Invalid or duplicate ticket ID/);
    assert.deepEqual(readFileSync(statePath), before);
    assert.deepEqual(Object.keys(ok(f.run('status')).tickets), ['Existing']);
  }
  ok(f.add('Valid_2.-'));
  assert.equal(ok(f.run('status')).tickets['Valid_2.-'].id, 'Valid_2.-');
});

function bad(result, pattern) { assert.notEqual(result.code, 0, result.text); assert.match(result.text, pattern); }

test('WF-02: check IDs must be explicit strings and valid checks stay addressable', t => {
  const f = fixture(t); ok(f.add('Existing'));
  const statePath = join(f.dir, '.git', 'workflow-runtime', 'state.json');
  const before = readFileSync(statePath);
  const command = [process.execPath, '-e', 'process.stdout.write("addressable check")'];
  for (const id of [undefined, null, 42, true, ['ArrayID'], { value: 'ObjectID' }, [], '', 'bad id']) {
    bad(f.add('Candidate', { checks: [{ id, command }] }), /Invalid check/);
    assert.deepEqual(readFileSync(statePath), before);
    assert.deepEqual(Object.keys(ok(f.run('status')).tickets), ['Existing']);
  }
  for (const checks of [
    [{ id: 'duplicate', command }, { id: 'duplicate', command }],
    ...[[], [''], [42], 'node'].map(command => [{ id: 'valid', command }]),
  ]) {
    bad(f.add('Candidate', { checks }), /Invalid check/);
    assert.deepEqual(readFileSync(statePath), before);
  }
  ok(f.add('Candidate', { checks: [{ id: 'test_2.-', command }] }));
  ok(f.run('claim', 'Candidate', '--session', 'child'));
  const ev = ok(f.run('run', 'Candidate', 'test_2.-', '--by', 'tehnician'));
  assert.equal(readFileSync(ev.stdout, 'utf8'), 'addressable check');
});

test('state persists, claims are unique, evidence gates verification and integration', t => {
  const f = fixture(t); ok(f.add('T1'));
  assert.deepEqual(ok(f.run('ready')).ready, ['T1']);
  ok(f.run('claim', 'T1', '--session', 'child-1'));
  bad(f.run('claim', 'T1', '--session', 'child-2'), /state|running/i);
  writeFileSync(join(f.dir, 'source.txt'), 'implemented\n');
  ok(f.run('review', 'T1'));
  bad(f.run('verify', 'T1'), /evidence/i);
  const ev = ok(f.run('run', 'T1', 'test', '--by', 'tehnician'));
  assert.equal(ev.exitCode, 0); assert.equal(readFileSync(ev.stdout, 'utf8'), 'real evidence');
  ok(f.run('verify', 'T1'));
  f.git('add', 'source.txt'); f.git('commit', '-qm', 'implementation');
  ok(f.run('integrate', 'T1', '--target', 'HEAD'));
  assert.equal(ok(f.run('status')).tickets.T1.state, 'integrated');
});

test('worker evidence and stale evidence cannot satisfy tehnician verification', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  ok(f.run('run', 'T1', 'test', '--by', 'worker')); ok(f.run('review', 'T1'));
  bad(f.run('verify', 'T1'), /evidence/i);
  ok(f.run('run', 'T1', 'test', '--by', 'tehnician'));
  writeFileSync(join(f.dir, 'source.txt'), 'changed after test\n');
  bad(f.run('verify', 'T1'), /evidence|stale/i);
});

test('failed commands, untracked files and scope violations are recorded accurately', t => {
  const f = fixture(t); ok(f.add('T1', { checks: [{ id: 'fail', command: [process.execPath, '-e', 'console.error("failure");process.exit(7)'] }] }));
  ok(f.run('claim', 'T1', '--session', 'child')); ok(f.run('review', 'T1'));
  const r = f.run('run', 'T1', 'fail', '--by', 'tehnician');
  assert.equal(r.code, 7); assert.match(r.text, /"exitCode": 7/);
  writeFileSync(join(f.dir, 'extra.txt'), 'outside scope');
  bad(f.run('verify', 'T1'), /scope/i);
});

test('reconciliation detects dirty interrupted work and never deletes or resumes it automatically', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  writeFileSync(join(f.dir, 'source.txt'), 'partial\n');
  ok(f.run('interrupt', 'T1', '--reason', 'alarm reached'));
  const r = ok(f.run('reconcile'));
  assert.equal(r.tickets[0].state, 'interrupted'); assert.equal(r.tickets[0].dirty, true);
  assert.equal(readFileSync(join(f.dir, 'source.txt'), 'utf8'), 'partial\n');
  bad(f.run('claim', 'T1', '--session', 'new-child'), /state|interrupted/i);
  ok(f.run('resume', 'T1', '--session', 'child', '--reason', 'Reviewed diff; finish remaining assertion'));
  assert.equal(ok(f.run('status')).tickets.T1.state, 'running');
});

test('ready uses dependencies, exclusive resources and unique worktrees; unknown deps and invalid paths fail', t => {
  const f = fixture(t);
  bad(f.add('bad', { dependsOn: ['missing'] }), /depend/i);
  bad(f.add('bad', { files: ['../escape'] }), /path|file/i);
  ok(f.add('T1', { resources: ['editor'] }));
  const second = join(f.dir, '.git', 'other-worktree');
  f.git('worktree', 'add', '--detach', second, f.base);
  ok(f.add('T2', { workdir: second, resources: ['editor'] }));
  ok(f.add('T3', { workdir: second, dependsOn: ['T1'] }));
  ok(f.run('claim', 'T1', '--session', 'one'));
  const r = ok(f.run('ready')); assert.deepEqual(r.ready, []);
  assert.match(JSON.stringify(r.blocked.T2), /resource|file/i);
  assert.match(JSON.stringify(r.blocked.T3), /depend/i);
});

test('state lock rejects concurrent writers and malformed state is not silently reset', t => {
  const f = fixture(t); ok(f.add('T1'));
  const root = join(f.dir, '.git', 'workflow-runtime');
  mkdirSync(join(root, 'lock'));
  bad(f.run('interrupt', 'T1', '--reason', 'test'), /lock/i);
  rmSync(join(root, 'lock'), { recursive: true });
  writeFileSync(join(root, 'state.json'), '{}');
  bad(f.run('status'), /state|schema/i);
});

test('committed scope changes and mode changes invalidate gates', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  writeFileSync(join(f.dir, 'outside.txt'), 'outside'); f.git('add', 'outside.txt'); f.git('commit', '-qm', 'outside');
  ok(f.run('review', 'T1')); ok(f.run('run', 'T1', 'test', '--by', 'tehnician'));
  bad(f.run('verify', 'T1'), /scope/i);
});
test('index mode changes after verification invalidate the integration gate', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  ok(f.run('review', 'T1')); ok(f.run('run', 'T1', 'test', '--by', 'tehnician')); ok(f.run('verify', 'T1'));
  f.git('config', 'core.filemode', 'false'); f.git('update-index', '--chmod=+x', 'source.txt'); f.git('commit', '-qm', 'mode');
  bad(f.run('integrate', 'T1', '--target', 'HEAD'), /content/i);
});

test('a target beyond the verified ticket commit requires separate integration evidence', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  ok(f.run('review', 'T1')); ok(f.run('run', 'T1', 'test', '--by', 'tehnician')); ok(f.run('verify', 'T1'));
  const ticketHead=f.git('rev-parse','HEAD');
  writeFileSync(join(f.dir,'source.txt'),'combined change');f.git('add','source.txt');f.git('commit','-qm','combined');
  const target=f.git('rev-parse','HEAD'); f.git('checkout','--detach',ticketHead);
  bad(f.run('integrate','T1','--target',target),/combined target/i);
});

test('runner timeout and tree-mutating checks cannot produce a verification pass', t => {
  const f = fixture(t); ok(f.add('T1', { checks: [
    { id: 'timeout', command: [process.execPath, '-e', 'setTimeout(()=>{},5000)'], timeoutMs: 100 },
    { id: 'mutate', command: [process.execPath, '-e', 'require("fs").writeFileSync("source.txt","changed")'] },
  ] }));
  ok(f.run('claim', 'T1', '--session', 'child')); ok(f.run('review', 'T1'));
  const timeout = f.run('run', 'T1', 'timeout', '--by', 'tehnician');
  assert.notEqual(timeout.code, 0); assert.match(timeout.text, /ETIMEDOUT/);
  const mutated = ok(f.run('run', 'T1', 'mutate', '--by', 'tehnician')); assert.equal(mutated.stable, false);
  bad(f.run('verify', 'T1'), /evidence/i);
});

for (const [label, sourceFiles] of [
  ['single filename', { ' source.txt': 'before\n' }],
  ['distinct alias pair', { ' source.txt': 'before\n', 'source.txt': 'alias unchanged\n' }],
]) {
  test(`WF-01: leading-space ${label} mutations invalidate evidence without losing scope`, t => {
    const f = fixture(t, sourceFiles);
    ok(f.add('T1', { checks: [{ id: 'mutate', command: [process.execPath, '-e',
      'require("node:fs").writeFileSync(" source.txt", "after\\n")'] }] }));
    ok(f.run('claim', 'T1', '--session', 'child')); ok(f.run('review', 'T1'));
    const ev = ok(f.run('run', 'T1', 'mutate', '--by', 'tehnician'));
    assert.equal(readFileSync(join(f.dir, ' source.txt'), 'utf8'), 'after\n');
    assert.equal(ev.stable, false);
    assert.notEqual(ev.before.content, ev.after.content);
    bad(f.run('verify', 'T1'), /evidence/i);
    assert.equal(ok(f.run('status')).tickets.T1.state, 'review');
    assert.equal(ok(f.run('run', 'T1', 'mutate', '--by', 'tehnician')).stable, true);
    ok(f.run('verify', 'T1'));
    assert.equal(ok(f.run('status')).tickets.T1.state, 'verified');
  });
}

test('WF-01: a leading-space change cannot borrow the unspaced alias allowlist', t => {
  const f = fixture(t, { ' source.txt': 'before\n', 'source.txt': 'alias unchanged\n' });
  ok(f.add('T1', { files: ['source.txt'] })); ok(f.run('claim', 'T1', '--session', 'child'));
  writeFileSync(join(f.dir, ' source.txt'), 'outside scope\n');
  ok(f.run('review', 'T1')); ok(f.run('run', 'T1', 'test', '--by', 'tehnician'));
  bad(f.run('verify', 'T1'), /Out-of-scope files:  source\.txt/);
  assert.equal(ok(f.run('status')).tickets.T1.state, 'review');
});

test('WF-03: amendments refuse every nonpaused state without rewriting state bytes', t => {
  const f = fixture(t); ok(f.add('T1'));
  const refuse = state => {
    const before = f.stateBytes();
    assert.equal(ok(f.run('status')).tickets.T1.state, state);
    bad(f.amend('T1', ['extra.txt']), /paused ticket/i);
    assert.deepEqual(f.stateBytes(), before);
  };
  refuse('ready'); ok(f.run('claim', 'T1', '--session', 'child')); refuse('running');
  ok(f.run('review', 'T1')); refuse('review');
  ok(f.run('run', 'T1', 'test', '--by', 'tehnician')); ok(f.run('verify', 'T1')); refuse('verified');
  ok(f.run('integrate', 'T1', '--target', 'HEAD')); refuse('integrated');
});

test('WF-03: malformed amendment lists and unsafe paths leave state byte-immutable', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  ok(f.run('block', 'T1', '--reason', 'Review scope'));
  const before = f.stateBytes();
  const invalidPaths = ['../escape', '/absolute', 'C:/absolute', 'C:relative', '\\\\server\\share',
    '.', '..', '.git/config', 'nested/.git/config', 'a//b', './a', 'a/../b', 'a\\b', '', 42, null, {}, ['nested']];
  for (const file of invalidPaths) {
    bad(f.amend('T1', ['extra.txt', file]), /Invalid amendment file paths/);
    assert.deepEqual(f.stateBytes(), before);
  }
  for (const list of [null, 42, true, 'extra.txt', {}, []]) {
    bad(f.amend('T1', list), /Invalid amendment file paths/);
    assert.deepEqual(f.stateBytes(), before);
  }
  const broken = join(f.dir, '.git', 'malformed-amendment.json'); writeFileSync(broken, '["extra.txt",');
  for (const argv of [
    ['--files-from', broken, '--reason', 'Malformed JSON'],
    ['--files-from', broken],
    ['--reason', 'Missing list'],
  ]) {
    bad(f.run('amend', 'T1', ...argv), /error/i);
    assert.deepEqual(f.stateBytes(), before);
  }
  assert.equal(ok(f.run('status')).tickets.T1.state, 'blocked');
});

test('WF-03: duplicate-only amendments refuse without changing state bytes', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  ok(f.run('interrupt', 'T1', '--reason', 'Review scope'));
  const before = f.stateBytes();
  bad(f.amend('T1', ['source.txt', 'source.txt']), /no new files/i);
  assert.deepEqual(f.stateBytes(), before);
  assert.deepEqual(ok(f.run('status')).tickets.T1.files, ['source.txt']);
});

test('WF-03: amendments recheck active reservations before saving scope', t => {
  const f = fixture(t); ok(f.add('T1'));
  const second = join(f.dir, '.git', 'other-worktree');
  f.git('worktree', 'add', '--detach', second, f.base);
  ok(f.add('T2', { workdir: second, files: ['extra.txt'] }));
  ok(f.run('claim', 'T1', '--session', 'one')); ok(f.run('block', 'T1', '--reason', 'Review scope'));
  ok(f.run('claim', 'T2', '--session', 'two'));
  const refuse = state => {
    assert.equal(ok(f.run('status')).tickets.T2.state, state);
    const before = f.stateBytes();
    bad(f.amend('T1', ['extra.txt']), /Amendment conflicts:.*file extra\.txt: T2/);
    assert.deepEqual(f.stateBytes(), before);
  };
  refuse('running'); ok(f.run('review', 'T2')); refuse('review');
  ok(f.run('run', 'T2', 'test', '--by', 'tehnician')); ok(f.run('verify', 'T2')); refuse('verified');
  ok(f.run('interrupt', 'T2', '--reason', 'Paused owner')); refuse('interrupted');
  ok(f.run('resume', 'T2', '--session', 'two', '--reason', 'Reviewed owner'));
  ok(f.run('block', 'T2', '--reason', 'Paused owner')); refuse('blocked');
});

for (const kind of ['tracked', 'committed', 'untracked']) {
  test(`WF-03: ${kind} changes outside the amended allowlist refuse without state changes`, t => {
    const sourceFiles = { 'source.txt': 'baseline\n' };
    if (kind !== 'untracked') sourceFiles[' outside.txt'] = 'before\n';
    const f = fixture(t, sourceFiles); ok(f.add('T1', { files: ['source.txt'] }));
    ok(f.run('claim', 'T1', '--session', 'child')); ok(f.run('block', 'T1', '--reason', 'Review scope'));
    writeFileSync(join(f.dir, ' outside.txt'), 'outside\n');
    if (kind === 'committed') { f.git('add', '.'); f.git('commit', '-qm', 'outside scope'); }
    writeFileSync(join(f.dir, 'extra.txt'), 'approved addition\n');
    const before = f.stateBytes();
    bad(f.amend('T1', ['extra.txt']), /Existing changes outside amended scope:  outside\.txt/);
    assert.deepEqual(f.stateBytes(), before);
    assert.deepEqual(ok(f.run('status')).tickets.T1.files, ['source.txt']);
    assert.deepEqual(ok(f.amend('T1', ['extra.txt', ' outside.txt'])).files,
      ['source.txt', 'extra.txt', ' outside.txt']);
  });
}

test('WF-03: scope-only amendments require refreshed tehnician evidence for every check', t => {
  const f = fixture(t);
  const command = [process.execPath, '-e', 'process.exit(0)'];
  ok(f.add('T1', { checks: [{ id: 'one', command }, { id: 'two', command }] }));
  ok(f.run('claim', 'T1', '--session', 'child')); ok(f.run('review', 'T1'));
  for (const id of ['one', 'two']) ok(f.run('run', 'T1', id, '--by', 'tehnician'));
  ok(f.run('verify', 'T1'));
  for (const file of ['planned.txt', 'future.txt']) {
    ok(f.run('block', 'T1', '--reason', 'Approved scope-only addition'));
    const before = ok(f.run('status')).tickets.T1;
    const amended = ok(f.amend('T1', [file]));
    assert.deepEqual(amended.history.at(-1).snapshot, before.verified);
    assert.deepEqual(amended.evidence, before.evidence);
    assert.equal(Object.hasOwn(amended, 'verified'), false);
    ok(f.run('resume', 'T1', '--session', 'child', '--reason', 'Reviewed scope-only addition'));
    ok(f.run('review', 'T1'));
    const stateBeforeRefusal = f.stateBytes();
    bad(f.run('verify', 'T1'), /evidence/i);
    assert.deepEqual(f.stateBytes(), stateBeforeRefusal);
    ok(f.run('run', 'T1', 'one', '--by', 'worker')); bad(f.run('verify', 'T1'), /evidence/i);
    ok(f.run('run', 'T1', 'one', '--by', 'tehnician')); bad(f.run('verify', 'T1'), /evidence: two/i);
    ok(f.run('run', 'T1', 'two', '--by', 'tehnician')); ok(f.run('verify', 'T1'));
    assert.equal(ok(f.run('status')).tickets.T1.state, 'verified');
  }
});

test('WF-03: help exposes additive amend while release remains unsupported', t => {
  const f = fixture(t); ok(f.add('T1'));
  const before = f.stateBytes();
  assert.ok(ok(f.run('help')).commands.includes(
    'amend ID --files-from JSON_ARRAY_FILE --reason TEXT (blocked/interrupted only; additive scope)'));
  bad(f.run('release', 'T1', '--owner', 'child', '--reason', 'Availability check only'), /Unknown command release/);
  assert.deepEqual(f.stateBytes(), before);
});

for (const pause of ['block', 'interrupt']) {
  test(`WF-03: ${pause} allows an additive amendment with durable history and snapshot`, t => {
    const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
    ok(f.run('review', 'T1')); ok(f.run('run', 'T1', 'test', '--by', 'tehnician'));
    ok(f.run('verify', 'T1')); ok(f.run(pause, 'T1', '--reason', 'Approved scope repair'));
    const before = ok(f.run('status')).tickets.T1;
    writeFileSync(join(f.dir, 'extra.txt'), 'approved addition\n');
    const snapshot = ok(f.run('reconcile')).tickets[0];
    const amended = ok(f.amend('T1', ['extra.txt', 'source.txt', 'extra.txt']));
    assert.deepEqual(amended.files, ['source.txt', 'extra.txt']);
    assert.equal(amended.state, before.state);
    assert.equal(amended.session, before.session);
    assert.equal(amended.reason, 'Approved additive scope');
    assert.equal(Object.hasOwn(amended, 'verified'), false);
    assert.deepEqual(amended.evidence, before.evidence);
    assert.deepEqual(amended.history.slice(0, -1), before.history);
    const entry = amended.history.at(-1);
    assert.equal(entry.action, 'amend'); assert.equal(entry.reason, amended.reason);
    assert.deepEqual(entry.previousFiles, ['source.txt']); assert.deepEqual(entry.addedFiles, ['extra.txt']);
    assert.deepEqual(entry.snapshot, { head: snapshot.head, content: snapshot.content, dirty: snapshot.dirty });
    assert.ok(Number.isFinite(Date.parse(entry.at)));
    assert.deepEqual(ok(f.run('status')).tickets.T1, amended);
    bad(f.run('verify', 'T1'), /review state/i);
    ok(f.run('resume', 'T1', '--session', 'child', '--reason', 'Reviewed amendment and diff'));
    ok(f.run('review', 'T1')); bad(f.run('verify', 'T1'), /evidence/i);
    ok(f.run('run', 'T1', 'test', '--by', 'tehnician')); ok(f.run('verify', 'T1'));
    assert.equal(ok(f.run('status')).tickets.T1.state, 'verified');
  });
}

test('run accepts exactly the documented worker and tehnician actors without mutating state on rejection', t => {
  const f = fixture(t); ok(f.add('T1')); ok(f.run('claim', 'T1', '--session', 'child'));
  assert.ok(ok(f.run('help')).commands.includes('run ID CHECK --by worker|tehnician'));
  const before = f.stateBytes();
  for (const actor of [undefined, '', 'unknown-actor', 'Tehnician', ' tehnician', 'worker ']) {
    const args = actor === undefined ? [] : ['--by', actor];
    bad(f.run('run', 'T1', 'test', ...args), /Missing --by|Required --by worker\|tehnician/);
    assert.deepEqual(f.stateBytes(), before);
  }
  for (const actor of ['worker', 'tehnician']) {
    const ev = ok(f.run('run', 'T1', 'test', '--by', actor));
    assert.equal(ev.by, actor, 'evidence retains the supplied actor');
    assert.equal(ok(f.run('status')).tickets.T1.evidence.at(-1).by, actor);
  }
  ok(f.run('review', 'T1')); ok(f.run('verify', 'T1'));
});
