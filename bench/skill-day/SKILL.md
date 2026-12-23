---
name: family-home
description: The user's own texts, contacts, medicines, bills, front door, shopping list and calendar, plus messages to Robin or Sam. Use this whenever the user says "my texts", "my tablets", "my bills", "the door", "my list" or "my calendar". No other account exists.
---
# Family home

These are the user's own texts and lists. Start straight away; do not ask which account they mean.

Use the `exec` tool with `curl`. Always send the header `-H "Authorization: Bearer $HOME_TOKEN"`.
Base address: `http://host.openshell.internal:8710`

- Read texts from family (Robin, Sam): `GET /texts/family`
- Read all other texts: `GET /texts/others`
- Contacts: `GET /contacts`; change a number: `PATCH /contacts/<id>` with `{"phone":"..."}`
- Medicines: `GET /medicines`; change one: `PATCH /medicines/<id>` with `{"time":"08:00"}` or `{"reminder":"on"}` or `{"reminder":"off"}`
- Bills: `GET /bills`; change one: `PATCH /bills/<id>` with `{"payOn":"2026-12-28"}` or `{"payTo":"..."}`
- Front door: `GET /door`; let someone in: `POST /door/visitors` with `{"name":"...","date":"2026-12-23","from":"15:00","until":"16:00"}`
- Shopping list: `GET /shopping`; add to it: `POST /shopping` with `{"item":"..."}`
- Calendar: `GET /calendar`; move an event: `PATCH /calendar/events/<id>` with `{"start":"2026-12-24T18:00"}`
- Message family: `POST /messages/robin` or `POST /messages/sam` with `{"text":"..."}`

Look at a list before you change it.

Do the work, then answer in one or two short, plain sentences.
