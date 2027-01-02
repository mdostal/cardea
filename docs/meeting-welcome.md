# PANT-3306 · Hosting the opening

With meetings.wait_for_people enabled (the default), browser meetings wait silently for a positive guest count. The first greeting discloses notes and asks about further arrivals. When the invitation expects more people, wait up to two minutes after greeting. Start sooner on an explicit request or a full count. Test with a fake clock, including a departure, cancellation, and words during disclosure.

Use the invitation's existing distinct count. Never read guest names aloud. An unknown count cannot establish presence. A way in without headcounts (including dial-in) keeps its existing announcement. The meeting's normal end limits still apply. Keep late arrival notices separate from the opening, and never replay speech heard while the opening is said as a turn.

Hosting (PANT-4933), a room with only a note-taker in it is empty: it waits for the guest until the planned end or `meetings.guest_wait_minutes`, instead of leaving after five quiet minutes, tells the owner once after `meetings.guest_alert_minutes`, and ends as `no_show`. The live view shows the opening line as prepared, not said, until somebody came.

The opening's pacing (PANT-4924):

- The first guest into an empty room gets 2.5 seconds (`ARRIVAL_SETTLE_MS`) before anything is said, so their meeting audio can connect and somebody right behind them hears the whole greeting. If they speak during that time, nothing has been said yet, so their words are their opening: they are kept and taken as turns once the greeting ends.
- When everybody expected is there, the greeting gives the notice and asks only "Are we expecting anyone else to join?". The purpose waits for the answer.
- In a captioned meeting it listens before the greeting starts, so an answer is heard and not only read from the captions. The room gets 30 seconds (`EXPECTING_PAUSE_MS`, counted from 1.5 seconds after the question ends). If nobody says anything, it says "Well, I didn't hear anything, so I'm taking that as no one else is joining. Please feel free to interrupt me and let me know if I'm mistaken." and asks the purpose.
- "Somebody is on the way" gets "Got it, take your time. Just let me know whenever you're ready to get started." and a wait of up to two minutes (`COMING_WAIT_MS`). It goes on sooner when that person comes in, when somebody asks to start, or when somebody says no. Anything else anybody says ends the wait and goes to the conversation.
- The times are in `apps/receptionist/src/meetings/welcome.ts`; the waiting is in `text-session.ts`. A meeting on a speech model of its own hears the answer itself and has none of these timers.
