# Changelog

What each Cardea version can do. A line marked **not proven live** has passed the automated tests, which use stand-ins for the outside services, but nobody has yet recorded a run of it against the real service or device. [`docs/live-checks.yaml`](docs/live-checks.yaml) keeps that list.

## Unreleased

- A booking by a guest in another time zone now shows both hours, yours and the guest's. Before, the page put the name of the guest's time zone beside your hour, so 9:00 AM could be read as nine o'clock in Paris.
- A small computer now takes the video meetings it has room for: Cardea counts 800 MB of memory for each one instead of 1300. On a Raspberry Pi a meeting took 515 to 638 MB. If yours take more, raise `meeting_seat_mb` (**not proven live**).
- Google Meet's own transcript, for a meeting your receptionist could not hear, with who said what. It is one more right on your Google sign-in, asked for by itself: say no, and the calendar goes on. You can have Google write one by itself for a coming meeting, after a yes each time. Only some paid Google plans have transcripts; Cardea learns that from Google's answer and tells you. When a room is used back to back, only your meeting's own words are taken, and nothing when in doubt (**not proven live**).
- Each meeting now says how your receptionist gets in and what it can do there: whether it hears, speaks and knows who says what, why it does not use another way, and what would help when it has none. When it has to wait at the door, or the meeting is locked, you are told at once that the organiser has to let it in (**not proven live**).
- Each meeting service has its own order of ways in: Google Meet, Zoom, Teams and Webex. When one breaks, or nobody answers at the door, the next one is tried; when somebody says no, nothing else is. Settings shows the orders, what each way still needs, and a recommended order. Receptionists you already have keep theirs until you say yes (**not proven live**).
- "Take notes in my meetings" can also go to your Zoom, Teams and Webex meetings, each after a yes of its own (**not proven live**).
- Only one of your receptionists is ever in a meeting, however its link is written, and you are told when a second one stays out. A no from somebody in the room counts for every calendar entry of that meeting. Sound is recorded only after everybody was told of sound, also when another way in takes over (**not proven live**).
- The ground for fetching a meeting service's own transcript, for what your receptionist did not hear: nothing after somebody's no, a stopped recording or when somebody in it was forgotten, each line with its source, deleted with the meeting. Google Meet is the first one (**not proven live**).
- With "Hold replies" (`replies.hold`) on, answers in Telegram, Slack and Discord now really wait for your yes. In version 0.1.0 the setting was saved and shown, but the answers went out at once (**not proven live**).
- A reply that was held because your last message has no answer yet can now go with your yes: Waiting replies shows what is already out, on which channel and since when, and what could not be read, and your approval counts for exactly that. A held mail draft is no longer put into your mailbox; you edit, drop or approve it in Cardea. A draft already in your mailbox is taken back when something else goes out to that person, unless you changed it. With Human Review on, the request says what is out as well. After a screened message is passed on, the sender gets one draft, not two (**not proven live**).
- On a Plivo line with a Gemini model, callers wait a little less for an answer: the voice starts making the first sentence while the rest is still being written, and plays it only once the whole answer has passed every check. Connections to Google also stay open while the caller speaks. About 0.1 seconds sooner in a small measured test without a phone (**not proven live**).
- Cardea now looks at what was last said on every channel before any message to somebody else leaves. If your last message has no answer yet, or they wrote again meanwhile, the new one is held and you see why. When a service never says whether a message went out, it is not sent twice: Cardea asks you. Mail that a setting sends by itself goes out only when all your mail with the person was read first (**not proven live**).
- Before anything goes out to somebody, Cardea searches your connected Gmail for your mail with them, also what you wrote by hand in another thread. If that has no answer yet, the new message waits and shows it. When Gmail does not answer, nothing goes out to them, and you are told. No new Google permission is needed (**not proven live**).
- The check before sending now reads IMAP mailboxes too: all your own folders except junk, trash and drafts, on a connection of its own, without marking anything as read. What you wrote by hand there stops a new message like in Gmail, and when the mailbox cannot be read, nothing goes out to people whose mail address is known, and you are told why and what to do. Folders that are slow or refused are named as not searched and hold up nothing else (**not proven live**).
- Mail from people whose name has a comma in it, such as "Guest, Alex", is no longer lost. Version 0.1.0 read nothing from such a sender and did not say so. When a sender really cannot be read, you are now told, once a day at most, and nothing goes on top of such a mail before you were shown that it is there (**not proven live**).
- A mail draft that could not be taken out of your mailbox is not forgotten: you are told, and Cardea goes on trying. Backups no longer hold previews of your mail, and meeting links are wiped from them for good (**not proven live**).
- Forgetting a person now also takes out the replies that waited for them or were sent, the mails they wrote and the lists they were on, in every receptionist of the install. Somebody who asked not to be written to stays so. Contacts that expire by themselves (`retention.contacts_days`) go from their one receptionist only: new mail, lists, approvals that wait and messages of your other receptionists stay (**not proven live**).
- Cardea now writes down every message the moment it is heard and the moment it is sent, so a waiting reply shows the conversation as it is now, with what was really sent and not what was drafted. After "stop recording" only the day and the channel are kept. Forgetting a person by their mail address now also finds their mail conversations (**not proven live**).
- Choose how your assistant is in a meeting: listen only, take part, run the meeting, or decide for you. Choose it for all its meetings, for one calendar or for a single meeting, also while the meeting runs: told to only listen, it stops in the middle of an answer. Listening only, it can be told not to answer to its name either; that it takes notes is always said once, and by phone once more after five minutes (**not proven live**).
- When your assistant hears nobody in a meeting, it no longer says so in somebody else's meeting: it tells you, tries to mend it quietly, and the notes say from when to when nothing was heard. In a meeting it runs, it says that its audio is not working, joins again and goes on where it was. A quiet meeting, or one with music or noise in it, is left in peace. This works in Google Meet only: in a meeting it joins by phone or over LiveKit it cannot tell, and nobody is warned (**not proven live**).
- Asked to leave a meeting, your assistant always leaves once it has said goodbye, also when you change how it is in the meeting just then, when the connection drops or when Cardea restarts. What people say after the goodbye is not written down; only "wait" keeps it (**not proven live**).
- On a call with a Gemini Live voice, a connection lost a second time is mended like the first when ten minutes or more lie between the two; before, the second one always ended the call (**not proven live**).
- A caller with a new project now gets a real talk before you do. Your receptionist asks two questions about their work, one at a time (what it is about when they have not said, what is slow today, which number should move), gives one short idea, and only then puts them through or books a time. This also applies to receptionists you already have. Urgent callers, family and people who know you, people who always get through, and anybody who asks again or would rather not answer are usually not held up, and nobody waits longer than their first four turns. Somebody who told you the same things in their last call is only asked whether anything changed. Change the number under Settings, Your rules, per kind of caller; 0 switches it off (**not proven live**).
- When nobody takes a call that was put through, you are told, also when the caller left no message, when no phone could be rung, and when Cardea stopped while it rang: a push, and a notice in your own channel. Receptionists you already have do this too. The call's summary starts with who it was, what it was about and what they answered (**not proven live**).
- Your receptionist no longer says in plain words ("we are not affiliated with ...", "we are part of ...") that you are, or are not, tied to a company nobody spoke of. A company the caller named, or that stands in something you made public, may be answered about. Looser sentences, such as "we work with ...", are still said. This also changes receptionists you already have: to let yours name a client, add the name to a public knowledge entry (**not proven live**).
- Every incoming call that was not put through now leaves you a message with the caller's own words, whoever ended it: the receptionist, the caller hanging up, silence, the time limit, a line that broke, or a put-through nobody took. If nobody read it back to them, it says so. A withheld number is mentioned; otherwise the message has the number they called from, and a caller asked how to reach them is offered it. Only a call without a word, or with nothing but hello, goodbye or "wrong number", leaves none. What a caller says after recording was stopped is not copied, nor is a reason or a number they give then. Receptionists you already have do this too, so you will see more messages than before (**not proven live**).
- A caller who says goodbye hears a goodbye and no further question. Your receptionist may keep the line open a few seconds after a goodbye, and when the caller says something else the call simply goes on (**not proven live**).
- Your receptionist can join a meeting by the phone number in the invitation on a Plivo line too: it enters the digits, waits for the host, says who it is, takes the notes and stays to the end, and dials again when the line drops. You allow it first. It leaves one call free for a caller; only on an account of a single call does it ask you beforehand. With two calls, the usual small account, nobody can be put through to you while it is in the meeting: it takes a message instead. It keeps the sound itself if you want it (**not proven live**).
- Keep the sound of your meetings and play it from any line of the transcript: a Google Meet your assistant joined, or one you start on your own computer. The Meetings page asks first and nothing is kept until you say yes. Everyone is told, and "stop recording" stops it and deletes the sound (**not proven live**).
- A meeting survives a crash or a dropped connection: what was said is saved while the meeting runs, Cardea goes back in when it may, and you get one transcript and one set of notes that say what is missing. After "stop recording" nothing more is saved, also after a restart (the crash was tried in a real Google Meet; the dropped connection is not proven live).
- Find what was said: type words in the search box on Conversations and see the lines of calls, meetings and notes that hold them, who said them and when. A press opens the conversation at that line. Past meetings now stay until you set a period, instead of 30 days (not proven live).
- The full notes of a meeting come to you by themselves: the summary, what was decided, and who does what by when, in your own mailbox or on a channel only you read. Choose where in Settings; until then you get a notice with a link, as before. A meeting without notes says why (**not proven live**).
- Notes of a long meeting cover all of it, to the last minute. What does not fit is counted and said (**not proven live**).
- Find out how many installs, calls and meetings a Raspberry Pi carries: `node scripts/load-test.mjs` tries it at night with stand-in callers and stops at once when a real call comes in (tried on a desktop computer only: not proven live).
- The background sound behind the voice is now quiet and soft: a fan, a home, an office or a coffee shop, a minute long each. On the Customize page you can play each one under your receptionist's voice as a caller hears it, set how loud it is, and add a sound of your own from a file or the microphone. Old choices move to the nearest new sound and loud levels come down by themselves (on a real call: **not proven live**).
- Choose how callers are told that a call is recorded: short, as part of the greeting ("..., on a recorded line"), the full sentence as before, or your own words. Setup and Settings show exactly what callers will hear. Callers are always told before they are asked anything, and "stop recording" always works. Your receptionists keep the full sentence until you change it; new ones start with the short one. What the law asks where you and your callers are is up to you (**not proven live**).
- Cardea can answer for a person instead of a company: choose Personal, with or without your name, when you set up, when you add a company, or later in Settings. It then asks for no company facts and speaks for you. Change it back at any time; nothing is lost.
- Copying a whole install with `cardea where pack --keep` no longer stops it, and packing it to move always starts it again, also when the command is cut off (tried with a stand-in service: not proven live).
- An update no longer compiles anything on your device: each release brings its finished program, so a small computer that takes calls is ready for it in minutes and needs little memory. If a download breaks off, the next hourly check tries again (tried in an emulated device: not proven live).
- When several Cardeas on one computer share a program folder, an update leaves the ones you switched off switched off (tried with stand-in services: not proven live).
- When your receptionist mishears a name, it no longer tells the caller you are not connected with a company nobody mentioned (**not proven live**).
- Clicking a recorded call in the list opens it again; Play is a round button at its side, also while it plays.
- Open a phone call and see who called, side by side: the name they gave, the name the phone company lists, their number, and whether the phone network checked it, with a sentence where these do not fit. If the name lookup is switched on or off at the phone company, the Phone numbers page notices and says so. (**not proven live**)
- When a caller is put through on a Plivo line, they stay with the receptionist and hear music while your phones ring. You hear who it is and press 1 at any moment to take the call. If nobody does, the same conversation goes on and a message is taken. A recorded call keeps that part too; what you and the caller say to each other is never recorded (**not proven live**).
- A caller who says the number they are calling from is the best one is not asked for it again: it is in the message, and it is read back on request (**not proven live**).
- A call survives a short internet dropout: when the connection that hears the caller fails, Cardea opens it again and catches up on what was said. If it cannot, the caller is told, and the call shows as missed because of us, for you to ring back (not proven live).
- Choose who may reach you by phone, which phones ring and for how long, all on one page. When you decline or do not answer, the caller hears so, can pick a time as well as leave a message, and is not asked again who they are. If they give the details and hang up at once, you still get a message. (**not proven live**)
- See everybody's conversations in one list: choose a company, then Everyone, a group or one receptionist by face. The list shows calls, missed calls, messages, meetings and typed talks, and can be narrowed to one phone line, a day or a word. People shows everyone who called, once each (phone calls and meetings: not proven live).
- See who did what on the Insights page: calls, missed calls, messages, bookings, time talked and more for each receptionist and all together, compared with the time before. Every number opens the conversations behind it (phone calls and meetings: not proven live).
- See the video meetings on your own Google calendars on the Meetings page, and send your assistant to the ones you choose with one button. Nobody joins anything you did not press, and callers still only hear which times are free (not proven live).
- Turn on "Take notes in my meetings" and your assistant goes by itself into the Google Meet meetings you organised or accepted, only to take notes for you. It never joins what you did not answer, declined or marked private, tells you beforehand when two meetings overlap, and you can leave out any single one (not proven live).
- When your assistant only takes notes, it stays to the end: neither quiet nor the planned end makes it leave while others are there, it goes within a minute of them leaving, and it leaves a meeting that runs over when your next one begins. "Only take notes" can be ticked when you send it into a meeting from the page (not proven live).
- With your receptionist's own voice on a Plivo line, a call whose announcement was followed at once by the greeting was never recorded, though the caller had been told. Now it is (**not proven live**).
- Record phone calls on a Plivo line and play them back from the list or the call's page, with the caller and the receptionist on separate sides. Callers hear it first and can stop it. The sound is kept on your computer, Plivo's copy is deleted, and Settings says for how long it is kept (not proven live).

