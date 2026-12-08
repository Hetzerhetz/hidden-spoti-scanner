// Haalt de nummers van de playlists in tombola/playlists.txt op via de openbare
// Spotify-embedpagina (geen API-sleutel nodig) en schrijft tombola/data.json.
//
// Gebruik:
//   node scripts/fetch-playlists.mjs                 -> alleen data.json bijwerken
//   node scripts/fetch-playlists.mjs add "<tekst>"   -> links uit tekst toevoegen
//   node scripts/fetch-playlists.mjs remove "<tekst>" -> links uit tekst verwijderen
// Schrijft een korte samenvatting naar summary.md (voor de reactie op het issue).

import { readFile, writeFile } from 'node:fs/promises';

const LIST = 'tombola/playlists.txt';
const DATA = 'tombola/data.json';
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const ID_RE = /playlist[/:]([A-Za-z0-9]{22})/;

async function resolveIds(text) {
  const ids = new Set();
  const urls = text.match(/https?:\/\/[^\s<>()"']+|spotify:playlist:[A-Za-z0-9]{22}/g) || [];
  for (const url of urls) {
    let m = url.match(ID_RE);
    if (!m && /spotify\.link|spotify\.app\.link/.test(url)) {
      // Korte deellink van de app: volg de doorverwijzing
      try {
        const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
        m = r.url.match(ID_RE) || (await r.text()).match(ID_RE);
      } catch { /* overslaan */ }
    }
    if (m) ids.add(m[1]);
  }
  return [...ids];
}

async function readList() {
  try {
    return (await readFile(LIST, 'utf8')).split('\n').map((l) => l.trim()).filter((l) => /^[A-Za-z0-9]{22}/.test(l)).map((l) => l.slice(0, 22));
  } catch { return []; }
}

async function fetchPlaylist(id) {
  const r = await fetch('https://open.spotify.com/embed/playlist/' + id, { headers: { 'User-Agent': UA, 'Accept-Language': 'nl,en' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('geen playlistgegevens gevonden');
  const e = JSON.parse(m[1]).props.pageProps.state.data.entity;
  const tracks = (e.trackList || [])
    .filter((t) => t.entityType === 'track' && t.isPlayable !== false && /^spotify:track:/.test(t.uri))
    .map((t) => ({ id: t.uri.split(':')[2], t: t.title, a: t.subtitle }));
  const img = (e.coverArt?.sources || []).sort((a, b) => (a.width || 0) - (b.width || 0))[0]?.url || '';
  return { id, name: e.name || e.title || id, img, tracks };
}

const [mode, text = ''] = process.argv.slice(2);
let ids = await readList();
const summary = [];

if (mode === 'add' || mode === 'remove') {
  const found = await resolveIds(text);
  if (!found.length) summary.push('Geen Spotify-playlistlink gevonden in dit bericht.');
  for (const id of found) {
    if (mode === 'add' && !ids.includes(id)) ids.push(id);
    if (mode === 'remove') ids = ids.filter((x) => x !== id);
  }
}

let old = { playlists: [] };
try { old = JSON.parse(await readFile(DATA, 'utf8')); } catch { /* eerste keer */ }

const playlists = [];
for (const id of [...ids]) {
  try {
    const p = await fetchPlaylist(id);
    if (!p.tracks.length) {
      // Bijv. "Jouw Top Songs", Daily Mix of een privé-playlist: Spotify toont de nummers niet
      const prev = old.playlists.find((x) => x.id === id);
      if (prev) { playlists.push(prev); summary.push(`- ⚠️ ${prev.name}: nu geen nummers zichtbaar, oude lijst behouden`); continue; }
      ids = ids.filter((x) => x !== id);
      summary.push(`- ❌ **${p.name}**: Spotify laat de nummers van deze playlist niet zien (persoonlijke Spotify-mix of privé-playlist). ` +
        'Oplossing: open hem in Spotify, kies ⋯ → *Toevoegen aan playlist* → *Nieuwe playlist*, zet die op openbaar en stuur die link in.');
      continue;
    }
    playlists.push(p);
    summary.push(`- ✅ **${p.name}**: ${p.tracks.length} nummers`);
  } catch (err) {
    const prev = old.playlists.find((p) => p.id === id);
    if (prev) playlists.push(prev);
    summary.push(`- ⚠️ ${prev ? prev.name : id}: ophalen mislukt (${err.message})${prev ? ', oude lijst behouden' : ''}`);
  }
}

await writeFile(LIST, ids.join('\n') + '\n');
await writeFile(DATA, JSON.stringify({ updated: new Date().toISOString(), playlists }) + '\n');
await writeFile('summary.md', summary.join('\n') + '\n');
console.log(summary.join('\n'));
