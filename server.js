const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const COOKIES_FILE = process.env.COOKIES_FILE || path.join(__dirname, 'cookies.txt');
const REQUEST_TIMEOUT_MS = Number(process.env.YTDLP_TIMEOUT_MS || 120000);
const PROXY_URL = process.env.PROXY_URL || process.env.HTTPS_PROXY || '';

app.use(cors());
app.use(express.json({ limit: '1mb' }));

/** Load cookies from Railway env vars into cookies.txt (Netscape format). */
function bootstrapCookiesFromEnv() {
  try {
    let content = process.env.COOKIES_CONTENT || '';
    if (!content && process.env.COOKIES_BASE64) {
      content = Buffer.from(process.env.COOKIES_BASE64, 'base64').toString('utf8');
    }
    content = String(content || '').trim();
    if (!content) return false;

    // Accept pasted cookie exports that forgot the header
    if (!content.includes('# Netscape') && !content.includes('# HTTP Cookie File')) {
      content = `# Netscape HTTP Cookie File\n${content}`;
    }

    fs.writeFileSync(COOKIES_FILE, content, 'utf8');
    console.log(`🍪 Wrote cookies file (${content.length} chars) → ${COOKIES_FILE}`);
    return true;
  } catch (err) {
    console.error('🍪 Failed to write cookies from env:', err.message);
    return false;
  }
}

bootstrapCookiesFromEnv();

function cleanUrl(rawUrl) {
  try {
    let input = String(rawUrl).trim();

    // Normalize common short / share hosts
    input = input
      .replace('://m.facebook.com/', '://www.facebook.com/')
      .replace('://m.youtube.com/', '://www.youtube.com/')
      .replace('://www.youtu.be/', '://youtu.be/')
      .replace('://vm.tiktok.com/', '://www.tiktok.com/');

    const u = new URL(input);
    ['igsh', 'igshid', 'utm_source', 'utm_medium', 'utm_campaign', 'fbclid', 'si', 'feature'].forEach((p) => {
      u.searchParams.delete(p);
    });
    return u.toString();
  } catch {
    return String(rawUrl).trim();
  }
}

function detectPlatform(url) {
  const u = url.toLowerCase();
  return {
    isInstagram: u.includes('instagram.com') || u.includes('instagr.am'),
    isFacebook:
      u.includes('facebook.com') ||
      u.includes('fb.com') ||
      u.includes('fb.watch') ||
      u.includes('fb.gg'),
    isTiktok: u.includes('tiktok.com') || u.includes('vt.tiktok.com'),
    isYoutube: u.includes('youtube.com') || u.includes('youtu.be'),
  };
}

function hasCookies() {
  try {
    return fs.existsSync(COOKIES_FILE) && fs.statSync(COOKIES_FILE).size > 0;
  } catch {
    return false;
  }
}

function baseArgs() {
  const args = [
    '--dump-json',
    '--no-warnings',
    '--no-check-certificates',
    '--no-playlist',
    '--socket-timeout', '30',
    '--retries', '5',
    '--fragment-retries', '5',
    '--geo-bypass',
  ];

  if (PROXY_URL) {
    args.push('--proxy', PROXY_URL);
  }

  if (hasCookies()) {
    args.push('--cookies', COOKIES_FILE);
  }

  return args;
}

/**
 * Build ordered strategies. First success wins.
 * YouTube: prefer clients that don't need PO tokens on datacenter IPs.
 */
