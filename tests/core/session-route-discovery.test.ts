import { afterEach, describe, expect, it, vi } from 'vitest';
const { feishuPlugin } = require('../../src/channel/plugin.js');
const route = feishuPlugin.messaging.resolveOutboundSessionRoute;
const cfg = { session: { dmScope: 'per-channel-peer' }, channels: { feishu: {
  appId: 'fixture', appSecret: 'not-a-secret', domain: 'https://8.8.8.8',
} } };
const run = (assertDirectAdapterHandoff?: () => void) => route({
  cfg, agentId: 'main', target: 'chat:oc_fixture', assertDirectAdapterHandoff,
});
afterEach(() => vi.unstubAllGlobals());
describe('registered Feishu route discovery', () => {
  function provider(page: unknown, afterInfo?: () => void) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/internal')) { calls.push('auth'); return Response.json({ code: 0, tenant_access_token: 'local' }); }
      if (pathname.endsWith('/oc_fixture')) { calls.push('info'); afterInfo?.(); return Response.json({ code: 0, data: { chat_mode: 'p2p' } }); }
      if (!pathname.endsWith('/members')) throw new Error('unexpected path');
      calls.push(`members:${searchParams.get('member_id_type')}:${searchParams.get('page_size')}`);
      return Response.json({ code: 0, data: page });
    });
    return calls;
  }
  it('uses the single open ID for the session, never as the chat delivery target', async () => {
    const calls = provider({ items: [{ member_id: 'ou_fixture' }], has_more: false });
    expect(await run()).toMatchObject({ sessionKey: 'agent:main:feishu:direct:ou_fixture',
      peer: { kind: 'direct', id: 'ou_fixture' }, from: 'feishu:ou_fixture', to: 'oc_fixture', recipientSessionExact: true });
    expect(calls).toEqual(['auth', 'info', 'members:open_id:2']);
  });
  it('keeps group routing for an incomplete member page', async () => {
    provider({ items: [{ member_id: 'ou_fixture' }], has_more: true });
    expect(await run()).toMatchObject({ chatType: 'group', to: 'oc_fixture' });
  });
  it('does not read members after the sender retires', async () => {
    let retired = false;
    const reason = new Error('retired');
    const calls = provider({}, () => { retired = true; });
    await expect(run(() => { if (retired) throw reason; })).rejects.toBe(reason);
    expect(calls).toEqual(['auth', 'info']);
  });
});
