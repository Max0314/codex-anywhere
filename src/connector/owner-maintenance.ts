import { ownerCommand } from "./owner-control.js";
const attempt = process.env.FRIBENCH_UPDATE_ATTEMPT;
const suffix = attempt ? " " + attempt : "";
void (async () => {
  await ownerCommand("prepare" + suffix);
  try {
    await ownerCommand("stop" + suffix);
  } catch (error) {
    // Automatic maintenance is released when its helper exits.
    if (!attempt) await ownerCommand("resume").catch(() => {});
    throw error;
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
