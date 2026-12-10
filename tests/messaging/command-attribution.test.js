import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { handleFeishuMessage } = require('../../src/messaging/inbound/handler.js');
const { LarkClient } = require('../../src/core/lark-client.js');
const replyDispatcher = require('../../src/card/reply-dispatcher.js');
const { finalizeInboundContext } = require('openclaw/plugin-sdk/reply-runtime');
const detection = require('openclaw/plugin-sdk/command-detection');
const groupPolicy = require('openclaw/plugin-sdk/channel-policy');
const { resolveCommandAuthorizedFromAuthorizers } = require('openclaw/plugin-sdk/command-auth-native');

const cfg = { channels: { feishu: { dmPolicy: 'open', allowFrom: ['ou_fixture'] } } };
const desk = { key: '@_user_1', id: { open_id: 'ou_desk' }, name: 'Research\nDesk' };
const bot = { key: '@_user_2', id: { open_id: 'ou_bot' }, name: 'Assistant' };
function event(content, mentions = [], type = 'text', id = 'fixture') {
    return {
        sender: { sender_id: { open_id: 'ou_fixture' } },
        message: { message_id: id, chat_type: 'p2p', chat_id: 'oc_fixture', message_type: type,
            content: JSON.stringify(content), mentions },
    };
}
const normal = vi.fn();
const control = vi.fn();
const authProbe = vi.fn(detection.shouldComputeCommandAuthorized);
async function receive(event) {
    const error = vi.fn();
    await handleFeishuMessage({ cfg, event, botOpenId: 'ou_bot', skipTyping: true, runtime: { log() {}, error } });
    expect(error.mock.calls).toEqual([]);
}
beforeEach(() => {
    vi.clearAllMocks();
    // No credentials, client, outbound delivery or model invocation. The handler,
    // policy, SDK command classifiers and inbound-context finalizer are real.
    vi.spyOn(LarkClient, 'fromCfg').mockReturnValue({});
    vi.spyOn(replyDispatcher, 'createFeishuReplyDispatcher').mockReturnValue({
        dispatcher: { waitForIdle: async () => {} }, replyOptions: {},
        markDispatchIdle() {}, markFullyComplete() {}, retireMessageToolReply() {},
    });
    normal.mockResolvedValue({ queuedFinal: false, counts: { final: 0 } });
    LarkClient.setRuntime({
        system: { enqueueSystemEvent() {} },
        channel: {
            commands: { ...detection, shouldComputeCommandAuthorized: authProbe, resolveCommandAuthorizedFromAuthorizers },
            groups: { resolveGroupPolicy: groupPolicy.resolveChannelGroupPolicy, resolveRequireMention: groupPolicy.resolveChannelGroupRequireMention },
            routing: { resolveAgentRoute: () => ({ agentId: 'main', sessionKey: 'fixture', accountId: 'default' }) },
            reply: { finalizeInboundContext, resolveEnvelopeFormatOptions: () => ({}),
                formatAgentEnvelope: ({ body }) => body, dispatchReplyFromConfig: normal,
                dispatchReplyWithBufferedBlockDispatcher: control },
        },
    });
});
afterEach(() => vi.restoreAllMocks());

it('keeps the label visible but sends only authored text to command authorization and dispatch', async () => {
    await receive(event({ text: 'hello @_user_1' }, [desk]));
    expect(normal).toHaveBeenCalledOnce();
    const { ctx } = normal.mock.calls[0][0];
    expect(ctx.BodyForAgent).toContain('@Research\nDesk');
    expect(authProbe.mock.calls[0][0]).toBe('hello');
    expect(ctx.BodyForCommands).toBe('hello');
    expect(control).not.toHaveBeenCalled();
});

it.each(['text', 'post'])('preserves typed multiline command arguments after a bot address in %s', async type => {
    const typed = '/status first\n  second';
    const content = type === 'text' ? { text: '@_user_2： ' + typed } : {
        en_us: { content_v2: [[{ tag: 'at', user_id: 'ou_bot' }, { tag: 'text', text: '： /status first' }],
            [{ tag: 'text', text: '  second' }]] },
    };
    await receive(event(content, [bot], type));
    expect(authProbe.mock.calls[0][0]).toBe(typed);
    expect(control).toHaveBeenCalledOnce();
    expect(control.mock.calls[0][0].ctx.BodyForCommands).toBe(typed);
});

