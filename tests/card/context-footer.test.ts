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

it('shows the current percentage without any footer configuration', () => {
  expect(render()).toBe('11%');
});
it('appends the percentage to the existing identity line', () => {
  expect(render({ runtimeIdentity: true })).toBe('Agent: main | Model: sample | Provider: example · 11%');
});
it('respects opt-out and omits stale or unusable measurements', () => {
  expect(render({ context: false })).toBeUndefined();
  expect(render(undefined, { ...metrics, totalTokensFresh: false })).toBeUndefined();
  expect(render(undefined, { ...metrics, contextTokens: 0 })).toBeUndefined();
});
