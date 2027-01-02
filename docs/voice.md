# Voice

How speech becomes text in Ri. People's version: `guide/guides/voice.md`.

A person can pick where that happens, and Ri never changes it for them:

| Choice | Where the sound goes | Words while speaking |
|---|---|---|
| Parakeet Unified English | The computer running Ri | Yes |
| Parakeet V3, 25 European languages | The computer running Ri | No, when the recording ends |
| Their own speech service (`LOCAL_SPEECH_TO_TEXT_URL`) | That service | No |
| Groq | Groq, with the person's key | No |
| The browser's speech recognition | Decided by the browser | No |

A Team uses the browser's. The models are on the owner's computer and theirs
to use, so the voice procedures refuse a team (`src/lib/voice/router.ts`).

## Decisions (2026-12-23)

- **transcribe.cpp runs both models.** It's a C++ engine (MIT) with prebuilt
  libraries for every platform Ri ships on, installed by npm
  (`transcribe-cpp`, called through koffi). It replaced a Python program
  packed with PyInstaller, onnxruntime and FFmpeg, which only Apple silicon
  Macs were ever given.
- **English is a second model, not a replacement.** Parakeet Unified English
  is the only one of the two built to stream, and it reads English and
  nothing else. Someone who chose V3 keeps V3, and V3 stays the default. A Home
  with no choice uses the one that's downloaded, and V3 when both are.
- **Live text is the engine's own streaming output.** It only ever adds
  words. Ri never transcribes a recording over and over and calls it live, so
  V3, which has no streaming mode, shows its text at the end and says so.
- **The finished text is read again as a whole when that's quick** (1.5 s or
  less, by this computer's own measured speed). The model is more accurate
  with the full sentence to look at: 1.8% of words wrong against 2.2% live on
  the same 101 clips. A longer recording keeps its streamed text. It's the
  same model both times, and nothing rewrites the words afterwards except the
  person's own list.
- **Words go into the draft as they're said** (2026-12-30). Until then they were
  drawn beside it and went in at the end. Seeing a wrong word and having to
  wait for Stop to fix it is worse than the rules it takes to let someone fix
  it at once. Those rules are below, under "Words in the draft".
- **English never stands in for V3.** When V3 can't be used and nothing was
  chosen, Ri says what's wrong with it, or uses Groq if that's allowed.
- **Nothing downloads by itself.** The old engine's model files can't be read
  by the new one. A Home that had them is told so by the microphone and in
  Voice settings (`needsNewModel`). They're removed once a new model is in place, or by the
  person (`removeOld`).
- **Apple silicon uses the GPU, everything else the processor.** The Linux
  and Windows builds come with a 43 MB Vulkan library. Ri hasn't been tested
  with it on a real graphics card, so packaging leaves it out
  (`pruneSpeechGraphicsBuild`).

## Setting it up

A person finds out they need a model by reaching for the microphone, so that's
where they get one (`src/components/voice/voice-setup.tsx`). Until there's a
model, the microphone in a message box and Quick Capture's Speak open a card
with two choices, English and 25 languages. Picking one downloads the model and
chooses it, and the microphone takes the card's place when it's in. Settings
has the same downloads, and the first one is chosen there too, unless the
person speaks to Groq or their browser. The first-run setup card offers the same
two on its Voice line, with the same words and rules (`voice-models.ts`,
docs/main-chat-onboarding.md).

- **Ready is said once, when it's true.** How far a download is comes in the
  same answer as whether the model can be used (`setup` in
  `transcribe.status`). The card and the microphone read that one answer, so
  the card shows progress until the microphone works, also when an answer is
  lost on the way.
- **The card says which 25.** Norwegian, Turkish and Catalan aren't among them,
  so it doesn't say "European languages". It puts that choice first only for a
  browser in one of them.
- **The card is only for a missing model** (`needsModel` in
  `use-voice-input.ts`). A page without HTTPS, a computer the engine has no
  build for, or a speech service of the person's own that isn't answering says
  so instead, since a download wouldn't help.
