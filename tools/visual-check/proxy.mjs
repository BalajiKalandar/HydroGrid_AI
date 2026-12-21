import net from 'node:net';

/**
 * Forward 127.0.0.1:<port> inside this container to <host>:<port> (the app's published host ports),
 * so the browser loads http://localhost:5173 exactly like a user: same Host header (Vite host check),
 * same CORS origin and same API URL baked into the web app.
 */
export function startProxy(ports, host) {
  return Promise.all(ports.map(port => new Promise((resolve, reject) => {
    const server = net.createServer(client => {
      const upstream = net.connect(port, host);
      const close = () => { client.destroy(); upstream.destroy(); };
      client.on('error', close);
      upstream.on('error', close);
      client.pipe(upstream).pipe(client);
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  })));
}