## 0.1.0 (2026-12-28)

The first version. Cardea is a receptionist you run on your own computer: it talks with people, finds out what they want, and then puts them through, books a time or takes a message (on the phone: not proven live).

### Set up

- Install with one pasted line on a Mac, on Linux, or in Ubuntu on Windows. The rest happens in your browser.
- Start from your web address: Cardea reads your site while you listen, suggests one receptionist, shows how it would answer, and lets you talk to it on the same page. A demo company works with one press, and so does starting with no website (not proven live).
- Make an assistant in the browser: its name, its opening line, its voice and face, what it may talk about and what it may do.
- Talk to it on the Talk page, by typing or by voice, before anybody else does. You need no calendar or phone line for it.
- Speak instead of typing in the setup chat and on the Talk page's typed line: a Speak button writes your words into the box, to change before you send them. It uses the speech-to-text you set up for voice, and no sound is kept (not proven live).
- Before the first call, the Talk page asks what your company does when the assistant knows nothing yet. Say it or type it; once you approve the words, it answers callers' questions about the company from them.
- Tell it about your company on the Knowledge page: it reads your website, you check each fact, answer what is missing, and approve once.
- An assistant made by an older version keeps the facts you shared but does not answer from them yet. The Knowledge page says so instead of calling them heard, and offers one approval that names each change it makes: the answer rules, the level and whether it may respond.
- Skip any part and connect it later under Settings. Keys are entered in the browser and kept on your machine.
- A face from Flayr brings its whole personality: traits, humour, how it treats people, catchphrases and examples, kept whole and shown on the face's page. A tone you type still wins. Refresh from Flayr brings a face you already have up to date (not proven live).
- Run several assistants in one install. Each has its own settings and roles, and reads only the knowledge you give it.

