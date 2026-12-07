import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Static contract guards only: these check source clauses and rule order, not
// resolved runtime permissions, model behaviour or delivery acceptance.
async function role(name) {
  const text = (await readFile(new URL(`../agents/${name}.md`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, `${name}: frontmatter required`);
  const header = match[1];
  const permissions = [...header.matchAll(/^\s+- action: (\S+)\n\s+resource: "([^"]+)"\n\s+effect: (\S+)/gm)]
    .map(([, action, resource, effect]) => ({ action, resource, effect }));
  assert.equal(permissions.length, [...header.matchAll(/^\s+- action:/gm)].length, 'parse every permission');
  return { header, permissions, body: match[2].replace(/\s+/g, ' ') };
}

function clause(body, patterns, message) {
  // Assert semantic obligations without snapshotting prose or line wrapping.
  for (const pattern of patterns) assert.ok(pattern.test(body), `${message}: ${pattern}`);
}

const permission = (action, resource, effect) => ({ action, resource, effect });

test('static contract: each handoff verifies authoritative full text rather than a preview', async () => {
  for (const name of ['architect', 'tehnician', 'worker']) {
    const { body } = await role(name);
    clause(body, [
      /read (?:the )?complete authoritative (?:epic |ticket )?brief/i,
      /preview[^.]*separate[^.]*authoritative|separate[^.]*preview[^.]*authoritative/i,
      /reject literal[^.]*\[truncated\][^.]*\[output truncated\]/i,
      /(?:source bytes|file bytes|authoritative text)/i,
      /(?:never|do not)[^.]*silently reconstruct/i,
      /exact[^.]*paths/i,
      /acceptance[^.]*methods/i,
      /linked contracts/i,
    ], `${name}: incomplete authoritative input must not become an implementation brief`);
  }
});

test('static contract: lead closes required source, checker and mirror writes over approved scope before dispatch', async () => {
  const { body } = await role('tehnician');
  clause(body, [
    /before implementation dispatch/i,
    /trace acceptance (?:commands|checks)[^.]*checkers/i,
    /source[^.]*checker[^.]*mirror/i,
    /byte-(?:identical|equal)|byte equality/i,
    /(?:created|modified|changed)[^.]*approved (?:file )?allowlist/i,
    /read-only prerequisites[^.]*accessible/i,
    /missing[^.]*return one precise missing input or scope item[^.]*architect/i,
    /approved scope[^.]*before dispatching/i,
    /do not weaken[^.]*checker/i,
  ], 'checker-required mirrors cannot be discovered as unapproved edits after implementation starts');
  assert.ok(body.indexOf('complete authoritative') < body.indexOf('# Worktrees'), 'validate before worktree dispatch');
  clause((await role('architect')).body, [
    /require tehnician[^.]*source[^.]*checker[^.]*mirror[^.]*approved[^.]*allowlists[^.]*before implementation dispatch/i,
  ], 'architect requires allowlist closure rather than implicitly widening scope');
});

test('static contract: worker validates input first and returns a precise blocker instead of guessing', async () => {
  const { body } = await role('worker');
  assert.ok(body.indexOf('complete authoritative') >= 0 && body.indexOf('complete authoritative') < body.indexOf('# Execution'), 'brief validation precedes execution');
  clause(body, [
    /WORKDIR[^.]*BASE/,
    /FILES TOUCHED/,
    /acceptance[^.]*expected results/i,
    /required[^.]*source[^.]*checker[^.]*mirror/i,
    /outside[^.]*FILES TOUCHED/,
    /stop and return one precise missing input or scope item to tehnician/i,
    /do not guess/i,
    /(?:do not|never)[^.]*relax[^.]*checker/i,
    /(?:do not|never)[^.]*write outside scope/i,
    /wait for (?:a |the )?complete approved handoff/i,
  ], 'worker must request the missing authority/input rather than manufacture it');
});

test('static contract: architect gains only the narrow tools path after external deny', async () => {
  const { permissions } = await role('architect');
  assert.deepEqual(permissions.filter(p => p.action === 'external_directory'), [
    permission('external_directory', '*', 'deny'),
    permission('external_directory', '$HOME/wt/*', 'allow'),
    permission('external_directory', '$HOME/.config/opencode/workflow/*', 'allow'),
    permission('external_directory', '$HOME/.config/opencode/tools/*', 'allow'),
  ]);
  assert.deepEqual(permissions.filter(p => p.action === 'edit'), [permission('edit', '*', 'deny')]);
  assert.deepEqual(permissions.filter(p => p.action === 'shell'), [
    permission('shell', '*', 'deny'),
    ...['status *', 'log *', 'diff *', 'show *', 'rev-parse *', 'branch -vv *',
      'branch --show-current *', 'for-each-ref *', 'ls-files *', 'worktree list *']
      .map(command => permission('shell', `git ${command}`, 'allow')),
  ], 'do not broaden shell access to repair a preflight denial');
});

test('static contract: architect uses standalone preflight and delegates inaccessible facts without bypass', async () => {
  const { body } = await role('architect');
  clause(body, [
    /standalone read-only Git commands/i,
    /explicit (?:shell )?workdir/i,
    /git status --short/,
    /git rev-parse HEAD/,
    /do not use git -C/i,
    /no compound|do not (?:use|combine)[^.]*compound/i,
    /(?:inaccessible|denied)[^.]*preflight[^.]*tehnician|delegate[^.]*preflight[^.]*tehnician/i,
    /(?:exact|specific) denied (?:path|operation)/i,
    /do not repeat (?:the )?denied (?:command|operation)/i,
    /do not[^.]*another tool[^.]*bypass|do not[^.]*bypass[^.]*another tool/i,
    /denial is not (?:evidence|proof) of dirty Git state/i,
  ], 'preflight must give usable command shapes and preserve the denial boundary');
});

test('static regression: models, plan approval and cooperative checkpoints stay intact', async () => {
  for (const [name, model] of [
    ['architect', 'openai/gpt-6.1-sol'],
    ['tehnician', 'openai/gpt-6.1-terra'],
    ['worker', 'openrouter/deepseek/deepseek-v4.1-flash-1017'],
  ]) {
    const { header } = await role(name);
    assert.ok(header.includes(`model: ${model}\n`), `${name}: preserve model`);
    assert.doesNotMatch(header, /^steps:/m, `${name}: no native step ceiling`);
  }
  const architect = (await role('architect')).body;
  const tehnician = (await role('tehnician')).body;
  const worker = (await role('worker')).body;
  clause(architect, [/review the ticket plan before[^.]*implementation dispatch/i, /explicitly approve the plan/i], 'architect retains plan approval');
  clause(tehnician, [/wait for architect's explicit plan approval/i, /before creating a worktree, registering/i], 'lead must return before execution');
  clause(tehnician, [/every 70 model steps/i, /no total ticket ceiling/i, /same child/i], 'preserve lead checkpoint protocol');
  clause(worker, [/every 70 model steps/i, /at most three short bullets/i, /no total ticket step ceiling/i, /same session/i], 'preserve worker checkpoint protocol');
});