function buildStrategies(url) {
  const { isInstagram, isFacebook, isTiktok, isYoutube } = detectPlatform(url);
  const isPlaylist = isYoutube && (url.includes('playlist') || /[?&]list=/.test(url)) && !url.includes('watch?v=');
  const strategies = [];

  const withPlaylist = (args) => {
    if (!isPlaylist) return args;
    const out = args.filter((a) => a !== '--no-playlist');
    out.push('--yes-playlist');
    return out;
  };

  if (isYoutube) {
    // android_vr: no PO token required, progressive formats
    strategies.push({
      name: 'youtube-android_vr',
      args: withPlaylist([
        ...baseArgs(),
        '--js-runtimes', 'node',
        '--remote-components', 'ejs:github',
        '--extractor-args', 'youtube:player_client=android_vr',
        url,
      ]),
    });

    // web_safari: HLS formats, often works without PO for metadata/urls
    strategies.push({
      name: 'youtube-web_safari',
      args: withPlaylist([
        ...baseArgs(),
        '--js-runtimes', 'node',
        '--remote-components', 'ejs:github',
        '--extractor-args', 'youtube:player_client=web_safari',
        url,
      ]),
    });

    // web_embedded: embeddable videos, no PO
    strategies.push({
      name: 'youtube-web_embedded',
      args: withPlaylist([
        ...baseArgs(),
        '--js-runtimes', 'node',
        '--remote-components', 'ejs:github',
        '--extractor-args', 'youtube:player_client=web_embedded',
        url,
      ]),
    });

    // tv + mweb fallback
    strategies.push({
      name: 'youtube-tv-mweb',
      args: withPlaylist([
        ...baseArgs(),
        '--js-runtimes', 'node',
        '--remote-components', 'ejs:github',
        '--extractor-args', 'youtube:player_client=tv,mweb,android_vr',
        url,
      ]),
    });
  } else if (isTiktok) {
    strategies.push({
      name: 'tiktok-impersonate',
      args: [
        ...baseArgs(),
        '--impersonate', 'chrome',
        '--force-ipv4',
        '--add-header', 'Referer:https://www.tiktok.com/',
        url,
      ],
    });

    strategies.push({
      name: 'tiktok-mobile-api',
      args: [
        ...baseArgs(),
        '--impersonate', 'chrome://110',
        '--force-ipv4',
        '--extractor-args', 'tiktok:api_hostname=api16-normal-c-useast1a.tiktokv.com;app_info=7354952906226026501',
        '--add-header',
        'User-Agent:Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        '--add-header', 'Referer:https://www.tiktok.com/',
        url,
      ],
    });

    strategies.push({
      name: 'tiktok-basic',
      args: [
        ...baseArgs(),
        '--force-ipv4',
        url,
      ],
    });
  } else if (isFacebook) {
    strategies.push({
      name: 'facebook-impersonate',
      args: [
        ...baseArgs(),
        '--impersonate', 'chrome',
        '--add-header', 'Referer:https://www.facebook.com/',
        url,
      ],
    });

    strategies.push({
      name: 'facebook-mobile',
      args: [
        ...baseArgs(),
        '--impersonate', 'chrome://110',
        '--add-header',
        'User-Agent:Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        '--add-header', 'Referer:https://m.facebook.com/',
        url,
      ],
    });

    strategies.push({
      name: 'facebook-basic',
      args: [
        ...baseArgs(),
        url,
      ],
    });
  } else if (isInstagram) {
    strategies.push({
      name: 'instagram-impersonate',
      args: [
        ...baseArgs(),
        '--impersonate', 'chrome',
        '--add-header', 'Referer:https://www.instagram.com/',
        url,
      ],
    });

    strategies.push({
      name: 'instagram-chrome110',
      args: [
        ...baseArgs(),
        '--impersonate', 'chrome://110',
        '--add-header', 'Referer:https://www.instagram.com/',
        url,
      ],
    });
  } else {
    strategies.push({
      name: 'generic',
      args: [...baseArgs(), '--impersonate', 'chrome', url],
    });
  }

  return strategies;
}

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('yt-dlp', args, {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`yt-dlp timed out after ${REQUEST_TIMEOUT_MS}ms`));
    }, REQUEST_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0 && stdout.trim()) {
        resolve({ stdout, stderr });
      } else {
        const msg = (stderr || stdout || `yt-dlp exited with code ${code}`).trim();
        reject(new Error(msg));
      }
    });
  });
}

async function fetchWithFallbacks(url) {
  const strategies = buildStrategies(url);
  const errors = [];

  for (const strategy of strategies) {
    try {
      console.log(`▶️ try: ${strategy.name}`);
      const result = await runYtDlp(strategy.args);
      console.log(`✅ ok: ${strategy.name}`);
      return result;
    } catch (err) {
      console.error(`❌ fail: ${strategy.name}:`, String(err.message).slice(0, 300));
      errors.push(`${strategy.name}: ${String(err.message).slice(0, 200)}`);
    }
  }

  throw new Error(errors.join(' | ') || 'All strategies failed');
}

function pickFormats(videoInfo, isTiktok) {
  const allQualities = [];
  const seenHeights = new Set();
  const formats = Array.isArray(videoInfo.formats) ? videoInfo.formats : [];

  // Prefer progressive mp4 with audio+video (best for mobile apps)
  let combinedFormats = formats.filter(
    (f) =>
      f.url &&
      f.vcodec !== 'none' &&
      f.acodec !== 'none' &&
      f.protocol !== 'mhtml' &&
      (f.ext === 'mp4' || f.container === 'mp4' || f.format_id === '18' || f.format_id === '22')
  );

  if (combinedFormats.length === 0) {
    combinedFormats = formats.filter(
      (f) =>
        f.url &&
        f.vcodec !== 'none' &&
        f.acodec !== 'none' &&
        !String(f.protocol || '').includes('m3u8') &&
        !String(f.protocol || '').includes('dash')
    );
  }

  // Fall back to any video URL including HLS (better than nothing)
  if (combinedFormats.length === 0) {
    combinedFormats = formats.filter((f) => f.url && f.vcodec !== 'none');
  }

  if (isTiktok) {
    combinedFormats = combinedFormats.filter((f) => !(f.url && f.url.includes('qs=14')));
  }

  combinedFormats.sort((a, b) => (b.height || b.tbr || 0) - (a.height || a.tbr || 0));

  for (const fmt of combinedFormats) {
    const h = fmt.height || 0;
    const key = h || fmt.format_id || fmt.url;
    if (seenHeights.has(key)) continue;
    seenHeights.add(key);
    allQualities.push({
      quality: h ? `${h}p` : fmt.format_note || fmt.format_id || 'Auto',
      video_url: fmt.url,
      height: h,
    });
    if (allQualities.length >= 8) break;
  }

  if (allQualities.length === 0 && videoInfo.url) {
    allQualities.push({
      quality: 'Auto',
      video_url: videoInfo.url,
      height: 0,
    });
  }

  return allQualities;
}

