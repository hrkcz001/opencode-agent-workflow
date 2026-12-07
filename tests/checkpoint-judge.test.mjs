import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const moduleURL = new URL('../tools/checkpoint-judge.mjs', import.meta.url);
const healthy = () => ({ step: 70, filesChanged: [{ id: 'file-a', inScope: true }], scopeKnown: true,
  commands: [{ id: 'command-a', exitCode: 0 }], repeatedFailures: 0,
  complete: false, blocker: false, question: false, statusKnown: true, available: true });
const answers = (overrides = {}) => Object.fromEntries(Object.entries({ stuck: 0.01, outOfScope: 0.01,
  blockingQuestion: 0.01, progress: 0.99, ...overrides }).map(([k, noul]) => [k, { type: 'noul', noul }]));

async function api() {
  try { return await import(moduleURL); }
  catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return {}; }
}

test('pure judge allows only confident evidence-backed progress and fails closed', async () => {
  const { decide } = await api();
  assert.equal(typeof decide, 'function', 'pure decision core must exist');
  assert.equal(decide(healthy(), answers()).decision, 'continue');
  for (const [field, value] of [['complete', true], ['blocker', true], ['question', true],
    ['available', false], ['statusKnown', false], ['scopeKnown', false], ['repeatedFailures', 2]]) {
    assert.equal(decide({ ...healthy(), [field]: value }, answers()).decision, 'return', field);
  }
  for (const override of [{ stuck: 0.99 }, { outOfScope: 0.99 }, { blockingQuestion: 0.99 },
    { progress: 0.01 }, { stuck: 0.5 }, { outOfScope: 0.5 }, { blockingQuestion: 0.5 }, { progress: 0.5 }]) {
    assert.equal(decide(healthy(), answers(override)).decision, 'return', JSON.stringify(override));
  }
  assert.equal(decide(healthy(), null, 'transport_error').reason, 'judge_error');
  for (const malformed of [{}, { ...answers(), progress: { type: 'choice', noul: 0.99 } },
    answers({ progress: NaN }), answers({ progress: 2 })]) {
    assert.equal(decide(healthy(), malformed).decision, 'return');
  }
  assert.equal(decide({ ...healthy(), filesChanged: [{ id: 'outside', inScope: false }] }, answers()).reason, 'contradiction');
  assert.equal(decide({ ...healthy(), filesChanged: [], commands: [] }, answers()).reason, 'contradiction');
  assert.equal(decide(healthy(), answers({ stuck: 0.99, progress: 0.99 })).reason, 'contradiction');
});

