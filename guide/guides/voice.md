---
title: Voice
description: Talk to Ri instead of typing, with speech recognition on your own computer, in the cloud, or in your browser.
---

Saying a thought is faster than typing it, especially on a phone. Tap the microphone in any chat to speak your message, or in **New chat** to say what you want done. **Speak** in Quick Capture does the same for a thought you want to keep.

## The first time

Ri needs a speech model before it can listen. The setup card offers two on [your first run](/docs/getting-started/first-run), and so does the microphone the first time you tap it:

- **English** shows your words while you speak.
- **25 languages** is for speaking another language, or switching between them. Your words appear when you stop. It knows Bulgarian, Croatian, Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish, and Ukrainian.

Click **Download** beside the one you want. It takes a few minutes on most connections. You can close the card and keep working, and the microphone shows how it's going. When it's done, tap the microphone and speak.

This works from your phone too. The model goes on the computer that runs your Ri, so you only do it once for all your devices.

If your language isn't there, tap **See other ways** for the rest of the choices below.

## Choose how speech becomes text

To change it later, open **Voice** in **Settings** and pick a **Default model**:

| Model | Where your audio goes | Languages | What it needs |
| --- | --- | --- | --- |
| **Parakeet Unified English** | Stays on the computer that runs your Ri. | English | A 731 MB download |
| **Parakeet V3** | Stays on the computer that runs your Ri. | 25, listed above | A 740 MB download |
| **Groq Whisper** | Groq's servers. | Many | A Groq API key |
| **Browser** | Your browser's own speech recognition, which may send it to the browser's maker. | Depends on the browser | A browser that supports it |

If you speak English, choose Parakeet Unified English. It's the most accurate of the local ones for English, and the only one that shows your words while you speak. Parakeet V3 knows more languages and shows your words when you stop.

**Auto-send voice messages** sends your message as soon as you stop and your words are ready, instead of leaving it in the box for you to check.

## Speaking

Tap the microphone and speak. With Parakeet Unified English your words go into your message as you say them, about a second behind you on a fast computer and a few seconds on others.

You don't have to wait until you're done to fix something. While you speak you can:

- **Correct a word.** Tap it and type. New words keep going to the end, never into the middle of what you're writing, and your cursor stays where you put it.
- **Type instead of saying it.** A name or a link is often easier to type. Type it at the end and keep talking, and your next words go after it. If your words are running a few seconds behind, give them a moment to catch up first, or some may land on the wrong side of it.
- **Keep typing anywhere else** in the message, or attach a file.

Tap stop when you're done. You see **Transcribing…** or **Finishing…** for a moment while Ri listens to the whole recording once more, which can fix a word it got wrong. Whatever you corrected or typed stays the way you left it. To stop and send in one step, press Enter.

If you go back into the message after you stop, it waits for you to send it, so nothing goes out while you're fixing a word. Press Enter or tap send when it's right.

If you don't like how it came out, undo in a chat takes out everything you said in one step and leaves what you typed.

With the other models your words appear when you stop. You can type while you speak with those too.

**Cancel** stays in the same place the whole time. Tap it while recording or transcribing and what you said comes out of the message again, along with your corrections to it. What you typed yourself stays.

Opening another chat while you speak turns the microphone off, just like stop. Your words stay in the draft of the chat you said them in, the last ones join them there, and they wait for you to read and send. They're part of that draft from then on, so **Cancel** no longer takes them out. Closing **New chat** or Quick Capture works the same way. There's one microphone, so if you start speaking in a second place, the first one stops and keeps its words.

In **New chat**, auto-send starts the chat when you stop. If you haven't picked an agent yet, Ri asks for one and keeps your words in the box until you click **Start**. **Start** works while you speak too: it stops the recording, waits for your last words, and starts the chat. If you change the agent, the model, or anything else while your last words or a file are on their way, Ri waits for you to click **Start**, so the chat never starts with the old choice.

You can talk to an app too, if it has a button for it. See [Talk and take photos in an app](/docs/concepts/apps#talk-and-take-photos-in-an-app).

A recording can be 20 minutes long. Ri warns you in the last minute, then stops and keeps what you said.

With auto-send on, Ri sends everything in the box, what you typed and what you said, once. If a recording ends without you, because the microphone was unplugged, your browser stopped listening, or the 20 minutes ran out, your words wait in the box for you to check. If a photo or file is still uploading, Ri waits for it and sends everything together. If the upload fails, your message stays in the box. A message that couldn't be sent comes back to the box too, and Ri won't send it along with your next words by itself.

## When something goes wrong

If your words can't be turned into text, because the connection dropped or the model had a problem, Ri keeps the recording and says so. Click **Try again**, or **Discard** to let it go. Words that were in your message already stay there. The recording lives in that page only, so it's gone if you close or reload it.

If the computer can't keep up while you speak, new words stop appearing. The box says so, and the rest of them arrive when you stop, in front of anything you typed at the end in the meantime. Nothing you said is lost.

## Local speech

Local speech keeps your audio on your computer. Tap the microphone to get your first model, or click **Download** beside one under **Speech on this computer** in the Voice settings. Ri starts using the first one by itself. If you add the other, click **Use** to switch to it. There's nothing else to install. You can pause a download and carry on later, and Ri checks the file before using it. Have about 1 GB of disk free for each model.

It works on Macs, Linux, and Windows PCs with an Intel or AMD processor. Macs with Apple silicon are fastest, since they use the graphics part of the chip. Others use the processor, so words arrive a few seconds behind you. An older computer may show them only when you stop, and can take as long as you spoke to write them down. The model leaves memory after five quiet minutes.

If Settings says Ri has a new speech engine, download a model again. The one you have was made for the old engine. Ri removes it once the new one is in place, or you can remove it there.

**Allow automatic Groq fallback** sends audio to Groq when you haven't chosen a model and local speech can't be used, if you've set a Groq key. A model you picked yourself never switches to another.

If you already run a Parakeet speech server, give its address in **Runtime setup**, under **Updates**.

## Your words

Names and unusual words are where speech recognition slips. Under **Your words** in the Voice settings, add how a word is spelled and, if it helps, what Ri hears instead, like "Rye" for "Ri". Ri fixes them in every transcript from a local model or Groq. The list stays on your computer and is never sent to Groq. Browser speech doesn't use it.

## Audio files

Attach an M4A, MP3, WAV, Ogg, WebM, FLAC, or other audio file to a message, and Ri gives your agent the transcript. Local speech reads files up to an hour long. If you have Parakeet V3, Ri uses it for files, since it knows the most languages. Files follow the same rule as speaking: if you chose a model on your computer, they're never sent to Groq.

## Groq

Get an API key from Groq, then enter it as the **Groq API key** in **Settings**, under **Updates**, in **Runtime setup**. It takes effect when Ri restarts.

## On your phone

When you speak on your phone, the sound goes to the computer that runs your Ri, and your words come back as you talk. The microphone needs your Ri's HTTPS address. Keep Ri open while you speak, since phones turn the microphone off for apps in the background. See [Your phone and other devices](/docs/getting-started/devices).
