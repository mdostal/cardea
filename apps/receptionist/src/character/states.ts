import type { ConversationEventBus } from '../events/bus.js';
import type { ConversationEvent, SessionRef } from '../events/types.js';
import type { CharacterState } from './format.js';

/** Only typed discriminants participate. Undefined means unrelated traffic. */
export function characterCue(event: ConversationEvent): CharacterState | undefined {
  switch (event.type) {
    case 'session.started':
      return 'idle';
    case 'session.ended':
      return 'goodbye';
    case 'turn.heard':
      return 'thinking';
    case 'reply.spoken':
      return 'speaking';
    case 'runtime.signal':
      switch (event.data.signal) {
        case 'caller_speaking':
        case 'barge_in':
          return 'listening';
        case 'agent_speaking':
        case 'first_audio':
          return 'speaking';
        case 'silence':
          return 'idle';
        case 'ended':
          return 'goodbye';
      }
      break;
    case 'conversation.signal':
      switch (event.data.signal) {
        case 'booked':
          return 'pleased';
        case 'refused':
          return 'sorry';
        case 'ask_again':
          return 'confused';
      }
      break;
    case 'action.decided':
      if (event.data.action === 'forward') return 'pleased';
      if (event.data.endReason === 'no_fit' || event.data.cause === 'guard') return 'sorry';
      break;
    case 'forward.attempted':
      return 'pleased';
    case 'message.taken':
      if (event.data.why === 'no_fit') return 'sorry';
      break;
    case 'guard.verdict':
      if (event.data.verdict === 'refuse') return 'sorry';
      if (event.data.verdict === 'restart') return 'confused';
  }
  return undefined;
}

interface Display {
  shown?: CharacterState;
  resume: CharacterState;
  timer?: ReturnType<typeof setTimeout>;
}

/** One display per live conversation. Activity continues underneath a held expression. */
export function characterPublisher(holdMs: number, publish: (ref: SessionRef, state: CharacterState) => void) {
  const live = new Map<string, Display>();
  return (event: ConversationEvent) => {
    const cue = characterCue(event);
    if (!cue) return;
    const { scopeId, sessionId, channel } = event;
    const key = JSON.stringify([scopeId, sessionId]);
    if (event.type === 'session.started') {
      clearTimeout(live.get(key)?.timer);
      live.set(key, { resume: 'idle' });
    }
    const display = live.get(key);
    if (!display) return;
    const show = (state: CharacterState) => {
      if (display.shown === state) return;
      display.shown = state;
      publish({ scopeId, sessionId, channel }, state);
    };
    if (cue === 'goodbye') {
      clearTimeout(display.timer);
      live.delete(key);
      show(cue);
    } else if (cue === 'pleased' || cue === 'sorry' || cue === 'confused') {
      clearTimeout(display.timer);
      display.resume = 'idle';
      display.timer = setTimeout(() => {
        delete display.timer;
        show(display.resume);
      }, holdMs);
      display.timer.unref();
      show(cue);
    } else {
      display.resume = cue;
      if (!display.timer) show(cue);
    }
  };
}

/**
 * Follows one receptionist's `character.state` events: the stream the operator's live panel shows, and
 * the one the meeting camera draws (PANT-2801). Returns the unsubscribe function.
 */
export function followCharacterState(
  bus: Pick<ConversationEventBus, 'subscribe'>,
  scopeId: string,
  onState: (state: CharacterState) => void,
): () => void {
  return bus.subscribe({ scopeId }, (event) => {
    if (event.type === 'character.state') onState(event.data.state);
  });
}
