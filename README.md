# fastshot

`shot` lets a coding agent look at a web page with one command. It opens the page in Chromium at several sizes, waits until
the page is ready, puts all pictures on one labelled sheet, and prints what is wrong in words: errors, overflow, cut-off text.

## Install

On Linux, with Node 20 or newer and [Homebrew](https://brew.sh):

    brew install yungibly/tap/fastshot

Then tell your agents about it. For Claude Code, add this line to `~/.claude/CLAUDE.md`. Other agents have a file like it.

```text
To look at or check a web page, use `shot URL` instead of writing a Playwright script. Run `shot guide` before your first use.
```

That is all. `shot` runs on the Node that is on your PATH, so Homebrew installs nothing else. `shot guide` prints
[the full instructions](GUIDE.md), which always belong to the version that is installed.

`shot` uses the Playwright of the project it is run in and that one's Chromium, else any Chromium or Chrome it finds. If there
is none: `npx playwright install chromium-headless-shell`.

**Without Homebrew**, for example in the setup script of a cloud session:

    mkdir -p /opt/fastshot
    curl -fsSL https://github.com/yungibly/fastshot/releases/latest/download/fastshot.tar.gz | tar xz -C /opt/fastshot --strip-components=1
    ln -sf /opt/fastshot/bin/shot /usr/local/bin/shot

## Everyday use

    shot :5173                          desktop and phone
    shot :5173/pricing -t light,dark    both themes
    shot :5173 --at '.price-card'       one element, close up
    shot :5173 --do 'page.click("text=Sign in")'
    shot again --changed                only what changed since the last run
    shot --help                         more examples
    shot --status                       what runs, what waits, how busy the machine is

The sheet is `.shot/sheet.png` in the current folder, with each picture beside it at full size. `.shot` keeps itself out of git.

## Speed

How long 24 pictures of a React app took (2 addresses, 2 sizes, 6 themes; 4 cpu threads, nothing else running):

| | Time | CPU |
| --- | --- | --- |
| an ordinary Playwright script, one picture after the other | 30.6 s | 44.5 s |
| `shot`, one address per theme | 13.3 s | 46.4 s |
| `shot`, themes switched in place with `--do` | 8.4 s | 22.1 s |

So one picture costs as much CPU with `shot` as with a script. What spares the machine is loading a page once for many pictures;
the guide shows agents how. Seven of these jobs at once took 27 s and 107 s of CPU that way, and 48 s and 190 s with scripts.

Those figures are older than 0.4. Since then a run hands its browser on and packs its pictures faster: a very simple page takes 1.0 s of CPU
instead of 1.8 s, four real ones 12 to 25% less than before.

**The graphics chip** is not used, on purpose. On a GTX 1070 it saved about a tenth of the processor time, but the browsers that stand
ready took a third to a half more memory, up to 43% of the pixels came out slightly different, so a run could not be compared with one
in software, and with Vulkan a first picture often failed. A page whose WebGL needs the chip gets it with
`SHOT_BROWSER_ARGS=--use-angle=gl-egl shot :5173`. Such runs are compared only with each other.

## The daemon

The first `shot` starts a small background program, one per user. It keeps browsers ready and lets the runs of all sessions take
turns, so that they do not starve each other. It keeps two browsers for each recent project setup, closes them after 5 minutes
without a call or when memory runs short, and ends after 15 minutes without work.

Starting Node, Playwright and a browser costs more than drawing a simple page. So a run hands its browser on to the next one, up to 50
times. Every run still gets a browser context of its own: signed out, empty, and gone afterwards. If a `--do` could reach more than its
pages, because it uses `process` or `import()` for example, its browser ends with it.

You can update while sessions are working: what is running finishes, and the next call uses the new version.

    shot --stop                 ends it
    SHOT_DAEMON=off shot :5173  goes without it

## Limits

- Chromium only, and tested on Linux only.
- One call takes at most 48 pictures and stops after 100 seconds. `SHOT_MAX_SECONDS` changes that.
- Every run starts signed out, with empty storage.
- If the browser of the project's Playwright is not installed, the version can differ from the one your tests use.

## Development

    npm ci && npm test          needs a Chromium: node node_modules/playwright-core/cli.js install chromium-headless-shell

The tests use the Playwright from `package-lock.json`, not a global one.

To release, raise the version in `package.json` and `package-lock.json` and push the tag `vX.Y.Z`. The workflow tests, packs one
file for every platform, publishes it, installs it with Homebrew, and then updates the formula in the tap.
