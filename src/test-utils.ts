import Ajv from 'ajv';
import { IpcMessageSchema, IpcMessageV2, MessageStatus, ResourceOs, SpawnStatus } from '@codifycli/schemas';
import { ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { PluginTester } from './plugin-tester.js';
import { testSpawn } from './spawn.js';

const ajv = new Ajv.default({
  strict: true
});
const ipcMessageValidator = ajv.compile(IpcMessageSchema);

export const TestUtils = {
  sendMessageAndAwaitResponse(process: ChildProcess, message: IpcMessageV2): Promise<any> {
    return new Promise((resolve, reject) => {
      process.on('message', (response: IpcMessageV2) => {
        if (!ipcMessageValidator(response)) {
          throw new Error(`Invalid message from plugin. ${JSON.stringify(message, null, 2)}`);
        }

        // Wait for the message response. Other messages such as sudoRequest may be sent before the response returns
        if (response.requestId === message.requestId) {
          if (response.status === MessageStatus.SUCCESS) {
            resolve(response.data)
          } else {
            const errData = response.data as { message?: string; errorType?: string; data?: unknown } | null;
            const message = errData?.message ?? String(response.data);
            const detail = errData?.data === null || errData?.data === undefined ? '' : `\nDetails: ${JSON.stringify(errData.data, null, 2)}`;
            reject(new Error(`[${errData?.errorType ?? 'error'}] ${message}${detail}`))
          }
        }
      });

      // Send message last to ensure listeners are all registered
      process.send(message);
    });
  },

  async ensureHomebrewInstalledOnMacOs(pluginPath: string) {
    const homebrewQuery = await testSpawn('which brew');
    if (homebrewQuery.status !== SpawnStatus.SUCCESS) {
      await PluginTester.install(pluginPath, [{ type: 'homebrew', os: [ResourceOs.MACOS] }])
    }
  },

  async ensureXcodeInstalledOnMacOs(pluginPath: string) {
    const xcodeQuery = await testSpawn('xcode-select -p');
    if (xcodeQuery.status !== SpawnStatus.SUCCESS) {
      await PluginTester.install(pluginPath, [{ type: 'xcode-tools', os: [ResourceOs.MACOS] }])
    }
  },


  getShell(): 'bash' | 'zsh' {
    const shell = process.env.SHELL || '';

    if (shell.includes('bash')) {
      return 'bash';
    }

    if (shell.includes('zsh')) {
      return 'zsh';
    }

    // Default to bash for tests
    return 'bash';
  },

  /**
   * Get the primary shell rc file path
   */
  getPrimaryShellRc(): string {
    const shell = TestUtils.getShell();
    const homeDir = os.homedir();

    if (shell === 'bash') {
      return path.join(homeDir, '.bashrc')
    }

    if (shell === 'zsh') {
      return path.join(homeDir, '.zshrc');
    }

    throw new Error('Unsupported shell')
  },

  /**
   * Get the source command for the shell rc file
   * Usage: execSync(TestUtils.getSourceCommand())
   */
  getSourceCommand(): string {
    return `source ${TestUtils.getPrimaryShellRc()}`;
  },

  /**
   * Get shell-specific command to run with sourced environment
   * Usage: execSync(TestUtils.getShellCommand('which brew'))
   */
  getShellCommand(command: string): string {
    return `${TestUtils.getSourceCommand()}; ${command}`;
  },

  /**
   * Get shell name for execSync shell option
   */
  getShellName(): string {
    return TestUtils.getShell();
  },

  /**
   * Get interactive shell command
   * Usage: execSync(TestUtils.getInteractiveCommand('my-alias'))
   */
  getInteractiveCommand(command: string): string {
    const shell = TestUtils.getShell();

    return shell === 'bash'
      ? `bash -i -c "${command}"`
      : `zsh -i -c "${command}"`;
  },

  /**
   * Get which command output format based on shell
   */
  getAliasWhichCommand(aliasName: string): string {
    const shell = TestUtils.getShell();

    // zsh outputs: "alias_name: aliased to command"
    // bash outputs: "alias alias_name='command'"
    return shell === 'bash'
      ? `${TestUtils.getShellCommand(`alias ${aliasName}`)}`
      : `${TestUtils.getShellCommand(`which ${aliasName}`)}`;
  },

  /**
   * Check if running on macOS
   */
  isMacOS(): boolean {
    return os.platform() === 'darwin';
  },

  /**
   * Check if running on Linux
   */
  isLinux(): boolean {
    return os.platform() === 'linux';
  },
};

/**
 * Errors from plugins: plugin-core >= 2.0 sends `{ errorType, message, data? }` (PluginErrorData), older plugins a
 * string. The structured data is kept on the error (`errorType`, `data`), ex: the plan of an apply validation error.
 */
function toError(data: unknown): Error {
  if (data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string') {
    const { data: errorData, errorType, message } = data as { data?: unknown; errorType?: string; message: string };
    return Object.assign(new Error(message), { data: errorData, errorType });
  }

  return new Error(String(data));
}
