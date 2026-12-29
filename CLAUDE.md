# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is `@codifycli/plugin-test`, a testing framework for Codify plugins. It provides utilities to test plugin lifecycle operations (initialize, validate, plan, apply, import, destroy) by spawning plugin processes and communicating via IPC messages.

## Build and Test Commands

```bash
# Run tests
npm test

# Build the project
npm run prepublishOnly

# Start the project (for testing)
npm start
```

### Running Single Tests

Tests use Vitest. To run a specific test file:
```bash
npx vitest src/test-utils.test.ts
```

To run tests matching a pattern:
```bash
npx vitest --grep "pattern"
```

## Releasing

Bump `version` in `package.json` and `package-lock.json` in the pull request. Merging to main publishes a
version that isn't on npm yet (`.github/workflows/publish.yaml`, tests first) and tags the commit `v<version>`; without a
bump nothing is published. Betas: run "Publish to npm" by hand on the branch.

## Architecture

### Core Components

**PluginTester** (`src/plugin-tester.ts`)
- Main API for testing plugins end-to-end
- `fullTest()`: Executes complete plugin lifecycle (validate → plan → apply → import → modify → destroy)
- `install()`: Tests only installation flow (validate → plan → apply)
- `uninstall()`: Tests destroy operations
- Automatically filters configs (and `prerequisites`, `testModify.modifiedConfigs`) by `os` and `distro`, like the CLI
- Uninstall runs even when a phase fails (the test's error is kept; `validateDestroy` only runs for passing tests)
- Handles multiple configs by adding unique names (to copies: the caller's configs aren't changed)
- Validates the `registry.exampleConfigs` of the tested types (needs plugins built with plugin-core >= 3.0, `@codifycli/schemas` 2.0); example resources of other plugins are skipped

**PluginProcess** (`src/plugin-process.ts`)
- Manages individual plugin process lifecycle
- Spawns plugin using `fork()` with tsx loader (`--import tsx/esm`)
- Handles bidirectional IPC communication
- Responds to plugin requests: `COMMAND_REQUEST`, `PRESS_KEY_TO_CONTINUE_REQUEST`, `CODIFY_CREDENTIALS_REQUEST`
- Methods mirror plugin API: `initialize()`, `validate()`, `plan()`, `apply()`, `import()`
- Debug mode: Set `DEBUG` env var to enable `--inspect-brk=9221`

**Spawn Utilities** (`src/spawn.ts`)
- `testSpawn()`: Execute commands interactively in PTY (for testing)
- `spawnSafe()`: Low-level command execution with security checks, kept close to the CLI's `src/utils/spawn.ts`
- Blocks direct `sudo` usage (must use `requiresRoot` option, which runs the whole command in `sudo -E <shell> -c`). Tests run with passwordless sudo, so `requiresSudoAskpass` needs nothing
- Strips ANSI codes from output; doesn't wrap (10,000 columns) unless `disableWrapping: false`
- Disables zsh autocorrect prompts, follows terminal resizes, `timeout` (exit code -1), killed by a signal = 128 + n
- Supports stdin passthrough, custom env vars, cwd

**TestUtils** (`src/test-utils.ts`)
- `sendMessageAndAwaitResponse()`: Helper for IPC request/response pattern
- Shell utilities: Detects bash/zsh, provides shell rc paths and source commands
- Platform helpers: `isMacOS()`, `isLinux()`
- Prerequisite installers: `ensureHomebrewInstalledOnMacOs()`, `ensureXcodeInstalledOnMacOs()`

### IPC Communication Flow

1. Test creates `PluginProcess` which forks plugin with IPC enabled
2. Test sends IPC messages (e.g., `{cmd: 'plan', data: {...}, requestId: '...'}`
3. Plugin processes request and may send request messages back (e.g., `COMMAND_REQUEST`)
4. `PluginProcess` intercepts requests, executes via `spawnSafe()`, sends response
5. Plugin completes and sends final response matching original `requestId`
6. Plugins on plugin-core >= 2.3.0 send their stdout as `output { data }` messages (in order with the other messages); older plugins write to the stdout pipe. `PluginProcess` prints both through `TerminalLines` (`src/terminal-lines.ts`, a copy of the CLI's): the lines a terminal would end up showing, so spinners and progress bars (brew, apt, npm, curl) print one line instead of one per redraw. The last line of a command without a newline is printed on `command_finished` (or when the plugin exits). `command_started` is ignored
7. Errors (plugin-core >= 2.0 sends `{ errorType, message, data }`) reject with an `Error` whose message is `[errorType] message` plus the data under `Details:`, with `errorType` and `data` on it. Older plugins send a string, used as the message as is
8. `spawnSafe()` (commands run for plugins and `testSpawn`) prints its output through `TerminalLines` too, except with `stdin: true`

### Plugin Testing Pattern

Typical test structure:
```typescript
// Filter configs by OS automatically
const configs: ResourceConfig[] = [
  { type: 'my-resource', param: 'value', os: [ResourceOs.MACOS] }
];

await PluginTester.fullTest('/path/to/plugin', configs, {
  validatePlan: (plans) => {
    // Custom assertions on plan results
  },
  validateApply: (plans) => {
    // Custom assertions after apply
  },
  testModify: {
    modifiedConfigs: [/* updated configs */],
    validateModify: (plans) => {
      // Verify modify operation
    }
  }
});
```

### OS and Distro Filtering

Tests automatically filter configs by OS and Linux distribution (`appliesToCurrentPlatform()` in `src/utils.ts`):
- Configs with `os: [ResourceOs.MACOS]` only run on macOS
- Configs with `os: [ResourceOs.LINUX]` only run on Linux
- Configs with `distro: [...]` only run on those distributions (`debian-based` / `rpm-based` match their families). Ignored on macOS and when the distribution is unknown
- No `os` / `distro` field means runs on all platforms

## Key Technical Details

- **Module System**: ESM with NodeNext module resolution
- **TypeScript**: Strict mode with decorators support
- **Output**: Compiled to `dist/` directory
- **Node Version**: Requires Node 18+ (configured via `codify.json` for NVM)
- **IPC Validation**: All messages validated against the IPC message V2 schema from `@codifycli/schemas` using AJV
- **Security**: Plugins spawned without direct sudo access; must request via `COMMAND_REQUEST`
- **PTY Support**: Uses `node-pty` for interactive command execution
- **Shell History**: Commands run with `HISTORY_IGNORE` (bash) or `HISTIGNORE` (zsh) set

## Dependencies

Runtime dependencies (`@codifycli/schemas`, validation libraries, PTY) vs dev dependencies (`@codifycli/plugin-core` for development).

## Environment Variables

- `DEBUG`: Enable plugin debug mode with breakpoint
- `VITE_CODIFY_TEST_JWT`: Required for tests that need Codify credentials