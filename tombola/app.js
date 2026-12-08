'use strict';

/* Zelfde Spotify-app en login als de scanner. Na het inloggen stuurt Spotify je
   terug naar de scanner-pagina (die URL staat al geregistreerd); die stuurt je
   direct door naar hier. Omdat beide pagina's op hetzelfde domein staan, delen
   ze de login. */
const CLIENT_ID = '949813b11a5946fd897104652f819ba5';
const SCANNER_URL = new URL('../', location.href).href;
const SCOPES = 'user-modify-playback-state user-read-playback-state';
const API = 'https://api.spotify.com/v1';
const REPO = 'Hetzerhetz/hidden-spoti-scanner';

const $ = (id) => document.getElementById(id);
const show = (name) => {
  for (const s of ['login', 'setup', 'play', 'pick']) $(s).classList.toggle('hidden', s !== name);
};
const msg = (t = '') => { $('msg').textContent = t; };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

/* ---------- Login (PKCE) ---------- */
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function login() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  localStorage.setItem('pkce_verifier', verifier);
  const p = new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: SCANNER_URL,
    scope: SCOPES, code_challenge_method: 'S256', code_challenge: challenge, state: 'tombola',
  });
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}

async function getToken() {
  if (Date.now() < Number(localStorage.getItem('expires_at') || 0)) return localStorage.getItem('access_token');
  const rt = localStorage.getItem('refresh_token');
  if (!rt) return null;
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, grant_type: 'refresh_token', refresh_token: rt }),
  }).catch(() => null);
  if (!r || !r.ok) {
    if (r && r.status === 400) ['access_token', 'refresh_token', 'expires_at'].forEach((k) => localStorage.removeItem(k));
    return null;
  }
  const t = await r.json();
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('expires_at', String(Date.now() + (t.expires_in - 60) * 1000));
  if (t.refresh_token) localStorage.setItem('refresh_token', t.refresh_token);
  return t.access_token;
}

async function api(path, opts = {}) {
  const token = await getToken();
  if (!token) { show('login'); throw new Error('Log eerst in bij Spotify.'); }
  return fetch(API + path, {
    ...opts,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  });
}

/* ---------- Playlists ---------- */
let data = { playlists: [] };
let selected = new Set(load('tombola_selected', []));

async function loadData() {
  try {
    const r = await fetch('data.json', { cache: 'no-cache' });
    data = await r.json();
  } catch { msg('Kon de playlists niet laden.'); }
  // Nieuwe of verdwenen playlists: selectie opschonen
  const ids = new Set(data.playlists.map((p) => p.id));
  selected = new Set([...selected].filter((id) => ids.has(id)));
  if (!load('tombola_selected', null)) selected = new Set(ids);
  renderList();
}

function renderList() {
  const list = $('plList');
  list.innerHTML = '';
  if (!data.playlists.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Nog geen playlists. Voeg er hieronder een toe.';
    list.append(p);
  }
  for (const pl of data.playlists) {
    const row = document.createElement('label');
    row.className = 'pl' + (selected.has(pl.id) ? ' on' : '');
    const img = document.createElement(pl.img ? 'img' : 'div');
    if (pl.img) { img.src = pl.img; img.alt = ''; } else img.className = 'noimg';
    const txt = document.createElement('div');
    txt.className = 'txt';
    const name = document.createElement('div'); name.className = 'name'; name.textContent = pl.name;
    const count = document.createElement('div'); count.className = 'count'; count.textContent = pl.tracks.length + ' nummers';
    txt.append(name, count);
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = selected.has(pl.id);
    cb.addEventListener('change', () => {
      if (cb.checked) selected.add(pl.id); else selected.delete(pl.id);
      row.classList.toggle('on', cb.checked);
      save('tombola_selected', [...selected]);
      updateStartButton();
    });
    row.append(img, txt, cb);
    list.append(row);
  }
  $('updated').textContent = data.updated
    ? 'Laatst bijgewerkt: ' + new Date(data.updated).toLocaleString('nl-NL', { dateStyle: 'medium', timeStyle: 'short' })
    : '';
  updateStartButton();
}

function pool() {
  const map = new Map();
  for (const pl of data.playlists) {
    if (!selected.has(pl.id)) continue;
    for (const t of pl.tracks) if (!map.has(t.id)) map.set(t.id, t);
  }
  return map;
}

