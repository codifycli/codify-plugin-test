import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PluginProcess } from '../src/plugin-process.js';

describe('Plugin output', () => {
  let plugin: PluginProcess | undefined;

  afterEach(() => {
    plugin?.kill();
    vi.restoreAllMocks();
  });

  it('Prints plugin output as a terminal would end up showing it, without a line per spinner frame', async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
      written.push(String(chunk));
      return true;
    });
    plugin = new PluginProcess(path.join(__dirname, './output-plugin.mjs'));

    await expect(plugin.initialize()).resolves.toEqual({ resourceDefinitions: [] });
    // The stdout pipe and IPC are separate streams: give the pipe a moment
    await new Promise((resolve) => setTimeout(resolve, 200));

    const lines = written.join('').split('\n').filter(Boolean);
    expect(lines).toEqual(expect.arrayContaining([
      'hello from the plugin 🍺',
      'added 12 packages in 2s',
      'Downloading [####################] 100%',
      'Setting up curl (8.5.0) ...',
    ]));
    expect(lines).toHaveLength(4);
    expect(written.join('')).not.toMatch(/[⠀-⣿\r\u001B]/);
  });
});
