'use strict';

const CLIENT_ID = '949813b11a5946fd897104652f819ba5';
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');
const SCOPES = 'user-modify-playback-state user-read-playback-state';
const API = 'https://api.spotify.com/v1';

const $ = (id) => document.getElementById(id);
const show = (name) => {
  for (const s of ['login', 'scan', 'play', 'pick']) $(s).classList.toggle('hidden', s !== name);
};
const msg = (t = '') => { $('msg').textContent = t; };

/* ---------- PKCE-login ---------- */
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function login() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  localStorage.setItem('pkce_verifier', verifier);
  const p = new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT_URI,
    scope: SCOPES, code_challenge_method: 'S256', code_challenge: challenge,
  });
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}

async function tokenRequest(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
  });
  if (!r.ok) throw new Error('Inloggen mislukt (' + r.status + ')');
  const t = await r.json();
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('expires_at', String(Date.now() + (t.expires_in - 60) * 1000));
  if (t.refresh_token) localStorage.setItem('refresh_token', t.refresh_token);
}

async function handleRedirect() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  if (!code) return false;
  history.replaceState({}, '', REDIRECT_URI);
  await tokenRequest({
    grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI,
    code_verifier: localStorage.getItem('pkce_verifier') || '',
  });
  // Inloggen gestart vanuit de tombola: daarheen terug
  if (params.get('state') === 'tombola') { location.replace(REDIRECT_URI + 'tombola/'); return true; }
  return false;
}

async function getToken() {
  if (Date.now() < Number(localStorage.getItem('expires_at') || 0)) {
    return localStorage.getItem('access_token');
  }
  const rt = localStorage.getItem('refresh_token');
  if (!rt) return null;
  try {
    await tokenRequest({ grant_type: 'refresh_token', refresh_token: rt });
    return localStorage.getItem('access_token');
  } catch { localStorage.clear(); return null; }
}

async function api(path, opts = {}) {
  const token = await getToken();
  if (!token) { show('login'); throw new Error('Niet ingelogd'); }
  return fetch(API + path, {
    ...opts,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  });
}

/* ---------- Spotify-acties ---------- */
function parseTrackId(text) {
  // Werkt ook met ?si=... of andere parameters achter de link
  const m = text.match(/spotify\.com\/(?:intl-[a-z]+\/)?(?:embed\/)?track\/([A-Za-z0-9]{22})/)
         || text.match(/spotify:track:([A-Za-z0-9]{22})/);
  return m ? m[1] : null;
}

/* Apparaat waarop dit scherm draait -> bijpassend Spotify-apparaat */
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
  const stored = localStorage.getItem('device_id');
  const remembered = devices.find((d) => d.id === stored);
  if (remembered) return remembered;                        // eerder gekozen apparaat
  const kind = deviceKind();
  const matches = devices.filter((d) => d.type === kind);   // zelfde soort als dit apparaat
  if (matches.length === 0) {
    throw new Error('Geen ' + KIND_NL[kind] + ' gevonden in Spotify. Open de Spotify-app op dit apparaat en probeer opnieuw.');
  }
  const dev = matches.length === 1 ? matches[0] : await chooseDevice(matches);
  localStorage.setItem('device_id', dev.id);
  return dev;
}

async function playTrack(id) {
  const dev = await findDevice();
  show('play');
  const body = JSON.stringify({ uris: ['spotify:track:' + id] });
  const r = await api('/me/player/play?device_id=' + dev.id, { method: 'PUT', body });
  if (r.status === 403) throw new Error('Spotify Premium is nodig om af te spelen.');
  if (!r.ok && r.status !== 204) throw new Error('Afspelen mislukt (' + r.status + ')');
  playerDevice = dev.id;
}

async function fetchInfo(id) {
  const r = await api('/tracks/' + id);
  if (!r.ok) return null;
  const t = await r.json();
  return {
    title: t.name,
    artist: t.artists.map((a) => a.name).join(', '),
    year: (t.album.release_date || '').slice(0, 4),
  };
}

/* ---------- Scanner ---------- */
let stream = null, scanning = false;

async function startScan() {
  msg(); show('scan');
  if (!('BarcodeDetector' in window)) {
    msg('Deze browser kan geen QR-codes lezen. Gebruik Chrome op Android.');
    return;
  }
  const detector = new BarcodeDetector({ formats: ['qr_code'] });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch { msg('Geen toegang tot de camera.'); return; }
  const v = $('video');
  v.srcObject = stream;
  await v.play();
  scanning = true;
  const tick = async () => {
    if (!scanning) return;
    try {
      const codes = await detector.detect(v);
      for (const c of codes) {
        const id = parseTrackId(c.rawValue);
        if (id) { stopScan(); return onTrack(id); }
      }
    } catch { /* volgende frame */ }
    setTimeout(tick, 200);
  };
  tick();
}

function stopScan() {
  scanning = false;
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
}

/* ---------- Afspeelscherm ---------- */
let current = null, playing = true, playerDevice = null;

async function onTrack(id) {
  show('play'); resetSlider(); playing = true;
  $('orb').classList.remove('paused'); $('btnToggle').textContent = 'Pauze';
  msg(); $('infoBox').innerHTML = '';
  try {
    const [, info] = await Promise.all([playTrack(id), fetchInfo(id)]);
    current = info;
  } catch (e) { msg(e.message); current = null; }
}

function revealInfo() {
  $('slider').classList.add('hidden');
  const box = $('infoBox');
  box.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'info';
  const mk = (cls, text) => { const e = document.createElement('div'); e.className = cls; e.textContent = text; return e; };
  if (current) {
    div.append(mk('title', current.title), mk('artist', current.artist), mk('year', current.year));
  } else {
    div.append(mk('artist', 'Geen info beschikbaar'));
  }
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

$('btnToggle').addEventListener('click', async () => {
  try {
    const r = await api((playing ? '/me/player/pause' : '/me/player/play') + (playerDevice ? '?device_id=' + playerDevice : ''), { method: 'PUT' });
    if (r.ok || r.status === 204) {
      playing = !playing;
      $('btnToggle').textContent = playing ? 'Pauze' : 'Hervat';
      $('orb').classList.toggle('paused', !playing);
    }
  } catch (e) { msg(e.message); }
});
$('btnNext').addEventListener('click', startScan);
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

/* ---------- Start ---------- */
(async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try { if (await handleRedirect()) return; } catch (e) { msg(e.message); }
  if (await getToken()) startScan(); else show('login');
})();
