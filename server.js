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

  try {
    const command = `yt-dlp --dump-json --no-warnings "${url}"`;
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

        // ✅ Saari unique qualities nikalo
        const allQualities = [];
        const seenHeights = new Set();

        // Pehle best combined (video+audio) formats
        const combinedFormats = videoInfo.formats.filter(f =>
          f.vcodec !== 'none' && f.acodec !== 'none' && f.ext === 'mp4' && f.height
        );

        // Sort by height descending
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

        // Agar combined nahi mila to video-only formats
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

        if (allQualities.length === 0) continue;

        // ✅ Default: Full HD (1080p) ya jo sabse upar hai
        const defaultQuality = allQualities.find(q => q.height === 1080)
          || allQualities.find(q => q.height === 720)
          || allQualities[0];

        mediaItems.push({
          id: videoInfo.id || `video_${i + 1}`,
          title: videoInfo.title || `Video ${i + 1}`,
          thumbnail: videoInfo.thumbnail || videoInfo.thumbnails?.[0]?.url || '',
          video_url: defaultQuality.video_url,
          quality: defaultQuality.quality,
          all_qualities: allQualities, // ✅ Saari qualities
          type: 'video'
        });

      } catch (parseError) {
        console.error(`❌ Parse error line ${i + 1}:`, parseError.message);
        continue;
      }
    }

    if (mediaItems.length === 0) {
      return res.status(500).json({ status: 'error', error: 'No videos found' });
    }

    res.json({
      status: 'success',
      data: { items: mediaItems, count: mediaItems.length, isPrivate: false }
    });

  } catch (error) {
    console.error('🔴 Error:', error.message);
    res.status(500).json({ status: 'error', error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});