- **Someone's choice is theirs here too.** If they chose V3 and only English is
  here, the card offers both and Ri uses neither until they pick. A download
  that's refused, since another device is getting the other model, chooses
  nothing.
- **The owner's own devices can manage speech** (`isOwnDevice`), so a paired
  phone isn't a dead end. A team can't, nor a chat's own tools. An agent that
  runs a command on this computer with its key (`ri voice managed`) still acts
  as the owner, as with everything else on it.
- **A page notices what another device did.** It looks again when it's focused,
  when the card opens and as a download it follows comes in. Nothing polls
  while no download is running and no one is looking.

## The pieces

```
microphone > AudioWorklet > WebSocket > listen.ts > Recognizer > helper process
public/voice/   src/lib/voice/capture.ts, recording.ts      src/lib/stt/managed/
```

**Capture** (`capture.ts`, `public/voice/capture-worklet.js`). The audio
thread turns whatever rate the microphone runs at into 16 kHz mono and hands
over a tenth of a second at a time. A quarter of a second is kept after Stop,
since people press it as they say the last word. A microphone that goes away
for three seconds (unplugged, a phone call, a locked screen) ends the
recording and keeps what was said. So does an audio thread that never hands
over its last sound after Stop: the words are kept, to be read before they're
sent. A browser without AudioWorklet records
with MediaRecorder and uploads, as Groq always does.

The audio thread's code is fetched when the box appears, not when someone taps
the microphone, so a slow connection can't cost them their first words. Until
the microphone is on, the box says "Starting the microphone". If live words
stop or never start, it says they come on Stop.

**Transport** (`recording.ts`, `listen.ts`, `contract.ts`). Sound goes as
tRPC mutations and words come back on a subscription, on a WebSocket of their
own with the page's own sign-in. Sends are numbered and one at a time, so a
slow connection makes them larger (two seconds at most) and never piles them
up. New words come with how far into the recording the engine had already
settled (`since`), so the browser knows they were said after that. The Home drops a recording the moment its subscription ends, and only the
sign-in that started one can add to it. `finish` says how much was sent, so a
recording with a hole in it is never taken as whole.

The browser keeps the whole recording until it has become text. If the live
connection can't be opened, or is lost, the recording goes on and is uploaded
once it's over. If that fails too, the person sees why and can try again or
discard it. Nothing retries by itself.

**The recognizer** (`recognizer.ts`). One engine, one model in memory and one
open stream, shared by everything on this computer. Work goes in this order:
the open stream, finished dictations, files. Each dictation keeps its whole
recording until it's done, so losing the stream never loses words: the text
comes from the recording instead. That happens when

