// Build the native installer for whichever platform this is running on.
//
// Each installer is built on its own OS, on purpose. Cross-building a Windows
// installer from Linux is possible (makensis runs there), but then the icon,
// the version resource and the shortcut code would all have to be produced by a
// binary that cannot run on the build machine. Native builds keep every artifact
// made by the same toolchain that will execute it.
//
// Consumes the tree from `build-standalone.mjs` and writes to dist-installers/.
//
//   node scripts/build-installers.mjs                 # build the payload, then the installer
//   node scripts/build-installers.mjs --skip-payload  # reuse dist-standalone/
//
// Windows builds in two stages, so a release can sign the NSIS installer
// before it is sealed inside the setup card (and sign the card after):
//
//   --stage nsis    the NSIS installer, into dist-installers-work/
//   --stage setup   the installer card around it, into dist-installers/
//
// With no --stage, both run in turn.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAYLOAD = join(ROOT, 'dist-standalone');
const OUT = join(ROOT, 'dist-installers');
// Intermediate files that must not become release assets: release.yml copies
// everything under dist-installers/ into the release.
const WORK_DIR = join(ROOT, 'dist-installers-work');
const INSTALLERS = join(ROOT, 'packaging', 'installers');

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const option = (n) => {
  const i = args.indexOf(`--${n}`);
  return i === -1 ? undefined : args[i + 1];
};
const stage = option('stage') ?? 'all';
if (!['all', 'nsis', 'setup'].includes(stage)) throw new Error(`--stage is nsis or setup, not ${stage}`);

const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const run = (cmd, cmdArgs, opts = {}) => execFileSync(cmd, cmdArgs, { cwd: ROOT, stdio: 'inherit', ...opts });

/** npm's `arch` vocabulary, which is what the release assets are named with. */
const buildTarget = process.env.HYPERGATE_BUILD_TARGET;
const ARCH = buildTarget ? (buildTarget.includes('aarch64') ? 'arm64' : 'x64') : process.arch === 'arm64' ? 'arm64' : 'x64';

if (!flag('skip-payload') && stage !== 'setup') {
  run(process.execPath, [join(ROOT, 'scripts', 'build-standalone.mjs'), ...(flag('skip-build') ? ['--skip-build'] : [])]);
}

const exe = process.platform === 'win32' ? '.exe' : '';
for (const required of [`hypergate${exe}`, `hypergated${exe}`, join('web', 'index.html')]) {
  if (!existsSync(join(PAYLOAD, required))) {
    throw new Error(`dist-standalone/${required} is missing, so run \`npm run build:standalone\` first`);
  }
}
mkdirSync(OUT, { recursive: true });

/** The files hypergate.nsi installs, for the card's progress (what NSIS will write). */
function installedBytes() {
  const size = (p) => {
    const st = statSync(p);
    return st.isDirectory() ? readdirSync(p).reduce((n, name) => n + size(join(p, name)), 0) : st.size;
  };
  return ['hypergate.exe', 'hypergated.exe', 'LICENSE', 'README.md', 'web'].reduce((n, f) => n + size(join(PAYLOAD, f)), 0);
}

