import test from 'node:test';
import assert from 'node:assert/strict';

const moduleURL = new URL('../tools/checkpoint-judge.mjs', import.meta.url);
const { questions, mockEngine, projectEvidence, summarize, transport, MAX_STATE_CHARS } = await import(moduleURL);

const summary = (over = {}) => ({ step: 70, filesChanged: [], commands: [], repeatedFailures: 0,
  scopeKnown: true, statusKnown: true, complete: false, blocker: false, question: false, notes: '', ...over });

test('questions are typed nouls and never grant workflow authority', () => {
  const q = questions();
  assert.deepEqual(Object.keys(q).sort(), ['blockingQuestion', 'outOfScope', 'progress', 'stuck']);
  for (const v of Object.values(q)) assert.equal(v.type, 'noul');
  assert.doesNotMatch(JSON.stringify(q), /commit|merge|widen|accept/i);
});

test('mock engine is deterministic, offline and shaped like the live transport', async () => {
  const request = { model: 'mock', state: 'x', questions: questions() };
  const a = await mockEngine(request); const b = await mockEngine(request);
  assert.deepEqual(a, b);
  assert.equal(a.model, 'mock');
  assert.deepEqual(Object.keys(a.answers).sort(), Object.keys(questions()).sort());
  for (const answer of Object.values(a.answers)) assert.equal(answer.type, 'noul');
  assert.ok(Number.isSafeInteger(a.usage.input_tokens));
});

test('oversized evidence is projected deterministically with disclosed omissions', () => {
  const long = 'detail '.repeat(40000);
  const projected = projectEvidence(summary({ notes: long, filesChanged: Array.from({ length: 400 }, (_, i) => ({ id: `file-${i}`, inScope: true })) }));
  const text = summarize(projected);
  assert.ok(text.length <= MAX_STATE_CHARS, `bounded: ${text.length}`);
  assert.ok(projected.omitted.files > 0);
  assert.ok(projected.omitted.noteChars > 0);
  assert.equal(summarize(projectEvidence(summary({ notes: long, filesChanged: Array.from({ length: 400 }, (_, i) => ({ id: `file-${i}`, inScope: true })) }))), text);
});

test('projection preserves aggregate risk outside the bounded sample and strips arbitrary strings', async () => {
  const { judgeBoundary } = await import(moduleURL);
  const files = Array.from({ length: 100 }, (_, i) => ({ id: `f-${i}`, inScope: i !== 99 }));
  const record = await judgeBoundary(summary({ filesChanged: files, notes: 'private', extra: 'secret' }), { mode: 'enforce' });
  assert.equal(record.decision, 'return');
  assert.equal(record.inputs.outsideCount, 1);
  assert.equal(record.inputs.omitted.files, 52);
  assert.doesNotMatch(JSON.stringify(record), /private|secret/);
});

test('live transport posts a typed request and reports errors without fallback', async () => {
  const seen = [];
  const ok = await transport({ model: 'jev-test', questions: questions(), state: 'x' }, {
    baseURL: 'https://judge.invalid', env: { JEV_KEY: 'secret' }, apiKeyVar: 'JEV_KEY',
    fetchImpl: async (url, init) => { seen.push({ url, init }); return { ok: true, status: 200, json: async () => ({ model: 'jev-1', answers: { stuck: { type: 'noul', noul: 0 } }, usage: { input_tokens: 5, output_tokens: 1 } }) }; },
  });
  assert.equal(ok.ok, true);
  assert.equal(seen[0].url, 'https://judge.invalid/v1/systemone');
  assert.equal(seen[0].init.headers.authorization, 'Bearer secret');
  assert.equal(JSON.parse(seen[0].init.body).questions.stuck.type, 'noul');
  assert.doesNotMatch(JSON.stringify(ok), /secret/);
  for (const failure of [
    { env: {}, apiKeyVar: 'JEV_KEY' },
    { env: { JEV_KEY: 'k' }, apiKeyVar: 'JEV_KEY', fetchImpl: async () => { throw new Error('offline'); } },
    { env: { JEV_KEY: 'k' }, apiKeyVar: 'JEV_KEY', fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) },
  ]) {
    const r = await transport({ model: 'm', questions: questions(), state: 'x' },
      { baseURL: 'https://judge.invalid', model: 'm', ...failure });
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, 'string');
  }
});
