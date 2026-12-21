import { build } from "esbuild";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
} from "node:fs";
import { dirname, resolve, join } from "node:path";

const output = resolve(process.argv[2] || "");
const root = resolve(import.meta.dirname, "..");
if (
  !process.argv[2] ||
  output.startsWith(root + "\\") ||
  output.startsWith(root + "/")
)
  throw Error("Use an external package directory");
mkdirSync(output, { recursive: true });
if (process.platform === "win32" && existsSync(join(root,"scripts/optional-transport/node_modules/werift"))) {
  await build({entryPoints:[join(root,"scripts/optional-transport/rtc-worker.ts")],
    bundle:true,platform:"node",target:"node24",minify:true,legalComments:"linked",
    outfile:join(output,"build/connector/rtc-worker.cjs")});
}
const result = await build({
  absWorkingDir: root,
  entryPoints: [
    ...[
      "index",
      "owner-bind",
      "owner-status",
      "owner-maintenance",
      "owner-update",
      "owner-cli",
    ].map((name) => `src/connector/${name}.ts`),
    "src/browser-control/mcp-server.ts",
  ],
  outbase: "src",
  outdir: join(output, "build"),
  bundle: true,
  splitting: true,
  chunkNames: "shared/[name]-[hash]",
  platform: "node",
  target: "node24",
  format: "esm",
  external: ["sharp", "@anthropic-ai/claude-agent-sdk"],
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  legalComments: "linked",
  metafile: true,
});
// sharp's native loader must remain on disk. Copy only its installed runtime
// dependency graph, rather than the web/relay dependency tree.
const copied = new Set();
function copyRuntime(source, target) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name.endsWith(".map") ||
      entry.name.endsWith(".d.ts")
    )
      continue;
    const from = join(source, entry.name),
      to = join(target, entry.name);
    if (entry.isDirectory()) copyRuntime(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
    else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
  }
}
function copyPackage(name, from) {
  const require = createRequire(join(from, "package.json"));
  let entry;
  try {
    entry = require.resolve(name);
  } catch {
    try {
      entry = require.resolve(name + "/package");
    } catch {
      entry = require.resolve(name + "/package.json");
    }
  }
  let directory = dirname(entry);
  for (;;) {
    try {
      if (
        JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
          .name === name
      )
        break;
    } catch {}
    const parent = dirname(directory);
    if (parent === directory)
      throw Error("Cannot locate native dependency " + name);
    directory = parent;
  }
  if (copied.has(name)) return;
  copied.add(name);
  copyRuntime(directory, join(output, "node_modules", name));
  const metadata = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  );
  for (const dependency of Object.keys(metadata.dependencies || {}))
    copyPackage(dependency, directory);
}
copyPackage("sharp", root);
copyPackage("@img/sharp-" + process.platform + "-" + process.arch, root);
if (process.platform !== "win32")
  copyPackage(
    "@img/sharp-libvips-" + process.platform + "-" + process.arch,
    root,
  );
// The user supplies the Claude binary. The JS SDK and its normal dependencies
// are shipped separately from the SDK's optional native CLI packages.
copyPackage("@anthropic-ai/claude-agent-sdk", root);
const claudePackage = "@anthropic-ai/claude-agent-sdk-" + process.platform + "-" + process.arch;
const bundledCli = join(root, "node_modules", claudePackage, process.platform === "win32" ? "claude.exe" : "claude");
const cliVersion = execFileSync(bundledCli, ["--version"], { encoding: "utf8", timeout: 15000, windowsHide: true })
  .match(/\bv?(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/i)?.[1];
if (!cliVersion) throw Error("Could not identify the native Claude CLI paired with the pinned SDK");
writeFileSync(join(output, "engine-versions.json"), JSON.stringify({ claude: cliVersion }));
const project = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
writeFileSync(
  join(output, "package.json"),
  JSON.stringify({
    name: project.name,
    version: project.version,
    type: "module",
    private: true,
  }),
);
writeFileSync(
  join(output, "bundle-notice.json"),
  JSON.stringify(
    {
      nativePackages: [...copied],
      sourceFiles: Object.keys(result.metafile.inputs).length,
    },
    null,
    2,
  ),
);
console.log(`Bundled Connector and ${copied.size} native runtime packages.`);
