// A plugin like plugin-core >= 2.3.0: stdout and command events go over IPC, before the response
process.on('message', (message) => {
  if (message.cmd !== 'initialize') return;

  process.send({ cmd: 'command_started', data: { id: '1', command: 'echo hi', acceptsInput: true, canStop: true }, requestId: '' });
  process.send({ cmd: 'output', data: { data: 'hello from the plugin 🍺\n' }, requestId: '' });
  process.send({ cmd: 'command_finished', data: { id: '1', exitCode: 0 }, requestId: '' });
  process.send({ cmd: 'initialize_Response', status: 'success', data: { resourceDefinitions: [] }, requestId: message.requestId });
});
