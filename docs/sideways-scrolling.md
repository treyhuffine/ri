# Sideways scrolling

A chat, a note and a task body scroll down and never sideways. On a phone a
column that also moves sideways drifts under the thumb, hides the start of every
line and loses the buttons at the end of a row.

## Why it kept coming back

Two things put it there, and neither shows on a laptop.

- **`overflow-y: auto` scrolls both ways.** CSS can't leave one axis visible
  while the other scrolls, so the browser reads the other as `auto` too. Every
  box that scrolled down could go sideways as soon as one thing in it was wide.
- **Something always is.** An agent names its own tool calls, files have long
  paths and links have no spaces. A flex row won't shrink below its longest word,
  a grid's `1fr` won't either, and Ri's buttons and badges keep to one line. So
  one long name made the whole chat as wide as itself, and the Effort control did
  the same to every task.

Fixing the row that stuck out left the next one to be found on a phone.

## How it works

One layer at a time, from the outside in:

| Layer | What it does | Where |
|---|---|---|
| What scrolls a chat or a body | Goes down only | `scrolls-down`, a utility in `globals.css`. A chat's own box is the exception, below |
| What people and agents write | Wraps at any letter if it must, so it fits any row (`overflow-wrap: anywhere`) | The chat column (`execution-chat-column.tsx`, `harness-chat.tsx`), `Conversation`, handoffs and briefs, and `.chat-markdown` and `.rich-editor-body` in `globals.css` |
| What can't wrap | Scrolls inside itself: code, tables, formulas | `globals.css`, and Streamdown for code and tables |
| Chips, badges and buttons | Never wider than their row. A badge wraps in a chat. A name ends in an ellipsis | `content.css`, and each component |

Wrapping at any letter is for text someone wrote, never for the page around it.
It tells a row or a grid that a label could be one letter wide, and on a phone
the row takes it at its word: a task's "Status" and "Deadline" stood on end.

A chat's box is `overflow: auto` and the content inside it is clipped
(`ConversationContent`). `use-stick-to-bottom` looks for a box with exactly that
to know a wheel turned over it, and with `scrolls-down` there, scrolling up while
a reply streamed in didn't stop the chat following it.

A formula in a line of text breaks between its terms, and one on its own line
scrolls. KaTeX's stylesheet does the first, so it has to be loaded.

`scrolls-down` hides what runs past the edge, so on its own it would cut words
off. The other layers make sure nothing gets that far, and the tests below look
for anything it cuts.

## Writing a row

- Use `scrolls-down` instead of `overflow-y-auto` for a box that scrolls what
  someone or an agent wrote.
- Decide what gives way. Text of any length gets `truncate` or wraps. A short
  label beside it gets `shrink-0`, or it breaks mid-word ("Ba/sh"). To have one
  part go before the rest, give it `gives-way`.
- A grid of labels and values is `grid-cols-[auto_minmax(0,1fr)]`. A bare `1fr`
  is at least as wide as what's in it.
- What the row is for, such as its pull request or its result, stays at full
  size and always shows.
- `Button` doesn't shrink by itself. One with a name in it needs
  `min-w-0 shrink`, and a `truncate` span inside. A web address gets
  `wrap` instead, since the end of it says whose site it is.
- `truncate` does nothing on a flex or grid box. Put it on a `span` inside.
- Don't reach for `overflow-hidden` to stop a row sticking out. It cuts the words
  off without saying so, and the tests reject it.

## Checking it

`sticksOut` in `src/test/fixtures/sideways.ts` lists what runs past a column's
edge, what's cut off without an ellipsis, and short words broken in two or cut for
want of a pixel. Two tests run it at phone widths:

- `src/components/chat-ui/sideways.browser.test.ts`: every kind of transcript
  row, folded and open, then a note and a task with every field filled in, in
  Chromium and WebKit. All of it is written in one long sentence, then in one
  long path. Its page lists rows by `ChatEventSource`, so a new kind doesn't
  typecheck until it's there.
  A brief and a handoff on its own page are there too, outside a chat column.
- `scripts/chat-ui-gallery-phone.test.ts`: everything in the chat interface
  gallery, in every state, as drawn and with its words made long. A new interface
  is covered once it's in the gallery's catalog.

`src/components/ai-elements/conversation.browser.test.ts` checks the other half:
a chat still stops following a reply when you scroll up.
