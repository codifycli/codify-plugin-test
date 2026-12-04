import {
  ApplyRequestData,
  CommandRequestData,
  CommandRequestDataSchema,
  GetResourceInfoRequestData,
  GetResourceInfoResponseData,
  ImportRequestData,
  ImportResponseData,
  InitializeResponseData,
  IpcMessageV2,
  IpcMessageV2Schema,
  MessageCmd,
  PlanRequestData,
  PlanResponseData,
  ValidateRequestData,
  ValidateResponseData
} from '@codifycli/schemas';
import Ajv from 'ajv';
import { nanoid } from 'nanoid';
import { ChildProcess, fork } from 'node:child_process';
import path from 'node:path';

import { spawnSafe } from './spawn.js';
import { TerminalLines } from './terminal-lines.js';
import { TestUtils } from './test-utils.js';

const ajv = new Ajv.default({
  strict: true
});

const ipcMessageValidator = ajv.compile<IpcMessageV2>(IpcMessageV2Schema);

/** Plugin → CLI, no reply: `{ data }`, the plugin's stdout (plugin-core >= 2.3.0 sends it over IPC, in order with the other messages) */
export const OUTPUT_MESSAGE_CMD = 'output';
/** Plugin → CLI, no reply: `{ id, exitCode }` (plugin-core >= 2.2.0) */
export const COMMAND_FINISHED_MESSAGE_CMD = 'command_finished';
const commandRequestValidator = ajv.compile(CommandRequestDataSchema);

export class PluginProcess {
  childProcess: ChildProcess
  
  /**
   * PluginTester is a helper class to integration test plugins. It launches plugins via fork() just like CodifyCLI does.
   *
   * @param pluginPath A fully qualified path
   */
  constructor(pluginPath: string) {
    if (!path.isAbsolute(pluginPath)) {
      throw new Error('A fully qualified path must be supplied to PluginTester');
    }

    const debug = (process.env.DEBUG) ? ['--inspect-brk=9221'] : [];

    this.childProcess = fork(
      pluginPath,
      [],
      {
        // Use default true to test plugins in secure mode (un-able to request sudo directly)
        // detached: true,
        env: { ...process.env },
        execArgv: ['--import', 'tsx/esm', ...debug],
        stdio: 'pipe',
      },
    )

    this.childProcess.stderr?.pipe(process.stderr);
    // Command output (older plugins write it to stdout): printed as the lines a terminal would end up showing, so
    // spinners and progress bars don't flood the test logs with a line per redraw
    this.childProcess.stdout?.setEncoding('utf8');
    this.childProcess.stdout?.on('data', (data: string) => this.printOutput(data));
    this.childProcess.on('exit', () => this.printLastLine());

    this.handleIncomingRequests(this.childProcess);
  }

  async initialize(): Promise<InitializeResponseData> {
    return TestUtils.sendMessageAndAwaitResponse(this.childProcess, {
      cmd: 'initialize',
      data: { verbosityLevel: 3 },
      requestId: nanoid(6),
    });
  }

  async validate(data: ValidateRequestData): Promise<ValidateResponseData> {
    return TestUtils.sendMessageAndAwaitResponse(this.childProcess, {
      cmd: 'validate',
      data,
      requestId: nanoid(6),
    });
  }

  async plan(data: PlanRequestData): Promise<PlanResponseData> {
    return TestUtils.sendMessageAndAwaitResponse(this.childProcess, {
      cmd: 'plan',
      data,
      requestId: nanoid(6),
    });
  }

  async apply(data: ApplyRequestData): Promise<void> {
    return TestUtils.sendMessageAndAwaitResponse(this.childProcess, {
      cmd: 'apply',
      data,
      requestId: nanoid(6),
    });
  }

  async import(data: ImportRequestData): Promise<ImportResponseData> {
    return TestUtils.sendMessageAndAwaitResponse(this.childProcess, {
      cmd: 'import',
      data,
      requestId: nanoid(6),
    });
  }

  async getResourceInfo(data: GetResourceInfoRequestData): Promise<GetResourceInfoResponseData> {
    return TestUtils.sendMessageAndAwaitResponse(this.childProcess, {
      cmd: 'getResourceInfo',
      data,
      requestId: nanoid(6),
    });
  }

  private readonly output = new TerminalLines();

  private printOutput(data: string): void {
    const lines = this.output.push(data);
    if (lines.length > 0) {
      process.stdout.write(lines.map((line) => `${line}\n`).join(''));
    }
  }

  /** The last line of a command when it doesn't end with a newline (a prompt, a progress bar) */
  private printLastLine(): void {
    const line = this.output.flush();
    if (line) {
      process.stdout.write(`${line}\n`);
    }
  }

  kill() {
    this.childProcess.kill();
  }

  private handleIncomingRequests(cp: ChildProcess) {
    // Listen for incoming sudo incoming sudo requests
    cp.on('message', async (message) => {
      if (!ipcMessageValidator(message)) {
        throw new Error(`Invalid message from plugin. ${JSON.stringify(message, null, 2)}`);
      }

      // The plugin's command output (plugin-core >= 2.3.0). command_started is ignored
      if (message.cmd === OUTPUT_MESSAGE_CMD) {
        const { data } = message.data as { data?: unknown };
        if (typeof data === 'string') {
          this.printOutput(data);
        }

        return;
      }

      if (message.cmd === COMMAND_FINISHED_MESSAGE_CMD) {
        this.printLastLine();
        return;
      }

      if (message.cmd === MessageCmd.COMMAND_REQUEST) {
        const { data, requestId } = message;
        if (!commandRequestValidator(data)) {
          throw new Error(`Invalid sudo request from plugin. ${JSON.stringify(commandRequestValidator.errors, null, 2)}`);
        }

        const { command, options } = data as unknown as CommandRequestData;
        const result = await spawnSafe(command, options);

        cp.send(<IpcMessageV2>{
          cmd: MessageCmd.COMMAND_REQUEST + '_Response',
          data: result,
          requestId,
        })
      }

      if (message.cmd === MessageCmd.PRESS_KEY_TO_CONTINUE_REQUEST) {
        const { data, requestId } = message;
        if (!commandRequestValidator(data)) {
          throw new Error(`Invalid sudo request from plugin. ${JSON.stringify(commandRequestValidator.errors, null, 2)}`);
        }

        cp.send(<IpcMessageV2>{
          cmd: MessageCmd.PRESS_KEY_TO_CONTINUE_REQUEST + '_Response',
          data: {},
          requestId,
        })
      }

      if (message.cmd === MessageCmd.CODIFY_CREDENTIALS_REQUEST) {
        const { requestId } = message;

        const testJwt = process.env.VITE_CODIFY_TEST_JWT;
        if (!testJwt) {
          throw new Error('Unable to parse login credentials from VITE_CODIFY_TEST_JWT env var. Please set and try again');
        }

        cp.send(<IpcMessageV2>{
          cmd: MessageCmd.CODIFY_CREDENTIALS_REQUEST + '_Response',
          data: testJwt,
          requestId,
        })
      }
    })
  }
  
}
