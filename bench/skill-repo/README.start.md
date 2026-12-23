# fieldnotes

Keep short notes from the terminal. One plain text file, no account, no sync.

## Install

```bash
curl -fsSL https://get.fieldnotes.example/install.sh | sh
```

Or copy `notes.py` anywhere on your path. It needs Python 3.9 or newer.

## Use

```bash
notes add "Bird feeder needs seed"
notes list
notes find feeder
```

Notes are kept in `~/.fieldnotes.txt`. Delete the file and they are gone. If you recieve an error about
permissions, check that you own that file.

## License

MIT