function updateStartButton() {
  const p = pool();
  const played = load('tombola_played', []).filter((id) => p.has(id)).length;
  const left = p.size - played;
  const label = played ? 'Volgend nummer' : 'Start de tombola';
  $('btnStart').textContent = !p.size ? 'Kies minstens één playlist'
    : left ? `${label} (nog ${left} van ${p.size})` : 'Alle nummers zijn geweest';
  $('btnStart').disabled = !p.size || !left;
  $('btnResume').classList.toggle('hidden', !current);
  resetArmed = false;
  $('btnReset').textContent = 'Opnieuw beginnen';
  $('btnReset').classList.toggle('hidden', !load('tombola_played', []).length);
}

function openIssue(title) {
  const link = $('addLink').value.trim();
  if (!/spotify/.test(link)) { msg('Plak eerst een Spotify-playlistlink.'); return; }
  const url = `https://github.com/${REPO}/issues/new?` + new URLSearchParams({ title, body: link });
  window.open(url, '_blank');
  $('addLink').value = '';
  msg('Tik op GitHub op "Create". Kom over twee minuten terug en ververs deze pagina.');
}

/* ---------- Apparaat ---------- */
function deviceKind() {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'Tablet';
  if (/Android|iPhone|iPod/.test(ua)) return 'Smartphone';
  return 'Computer';
}
const KIND_NL = { Smartphone: 'telefoon', Tablet: 'tablet', Computer: 'computer' };

function chooseDevice(devices) {
  return new Promise((resolve) => {
    const list = $('pickList');
    list.innerHTML = '';
    for (const d of devices) {
      const b = document.createElement('button');
      b.className = 'ghost';
      b.textContent = d.name + ' (' + (KIND_NL[d.type] || d.type) + ')';
      b.addEventListener('click', () => resolve(d));
      list.append(b);
    }
    show('pick');
  });
}

async function listDevices() {
  const r = await api('/me/player/devices');
  return r.ok ? ((await r.json()).devices || []) : [];
}

async function findDevice() {
  const devices = await listDevices();
  const remembered = devices.find((d) => d.id === localStorage.getItem('device_id'));
  if (remembered) return remembered;
  const kind = deviceKind();
  const matches = devices.filter((d) => d.type === kind);
  if (!matches.length) {
    throw new Error('Geen ' + KIND_NL[kind] + ' gevonden in Spotify. Open de Spotify-app op dit apparaat, speel kort iets af en tik op "Volgende nummer".');
  }
  const dev = matches.length === 1 ? matches[0] : await chooseDevice(matches);
  localStorage.setItem('device_id', dev.id);
  return dev;
}

/* ---------- Tombola ---------- */
let current = load('tombola_current', null), playing = true, playerDevice = null, resetArmed = false;
const saveCurrent = () => save('tombola_current', current);

function drawTrack() {
  const p = pool();
  let played = load('tombola_played', []).filter((id) => p.has(id));
  let left = [...p.keys()].filter((id) => !played.includes(id));
  if (!left.length) return null;
  const pick = p.get(left[Math.floor(Math.random() * left.length)]);
  played = load('tombola_played', []);
  played.push(pick.id);
  save('tombola_played', played);
  return { track: pick, left: left.length - 1, total: p.size };
}

async function nextTrack() {
  msg(); show('play'); resetSlider();
  $('infoBox').innerHTML = '';
  const d = drawTrack();
  if (!d) {
    $('counter').textContent = 'Alle nummers zijn geweest!';
    current = null; saveCurrent();
    if (confirmReset()) return nextTrack();
    return;
  }
  current = { id: d.track.id, title: d.track.t, artist: d.track.a, year: '', counter: `Nog ${d.left} van ${d.total} nummers` };
  saveCurrent();
  $('counter').textContent = `Nog ${d.left} van ${d.total} nummers`;
  playing = true; $('orb').classList.remove('paused'); $('btnToggle').textContent = 'Pauze';
  const id = d.track.id;
  try {
    const dev = await findDevice();
    show('play');
    const r = await api('/me/player/play?device_id=' + dev.id, {
      method: 'PUT', body: JSON.stringify({ uris: ['spotify:track:' + id] }),
    });
    if (r.status === 403) throw new Error('Spotify Premium is nodig om af te spelen.');
    if (r.status === 404) { localStorage.removeItem('device_id'); throw new Error('Apparaat niet gevonden. Open Spotify op de telefoon en tik op "Volgende nummer".'); }
    if (!r.ok && r.status !== 204) throw new Error('Afspelen mislukt (' + r.status + ')');
    playerDevice = dev.id;
  } catch (e) { show('play'); msg(e.message); }
  // Jaartal erbij zoeken (titel en artiest hebben we al)
  api('/tracks/' + id).then(async (r) => {
    if (!r.ok || !current) return;
    const t = await r.json();
    if (current.id === d.track.id) { current.year = (t.album?.release_date || '').slice(0, 4); saveCurrent(); }
  }).catch(() => {});
}

