const path = require("node:path");

// Emit in-process so Next can clean up its own development child on Windows.
// child.kill(SIGTERM) would forcibly stop the CLI before its handler could run.
let stopping = false;
function requestShutdown() {
  if (stopping) return;
  stopping = true;
  const dispatch = () => process.emit("SIGTERM");
  if (process.listenerCount("SIGTERM")) dispatch();
  else {
    const ready = event => {
      if (event !== "SIGTERM") return;
      process.off("newListener", ready);
      process.nextTick(dispatch);
    };
    process.on("newListener", ready);
  }
}
process.on("message", message => { if (message?.type === "studio:shutdown") requestShutdown(); });
process.on("disconnect", requestShutdown);
if (process.env.NEXT_MANUAL_SIG_HANDLE) {
  throw new Error("The managed studio launcher requires Next's signal handlers. Use a separately supervised web process for NEXT_MANUAL_SIG_HANDLE.");
}
const next = path.resolve("node_modules/next/dist/bin/next");
process.argv[1] = next;
require(next);