function cargo() {
  const candidates = ['cargo', join(homedir(), '.cargo', 'bin', 'cargo.exe')];
  const found = candidates.find((c) => {
    try {
      execFileSync(c, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });
  if (!found) throw new Error('cargo is not on PATH: the installer card (apps/setup) needs Rust.');
  return found;
}

/** The NSIS installer: the same wizard as ever, which the card runs silently. */
function nsis(nsisOut) {
  const makensis = ['makensis', 'makensis.exe'].find((c) => {
    try {
      execFileSync(c, ['/VERSION'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });
  if (!makensis) {
    throw new Error(
      'makensis is not on PATH. Install NSIS (winget install NSIS.NSIS, or choco install nsis) and try again.',
    );
  }

  // The installer's own icon comes from the binary we just built, so it can
  // never disagree with the tray icon or the shortcut icon.
  const icon = join(PAYLOAD, 'hypergate.ico');
  run(join(PAYLOAD, 'hypergate.exe'), ['icon', icon]);

  mkdirSync(WORK_DIR, { recursive: true });
  run(makensis, [
    '/V2',
    `/DVERSION=${version}`,
    `/DARCH=${ARCH}`,
    `/DPAYLOAD=${PAYLOAD}`,
    `/DICON=${icon}`,
    `/DPATHSCRIPT=${join(INSTALLERS, 'windows', 'path.ps1')}`,
    `/DSTOPSCRIPT=${join(INSTALLERS, 'windows', 'stop.ps1')}`,
    `/DOUTFILE=${nsisOut}`,
    join(INSTALLERS, 'windows', 'hypergate.nsi'),
  ]);
}

/**
 * The installer card (apps/setup, issue #164): a small Rust program with the
 * NSIS installer appended to it. It shows the card and runs NSIS with /S, so
 * the per-user install, upgrades and the uninstaller are NSIS's as before.
 */
function setupCard(nsisOut, output) {
  if (!existsSync(nsisOut)) throw new Error(`${nsisOut} is missing, so run --stage nsis first`);
  const manifest = join(ROOT, 'apps', 'setup', 'Cargo.toml');
  const targetDir = join(ROOT, 'apps', 'setup', 'target');
  const cargoArgs = ['build', '--release', '--locked', '--manifest-path', manifest, '--target-dir', targetDir];
  if (buildTarget) cargoArgs.push('--target', buildTarget);
  // The C runtime linked in, so the setup runs on a PC with no Visual C++
  // redistributable: it is the first thing anyone runs.
  const env = { ...process.env, RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} -C target-feature=+crt-static`.trim() };
  run(cargo(), cargoArgs, { env });
  const stub = join(targetDir, ...(buildTarget ? [buildTarget] : []), 'release', 'hypergate-setup.exe');
  rmSync(output, { force: true });
  run(stub, [
    'pack',
    '--stub', stub,
    '--installer', nsisOut,
    '--version', version,
    '--installed-bytes', String(installedBytes()),
    '--out', output,
  ]);
  // Prove the card finds what it carries, the way it will on a user's PC.
  const carried = JSON.parse(execFileSync(stub, ['inspect', output], { cwd: ROOT, encoding: 'utf8' }));
  if (carried.manifest.version !== version || carried.len !== statSync(nsisOut).size) {
    throw new Error(`${output} does not carry ${nsisOut}: ${JSON.stringify(carried)}`);
  }
}

function windows() {
  const output = join(OUT, `hypergate-${version}-windows-${ARCH}-setup.exe`);
  const nsisOut = join(WORK_DIR, `hypergate-${version}-windows-${ARCH}-nsis.exe`);
  if (stage !== 'setup') nsis(nsisOut);
  if (stage === 'nsis') return [nsisOut];
  setupCard(nsisOut, output);
  return [output];
}

function macos() {
  const output = join(OUT, `hypergate-${version}-macos-${ARCH}.dmg`);
  const icon = join(OUT, 'hypergate.icns');
  run(process.execPath, [join(ROOT, 'scripts', 'gen-icns.mjs'), icon]);
  run('bash', [join(INSTALLERS, 'macos', 'build-dmg.sh'), PAYLOAD, version, output, icon]);
  return [output];
}

function linux() {
  const debArch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const before = new Set(readdirSync(OUT));
  run('bash', [join(INSTALLERS, 'linux', 'build-linux.sh'), PAYLOAD, version, debArch, OUT]);
  return readdirSync(OUT)
    .filter((f) => !before.has(f))
    .map((f) => join(OUT, f));
}

const builders = { win32: windows, darwin: macos, linux };
const build = builders[process.platform];
if (!build) throw new Error(`no installer defined for ${process.platform}`);

const built = build();
console.log(`\nHypergate ${version} installers:`);
for (const file of built) {
  console.log(`  ${relative(ROOT, file)}  ${(statSync(file).size / 1024 / 1024).toFixed(1)}MB`);
}
