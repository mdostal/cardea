// Arguments for script(1) to run a shell command under a real PTY. util-linux takes
// the command with -c; BSD script on macOS takes the command after the log file.
export function scriptArgs(command: string): string[] {
  return process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', command] : ['-qec', command, '/dev/null'];
}
