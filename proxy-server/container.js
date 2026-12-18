import { chownSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { runtime } from "./server.js";

runtime(process.env);
if (process.env.DATA_DIR !== "/data") throw Error("Mount storage at /data");
mkdirSync("/data", { recursive: true, mode: 0o700 });
if (process.getuid() === 0) {
  chownSync("/data", 1000, 1000);
  process.setgroups([]);
  process.setgid(1000);
  process.setuid(1000);
}
const child = spawn(process.execPath, ["proxy-server/server.js"], { stdio: "inherit" });
process.once("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 1));
