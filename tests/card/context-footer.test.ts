import { expect, it } from 'vitest';
import { buildBoundedCompleteCard } from '../../src/card/builder';
import { FeishuConfigSchema } from '../../src/core/config-schema';
import { resolveFooterConfig } from '../../src/core/footer-config';

const metrics = { totalTokens: 50285, totalTokensFresh: true, contextTokens: 475000 };
function render(footer?: { runtimeIdentity?: boolean; context?: boolean }, usage = metrics) {
  const config = FeishuConfigSchema.parse({ footer });
  const { card } = buildBoundedCompleteCard({ text: 'OK', footer: resolveFooterConfig(config.footer),
    runtimeIdentity: { agentId: 'main', model: 'sample', provider: 'example' }, footerMetrics: usage });
  return card.elements.find(el => el.text_size === 'notation')?.content;
}

const identityLine = 'Agent: main | Model: sample | Provider: example';

it('shows identity and percentage together without any footer configuration', () => {
  expect(render()).toBe(`${identityLine} · 11%`);
});
it('allows either footer to be disabled independently', () => {
  expect(render({ runtimeIdentity: false })).toBe('11%');
  expect(render({ context: false })).toBe(identityLine);
  expect(render({ runtimeIdentity: false, context: false })).toBeUndefined();
});
it('omits stale or unusable measurements but keeps the identity', () => {
  expect(render(undefined, { ...metrics, totalTokensFresh: false })).toBe(identityLine);
  expect(render(undefined, { ...metrics, contextTokens: 0 })).toBe(identityLine);
});
