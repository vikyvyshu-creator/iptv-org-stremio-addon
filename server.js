const http = require('http');
const https = require('https');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 7000);
const PLAYLIST_URL = process.env.PLAYLIST_URL || 'https://iptv-org.github.io/iptv/index.m3u';
const manifest = {
  id: 'community.iptvorg.livetv',
  version: '1.0.0',
  name: 'IPTV-org Live TV',
  description: 'Publicly listed live TV channels from the IPTV-org playlist. Stream availability varies by channel and region.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['tv'],
  idPrefixes: ['iptvorg:'],
  catalogs: [{ type: 'tv', id: 'iptvorg_channels', name: 'IPTV-org Channels', extra: [{ name: 'search', isRequired: false }, { name: 'skip', isRequired: false }] }],
  behaviorHints: { configurable: false, adult: false, p2p: false }
};

let cache = { at: 0, channels: [] };
function getText(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    lib.get(url, { headers: { 'user-agent': 'IPTV-org-Stremio-Addon/1.0' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return resolve(getText(res.headers.location));
      if (res.statusCode !== 200) return reject(new Error(`Playlist returned HTTP ${res.statusCode}`));
      let body = ''; res.setEncoding('utf8'); res.on('data', chunk => body += chunk); res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}
function parseM3U(text) {
  const lines = text.split(/\r?\n/); const out = []; let pending = null;
  for (const line0 of lines) {
    const line = line0.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const comma = line.lastIndexOf(',');
      const attrs = line.slice(0, comma < 0 ? line.length : comma);
      const name = comma < 0 ? 'Unknown channel' : line.slice(comma + 1).trim();
      const attr = key => { const m = attrs.match(new RegExp('(?:^|\\s)' + key + '="([^"]*)"')); return m ? m[1] : ''; };
      pending = { name, logo: attr('tvg-logo'), group: attr('group-title') || 'Other', tvgId: attr('tvg-id') };
    } else if (!line.startsWith('#') && pending) {
      if (/^https?:\/\//i.test(line)) {
        const id = 'iptvorg:' + (pending.tvgId || pending.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100);
        out.push({ ...pending, id, url: line });
      }
      pending = null;
    }
  }
  return out;
}
async function channels() {
  if (cache.channels.length && Date.now() - cache.at < 30 * 60 * 1000) return cache.channels;
  const list = parseM3U(await getText(PLAYLIST_URL));
  cache = { at: Date.now(), channels: list };
  return list;
}
function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'content-type' }); return res.end(); }
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (u.pathname === '/manifest.json') return send(res, 200, manifest);
  try {
    if (u.pathname.startsWith('/catalog/tv/iptvorg_channels')) {
      const all = await channels();
      const search = (u.searchParams.get('search') || '').toLowerCase();
      const skip = Math.max(0, Number(u.searchParams.get('skip') || 0));
      const filtered = search ? all.filter(c => (c.name + ' ' + c.group).toLowerCase().includes(search)) : all;
      const metas = filtered.slice(skip, skip + 100).map(c => ({ id: c.id, type: 'tv', name: c.name, poster: c.logo || undefined, posterShape: 'landscape', description: c.group, genres: [c.group], behaviorHints: { isLive: true } }));
      return send(res, 200, { metas });
    }
    const metaMatch = u.pathname.match(/^\/meta\/tv\/(.+)\.json$/);
    if (metaMatch) {
      const id = decodeURIComponent(metaMatch[1]); const c = (await channels()).find(x => x.id === id);
      if (!c) return send(res, 200, { meta: null });
      return send(res, 200, { meta: { id: c.id, type: 'tv', name: c.name, poster: c.logo || undefined, posterShape: 'landscape', description: c.group, genres: [c.group], behaviorHints: { isLive: true } } });
    }
    const streamMatch = u.pathname.match(/^\/stream\/tv\/(.+)\.json$/);
    if (streamMatch) {
      const id = decodeURIComponent(streamMatch[1]); const c = (await channels()).find(x => x.id === id);
      return send(res, 200, { streams: c ? [{ name: 'IPTV-org', title: c.name, url: c.url }] : [] });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e); return send(res, 502, { error: 'Could not load or parse the IPTV playlist', details: e.message });
  }
});
server.listen(PORT, '0.0.0.0', () => console.log(`IPTV-org Stremio add-on listening on port ${PORT}`));
