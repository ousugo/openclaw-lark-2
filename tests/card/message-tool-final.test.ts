import { afterEach, expect, it, vi } from "vitest";

const { LarkClient } = require("../../src/core/lark-client.js");
const { createFeishuReplyDispatcher } = require("../../src/card/reply-dispatcher.js");
const { feishuMessageActions } = require("../../src/messaging/outbound/actions.js");
const sdkReply = require("openclaw/plugin-sdk/reply-runtime");

afterEach(() => vi.restoreAllMocks());

function setup(options: Record<string, unknown> = {}) {
  let deliver: (payload: object, info: object) => Promise<void>;
  const cfg = { channels: { feishu: { streaming: true, replyMode: "streaming", footer: { context: false, runtimeIdentity: true } } } };
  const sessionKey = "agent:test:feishu:direct:ou_peer";
  const result = (message_id: string) => ({ code: 0, data: { message_id, chat_id: "oc_chat" } });
  const send = vi.fn(async (req) => result(req.data.msg_type === "post" ? "om_post" : "om_card"));
  const update = vi.fn(async (_req): Promise<{ code?: number }> => ({ code: 0 }));
  const settings = vi.fn(async () => ({ code: 0 }));
  const sdk = { im: { file: { create: async () => ({ data: { file_key: "file_test" } }) }, message: { reply: send, create: send } }, cardkit: { v1: {
    card: { create: async () => ({ code: 0, data: { card_id: "card_test" } }), settings, update },
    cardElement: { content: async () => ({ code: 0 }) },
  } } };
  vi.spyOn(LarkClient, "fromCfg").mockReturnValue({ sdk });
  vi.spyOn(LarkClient, "runtime", "get").mockReturnValue({ channel: {
    text: { resolveTextChunkLimit: () => 4000, resolveChunkMode: () => "length", chunkTextWithMode: (s: string) => [s] },
    reply: { createReplyDispatcherWithTyping: (opts: { deliver: typeof deliver }) => {
      deliver = opts.deliver;
      return sdkReply.createReplyDispatcherWithTyping(opts);
    }, resolveHumanDelayConfig: () => ({ mode: "off" }) },
  } });
  const plan = createFeishuReplyDispatcher({ cfg, agentId: "test", accountId: "main", sessionKey,
    chatId: "oc_chat", senderOpenId: "ou_peer", replyToMessageId: "om_source", chatType: "p2p",
    skipTyping: true, toolUseDisplay: { showToolUse: false }, ...options });
  plan.replyOptions.onPreparedAgentRunStart?.({ runId: "test", transcriptStart: null });
  const action = (params = {}, ctx = {}) => feishuMessageActions.handleAction({ cfg, action: "send", channel: "feishu",
    accountId: "main", sessionKey, params: { to: "user:ou_peer", message: "Final answer", ...params },
    reply: { source: "implicit", replyToId: "om_source", mode: "first" }, ...ctx });
  return { plan, action, send, settings, update, deliver: deliver! };
}

