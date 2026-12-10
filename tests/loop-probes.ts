// Scripts for `node -e`, which the harness runs with spawnSync to wait on a spec's loop without awaiting.
// Exits once nothing listens on the host and port it is given, so a killed loop has let go of its port.
export const portFree = `
const net = require('node:net');
const [host, port] = process.argv.slice(1);
const end = Date.now() + 15000;
const probe = () => {
  const socket = net.connect(Number(port), host);
  socket.once('connect', () => { socket.destroy(); Date.now() < end ? setTimeout(probe, 20) : process.exit(1); });
  socket.once('error', () => process.exit(0));
};
probe();
`;

// Exits 0 once the loop on the socket it is given answers a read within the time given. A loop still on its first
// read holds every read until that read ends, and this process blocks the proxy it reads through.
export const answersNow = `
const http = require('node:http');
const [socketPath, ms] = process.argv.slice(1);
const req = http.get({ socketPath, path: '/status' }, res => { res.resume(); res.on('end', () => process.exit(0)); });
req.setTimeout(Number(ms), () => process.exit(1));
req.on('error', () => process.exit(1));
`;