- the helper crashes or stops answering (it's started again),
- this computer can't keep up with live text,
- a finished dictation has waited 5 seconds, or a file 60.

If the whole recording then reads as silence, the words the person watched
appear are kept, to be read before they're sent.

Live text is read in steps, each with some sound before and after it. Small
steps show words sooner. Wide ones take under a third of the computing. The
recognizer takes the smallest step that this computer, by its last measured
speed, can manage in 70% of its time. Until it has measured that, it starts
small on a graphics chip and wide on a processor. If it falls behind anyway,
the next recordings take the wide step, and after that no live words, for an
hour. It may only have been busy, so a slow measurement is dropped after ten
minutes too.

A second person speaking at the same time isn't live. Their text comes when
they stop, and the first person gives up live words for it if it has to.

Each model has its own health (`manager.ts`). One that's damaged, or a
download that failed or is paused, never turns off one that works.

**The helper** (`engine.ts`). A Node process running the native engine and
nothing else, with none of Ri's environment or keys. Every request has a
deadline. A helper that misses one, or takes more than two seconds to give up
a cancelled one, live or not, is killed. Three crashes in a minute stop the retries until
the minute is up. It loads as someone reaches for the microphone, and leaves
after five quiet minutes with its memory.

**The box** (`src/hooks/use-voice-input.ts`). A chat's message box and New
chat's follow one set of rules for what the words do and when they're sent
(`src/hooks/use-spoken-draft.ts`), with the same controls
(`src/components/voice/speak-controls.tsx`), so a change to either reaches
both. With auto-send on, the message
goes once, with what was typed and said, after the finished words are in.
Cancel ends all of it, and nothing that arrives later is used. A recording that ended without the person (a lost microphone,
the 20 minute limit, browser speech that stopped by itself) or that they had
to retry waits in the box to be read, with the reason under it. Auto-send
never moves the keyboard: someone typing in another field stays there. With a
file still uploading, the message goes once that's done, unless the person
goes back to the box. An upload that fails, before or after the words are in,
leaves the sending to them. Up and Down don't bring back sent messages while
someone speaks, since the words belong to the draft they started in.

Going back into the box after Stop, by hand or by keyboard, takes the message
back (`takenBack`), also when Enter asked for it to be sent. The finished words
still go in, and Enter or Send sends it. A
wrong word is easiest to see just then, and half a correction can't be unsent.

A message that can't be sent goes back in the box, where it's saved as a draft,
before anything written there since (`putBackDraft`). Until the person sends it,
auto-send stays out of it (`draftCameBack`), or it would go along with the next
words. The mark belongs to the draft and not to the box, since the box can be
closed by then.

In New chat, sending is starting the chat. Auto-send does it when the words are
in. With no agent picked it opens the list of agents and leaves the words in
the box, and Start is the person's. Start and Enter while speaking end the
recording and start once the last words are in. Open waits until nobody is
speaking, since it starts a chat without the message. Closing New chat keeps
what was said in its draft. What a recording has to say about itself never
moves Stop, which is where the finger already is.

Using any control in New chat while the words or a file are on their way takes
the message back, as going into the box does (`takeBack` in `launch-modal.tsx`).
It can change where the chat goes, so a start that was already decided would go
to the old agent while the list is open. Voice's own controls are left out
(`data-voice-control`): switching Auto-send, or a second tap on Stop, says
nothing about the message. ⌥↩ opens Browse without reaching the box or a button,
so it takes the message back itself.

The draft belongs to what New chat was opened for (`launcherDraftKey`): a task, a
pull request, an agent, or nothing yet. It doesn't follow the agent picked, which
would swap that agent's draft in over the words and lose a file on its way up.

New chat closes before the Home has answered. A start that's then refused puts
everything back (`putBack` in `start-execution.ts`): the message in New chat's
draft, and the agent, model, computer and attached context for the next time it
opens on that draft (`returnLaunch`). When the chat was made and only its first
message failed, the message goes in that chat's box, with the attached context
written out, since that box has no chips for it.

A start can fail here and still have reached the Home, when only its answer was
lost. So what comes back keeps the ids it was sent with (`LaunchAttempt`), and
asking for exactly the same again uses them: the Home finds the chat and message
it has instead of doing the work twice. Any change makes it a new chat. Until a
start is answered this page has the only copy, so a reload asks first
(`carryInput`).

Two things are left as they are. Two starts from the same draft that both fail
come back as one, in order, with the picks of the last. And the mark that holds
auto-send back lasts until a reload, in the window where the send failed. After
that it's a draft like any other, in plain sight in the box.

A page has one microphone, and one box it belongs to (`speaking` in
`use-voice-input.ts`). Starting in a second box ends the first, at once and
without Stop's quarter second for a last word, and its words are kept there to
be read. Without that, a note spoken into Quick
Capture would also go to the chat behind it. An app's screen can ask Ri to
listen too (`ri/dictate`, [connected apps](connected-mcp-apps.md)). Its panel is
one more box, except that closing it discards what was said, since the words
have nowhere else to go.

A box moves between chats, and closes with its view. That ends a recording
still going, as Stop does, so a microphone is never on out of sight and
nothing said is lost. It stays with the chat it was said in (`kept`). The words
so far are in that chat's draft already (`placed`), and the rest go at the end
of it when they come (`wordsAfter`). A recording that can't be read says that
the rest of it is what's missing (`failedPartly`). If they can't
be had, a message says so. Coming back sooner takes up the same attempt, never a new one.
If it failed, coming back shows why and offers to try again. It's never sent
by itself after that. Until it's text it goes with the page, so leaving the
page asks first. Hiding the window doesn't. Quick Capture keeps
its own, and closing it works the same way.

What can be spoken to is one answer from the Home, shared by the whole page
(`use-voice-providers.ts`). How the chosen model listens is worked out from it
in the same step as the choice, so the last one never gets the sound. Until
there's an answer, and Ri knows what the person chose, nothing can be recorded.

**Words in the draft** (`src/lib/voice/spoken-draft.ts`). Spoken words are
ordinary text in the draft, and everything in it can be edited while more of
them come. The rules know nothing about an editor. The message box
(`src/components/chat/editor/dictation.ts`) and plain text boxes like Quick
Capture's (`src/hooks/use-spoken-text.ts`) both follow them:

- **New words go after the last ones,** wherever the cursor is.
- **What's typed at the end keeps its place in time.** Words show up about a
  second after they're said. Someone who types a name mid-sentence hasn't seen
  the last words before it yet. Those still go in front of the name, and what
  they say next goes behind it. That's what `since` is for.
- **Nothing lands inside a word being written.** Letters added to the last
  word, or a last word erased to be typed again, are a correction to it, and
  new words wait behind it.
- **The finished text changes only words nobody touched.** It's compared word by word with what
  was heard. A word the person changed, and one they deleted,
  stays as they left it. What was heard is the start of the same recording, so
  words the finished text has after it are new and always go in. Matching the
  two from both ends instead once took the first sentence's full stop for the
  last one's, and lost the sentences between them (`differences`). A heard word
  that's gone counts for more there than two new ones. Counting them the same
  took a new word in front of a corrected last word for that word, and then put
  the last word in again behind the correction.
- **The cursor goes along with the words** only for someone who isn't writing:
  it was at the end of them, nothing was typed there for a second, and no `@`
  or `/` menu is open. A selection never grows.
- **The box scrolls with the words,** unless the person scrolled up or was
  busy further up in the last three seconds.
- **Undo while speaking** takes back what the person did, never words that
  arrived. Afterwards, one undo takes out all that was said. Only in the
  message box: a plain text box has the browser's undo, which forgets
  everything when its text is set.
- **A phone's keyboard keeps the word it's putting together.** Android's builds
  every word letter by letter, and changing a plain text box under it makes it
  write the word twice. There, new words wait until the word is done, or
  nothing was typed for a second. The message box's editor (ProseMirror)
  already keeps such a word apart.
- **Cancel takes out what was said,** corrections included. It leaves what was
  typed after it or put between it, like a file. One undo in the message box brings it back.

A model that shows nothing until the end puts its text in once, by the same
rules. Until then a note at that place says it's coming (`data-voice-note`),
drawn there without being part of the draft.

**Files** (`decoder.ts`, `assets/audio-decoder/`). FFmpeg's audio parts, built
to one WebAssembly file that runs everywhere Node does, in a process of its
own with a time and a size limit. It reads M4A, MP3, Ogg, WebM, WAV, FLAC,
AIFF, CAF, AMR and WMA. One recording saved 17 ways gave the same words each
time. Files can be an hour long. They're cut where it's quiet into
pieces of up to five minutes, since memory grows with the length of a piece.

**Names and terms** (`spelling.ts`). The person's list, up to 100, with how
each is heard if that's different. The engine takes the names as a vocabulary when
it reads finished audio, which nudges it toward them. Fixed rules then settle spacing, hyphens and capitals, and
swap what was heard for what was meant. They run on the Home over local and
Groq text alike. The list is never sent to Groq, and the browser's speech
doesn't use it.

## Parakeet V3 skips speech

Given a recording that starts or ends in the middle of a word, V3 sometimes
returns nothing, or drops whole sentences. It isn't the engine: the same
clips fail the same way in every runtime version and backend tried, and in
the ONNX build Ri used before. Of 70 dictations stopped mid-speech, 3 lost
words, and of 70 that began mid-speech, 12.

`missed-speech.ts` compares the words' times with the sound. Where there's a
second and a half of speech and no words, that stretch alone is read again,
up to three ways, and the best reading is kept. After it, none of the 140
lost words. Silence, noise, hum, music and typing still give no text.

Files use V3 when it's there, then the model the person chose. Having chosen
anything but Groq, a file never goes to Groq either (`pickProvider`).

## What it promises, on purpose

- **A lost connection or microphone keeps the recording,** to finish or try
  again.
- **A recording that starts or stops mid-word is checked for skipped speech.**
  Of the 140 cut recordings above, none lost words. Leaving out silence
  before reading them, with no such check, lost a fifth or more of the words
  in 11.
- **Two people can speak at once.**
- **Leaving a chat ends the recording and keeps the words,** so nothing is
  recorded out of sight.
- **Words can be corrected while they're coming.** Ri follows each word by its
  place in the draft, not by comparing texts.

Not there yet: a choice of microphone, and a retry on the processor when a
graphics chip fails. Two models stream many languages: Nemotron Streaming 3.5
(28, with more errors) and Nemotron Labs Unified (25, with listed error rates
near V3's). The second could one day be the only model Ri needs. It hasn't been
tried here.

## Models

| | Unified English | V3 |
|---|---|---|
| Id | `local/parakeet-unified-en-0.6b` | `local/parakeet-tdt-0.6b-v3` |
| File | Q8 GGUF, 731 MB | Q8 GGUF, 740 MB |
| License | NVIDIA Open Model License | CC BY 4.0 |

`model.ts` pins each to one revision, size and SHA-256. A download can be
paused and resumed. It's used only once its hash matches, by renaming a
finished folder into place, so a model that worked keeps working until the new
one is whole. `RI_SPEECH_MODEL_FIXTURE` gives the checks a folder with both.

## Platforms

| | Engine | Small step | Wide step |
|---|---|---|---|
| macOS, Apple silicon | Metal | 0.56 s | 3.12 s |
| macOS, Intel | Processor | 1.04 s | 3.12 s |
| Linux x64 and arm64, glibc 2.27 or later | Processor | 1.04 s | 3.12 s |
| Windows x64 | Processor | 1.04 s | 3.12 s |

- **Windows on ARM and Linux with musl have no build.** Settings says so and
  offers the other choices. transcribe.cpp publishes no Windows ARM64
  library, and Ri has no Windows ARM64 installer.
- **Windows needs Microsoft's C++ runtime,** which a new PC may not have, so
  packaging puts its three files beside the engine
  (`copySpeechCppRuntime`). The check fails if they load from anywhere else.

## Measurements

The same audio through both engines, on a Mac mini (M4, 32 GB). "Before" is
the ONNX build of V3 that Ri shipped until 2026-12, on the processor. "Lost"
counts recordings missing a fifth or more of their words.

| Words wrong | Before | V3 now | Unified English |
|---|---|---|---|
| 70 single English sentences (LibriSpeech) | 2.51% | 2.00% | 1.87% |
| 70 English dictations of several sentences, 22 min | 9.34%, 6 lost | 1.52%, 0 lost | 1.40%, 0 lost |
| 70 German sentences (FLEURS) | 11.03%, 2 lost | 6.03%, 0 lost | |
| 70 Spanish sentences (FLEURS) | 3.74%, 0 lost | 3.26%, 0 lost | |
| 67 French sentences (FLEURS) | 9.40%, 0 lost | 7.47%, 0 lost | |

The same English recordings as live text, before the last pass over the whole
recording. "Computing" is how many times each second of sound is read, with
what's around it:

| Step (before, step, after) | Sentences | Dictations (35) | Computing |
|---|---|---|---|
| 5.6 s, 1.04 s, 1.04 s | 2.00% | 1.30% | 7.4 |
| 5.6 s, 2.08 s, 1.04 s | 2.13% | 1.18% | 4.2 |
| 2.8 s, 2.08 s, 1.04 s | 2.32% | 1.18% | 2.8 |
| 2.8 s, 3.12 s, 1.04 s (the wide step) | 2.13% | 0.95% | 2.2 |

From a WAV file to its text, the median of three rounds:

| | Before | V3 now | Unified English |
|---|---|---|---|
| 5 seconds, engine not running | 1500 ms | 295 ms | 279 ms |
| 5 seconds | 220 ms | 131 ms | 122 ms |
| 30 seconds | 1327 ms | 512 ms | 450 ms |
| 9 minutes | 26.2 s | 8.8 s | 8.0 s |
| The helper's own memory, after 5 seconds | 1.7 GB | 0.24 GB | 0.19 GB |
| After 9 minutes | 1.9 GB | 0.34 GB | 0.32 GB |

The new engine also maps the model file, 0.7 GB more in memory that macOS can
take back. These need the graphics chip to be free: with other work on it,
the same steps took up to ten times as long.

Speaking 27 seconds to Unified English (`desktop/voice-engine-smoke.ts`), no
word wrong anywhere. The runners are virtual machines with four cores, of
which the helper uses two, so most computers do better:

| | First words | Text after Stop | Live to the end | 27 s from a file | Memory |
|---|---|---|---|---|---|
| Mac mini, M4 | 1.6 s | 0.4 s | Yes | 0.4 s | 0.26 GB and the model |
| Linux x64 runner | 4.4 s | 0.5 s | Yes | 1.9 s | 1.2 GB |
| Windows x64 runner | 4.9 s | 1.2 s | Yes | 4.4 s | 1.1 GB |
| Linux arm64 runner | 5.3 s | 2.8 s | Yes | 8.2 s | 1.1 GB |
| Intel Mac runner, 2018 | 8.3 s | 24 s | No | 25 s | 1.1 GB |

The first words include loading the model, and a first recording on a
processor takes wide steps. "No" means live words stopped partway and the text
came after Stop. With small steps only, live words stopped partway on the
Windows and Linux arm64 runners too, and the text took 6 to 8 seconds after
Stop.
The Apple silicon runner passes the same check, but its graphics chip is a
virtual one, so its times aren't a Mac's.

A 20 minute recording on the Mac mini stayed live throughout, only ever added
words, was done 0.3 s after Stop, and left the helper at 0.29 GB.

## Checks

- `pnpm vitest run src/lib/stt src/lib/voice` needs no model. The assembled
  path (a real browser, microphone, WebSocket and editor, with a stand-in
  engine) is `voice-path.browser.test.ts`. Typing, correcting and composing
  with a keyboard while words arrive is `dictation.browser.test.ts`, and the
  rules alone, with hundreds of random orders of typing and speaking, are
  `spoken-draft.test.ts`. Starting a chat by speaking is
  `launch-voice.browser.test.ts`, and one that couldn't start, typed or
  spoken, is `launch-failed.browser.test.ts`.
- `desktop/voice-engine-smoke.ts` runs both real models from a package or
  this checkout: live at speaking speed, a crash and a freeze
  mid-recording, cancel, and its times and memory. `voice.yml` runs it on all five platforms when speech
  code changes. The desktop, alpha and release builds run it on what they
  packaged.
- `desktop/voice-smoke.ts` speaks a recording into the packaged app.
- `voice.yml` also rebuilds the audio decoder from FFmpeg's source and
  compares it with the committed file.

None of these is a real voice, a real microphone or a phone.

## Later

- Vulkan on Linux and Windows, once it's been tested on real graphics cards.
- Windows on ARM, once there's a build of the engine for it.
- Live text for more languages needs a model that streams them.