it("returns the existing card only after the provider accepts the final answer and footer", async () => {
  const { plan, action, send, update, settings } = setup();
  plan.replyOptions.onModelSelected({ provider: "codex", model: "test-model" });
  await plan.replyOptions.onPartialReply({ text: "Working" });
  expect(send).toHaveBeenCalledTimes(1);
  let accept!: () => void;
  const gate = new Promise<void>((resolve) => { accept = resolve; });
  update.mockImplementationOnce(async () => { await gate; return { code: 0 }; });
  let settled = false;
  const pending = action({ replyTo: "om_source" }).finally(() => { settled = true; });
  try {
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(settled).toBe(false);
    expect(settings).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].path.card_id).toBe("card_test");
    const body = update.mock.calls[0][0].data.card.data;
    expect(body).toContain("Final answer");
    expect(body).toContain("test-model");
  } finally { accept(); }
  expect((await pending).details).toMatchObject({ ok: true, messageId: "om_card" });
  plan.markFullyComplete();
  plan.markDispatchIdle();
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(["timeout", "missing-code", "rejected"])("does not resend after an uncertain or rejected final update: %s", async (fault) => {
  const { action, send, update } = setup();
  if (fault === "timeout") update.mockRejectedValueOnce(new Error("update timeout"));
  else update.mockResolvedValueOnce(fault === "missing-code" ? {} : { code: 123 });
  await expect(action()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(1);
});

it.each(["timeout", "empty-id"])("does not create a replacement when the card IM receipt is uncertain: %s", async (fault) => {
  const { action, send, update } = setup();
  if (fault === "timeout") send.mockRejectedValueOnce(new Error("IM timeout"));
  else send.mockResolvedValueOnce({ code: 0, data: { chat_id: "oc_chat", message_id: "" } });
  await expect(action()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
});

it("keeps independent sends visible and allows just one parallel claim", async () => {
  const { action, send, update } = setup();
  const ordinary = [
    await action({ to: "oc_elsewhere" }, { reply: undefined }),
    await action({}, { sessionKey: "other" }), await action({}, { accountId: "other" }),
    await action({ final: false }), await action({ replyTo: "om_other" }),
    await action({}, { reply: { source: "explicit", replyToId: "om_source" } }),
    await action({ message: "/images/diagram.png" }),
  ];
  expect(ordinary.map((r) => r.details.messageId)).toEqual(Array(7).fill("om_post"));
  expect(send.mock.calls[0][0].data.receive_id).toBe("oc_elsewhere");
  expect(send.mock.calls[4][0].path.message_id).toBe("om_other");
  const replies = await Promise.all([action({ message: "First answer" }), action({ message: "Second answer" })]);
  expect(replies.map((r) => r.details.messageId)).toEqual(["om_card", "om_post"]);
  expect(update.mock.calls[0][0].data.card.data).toContain("First answer");
  const visible = [JSON.stringify(JSON.parse(update.mock.calls[0][0].data.card.data).body), ...send.mock.calls.map(([r]) => r.data.content)].join("\n");
  for (const answer of ["First answer", "Second answer"]) expect(visible.split(answer)).toHaveLength(2);
});

it("does not claim a top-level group post or a different thread", async () => {
  const { action, update } = setup({ chatType: "group", threadId: "thread_a", replyInThread: true });
  const tool = (thread: string) => ({ currentChannelId: "oc_chat", currentThreadTs: thread, currentMessageId: "om_source" });
  expect((await action({ to: "oc_chat" }, { reply: undefined })).details.messageId).toBe("om_post");
  expect((await action({ to: "oc_chat" }, { toolContext: tool("thread_b") })).details.messageId).toBe("om_post");
  expect((await action({ to: "oc_chat", threadId: "thread_a", replyTo: "om_source" }, { toolContext: tool("thread_a") })).details.receipt.parts[0]).toMatchObject({ kind: "card", threadId: "thread_a" });
  expect(update).toHaveBeenCalledTimes(1);
});

it("keeps an action after the terminal run on ordinary delivery", async () => {
  const { plan, action, update } = setup();
  plan.replyOptions.onAgentRunTerminalOutcome?.("completed");
  expect((await action()).details.messageId).toBe("om_post");
  expect(update).not.toHaveBeenCalled();
});

it("preserves an explicit top-level send even inside a thread", async () => {
  const { action, send, update } = setup({ chatType: "group", threadId: "thread_a", replyInThread: true });
  const ctx = { reply: undefined, toolContext: { currentChannelId: "oc_chat", currentThreadTs: "thread_a", currentMessageId: "om_source" } };
  for (const destination of [{ topLevel: true }, { threadId: null }]) {
    expect((await action({ to: "oc_chat", ...destination }, ctx)).details.messageId).toBe("om_post");
    expect(send.mock.calls.at(-1)?.[0].data.receive_id).toBe("oc_chat");
  }
  expect(update).not.toHaveBeenCalled();
});

it("passes native cards and media to their own transports without consuming the claim", async () => {
  const { action, send } = setup();
  const card = { schema: "2.0", body: { elements: [{ tag: "markdown", content: "native" }] } };
  await action({ card, message: "" });
  await action({ message: JSON.stringify(card) });
  const path = require("node:path");
  await action({ media: path.join(process.cwd(), "LICENSE"), message: "", fileName: "license.txt" }, { mediaLocalRoots: [process.cwd()] });
  expect(send.mock.calls.map(([r]) => r.data.msg_type)).toEqual(["interactive", "interactive", "file"]);
  expect((await action()).details.receipt.primaryPlatformMessageId).toBe("om_card");
});

it("does not change a retired turn's card while the final close is in flight", async () => {
  const { action, plan, settings, update, send } = setup();
  await plan.replyOptions.onPartialReply({ text: "Working" });
  const abort = new AbortController();
  settings.mockImplementationOnce(async () => { abort.abort(); return { code: 0 }; });
  const onDispatch = vi.fn();
  await expect(action({}, { abortSignal: abort.signal, onPlatformSendDispatch: onDispatch })).rejects.toThrow();
  expect(onDispatch).toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(["accepted", "unknown"])("only suppresses the original plain final after a %s claim", async state => {
  const { plan, action, send, update } = setup();
  if (state === "unknown") {
    update.mockRejectedValueOnce(new Error("unconfirmed"));
    await expect(action()).rejects.toThrow();
  } else await action();
  for (const payload of [
    { text: "Final answer" }, { text: "A separate final" },
    { text: "Final answer", isError: true },
    { channelData: { feishu: { nativeCard: { elements: [{ tag: "hr" }] } } } },
  ]) plan.dispatcher.sendFinalReply(payload);
  await plan.dispatcher.waitForIdle();
  expect(send.mock.calls.map(([r]) => r.data.msg_type)).toEqual(["interactive", "post", "post", "interactive"]);
  expect(send.mock.calls[1][0].data.content).toContain("A separate final");
  expect(send.mock.calls[2][0].data.content).toContain("Final answer");
  expect(update).toHaveBeenCalledTimes(1);
});

it("does not borrow a source chat's implicit reply ID for a different destination", async () => {
  const { action, send, update } = setup();
  const ctx = { toolContext: { currentChannelId: "oc_chat", currentMessagingTarget: "user:ou_peer", currentMessageId: "om_source", currentThreadTs: "thread_a" } };
  for (const params of [{}, { replyTo: "om_source" }]) {
    await action({ to: "oc_elsewhere", ...params }, ctx);
    expect(send.mock.calls.at(-1)?.[0].data.receive_id).toBe("oc_elsewhere");
  }
  await action({ to: "oc_elsewhere", replyTo: "om_other", threadId: "thread_b" }, ctx);
  expect(send.mock.calls.at(-1)?.[0].path.message_id).toBe("om_other");
  expect(update).not.toHaveBeenCalled();
});

it.each(["dispatch", "wait"])("retires the permission notice sender on %s failure", async failure => {
  setup();
  const { dispatchPermissionNotification } = require("../../src/messaging/inbound/dispatch-commands.js");
  const registry = require("../../src/card/active-message-tool-replies.js");
  const sessionKey = `permission:${failure}`;
  const cfg = { channels: { feishu: { streaming: true, replyMode: "streaming" } } };
  const dc = { ctx: { chatId: "oc_chat", chatType: "p2p", messageId: "om_notice" },
    route: { agentId: "test", accountId: "main", sessionKey }, account: { accountId: "main" },
    accountScopedCfg: cfg, globalConfig: cfg, log() {}, core: { channel: { reply: {
      formatAgentEnvelope: ({ body }) => body, finalizeInboundContext: sdkReply.finalizeInboundContext,
      withReplyDispatcher: async ({ dispatcher, run }: {
        dispatcher: { markComplete(): void; waitForIdle(): Promise<void> };
        run(): Promise<unknown>;
      }) => {
        try { return await run(); }
        finally { dispatcher.markComplete(); await dispatcher.waitForIdle(); }
      },
      dispatchReplyFromConfig: async ({ dispatcher, replyOptions }) => {
        replyOptions.onPreparedAgentRunStart?.({ runId: "test" });
        if (failure === "dispatch") throw Error("notice failed");
        dispatcher.waitForIdle = async () => { throw Error("notice failed"); };
      },
    } } } };
  await expect(dispatchPermissionNotification(dc, {})).rejects.toThrow("notice failed");
  expect(registry.lookup("main", sessionKey)).toBeUndefined();
});

it("leaves normal dispatcher completion on its original card", async () => {
  const { plan, send, update } = setup();
  await plan.replyOptions.onPartialReply({ text: "Working" });
  plan.dispatcher.sendFinalReply({ text: "Normal final" });
  await plan.dispatcher.waitForIdle();
  plan.markFullyComplete();
  plan.markDispatchIdle();
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][0].data.card.data).toContain("Normal final");
  expect(send).toHaveBeenCalledTimes(1);
});

it("indexed stream keeps earlier prose when a longer continuation arrives", async () => {
  const { plan, deliver, send, update } = setup();
  const opts = plan.replyOptions;
  opts.onAssistantMessageStart?.(0);
  await opts.onPartialReply({ text: "First sentence." });
  opts.onAssistantMessageStart?.(1);
  await opts.onPartialReply({ text: "Second sentence, still changing" });
  await deliver({ text: "Second sentence, now final." }, { kind: "final", assistantMessageIndex: 1 });
  plan.markFullyComplete();
  plan.markDispatchIdle();
  await vi.waitFor(() => expect(update).toHaveBeenCalled());
  const body = update.mock.calls.at(-1)![0].data.card.data;
  expect(body).toContain("First sentence.\\n\\nSecond sentence, now final.");
  expect(body).not.toContain("still changing");
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([
  { name: "retained final after a silent continuation", index: 1, next: "NO_REPLY", expected: "Intro.\n\nAnswer." },
  { name: "shorter revision and a later answer", index: 2, next: "Next", expected: "Intro.\n\nFixed.\n\nAnswer." },
  { name: "repeated preview of the same message", index: 0, next: "NO_REPLY", expected: "Answer." },
])("indexed stream: $name", async ({ index, next, expected }) => {
  const { plan, deliver, send, update } = setup();
  const opts = plan.replyOptions;
  opts.onAssistantMessageStart(0);
  await opts.onPartialReply({ text: "Intro." });
  opts.onAssistantMessageStart(1);
  await opts.onPartialReply({ text: "Long draft to replace" });
  opts.onAssistantMessageStart(1);
  await opts.onPartialReply({ text: "Fixed." });
  opts.onAssistantMessageStart(2);
  await opts.onPartialReply({ text: next });
  await deliver({ text: "Answer." }, { kind: "final", assistantMessageIndex: index });
  plan.markFullyComplete();
  plan.markDispatchIdle();
  await vi.waitFor(() => expect(update).toHaveBeenCalled());
  const body = JSON.parse(update.mock.calls.at(-1)![0].data.card.data).body;
  expect(body.elements[0].content).toBe(expected);
  expect(send).toHaveBeenCalledTimes(1);
});

it("indexed stream hides a silent continuation even without a final event", async () => {
  const { plan, update } = setup();
  plan.replyOptions.onAssistantMessageStart(0);
  await plan.replyOptions.onPartialReply({ text: "Visible." });
  plan.replyOptions.onAssistantMessageStart(1);
  for (const text of ["NO_", "NO_REPLY"]) await plan.replyOptions.onPartialReply({ text });
  plan.markFullyComplete();
  plan.markDispatchIdle();
  await vi.waitFor(() => expect(update).toHaveBeenCalled());
  expect(JSON.parse(update.mock.calls.at(-1)![0].data.card.data).body.elements[0].content).toBe("Visible.");
});
