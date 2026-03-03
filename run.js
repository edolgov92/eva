const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const PROJECT_FILE = path.join(__dirname, '.current-project');

function getSavedProject() {
  try {
    return fs.readFileSync(PROJECT_FILE, 'utf-8').trim();
  } catch {
    return null;
  }
}

function saveProject(configPath) {
  const abs = path.resolve(configPath);
  fs.writeFileSync(PROJECT_FILE, abs + '\n');
  return abs;
}

const [command, ...args] = process.argv.slice(2);

if (!command) {
  console.log('Usage: node run.js <command> [args...]');
  console.log('Commands: start, detect, rename, transfer, project');
  process.exit(1);
}

if (command === 'project') {
  if (args.length === 0) {
    const saved = getSavedProject();
    if (saved) {
      console.log(`\x1b[32m[ACTIVE]\x1b[0m ${saved}`);
    } else {
      console.log('No active project. Usage: pnpm run project me/videos/my-video/config.json');
    }
    process.exit(0);
  }
  const abs = saveProject(args[0]);
  console.log(`\x1b[32m[SET]\x1b[0m ${abs}`);
  process.exit(0);
}

const hasConfigArg = args.length > 0 && !args[0].startsWith('-');

let resolvedArgs;
if (hasConfigArg) {
  resolvedArgs = args.map((arg, i) => {
    if (i === 0 && !path.isAbsolute(arg)) return path.resolve(arg);
    return arg;
  });
} else {
  const saved = getSavedProject();
  if (!saved) {
    console.error('\x1b[31m[ERROR]\x1b[0m No config path provided and no active project.');
    console.error('  Set one with: pnpm run project me/videos/my-video/config.json');
    process.exit(1);
  }
  resolvedArgs = [saved, ...args];
}

const cmd = `pnpm run ${command} ${resolvedArgs.map((a) => `"${a}"`).join(' ')}`;

try {
  execSync(cmd, { stdio: 'inherit', cwd: path.join(__dirname, 'video-maker') });
} catch {
  process.exit(1);
}
