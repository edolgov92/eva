import type { FfmpegCommand } from '../services/ffmpeg.service';

const activeCommands = new Set<FfmpegCommand>();

export function trackFfmpegCommand(command: FfmpegCommand): void {
  activeCommands.add(command);
  const cleanup = () => activeCommands.delete(command);
  command.on('end', cleanup);
  command.on('error', cleanup);
}

export function killAllFfmpeg(): void {
  for (const cmd of activeCommands) {
    try {
      cmd.kill('SIGKILL');
    } catch {
      // already dead
    }
  }
  activeCommands.clear();
}

let registered = false;

export function registerCleanupHandlers(): void {
  if (registered) return;
  registered = true;

  const handler = () => {
    killAllFfmpeg();
    process.exit(1);
  };

  process.on('SIGINT', handler);
  process.on('SIGTERM', handler);
}
