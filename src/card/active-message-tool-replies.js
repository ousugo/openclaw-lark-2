"use strict";
// Only a prepared, streaming Feishu turn may claim a final text action.
const active = new Map();
const key = (accountId, sessionKey) => JSON.stringify([accountId, sessionKey]);
exports.register = (accountId, sessionKey, sender) => active.set(key(accountId, sessionKey), sender);
exports.retire = (accountId, sessionKey, sender) => {
    const id = key(accountId, sessionKey);
    if (active.get(id) === sender) active.delete(id);
};
exports.lookup = (accountId, sessionKey) => active.get(key(accountId, sessionKey));
