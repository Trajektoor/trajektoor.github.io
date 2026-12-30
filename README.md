# Commonplace

A personal feed of snippets from your own books and articles, and of your own pictures.

## Put it online (once, on a computer)

1. Sign in at github.com and create a new **public** repository, for example `commonplace`.
2. In the empty repository choose **uploading an existing file**, then drag in everything from this folder, including the `vendor` folder. Press **Commit changes**.
3. Open **Settings → Pages**. Under **Branch** choose `main` and `/ (root)`, then press **Save**.
4. After a minute or two the app is at `https://YOUR-NAME.github.io/commonplace/`.

## Put it on your iPhone

Open that address in Safari, tap **Share**, then **Add to Home Screen**. Always open the app from that icon: its library is separate from the one in Safari.

## What is stored where

GitHub only holds the app. Your texts, images and reading history stay on the device you add them on. Never upload your books to the repository: it is public.

To fill the library on a computer, open the same address there, add your books, press **Save library file**, send the file to your phone (AirDrop, iCloud Drive or email), and use **Open library file** in the app. Opening a library file adds to what is there; it does not replace it.

## The text format

A `.cptext` file is plain text: a short heading, then the book with a blank line between paragraphs. `##` marks a chapter heading and `{{page 12}}` the start of a page. Any text editor can open it.

Posts are never stored as edited copies. The app only remembers where in the text each one starts and ends.

## Included libraries

pdf.js (Apache 2.0), JSZip (MIT), Mozilla Readability (Apache 2.0), Tesseract.js with English and Estonian data (Apache 2.0), and the fonts Literata and Instrument Sans (SIL Open Font License 1.1).
