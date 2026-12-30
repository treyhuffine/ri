---
title: Send backups to cloud storage
description: Add Backblaze, Cloudflare R2, Amazon S3, or another computer as a place for backups, which works on a server with no cloud drive app.
---

A cloud drive app like iCloud or Dropbox is the easiest way to get backups off your computer. See [Back up your Ri](/docs/guides/backups). A server usually has no such app, and some people want a copy in storage they control. For both, add cloud storage as a place.

Ri reaches cloud storage through rclone, a free tool that works with almost every storage service. Setting it up takes about fifteen minutes, and you can add as many as you like.

You can also ask your agent: "Set up my Ri backups to go to Backblaze." It can follow this page with you. You still create the storage account and its keys yourself.

## How it works

Each night Ri uploads the backup to your storage along with every other place, and keeps the newest 7 there, or the number you choose for that place, removing older ones itself. If an upload fails, the other places still get the backup, and Ri tells you which one missed it and why.

A backup is a full copy of your Home, sign-ins included. Keep the bucket private. If you don't want the storage service to be able to read your backups, encrypt them first. The last section shows how.

## 1. Install rclone

| Computer | Command |
| --- | --- |
| Mac | `brew install rclone` |
| Linux | `sudo apt install rclone`, or your system's package manager |
| Windows | `winget install Rclone.Rclone` |

## 2. Make storage for the backups

Pick one. Each needs an account with the service and a key that only reaches the backups.

**Backblaze B2**

1. Make a Backblaze account and open B2 Cloud Storage.
2. Create a private bucket, with a name like my-ri-backups.
3. Under Application Keys, add a key that can reach that bucket only. Copy its keyID and applicationKey. Backblaze shows the second one only once.

**Cloudflare R2**

1. In your Cloudflare dashboard, open R2 and create a bucket.
2. Under Manage R2 API Tokens, create a token with Object Read and Write on that bucket. Copy its Access Key ID, its Secret Access Key, and your account's S3 endpoint.

**Amazon S3**

1. Create a bucket in the S3 console, and leave Block all public access on.
2. In IAM, create a user that can reach that bucket only, and create an access key for it. Copy the access key ID and the secret.

**Another computer over SSH**

The other computer needs SSH turned on and room for the backups. Check you can sign in from this computer without a password: `ssh you@other-computer`.

## 3. Connect rclone to it

Run `rclone config`. Choose `n` for a new remote, name it `backups`, and pick your storage from the list:

| Storage | Choose |
| --- | --- |
| Backblaze B2 | Backblaze B2 |
| Cloudflare R2 | Amazon S3 Compliant Storage Providers, then Cloudflare R2 |
| Amazon S3 | Amazon S3 Compliant Storage Providers, then Amazon Web Services |
| Another computer | SSH/SFTP |

Paste the keys when it asks, and keep the suggested answers for everything else. Then check it works. `rclone lsd backups:` lists your buckets, or the folders on the other computer.

Keep a copy of the keys somewhere other than this computer, like a password manager. To restore on a new computer, you set up rclone there the same way. Repeat steps 2 to 4 for each storage service you want backups in.

## 4. Add it as a place

Open **Settings**, then **Backups**, and click **Add a place**, then **Cloud storage**. Pick the remote you named in step 3, type your bucket's name (or a folder on the other computer), and add it.

In a terminal, `ri backup add --cloud backups:my-ri-backups` does the same, with your bucket's name after the colon.

Now click **Back up now**. When it's done, the place shows the backup. If the upload failed, it shows what rclone said. Ri only removes its own backups there, so a bucket you also use for other things is safe, though one just for backups is tidier.

## Restore from cloud storage

Copy a backup down, then restore it as usual. On a new computer, set up rclone with step 3 first.

```sh
rclone copy "backups:my-ri-backups/My Ri (3f9a1c)/ri-20261208-033004" ~/ri-20261208-033004
```

The backup sits inside your Home's own folder in the bucket, like `backups:my-ri-backups/My Ri (3f9a1c)/ri-20261208-033004`. `rclone lsd` on the bucket lists those folders. Then follow the steps under Restore from a backup in [Back up your Ri](/docs/guides/backups).

## Encrypt everything before it leaves

To make your backups unreadable to the storage service, put an rclone crypt remote in front of the storage:

1. Run `rclone config` again. Make a new remote named `secret`, of type Encrypt/Decrypt a remote, with `backups:my-ri-backups` as the remote to encrypt.
2. Choose a password, and keep it in a password manager. Without it, these backups can't be opened.
3. Add `secret:` as a place, instead of `backups:my-ri-backups`.

To restore, copy from `secret:` the same way, and rclone decrypts it as it copies.