function friendlyError(raw, platform = {}) {
  const msg = String(raw || '');
  const needsAuth = /login required|cookies|empty media response|rate-limit reached/i.test(msg);
  const blocked = /Sign in to confirm|not a bot|HTTP Error 403|Requested format is not available|blocked/i.test(msg);

  if (needsAuth || blocked) {
    if (platform.isFacebook) {
      return 'Facebook blocked the cloud server. Add COOKIES_CONTENT in Railway (export facebook.com cookies while logged in).';
    }
    if (platform.isYoutube) {
      return 'YouTube blocked the cloud server. Add COOKIES_CONTENT in Railway (export youtube.com cookies) or set PROXY_URL.';
    }
    if (platform.isTiktok) {
      return 'TikTok blocked the cloud server. Add COOKIES_CONTENT in Railway (export tiktok.com cookies) or set PROXY_URL.';
    }
    if (platform.isInstagram) {
      return 'Instagram blocked the cloud server. Add COOKIES_CONTENT in Railway (export instagram.com cookies while logged in).';
    }
    return 'Platform blocked this cloud IP. Add COOKIES_CONTENT or PROXY_URL in Railway Variables.';
  }
  if (/Unable to extract|Unsupported URL|No video formats/i.test(msg)) {
    return 'Could not extract video. Make sure the link is public and not region-locked.';
  }
  if (/timed out/i.test(msg)) {
    return 'Video fetch timed out. Please try again.';
  }
  return msg.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 500);
}

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Video Downloader API is running',
    cookies: hasCookies(),
    proxy: Boolean(PROXY_URL),
    tip: hasCookies()
      ? undefined
      : 'Set Railway variable COOKIES_CONTENT with Netscape cookies.txt export to unlock Facebook/Instagram/YouTube/TikTok.',
  });
});

app.post('/api/fetch-video', async (req, res) => {
  const rawUrl = req.body?.url;

  if (!rawUrl) {
    return res.status(400).json({ error: 'URL is required', status: 'error' });
  }

  const url = cleanUrl(rawUrl);
  const platform = detectPlatform(url);
  const { isTiktok } = platform;

  console.log('🔥 Fetching:', url);
  console.log('🍪 Cookies:', hasCookies() ? 'yes' : 'no', '| proxy:', PROXY_URL ? 'yes' : 'no');

  try {
    const { stdout } = await fetchWithFallbacks(url);
    const lines = stdout.trim().split('\n').filter((line) => line.trim());
    const mediaItems = [];

    for (let i = 0; i < lines.length; i++) {
      try {
        const videoInfo = JSON.parse(lines[i]);
        const allQualities = pickFormats(videoInfo, isTiktok);
        if (allQualities.length === 0) continue;

        const defaultQuality =
          allQualities.find((q) => q.height === 1080) ||
          allQualities.find((q) => q.height === 720) ||
          allQualities.find((q) => q.height === 360) ||
          allQualities[0];

        mediaItems.push({
          id: videoInfo.id || `video_${i + 1}`,
          title: videoInfo.title || `Video ${i + 1}`,
          thumbnail: videoInfo.thumbnail || videoInfo.thumbnails?.[0]?.url || '',
          video_url: defaultQuality.video_url,
          quality: defaultQuality.quality,
          all_qualities: allQualities,
          type: 'video',
        });
      } catch (parseError) {
        console.error(`❌ Parse error line ${i + 1}:`, parseError.message);
      }
    }

    if (mediaItems.length === 0) {
      return res.status(200).json({
        status: 'success',
        data: {
          items: [],
          count: 0,
          isPrivate: false,
          errorMsg: 'Video fetch nahi ho saka.',
        },
      });
    }

    return res.json({
      status: 'success',
      data: {
        items: mediaItems,
        count: mediaItems.length,
        isPrivate: false,
      },
    });
  } catch (error) {
    console.error('🔴 Error:', error.message);
    return res.status(500).json({
      status: 'error',
      error: friendlyError(error.message, platform),
      needsCookies: !hasCookies(),
      cookiesLoaded: hasCookies(),
    });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`🍪 Cookies: ${hasCookies() ? 'found' : 'missing'} | proxy: ${PROXY_URL ? 'set' : 'none'}`);
});
