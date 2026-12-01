// Banana Math Game - backend (Node.js built-ins only, Node 18+)
// AI DISCLOSURE: first draft generated with Claude (Anthropic), then reviewed/modified by me.
// Banana API (third-party web service): https://marcconrad.com/uob/banana/doc.php
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const DB = path.join(__dirname, 'data.json');
const db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : { users: {} };
const save = () => fs.writeFileSync(DB, JSON.stringify(db, null, 1));
// Difficulty levels: countdown seconds + points per correct answer (enforced server-side)
const LEVELS = { easy: { seconds: 15, points: 1 }, medium: { seconds: 30, points: 2 }, high: { seconds: 45, points: 3 } };
const sessions = {}; // sessionId -> { user, solution }

// ---- helpers ----
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex'); // salted password hashing
const send = (res, code, obj, headers = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
};
const readBody = req => new Promise(resolve => {
  let b = '';
  req.on('data', c => (b += c));
  req.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve({}); } });
});
const getCookies = req => Object.fromEntries(
  (req.headers.cookie || '').split(';').filter(Boolean).map(c => c.trim().split('=')));

const server = http.createServer(async (req, res) => {
  const sid = getCookies(req).sid;
  const session = sessions[sid];

  // ---- static front-end ----
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  // ---- virtual identity: register / login / logout ----
  if (req.method === 'POST' && (req.url === '/api/register' || req.url === '/api/login')) {
    const { username, password } = await readBody(req);
    if (!username || !password || password.length < 6)
      return send(res, 400, { error: 'Username and password (min 6 chars) required' });
    if (req.url === '/api/register') {
      if (db.users[username]) return send(res, 409, { error: 'User already exists' });
      const salt = crypto.randomBytes(16).toString('hex');
      db.users[username] = { salt, hash: hash(password, salt), score: 0 };
      save();
    }
    const u = db.users[username];
    if (!u || u.hash !== hash(password, u.salt)) return send(res, 401, { error: 'Invalid credentials' });
    const id = crypto.randomBytes(24).toString('hex');
    sessions[id] = { user: username, solution: null };
    return send(res, 200, { user: username, score: u.score },
      { 'Set-Cookie': `sid=${id}; HttpOnly; SameSite=Strict; Path=/` }); // session cookie
  }
  if (req.url === '/api/logout') {
    delete sessions[sid];
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Max-Age=0; Path=/' });
  }

  // everything below needs a logged-in session
  if (!session) return send(res, 401, { error: 'Not logged in' });

  if (req.url === '/api/me') return send(res, 200, { user: session.user, score: db.users[session.user].score });

  // ---- interoperability: call the external Banana REST/JSON service ----
  if (req.url.startsWith('/api/question')) {
    const level = new URL(req.url, 'http://x').searchParams.get('level');
    if (!LEVELS[level]) return send(res, 400, { error: 'Invalid difficulty' });
    try {
      const r = await fetch('https://marcconrad.com/uob/banana/api.php?out=json');
      const data = await r.json();               // { question: <image url>, solution: <digit> }
      session.solution = data.solution;          // solution stays on the server (anti-cheat)
      session.level = level; session.startedAt = Date.now();
      return send(res, 200, { image: data.question, seconds: LEVELS[level].seconds, points: LEVELS[level].points });
    } catch (e) { return send(res, 502, { error: 'Banana API unreachable' }); }
  }

  if (req.method === 'POST' && req.url === '/api/answer') {
    const { answer } = await readBody(req);
    if (session.solution === null) return send(res, 400, { error: 'No active question' });
    const L = LEVELS[session.level];
    const late = Date.now() - session.startedAt > (L.seconds + 2) * 1000; // server-side timer check (2s network grace)
    const correct = !late && Number(answer) === Number(session.solution);
    const solution = session.solution;
    session.solution = null;
    if (correct) { db.users[session.user].score += L.points; save(); }
    return send(res, 200, { correct, late, solution, points: correct ? L.points : 0, score: db.users[session.user].score });
  }

  if (req.url === '/api/leaderboard') {
    const top = Object.entries(db.users).map(([u, v]) => ({ user: u, score: v.score }))
      .sort((a, b) => b.score - a.score).slice(0, 5);
    return send(res, 200, top);
  }
  send(res, 404, { error: 'Not found' });
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`Game running at http://localhost:${port}`));