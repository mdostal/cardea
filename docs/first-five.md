# The first five minutes

PANT-3527. The start page of a new install, `/ui/start`, is one page with four places, each at its own address. Leave it and come back: `/ui/start` opens the place last used. What the page gathered (the company, the facts read and the three answers) is kept in the browser; the draft receptionist is kept on the server, in the setup chat.

| Place | Address | What happens there |
| --- | --- | --- |
| Your company | `/ui/start/company` | One field for the web address, or **I have no website** (a name and a few words). **Talk to Cardea** reads the site page by page and says what it finds while the facts appear, each with the page it came from. **Read quietly** does the same without a sound. **Try a demo company** reads an invented company's page with one press. |
| Your receptionist | `/ui/start/receptionist` | One suggested receptionist, drafted from the company. It shows how that one would answer the likeliest caller (**Hear it** plays it), and asks three direct questions: what counts as an emergency, what is private, and what it must never say. Characters come later. |
| Talk | `/ui/start/talk` | Makes the receptionist, then lets you talk with it on the same page, by voice or by typing. **Another voice** (the [Customize page](customize.md)), **Another assistant** and **Not like that** sit beside the talk. |
| Connect | `/ui/start/connect` | What comes next, one thing at a time: a phone number, a calendar, another role (copied from this one) and more knowledge. Each offer is ticked when the service says it is there ([below](#done-is-read-from-the-service)); **Not now** shows the next one and ticks nothing. **Customize it** opens to its voice, persona and character ([customize.md](customize.md)); it is optional. |

The other ways stay as small links under the page: **Talk it all through** (the [long interview](intake.md#setting-up-by-talking), `/ui/start/interview`), **Type it instead** (the [setup chat](setup-chat.md), `/ui/start/chat`) and **Step by step** (the wizard).

## Done is read from the service

PANT-3617. The four offers stand in a list, and each is ticked only when the service has it: a phone number connected (or a team-only role, which needs none), a calendar chosen, another receptionist for the same company, and at least one piece of knowledge. The browser keeps only which offer it was showing, so **Not now** leaves an offer unticked and it can still be picked from the list, and a second browser ticks the same offers (it reads the receptionist chosen at the top when it has none stored). A ticked offer can still be opened again.

The phone, calendar and knowledge pages opened from an offer carry `from=setup` in their address (`/ui/settings/phone?from=setup`). There, the way back reads **Back to setup** and leads to `/ui/start/connect` in place of Settings or Calendar; the phone page also offers it once a number is connected, and the calendar page once a calendar is.

## Speaking is offered, never forced

Nothing plays before a press. Cardea speaks only after **Talk to Cardea** or **Hear it**, through the browser's own speech, and **Quiet** stops it. Every step works by typing, tapping and the keyboard alone; a browser without speech or a microphone shows the same lines as text. A slow page is skipped after 20 seconds and at most 12 pages of the site are read, so a slow site or network never holds the page up. Motion is off for a person who asked for less of it.

## What is read is data

The site is read with `knowledge.scan`, page by page, following only links on the same site. What it finds comes back in the `untrusted` part and is drawn as marked text, never as Cardea's own words: the spoken lines name only how many facts were found and their topics. Untick a fact and callers never hear it.

## Nothing protected changes without you

The page uses the same operations as the CLI, the API and MCP; none was added for it.

- The receptionist is drafted with `setup.chat.start` and `setup.chat.edit` and made with `setup.chat.finish`. Outside roles are made at once; others wait for an approval, decided on the page.
- The kept facts are asked for with `knowledge.publish`, with answering off. That is an approval, decided on the Talk place by the signed-in person (D110).
- The three answers, and every **Not like that**, are added to the receptionist's playbook (`persona.playbook`) with `settings.set`: again an approval decided on the page. The playbook guides how it handles a call and is never read out.

```sh
cardea setup browser          # prepares the home, starts Cardea, prints the address to open
```
