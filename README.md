# 🔥 EmberChat

A chat website in its own style (dark **galaxy** default theme, chat bubbles):
**servers + text channels, group chats, direct messages, friending
(requests/accept/remove), profile pictures, display-name & bio & status
customization, 8 themes, and profile decorations/banners** — built to feel instant
(no frameworks, no external requests, messages append only).

## Run it (works right away)

```
node server.js
```

Nothing to install — the server uses only Node.js built-ins (Node 18+).

Open:
- This computer: `http://localhost:3000`
- Phones/computers **on the same Wi-Fi**: `http://<your-computer-IP>:3000` (printed when it starts)

Each person **signs up with a username + password** (6+ characters). Passwords
are stored only as PBKDF2 hashes (Node `crypto`, per-user salt) server-side, and
each device gets a 30-day session token after login — sessions are stored hashed
in `data.json`, so server restarts/spin-downs don't log devices out. Logout /
change-password live in the app. Logins are rate-limited. Your profile, friends,
and servers follow your account to any device.

## Let people on OTHER WiFis / other networks chat with you

A website only exists wherever it's hosted, so put this folder on a free host
that runs Node — everyone then opens the same public link from any network.
The server listens on `0.0.0.0:$PORT` (`process.env.PORT`, default 3000), which
is exactly what Render/Railway/Fly expect.

### Option A — temporary public link right now (Cloudflare Quick Tunnel, no account)

While `node server.js` is running on your machine, in a second terminal:

```
cloudflared tunnel --url http://localhost:3000
```

It prints a public `https://…trycloudflare.com` link — share that. Anyone on
any Wi-Fi/device can open it and chat with you as long as your computer and
this server stay on. (The link changes every time you restart the tunnel.)
Download `cloudflared` from https://github.com/cloudflare/cloudflared/releases
if you don't have it. A domain you own can use a named tunnel instead:
`cloudflared tunnel create emberchat` + a public hostname route.

### Option B — permanent free hosting (Render)

1. Push this `emberchat/` folder (`server.js`, `package.json`, `public/`) to a
   GitHub repository (repo root = this folder, or set Root Directory to it).
2. [render.com](https://render.com) → sign up → **New → Web Service** → connect
   that repo.
3. Settings: **Build Command** = *(leave empty)*, **Start Command** =
   `node server.js`, **Instance Type** = Free. Render sets `PORT` automatically.
4. Deploy — you get `https://emberchat-xxxx.onrender.com`. Share that link;
   anyone, anywhere, can open it. Check it's alive any time at `…/health`.

### Option C — Railway / Fly / any VPS

- **Railway:** `railway up` in this folder (or deploy from GitHub); start
  command `node server.js`. Railway gives you a public `*.up.railway.app` link.
- **Fly.io / VPS:** `fly launch` (or just run `node server.js` with `PORT`
  set by the host / your systemd or PM2 config), then open the assigned
  `https://` hostname.

> The same-WiFi link (`http://<your-IP>:3000`, printed at startup) only works
> for devices on your network — Options A/B/C are what make other WiFis work.

> Notes:
> - Free tiers may "sleep" and reset — data is saved to `data.json` next to
>   `server.js` on your own machine/VPS; on ephemeral hosts it resets on redeploy.
> - Auth is built in (hashed passwords + persistent hashed sessions + login
>   rate-limiting) — use a password you don't reuse for banking/email.
> - **Keeping accounts/chats across redeploys:** Render's free disk is wiped on
>   every redeploy, which reset `data.json` (accounts included). Set a free
>   [Neon](https://neon.tech) Postgres database instead: create a project, copy
>   its connection string, and add it to the host as env var
>   `DATABASE_URL=postgresql://…` — the server then stores everything in
>   Postgres (table `ember_state`, created automatically) and redeploys no
>   longer wipe accounts, chats, or logins. Without `DATABASE_URL` it falls
>   back to local `data.json`.

## Features

| Feature | Where |
|---|---|
| Servers + channels | `+` button in the left rail → Create server; `+` by TEXT CHANNELS |
| Join other servers | Same `+` button → "Join an existing server" |
| Group chats | Home sidebar **Group chats +** → tick people → Create |
| Direct messages | Friends list → 💬, or click anyone online in a server |
| Friending | Home → **Add Friend** (type their username) → they Accept under Pending |
| Profile pictures | ⚙️ Settings → Upload picture (auto-resized to stay fast) |
| Name customization | ⚙️ Settings → Display name, bio, status |
| Themes | 🎨 button / Settings → 8 themes (🌌 Galaxy default, Dark, Light, Purple, Ocean, Sunset, AMOLED, Forest) |
| Accounts | Sign up / Log in on the start screen · 🚪 to log out · 🔐 in Settings to change password |
| Reactions | Hover a message → ❤️ opens the reaction menu (❤️🔥😂😮👏🚀👀); click a pill to toggle yours |
| Search, replies & pins | 🔎 in the chat header searches every conversation and jumps to results · ↩ on a message quotes it in your reply · 📌 pins/unpins (header **Pins** lists them) |
| 🛡️ Audit log | Owner-only: `/audit` in chat shows recent bans/timeouts/purges/IP-bans/deletions with who/when |
| Ctrl+K palette | Press **Ctrl+K** anywhere and jump to any server/channel/DM/friend by typing its name |
| Images & GIFs | 🖼️ button, drag-and-drop, or paste (Ctrl+V) an image · **GIF** button searches GIFs · pasting a GIF/image link plays it inline · click an image to enlarge |
| 🛡️ Mod commands (owner only) | The `sho` account is owner/admin (server-enforced). Just type in chat like Discord: `/timeout @user 43m`, `/ban @user`, `/unban`, `/untimeout`, `/kick`, `/purge 93` (deletes the last 93 messages in the current chat), `/deleteaccount @user` — durations `90s`, `43m`, `1h`, `1h30m`, `2d`. Usernames with spaces work too: `/timeout @Mary Jane 43m`. The owner can also delete anyone's specific message (hover 🛡️ Delete), and anyone can delete their own account in Settings → Danger zone. **IP bans:** `/ipban @user` or `/ipban 1.2.3.4`, `/unbanip …` — blocks that IP at the page, WebSocket, and login (real client IP via `X-Forwarded-For` behind proxies; banning your own/shared IP is refused to prevent lockout). Type `/help` in chat for the list. Change the owner in `ADMIN_USERS` in `server.js` |
| Decorations & banners | ⚙️ Settings → gold/rainbow/fire/ice rings, sparkles, hearts, crown + banner gradients |
| Typing indicators, delete own messages, emoji picker, unread badges | Built in |

Click any avatar/name anywhere to open that person's profile card.
