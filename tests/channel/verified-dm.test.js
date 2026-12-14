import { afterEach, expect, it, vi } from 'vitest';

const { dispatchFeishuMessage } = require('../../src/channel/event-handlers.js');
const queue = require('../../src/channel/chat-queue.js');
const handler = require('../../src/messaging/inbound/handler.js');
const tickets = require('../../src/core/lark-ticket.js');
const { feishuPlugin } = require('../../src/channel/plugin.js');
const monitor = require('../../src/channel/monitor.js');
const accounts = require('../../src/core/accounts.js');

const binding = { appId: 'app', tenant: 'tenant', chat: 'chat', sender: 'sender' };
const mid = 'om_' + 'a'.repeat(32);
const event = {
    app_id: binding.appId,
    sender: { sender_type: 'user', sender_id: { open_id: binding.sender }, tenant_key: binding.tenant },
    message: { chat_type: 'p2p', message_type: 'text', chat_id: binding.chat,
        message_id: mid, content: JSON.stringify({ text: 'Hello' }) },
};
afterEach(() => vi.restoreAllMocks());

async function route(offer, message = {}) {
    const ordinary = vi.spyOn(handler, 'handleFeishuMessage').mockResolvedValue(undefined);
    let task;
    vi.spyOn(queue, 'enqueueFeishuChatTask').mockImplementation(params => {
        task = params.task;
        return { status: 'immediate' };
    });
    const ctx = { accountId: 'account', lark: {}, log() {}, error: vi.fn(),
        localVerifiedDm: offer && { binding, offer } };
    await dispatchFeishuMessage(ctx, { ...event, message: { ...event.message, ...message } });
    await task();
    return ordinary;
}

it.each(['host', 'uncertain', 'legacy', 'error'])('offers only the current ID: %s', async status => {
    const offer = vi.fn(async () => {
        if (status === 'error') throw Error('unavailable');
        return status;
    });
    const ordinary = await route(offer, { parent_id: 'parent', thread_id: 'topic' });
    expect(offer.mock.calls).toEqual([[mid]]);
    expect(ordinary).toHaveBeenCalledTimes(status === 'legacy' ? 1 : 0);
});

it.each([{ chat_type: 'group' }, { chat_id: 'elsewhere' }, { message_id: 'invalid' },
    { content: JSON.stringify({ text: '/help' }) }, { mentions: [{}] }, { thread_id: 'orphan' }])(
    'leaves ineligible messages on ordinary dispatch: %j', async message => {
        const offer = vi.fn();
        expect(await route(offer, message)).toHaveBeenCalledOnce();
        expect(offer).not.toHaveBeenCalled();
    });

it('does not offer a message when both sides lack a binding field', async () => {
    const { offerVerifiedDm } = require('../../src/channel/verified-dm.js');
    const offer = vi.fn();
    const lane = { binding: { ...binding, tenant: undefined }, offer };
    const incomplete = { ...event, sender: { ...event.sender, tenant_key: undefined } };
    expect(await offerVerifiedDm(lane, incomplete, vi.fn())).toBe(false);
    expect(offer).not.toHaveBeenCalled();
});

it('needs no extension on the standard host', async () => {
    expect(await route(undefined)).toHaveBeenCalledOnce();
});

it('attaches the host adapter only for the running account and releases its ticket reader', async () => {
    vi.spyOn(accounts, 'getLarkAccount').mockReturnValue({ config: {} });
    const ticket = { accountId: 'account', messageId: mid };
    const lane = { binding, attach: vi.fn(), getTicket: () => ticket, offer: vi.fn() };
    vi.spyOn(monitor, 'monitorFeishuProvider').mockImplementation(async opts => {
        expect(opts.localVerifiedDm).toBe(lane);
        expect(tickets.getTicket()).toBe(ticket);
    });
    await feishuPlugin.gateway.startAccount({ cfg: {}, accountId: 'account', localVerifiedDm: lane, setStatus() {} });
    expect(lane.attach).toHaveBeenCalledOnce();
    expect(tickets.getTicket()).toBeUndefined();
});
