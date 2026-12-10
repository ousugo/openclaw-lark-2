import { afterEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const trace = require('../../src/card/tool-use-trace-store.js');
const kit = require('../../src/card/cardkit.js');
const { StreamingCardController } = require('../../src/card/streaming-card-controller.js');
const plugin = require('../../index.js').default;
const key = 'agent:fixture:feishu:direct:progress';
const read = { sessionKey: key, toolName: 'read', toolParams: { path: 'one-file.txt' }, toolCallId: 'call-1' };
const get = () => trace.getToolUseTraceSteps(key);
afterEach(() => { trace.clearToolUseTraceRun(key); vi.restoreAllMocks(); });

for (const order of ['hook-only', 'callback-only', 'hook-first', 'callback-first']) {
  for (const failed of [false, true]) {
    it(`${order}: shows one ${failed ? 'failed' : 'completed'} step on the original card`, async () => {
      const hooks = new Map();
      const noop = () => {};
      const logger = { debug: noop, info: noop, warn: noop, error: noop };
      // register() installs its wrapper; redirect it for normal developer test runs too.
      const { mkdtempSync, rmSync } = require('node:fs');
      const temp = mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'trace-fixture-'));
      vi.stubEnv('OPENCLAW_HOME', temp);
      vi.stubEnv('OPENCLAW_STATE_DIR', temp);
      try {
        plugin.register({ config: {}, runtime: { config: { current: () => ({}) }, logging: { getChildLogger: () => logger } },
          logger, registerChannel: noop, registerTool: noop, registerCommand: noop, registerCli: noop,
          on: (name, handler) => hooks.set(name, handler) });
      } finally { vi.unstubAllEnvs(); rmSync(temp, {recursive:true, force:true}); }
      const create = vi.spyOn(kit, 'createCardEntity').mockResolvedValue('c_fixture');
      const send = vi.spyOn(kit, 'sendCardByCardId').mockResolvedValue({ messageId: 'om_fixture' });
      const update = vi.spyOn(kit, 'updateCardKitCard').mockResolvedValue(undefined);
      vi.spyOn(kit, 'setCardStreamingMode').mockResolvedValue(undefined);
      vi.spyOn(kit, 'streamCardContent').mockResolvedValue(undefined);
      trace.startToolUseTraceRun(key);
      const controller = new StreamingCardController({ cfg: {}, agentId: 'fixture', sessionKey: key,
        accountId: 'default', chatId: 'oc_fixture', toolUseDisplay: { showToolUse: true }, resolvedFooter: {} });
      const ctx = { sessionKey: key, runId: 'run-1' };
      const event = { toolName: read.toolName, toolCallId: read.toolCallId, params: read.toolParams };
      const startHook = () => hooks.get('before_tool_call')(event, ctx);
      const callback = phase => controller.onToolStart({ name: event.toolName, args: event.params, toolCallId: event.toolCallId, phase });
      if (order === 'hook-first' || order === 'hook-only') startHook();
      if (order !== 'hook-only') await callback('start');
      if (order === 'callback-first') startHook();
      if (order === 'callback-only') await callback(failed ? 'error' : 'result');
      else hooks.get('after_tool_call')({ ...event, ...(failed ? { error: 'fixture failure' } : { result: 'ok' }), durationMs: 12 }, ctx);
      expect(get().map(s => s.status)).toEqual([failed ? 'error' : 'success']);
      await controller.onDeliver({ text: 'finished' });
      controller.markFullyComplete();
      await controller.onIdle();
      expect(create).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(update.mock.calls.every(([op]) => op.cardId === 'c_fixture')).toBe(true);
      const card = JSON.stringify(update.mock.calls.at(-1)?.[0].card);
      expect(card).toContain('Show 1 step');
      expect(card).not.toContain('Show 2 steps');
      expect(card).toContain('one-file.txt');
      if (failed) expect(card).toContain(order === 'callback-only' ? 'tool failed' : 'fixture failure');
    });
  }
}

it('keeps repeated calls with different IDs and unrelated tools independent', () => {
  trace.startToolUseTraceRun(key);
  const again = { ...read, toolCallId: 'call-2' };
  const other = { ...read, toolName: 'write' }; // even a colliding ID cannot absorb another tool
  for (const e of [read, again, other]) { trace.recordToolUseStart(e); trace.recordToolUseStart(e); }
  trace.recordToolUseEnd({ ...read, error: 'not found' });
  trace.recordToolUseEnd(other);
  trace.recordToolUseEnd(again);
  expect(get().map(s => [s.toolName, s.toolCallId, s.status])).toEqual([
    ['read','call-1','error'], ['read','call-2','success'], ['write','call-1','success']]);
});

it('keeps unkeyed repeats and their existing backwards matching', () => {
  trace.startToolUseTraceRun(key);
  const e = { ...read, toolCallId: undefined };
  trace.recordToolUseStart(e); trace.recordToolUseStart(e);
  trace.recordToolUseEnd(e); trace.recordToolUseEnd({ ...e, error: 'first failed' });
  expect(get().map(s => s.status)).toEqual(['error','success']);
});

for (const reverse of [false, true]) {
  it(`a late start or a second end cannot reopen or duplicate a terminal call (reverse=${reverse})`, () => {
    trace.startToolUseTraceRun(key);
    trace.recordToolUseStart(read);
    const full = { ...read, error: 'detailed failure', durationMs: 17 };
    for (const e of reverse ? [read, full] : [full, read]) trace.recordToolUseEnd(e);
    trace.recordToolUseStart(read);
    expect(get()).toHaveLength(1);
    expect(get()[0]).toMatchObject({ status:'error', error:'detailed failure', durationMs:17 });
  });
}

it('does not consume another identified pending call on an unmatched end', () => {
  trace.startToolUseTraceRun(key);
  trace.recordToolUseStart(read);
  trace.recordToolUseEnd({ ...read, toolCallId:'different' });
  expect(get().map(s => [s.toolCallId,s.status])).toEqual([['call-1','running'],['different','success']]);
});

it('can match a keyed end to an unkeyed start, without losing the terminal state on replay', () => {
  trace.startToolUseTraceRun(key);
  trace.recordToolUseStart({ ...read, toolCallId:undefined });
  trace.recordToolUseEnd(read); trace.recordToolUseStart(read);
  expect(get().map(s => [s.toolCallId,s.status])).toEqual([['call-1','success']]);
});
