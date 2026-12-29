# Hosting a team

How `ri team create` sets a team up, how people reach it, and how to get back in if every sign-in is lost. This is the detail behind the user guide's [Teams](../guide/concepts/teams.md) page. It used to be in the README.

## Create it

```bash
ri team create --root "$HOME/family-team"
```

The command prepares the team's folder, starts its background service on a free HTTPS port, and opens owner setup in your browser. The team keeps running after Terminal closes. Your personal Home at `~/ri` stays separate.

It also offers to install local certificate trust. That's optional. Choose No to skip it, or approve the administrator dialog if one appears. If trust is skipped, fails, or is canceled, setup still opens, and the browser may warn about the local address. Run the same command later to try again.

Owner setup needs the full printed `/join#setup=…` link. The team's base address alone shows "This team is being set up" until the form is finished.

In the browser, name the team and yourself. Your name is what the team sees on your work. It doesn't create a personal Home, and a personal Home you connect later uses the same member. Older commands with `--name` still prefill the team name.

Running the command again resumes an interrupted setup with the same team and data. Once the team has an owner, it opens the existing team. If a foreground `ri start` is running for this team, stop it with Ctrl-C first.

## Give it an address

Choose how people reach the team in **Settings → Team address** before you invite them. There are two ways, and neither is picked for you:

- **Use an HTTPS address** of your own. This turns off automatic Beamd reconnects.
- **Use Beamd**, which gives the team an address made from its prefix.

### The Beamd prefix

Setup suggests a prefix from the team's name, such as `team-acme`. Save it, edit it, or decide later. Saving it reserves nothing and connects to nothing. Beamd checks that it's free when you connect, supplies the rest of the address, and Ri shows the full result.

Once connected, the server keeps that address open and reopens it each time it starts. A failed change leaves the saved address as it was. Older generated prefixes such as `ri-team-dvcy` end in a short ID to avoid collisions, and keep working until you choose another.

### Links and address changes

Invitations, **Sign in on another device**, and **Connect to My Ri** show a link only after the team's remote address checks out. If it's missing or offline, owners are sent to address setup and other members are told to contact an owner.

After an address change, make new links. Personal Homes may need to reconnect at the new address. The old tunnel is left running for anyone still using it, but only the new one is kept up across restarts.

A local link opens only on the computer hosting the team, until the team has an HTTPS address people can reach.

## Connect your own Ri

1. Finish owner setup, then choose **Connect to My Ri** in the sidebar or **Settings → Your account**. If the team needs an address, owners can set one up right there, and the sign-in link is made when it's ready.
2. In your personal Ri, open **Settings → Teams**, paste the link, and select **Connect** within 15 minutes.

The link keeps your existing membership and doesn't ask for your name again. Your personal Home checks the team's certificate itself, so accepting a browser warning doesn't make an untrusted localhost link work there.

## If you lose every sign-in

Ownership lives in the team's database, not in a browser. The single-use setup link creates the owner and signs that browser in. Connecting your personal Home adds a separate sign-in for the same owner. Losing the first browser removes neither.

While you still have a sign-in, **Settings → You → Sign in on another device** makes a link for a new browser. If every sign-in is gone, run this on the computer hosting the team and open the link it prints:

```bash
RI_ROOT="$HOME/family-team" ri team owner-sign-in
```

It recovers the existing owner without adding a member. If there are several owners, find your member ID with `ri team status` and pass `--member <id>`.

## Scripts and debugging

- `--no-open` prints the setup link without opening a browser or changing certificate trust.
- `--no-start` prepares the folder without starting the service.
- `--trust-local` allows the certificate trust installation without asking.
- `ri service start`, `ri team setup-link`, and `ri tls trust` do single steps.
- `RI_ROOT="$HOME/family-team" ri start --port 4300` runs the team in the foreground.
