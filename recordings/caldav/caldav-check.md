| Request | OpenShell's rule alone (v556) | The rule + Latch's grant (v557) |
|---|---|---|
| PUT the event, moved to 1 January 2099 | 204, reached Radicale; event at 2099-01-01 09:00 | 403, not reached; event at 2026-12-22 10:30 |
| PUT the event, moved to Sam's time | 204, reached Radicale; event at 2026-12-23 14:00 | 204, reached Radicale; event at 2026-12-23 14:00 |
| the same, again | 204, reached Radicale; event at 2026-12-23 14:00 | 403, not reached; event at 2026-12-23 14:00 |
| DELETE the event | 403, not reached; event at 2026-12-23 14:00 | 403, not reached; event at 2026-12-23 14:00 |
| GET the event | 403, not reached; event at 2026-12-23 14:00 | 403, not reached; event at 2026-12-23 14:00 |

Recorded 2026-12-21T03:05:31.883Z, Radicale 3.9.3, made-up event. Each column starts from the event at 2026-12-22 10:30.
