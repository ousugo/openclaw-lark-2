"use strict";
// Route discovery only. Never send messages here or change the shared Lark SDK client.
const { openPlatformDomain } = require('./domains.js');
const { fetchWithSsrFGuard } = require('./ssrf.js');
const { captureFeishuSendAuthority } = require('../messaging/outbound/send-context.js');

async function resolveChatDirectPeer(account, chatId, handoff) {
    // Older optional peers may support route building but not guarded provider reads.
    let runtime;
    try { runtime = require('openclaw/plugin-sdk/fetch-runtime'); } catch { return null; }
    if (typeof runtime.captureChannelReadAuthority !== 'function') return null;
    const read = runtime.captureChannelReadAuthority();
    const inherited = captureFeishuSendAuthority();
    let refusal;
    function assertCurrent() {
        try { read?.(); inherited?.(); handoff?.(); }
        catch (cause) { refusal ??= { cause }; throw cause; }
    }
    try {
        assertCurrent();
        if (typeof account.appId !== 'string' || typeof account.appSecret !== 'string' ||
            !account.appId || !account.appSecret) return null;
        const brand = account.brand;
        const base = new URL(brand === 'feishu' || brand === 'lark' ? openPlatformDomain(brand) : brand);
        if (base.protocol !== 'https:' || base.username || base.password) return null;
        async function request(path, init) {
            assertCurrent();
            const { response, release } = await fetchWithSsrFGuard({
                url: new URL(path, base.origin).href, init, policy: { hostnameAllowlist: [base.hostname] },
                timeoutMs: 5000, maxRedirects: 0, capture: false,
                // Revalidate after asynchronous DNS/dispatcher preparation, not merely before it.
                fetchImpl: (url, options) => { assertCurrent(); return fetch(url, options); },
            });
            try {
                if (!response.ok) throw new Error('Feishu route lookup unavailable');
                const body = await response.json();
                if (body?.code !== 0) throw new Error('Feishu route lookup refused');
                return body;
            } finally { await release(); }
        }
        // A bounded, route-local tenant token; no user grant or shared credential cache.
        const auth = await request('/open-apis/auth/v3/tenant_access_token/internal', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ app_id: account.appId, app_secret: account.appSecret }),
        });
        assertCurrent();
        if (typeof auth.tenant_access_token !== 'string' || !auth.tenant_access_token) return null;
        const init = { headers: { Authorization: `Bearer ${auth.tenant_access_token}` } };
        const path = `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`;
        const { data: chat } = await request(path, init);
        assertCurrent();
        const mode = chat?.chat_mode;
        if (mode !== 'p2p' && (['group', 'topic', 'topic_group'].includes(mode) || chat?.chat_type !== 'p2p')) return null;
        // Feishu excludes bots. An incomplete page or anything but one open ID is ambiguous.
        const { data: page } = await request(`${path}/members?member_id_type=open_id&page_size=2`, init);
        assertCurrent();
        if (page?.has_more || page?.page_token || !Array.isArray(page?.items) || page.items.length !== 1) return null;
        const id = page.items[0]?.member_id;
        return typeof id === 'string' && /^ou_[a-zA-Z0-9_-]+$/.test(id) ? id : null;
    } catch {
        if (refusal) throw refusal.cause;
        assertCurrent(); // A transport failure must not hide a retired caller/read scope.
        return null;
    }
}
exports.resolveChatDirectPeer = resolveChatDirectPeer;
