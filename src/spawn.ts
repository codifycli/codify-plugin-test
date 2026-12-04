import { SpawnStatus } from '@codifycli/schemas';
import * as pty from 'node-pty';
import stripAnsi from 'strip-ansi';

import { Shell, ShellUtils } from './shell.js';
import { TerminalLines } from './terminal-lines.js';

export interface SpawnResult {
  status: SpawnStatus;
  exitCode: number;
  data: string;
}

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, unknown>,
  interactive?: boolean,
  requiresRoot?: boolean,
  // Plugins send it for commands that run sudo themselves (ex: the Homebrew installer). Tests run with passwordless
  // sudo, so the command runs as is
  requiresSudoAskpass?: boolean,
  stdin?: boolean,
  throws?: boolean,
  timeout?: number,
  // Forces the terminal width to 10_000 so output isn't wrapped. On by default: tests parse the output
  disableWrapping?: boolean,
}

export function testSpawn(cmd: string, options?: SpawnOptions): Promise<SpawnResult> {
  return spawnSafe(cmd, { interactive: true, ...options });
}

/**
 * Runs a command in a pty, like the CLI does for the commands plugins request (`src/utils/spawn.ts` in the CLI).
 * Output is printed as the lines a terminal would end up showing (no line per spinner frame), except with `stdin`:
 * then the command has the terminal and gets the output as is.
 */
export function spawnSafe(cmd: string, options?: SpawnOptions): Promise<SpawnResult> {
  if (cmd.toLowerCase().includes('sudo')) {
    throw new Error('Command must not include sudo')
  }

  console.log(`Running command: ${options?.requiresRoot ? 'sudo ' : ''}${cmd}` + (options?.cwd ? ` (${options?.cwd})` : ''))

  return new Promise((resolve, reject) => {
    const output: string[] = [];
    const historyIgnore = ShellUtils.getShell() === Shell.ZSH ? { HISTORY_IGNORE: '*' } : { HISTIGNORE: '*' };

    // If TERM_PROGRAM=Apple_Terminal is set then ANSI escape characters may be included
    // in the response.
    const env = {
      ...process.env, ...options?.env,
      TERM_PROGRAM: 'codify',
      COMMAND_MODE: 'unix2003',
      COLORTERM: 'truecolor',
      ...historyIgnore
    } as unknown as Record<string, string>;

    const disableWrapping = options?.disableWrapping ?? true;
    const columns = () => disableWrapping ? 10_000 : process.stdout.columns ?? 80;

    // zsh autocorrect prompts (e.g. "zsh: correct 'config' to '.config' [nyae]?") will hang
    // the pty waiting for interactive input. Can't be disabled via env var; must unset the options explicitly.
    const disableAutocorrect = ShellUtils.getShell() === Shell.ZSH ? 'unsetopt CORRECT CORRECT_ALL 2>/dev/null; ' : '';
    const command = options?.requiresRoot
      ? `sudo -E ${ShellUtils.getDefaultShell()} ${options?.interactive ? '-i' : ''} -c "${(disableAutocorrect + cmd).replaceAll('"', '\\"')}"`
      : `${disableAutocorrect}${cmd}`;
    const args = options?.interactive ? ['-i', '-c', command] : ['-c', command]

    // Run the command in a pty for interactivity
    const mPty = pty.spawn(ShellUtils.getDefaultShell(), args, {
      cwd: options?.cwd,
      cols: columns(),
      rows: process.stdout.rows ?? 24,
      env,
    });

    const lines = options?.stdin ? undefined : new TerminalLines();
    const print = (text: string[]) => {
      if (text.length > 0) {
        process.stdout.write(text.map((line) => `${line}\n`).join(''));
      }
    };

    mPty.onData((data) => {
      if (lines) {
        print(lines.push(data));
      } else {
        process.stdout.write(data);
      }

      output.push(data.toString());
    })

    const resizeListener = () => {
      mPty.resize(columns(), process.stdout.rows ?? 24);
    }

    const stdinListener = (data: Buffer | string) => {
      mPty.write(data.toString('binary'));
    }

    process.stdout.on('resize', resizeListener);
    if (options?.stdin) {
      process.stdin.on('data', stdinListener)
    }

    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    if (options?.timeout) {
      timer = setTimeout(() => {
        timedOut = true;
        mPty.kill();
      }, options.timeout);
    }

    mPty.onExit((exit) => {
      clearTimeout(timer);
      process.stdout.off('resize', resizeListener);
      if (options?.stdin) {
        process.stdin.off('data', stdinListener);
      }

      if (lines) {
        print([lines.flush()].filter(Boolean));
      }

      // node-pty reports exitCode 0 for a command killed by a signal: use the shell's 128 + n
      const exitCode = timedOut ? -1 : (exit.signal ? 128 + exit.signal : exit.exitCode);
      const raw = stripAnsi(output.join('')).replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim();

      if (options?.throws && exitCode !== 0) {
        reject(new Error(timedOut ? `Command timed out after ${options.timeout}ms: ${cmd}\n${raw}` : raw));
        return;
      }

      resolve({
        status: exitCode === 0 ? SpawnStatus.SUCCESS : SpawnStatus.ERROR,
        exitCode,
        data: raw,
      })
    })
  })
}
