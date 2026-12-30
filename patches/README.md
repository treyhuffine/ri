# agentex: whether an AI tool is signed in

`@agentex__agent@0.0.64.patch` has two parts. Each goes when Ri moves to an agentex version that has it.

- **Codex:** any one-shot run whose log or answer mentioned signing in came back as `auth_required`, even when Codex had answered. An MCP server of the person's that isn't signed in logs that on every run, so a new Ri said a working Codex wasn't signed in. Only a run that failed is looked at now, without the lines about MCP servers. Why it failed is read from where `codex exec` puts it, inside `turn.failed`, so a key OpenAI refused is a sign-in problem and not "Codex exited with code 1", and a run that reconnected and finished isn't a failed one. It's in agentex from 0.0.65. `src/lib/harness/codex-signed-in.test.ts` fails without it.
- **Every tool:** a sign-in check that couldn't find out says `unknown` instead of `disconnected`, so a slow or broken check never reads as a sign-out. Not in agentex yet.

# macOS signing traversal

`@electron__osx-sign@1.3.3.patch` applies existing signing ignore rules before
walking a directory. Upstream applies them after discovering every binary,
which walks Ri's excluded Node dependency graph and exhausts file descriptors
on the hosted Mac runner. The ignored runtime files are still sealed into the
app signature and checked against Ri's runtime manifest.

`desktop/signing-walk.test.ts` verifies that ignored trees are never inspected
and that ordinary native files are still discovered. Remove this patch after
an upstream release supports pruning ignored directories during traversal.

# tar long symlink targets

`tar@7.5.22.patch` makes a GNU long-link (`K`) record or a PAX `linkpath` win over the header's own linkname field, as tar already does for `path`. tar 7.5.22 (and 7.5.23) applies the pending extended header and then overwrites `linkpath` with the header block's field. `sqfs2tar` writes a symlink target of 100 characters or more as a `K` record followed by a header with an empty linkname, so the strict parser in `desktop/release-artifacts.mjs` rejected the Linux AppImage's long `.next-desktop/node_modules` links with "linkpath required", and the v0.1.0 release build stopped. A PAX archive kept only the first 100 characters of a long target.

The patch changes the four files the package can load: the minified `dist/esm/index.min.js` and `dist/commonjs/index.min.js` that its exports point at, and the matching `header.js` sources. `desktop/tar-long-links.test.ts` builds archives the way `sqfs2tar` and PAX writers do and checks the full target comes through. Remove the patch once tar ships the fix and those tests pass without it.
