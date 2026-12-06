const net = require("node:net");
const path = require("node:path");
const { createHash } = require("node:crypto");

/** OS-owned local guard: no stale lock files and no process termination. */
async function acquireStudioInstance(role, cwd = process.cwd()) {
  const root = path.resolve(cwd);
  const key = createHash("sha256").update(`${process.platform === "win32" ? root.toLowerCase() : root}:${role}`).digest("hex");
  const endpoint = process.platform === "win32"
    ? `\\\\.\\pipe\\omni-studio-${key}`
    : { host: "127.0.0.1", port: 41000 + parseInt(key.slice(0, 6), 16) % 10000, exclusive: true };
  const server = net.createServer(socket => socket.end());
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, resolve);
  }).catch(error => {
    throw new Error(error.code === "EADDRINUSE"
      ? `A studio ${role} instance already owns this checkout's local guard. Review existing terminals; stop an idle instance yourself before starting another.`
      : `Cannot acquire studio ${role} guard (${error.code || "unknown error"}). No application process was started.`);
  });
  return () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

module.exports = { acquireStudioInstance };
