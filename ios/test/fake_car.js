// A pretend ELM327 WiFi adapter for the simulator test: TCP 127.0.0.1:35000, answering with the
// same simulated car as the app's demo mode.
const net = require('net');
require('../../src/core.js');
require('../../src/demo.js');

const log = text => console.log(new Date().toISOString().slice(11, 23) + ' ' + text);   // to line up with the app's log

net.createServer(socket => {
  const car = globalThis.OBD.demoLink();
  car.onData(text => socket.writable && socket.write(text));
  log('caller');
  let buffer = '';
  socket.on('data', chunk => {
    buffer += chunk.toString('latin1');
    for (let at; (at = buffer.indexOf('\r')) >= 0;) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      log('< ' + line);
      if (line) car.write(line + '\r');
    }
  });
  socket.on('error', () => {});
  socket.on('close', () => log('hung up'));
}).listen(Number(process.argv[2]) || 35000, '127.0.0.1', () => log('pretend adapter is listening'));
