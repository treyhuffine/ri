# Symbols

File and folder icons by Miguel Solorio, used by `src/lib/file-icons.ts`. They're
kept here so that installing and building Ri never depends on a download.

Source: https://github.com/miguelsolorio/vscode-symbols at
`66465133fff9acfcac18cfa5c02749dca243c62b`
License: [MIT](./LICENSE)

`manifest.json` holds the parts of the theme's `symbol-icon-theme.json` that Ri
reads, with icon paths relative to this folder. The icons are unmodified, except
that the pictures inside `cursor.svg`, `folder-cursor.svg` and `folder-redis.svg`
are scaled down to 128 pixels. They were up to 2000, for icons drawn at 24.
