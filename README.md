# Image Drop

A tiny self-hosted web app for moving images from your phone (or any other device) to your computer over your local network. No cloud, no accounts, no app to install on the phone: you run a small server on your desktop and open its address in a browser.

Everything is **temporary by design**. Uploaded images live in a temp folder and are deleted the moment you stop the server.

## Features

- Upload **multiple images at once** from a phone, tablet, or another computer
- Works in any modern browser; on phones the picker offers the camera and the photo library
- Drag and drop on desktop
- Per-file upload progress
- Gallery with thumbnails that **updates automatically** when someone else uploads
- Download a **single image** or **everything as one `.zip`**
- Delete single images or clear everything
- **PIN protected**: a random 6-digit PIN is generated on every start (or set your own)
- **Nothing is kept**: all images are wiped when the server stops
- Terminal **QR code** so you can open the page on your phone by scanning it
- No build step, no database, no framework: one Node.js server and one HTML file

## Requirements

- [Node.js](https://nodejs.org) 18 or newer (developed and tested with Node 22)
- Your computer and the other devices on the **same Wi-Fi / network**

## Installation

```bash
git clone https://github.com/AbdullahSBSS/local-image-drop.git
cd image-drop
npm install
```

## Usage

Start the server:

```bash
npm start
```

The terminal shows the addresses, the PIN, and a QR code:

```
  Image Drop is running

  On this computer:  http://localhost:3000
  On your network:   http://192.168.1.23:3000   [Wi-Fi]

  PIN: 482913
```

1. On your phone (same Wi-Fi), scan the QR code or type the "On your network" address into the browser.
2. Enter the PIN.
3. Tap the upload area and choose one or more images.
4. On your computer, open `http://localhost:3000`, enter the PIN, and your images appear. Download them one by one or use **Download all (.zip)**.
5. Press **Ctrl+C** in the terminal to stop the server. All uploaded images are deleted.

> The browser may warn that the page is "not secure". That is expected: the app uses plain `http` on your local network. See [Security notes](#security-notes).

## Configuration

Both settings are optional environment variables.

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT`   | `3000`  | Port the server listens on |
| `PIN`    | random 6 digits | Fixed PIN instead of a new random one each start |

**macOS / Linux**
```bash
PIN=1234 PORT=3001 npm start
```

**Windows (cmd)**
```bat
set "PIN=1234" && set "PORT=3001" && npm start
```

**Windows (PowerShell)**
```powershell
$env:PIN="1234"; $env:PORT="3001"; npm start
```

## How it works

- The server (Node.js + Express) listens on `0.0.0.0`, so other devices on your network can reach it.
- Uploads are handled by [multer](https://github.com/expressjs/multer) and written to a fresh folder in your system's temp directory (`image-drop-XXXXXX`). There is no size limit besides your free disk space, and nothing has to be allocated in advance.
- Each file gets a short random ID prefix, so two photos with the same name (for example `IMG_0001.jpg` from two phones) never overwrite each other. In the zip, duplicate names get ` (2)`, ` (3)` and so on.
- The zip is streamed to the browser with [archiver](https://github.com/archiverjs/node-archiver), so it works for any number of images without building a big file in memory or on disk. Photos are already compressed, so the zip stores them without recompressing.
- On shutdown (Ctrl+C, `SIGTERM`, closing the terminal) the temp folder is deleted. If the process is force-killed, leftover folders from earlier runs are removed on the next start.
- Only files with an `image/*` type are accepted. Anything else is skipped.

## Project structure

```
image-drop/
├── package.json
├── server.js          # server: auth, upload, list, download, zip, cleanup
└── public/
    └── index.html     # the whole frontend (HTML, CSS, JS)
```

## API

All routes except `/login`, `/ping`, and the static page require the PIN session cookie.

| Method | Route | Description |
|--------|-------|-------------|
| `POST` | `/login` | Body `{ "pin": "123456" }`, sets a session cookie |
| `POST` | `/upload` | Multipart form, field name `images` |
| `GET` | `/api/images` | List uploaded images (JSON) |
| `GET` | `/files/:id` | View an image (`?download=1` to download) |
| `GET` | `/download-all` | All images as `images.zip` |
| `DELETE` | `/api/images/:id` | Delete one image |
| `DELETE` | `/api/images` | Delete all images |
| `GET` | `/ping` | Plain-text reachability check (no PIN needed) |

## Security notes

This is built for a trusted home or office network, not for the internet.

- **Do not expose it to the internet** (no port forwarding). It uses plain `http`, so the PIN and images are not encrypted in transit. Anyone who can sniff your local network traffic could read them.
- Access requires the PIN. After 5 wrong attempts from the same address, further attempts are blocked for one minute. Sessions last 12 hours or until the server restarts.
- Because a new PIN is generated on every start, an old session or an old PIN stops working after a restart.
- Everything is deleted on shutdown, but a deleted file is only removed from the file system in the normal way (not securely wiped).

## Troubleshooting

**The page is blank or never loads on my phone**

1. Type the address from the terminal into the phone's browser yourself, starting with `http://`, and add `/ping` at the end. If you see "Image Drop is reachable", the connection works.
2. If `/ping` does not load, try the other addresses listed in the terminal. Virtual adapters (WSL, Docker, VirtualBox, VPN) can show up there and are marked as such.
3. Make sure the phone is on the **same Wi-Fi** as the computer: not mobile data, and not a guest network. Guest networks usually block devices from reaching each other.
4. Allow Node.js through your firewall for **private networks** (Windows asks the first time you start the server).

**"Not secure" warning in the browser**
Expected for `http` on a local network. Choose to continue to the site.

**Port already in use**
Start it on another port, for example `PORT=3001 npm start`.

**HEIC photos from an iPhone show no thumbnail in Chrome or Firefox**
They upload and download fine, but only Safari can display HEIC. To get JPEGs, go to *Settings → Camera → Formats → Most Compatible*.

**Large uploads stop on my phone**
Keep the screen on until the upload finishes; a locked phone can pause the browser.

## Limitations

- Not meant for more than a few users at once
- No HTTPS
- Images are not resized or converted
- The list of images and the PIN live in memory only (by design)
