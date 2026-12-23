# shot

`shot` opens web pages in Chromium, waits until each one is ready, puts all pictures on one labelled sheet, and says in words
what is wrong. Use it instead of writing a Playwright or Puppeteer script: for a look at a page, a check for errors, an
interaction, an animation, a game or canvas.

Send both calls in the same message. Read waits for the command, so you see the page one turn sooner.

    Bash  shot :5173/pricing
    Read  /abs/path/of/cwd/.shot/sheet.png

`sheet.png` always holds every shot of the run, labelled. The first label also names the page: check that it is yours. The
printed report says what is wrong and where, as far as a program can tell: errors, failed requests, overflow, cut-off and faint
text, broken pictures. "nothing found" does not mean that it looks right. An empty chart, a thing in the wrong place, faint text
inside a chart: only the picture shows those. So to judge how a page looks, always Read the sheet. For a plain question (an
error, a value, a width) the report is enough.

## What to look at
    shot :5173                              desktop 1440x900 and phone 390x844
    shot :5173 :5173/about                  several pages
    shot "mock.html?state={empty,busy}"     several states; a file path works, no server needed
    shot :5173 -t light,dark                both themes (prefers-color-scheme)
    shot :5173 -s desktop                   one size; also phone, tablet, 1280x720, 390x844@3
    shot :5173 --full                       the whole page, cut into strips you can read
    shot :5173 --at '.price-card'           close-up of one element at double size (any Playwright selector)
    shot :5173 --at '.row' --room 120       the same with 120 px around it, for a menu or tip that sticks out

## Doing things first: --do
Playwright JavaScript with `page`. Every statement is awaited for you. Runs once for each page, size and theme.

    shot :5173 --do 'page.click("text=Sign in"); shot("form"); page.fill("#email", "x"); page.keyboard.press("Enter")'

- `shot("name")` takes a picture at that point, `shot("name", {fullPage: true})` of the whole page. With `--full` all of
  them are whole pages. Without any, you get the page as it is at the end.
- `frames(12, 90)` takes 12 pictures 90 ms apart, for animation. Pair it with `--at`. The page's time stands still for each
  picture, so they are exactly that far apart on any machine. A press right before it is the moment 0:
  `page.click(".open"); frames(8, 40)`. Videos, smooth scrolling and the network don't stand still.
- `wait(3000)` waits 3 real seconds. Only for what the page does later on its own schedule, such as a game or a message
  that goes away. If something comes late, wait for it by name: `page.waitForSelector(".row")`.
- js`game.start()` runs code inside the page and returns the value. `${x}` in it puts in the value of your variable x.
- `phone` is true at phone sizes: `if (phone) page.click(".menu")`. A click there is a tap, as from a finger, so it brings up no
  hover tips. `page.hover()`, double clicks and right clicks are still a mouse.
- The last value and any `console.log` are printed, so a question can be answered without a picture:
  `shot :5173 --do 'page.locator(".total").innerText()'`
  Text with line breaks or quotes in it is printed as it is, each line after a `|`. What is long is cut, and then the line
  `uncut` names a file with all of it.
- For quotes or long scripts use a heredoc: `shot :5173 --do - <<'E'` ... `E`.
- Each run starts signed out with empty storage. For a returning visitor, set storage, then `page.reload()`.
- `process`, `import()` and the like work too, but such a run uses up a whole browser. So use them only if you need them.

## Many themes or states of one page: load it once
Loading is most of the work. If the app can switch in place, loop in `--do` instead of asking for a page per theme. 24
pictures in 6 themes took half the CPU that way, and looked the same:

    shot :5173 :5173/settings --do 'for (const t of ["light","dark","sepia"]) { js`setTheme(${t})`; shot(t) }'

Use whatever the app switches with: its own function, a class or attribute on `<html>`, a click on its button, or
`page.emulateMedia({ colorScheme: "dark" })`. If a page reads its theme only while it loads, use `-t` or one address per theme.

Don't add waits for loading, replies, fonts, images, animations or timers of less than a second. `shot` waits for those,
goes on as soon as they are done, and says so if something never settles. A "Loading…", spinner role or `aria-busy` in the
picture is given up to 5 s to go away; if the report lists it as `loading`, it was still there.

While `shot` only waits, animation loops that go by the clock get 15 frames a second instead of 60, to spare the machine.
In `--do`, `wait()` and `frames()` they get all of them. `--smooth` gives them all from the start.

## After a fix
    shot again                  the same command as last time
    shot again --changed        only what changed since the last run, before and after
    shot again -t dark          the same command with something different

"identical" in the report means pixel for pixel, so there is nothing to look at.

## Reading the report
- The first lines name the pages (`target`), what `again` repeated, and any page the server answered with an error
  (`HTTP 404`). If the run before yours came from another session, the report says so, and `again` repeats that session's
  command.
- `still moving` and `mid-movement` mean that a script was still moving something after 3 s.
- Findings are for the whole page, not only the visible part. Numbers are CSS pixels: x,y then width x height.
- `at 41%` after the sheet size means it was shrunk to fit. Below 60% judge layout only. Each shot is also saved at full
  size as `.shot/NAME.png`; the report gives the names. `--full` pages are saved in pieces. For detail prefer `--at`.
- If a `--do` step fails, the report names it and the picture shows the page at that moment.
- Findings don't make the command fail. Exit 1 means a page didn't load or a step failed, 2 means a bad argument.
- Working next to another agent in the same folder? Give each run its own sheet: `-o .shot/NAME.png`. Then also
  `shot again -o .shot/NAME.png`. A file that `shot` did not make, or that belongs to another project, is never overwritten.
- Runs of all sessions take turns, so a busy machine makes them slower, not wrong. If the time runs out all the same, the line
  `busy machine` names the pictures that came too early. To see what is going on:

    shot --status               what runs, what waits and how busy the machine is
