const express = require('express');
const multer = require('multer');
const { ZipArchive } = require('archiver');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
// Use a fixed PIN via `PIN=123456 npm start`, otherwise a new one is generated on every start.
const PIN = process.env.PIN || String(crypto.randomInt(100000, 1000000));

/* ---------- Temporary storage ---------- */
const PREFIX = 'image-drop-';

// Remove folders left behind by a crash or force-quit of an earlier run.
try {
  for (const entry of fs.readdirSync(os.tmpdir())) {
    if (entry.startsWith(PREFIX)) {
      fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true });
    }
  }
} catch {}

const UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));

let cleanedUp = false;
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  try {
    fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  } catch {}
}
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try {
    process.on(sig, () => {
      console.log('\nShutting down and deleting all uploaded images...');
      process.exit(0);
    });
  } catch {} // some signals do not exist on every OS
}

/* ---------- Helpers ---------- */
function cleanName(name) {
  // multer/busboy reads filenames as latin1; convert back to UTF-8 when that is what was sent
  let decoded = Buffer.from(name, 'latin1').toString('utf8');
  if (decoded.includes('\uFFFD')) decoded = name;
  const safe = path
    .basename(decoded)
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .slice(0, 150);
  return safe || 'image';
}

const STORED = /^([a-f0-9]{12})__(.+)$/;

function listFiles() {
  return fs
    .readdirSync(UPLOAD_DIR)
    .map((stored) => {
      const m = STORED.exec(stored);
      if (!m) return null;
      const stat = fs.statSync(path.join(UPLOAD_DIR, stored));
      return { id: m[1], name: m[2], stored, size: stat.size, time: stat.mtimeMs };
    })
    .filter(Boolean)
    .sort((a, b) => b.time - a.time);
}

function findById(id) {
  if (!/^[a-f0-9]{12}$/.test(id)) return null;
  return listFiles().find((f) => f.id === id) || null;
}

function uniqueName(name, used) {
  if (!used.has(name)) {
    used.set(name, 1);
    return name;
  }
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let n = used.get(name) + 1;
  let candidate = `${base} (${n})${ext}`;
  while (used.has(candidate)) candidate = `${base} (${++n})${ext}`;
  used.set(name, n);
  used.set(candidate, 1);
  return candidate;
}

/* ---------- Auth (PIN + session cookie) ---------- */
const sessions = new Set();
const attempts = new Map(); // ip -> { count, lockedUntil }
const MAX_ATTEMPTS = 5;
const LOCK_MS = 60 * 1000;

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function requireAuth(req, res, next) {
  const sid = parseCookies(req).sid;
  if (sid && sessions.has(sid)) return next();
  res.status(401).json({ error: 'PIN required' });
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

/* ---------- App ---------- */
const app = express();
app.disable('x-powered-by');

app.post('/login', express.json(), (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { count: 0, lockedUntil: 0 };

  if (Date.now() < a.lockedUntil) {
    return res.status(429).json({ error: 'Too many wrong attempts. Try again in a minute.' });
  }

  const ok = crypto.timingSafeEqual(sha(req.body?.pin ?? ''), sha(PIN));
  if (!ok) {
    a.count += 1;
    if (a.count >= MAX_ATTEMPTS) {
      a.count = 0;
      a.lockedUntil = Date.now() + LOCK_MS;
    }
    attempts.set(ip, a);
    return res.status(401).json({ error: 'Wrong PIN' });
  }

  attempts.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.add(token);
  res.cookie('sid', token, { httpOnly: true, sameSite: 'strict', maxAge: 12 * 60 * 60 * 1000 });
  res.json({ ok: true });
});

// Lets you check from a phone whether the server is reachable at all.
app.get('/ping', (req, res) => res.type('text').send('Image Drop is reachable. Now open the main page.'));

// The page itself is public (it only shows a PIN prompt); all data routes below need the PIN.
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) =>
      cb(null, `${crypto.randomBytes(6).toString('hex')}__${cleanName(file.originalname)}`),
  }),
  fileFilter: (req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
});

