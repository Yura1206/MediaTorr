import type { ChildProcess } from 'node:child_process';

/** Send termination only to a child process owned by this application. */
export function stopManagedProcess(child: Pick<ChildProcess, 'kill' | 'killed' | 'exitCode'> | null | undefined): boolean {
  if (!child || child.killed || child.exitCode !== null) return false;
  try {
    return child.kill();
  } catch {
    return false;
  }
}
