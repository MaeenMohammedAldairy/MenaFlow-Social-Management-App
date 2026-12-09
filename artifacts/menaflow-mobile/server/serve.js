/**
 * Standalone production server for Expo static builds.
 *
 * Serves the output of build.js (static-build/) with two special routes:
 * - GET / or /manifest with expo-platform header → platform manifest JSON
 * - GET / without expo-platform → landing page HTML
 * Everything else falls through to static file serving from ./static-build/.
 *
 * Zero external dependencies — uses only Node.js built-ins (http, fs, path).
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const STATIC_ROOT = path.resolve(__dirname, '..', 'static-build');
const TEMPLATE_PATH = path.resolve(__dirname, 'templates', 'landing-page.html');
const basePath = (process.env.BASE_PATH || '/').replace(/\/+$/, '');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json',
};

function getAppName() {
  try {
    const appJsonPath = path.resolve(__dirname, '..', 'app.json');
    const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf-8'));
    return typeof appJson.expo?.name === 'string'
      ? appJson.expo.name
      : 'App Landing Page';
  } catch {
    return 'App Landing Page';
  }
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toScriptString(value) {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
}

function firstHeaderValue(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return '';
  return raw.split(',', 1)[0].trim();
}

function sanitizeHost(candidate) {
  if (!candidate || candidate.length > 255) return 'localhost';
  if (/^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(candidate)) return candidate;
  if (/^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/.test(candidate)) return candidate;
  return 'localhost';
}

function resolveLandingUrls(headers, activeBasePath = basePath) {
  const protoCandidate = firstHeaderValue(headers?.['x-forwarded-proto']).toLowerCase();
  const protocol = protoCandidate === 'http' || protoCandidate === 'https'
    ? protoCandidate
    : 'https';
  const hostCandidate =
    firstHeaderValue(headers?.['x-forwarded-host']) ||
    firstHeaderValue(headers?.host);
  const host = sanitizeHost(hostCandidate);
  return {
    baseUrl: `${protocol}://${host}`,
    expsUrl: `exps://${host}${activeBasePath}`,
  };
}

function parseRequestUrl(reqUrl, hostHeader) {
  const host = sanitizeHost(firstHeaderValue(hostHeader));
  try {
    const parsed = new URL(reqUrl || '/', `http://${host}`);
    const pathname = decodeURIComponent(parsed.pathname);
    return { pathname };
  } catch {
    return null;
  }
}

function resolveStaticFilePath(urlPath, staticRoot = STATIC_ROOT) {
  const normalizedRoot = path.resolve(staticRoot);
  const safePath = path
    .normalize(urlPath)
    .replace(/^[/\\]+/, '')
    .replace(/^(\.\.(\/|\\|$))+/, '');
  const filePath = path.resolve(normalizedRoot, safePath);
  const relative = path.relative(normalizedRoot, filePath);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return null;
  }
  return filePath;
}

function serveManifest(platform, res, staticRoot = STATIC_ROOT) {
  const manifestPath = path.join(staticRoot, platform, 'manifest.json');

  if (!fs.existsSync(manifestPath)) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ error: `Manifest not found for platform: ${platform}` }),
    );
    return;
  }

  const manifest = fs.readFileSync(manifestPath, 'utf-8');
  res.writeHead(200, {
    'content-type': 'application/json',
    'expo-protocol-version': '1',
    'expo-sfv-version': '0',
  });
  res.end(manifest);
}

function serveLandingPage(req, res, landingPageTemplate, appName, activeBasePath = basePath) {
  const { baseUrl, expsUrl } = resolveLandingUrls(req.headers, activeBasePath);

  const html = landingPageTemplate
    .replace(/BASE_URL_PLACEHOLDER/g, escapeHtml(baseUrl))
    .replace(/EXPS_URL_ATTRIBUTE_PLACEHOLDER/g, escapeHtml(expsUrl))
    .replace(/EXPS_URL_JSON_PLACEHOLDER/g, toScriptString(expsUrl))
    .replace(/APP_NAME_PLACEHOLDER/g, escapeHtml(appName));

  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}

function serveStaticFile(urlPath, res, staticRoot = STATIC_ROOT) {
  const filePath = resolveStaticFilePath(urlPath, staticRoot);
  if (!filePath) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(filePath);
  res.writeHead(200, { 'content-type': contentType });
  res.end(content);
}

function handleRequest(
  req,
  res,
  {
    landingPageTemplate,
    appName,
    staticRoot = STATIC_ROOT,
    activeBasePath = basePath,
  },
) {
  const parsed = parseRequestUrl(req.url, req.headers?.host);
  if (!parsed) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  let pathname = parsed.pathname;
  if (activeBasePath && pathname.startsWith(activeBasePath)) {
    pathname = pathname.slice(activeBasePath.length) || '/';
  }

  if (pathname === '/' || pathname === '/manifest') {
    const platform = req.headers?.['expo-platform'];
    if (platform === 'ios' || platform === 'android') {
      return serveManifest(platform, res, staticRoot);
    }

    if (pathname === '/') {
      return serveLandingPage(req, res, landingPageTemplate, appName, activeBasePath);
    }
  }

  serveStaticFile(pathname, res, staticRoot);
}

function createStaticServer(options = {}) {
  const landingPageTemplate =
    options.landingPageTemplate ?? fs.readFileSync(TEMPLATE_PATH, 'utf-8');
  const appName = options.appName ?? getAppName();
  const staticRoot = options.staticRoot ?? STATIC_ROOT;
  const activeBasePath = options.basePath ?? basePath;
  return http.createServer((req, res) =>
    handleRequest(req, res, {
      landingPageTemplate,
      appName,
      staticRoot,
      activeBasePath,
    }),
  );
}

if (require.main === module) {
  const server = createStaticServer();
  const port = parseInt(process.env.PORT || '3000', 10);
  server.listen(port, '0.0.0.0', () => {
    console.log(`Serving static Expo build on port ${port}`);
  });
}

module.exports = {
  createStaticServer,
  escapeHtml,
  handleRequest,
  parseRequestUrl,
  resolveLandingUrls,
  resolveStaticFilePath,
  serveLandingPage,
  serveStaticFile,
};
