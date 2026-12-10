import { describe, expect, it } from 'vitest';
import { FeishuConfigSchema } from '../../src/core/config-schema';
import { resolveFooterConfig } from '../../src/core/footer-config';
import { buildBoundedCompleteCard } from '../../src/card/builder';

const identity = { agentId: 'assistant', model: 'test-model', provider: 'test-provider' };
function footerText(enabled: boolean | undefined, runtimeIdentity: typeof identity | { agentId: string }) {
  const config = FeishuConfigSchema.parse({ footer: { runtimeIdentity: enabled } });
  const { card } = buildBoundedCompleteCard({ text: 'OK', footer: resolveFooterConfig(config.footer), runtimeIdentity });
  return card.elements.find(el => el.text_size === 'notation')?.content;
}

describe('runtime identity on the final card', () => {
  it('renders the selected identity in the original order', () => {
    expect(footerText(true, identity)).toBe('Agent: assistant | Model: test-model | Provider: test-provider');
  });
  it('omits unavailable fields rather than guessing a model', () => {
    expect(footerText(true, { agentId: 'assistant' })).toBe('Agent: assistant');
  });
  it('is on by default and can be disabled explicitly', () => {
    expect(footerText(undefined, identity)).toBe('Agent: assistant | Model: test-model | Provider: test-provider');
    expect(footerText(false, identity)).toBeUndefined();
  });
});
