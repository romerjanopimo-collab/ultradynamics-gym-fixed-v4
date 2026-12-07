/* Ultradynamics Gym: HTML + CSS + JavaScript, with SQL running in the browser (sql.js / SQLite). */
const CONFIG = {
  planPrices: { Basic: 1200, Plus: 2200, Elite: 3800 }, // pesos per month
  accounts: {                                           // REPLACE with your real details
    'GCash':         { 'Account name': 'Ultradynamics Gym', 'GCash number': '09XX XXX XXXX' },
    'Maya':          { 'Account name': 'Ultradynamics Gym', 'Maya number': '09XX XXX XXXX' },
    'Bank Transfer': { 'Bank': 'BDO', 'Account name': 'Ultradynamics Gym', 'Account number': '0000 0000 0000' }
  },
  // SHA-256 of the staff password. Default password is "changeme".
  adminHash: '057ba03d6c44104863dc7361fe4578965d1887360f90a0895882e58a6248fc86'
};

const GOALS = ['Build strength', 'Lose weight', 'Improve fitness', 'Learn boxing'];
const DB_KEY = 'ultradynamics_db_v1';

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(email)) BETWEEN 3 AND 120),
  phone         TEXT CHECK (phone IS NULL OR length(trim(phone)) <= 30),
  password_hash TEXT NOT NULL,
  salt          TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS signups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  email      TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(email)) BETWEEN 3 AND 120),
  phone      TEXT CHECK (phone IS NULL OR length(trim(phone)) <= 30),
  plan       TEXT NOT NULL DEFAULT 'Plus' CHECK (plan IN ('Basic','Plus','Elite')),
  goal       TEXT NOT NULL CHECK (length(trim(goal)) BETWEEN 1 AND 60),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS IX_signups_created_at ON signups (created_at);
CREATE INDEX IF NOT EXISTS IX_signups_user_id ON signups (user_id);

