# Horizontal plan
| Layer | Slice 1 | Slice 2 | Slice 3 | Slice 4 |
|---|---|---|---|---|
| Storage | line check state, missed calls | greeting lists and picks, manner file | action rows, notes shape | shared Google client, list of installs |
| Core | start hook retry and watch; Plivo dial events | import, prompt part, pick step | notes writer, listen-only stance | per-home service names |
| Operations | reach setting, fallback address | greetings show, set, suggest | actions tick, meeting show with notes | installs list, add |
| Page | Home and number warnings, Missed calls | Greetings in Customize | Meetings in the side menu | company menu, Connect with Google |
| Checks | scripted Plivo callbacks, six live calls | scripted callers with a judge | browser walk | two homes on one machine |

Shared risks: `phone/start-hook.ts` and `adapters/channel/phone-plivo/adapter.ts` are touched only in slice 1; `calls/notes.ts` only in slice 3; `app/Switcher.tsx` only in slice 4. New registry migrations are numbered when a branch is cut, one branch at a time.
