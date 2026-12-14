# 🔥 EmberChat

A Discord-like website: **servers + text channels, group chats, direct messages,
friending (requests/accept/remove), profile pictures, display-name & bio & status
customization, 7 themes, and profile decorations/banners** — built to feel instant
(no frameworks, no external requests, messages append only).

## Run it (works right away)

```
node server.js
```

Nothing to install — the server uses only Node.js built-ins (Node 18+).

Open:
- This computer: `http://localhost:3000`
- Phones/computers **on the same Wi-Fi**: `http://<your-computer-IP>:3000` (printed when it starts)

Each person picks a **username** (no password). That name is their identity:
profiles, friends, and servers are looked up by it, so using the same name on
another device brings everything back.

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
> - No passwords by design (like the username-only login). Don't treat usernames
>   as secret/private accounts. For a serious public launch, add real auth
>   (e.g. Firebase/Supabase) and rate-limiting.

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
| Themes | 🎨 button / Settings → 7 themes (Dark, Light, Purple, Ocean, Sunset, AMOLED, Forest) |
| Decorations & banners | ⚙️ Settings → gold/rainbow/fire/ice rings, sparkles, hearts, crown + banner gradients |
| Typing indicators, delete own messages, emoji picker, unread badges | Built in |

Click any avatar/name anywhere to open that person's profile card.
