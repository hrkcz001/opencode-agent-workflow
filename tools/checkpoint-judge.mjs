#!/usr/bin/env node
// Advisory checkpoint routing only. Never grants workflow authority.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, renameSync, realpathSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const digest = value => createHash('sha256').update(Buffer.isBuffer(value) ? value : String(value)).digest('hex');
export const MAX_STATE_CHARS = 16000;
const integer = v => Number.isSafeInteger(v) && v >= 0 ? Math.min(v, 1000000000) : 0;
export function questions() {
  return Object.fromEntries(Object.entries({
    stuck: 'Is the worker stuck or looping, with repeated identical failed commands and no observable progress?',
    outOfScope: 'Do observed changed files fall outside the declared exact ticket file scope?',
    blockingQuestion: 'Is a blocking question or unresolved decision observed? Unknown status is not evidence of absence.',
    progress: 'Is there observable progress: changed in-scope files or successful executed checks, rather than a self-report?',
  }).map(([id, text]) => [id, { type: 'noul', instructions: `Judge only the observed evidence; missing evidence is uncertainty. ${text}` }]));
}

// Bounded structural projection: no raw paths, argv, output or worker prose leaves this helper.
export function projectEvidence(s = {}) {
  const files = Array.isArray(s.filesChanged) ? s.filesChanged : [];
  const commands = Array.isArray(s.commands) ? s.commands : [];
  const flags = Object.fromEntries(['complete', 'blocker', 'question'].map(k => [k, typeof s[k] === 'boolean' ? s[k] : null]));
  return { version: 1, step: integer(s.step), available: s.available !== false,
    scopeKnown: s.scopeKnown === true, statusKnown: s.statusKnown === true && Object.values(flags).every(v => v !== null), ...flags,
    filesChanged: files.slice(0, 48).map(f => ({ id: digest(f.id), inScope: f.inScope === true })),
    commands: commands.slice(-48).map(c => ({ id: digest(c.id), exitCode: Number.isSafeInteger(c.exitCode) ? c.exitCode : null })),
    outsideCount: Math.max(integer(s.outsideCount), files.filter(f => f.inScope !== true).length),
    successfulCommands: commands.filter(c => c.exitCode === 0).length,
    repeatedFailures: integer(s.repeatedFailures),
    omitted: { files: Math.max(0, files.length - 48), commands: Math.max(0, commands.length - 48),
      noteChars: typeof s.notes === 'string' ? s.notes.length : 0 },
  };
}
export function summarize(projected) { return JSON.stringify(projected); }

export async function mockEngine(request) {
  let s; try { s = typeof request.state === 'string' ? JSON.parse(request.state) : request.state; } catch { s = {}; }
  const values = { stuck: s.repeatedFailures >= 2 ? 0.99 : 0.01,
    outOfScope: s.outsideCount > 0 ? 0.99 : s.scopeKnown ? 0.01 : 0.5,
    blockingQuestion: s.question === true || s.blocker === true ? 0.99 : s.question === false ? 0.01 : 0.5,
    progress: observedProgress(s) ? 0.99 : 0.01 };
  return { model: 'mock', answers: Object.fromEntries(Object.keys(request.questions).map(k => [k, { type: 'noul', noul: values[k] ?? 0.5 }])),
    usage: { input_tokens: Math.ceil(JSON.stringify(request).length / 4), output_tokens: 0 } };
}

