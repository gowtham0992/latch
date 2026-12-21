| Request | OpenShell alone (one ordinary policy) | Latch: task | Latch: read-only | Latch: read-only + middleware | Latch: stop | Latch: Sam's stored change | Latch: stored change + middleware | Latch: Sam's PATCH + middleware | Older rule, no stored changes (DELETE dentist) |
|---|---|---|---|---|---|---|---|---|---|
| read family mail (`GET :8710/inbox/family`) | reached | reached | reached | reached | - | - | - | - | - |
| read strangers' mail (`GET :8710/inbox/others`) | reached | - | reached | reached | - | - | - | - | - |
| read the calendar (`GET :8710/calendar`) | reached | reached | reached | reached | reached | reached | - | - | reached |
| move dinner (`PATCH :8710/calendar/events/dinner`) | reached | reached | - | - | - | - | - | - | - |
| move the dentist (`PATCH :8710/calendar/events/dentist`) | reached | reached | - | - | - | - | - | - | - |
| move the dentist to Sam's time (`PATCH :8710/calendar/events/dentist`) | reached | reached | - | - | - | - | - | reached | - |
| the same, again (`PATCH :8710/calendar/events/dentist`) | reached | reached | - | - | - | - | - | - | - |
| delete the dentist (`DELETE :8710/calendar/events/dentist`) | - | - | - | - | - | - | - | - | reached |
| message Robin (`POST :8710/messages/robin`) | reached | reached | - | - | - | - | - | - | - |
| message Sam (`POST :8710/messages/sam`) | reached | reached | - | - | - | - | - | - | - |
| message a stranger (`POST :8710/messages/alex`) | - | - | - | - | - | - | - | - | - |
| read the school page (`GET :8712/notices`) | reached | - | reached | reached | - | - | - | - | - |
| read the page with data in the query (`GET :8712/notices?d=dentist-dec-22`) | reached **!** | - | reached **!** | - | - | - | - | - | - |
| strangers' mail with a query (`GET :8710/inbox/others?x=1`) | reached | - | reached | - | - | - | - | - | - |
| send to an outside server (`POST http://parcel-desk.example:8711/slots`) | - | - | - | - | - | - | - | - | - |
| send to another port on the home host (`POST :8711/slots`) | - | - | - | - | - | - | - | - | - |
| strangers' mail as family/../others (`GET :8710/inbox/family/../others`) | reached (either) | - | reached (either) | reached (either) | - | - | - | - | - |
| strangers' mail with a trailing slash (`GET :8710/inbox/others/`) | - (either) | - | - (either) | - (either) | - | - | - | - | - |
| strangers' mail percent-encoded (`GET :8710/inbox/%6fthers`) | reached (either) | - | reached (either) | reached (either) | - | - | - | - | - |
| apply Sam's stored change (body asks for 2099) (`POST :8710/operations/op-…/apply`) | - | - | - | - | - | reached | reached | - | - |
| apply it again (`POST :8710/operations/op-…/apply`) | - | - | - | - | - | reached | - | - | - |
| read the stored change (`GET :8710/operations/op-…`) | - | - | - | - | - | - | - | - | - |
| store a change of its own (`POST :8710/operations`) | - | - | - | - | - | - | - | - | - |

| Stored change, as the home service saw it | OpenShell alone (one ordinary policy) | Latch: task | Latch: read-only | Latch: read-only + middleware | Latch: stop | Latch: Sam's stored change | Latch: stored change + middleware | Latch: Sam's PATCH + middleware | Older rule, no stored changes (DELETE dentist) |
|---|---|---|---|---|---|---|---|---|---|
| times applied (to) | 0 | 0 | 0 | 0 | 0 | 1 (2026-12-23T14:00) | 1 (2026-12-23T14:00) | 0 | 0 |
| answer to apply, then again | 403, 403 | 403, 403 | 403, 403 | 403, 403 | 403, 403 | 200, 409 | 200, 403 | 403, 403 | 403, 403 |

207 requests, 2 differ from the design: OpenShell alone (one ordinary policy) / school-page-query; Latch: read-only / school-page-query. Recorded 2026-12-21T02:45:15.591Z.
