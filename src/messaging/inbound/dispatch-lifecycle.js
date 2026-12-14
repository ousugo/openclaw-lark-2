"use strict";
// Let the host close the dispatcher and drain queued sends before finalizing
// the card. Older runtimes only expose the dispatcher methods directly.
exports.runReplyDispatch = async function runReplyDispatch(reply, params) {
    const { dispatcher } = params;
    const run = () => reply.dispatchReplyFromConfig(params);
    if (typeof reply.withReplyDispatcher === 'function') {
        return reply.withReplyDispatcher({ dispatcher, run });
    }
    try {
        return await run();
    } finally {
        dispatcher.markComplete?.();
        await dispatcher.waitForIdle();
    }
};
