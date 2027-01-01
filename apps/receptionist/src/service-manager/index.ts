// The service manager: the one place in Cardea that writes service files and gives commands to the
// operating system's service manager. Every other file imports from here and keeps its own logic.
//
// What this is for. Cardea answers calls, so it has to be running after the computer restarts. On Linux it
// does that as a service of the signed-in user; it can also check for updates once an hour, when the
// operator has switched that on.
//
// What is written, and where. Only below the user's own config folder ($XDG_CONFIG_HOME, else
// $HOME/.config). Nothing here needs root, nothing is installed for another user, and no file holds a
// secret: a unit file carries paths and listener settings only.
//
//   systemd/user/cardea.service             `cardea start` under Node        cardea where service install
//   containers/systemd/cardea.container     the same in a Podman container   cardea where service install --kind podman
//   systemd/user/cardea-update.service      the update check                 cardea update mode notify (or auto)
//   systemd/user/cardea-update.timer        runs it once an hour             the same command; off by default
//   systemd/user/one-cardea.service         one page for all companies       cardea door start
//
//   A second Cardea home on the same machine gets the same files under names of its own, cardea-<tag>.
//   On macOS this module writes nothing. The start-at-login agent there is written by scripts/install;
//   mac-agent.ts only asks it to start the new program after an update.
//
// What is run. The user's own service manager (reload, enable, start, stop, restart, and questions about
// state), a read of whether the user's services start at boot without a login, and one short-lived helper
// unit that starts Cardea again after a move. On macOS, two commands to the start-at-login agent.
//
// How to undo it. Each file has the command that removes it:
//   cardea where service remove     stops the service and deletes its file
//   cardea update mode off          stops the timer and deletes both update files
//   cardea door stop                stops the shared page and keeps it stopped
//   cardea door stop --for-good     also deletes its file
//
// The files:
//   units.ts      the text of every unit file, and the readers of that text
//   commands.ts   every command, as a named builder that returns an argument list
//   mac-agent.ts  the macOS start-at-login agent: its label, its file, the two commands
export * from './commands.js';
export * from './mac-agent.js';
export * from './units.js';
