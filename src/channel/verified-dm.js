"use strict";
// Optional host interface. No sender, content or privilege asserted here is
// authoritative: the host must fetch and verify the original message itself.
const { isLikelyAbortText } = require('./abort-detect.js');
const queue = require('./chat-queue.js');
const tickets = require('../core/lark-ticket.js');
const { LarkClient } = require('../core/lark-client.js');

function isCandidate(event, binding) {
    const { message, sender } = event;
    if (!binding || ![binding.appId, binding.sender, binding.chat, binding.tenant].every(
        value => typeof value === 'string' && value.trim().length > 0,
    )) return false;
    if (message?.chat_type !== 'p2p' || message.message_type !== 'text' ||
        sender?.sender_type !== 'user' || message.mentions?.length ||
        ((message.root_id || message.thread_id) && !message.parent_id) ||
        event.app_id !== binding.appId || sender.sender_id?.open_id !== binding.sender ||
        message.chat_id !== binding.chat || sender.tenant_key !== binding.tenant ||
        typeof message.message_id !== 'string' || !/^om_[A-Za-z0-9]{32}$/.test(message.message_id)) {
        return false;
    }
    let body;
    try { body = JSON.parse(message.content); } catch { return false; }
    return typeof body?.text === 'string' && Object.keys(body).length === 1 &&
        !!body.text.trim() && !/^\s*\//.test(body.text) && !isLikelyAbortText(body.text);
}

async function offerVerifiedDm(lane, event, error) {
    if (!isCandidate(event, lane.binding)) return false;
    try {
        // Only an explicit decline permits ordinary dispatch. An unknown result
        // may mean the host has already started the turn.
        return await lane.offer(event.message.message_id) !== 'legacy';
    } catch {
        error('Verified DM disposition unavailable; ordinary dispatch suppressed');
        return true;
    }
}

async function createPresentation({ agentId, sessionKey, chat, accountId, sender, mid, text }) {
    const cfg = LarkClient.runtime.config.current();
    const { resolveToolUseDisplayConfig } = require('../card/tool-use-config.js');
    const toolUseDisplay = await resolveToolUseDisplayConfig({
        cfg, feishuCfg: cfg.channels.feishu, agentId, sessionKey, body: text,
    });
    const trace = require('../card/tool-use-trace-store.js');
    if (toolUseDisplay.showToolUse) trace.startToolUseTraceRun(sessionKey);
    else trace.clearToolUseTraceRun(sessionKey);
    const { createFeishuReplyDispatcher } = require('../card/reply-dispatcher.js');
    const result = createFeishuReplyDispatcher({
        cfg, agentId, sessionKey, chatId: chat, accountId, chatType: 'p2p',
        senderOpenId: sender, replyToMessageId: mid, replyInThread: false, toolUseDisplay,
    });
    const key = queue.buildQueueKey(accountId, chat);
    const active = { abortController: new AbortController(), abortCard: result.abortCard };
    queue.registerActiveDispatcher(key, active);
    return {
        ...result,
        cancel: active.abortController.signal,
        markDispatchIdle() {
            try { result.markDispatchIdle(); }
            finally {
                if (queue.getActiveDispatcher(key) === active) queue.unregisterActiveDispatcher(key);
            }
        },
    };
}

function attachVerifiedDm(lane, accountId) {
    lane.attach(turn => {
        if (turn.accountId !== accountId) throw new Error('Verified DM account mismatch');
        return createPresentation(turn);
    });
    return tickets.bindVerifiedTicketReader(accountId, () => lane.getTicket());
}

module.exports = { attachVerifiedDm, offerVerifiedDm };