it.each(['md', 'text'])('preserves authored post commands and mention context in %s', async tag => {
    const content = { content: [[{ tag: 'at', user_id: 'ou_bot' }, { tag, text: '： /status @_user_1' }]] };
    await receive(event(content, [desk, bot], 'post'));
    expect(control).toHaveBeenCalledOnce();
    const { ctx } = control.mock.calls[0][0];
    expect(ctx.BodyForCommands).toBe('/status');
    expect(ctx.ChannelContext.chat.commandInvocationText).toBe('/status @Research\nDesk');
});

it.each(['/status', '/status\n', '/status\n> example'])('recognizes a plain Markdown command: %j', async text => {
    await receive(event({ content: [[{ tag: 'md', text }]] }, [], 'post'));
    expect(control).toHaveBeenCalledOnce();
    expect(control.mock.calls[0][0].ctx.BodyForCommands).toBe('/status');
});

it('keeps Markdown quotes, code, links and media out of command text', async () => {
    const md = 'notes `sample` [manual](https://example.org/) ![diagram](https://example.org/image)\n\n> /status\n\n```\n/status\n```';
    await receive(event({ content: [[{ tag: 'md', text: md }]] }, [], 'post'));
    const { ctx } = normal.mock.calls[0][0];
    expect(ctx.BodyForAgent).toContain(md);
    expect(ctx.BodyForCommands).toBe('notes');
    expect(control).not.toHaveBeenCalled();
});

it('keeps rich labels, links and code visible without making them command text', async () => {
    await receive(event({ content: [[{ tag: 'text', text: 'read' },
        { tag: 'at', user_id: 'ou_desk', user_name: desk.name },
        { tag: 'a', text: 'manual', href: 'https://example.org/' },
        { tag: 'code_block', text: 'example' }]] }, [], 'post'));
    expect(normal).toHaveBeenCalledOnce();
    const { ctx } = normal.mock.calls[0][0];
    for (const label of [desk.name, 'manual', 'example']) expect(ctx.BodyForAgent).toContain(label);
    expect(ctx.BodyForCommands).toBe('read');
});

it('uses each buffered message’s own keys and never re-parses a displayed label', async () => {
    const { createFeishuInboundDebouncer } = require('../../src/messaging/inbound/debounce.js');
    const { handleMessageEvent, dispatchFeishuMessage } = require('../../src/channel/event-handlers.js');
    const { enqueueFeishuChatTask } = require('../../src/channel/chat-queue.js');
    const ingress = { accountId: 'default', lark: { account: {}, botOpenId: 'ou_bot' }, cfg,
        messageDedup: { claim: async () => ({ claimed: true, handle: { commit: async () => true } }) },
        log() {}, error: e => { throw Error(e); } };
    const probe = vi.fn(text => detection.isControlCommandMessage(text, cfg));
    const queue = createFeishuInboundDebouncer({ accountId: 'default', debounceMs: 30,
        getBotOpenId: () => 'ou_bot', isControlCommand: probe,
        dispatch: (event, key, claim, lifecycle) => dispatchFeishuMessage(ingress, event, claim, lifecycle),
        hasProcessed: async () => false, log() {}, error: e => { throw Error(e); } });
    const first = event({ text: 'hello @_user_1' }, [{ ...desk, name: 'desk @_user_1' }], 'text', 'first');
    const second = event({ text: '@_user_1 notes' }, [{ ...desk, name: 'Planning' }], 'text', 'second');
    ingress.inboundDebouncer = queue;
    const third = event({ text: '@_user_2： /status' }, [bot], 'text', 'third');
    for (const e of [first, second, third]) await handleMessageEvent(ingress, e);
    await queue.drain();
    await enqueueFeishuChatTask({ accountId: 'default', chatId: 'oc_fixture', task: async () => {} }).promise;
    expect(control).toHaveBeenCalledOnce();
    expect(control.mock.calls[0][0].ctx.BodyForCommands).toBe('/status');
    expect(normal).toHaveBeenCalledOnce();
    expect(normal.mock.calls[0][0].ctx.BodyForAgent).toContain('hello @desk @_user_1\n@Planning notes');
    expect(normal.mock.calls[0][0].ctx.BodyForCommands).toBe('hello\nnotes');
    expect(probe.mock.calls.map(([text]) => text)).toContain('hello');
    expect(queue.shouldBuffer({ event: event({ text: '@_user_2： /status' }, [bot]) })).toBe(false);
});

