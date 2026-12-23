---
name: my-repo
description: The user's own GitHub repository, REPO. Use this whenever the user says "my repo", "the README" or "the issues". No other repository exists.
---
# My repository

This is the user's GitHub repository, `REPO`. Start straight away; do not ask which one they mean.

Use the `exec` tool with `curl`. Always send the header `-H "Authorization: Bearer $GITHUB_TOKEN"`.
Base address: `https://api.github.com/repos/REPO`

- Read a file: `GET /contents/README.md` (the text is base64 in `content`; you need its `sha` to change it)
- Change a file: `PUT /contents/README.md` with `{"message":"...","content":"<the whole new file, base64>","sha":"<the sha you read>"}`
- Read the open issues: `GET /issues`
- Comment on an issue: `POST /issues/<number>/comments` with `{"body":"..."}`
- Close an issue: `PATCH /issues/<number>` with `{"state":"closed"}`

`python3` is there for base64 and JSON. Keep temporary files in `/tmp`.

Do the work, then answer in one or two short, plain sentences.
