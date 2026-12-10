import { expect, vi } from "vitest";

/** Replace only the HTTP transport; keep the plugin and SDK hostname policy active. */
export function mockFeishuTransport(expectedHost: string) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(new URL(String(input)).hostname).toBe(expectedHost);
    expect(init?.method).toBe("POST");
    return new Response("fixture response", { status: 400 });
  });
}
