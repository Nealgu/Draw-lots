const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { realpathSync } = require('node:fs');

const root = realpathSync.native(__dirname);
const port = Number(process.env.PORT) || 5180;
const rosterDirectory = path.join(root, '人员名单');
const rosterEndpoint = '/api/roster-files';
const maxRosterBytes = 32 * 1024 * 1024;
const rosterMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function isWithin(directory, target) {
  const relative = path.relative(directory, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function isRosterName(name) {
  return !name.startsWith('~$') &&
    path.basename(name) === name &&
    !/[\\/:*?"<>|\x00-\x1f]/.test(name) &&
    path.extname(name).toLowerCase() === '.xlsx';
}

function writeResponse(req, res, status, contentType, body, cacheControl = 'no-store') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function writeError(req, res, status, message) {
  writeResponse(req, res, status, 'text/plain; charset=utf-8', message);
}

async function getRosterDirectory() {
  const info = await fs.lstat(rosterDirectory);
  if (!info.isDirectory() || info.isSymbolicLink()) return null;
  const resolved = await fs.realpath(rosterDirectory);
  return path.relative(rosterDirectory, resolved) === '' ? resolved : null;
}

async function serveRoster(req, res, pathname) {
  const fetchSite = req.headers['sec-fetch-site'];
  const validHost = [`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host);
  if (!validHost || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
    return writeError(req, res, 403, 'Forbidden');
  }

  const listing = pathname === rosterEndpoint;
  const name = pathname.slice(rosterEndpoint.length + 1);
  if (!listing && !isRosterName(name)) return writeError(req, res, 404, 'Not found');

  try {
    const directory = await getRosterDirectory();
    if (!directory) return writeError(req, res, 403, 'Forbidden');

    if (listing) {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const names = entries.filter(entry => entry.isFile() && isRosterName(entry.name))
        .map(entry => entry.name).sort();
      return writeResponse(req, res, 200, mime['.json'], JSON.stringify(names));
    }

    const target = path.join(directory, name);
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || !isWithin(directory, await fs.realpath(target))) {
      return writeError(req, res, 404, 'Not found');
    }
    if (info.size > maxRosterBytes) return writeError(req, res, 413, 'File too large');
    const contents = await fs.readFile(target);
    return writeResponse(req, res, 200, rosterMime, contents);
  } catch (error) {
    if (listing && error.code === 'ENOENT') return writeResponse(req, res, 200, mime['.json'], '[]');
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return writeError(req, res, 404, 'Not found');
    return writeError(req, res, 500, 'Could not load participant files');
  }
}

http.createServer(async (req, res) => {
  if (!['GET', 'HEAD'].includes(req.method)) return writeError(req, res, 405, 'Method not allowed');

  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { return writeError(req, res, 400, 'Bad request'); }

  if (pathname === rosterEndpoint || pathname.startsWith(rosterEndpoint + '/')) {
    return serveRoster(req, res, pathname);
  }

  const target = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!isWithin(root, target) || isWithin(rosterDirectory, target)) {
    return writeError(req, res, 403, 'Forbidden');
  }

  try {
    const resolved = await fs.realpath(target);
    if (!isWithin(root, resolved) || isWithin(rosterDirectory, resolved)) {
      return writeError(req, res, 403, 'Forbidden');
    }
    const info = await fs.stat(resolved);
    if (!info.isFile()) return writeError(req, res, 404, 'Not found');
    const contents = await fs.readFile(resolved);
    return writeResponse(req, res, 200, mime[path.extname(target)] || 'application/octet-stream', contents, 'no-cache');
  } catch {
    return writeError(req, res, 404, 'Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`AI 幸运时刻本地预览：http://localhost:${port}`));
