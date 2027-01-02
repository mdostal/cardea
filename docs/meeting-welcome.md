# PANT-3306 · Hosting the opening

With meetings.wait_for_people enabled (the default), browser meetings wait silently for a positive guest count. The first greeting discloses notes and asks about further arrivals. When the invitation expects more people, wait up to two minutes after greeting. Start sooner on an explicit request or a full count. Test with a fake clock, including a departure, cancellation, and words during disclosure.

Use the invitation's existing distinct count. Never read guest names aloud. An unknown count cannot establish presence. A way in without headcounts (including dial-in) keeps its existing announcement. The meeting's normal end limits still apply. Keep late arrival notices separate from the opening and never replay early speech as a turn.

Hosting (PANT-4933), a room with only a note-taker in it is empty: it waits for the guest until the planned end or `meetings.guest_wait_minutes`, instead of leaving after five quiet minutes, tells the owner once after `meetings.guest_alert_minutes`, and ends as `no_show`. The live view shows the opening line as prepared, not said, until somebody came.
