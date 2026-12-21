import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
await build({
  entryPoints: [require.resolve('web-push')],
  platform: 'node',
  bundle: true,
  minify: true,
  legalComments: 'linked',
  target: 'node24',
  outfile: 'build/server/push.cjs',
});
const push = require('../../build/server/push.cjs');
if (typeof push.sendNotification !== 'function' || !push.generateVAPIDKeys().publicKey)
  throw Error('Push adapter missing');
