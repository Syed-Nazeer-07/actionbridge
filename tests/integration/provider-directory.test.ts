import { describe, expect, it } from 'vitest';
import { createDefaultProviderRegistry } from '@actionbridge/providers';
import { PROVIDERS } from '../../apps/web/lib/provider-directory.js';

// The public site quotes these numbers, so they must match what the API can do.
describe('public provider directory', () => {
  const registry = createDefaultProviderRegistry();

  it('lists exactly the registered providers', () => {
    expect(PROVIDERS.map((p) => p.id).sort()).toEqual(registry.listProviders().map((p) => p.id).sort());
  });

  it.each(PROVIDERS)('$name advertises its real read and write action counts', (provider) => {
    const tools = registry.listTools(provider.id);
    expect(provider.read).toBe(tools.filter((tool) => tool.actionType === 'read').length);
    expect(provider.write).toBe(tools.filter((tool) => tool.actionType !== 'read').length);
  });
});
