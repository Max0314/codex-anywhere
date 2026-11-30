import { chmodSync, lstatSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export function privateSocket(name: string) {
  const root =
    process.env.XDG_RUNTIME_DIR || join(homedir(), ".fribench-runtime");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  )
    throw Error("unsafe_runtime_directory");
  return join(root, "fribench-" + name + ".sock");
}
// Used by the singleton OS service before listening after an unclean exit.
export async function removeStaleSocket(path: string) {
  const previous = statSync(path, { throwIfNoEntry: false });
  if (!previous) return;
  if (!previous.isSocket() || previous.uid !== process.getuid?.())
    throw Error("unexpected_control_path");
  const live = await new Promise<boolean>((resolve, reject) => {
    const s = connect(path);
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT")
        resolve(false);
      else reject(error);
    });
  });
  if (live) throw Error("connector_already_running");
  const current = statSync(path, { throwIfNoEntry: false });
  if (current?.ino === previous.ino) unlinkSync(path);
}
export function restrictSocket(path: string) {
  chmodSync(path, 0o600);
}