test('evidence is observed from Git and command results, never from worker prose', async () => {
  const { observe } = await api();
  const dir = mkdtempSync(join(tmpdir(), 'judge-observe-'));
  const run = (...a) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  try {
    run('init', '-q'); run('config', 'user.email', 'test@example.invalid'); run('config', 'user.name', 'test');
    mkdirSync(join(dir, 'src')); writeFileSync(join(dir, 'src/a.js'), 'a\n'); writeFileSync(join(dir, 'README.md'), 'r\n');
    run('add', '-A'); run('commit', '-qm', 'base');
    const base = run('rev-parse', 'HEAD');
    const first = await observe({ directory: dir, base, scope: ['src/a.js'], step: 70 });
    assert.deepEqual(first.filesChanged, []);
    writeFileSync(join(dir, 'src/a.js'), 'b\n'); writeFileSync(join(dir, 'notes.txt'), 'n\n');
    const second = await observe({ directory: dir, base, scope: ['src/a.js'], step: 70, previous: first.fingerprints,
      commands: [{ id: 'check', exitCode: 1 }, { id: 'check', exitCode: 1 }], lastAssistantText: 'BLOCKED: need a decision' });
    assert.deepEqual(second.filesChanged.map(f => f.inScope).sort(), [false, true]);
    assert.equal(second.filesChanged.some(f => f.id === 'notes.txt'), false, 'no raw paths in evidence');
    assert.equal(second.repeatedFailures, 2);
    assert.equal(second.blocker, true);
    assert.equal(second.scopeKnown, true);
    assert.equal(second.available, true);
    assert.equal(second.notes.includes('BLOCKED'), true, 'only the marker, not the full prose');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('worktree observation retains cumulative scope violations across incremental boundaries', async () => {
  const { observe } = await api();
  const dir = mkdtempSync(join(tmpdir(), 'judge-scope-'));
  const run = (...a) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  try {
    run('init', '-q'); run('config', 'user.email', 'test@example.invalid'); run('config', 'user.name', 'test');
    writeFileSync(join(dir, 'a'), 'a'); run('add', 'a'); run('commit', '-qm', 'base');
    const base = run('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'outside'), 'outside');
    const first = observe({ directory: dir, base, scope: ['a'], step: 70 });
    writeFileSync(join(dir, 'a'), 'b');
    const second = observe({ directory: dir, base, scope: ['a'], step: 140, previous: first.fingerprints });
    assert.equal(second.filesChanged.length, 1, 'incremental progress ignores unchanged files');
    assert.equal(second.outsideCount, 1, 'unchanged outside-scope change remains a hard stop');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('collector maps a claimed registry ticket to its real worktree and observes request status', async () => {
  const { collectEvidence } = await api();
  assert.equal(typeof collectEvidence, 'function');
  const dir = mkdtempSync(join(tmpdir(), 'judge-registry-'));
  const run = (...a) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  try {
    run('init', '-q'); run('config', 'user.email', 'test@example.invalid'); run('config', 'user.name', 'test');
    writeFileSync(join(dir, 'a'), 'a'); run('add', 'a'); run('commit', '-qm', 'base');
    const root = join(dir, '.git', 'workflow-runtime'); mkdirSync(root);
    writeFileSync(join(root, 'state.json'), JSON.stringify({ version: 1, tickets: { T1: {
      session: 'child', workdir: dir, base: run('rev-parse', 'HEAD'), files: ['a'], state: 'running',
      evidence: [{ id: 'e1', command: ['node', '--test'], exitCode: 0 }],
    } } }));
    const first = collectEvidence({ directory: dir, sessionID: 'child', step: 70, messages: [
      { role: 'assistant', content: [{ type: 'text', text: 'Continuing implementation.' }] },
    ] });
    assert.equal(first.statusKnown, false);
    assert.equal(first.commands.length, 1);
    writeFileSync(join(dir, 'a'), 'b');
    const second = collectEvidence({ directory: dir, sessionID: 'child', step: 140, previous: first.cursor, messages: [
      { role: 'assistant', content: [{ type: 'text', text: 'Ticket complete.' }] },
    ] });
    assert.equal(second.complete, true);
    assert.equal(second.filesChanged.length, 1);
    assert.equal(second.commands.length, 0);
    const missing = collectEvidence({ directory: dir, sessionID: 'child', step: 70, messages: [] });
    assert.equal(missing.statusKnown, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ordinary narration with observed progress cannot authorize enforce continuation', async () => {
  const { observe, collectEvidence, judgeBoundary } = await api();
  const dir = mkdtempSync(join(tmpdir(), 'judge-status-'));
  const run = (...a) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  try {
    run('init', '-q'); run('config', 'user.email', 'test@example.invalid'); run('config', 'user.name', 'test');
    writeFileSync(join(dir, 'a'), 'a'); run('add', 'a'); run('commit', '-qm', 'base');
    const base = run('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'a'), 'b');
    const narrated = observe({ directory: dir, base, scope: ['a'], step: 70,
      commands: [{ id: 'check', exitCode: 0 }], lastAssistantText: 'Continuing implementation.' });
    assert.equal(narrated.statusKnown, false, 'assistant prose is not a lifecycle signal');
    assert.equal(narrated.complete, null);
    assert.equal(narrated.blocker, null);
    assert.equal(narrated.question, null);
    const verdict = await judgeBoundary(narrated, { mode: 'enforce' });
    assert.equal(verdict.decision, 'return');
    assert.equal(verdict.reason, 'missing_evidence');
    assert.equal(verdict.applied, false, 'unknown status must never permit continue');

    // Registry running means claimed, not a current attestation of no blocker/question/completion.
    const root = join(dir, '.git', 'workflow-runtime'); mkdirSync(root, { recursive: true });
    const writeState = state => writeFileSync(join(root, 'state.json'), JSON.stringify({ version: 1, tickets: { T1: {
      session: 'child', workdir: dir, base, files: ['a'], state,
      evidence: [{ id: 'e1', command: ['node', '--test'], exitCode: 0 }] } } }));
    for (const state of ['running', 'unknown', undefined]) {
      writeState(state);
      const collected = collectEvidence({ directory: dir, sessionID: 'child', step: 70,
        messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Continuing implementation.' }] }] });
      assert.equal(collected.statusKnown, false, String(state));
      assert.equal((await judgeBoundary(collected, { mode: 'enforce' })).decision, 'return');
    }
    // Text markers still escalate, but only toward review.
    writeState('running');
    const blockedText = collectEvidence({ directory: dir, sessionID: 'child', step: 70,
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'BLOCKED: need a decision' }] }] });
    assert.equal(blockedText.blocker, true);
    assert.equal((await judgeBoundary(blockedText, { mode: 'enforce' })).decision, 'return');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI reads a summary file and prints a bounded JSON verdict', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'judge-cli-'));
  try {
    const file = join(dir, 'summary.json');
    writeFileSync(file, JSON.stringify(healthy()));
    const cli = fileURLToPath(new URL('../tools/checkpoint-judge.mjs', import.meta.url));
    for (const mode of ['shadow', 'enforce', 'off']) {
      const r = spawnSync(process.execPath, [cli, '--summary', file, '--mode', mode, '--json'], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.mode, mode);
      assert.ok(['continue', 'return'].includes(out.decision));
      assert.equal(out.decision === 'continue', mode === 'enforce');
      assert.equal(JSON.stringify(out).includes(dir.replace(/\\/g, '/')), false);
    }
    const bad = spawnSync(process.execPath, [cli, '--summary', file, '--mode', 'nonsense', '--json'], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

