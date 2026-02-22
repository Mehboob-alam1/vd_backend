const express = require('express');
const cors = require('cors');
const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'Video Downloader API is running' });
});

app.post('/api/fetch-video', async (req, res) => {
  const { url } = req.body;

  if (!url) {
    return res.status(400).json({ error: 'URL is required', status: 'error' });
  }

  console.log('🔥 Fetching:', url);

  const isInstagram = url.includes('instagram.com');
  const isFacebook = url.includes('facebook.com') || url.includes('fb.com') || url.includes('fb.watch');
  const isTiktok = url.includes('tiktok.com') || url.includes('vt.tiktok.com');
  const isYoutube = url.includes('youtube.com') || url.includes('youtu.be');

  try {
    let command;

    if (isInstagram) {
      command = `yt-dlp --dump-json --no-warnings \
        --no-check-certificates \
        --add-header "User-Agent:Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" \
        --add-header "Accept:text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" \
        --add-header "Accept-Language:en-US,en;q=0.9" \
        --add-header "Referer:https://www.instagram.com/" \
        "${url}"`;

    } else if (isFacebook) {
      command = `yt-dlp --dump-json --no-warnings \
        --no-check-certificates \
        --add-header "User-Agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" \
        --add-header "Accept:text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" \
        --add-header "Accept-Language:en-US,en;q=0.5" \
        --add-header "Referer:https://www.facebook.com/" \
        "${url}"`;

    } else if (isTiktok) {
      command = `yt-dlp --dump-json --no-warnings \
        --no-check-certificates \
        --extractor-args "tiktok:api_hostname=api16-normal-c-useast1a.tiktokv.com;app_version=26.1.3;app_name=trill" \
        --add-header "User-Agent:Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" \
        --add-header "Referer:https://www.tiktok.com/" \
        "${url}"`;

    } else if (isYoutube) {
      const isPlaylist = url.includes('playlist') || url.includes('list=');
      if (isPlaylist) {
        command = `yt-dlp --dump-json --no-warnings \
          --no-check-certificates \
          --yes-playlist \
          --flat-playlist \
          --extractor-args "youtube:player_client=android,web" \
          --add-header "User-Agent:com.google.android.youtube/17.36.4 (Linux; U; Android 12; GB) gzip" \
          "${url}"`;
      } else {
        command = `yt-dlp --dump-json --no-warnings \
          --no-check-certificates \
          --extractor-args "youtube:player_client=android,web" \
          --add-header "User-Agent:com.google.android.youtube/17.36.4 (Linux; U; Android 12; GB) gzip" \
          "${url}"`;
      }

    } else {
      command = `yt-dlp --dump-json --no-warnings "${url}"`;
    }

    const { stdout } = await execPromise(command, {
      maxBuffer: 1024 * 1024 * 50,
      timeout: 60000
    });

    const lines = stdout.trim().split('\n').filter(line => line.trim());
    const mediaItems = [];

    for (let i = 0; i < lines.length; i++) {
      try {
        const videoInfo = JSON.parse(lines[i]);

        if (!videoInfo.formats || videoInfo.formats.length === 0) continue;

        const allQualities = [];
        const seenHeights = new Set();

        let combinedFormats;
        if (isTiktok) {
          combinedFormats = videoInfo.formats.filter(f =>
            f.vcodec !== 'none' &&
            f.acodec !== 'none' &&
            f.ext === 'mp4' &&
            f.height &&
            !(f.url && f.url.includes('qs=14'))
          );
        } else {
          combinedFormats = videoInfo.formats.filter(f =>
            f.vcodec !== 'none' && f.acodec !== 'none' && f.ext === 'mp4' && f.height
          );
        }

        combinedFormats.sort((a, b) => (b.height || 0) - (a.height || 0));

        for (const fmt of combinedFormats) {
          if (!seenHeights.has(fmt.height)) {
            seenHeights.add(fmt.height);
            allQualities.push({
              quality: `${fmt.height}p`,
              video_url: fmt.url,
              height: fmt.height
            });
          }
        }

        if (allQualities.length === 0) {
          const videoOnlyFormats = videoInfo.formats
            .filter(f => f.vcodec !== 'none' && f.ext === 'mp4' && f.height)
            .sort((a, b) => (b.height || 0) - (a.height || 0));

          for (const fmt of videoOnlyFormats) {
            if (!seenHeights.has(fmt.height)) {
              seenHeights.add(fmt.height);
              allQualities.push({
                quality: `${fmt.height}p`,
                video_url: fmt.url,
                height: fmt.height
              });
            }
          }
        }

        if (allQualities.length === 0) {
          const anyFormat = videoInfo.formats
            .filter(f => f.vcodec !== 'none' && f.url)
            .sort((a, b) => (b.height || 0) - (a.height || 0));

          for (const fmt of anyFormat.slice(0, 3)) {
            allQualities.push({
              quality: fmt.height ? `${fmt.height}p` : 'Auto',
              video_url: fmt.url,
              height: fmt.height || 0
            });
          }
        }

        if (allQualities.length === 0) continue;

        const defaultQuality = allQualities.find(q => q.height === 1080)
          || allQualities.find(q => q.height === 720)
          || allQualities[0];

        mediaItems.push({
          id: videoInfo.id || `video_${i + 1}`,
          title: videoInfo.title || `Video ${i + 1}`,
          thumbnail: videoInfo.thumbnail || videoInfo.thumbnails?.[0]?.url || '',
          video_url: defaultQuality.video_url,
          quality: defaultQuality.quality,
          all_qualities: allQualities,
          type: 'video'
        });

      } catch (parseError) {
        console.error(`❌ Parse error line ${i + 1}:`, parseError.message);
        continue;
      }
    }

    if (mediaItems.length === 0) {
      return res.status(200).json({
        status: 'success',
        data: {
          items: [],
          count: 0,
          isPrivate: false,
          errorMsg: 'Video fetch nahi ho saka.'
        }
      });
    }

    res.json({
      status: 'success',
      data: {
        items: mediaItems,
        count: mediaItems.length,
        isPrivate: false
      }
    });

  } catch (error) {
    console.error('🔴 Error:', error.message);
    res.status(500).json({
      status: 'error',
      error: error.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});