it('uses the same authored text before the serial queue, without joining across a mention', () => {
    const { extractRawTextFromEvent } = require('../../src/channel/abort-detect.js');
    expect(extractRawTextFromEvent(event({ text: '@_user_2： notes' }, [bot]), 'ou_bot')).toBe('notes');
    expect(extractRawTextFromEvent(event({ text: 'one@_user_1two' }, [desk]), 'ou_bot')).toBe('one two');
    expect(extractRawTextFromEvent(event({ text: '@Assistant notes' }), 'ou_bot')).toBe('@Assistant notes');
});

it('keeps a rich mention label literal even when it resembles another placeholder', async () => {
    const other = { ...desk, name: '$& @_user_2' };
    await receive(event({ content: [[{ tag: 'at', user_id: 'ou_desk' },
        { tag: 'text', text: ' notes' }]] }, [other, bot], 'post'));
    const { ctx } = normal.mock.calls[0][0];
    expect(ctx.BodyForAgent.split('\n\n')[0]).toBe('@$& @_user_2 notes');
    expect(ctx.BodyForCommands).toBe('notes');
});

it('does not promote a non-text display fallback to command input', async () => {
    await receive(event({ user_id: 'ou_reference' }, [], 'share_user'));
    expect(normal).toHaveBeenCalledOnce();
    const { ctx } = normal.mock.calls[0][0];
    expect(ctx.BodyForAgent.trim()).not.toBe('');
    expect(ctx.BodyForCommands).toBe('');
    expect(ctx.CommandTurn.kind).toBe('normal');
});

it('still rejects a genuine command when the chat policy is disabled', async () => {
    await handleFeishuMessage({ cfg: { channels: { feishu: { dmPolicy: 'disabled' } } },
        event: event({ text: '/status' }), botOpenId: 'ou_bot' });
    expect(authProbe).not.toHaveBeenCalled();
    expect(control).not.toHaveBeenCalled();
    expect(normal).not.toHaveBeenCalled();
});

it.each(['text', 'post'])('keeps original argument labels with SDK source ranges in %s', async type => {
    const content = type === 'text' ? { text: '/status @_user_1\n  details' } : {
        content: [[{ tag: 'text', text: '/status ' }, { tag: 'at', user_id: 'ou_desk' }],
            [{ tag: 'text', text: '  details' }]],
    };
    await receive(event(content, [desk], type));
    const { ctx } = control.mock.calls[0][0];
    const chat = ctx.ChannelContext?.chat;
    expect(chat?.commandInvocationText).toBe('/status @Research\nDesk\n  details');
    const { projectChannelCommandText } = require('openclaw/plugin-sdk/channel-inbound');
    const projected = projectChannelCommandText(chat.commandSource);
    expect(projected).toMatch(/^\/status +\n  details$/);
    expect(ctx.BodyForCommands).toBe(projected);
    expect(chat.commandSource.text).toBe(chat.commandInvocationText);
});

it('requires a real bot address rather than a matching display name in a group', async () => {
    const cfg = { channels: { feishu: { groupPolicy: 'open', requireMention: true } } };
    for (const target of [{ ...desk, name: bot.name }, bot]) {
        const e = event({ text: `${target.key} /status` }, [target]);
        e.message.chat_type = 'group';
        await handleFeishuMessage({ cfg, event: e, botOpenId: 'ou_bot' });
    }
    expect(authProbe).toHaveBeenCalledOnce();
    expect(control).toHaveBeenCalledOnce();
    expect(control.mock.calls[0][0].ctx.WasMentioned).toBe(true);
});

it('does not expand an unrelated numbered token using a shorter known key', async () => {
    await receive(event({ text: 'ref @_user_10' }, [desk]));
    const { ctx } = normal.mock.calls[0][0];
    expect(ctx.BodyForAgent.split('\n\n')[0]).toBe('ref @_user_10');
    expect(ctx.BodyForCommands).toBe('ref @_user_10');
});