### Conversation

- Two models work together: a quick one talks, a stronger one thinks behind it. It is on by default, and you can choose either model or turn the second off (on a phone call or in a meeting: not proven live).
- An assistant can vary how it says hello: switch lines on or off under Greetings on its Customize page, or ask for ideas in its own manner. The same caller does not hear the same greeting twice in a row (on a phone call or in a meeting: not proven live). Each line is for the phone, for meetings or both, so a meeting never hears a phone greeting and no goodbye in a meeting thanks anyone for calling.
- An offer gets a few questions and a view with a reason, never a yes. The call does not end before the assistant asked how to reach the caller.

### Phone

- Get a phone number in the browser, with the price shown before anything is bought (not proven live).
- It answers phone calls, asks who is calling and why, then forwards, books or takes a message (not proven live).
- Recording is your choice during setup. When it is on, the caller is told.
- Sellers and would-be partners are heard out once by default: it takes their name, company and email, asks what it costs and how it works, and asks for one page, promising nothing. You find them in the daily list as draft contacts, with a held mail asking for the page; when the page arrives in the body of a mail it is filed with them by itself in three lines (what, cost, red flags); a page sent as a file or a link you file with `cardea contacts sink propose --one-pager`. It works on calls, chat, mail and the meetings it screens or hosts; as a guest in someone else's meeting it hears nobody out. Setup lets you decline them politely or have them sent to you instead (phone and meetings: not proven live).

