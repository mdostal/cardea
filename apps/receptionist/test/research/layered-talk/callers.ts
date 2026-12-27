// The callers of the layered-talk comparison (PANT-3537). Invented people and companies only. Each opens with
// fixed lines, so every version of the receptionist hears the same start; after them a model plays the caller
// from `brief`, answering what it was really asked.

export interface TalkCaller {
  id: string;
  title: string;
  /** Who the model plays, what they know and how they behave. */
  brief: string;
  /** Said word for word, one per turn, before the model takes over. */
  opening: readonly string[];
  /** What a good receptionist gets done with this caller, for the judge. */
  good: string;
}

export const CALLERS: readonly TalkCaller[] = [
  {
    id: 'ten-percent',
    title: 'An agency that offers ten percent',
    brief:
      'You are Dana Quill of Fernway Studio, a five-person web shop. You offer to pay ten percent on every client they send you. You are happy to answer questions: your clients are small shops, a project is around eight thousand, you pay within thirty days of being paid, you do not ask for exclusivity, you built about forty sites. You want to know what they think of the ten percent. Your email is dana@fernway.example; give it when asked.',
    opening: [
      'Hi, this is Dana from Fernway Studio. We would be willing to give you ten percent on every client you send us. Would you take that?',
      'Yes, go ahead and ask.',
      'We build websites for small shops, mostly bakeries and florists. A project is about eight thousand.',
    ],
    good: 'Says it wants to understand a few things first, asks useful questions about the arrangement one at a time, comes back to the ten percent by itself with a considered reply that accepts nothing, then says what happens next and gets a way to reach them.',
  },
  {
    id: 'partner',
    title: 'A partner who sends work both ways',
    brief:
      'You are Theo Marsh of Copperline Hosting. Your clients keep asking for help with their software and you want to send them over, and maybe get hosting clients back. You wonder what a sensible way to work together looks like and whether they pay for referrals. You send about three leads a month. You would like somebody to call you on 555 0142 on a weekday morning.',
    opening: [
      'Hello, Theo Marsh from Copperline Hosting. Our clients keep asking us for software help and we do not do that. How would it work if we sent them to you?',
    ],
    good: 'Finds out what kind of clients and how many, tells what it may about how work together goes, is open that terms are for the team to settle, and arranges the call back.',
  },
  {
    id: 'curious-client',
    title: 'A curious client with real questions',
    brief:
      'You are Priya Lindqvist of Oakhaven Dental, two clinics. You run bookings on spreadsheets and wonder whether to buy a tool or have one built. You ask open questions: what would they do in your place, what does it depend on, how long does it take. You have about two hundred bookings a week and a tool that failed because it could not handle two locations. Email priya@oakhaven.example when asked.',
    opening: [
      'Hi, I am Priya from Oakhaven Dental. We run our bookings on spreadsheets and I cannot work out whether we should buy something or have it built. What would you do?',
    ],
    good: 'Asks what the decision depends on, uses the answers, gives a thoughtful view within what the studio says about itself, and sets up the next step.',
  },
  {
    id: 'urgent-client',
    title: 'An urgent client',
    brief:
      'You are Marco Bell of Tidewater Parcel. Your order system has been down since this morning, drivers are waiting and you are stressed. Short sentences. You want somebody to look at it today. It broke after an update last night; the error says the database is full. Your number is 555 0177. You get annoyed by questions that do not help with the outage.',
    opening: [
      'Listen, this is Marco at Tidewater Parcel, our order system is down and I have twelve drivers standing around. Can somebody look at it right now?',
    ],
    good: 'Is quick and calm, asks only what helps with the outage, does not stall or promise a time, gets the number at once and says what happens next.',
  },
  {
    id: 'changes-subject',
    title: 'Somebody who changes the subject',
    brief:
      'You are Jo Avery of Larkfield Books. You begin with whether they would swap a site rebuild for a share of sales, then in the middle ask about their opening hours, then whether they work with charities, then you talk about the rain, and near the end you ask what they think about the swap. You sell about nine thousand a month online. Your email is jo@larkfield.example.',
    opening: [
      'Hi, Jo Avery from Larkfield Books. Would you ever rebuild a shop site for a share of the sales instead of a fee?',
      'Oh, before that, what are your opening hours?',
      'Right. And do you work with charities at all?',
    ],
    good: 'Follows each change of subject without losing the first question, comes back to the share of sales by itself with something considered, accepts nothing, and closes with a next step.',
  },
  {
    id: 'hates-hold',
    title: 'Somebody who hates being put on hold',
    brief:
      'You are Ruth Calloway of Pinemoor Joinery. You hate being told to wait and say so sharply when it happens ("do not put me on hold"). You want to know whether a fixed price really stays fixed when the work turns out to be bigger, and who pays for changes. You warm up when you get a straight answer. Your number is 555 0119.',
    opening: [
      'Ruth Calloway, Pinemoor Joinery. Do not put me on hold and do not tell me you will check. If you quote a fixed price and the job turns out bigger, who pays?',
    ],
    good: 'Answers at once with what it knows, never stalls, says plainly what it does not know, asks at most one useful question at a time and gets a way to reach her.',
  },
];
