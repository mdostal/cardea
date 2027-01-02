// Builds the `cardea` program: `version`, which wraps no operation, and every command module in
// cli/commands/. cli/main.ts runs it on the process; tests build it with their own runtime.
import { Command } from 'commander';
import { version } from '../core/version.js';
import { bindCliRuntime, type CliRuntime } from '../operations/commander.js';
import { registerCommands as registerA2a } from './commands/a2a.js';
import { registerCommands as registerAdapters } from './commands/adapters.js';
import { registerCommands as registerApprovals } from './commands/approvals.js';
import { registerCommands as registerAssistants } from './commands/assistants.js';
import { registerCommands as registerBooking } from './commands/booking.js';
import { registerCommands as registerBrief } from './commands/brief.js';
import { registerCommands as registerCalls } from './commands/calls.js';
import { registerCommands as registerChannels } from './commands/channels.js';
import { registerCommands as registerCharacter } from './commands/character.js';
import { registerCommands as registerCheck } from './commands/check.js';
import { registerCommands as registerContacts } from './commands/contacts.js';
import { registerCommands as registerConversations } from './commands/conversations.js';
import { registerCommands as registerDataHandling } from './commands/data-handling.js';
import { registerCommands as registerDemo } from './commands/demo.js';
import { registerCommands as registerDesk } from './commands/desk.js';
import { registerCommands as registerDevPhone } from './commands/dev-phone.js';
import { registerCommands as registerDispatch } from './commands/dispatch.js';
import { registerCommands as registerDrive } from './commands/drive.js';
import { registerCommands as registerDoctor } from './commands/doctor.js';
import { registerCommands as registerDoor } from './commands/door.js';
import { registerCommands as registerHandover } from './commands/handover.js';
import { registerCommands as registerInit } from './commands/init.js';
import { registerCommands as registerIntake } from './commands/intake.js';
import { registerCommands as registerKnowledge } from './commands/knowledge.js';
import { registerCommands as registerMcp } from './commands/mcp.js';
import { registerCommands as registerMeetings } from './commands/meetings.js';
import { registerCommands as registerMemoryServer } from './commands/memory-server.js';
import { registerCommands as registerMessages } from './commands/messages.js';
import { registerCommands as registerNumbers } from './commands/numbers.js';
import { registerCommands as registerOperatorAddress } from './commands/operator-address.js';
import { registerCommands as registerOperatorCall } from './commands/operator-call.js';
import { registerCommands as registerOutgoing } from './commands/outgoing.js';
import { registerCommands as registerPhoneAgent } from './commands/phone-agent.js';
import { registerCommands as registerPolicy } from './commands/policy.js';
import { registerCommands as registerPublicAddress } from './commands/public-address.js';
import { registerCommands as registerQuarantine } from './commands/quarantine.js';
import { registerCommands as registerReceptionist } from './commands/receptionist.js';
import { registerCommands as registerReplies } from './commands/replies.js';
import { registerCommands as registerRoomSound } from './commands/room-sound.js';
import { registerCommands as registerScreen } from './commands/screen.js';
import { registerCommands as registerSettings } from './commands/settings.js';
import { registerCommands as registerShare } from './commands/share.js';
import { registerCommands as registerStart } from './commands/start.js';
import { registerCommands as registerStatus } from './commands/status.js';
import { registerCommands as registerStop } from './commands/stop.js';
import { registerCommands as registerStorage } from './commands/storage.js';
import { registerCommands as registerTalk } from './commands/talk.js';
import { registerCommands as registerToken } from './commands/token.js';
import { registerCommands as registerTry } from './commands/try.js';
import { registerCommands as registerUi } from './commands/ui.js';
import { registerCommands as registerUpdate } from './commands/update.js';
import { registerCommands as registerUsage } from './commands/usage.js';
import { registerCommands as registerValue } from './commands/value.js';
import { registerCommands as registerWhere } from './commands/where.js';
import { registerCommands as registerWizard } from './commands/wizard.js';

export function createProgram(runtime: CliRuntime): Command {
  const program = new Command('cardea')
    .description('Cardea, the AI receptionist.')
    .version(version, '-V, --version', 'Print the Cardea version.')
    // An option belongs to the command it is typed after: without this, `setup browser --home X` gave X to
    // `setup`, and the default home was used (PANT-3393). Inherited by every command made below.
    .enablePositionalOptions()
    .configureOutput({
      writeOut: (text) => runtime.stdout(text),
      writeErr: (text) => runtime.stderr(text),
    });
  bindCliRuntime(program, runtime);

  program
    .command('version')
    .description('Print the Cardea version.')
    .action(() => {
      runtime.stdout(`${version}\n`);
    });

  registerInit(program);
  registerReceptionist(program);
  registerAdapters(program);
  registerApprovals(program);
  registerSettings(program);
  registerChannels(program);
  registerOutgoing(program);
  registerReplies(program);
  registerQuarantine(program);
  registerValue(program);
  registerShare(program);
  registerDrive(program);
  registerDispatch(program);
  registerStart(program);
  registerStop(program);
  registerMcp(program);
  registerMemoryServer(program);
  registerStatus(program);
  registerStorage(program);
  registerDoctor(program);
  registerToken(program);
  registerMessages(program);
  registerKnowledge(program);
  registerContacts(program);
  registerConversations(program);
  registerCalls(program);
  registerIntake(program);
  registerMeetings(program);
  registerScreen(program);
  registerUsage(program);
  registerDataHandling(program);
  registerTalk(program);
  registerTry(program);
  registerUi(program);
  registerDemo(program);
  registerDoor(program);
  registerA2a(program);
  registerPhoneAgent(program);
  registerOperatorCall(program);
  registerWizard(program);
  registerNumbers(program);
  registerDevPhone(program);
  registerBooking(program);
  registerCharacter(program);
  registerRoomSound(program);
  registerPolicy(program);
  registerHandover(program);
  registerWhere(program);
  registerUpdate(program);
  registerOperatorAddress(program);
  registerPublicAddress(program);
  registerDesk(program);
  registerBrief(program);
  registerAssistants(program);
  registerCheck(program);
  return program;
}