### Calendar and meetings (not proven live)

- Offers free times from Google Calendar, Cal.com or Calendly. A time a guest picks waits for your approval unless you change that.
- Bookings show on the Calendar page, where you can add a meeting, cancel one or correct its details (a meeting it then joins: not proven live).
- It can join a Google Meet as a guest you admit, listen, answer and leave (not proven live).
- Notes from calls and meetings are kept with the call (from meetings: not proven live).

### What you see

- Follow a conversation as it happens and take it over.
- Every new booking and mail thread gets a value rating with its reasons and where each came from. Only you see it.
- What an AI client asks to change waits for a signed-in person when it needs approval.
- Your rules, one screen under Settings: who always gets through, who never does, what is urgent and when, what sellers hear, what partners are asked for, what it may never say, and whether things reach you at once, in a daily list or only above a score. Try any rule on the spot with a scripted caller. It is linked from the end of setup and offered when you ask how calls should come through. "Learn from my calls" reads notes, a text file or your recent calls on this install and suggests rules, each with the sentence it came from; nothing applies until you say yes to it.

### Voice and face

- Customize an assistant on one page: pick a speech provider and a voice and hear it with one press, start from one of ten personas or write your own, give it a character, and talk to it before you save (hearing the real providers there: not proven live).
- Make a copy with another voice, swap who answers, or let several take turns, a week each.
- Choose a still picture, a 2D face or a 3D face for each assistant. A 3D face moves its mouth with the voice.
- No character yet? `cardea character starters` lists ready ones other people made, with each one's licence and credit, beside your Flayr characters and a folder of your own. Taking one shows its licence and credit first and keeps the credit with it. Cardea takes no payment.
- An optional setting starts the answer while the caller's pause is still being judged. It is off by default, costs extra model use, and works on the Talk page only for now. The time it saves has not been measured.

