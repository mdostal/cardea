// What a meeting seat costs in memory, and whether one more fits (PANT-2888). A meeting joined in a browser
// runs its own Chrome with the character on a 1280x720 camera; one that runs out of memory slows every
// call and meeting on the machine, so a join that would not fit is refused with a message instead.
// The budgets are measured with scripts/measure-seat.mjs of the cardea-ops repository; docs/install-server.md has the numbers.
import { totalmem } from 'node:os';
import { INSTALL_MEETING_SEAT_MB } from '../settings/install.js';

const MB = 1024 * 1024;

/** The budgets of one install, in MB; `seatMb` comes from the install setting `meeting_seat_mb`. */
export interface SeatBudget {
  /** One meeting joined in a browser: Chrome with the camera. */
  seatMb: number;
  /** The service with nothing joined: the process `cardea start` runs. */
  idleMb: number;
  /** Kept free for the system and for phone calls, which run inside the service. */
  reserveMb: number;
}

/** The measured budget, rounded up (docs/install-server.md). */
export const SEAT_BUDGET: SeatBudget = { seatMb: INSTALL_MEETING_SEAT_MB.default, idleMb: 350, reserveMb: 512 };

/** The memory of the machine, or of the container the service runs in. */
export interface MemoryReading {
  totalBytes: number;
  /** What can still be used without swapping: MemAvailable on Linux, within a cgroup limit. */
  availableBytes: number;
}

export type MemoryProbe = () => MemoryReading;

/** Reads this machine; a container's limit is the total when it has one below the machine's. */
export const hostMemory: MemoryProbe = () => {
  const machine = totalmem();
  const limit = process.constrainedMemory();
  return {
    totalBytes: limit > 0 && limit < machine ? limit : machine,
    availableBytes: process.availableMemory(),
  };
};

export interface SeatRoom {
  /** Seats the machine is sized for: idle and reserve taken off the total. */
  sizedFor: number;
  /** Seats that fit in what is free right now. */
  fitNow: number;
}

/** How many seats the machine holds in all, and how many more fit in what is free now. */
export function seatRoom(reading: MemoryReading, budget: SeatBudget = SEAT_BUDGET): SeatRoom {
  const seat = budget.seatMb * MB;
  const sizedFor = Math.floor((reading.totalBytes - (budget.idleMb + budget.reserveMb) * MB) / seat);
  const fitNow = Math.floor((reading.availableBytes - budget.reserveMb * MB) / seat);
  return { sizedFor: Math.max(0, sizedFor), fitNow: Math.max(0, fitNow) };
}

/**
 * Why one more seat does not fit beside the `seats` already taken, or undefined when it does. Both must
 * hold: the machine is sized for one more, and what is free now holds one more with the reserve left.
 */
export function seatRefusal(
  reading: MemoryReading,
  seats: number,
  budget: SeatBudget = SEAT_BUDGET,
): string | undefined {
  const room = seatRoom(reading, budget);
  const freeMb = Math.round(reading.availableBytes / MB);
  if (seats + 1 > room.sizedFor) {
    return `The meeting cannot be joined: this machine has memory for ${room.sizedFor} meeting${room.sizedFor === 1 ? '' : 's'} in a browser, and ${seats} ${seats === 1 ? 'is' : 'are'} running (a seat needs ${budget.seatMb} MB; install setting meeting_seat_mb).`;
  }
  if (room.fitNow < 1) {
    return `The meeting cannot be joined: ${freeMb} MB of memory is free, and a meeting in a browser needs ${budget.seatMb} MB with ${budget.reserveMb} MB left over (install setting meeting_seat_mb).`;
  }
  return undefined;
}
