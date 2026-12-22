// script(1) runs a shell command under a real PTY. util-linux takes the command with -c.
// BSD script on macOS takes it after the log file and refuses Node's socket stdin, so a
// cat pipe feeds it, and the cat is stopped once script exits to pass its status through.
export function ptyCommand(command: string): [string, string[]] {
  if (process.platform !== 'darwin') return ['script', ['-qec', command, '/dev/null']];
  const run = 'cat | (script -q /dev/null sh -c "$1"; status=$?; pkill -P $$ -x cat; exit $status)';
  return ['sh', ['-c', run, 'sh', command]];
}
