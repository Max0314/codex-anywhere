import { constants, copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const inventory = 'current-assets.json';
const fingerprint = /^[\w.-]+-[\w-]{8,}\.(?:m?js|css)(?:\.(?:br|gz))?$/;

// Stage only the public assets directory of the running release. Record this
// build before copying so repeated deployments never accumulate older bundles.
export function retainPreviousAssets(output: string, previous: string) {
  const current = readdirSync(output).filter(name => fingerprint.test(name));
  writeFileSync(join(output, inventory), JSON.stringify(current));
  if (!existsSync(previous)) return;
  const manifest = join(previous, inventory);
  const names = existsSync(manifest) ? new Set<string>(JSON.parse(readFileSync(manifest, 'utf8'))) : null;
  for (const file of readdirSync(previous, { withFileTypes: true })) {
    if (!file.isFile() || !fingerprint.test(file.name) || (names && !names.has(file.name))) continue;
    const target = join(output, file.name);
    if (!existsSync(target)) copyFileSync(join(previous, file.name), target, constants.COPYFILE_EXCL);
  }
}
