import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDefaultProviderRegistry } from '@actionbridge/providers';
import { PROVIDERS } from '../../apps/web/lib/provider-directory.js';

// The public site quotes these numbers, so they must match what the API can do.
describe('public provider directory', () => {
  const registry = createDefaultProviderRegistry();

  it('documents every registered action in the matching column', () => {
    const reference = readFileSync('docs/TOOLS_REFERENCE.md', 'utf8').split('## Selected scope')[0]!;
    for (const provider of PROVIDERS) {
      const row = reference.split('\n').find(line => line.startsWith('| ' + provider.name + ' |'));
      expect(row, provider.id).toBeDefined();
      const columns = row!.split('|');
      for (const [index, type] of ['read', 'write', 'destructive'].entries()) {
        const names = Array.from(columns[index + 2]!.matchAll(/\x60([^\x60]+)\x60/g), m => m[1]).sort();
        expect(names, provider.id + ' ' + type).toEqual(registry.listTools(provider.id)
          .filter(t => t.actionType === type).map(t => t.name).sort());
      }
    }
  });

  it('lists exactly the registered providers', () => {
    expect(PROVIDERS.map((p) => p.id).sort()).toEqual(registry.listProviders().map((p) => p.id).sort());
  });

  it.each(PROVIDERS)('$name advertises its real read and write action counts', (provider) => {
    const tools = registry.listTools(provider.id);
    expect(provider.read).toBe(tools.filter((tool) => tool.actionType === 'read').length);
    expect(provider.write).toBe(tools.filter((tool) => tool.actionType !== 'read').length);
  });
});
