// A plugin like plugin-core >= 2.3.0: stdout and command events go over IPC, before the response.
// Older plugins write to the stdout pipe: both are noisy (spinners, progress bars)
process.on('message', (message) => {
  if (message.cmd !== 'initialize') return;

  const output = (data) => process.send({ cmd: 'output', data: { data }, requestId: '' });
  process.send({ cmd: 'command_started', data: { id: '1', command: 'npm install', acceptsInput: true, canStop: true }, requestId: '' });
  output('hello from the plugin 🍺\n');
  for (let i = 0; i < 500; i++) output(`\u001B[1G${'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[i % 10]}\u001B[0K`);
  output('\u001B[1G\u001B[0Kadded 12 packages in 2s\n');
  for (let i = 0; i <= 100; i++) output(`\rDownloading [${'#'.repeat(i / 5).padEnd(20)}] ${i}%`);
  process.send({ cmd: 'command_finished', data: { id: '1', exitCode: 0 }, requestId: '' });

  // An older plugin: through the stdout pipe
  for (let i = 0; i <= 100; i += 2) process.stdout.write(`\rProgress: [${String(i).padStart(3)}%]`);
  process.stdout.write('\r\u001B[KSetting up curl (8.5.0) ...\n', () => {
    process.send({ cmd: 'initialize_Response', status: 'success', data: { resourceDefinitions: [] }, requestId: message.requestId });
  });
});
