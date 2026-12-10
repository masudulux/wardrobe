# Wardrobe · Cloth Tracker

Track which house (Uttara or Panthopath) each piece of clothing is in. Static web app, no server.
Data syncs to your own Google Drive (folder **Cloth Tracker**: `clothes.json` + one JPEG per item).
Works offline and can be added to your phone's home screen.

## 1. Host it (free)

**Option A: GitHub Pages**
1. Create a public repository on GitHub, e.g. `wardrobe`, and upload every file in this folder.
2. Repository → Settings → Pages → Source: *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. Your app is at `https://<your-username>.github.io/wardrobe/`.

**Option B: Netlify Drop**
1. Go to https://app.netlify.com/drop and drag this folder in.
2. You get a URL like `https://something.netlify.app`.

## 2. Create a Google client ID (about 10 minutes, once)

1. Open https://console.cloud.google.com/ and create a project (e.g. "Wardrobe").
2. APIs & Services → Library → search **Google Drive API** → Enable.
3. Google Auth Platform (OAuth consent screen) → Get started: app name "Wardrobe", your email,
   Audience **External**. Under Audience → Test users, add your own Gmail address.
4. Clients → Create client → type **Web application**.
   Under **Authorized JavaScript origins** add your host's origin only, without a path:
   - GitHub Pages: `https://<your-username>.github.io`
   - Netlify: `https://something.netlify.app`
5. Copy the client ID (ends in `.apps.googleusercontent.com`).

## 3. Connect

Open the app → Settings (gear) → paste the client ID → **Sign in with Google**.
The app only gets access to files it creates itself (`drive.file` scope), never the rest of your Drive.

Repeat the sign-in on each phone or laptop you use; they all share the same wardrobe.

Google signs you out of the app after about an hour. When the top pill says **Tap to sync**, tap it
and changes made in the meantime are uploaded. You can keep using the app while it says that.

## 4. Add to home screen

- iPhone (Safari): Share → Add to Home Screen.
- Android (Chrome): menu → Add to Home screen / Install app.

## How to use

- **I'm at** switch: set the house you are in. New items default to it, and bag/laundry items move back to it.
- **Search**: type any part of a name, category or note.
- **Tap an item** → one big button moves it to the other house. Undo appears for 5 seconds.
- **Pack a bag**: long-press an item (or tap the list icon) to select several, then *Pack in bag* or *Move to …*.
  When you arrive, open the **In bag** tab and tap *Unpack all*.
- **Laundry**: same idea, with the Laundry tab.
- **Categories**: add, rename or remove in Settings.
- **Backup**: Settings → Export JSON.

## Files

| File | Purpose |
| --- | --- |
| index.html | Page structure |
| styles.css | All styling (colour tokens at the top) |
| app.js | App logic, local storage, Google Drive sync |
| sw.js | Offline support |
| manifest.webmanifest, icon* | Home-screen app icon and name |