app.post('/upload', requireAuth, upload.array('images'), (req, res) => {
  res.json({ saved: req.files.length });
});

app.get('/api/images', requireAuth, (req, res) => {
  res.json(listFiles().map(({ id, name, size, time }) => ({ id, name, size, time })));
});

app.get('/files/:id', requireAuth, (req, res) => {
  const f = findById(req.params.id);
  if (!f) return res.sendStatus(404);
  const full = path.join(UPLOAD_DIR, f.stored);
  if (req.query.download) return res.download(full, f.name, { dotfiles: 'allow' });
  res.sendFile(full, { dotfiles: 'allow', maxAge: '1h' });
});

app.get('/download-all', requireAuth, (req, res) => {
  const files = listFiles();
  if (!files.length) return res.status(404).send('No images yet');

  res.attachment('images.zip');
  const archive = new ZipArchive({ store: true }); // photos are already compressed
  archive.on('error', (err) => {
    console.error('Zip error:', err.message);
    res.destroy();
  });
  archive.pipe(res);

  const used = new Map();
  for (const f of files.slice().reverse()) {
    archive.file(path.join(UPLOAD_DIR, f.stored), { name: uniqueName(f.name, used) });
  }
  archive.finalize();
});

app.delete('/api/images/:id', requireAuth, (req, res) => {
  const f = findById(req.params.id);
  if (!f) return res.sendStatus(404);
  fs.rmSync(path.join(UPLOAD_DIR, f.stored), { force: true });
  res.json({ ok: true });
});

app.delete('/api/images', requireAuth, (req, res) => {
  for (const f of listFiles()) fs.rmSync(path.join(UPLOAD_DIR, f.stored), { force: true });
  res.json({ ok: true });
});

// Basic error handler (e.g. aborted uploads)
app.use((err, req, res, next) => {
  console.error(err.message);
  if (!res.headersSent) res.status(500).json({ error: 'Server error' });
});

/* ---------- Start ---------- */
app.listen(PORT, '0.0.0.0', () => {
  // Collect LAN addresses and rank them, so the QR code points at the real Wi-Fi/Ethernet adapter
  // and not at a virtual one (WSL, Docker, VirtualBox, VPN ...).
  const VIRTUAL = /vbox|virtualbox|vmware|vmnet|vethernet|wsl|hyper-v|docker|br-|veth|virbr|tailscale|zerotier|utun|tun\d|tap\d|loopback|bluetooth/i;
  const found = [];
  for (const [ifname, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      const virtual = VIRTUAL.test(ifname);
      let rank = 3;
      if (a.address.startsWith('192.168.')) rank = 0;
      else if (a.address.startsWith('10.')) rank = 1;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) rank = 2;
      found.push({ url: `http://${a.address}:${PORT}`, ifname, virtual, rank: rank + (virtual ? 10 : 0) });
    }
  }
  found.sort((x, y) => x.rank - y.rank);
  const urls = found.map((f) => f.url);

  console.log('\n  Image Drop is running\n');
  console.log(`  On this computer:  http://localhost:${PORT}`);
  for (const f of found) {
    console.log(`  On your network:   ${f.url}   [${f.ifname}]${f.virtual ? '  <- probably a virtual adapter' : ''}`);
  }
  console.log(`\n  PIN: ${PIN}\n`);
  console.log(`  Uploads are stored in: ${UPLOAD_DIR}`);
  console.log('  They are deleted when you stop the server (Ctrl+C).\n');

  if (urls.length) {
    try {
      require('qrcode-terminal').generate(urls[0], { small: true });
      console.log(`  Scan to open ${urls[0]} on your phone`);
    } catch {}
    console.log('  Blank page on the phone? Open  ' + urls[0] + '/ping  there to test the connection.');
    console.log('  If /ping does not load either, try the other addresses above, make sure the phone is');
    console.log('  on the same Wi-Fi (not mobile data or a guest network), and allow Node.js in your firewall.\n');
  } else {
    console.log('  No network address found. Are you connected to Wi-Fi or Ethernet?\n');
  }
});
