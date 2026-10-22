import { spawn } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const children = [
  spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1"], { stdio: "inherit" }),
  spawn(process.execPath, ["--import", "tsx", "scripts/restock-worker.ts"], { stdio: "inherit" }),
];
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  const deadline = setTimeout(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 35000);
  deadline.unref();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) {
  child.on("error", (error) => { console.error(error.message); process.exitCode = 1; stop(); });
  child.on("exit", (code) => {
    if (!stopping) process.exitCode = code || 1;
    stop();
  });
}
console.log(`Nextinstock runs at http://127.0.0.1:${process.env.PORT || 3000}/tool while this terminal stays open.`);