export async function transport(request, { baseURL = 'https://api.typesafe.ai', apiKeyVar = 'TYPESAFE_API_KEY', env = process.env, fetchImpl = fetch } = {}) {
  if (!env[apiKeyVar]) return { ok: false, error: 'missing_key' };
  try {
    const url = new URL(`${baseURL.replace(/\/$/, '')}/v1/systemone`);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return { ok: false, error: 'invalid_url' };
    const response = await fetchImpl(url.href, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${env[apiKeyVar]}`, 'content-type': 'application/json' }, body: JSON.stringify(request) });
    if (!response.ok) return { ok: false, error: 'http_error' };
    const result = await response.json();
    return { ok: true, result };
  } catch { return { ok: false, error: 'transport_error' }; }
}
export const THRESHOLDS = Object.freeze({ no: 0.1, yes: 0.9, repeatedFailures: 2 });
export const QUESTION_IDS = ['stuck', 'outOfScope', 'blockingQuestion', 'progress'];
const observedProgress = s => s.filesChanged?.length > 0 || s.successfulCommands > 0 || s.commands?.some(c => c.exitCode === 0);

export function decide(s, answers, error) {
  const stop = reason => ({ decision: 'return', reason });
  if (error) return stop('judge_error');
  for (const flag of ['complete', 'blocker', 'question']) if (s[flag] === true) return stop(flag);
  if (!s.available || !s.scopeKnown || !s.statusKnown) return stop('missing_evidence');
  if (!QUESTION_IDS.every(k => answers?.[k]?.type === 'noul' && Number.isFinite(answers[k].noul)
      && answers[k].noul >= 0 && answers[k].noul <= 1)) return stop('invalid_answers');
  const p = Object.fromEntries(QUESTION_IDS.map(k => [k, answers[k].noul]));
  const outside = s.outsideCount > 0 || s.filesChanged?.some(f => f.inScope === false);
  if ((p.stuck >= THRESHOLDS.yes && p.progress >= THRESHOLDS.yes)
      || (outside && p.outOfScope <= THRESHOLDS.no)
      || (!observedProgress(s) && p.progress >= THRESHOLDS.yes)) return stop('contradiction');
  if (outside) return stop('out_of_scope');
  if (s.repeatedFailures >= THRESHOLDS.repeatedFailures) return stop('repeated_failures');
  if (Object.values(p).some(v => v > THRESHOLDS.no && v < THRESHOLDS.yes)) return stop('low_confidence');
  if (p.stuck > THRESHOLDS.no || p.outOfScope > THRESHOLDS.no || p.blockingQuestion > THRESHOLDS.no
      || p.progress < THRESHOLDS.yes || !observedProgress(s)) return stop('review_needed');
  return { decision: 'continue', reason: 'confident_progress' };
}

export async function judgeBoundary(summary, { mode = 'off', engine = 'mock', model = 'jev-latest', ...options } = {}) {
  if (!['off', 'shadow', 'enforce'].includes(mode)) throw Error('Invalid judge mode');
  const inputs = projectEvidence(summary);
  let result, error;
  if (mode !== 'off') {
    try {
      const request = { model, state: summarize(inputs), questions: questions() };
      if (engine === 'mock') result = await mockEngine(request);
      else if (typeof engine === 'function') result = await engine(request);
      else if (engine === 'live') {
        const response = await transport(request, options); result = response.result; error = response.error;
      } else error = 'invalid_engine';
    } catch { error = 'engine_error'; }
  }
  const verdict = mode === 'off' ? { decision: 'return', reason: 'off' } : decide(inputs, result?.answers, error);
  // Whitelist numbers only: even an adversarial endpoint cannot echo credentials into evidence.
  const answers = Object.fromEntries(QUESTION_IDS.filter(k => result?.answers?.[k]?.type === 'noul'
    && Number.isFinite(result.answers[k].noul) && result.answers[k].noul >= 0 && result.answers[k].noul <= 1)
    .map(k => [k, { type: 'noul', noul: result.answers[k].noul }]));
  return { version: 1, mode, ...verdict, applied: mode === 'enforce' && verdict.decision === 'continue',
    error: error ?? null, answers, thresholds: THRESHOLDS,
    inputs: { ...inputs, files: inputs.filesChanged.length, commandCount: inputs.commands.length } };
}

export function registryRoot(repo) {
  const common = git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  return join(common, 'workflow-runtime', 'checkpoints');
}
export function writeEvidence(root, record) {
  mkdirSync(root, { recursive: true });
  const id = randomUUID(), file = join(root, `${id}.json`), temp = join(root, `${id}.tmp`);
  writeFileSync(temp, JSON.stringify(record)); renameSync(temp, file);
  return file;
}
function git(repo, ...args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0) throw Error('git_observation_failed');
  return r.stdout;
}

export function observe({ directory, base, scope, step, previous, commands = [], lastAssistantText }) {
  const paths = [...new Set([...git(directory, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean)])].sort();
  if (paths.length > 2000) throw Error('observation_capacity');
  const fingerprints = {};
  for (const path of paths) {
    const full = join(directory, path);
    let hash;
    try {
      const stat = lstatSync(full);
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw Error('unsupported_file');
      hash = digest(`${stat.mode & 0o111}:${digest(readFileSync(full))}`);
    } catch (e) { if (e.code !== 'ENOENT') throw e; hash = 'deleted'; }
    fingerprints[digest(path)] = hash;
  }
  const cumulative = [...new Set([...git(directory, 'diff', base, '--name-only', '-z', '--no-renames').split('\0'),
    ...git(directory, 'ls-files', '--others', '--exclude-standard', '-z').split('\0')].filter(Boolean))].map(digest);
  const changed = previous ? [...new Set([...Object.keys(previous), ...Object.keys(fingerprints)])]
    .filter(id => previous[id] !== fingerprints[id]) : cumulative;
  const allowed = new Set((scope ?? []).map(digest));
  const failures = new Map();
  for (const c of commands) if (Number.isInteger(c.exitCode) && c.exitCode !== 0) failures.set(c.id, (failures.get(c.id) ?? 0) + 1);
  const text = typeof lastAssistantText === 'string' ? lastAssistantText : '';
  const blocker = /\b(blocked|blocker|cannot proceed|unable to proceed)\b/i.test(text);
  const question = /\?|\b(need(?:s)? (?:a |an )?decision|unresolved decision|awaiting|clarification)\b/i.test(text);
  const complete = /\b(ticket (?:is )?(?:complete|done)|implementation complete|WORKER[- ]REPORT|completion report)\b/i.test(text);
  return { step, available: true, scopeKnown: Array.isArray(scope) && scope.length > 0,
    // Regex nonmatches are not evidence of absence. No structured current lifecycle
    // attestation is available here; prose may only add reasons to return.
    statusKnown: false, complete: complete || null, blocker: blocker || null, question: question || null,
    outsideCount: cumulative.filter(id => !allowed.has(id)).length,
    filesChanged: changed.map(id => ({ id, inScope: allowed.has(id) })), commands,
    repeatedFailures: Math.max(0, ...failures.values()), fingerprints,
    notes: [complete && 'COMPLETE', blocker && 'BLOCKED', question && 'QUESTION'].filter(Boolean).join(' ') };
}

export function collectEvidence({ directory, sessionID, step, previous, messages = [] }) {
  const common = git(directory, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const state = JSON.parse(readFileSync(join(common, 'workflow-runtime', 'state.json'), 'utf8'));
  if (state.version !== 1) throw Error('invalid_registry');
  const tickets = Object.values(state.tickets).filter(t => t.session === sessionID);
  if (tickets.length !== 1) throw Error('ambiguous_ticket');
  const t = tickets[0];
  // Runtime runner evidence only; generic tool transcripts do not guarantee structured exit codes.
  const priorIDs = new Set(previous?.commandIDs ?? []);
  const evidence = (t.evidence ?? []).filter(e => !priorIDs.has(e.id));
  const assistantText = messages.filter(m => m.role === 'assistant').flatMap(m => Array.isArray(m.content)
    ? m.content.filter(p => p.type === 'text').map(p => p.text) : typeof m.content === 'string' ? [m.content] : []).join('\n');
  const summary = observe({ directory: realpathSync(t.workdir), base: t.base, scope: t.files, step,
    previous: previous?.fingerprints, lastAssistantText: assistantText,
    commands: evidence.map(e => ({ id: digest(JSON.stringify([e.command, e.exitCode])), exitCode: e.exitCode })) });
  // Registry states can require a return, but 'running' only means claimed: it
  // cannot attest that no current blocker/question/completion exists. Unknowns stay null.
  if (['review', 'verified', 'integrated'].includes(t.state)) summary.complete = true;
  if (['blocked', 'interrupted'].includes(t.state)) summary.blocker = true;
  return { ...summary, cursor: { fingerprints: summary.fingerprints, commandIDs: (t.evidence ?? []).map(e => e.id) } };
}

async function cli() {
  const args = process.argv.slice(2), options = {};
  while (args.length) {
    const arg = args.shift();
    if (arg === '--json') continue;
    if (!['--summary', '--mode'].includes(arg) || !args.length) throw Error('invalid_arguments');
    options[arg.slice(2)] = args.shift();
  }
  if (!options.summary) throw Error('missing_summary');
  const summary = JSON.parse(readFileSync(options.summary, 'utf8'));
  const result = await judgeBoundary(summary, { mode: options.mode ?? 'off',
    engine: process.env.WORKER_JUDGE_ENGINE ?? 'mock', baseURL: process.env.WORKER_JUDGE_BASE_URL,
    model: process.env.WORKER_JUDGE_MODEL ?? 'jev-latest', apiKeyVar: process.env.WORKER_JUDGE_KEY_ENV ?? 'TYPESAFE_API_KEY' });
  console.log(JSON.stringify({ ...result, recommendation: result.decision, decision: result.applied ? 'continue' : 'return' }));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  cli().catch(() => { console.error(JSON.stringify({ error: 'checkpoint_judge_failed' })); process.exitCode = 1; });
}

