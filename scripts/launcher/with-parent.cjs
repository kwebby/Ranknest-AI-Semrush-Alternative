// Loaded into the server the launcher starts. If the launcher goes away without stopping it (a closed terminal, a
// crash), the server stops too, instead of holding the port and the database with nobody left to stop it.
"use strict";
if (process.channel) {
  const stop = () => {
    // The server's own way to stop. If it has none yet, it's still starting and has nothing to finish.
    if (!process.emit("SIGTERM")) process.exit(0);
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("message", (message) => { if (message === "stop") stop(); });
  process.on("disconnect", stop);
  process.channel.unref();
}