CREATE TABLE IF NOT EXISTS payments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  signup_id    INTEGER NOT NULL UNIQUE REFERENCES signups(id) ON DELETE CASCADE,
  method       TEXT NOT NULL CHECK (method IN ('GCash','Maya','Bank Transfer')),
  amount       NUMERIC NOT NULL CHECK (amount > 0),
  reference_no TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(reference_no)) BETWEEN 6 AND 40),
  proof        TEXT,
  status       TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Verified','Rejected')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (method, reference_no)
);
CREATE INDEX IF NOT EXISTS IX_payments_status ON payments (status);
`;

let db;
let SQL_ENGINE;
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const peso = n => '₱' + Number(n || 0).toLocaleString('en-PH');
const toB64 = u8 => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
const sha256 = async t => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))]
  .map(x => x.toString(16).padStart(2, '0')).join('');

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load ' + src));
    document.head.appendChild(s);
  });
}

// Fetch WASM bytes directly and verify the 4-byte WebAssembly magic header (00 61 73 6d)
// so an HTML 404/SPA fallback ("<!DO...") is rejected immediately instead of crashing compile.
async function fetchValidWasm(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = await res.arrayBuffer();
  const hdr = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  if (hdr.length < 4 || hdr[0] !== 0x00 || hdr[1] !== 0x61 || hdr[2] !== 0x73 || hdr[3] !== 0x6d) {
    throw new Error(`Invalid WASM binary returned by ${url} (received HTML/non-WASM response)`);
  }
  return buf;
}

/* ---------- database helpers ---------- */
async function initDb() {
  const cdns = [
    'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/',
    'https://cdn.jsdelivr.net/npm/sql.js@1.8.0/dist/',
    'https://unpkg.com/sql.js@1.8.0/dist/'
  ];

  // Try CDNs first so SPA static servers ("serve -s") never return index.html for missing local files
  if (typeof initSqlJs !== 'function') {
    const scriptSources = [...cdns.map(b => b + 'sql-wasm.js'), './sql-wasm.js'];
    for (const src of scriptSources) {
      try {
        await loadScript(src);
        if (typeof initSqlJs === 'function') break;
      } catch (e) {
        console.warn(e.message);
      }
    }
  }

  if (typeof initSqlJs !== 'function') {
    throw new Error('Could not load sql-wasm.js from any source.');
  }

  let wasmBinary = null;
  let lastErr;
  const wasmUrls = [...cdns.map(b => b + 'sql-wasm.wasm'), './sql-wasm.wasm'];
  for (const url of wasmUrls) {
    try {
      wasmBinary = await fetchValidWasm(url);
      break;
    } catch (e) {
      lastErr = e;
      console.warn('WASM fetch skipped:', e.message);
    }
  }

  if (!wasmBinary) {
    throw lastErr || new Error('Could not download a valid sql-wasm.wasm binary.');
  }

  SQL_ENGINE = await initSqlJs({ wasmBinary });

  const saved = localStorage.getItem(DB_KEY);
  try {
    db = saved ? new SQL_ENGINE.Database(fromB64(saved)) : new SQL_ENGINE.Database();
  } catch (e) {
    console.warn('Corrupted local DB, initializing fresh database.', e);
    db = new SQL_ENGINE.Database();
  }

  // Create tables first so foreign key references in migrations never fail
  db.exec(SCHEMA);

  // Safe migration for legacy databases created before user_id existed
  const cols = all('PRAGMA table_info(signups)');
  if (cols.length && !cols.some(c => c.name === 'user_id')) {
    db.run('ALTER TABLE signups ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
    db.run('CREATE INDEX IF NOT EXISTS IX_signups_user_id ON signups (user_id)');
  }

  db.run('PRAGMA foreign_keys = ON;');
  persist();
}

function persist() {
  try {
    localStorage.setItem(DB_KEY, toB64(db.export()));
  } catch (e) {
    alert('Browser storage is full. Please delete old sign-ups or receipts in the staff dashboard.');
  }
  db.run('PRAGMA foreign_keys = ON;'); // db.export() resets PRAGMA flags in sql.js
}

function all(sql, params = []) {
  const st = db.prepare(sql);
  try {
    st.bind(params);
    const out = [];
    while (st.step()) out.push(st.getAsObject());
    return out;
  } finally {
    st.free();
  }
}

function run(sql, params = []) {
  db.run(sql, params);
  persist();
}

const lastId = () => Number(all('SELECT last_insert_rowid() AS id')[0].id);

/* ---------- accounts (sign up / log in) ---------- */
const uid = () => Number(localStorage.getItem('ud_uid')) || 0;
const me = () => {
  const id = uid();
  if (!id) return null;
  const user = all('SELECT id, name, email, phone, created_at FROM users WHERE id = ?', [id])[0] || null;
  if (!user) localStorage.removeItem('ud_uid');
  return user;
};
const randSalt = () => toB64(crypto.getRandomValues(new Uint8Array(16)));

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(salt), iterations: 100000 }, key, 256);
  return [...new Uint8Array(bits)].map(x => x.toString(16).padStart(2, '0')).join('');
}

const safeNext = n => /^[a-z0-9_-]+\.html(\?[a-z0-9_=&%-]+)?(#[a-z0-9_-]+)?$/i.test(n || '') ? n : 'account.html';
const nextParam = () => new URLSearchParams(location.search).get('next');

function renderNav() {
  const el = $('#navauth');
  if (!el) return;
  const u = me();
  el.innerHTML = u
    ? `<a class="l" href="account.html">Hi, ${esc(u.name.split(' ')[0])}</a><a class="l" href="#" id="lo">Log out</a>`
    : `<a class="l" href="login.html">Log in</a> <a class="btn sm" href="signup.html" style="margin-left:12px">Sign up</a>`;
  const lo = $('#lo');
  if (lo) lo.onclick = e => {
    e.preventDefault();
    localStorage.removeItem('ud_uid');
    location.href = 'index.html';
  };
}

function pageSignup() {
  if (me()) { location.href = safeNext(nextParam()); return; }
  $('#root').innerHTML = `<h2>Create your account</h2><div id="err"></div>
    <form class="f" id="sf">
      <input name="name" placeholder="Full name" required maxlength="80" autocomplete="name">
      <input name="email" type="email" placeholder="Email" required maxlength="120" autocomplete="email">
      <input name="phone" placeholder="Phone (optional)" maxlength="30" autocomplete="tel">
      <input name="password" type="password" placeholder="Password (at least 8 characters)" required minlength="8" autocomplete="new-password">
      <input name="confirm" type="password" placeholder="Confirm password" required autocomplete="new-password">
      <button class="btn" type="submit">Sign up</button>
    </form>
    <p class="note">Already have an account? <a href="login.html${esc(location.search)}">Log in</a></p>`;

  $('#sf').addEventListener('submit', async e => {
    e.preventDefault();
    const d = new FormData(e.target), err = $('#err');
    const fail = t => { err.innerHTML = `<div class="msg err">${esc(t)}</div>`; };
    const name = d.get('name').trim();
    const email = d.get('email').trim().toLowerCase();
    const phone = d.get('phone').trim();
    const pw = d.get('password');

    if (!name) return fail('Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Please enter a valid email.');
    if (phone && !/^[0-9+()\-\s]{5,30}$/.test(phone)) return fail('Please enter a valid phone number.');
    if (pw.length < 8) return fail('Password must be at least 8 characters.');
    if (pw !== d.get('confirm')) return fail('Passwords do not match.');
    if (all('SELECT id FROM users WHERE email = ?', [email]).length) {
      return fail('An account with that email already exists. Try logging in.');
    }

    const salt = randSalt();
    try {
      run(
        'INSERT INTO users (name, email, phone, password_hash, salt) VALUES (?,?,?,?,?)',
        [name, email, phone || null, await hashPw(pw, salt), salt]
      );
      localStorage.setItem('ud_uid', String(lastId()));
      location.href = safeNext(nextParam());
    } catch (ex) {
      console.error(ex);
      fail('Could not create your account. Please try again.');
    }
  });
}

function pageLogin() {
  if (me()) { location.href = safeNext(nextParam()); return; }
  $('#root').innerHTML = `<h2>Log in</h2><div id="err"></div>
    <form class="f" id="lf">
      <input name="email" type="email" placeholder="Email" required autocomplete="email">
      <input name="password" type="password" placeholder="Password" required autocomplete="current-password">
      <button class="btn" type="submit">Log in</button>
    </form>
    <p class="note">New here? <a href="signup.html${esc(location.search)}">Create an account</a></p>`;

  $('#lf').addEventListener('submit', async e => {
    e.preventDefault();
    const d = new FormData(e.target);
    const email = d.get('email').trim().toLowerCase();
    const u = all('SELECT * FROM users WHERE email = ?', [email])[0];
    const ok = u && (await hashPw(d.get('password'), u.salt)) === u.password_hash;
    if (!ok) {
      $('#err').innerHTML = '<div class="msg err">Wrong email or password.</div>';
      return;
    }
    localStorage.setItem('ud_uid', String(u.id));
    location.href = safeNext(nextParam());
  });
}

function pageAccount() {
  const u = me(), root = $('#root');
  if (!u) { location.href = 'login.html?next=account.html'; return; }

  const label = r => !r.pid
    ? ['Awaiting payment', 'Pending']
    : r.pstatus === 'Verified'
      ? ['Active', 'Verified']
      : r.pstatus === 'Rejected'
        ? ['Payment rejected', 'Rejected']
        : ['Payment under review', 'Pending'];

  const rows = all(
    `SELECT s.*, p.id AS pid, p.method, p.status AS pstatus
     FROM signups s
     LEFT JOIN payments p ON p.signup_id = s.id
     WHERE s.user_id = ?
     ORDER BY s.id DESC`,
    [u.id]
  );

  root.innerHTML = `<h2>My account</h2>
    <div class="c" style="max-width:480px">
      <h3>${esc(u.name)}</h3>
      <p>${esc(u.email)}${u.phone ? ' · ' + esc(u.phone) : ''}</p>
      <p class="note">Member since ${esc(u.created_at.slice(0, 10))}</p>
    </div>
    <h2 style="font-size:22px;margin-top:32px">My memberships</h2>
    ${rows.length ? `<div class="ov"><table>
      <tr><th>Date</th><th>Plan</th><th>Goal</th><th>Status</th><th></th></tr>
      ${rows.map(r => {
        const [t, c] = label(r);
        return `<tr>
          <td>${esc(r.created_at.slice(0, 10))}</td>
          <td>${esc(r.plan)} (${peso(CONFIG.planPrices[r.plan])})</td>
          <td>${esc(r.goal)}</td>
          <td><span class="tag ${c}">${t}</span></td>
          <td>${!r.pid || r.pstatus === 'Rejected' ? `<a class="btn sm" href="pay.html?id=${r.id}" data-pay="${r.id}">Pay now</a>` : ''}</td>
        </tr>`;
      }).join('')}
    </table></div>` : '<p class="note">You have not joined a plan yet.</p>'}
    <p style="margin-top:20px"><a class="btn" href="index.html#join">${rows.length ? 'Join another plan' : 'Choose a plan'}</a></p>`;

  root.addEventListener('click', e => {
    const b = e.target.closest('[data-pay]');
    if (b) sessionStorage.setItem('pay_id', b.dataset.pay);
  });
}

/* ---------- index.html: join form (needs an account) ---------- */
function pageIndex() {
  const f = $('#f'), msg = $('#msg'), u = me();
  if (!f) return;

  const draft = JSON.parse(sessionStorage.getItem('ud_join_draft') || 'null');
  if (draft) {
    if (draft.plan && f.elements.plan) f.elements.plan.value = draft.plan;
    if (draft.goal && f.elements.goal) f.elements.goal.value = draft.goal;
    sessionStorage.removeItem('ud_join_draft');
  }

  if (u) {
    f.querySelectorAll('[name=name],[name=email],[name=phone]').forEach(x => x.remove());
    $('#joinnote').innerHTML = `<p class="note">Joining as <b>${esc(u.name)}</b> (${esc(u.email)})</p>`;
  } else {
    $('#joinnote').innerHTML = `<div class="msg">Please <a href="login.html?next=index.html%23join">log in</a> or <a href="signup.html?next=index.html%23join">create an account</a> to complete your membership.</div>`;
  }

  f.addEventListener('submit', e => {
    e.preventDefault();
    const d = new FormData(f);
    if (d.get('website')) return;

    const plan = d.get('plan'), goal = d.get('goal');
    if (!u) {
      sessionStorage.setItem('ud_join_draft', JSON.stringify({ plan, goal }));
      location.href = 'login.html?next=index.html%23join';
      return;
    }

    const fail = t => { msg.className = 'msg err'; msg.textContent = t; };
    if (!CONFIG.planPrices[plan]) return fail('Please choose a plan.');
    if (!GOALS.includes(goal)) return fail('Please choose a goal.');

    try {
      run(
        'INSERT INTO signups (user_id, name, email, phone, plan, goal) VALUES (?,?,?,?,?,?)',
        [u.id, u.name, u.email, u.phone, plan, goal]
      );
      const signupId = lastId();
      sessionStorage.setItem('pay_id', String(signupId));
      location.href = `pay.html?id=${signupId}`;
    } catch (err) {
      console.error(err);
      fail('Could not save your request. Please try again.');
    }
  });
}

/* ---------- pay.html: GCash / Maya / bank transfer ---------- */
function shrink(file, max = 900) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.7));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
    img.src = url;
  });
}

function pagePay() {
  const root = $('#root');
  const urlId = Number(new URLSearchParams(location.search).get('id')) || 0;
  const id = urlId || Number(sessionStorage.getItem('pay_id')) || 0;
  if (id) sessionStorage.setItem('pay_id', String(id));

  const s = all('SELECT * FROM signups WHERE id = ?', [id])[0];
  if (!s) { location.href = 'index.html'; return; }

  const cu = me();
  if (s.user_id && (!cu || cu.id !== s.user_id)) {
    location.href = `login.html?next=${encodeURIComponent('pay.html?id=' + id)}`;
    return;
  }

  const amount = CONFIG.planPrices[s.plan] || 0;
  const render = (note = '', err = '') => {
    const pay = all('SELECT * FROM payments WHERE signup_id = ?', [id])[0];
    const head = `<h2>Complete your membership</h2><p><b>${esc(s.plan)}</b> plan · <span class="price">${peso(amount)}</span><small class="note"> first month</small></p>`;

    if (pay && pay.status !== 'Rejected') {
      root.innerHTML = `${head}
        ${note ? `<div class="msg">${esc(note)}</div>` : ''}
        <div class="msg">Payment status: <b>${esc(pay.status)}</b> (${esc(pay.method)}, ref ${esc(pay.reference_no)}).</div>
        <a class="btn" href="account.html">Go to my account</a>`;
      return;
    }

    const cards = Object.entries(CONFIG.accounts).map(([m, rows]) =>
      `<label class="c opt"><input type="radio" name="method" value="${esc(m)}" required style="width:auto"> <h3 style="display:inline">${esc(m)}</h3>` +
      Object.entries(rows).map(([k, v]) => `<p>${esc(k)}: <b>${esc(v)}</b></p>`).join('') + `</label>`
    ).join('');

    root.innerHTML = `${head}
      ${pay ? '<div class="msg err">Your last payment was rejected. Please submit it again.</div>' : ''}
      ${err ? `<div class="msg err">${esc(err)}</div>` : ''}
      <p class="note">1. Send the exact amount to one of the accounts below. 2. Enter the reference number from your receipt.</p>
      <form class="f" id="pf" style="max-width:none">
        <div class="g">${cards}</div>
        <div style="max-width:480px;display:grid;gap:12px">
          <input name="reference" placeholder="Reference / transaction number" required maxlength="40">
          <label class="note">Screenshot of receipt (optional, JPG/PNG/WEBP)<input type="file" name="proof" accept="image/jpeg,image/png,image/webp"></label>
          <button class="btn" type="submit">Submit payment</button>
        </div>
      </form>
      <p><a href="account.html" class="note">Pay later</a></p>`;

    $('#pf').addEventListener('submit', async e => {
      e.preventDefault();
      const d = new FormData(e.target);
      const method = d.get('method');
      const ref = (d.get('reference') || '').trim();
      const file = d.get('proof');

      if (!CONFIG.accounts[method]) return render('', 'Please choose a payment method.');
      if (!/^[A-Za-z0-9\- ]{6,40}$/.test(ref)) {
        return render('', 'Enter the reference number from your receipt (6-40 letters or digits).');
      }

      let proof = null;
      if (file && file.size) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
          return render('', 'Proof must be a JPG, PNG or WEBP image under 8 MB.');
        }
        try {
          proof = await shrink(file);
        } catch {
          return render('', 'Could not read that image.');
        }
      }

      try {
        if (pay) {
          run(
            "UPDATE payments SET method=?, amount=?, reference_no=?, proof=?, status='Pending', created_at=datetime('now') WHERE id=?",
            [method, amount, ref, proof, pay.id]
          );
        } else {
          run(
            'INSERT INTO payments (signup_id, method, amount, reference_no, proof) VALUES (?,?,?,?,?)',
            [id, method, amount, ref, proof]
          );
        }
        render(`Thanks, ${s.name.split(' ')[0]}! We'll verify your payment of ${peso(amount)} and confirm by email.`);
      } catch (ex) {
        render('', /UNIQUE/i.test(String(ex)) ? 'That reference number was already used.' : 'Could not save your payment. Try again.');
      }
    });
  };
  render();
}