function confirmReset() {
  // Geen browser-dialoog: knop in het infovak
  const box = $('infoBox');
  box.innerHTML = '';
  const b = document.createElement('button');
  b.textContent = 'Opnieuw beginnen';
  b.addEventListener('click', () => { resetGame(); nextTrack(); });
  box.append(b);
  $('slider').classList.add('hidden');
  return false;
}

function revealInfo() {
  $('slider').classList.add('hidden');
  const box = $('infoBox');
  box.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'info';
  const mk = (cls, text) => { const e = document.createElement('div'); e.className = cls; e.textContent = text; return e; };
  if (current) {
    div.append(mk('title', current.title), mk('artist', current.artist));
    if (current.year) div.append(mk('year', current.year));
  } else div.append(mk('artist', 'Geen info beschikbaar'));
  box.append(div);
}

function resetSlider() {
  $('slider').classList.remove('hidden');
  $('knob').style.transform = 'translateX(0)';
}

(function setupSlider() {
  const slider = $('slider'), knob = $('knob');
  let dragging = false, startX = 0, max = 0;
  knob.addEventListener('pointerdown', (e) => {
    dragging = true; startX = e.clientX; knob.setPointerCapture(e.pointerId);
    max = slider.clientWidth - knob.clientWidth - 8;
  });
  knob.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = Math.max(0, Math.min(max, e.clientX - startX));
    knob.style.transform = `translateX(${dx}px)`;
  });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    const dx = Math.max(0, Math.min(max, e.clientX - startX));
    if (dx > max * 0.85) revealInfo(); else {
      knob.style.transition = 'transform .2s';
      knob.style.transform = 'translateX(0)';
      setTimeout(() => { knob.style.transition = ''; }, 220);
    }
  };
  knob.addEventListener('pointerup', end);
  knob.addEventListener('pointercancel', end);
})();

/* ---------- Knoppen ---------- */
$('btnToggle').addEventListener('click', async () => {
  try {
    const q = playerDevice ? '?device_id=' + playerDevice : '';
    const r = await api((playing ? '/me/player/pause' : '/me/player/play') + q, { method: 'PUT' });
    if (r.ok || r.status === 204) {
      playing = !playing;
      $('btnToggle').textContent = playing ? 'Pauze' : 'Hervat';
      $('orb').classList.toggle('paused', !playing);
    }
  } catch (e) { msg(e.message); }
});
$('btnNext').addEventListener('click', nextTrack);
$('btnStart').addEventListener('click', nextTrack);
// Terug naar het lopende nummer zonder een nieuw nummer te trekken
$('btnResume').addEventListener('click', () => {
  msg(); show('play'); resetSlider(); $('infoBox').innerHTML = '';
  $('counter').textContent = current?.counter || '';
  $('orb').classList.toggle('paused', !playing);
  $('btnToggle').textContent = playing ? 'Pauze' : 'Hervat';
});
function resetGame() {
  save('tombola_played', []); current = null; saveCurrent();
}
// Opnieuw beginnen: eerste tik vraagt bevestiging, tweede tik reset
$('btnReset').addEventListener('click', () => {
  if (!resetArmed) {
    resetArmed = true;
    $('btnReset').textContent = 'Zeker weten? Tik nog een keer';
    setTimeout(() => { if (resetArmed) updateStartButton(); }, 4000);
    return;
  }
  resetGame(); updateStartButton(); msg('Alle nummers doen weer mee.');
});
$('btnBack').addEventListener('click', () => { msg(); updateStartButton(); show('setup'); });
$('btnDevice').addEventListener('click', async () => {
  try {
    const devices = await listDevices();
    if (!devices.length) { msg('Geen Spotify-apparaten gevonden. Open Spotify op het apparaat.'); return; }
    const dev = await chooseDevice(devices);
    localStorage.setItem('device_id', dev.id);
    show('play'); msg('Onthouden: ' + dev.name);
  } catch (e) { show('play'); msg(e.message); }
});
$('btnLogin').addEventListener('click', login);
$('btnAdd').addEventListener('click', () => openIssue('Playlist toevoegen'));
$('btnRemove').addEventListener('click', (e) => { e.preventDefault(); openIssue('Playlist verwijderen'); });

/* ---------- Start ---------- */
(async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  await loadData();
  show((await getToken()) ? 'setup' : 'login');
})();
