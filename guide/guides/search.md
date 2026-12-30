---
title: Search
description: Ri finds your tasks, notes, and captures by what they mean as well as by their words, with a model that runs on your own computer.
---

You rarely remember the exact words you wrote. Search by meaning finds "Book the dentist" when you type "teeth cleaning", and "Renew the lease" when you ask about the apartment. Your agents use the same search when they look for context, so they find what you meant too.

Ri searches two ways at once, by meaning and by keyword, and puts the records both ways find first. Exact words still work exactly.

## It sets itself up

There's nothing to turn on and no key to add. The first time your Ri starts, it downloads a model, EmbeddingGemma from Google, about 210 MB, in the background. Until the download finishes, search uses keywords. Then Ri reads each of your tasks, notes, and captures once to index it, newest first, and keeps the index current as you work. A change you make is searchable by meaning within seconds.

The model runs on the computer that runs your Ri, so your records never leave it for search, and it costs nothing. Ri checks the download before using it, and keeps it out of your backups, since it can always be downloaded again.

To see where things stand, open **Settings**, then **Search**. It says whether search is using meaning yet, how the download is going, and how many records are indexed.

## Choose what indexes your records

In **Settings**, under **Search**, pick one of these. Switching indexes every record again in the background. Keyword search keeps working while it does, and search by meaning covers more records as the indexing goes.

### On this computer

Free and private. The model downloads by itself when you pick it, and only the one you use is kept.

Settings lists every model Ri can run, most accurate first. The order comes from a test on real tasks: searches that describe a task without using its words, and how often each model found the right one. Each row shows its speed and accuracy as dots, the way Voice shows its models, plus the languages it reads, its download, and how much memory it uses.

| Model | Languages | Download | Good for |
| --- | --- | --- | --- |
| **EmbeddingGemma 300M** (recommended) | 100+ | 210 MB | The best all-round choice. |
| **Harrier 0.6B** | Many | 400 MB | As good, but several times slower and needs about twice the memory. |
| **Qwen3 Embedding 0.6B** | 100+ | 1.1 GB | As good, but needs about 3 GB of memory and is the slowest. |
| **EmbeddingGemma 2** | 100+ | 350 MB | Google's newer EmbeddingGemma, under the Apache license. Close behind, and slower. |
| **Granite Embedding English r2** | English | 160 MB | Half the memory of EmbeddingGemma, and nearly as good. |
| **Arctic Embed L v2** and **M v2** | Many | 590 and 330 MB | Many languages, more memory. |
| **Granite Embedding Small English r2** | English | 55 MB | Small and quick. |
| **Harrier 270M** | Many | 365 MB | A smaller Harrier. |
| **BGE Small** | English | 35 MB | The lightest and fastest, for older computers. It reads the first 400 or so words of each record. |
| **Nomic Embed Text v1.5** | English | 130 MB | Widely used, and the same model Ollama offers. |
| **GTE ModernBERT** | English | 150 MB | English text. |
| **BGE-M3** | 100+ | 590 MB | Many languages, about 2 GB of memory. |
| **Granite Embedding 97M Multilingual r2** | 200+ | 140 MB | The smallest that reads many languages. |

Every model reads about the first 1,500 words of each record, except BGE Small. Keyword search always covers the whole thing.

Macs with Apple silicon, Windows, and Linux on Intel or ARM processors all run them. A model loads when there's something to index or search, and unloads after five quiet minutes. Intel Macs can't run them, so on an Intel Mac search uses keywords unless you pick a service.

### With an API key

Use a model from a service you have an account with. Pick it, paste your API key, and Ri checks that it works before switching. Each service links to the page where you get a key.

| Service | To know |
| --- | --- |
| **OpenAI** | About 2 cents per million tokens with the small model. |
| **Google Gemini** | Has a free tier. On it, Google may use what you send to improve its products. |
| **Voyage AI** | Specialists in search. The first 200 million tokens are free. |
| **Jina AI** | About 5 cents per million tokens with the small model. |
| **Mistral** | Needs a paid plan or prepaid credits. |

With a service, the text of each task, note, and capture is sent to it to be indexed, and each search sends what you typed. Choose one you trust with that. Ri keeps each key you give it, locked on your computer, so you can switch back without entering it again.

### Another provider

Any other service that offers the OpenAI embeddings API works too, including ones you run yourself, like Ollama or LM Studio, and services like OpenRouter. Choose **Another provider** and give its address, the model's name, and an API key if it needs one.

## Teams

A team searches by keyword. Search by meaning runs in each person's own Ri, over their own records.