/* ---------- admin.html: staff dashboard ---------- */
function pageAdmin() {
  const root = $('#root');
  const login = (err = '') => {
    root.innerHTML = `<h2>Staff login</h2>${err ? `<div class="msg err">${esc(err)}</div>` : ''}
      <form class="f" id="lf"><input type="password" name="password" placeholder="Password" required autofocus><button class="btn">Log in</button></form>`;
    $('#lf').addEventListener('submit', async e => {
      e.preventDefault();
      if ((await sha256(new FormData(e.target).get('password'))) === CONFIG.adminHash) {
        sessionStorage.setItem('admin', '1');
        dash();
      } else {
        login('Wrong password.');
      }
    });
  };

  const q = `SELECT s.*, p.id AS pid, p.method, p.amount, p.reference_no, p.proof, p.status
             FROM signups s
             LEFT JOIN payments p ON p.signup_id = s.id
             ORDER BY s.created_at DESC, s.id DESC`;

  const dash = () => {
    const rows = all(q + ' LIMIT 500');
    const usersCount = all('SELECT COUNT(*) AS n FROM users')[0].n;
    const revenue = all("SELECT COALESCE(SUM(amount),0) AS v FROM payments WHERE status='Verified'")[0].v;
    const pending = all("SELECT COUNT(*) AS n FROM payments WHERE status='Pending'")[0].n;

    root.innerHTML = `<h2>Sign-ups (${rows.length})</h2>
      <div class="g" style="margin-bottom:20px">
        <div class="c"><p>Verified revenue</p><div class="price">${peso(revenue)}</div></div>
        <div class="c"><p>Payments to review</p><div class="price">${pending}</div></div>
        <div class="c"><p>Registered accounts</p><div class="price">${usersCount}</div></div>
      </div>
      <p style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
        <button class="btn sm" data-act="csv">Export CSV</button>
        <button class="btn sm" data-act="backup">Backup DB (.sqlite)</button>
        <label class="btn sm" style="cursor:pointer">Restore DB<input type="file" id="restoreDb" accept=".sqlite,.db" style="display:none"></label>
        <button class="btn sm" data-act="logout">Log out</button>
        <a class="btn sm" href="index.html">View site</a>
      </p>
      <div class="ov"><table style="min-width:900px">
        <tr><th>Date</th><th>Name</th><th>Contact</th><th>Plan</th><th>Payment</th><th></th></tr>
        ${rows.map(r => `<tr>
          <td>${esc(r.created_at.slice(0, 10))}</td>
          <td>${esc(r.name)}<br><small class="note">${esc(r.goal)}</small></td>
          <td>${esc(r.email)}<br><small>${esc(r.phone || '')}</small></td>
          <td>${esc(r.plan)}</td>
          <td>${r.pid
            ? `<span class="tag ${esc(r.status)}">${esc(r.status)}</span> ${peso(r.amount)}<br><small>${esc(r.method)} · ${esc(r.reference_no)}
               ${r.proof ? ` · <a href="#" data-act="receipt" data-pay="${r.pid}">receipt</a>` : ''}</small>
               ${r.status === 'Pending' ? `<div style="margin-top:6px">
                 <button class="btn sm" data-act="Verified" data-pay="${r.pid}">Verify</button>
                 <button class="btn sm" data-act="Rejected" data-pay="${r.pid}" style="background:#d33;color:#fff">Reject</button>
               </div>` : ''}`
            : '<small class="note">Unpaid</small>'}</td>
          <td><button class="btn sm" data-act="delete" data-id="${r.id}">Delete</button></td>
        </tr>`).join('')}
      </table></div>`;

    const restoreInput = $('#restoreDb');
    if (restoreInput) {
      restoreInput.onchange = async e => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          const buf = new Uint8Array(await file.arrayBuffer());
          const candidate = new SQL_ENGINE.Database(buf);
          candidate.exec(SCHEMA);
          db.close();
          db = candidate;
          persist();
          dash();
          alert('Database restored successfully.');
        } catch (err) {
          console.error(err);
          alert('Invalid SQLite database file.');
        }
      };
    }
  };

  root.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    e.preventDefault();
    const act = b.dataset.act;

    if (act === 'logout') {
      sessionStorage.removeItem('admin');
      login();
    } else if (act === 'Verified' || act === 'Rejected') {
      run('UPDATE payments SET status = ? WHERE id = ?', [act, Number(b.dataset.pay)]);
      dash();
    } else if (act === 'delete') {
      if (confirm('Delete this sign-up and its payment?')) {
        run('DELETE FROM signups WHERE id = ?', [Number(b.dataset.id)]);
        dash();
      }
    } else if (act === 'receipt') {
      const p = all('SELECT proof FROM payments WHERE id = ?', [Number(b.dataset.pay)])[0];
      if (!p || !p.proof) return;
      const m = document.createElement('div');
      m.className = 'modal';
      m.innerHTML = `<img alt="Receipt" src="${esc(p.proof)}">`;
      m.onclick = () => m.remove();
      document.body.appendChild(m);
    } else if (act === 'csv') {
      const cols = ['id', 'name', 'email', 'phone', 'plan', 'goal', 'created_at', 'method', 'amount', 'reference_no', 'status'];
      const cell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      const csv = [cols.join(',')].concat(all(q).map(r => cols.map(c => cell(r[c])).join(','))).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'signups.csv';
      a.click();
    } else if (act === 'backup') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([db.export()], { type: 'application/x-sqlite3' }));
      a.download = `ultradynamics-${new Date().toISOString().slice(0, 10)}.sqlite`;
      a.click();
    }
  });

  sessionStorage.getItem('admin') ? dash() : login();
}

/* ---------- start ---------- */
initDb().then(() => {
  const p = document.body.dataset.page;
  renderNav();
  if (p === 'signup') pageSignup();
  else if (p === 'login') pageLogin();
  else if (p === 'account') pageAccount();
  else if (p === 'index') pageIndex();
  else if (p === 'pay') pagePay();
  else if (p === 'admin') pageAdmin();
}).catch(err => {
  console.error(err);
  const isFileProto = location.protocol === 'file:';
  const hint = isFileProto
    ? 'You opened this page as a local file (file://). Run a local server (e.g. npx serve .) or deploy to Railway.'
    : 'Check your internet connection or firewall (needs access to cdnjs / jsdelivr / unpkg) and reload.';
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div class="msg err" style="margin:20px">Could not load the database engine (${esc(err.message)}). ${esc(hint)}</div>`
  );
});
