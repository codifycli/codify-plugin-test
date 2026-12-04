import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PluginProcess } from '../src/plugin-process.js';

describe('Plugin output', () => {
  let plugin: PluginProcess | undefined;

  afterEach(() => {
    plugin?.kill();
    vi.restoreAllMocks();
  });

  it('Prints the output messages of plugins and ignores command events', async () => {
    const write = vi.spyOn(process.stdout, 'write');
    plugin = new PluginProcess(path.join(__dirname, './output-plugin.mjs'));

    await expect(plugin.initialize()).resolves.toEqual({ resourceDefinitions: [] });
    expect(write).toHaveBeenCalledWith('hello from the plugin 🍺\n');
  });
});
