import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import plugin from '../extensions/worker-alarm/index.mjs';

const healthy = () => ({ step: 70, filesChanged: [{ id: 'src/a.js', inScope: true }],
  commands: [{ id: 'check-test', exitCode: 0 }], repeatedFailures: 0, scopeKnown: true,
  statusKnown: true, complete: false, blocker: false, question: false, notes: '' });

async function harness(options, storage = new Map(), fail = {}) {
  const hooks = new Map();
  const store = { get: async k => { if (fail.get?.(k)) throw new Error('storage get failed'); return storage.get(k); },
    set: async (k, v) => { if (fail.set?.(k)) throw new Error('storage set failed'); storage.set(k, v); },
    remove: async k => { if (fail.remove?.(k)) throw new Error('storage remove failed'); storage.delete(k); } };
  await plugin.setup({ session: { hook: async (name, fn) => hooks.set(name, fn) }, storage: store,
    options: { judge: options } });
  return { hooks, storage };
}
const event = (sessionID = 'worker-1') => ({ sessionID, agent: 'worker', system: [], messages: [], tools: { shell: {} }, options: {} });

test('default off mode works with the plugin installed without the optional judge module', async () => {
  const root = await mkdtemp(join(tmpdir(), 'checkpoint-only-'));
  try {
    const { mkdir, copyFile } = await import('node:fs/promises');
    const { pathToFileURL } = await import('node:url');
    const directory = join(root, 'extensions', 'worker-alarm');
    await mkdir(directory, { recursive: true });
    await copyFile(new URL('../extensions/worker-alarm/index.mjs', import.meta.url), join(directory, 'index.mjs'));
    const isolated = (await import(pathToFileURL(join(directory, 'index.mjs')))).default;
    const hooks = new Map();
    const storage = new Map();
    await isolated.setup({ options: { judge: { mode: 'off' } },
      session: { hook: async (name, fn) => hooks.set(name, fn) },
      storage: { get: async k => storage.get(k), set: async (k, v) => storage.set(k, v), remove: async k => storage.delete(k) } });
    for (let step = 1; step <= 70; step++) {
      const request = event();
      await hooks.get('context')(request);
      assert.equal(Object.keys(request.tools).length, step < 70 ? 1 : 0);
    }
    await hooks.get('prompt')({ sessionID: 'worker-1' });
    const reset = event(); await hooks.get('context')(reset);
    assert.deepEqual(Object.keys(reset.tools), ['shell']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('disabled and shadow modes never change the request, shadow still records a recommendation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  try {
    for (const mode of ['off', 'shadow']) {
      const { hooks } = await harness({ mode, engine: 'mock', root, collect: async () => healthy() });
      for (let step = 1; step <= 70; step++) await hooks.get('context')(event());
      const request = event(); await hooks.get('context')(request);
      assert.deepEqual(request.tools, {}, mode);
      assert.match(request.system.at(-1).text, /CHECKPOINT/, mode);
      const files = await readdir(root);
      if (mode === 'off') assert.equal(files.length, 0);
      else assert.equal(files.length, 1);
      if (mode === 'shadow') {
        const record = JSON.parse(await readFile(join(root, files[0]), 'utf8'));
        assert.equal(record.mode, 'shadow');
        assert.equal(record.decision, 'continue');
        assert.equal(record.applied, false);
        assert.ok(record.answers.progress.noul > 0.9);
        assert.ok(record.inputs.files <= 48);
        assert.equal(JSON.stringify(record).includes(root), false, 'no machine paths in evidence');
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('automatic continuation rejudges at 140, survives reload, and shadow ignores a cached enforce verdict', async () => {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  try {
    let calls = 0;
    const collect = async () => { calls++; return calls === 1 ? healthy() : { ...healthy(), blocker: true }; };
    const data = new Map();
    let { hooks } = await harness({ mode: 'enforce', engine: 'mock', root, collect }, data);
    for (let step = 1; step <= 80; step++) {
      const request = event(); await hooks.get('context')(request);
      assert.deepEqual(Object.keys(request.tools), ['shell']);
      assert.equal(request.messages.length, 0);
    }
    assert.equal(calls, 1);
    ({ hooks } = await harness({ mode: 'enforce', engine: 'mock', root, collect }, data));
    for (let step = 81; step <= 140; step++) {
      const request = event(); await hooks.get('context')(request);
      assert.equal(Object.keys(request.tools).length, step === 140 ? 0 : 1);
    }
    assert.equal(calls, 2);
    assert.equal((await readdir(root)).length, 2);
    await hooks.get('prompt')({ sessionID: 'worker-1' });
    calls = 0;
    for (let step = 1; step <= 70; step++) await hooks.get('context')(event());
    ({ hooks } = await harness({ mode: 'shadow', engine: 'mock', root, collect }, data));
    const shadow = event(); await hooks.get('context')(shadow);
    assert.deepEqual(shadow.tools, {}, 'mode changes must not reuse permission to continue');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('evidence writer failure prevents enforce continuation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  try {
    const { hooks } = await harness({ mode: 'enforce', engine: 'mock', root: join(root, 'missing', '..', 'file'), collect: async () => healthy() });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(root, 'file'), 'not a directory');
    for (let step = 1; step < 70; step++) await hooks.get('context')(event());
    const request = event(); await hooks.get('context')(request);
    assert.deepEqual(request.tools, {});
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('storage failures anywhere in the boundary resolve to a normal checkpoint, never a throw', async () => {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  const cases = [
    ['counter read', { get: k => k.startsWith('round/') }, 70],
    ['counter write', { set: k => k.startsWith('round/') }, 70],
    ['decision read', { get: k => k.startsWith('judge/') }, 70],
    ['decision write', { set: k => k.startsWith('judge/') }, 70],
  ];
  try {
    for (const [name, fail, steps] of cases) {
      const { hooks } = await harness({ mode: 'enforce', engine: 'mock', root,
        collect: async () => healthy() }, new Map(), fail);
      let request;
      for (let step = 1; step <= steps; step++) { request = event(); await hooks.get('context')(request); }
      assert.deepEqual(request.tools, {}, name);
      assert.match(request.system.at(-1).text, /CHECKPOINT/, name);
      assert.match(request.system.at(-1).text, /Tools are disabled/, name);
      assert.match(request.messages.at(-1).content[0].text, /CHECKPOINT/, name);
      // Uncertainty must not be replaced by a cached continue on the following request.
      const next = event(); await hooks.get('context')(next);
      assert.deepEqual(next.tools, {}, `${name} stays closed`);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('counter persistence failure revokes an already cached continue until a successful prompt reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  try {
    let broken = false;
    const data = new Map();
    const { hooks } = await harness({ mode: 'enforce', engine: 'mock', root, collect: async () => healthy() },
      data, { set: k => broken && k.startsWith('round/') });
    for (let step = 1; step <= 70; step++) await hooks.get('context')(event());
    assert.equal(data.get('judge/worker-1').applied, true);
    broken = true;
    const request = event(); await hooks.get('context')(request);
    assert.deepEqual(request.tools, {});
    assert.equal(data.get('judge/worker-1').applied, false);
    broken = false;
    const next = event(); await hooks.get('context')(next);
    assert.deepEqual(next.tools, {}, 'storage recovery alone cannot revive a cached continue');
    await hooks.get('prompt')({ sessionID: 'worker-1' });
    const reset = event(); await hooks.get('context')(reset);
    assert.deepEqual(Object.keys(reset.tools), ['shell']);
    assert.equal(reset.messages.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('unknown counts pause early without claiming the boundary was reached, including off mode', async () => {
  for (const mode of ['off', 'shadow', 'enforce']) {
    let reads = 0;
    const { hooks } = await harness({ mode }, new Map(), { get: k => { reads++; return k.startsWith('round/'); } });
    const request = event(); await hooks.get('context')(request);
    assert.deepEqual(request.tools, {});
    assert.match(request.system[0].text, /count unavailable/);
    assert.doesNotMatch(request.system[0].text, /70\/70/);
    assert.equal(reads, 1, 'no judge read before an actual known boundary');
    const other = event('lead', 'tehnician'); other.agent = 'tehnician';
    await hooks.get('context')(other);
    assert.deepEqual(Object.keys(other.tools), ['shell']);
  }
});

test('a rejected prompt reset fails closed instead of leaving a stale round or cached verdict', async () => {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  try {
    const data = new Map();
    let { hooks } = await harness({ mode: 'enforce', engine: 'mock', root, collect: async () => healthy() }, data);
    for (let step = 1; step <= 70; step++) await hooks.get('context')(event());
    assert.deepEqual(data.get('judge/worker-1').applied, true, 'precondition: a continue was cached');
    ({ hooks } = await harness({ mode: 'enforce', engine: 'mock', root, collect: async () => healthy() },
      data, { remove: () => true }));
    await hooks.get('prompt')({ sessionID: 'worker-1' });
    const request = event(); await hooks.get('context')(request);
    assert.deepEqual(request.tools, {}, 'unreset round must not be trusted');
    assert.match(request.system.at(-1).text, /CHECKPOINT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a pre-boundary storage fault stays paused across plugin reload until prompt reset', async () => {
  for (const mode of ['off', 'shadow', 'enforce']) {
    const data = new Map([['round/worker-1', 3]]);
    let { hooks } = await harness({ mode }, data, { set: k => k.startsWith('round/') });
    const failed = event(); await hooks.get('context')(failed);
    assert.deepEqual(failed.tools, {}, mode);
    ({ hooks } = await harness({ mode }, data));
    const reloaded = event(); await hooks.get('context')(reloaded);
    assert.deepEqual(reloaded.tools, {}, `${mode}: reload cannot clear a persisted fault`);
    await hooks.get('prompt')({ sessionID: 'worker-1' });
    const reset = event(); await hooks.get('context')(reset);
    assert.deepEqual(Object.keys(reset.tools), ['shell'], mode);
  }
});

test('a failed prompt reset stays paused across plugin reload', async () => {
  const data = new Map([['round/worker-1', 3]]);
  let { hooks } = await harness({ mode: 'off' }, data, { remove: () => true });
  await hooks.get('prompt')({ sessionID: 'worker-1' });
  ({ hooks } = await harness({ mode: 'off' }, data));
  const request = event(); await hooks.get('context')(request);
  assert.deepEqual(request.tools, {});
});

test('enforce continues only on a confident verdict and always fails closed otherwise', async () => {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  try {
    const cases = [
      [healthy(), {}, false],
      [{ ...healthy(), complete: true }, {}, true],
      [{ ...healthy(), repeatedFailures: 3 }, {}, true],
      [healthy(), { engine: () => { throw new Error('boom'); } }, true],
      [healthy(), { collect: async () => { throw new Error('no git'); } }, true],
    ];
    for (const [summary, extra, expectReturn] of cases) {
      const { hooks } = await harness({ mode: 'enforce', engine: 'mock', root, collect: async () => summary, ...extra });
      for (let step = 1; step <= 70; step++) await hooks.get('context')(event());
      const request = event(); await hooks.get('context')(request);
      assert.equal(request.tools && Object.keys(request.tools).length === 0, expectReturn, JSON.stringify(extra));
      if (expectReturn) assert.equal(Object.keys(request.tools).length, 0);
      else assert.deepEqual(Object.keys(request.tools), ['shell'], 'continue leaves tools intact');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
