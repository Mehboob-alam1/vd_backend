const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const COOKIES_FILE = process.env.COOKIES_FILE || path.join(__dirname, 'cookies.txt');
const REQUEST_TIMEOUT_MS = Number(process.env.YTDLP_TIMEOUT_MS || 90000);

app.use(cors());
app.use(express.json({ limit: '1mb' }));

function cleanUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl).trim());
    // Strip tracking params that sometimes break extractors
    ['igsh', 'igshid', 'utm_source', 'utm_medium', 'utm_campaign', 'fbclid'].forEach((p) => {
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
    isFacebook: u.includes('facebook.com') || u.includes('fb.com') || u.includes('fb.watch'),
    isTiktok: u.includes('tiktok.com') || u.includes('vt.tiktok.com'),
    isYoutube: u.includes('youtube.com') || u.includes('youtu.be') || u.includes('youtube.com/shorts'),
  };
}

function hasCookies() {
  try {
    return fs.existsSync(COOKIES_FILE) && fs.statSync(COOKIES_FILE).size > 0;
  } catch {
    return false;
  }
}

function buildYtDlpArgs(url) {
  const { isInstagram, isFacebook, isTiktok, isYoutube } = detectPlatform(url);
  const isPlaylist = isYoutube && (url.includes('playlist') || url.includes('list='));

  const args = [
    '--dump-json',
    '--no-warnings',
    '--no-check-certificates',
    '--no-playlist',
    '--socket-timeout', '30',
    '--retries', '3',
    '--fragment-retries', '3',
  ];

  if (isPlaylist) {
    // replace --no-playlist
    const idx = args.indexOf('--no-playlist');
    if (idx !== -1) args.splice(idx, 1);
    args.push('--yes-playlist');
  }

  // Browser TLS fingerprint — required for Instagram (and helps TikTok/FB)
  if (isInstagram || isTiktok || isFacebook) {
    args.push('--impersonate', 'chrome');
  }

  if (hasCookies()) {
    args.push('--cookies', COOKIES_FILE);
  }

  if (isInstagram) {
    args.push(
      '--add-header',
      'User-Agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      '--add-header',
      'Accept-Language:en-US,en;q=0.9',
      '--add-header',
      'Referer:https://www.instagram.com/'
    );
  } else if (isFacebook) {
    args.push(
      '--add-header',
      'User-Agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      '--add-header',
      'Referer:https://www.facebook.com/'
    );
  } else if (isTiktok) {
    args.push(
      '--force-ipv4',
      '--add-header',
      'User-Agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      '--add-header',
      'Referer:https://www.tiktok.com/'
    );
  } else if (isYoutube) {
    // Multiple clients improve success on cloud IPs
    args.push(
      '--extractor-args',
      'youtube:player_client=android,ios,web'
    );
  }

  args.push(url);
  return args;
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

function pickFormats(videoInfo, isTiktok) {
  const allQualities = [];
  const seenHeights = new Set();
  const formats = Array.isArray(videoInfo.formats) ? videoInfo.formats : [];

  let combinedFormats = formats.filter((f) =>
    f.vcodec !== 'none' &&
    f.acodec !== 'none' &&
    (f.ext === 'mp4' || f.ext === 'webm' || !f.ext) &&
    f.url &&
    f.height
  );

  if (isTiktok) {
    combinedFormats = combinedFormats.filter((f) => !(f.url && f.url.includes('qs=14')));
  }

  combinedFormats.sort((a, b) => (b.height || 0) - (a.height || 0));

  for (const fmt of combinedFormats) {
    if (!seenHeights.has(fmt.height)) {
      seenHeights.add(fmt.height);
      allQualities.push({
        quality: `${fmt.height}p`,
        video_url: fmt.url,
        height: fmt.height,
      });
    }
  }

  if (allQualities.length === 0) {
    const videoOnly = formats
      .filter((f) => f.vcodec !== 'none' && f.url && (f.ext === 'mp4' || f.height))
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    for (const fmt of videoOnly) {
      const h = fmt.height || 0;
      if (h && seenHeights.has(h)) continue;
      if (h) seenHeights.add(h);
      allQualities.push({
        quality: h ? `${h}p` : 'Auto',
        video_url: fmt.url,
        height: h,
      });
      if (allQualities.length >= 5) break;
    }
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

function friendlyError(raw) {
  const msg = String(raw || '');
  if (/empty media response|login required|cookies/i.test(msg)) {
    return 'Instagram blocked the request. Public reels sometimes need cookies on cloud servers. Try another link, or add cookies.txt on the server.';
  }
  if (/Sign in to confirm|bot|confirm you.?re not a bot|HTTP Error 403/i.test(msg)) {
    return 'YouTube blocked this cloud IP. Try again later or add cookies.txt.';
  }
  if (/Unable to extract|Unsupported URL|No video/i.test(msg)) {
    return 'Could not extract video from this URL. Make sure the link is public.';
  }
  if (/timed out/i.test(msg)) {
    return 'Video fetch timed out. Please try again.';
  }
  // Keep response readable for the app
  return msg.split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 500);
}

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Video Downloader API is running',
    cookies: hasCookies(),
  });
});

app.post('/api/fetch-video', async (req, res) => {
  const rawUrl = req.body?.url;

  if (!rawUrl) {
    return res.status(400).json({ error: 'URL is required', status: 'error' });
  }

  const url = cleanUrl(rawUrl);
  const { isTiktok } = detectPlatform(url);

  console.log('🔥 Fetching:', url);
  console.log('🍪 Cookies:', hasCookies() ? `yes (${COOKIES_FILE})` : 'no');

  try {
    const args = buildYtDlpArgs(url);
    console.log('▶️ yt-dlp', args.join(' '));

    const { stdout } = await runYtDlp(args);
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
      error: friendlyError(error.message),
    });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`🍪 Cookies file: ${COOKIES_FILE} (${hasCookies() ? 'found' : 'missing'})`);
});
