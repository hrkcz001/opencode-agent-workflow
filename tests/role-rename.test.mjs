import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const header = text => text.split('---')[1];

test('the role inventory is exactly architect, tehnician and worker', async () => {
  const roles = (await readdir(new URL('../agents/', import.meta.url)))
    .filter(path => path.endsWith('.md')).sort();
  assert.deepEqual(roles, ['architect.md', 'tehnician.md', 'worker.md']);
  const architect = await read('agents/architect.md');
  const lead = await read('agents/tehnician.md');
  assert.deepEqual([...header(architect).matchAll(/action: subagent\n    resource: "([^"]+)"\n    effect: (\w+)/g)]
    .map(([, resource, effect]) => [resource, effect]), [['*', 'deny'], ['tehnician', 'allow']]);
  assert.match(header(lead), /^model: openai\/gpt-6\.1-terra$/m);
  assert.match(header(lead), /^mode: subagent$/m);
  assert.doesNotMatch(header(lead), /^(?:steps|hidden):/m);
});

test('published contracts name the canonical execution role and explain the breaking cutover', async () => {
  for (const path of ['README.md', 'docs/setup.md', 'docs/system.md', 'docs/pipeline.md',
    'docs/testing.md', 'docs/limitations.md', 'docs/web-interface-plan.md', 'workflow/runtime.md']) {
    assert.match(await read(path), /tehnician/, path);
  }
  const setup = await read('docs/setup.md');
  assert.match(setup, /breaking change/i);
  assert.match(setup, /no aliases/i);
  assert.match(setup, /no automatic.*(?:schema|template)/i);
  const runtime = await read('workflow/runtime.md');
  assert.match(runtime, /worker\|tehnician/);
  assert.match(runtime, /evidenceStart/);
});
