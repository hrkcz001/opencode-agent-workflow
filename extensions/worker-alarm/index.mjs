export default {
  id: 'local.worker-alarm',
  async setup(ctx) {
    const counts = new Map();
    const decisions = new Map();
    const uncertain = new Set();
    const config = ctx.options?.judge ?? {};
    const mode = config.mode ?? process.env.WORKER_JUDGE_MODE ?? 'off';
    const decisionKey = id => `judge/${id}`;
    const key = sessionID => `round/${sessionID}`;
    const pause = async sessionID => {
      uncertain.add(sessionID);
      const stopped = { verdict: 'return', applied: false, uncertain: true };
      decisions.set(sessionID, stopped);
      // Best effort: a total storage outage cannot guarantee restart durability.
      try { if (ctx.storage) await ctx.storage.set(decisionKey(sessionID), stopped); } catch {}
    };
    // Fail-closed policy: any error while reading, writing, judging or collecting
    // evidence leaves the round position unproven, so the request is paused now via
    // the normal CHECKPOINT. A failed prompt reset is retried on the next prompt;
    // counts are never silently reset from an unreadable or unwritable store.
    const checkpoint = (event, step) => {
      event.tools = {};
      const position = step === undefined ? 'count unavailable (paused conservatively)' : `${step}/70`;
      event.system.push({ text: `WORKER CHECKPOINT: primary request ${position}. Tools are disabled. Yield to tehnician for progress review. Return only CHECKPOINT plus at most three short bullets: progress since last review, any repeated failure, next action. Link existing evidence only; do not run extra checks or write a full report for this boundary. Preserve all required changes. This is a review boundary, not a total task limit; tehnician may continue this session after inspecting progress. Do not claim unrun checks passed.` });
      // Request-local reminder after tool results; never persisted as user input.
      // Some providers emit literal tool markup when tools disappear mid-tool trajectory.
      event.messages.push({ role: 'user', content: [{ type: 'text', text: 'Workflow control: this round is paused and no tools are available. Do not attempt or print tool calls, including XML/DSML. Reply CHECKPOINT and at most three short bullets: progress, repeated failure, next action. Use English. This is not ticket completion; do not produce a full report.' }] });
    };
    await ctx.session.hook('prompt', async (event) => {
      counts.delete(event.sessionID);
      decisions.delete(event.sessionID);
      // A failed durable reset is retried on the next prompt and pauses meanwhile.
      uncertain.add(event.sessionID);
      try {
        if (ctx.storage) {
          await ctx.storage.remove(key(event.sessionID));
          await ctx.storage.remove(decisionKey(event.sessionID));
        }
        uncertain.delete(event.sessionID);
      } catch { await pause(event.sessionID); }
    });
    await ctx.session.hook('context', async (event) => {
      if (event.agent !== 'worker') return;
      let step;
      try {
        if (uncertain.has(event.sessionID)) throw Error('uncertain_round');
        const stored = counts.has(event.sessionID)
          ? counts.get(event.sessionID)
          : ctx.storage ? await ctx.storage.get(key(event.sessionID)) : 0;
        if (stored != null && (!Number.isSafeInteger(stored) || stored < 0)) throw Error('invalid_count');
        const durable = decisions.get(event.sessionID) ?? (ctx.storage ? await ctx.storage.get(decisionKey(event.sessionID)) : null);
        if (durable?.uncertain) throw Error('uncertain_round');
        step = (stored ?? 0) + 1;
        counts.set(event.sessionID, step);
        if (ctx.storage) await ctx.storage.set(key(event.sessionID), step);
        if (step < 70) return;
        if (mode !== 'off') {
          // Checkpoint-only installs need no judge module, credentials or service.
          const { judgeBoundary, registryRoot, writeEvidence, collectEvidence } = await import('../../tools/checkpoint-judge.mjs');
          let state = decisions.get(event.sessionID) ?? (ctx.storage ? await ctx.storage.get(decisionKey(event.sessionID)) : null);
          if (!state || (state.applied && step >= state.next)) {
            const summary = config.collect ? await config.collect(event, step) : collectEvidence({
              directory: ctx.location?.directory, sessionID: event.sessionID, step,
              previous: state?.cursor, messages: event.messages });
            const record = await judgeBoundary({ ...summary, step }, { ...config, mode,
              engine: config.engine ?? process.env.WORKER_JUDGE_ENGINE ?? 'mock',
              baseURL: config.baseURL ?? process.env.WORKER_JUDGE_BASE_URL,
              model: config.model ?? process.env.WORKER_JUDGE_MODEL ?? 'jev-latest',
              apiKeyVar: config.apiKeyVar ?? process.env.WORKER_JUDGE_KEY_ENV ?? 'TYPESAFE_API_KEY' });
            const root = config.root ?? registryRoot(ctx.location?.directory);
            writeEvidence(root, record);
            state = { verdict: record.decision, applied: record.mode === 'enforce' && record.applied,
              next: step + 70, cursor: summary.cursor };
            // Publish to memory only after durable persistence succeeds.
            if (ctx.storage) await ctx.storage.set(decisionKey(event.sessionID), state);
            decisions.set(event.sessionID, state);
          }
          if (mode === 'enforce' && state.applied && state.verdict === 'continue') return;
        }
      } catch {
        await pause(event.sessionID);
      }
      checkpoint(event, step);
    });
  },
};