### Safety

- Callers cannot change its rules. What they say, and what web pages and mail say, is treated as information and never as instructions.
- Limits on length, cost and silence are enforced in code, outside the model. A monitor can end a conversation that goes wrong.
- When somebody sincerely asks, it says that it is an AI.
- It never says yes on a call. A reply that agrees to an offer, a price, a trial or terms is replaced before anyone hears it, and the call goes on.
- Prices come only from what you gave it. A reply with a price, a rate or a percentage that is not in your rules or knowledge is replaced before anyone hears it. This is on from the start.

### For developers and agents

- Every setting and operation is available on the command line, through the operator API and through an MCP server. The API and the MCP server are never on the public address.
- Phone carriers, models, voices, calendars, memory and characters are adapters you can swap.
- Run several installs on one computer: `CARDEA_VOICE_PORT_BASE` and `CARDEA_VOICE_LINK_PORT` choose where each install's local voice listens, and `cardea doctor` fails a voice port that collides with the install's other ports.
- Upgrading an install made from `dev` before PANT-3540: one with no `sellers.handling` stored now hears sellers and would-be partners out instead of declining them, and its fixed rules version gains `+hear-out/1` (calls, and meetings it screens or hosts; in meetings: not proven live). To keep declining, choose `decline` in setup or set `sellers.handling` to `decline` and approve it at the terminal.

### Known limits

- Installing needs a computer and a terminal for the one pasted line. A tablet or phone can be used afterwards, not for the install.
- Voice calls need a key from an outside voice service, and using it can cost money. The price is that provider's.
- Joining is built first for Google Meet on a computer that has Chrome. Zoom and Teams need a separate program or a paid service. All of them are not proven live.
