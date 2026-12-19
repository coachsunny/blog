/**
 * 心茶記 (Mind Tea Journal) · YouTube Shorts 自動上傳與 OAuth2 授權腳本
 *
 * 使用方式：
 *   node scripts/publish_youtube.js --auth
 *   node scripts/publish_youtube.js [--dir <social_posts目錄>] [--dry-run] [--force] [--no-notify]
 *
 * 環境變數 (.env)：
 *   YOUTUBE_CLIENT_ID
 *   YOUTUBE_CLIENT_SECRET
 *   YOUTUBE_REFRESH_TOKEN
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const tg = require('./telegram_bot');

const ROOT_DIR = path.resolve(__dirname, '..');
const SOCIAL_DIR = path.join(ROOT_DIR, 'social_posts');
const POSTS_DIR = path.join(ROOT_DIR, '_posts');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const REDIRECT_URI = 'http://localhost:8765/callback';
const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly'
].join(' ');

const FORBIDDEN_DOMAINS = [
  'sunnycoach.com',
  'coachsunny.com',
  'coachsunny.github.io',
  'sunnycoach.github.io'
];

function getTaipeiDateStr() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function parseArgs(argv) {
  const args = { auth: false, dryRun: false, force: false, notify: true, dir: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--auth') args.auth = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--force') args.force = true;
    else if (a === '--no-notify') args.notify = false;
    else if (a === '--dir' && argv[i + 1]) args.dir = argv[++i];
  }
  return args;
}

function upsertEnv(updates) {
  let content = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
  for (const [key, val] of Object.entries(updates)) {
    const re = new RegExp(`^${key}=.*$`, 'm');
    if (re.test(content)) {
      content = content.replace(re, `${key}=${val}`);
    } else {
      if (content.length && !content.endsWith('\n')) content += '\n';
      content += `${key}=${val}\n`;
    }
    process.env[key] = val;
  }
  fs.writeFileSync(ENV_PATH, content, 'utf8');
}

function buildAuthUrl(clientId) {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  return u.toString();
}

async function runAuthFlow() {
  tg.loadEnv();
  const clientId = process.env.YOUTUBE_CLIENT_ID;
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('缺少 YOUTUBE_CLIENT_ID 或 YOUTUBE_CLIENT_SECRET');
  }

  const authUrl = buildAuthUrl(clientId);
  console.log(`AUTH_URL=${authUrl}`);

  await new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url, 'http://localhost:8765');
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const err = reqUrl.searchParams.get('error');
        const code = reqUrl.searchParams.get('code');
        if (err || !code) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<h2>授權未完成</h2><p>${err || '未收到授權碼'}</p>`);
          server.close();
          reject(new Error(err || 'Missing auth code'));
          return;
        }

        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: REDIRECT_URI,
            grant_type: 'authorization_code'
          })
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.refresh_token) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<h2>換取 Refresh Token 失敗</h2><pre>${JSON.stringify(tokenData, null, 2)}</pre>`);
          server.close();
          reject(new Error(`Token exchange failed: ${JSON.stringify(tokenData)}`));
          return;
        }

        let channelId = '';
        let channelTitle = '';
        const chRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` }
        });
        const chData = await chRes.json();
        if (chData.items && chData.items.length > 0) {
          channelId = chData.items[0].id || '';
          channelTitle = chData.items[0].snippet?.title || '';
        }

        upsertEnv({
          YOUTUBE_REFRESH_TOKEN: tokenData.refresh_token,
          ...(channelId ? { YOUTUBE_CHANNEL_ID: channelId } : {}),
          ...(channelTitle ? { YOUTUBE_CHANNEL_TITLE: channelTitle } : {})
        });

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <div style="font-family:sans-serif;max-width:520px;margin:60px auto;text-align:center;">
            <h2>✅ YouTube 授權成功！</h2>
            <p>已綁定頻道：<strong>${channelTitle || '已授權 YouTube 頻道'}</strong> (${channelId || 'OK'})</p>
            <p>Refresh Token 已安全存入 .env，您可以關閉這個分頁了。</p>
          </div>
        `);
        console.log(`AUTH_SUCCESS channel="${channelTitle}" id="${channelId}"`);
        server.close();
        resolve();
      } catch (e) {
        server.close();
        reject(e);
      }
    });

    server.listen(8765, '127.0.0.1', () => {
      console.log('LISTENING=http://127.0.0.1:8765/callback');
    });
  });
}

function resolveTargetDir(explicitDir) {
  if (explicitDir) {
    const abs = path.isAbsolute(explicitDir) ? explicitDir : path.resolve(ROOT_DIR, explicitDir);
    if (!fs.existsSync(abs)) throw new Error(`找不到指定目錄: ${abs}`);
    return abs;
  }
  const today = getTaipeiDateStr();
  const dirs = fs.readdirSync(SOCIAL_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name.startsWith(`${today}_`))
    .map(d => path.join(SOCIAL_DIR, d.name))
    .sort();
  if (dirs.length === 0) throw new Error(`找不到今日 (${today}) 的 social_posts 目錄`);
  return dirs[dirs.length - 1];
}

function assertNoForbiddenDomains(text) {
  const lower = (text || '').toLowerCase();
  for (const bad of FORBIDDEN_DOMAINS) {
    const escaped = bad.replace(/\./g, '\\.');
    const re = new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:$|[^a-z0-9-])`, 'i');
    if (re.test(lower)) {
      throw new Error(`偵測到禁用網域 (${bad})，違反心茶記網址規範，已中止發布`);
    }
  }
}

function buildMetadata(targetDir) {
  const dirName = path.basename(targetDir);
  const datePrefix = dirName.slice(0, 10);
  const fallbackTopic = dirName.slice(11).replace(/_/g, ' ');

  const threadsPath = path.join(targetDir, '03_Threads.txt');
  const threadsText = fs.existsSync(threadsPath) ? fs.readFileSync(threadsPath, 'utf8').trim() : '';

  let slug = '';
  if (fs.existsSync(POSTS_DIR)) {
    const postFile = fs.readdirSync(POSTS_DIR).find(f => f.startsWith(`${datePrefix}-`) && f.endsWith('.md'));
    if (postFile) slug = postFile.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
  }
  const permalink = slug ? `https://blog.portal-coachsunny.com/post/${slug}/` : 'https://blog.portal-coachsunny.com/';

  const firstLine = (threadsText.split(/\r?\n/).find(l => l.trim().length > 4) || fallbackTopic).trim();
  const cleanTitleBase = firstLine.replace(/^[🌿🍵✨💡🔥📌👉🔍\s]+/, '').slice(0, 82);
  const title = `${cleanTitleBase} #Shorts #心茶記`.slice(0, 100);

  const bodyPreview = threadsText
    ? threadsText.replace(/https?:\/\/\S+/g, '').trim()
    : `${fallbackTopic}\n\n在忙碌與壓力之間，給自己一盞茶的覺察時間。`;

  const description = [
    bodyPreview,
    '',
    `🍵 完整深度長文收錄於《心茶記》專欄：${permalink}`,
    '☕ 瀏覽器搜尋「心茶記 教練」即可閱讀全系列文章',
    '',
    '#Shorts #心茶記 #心理學 #自我覺察 #ICF教練 #情緒內耗'
  ].join('\n').slice(0, 4900);

  assertNoForbiddenDomains(title);
  assertNoForbiddenDomains(description);

  return {
    title,
    description,
    tags: ['心茶記', '心理學', '自我覺察', 'ICF教練', '情緒內耗', 'Shorts']
  };
}

async function getAccessToken() {
  const clientId = process.env.YOUTUBE_CLIENT_ID;
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;
  const refreshToken = process.env.YOUTUBE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('缺少 YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET / YOUTUBE_REFRESH_TOKEN，請先執行 --auth');
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`YouTube Access Token 更新失敗: ${JSON.stringify(data)}`);
  }
  return data.access_token;
}

async function uploadShort(videoPath, metadata, accessToken) {
  const stat = fs.statSync(videoPath);
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(stat.size),
        'X-Upload-Content-Type': 'video/mp4'
      },
      body: JSON.stringify({
        snippet: {
          title: metadata.title,
          description: metadata.description,
          tags: metadata.tags,
          categoryId: '27',
          defaultLanguage: 'zh-Hant',
          defaultAudioLanguage: 'zh-Hant'
        },
        status: {
          privacyStatus: 'public',
          selfDeclaredMadeForKids: false
        }
      })
    }
  );

  if (!initRes.ok) {
    const errText = await initRes.text();
    throw new Error(`初始化 YouTube 上傳失敗 (${initRes.status}): ${errText}`);
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) throw new Error('YouTube 未回傳 upload location URL');

  const fileBuf = fs.readFileSync(videoPath);
  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Length': String(stat.size),
      'Content-Type': 'video/mp4'
    },
    body: fileBuf
  });

  const data = await putRes.json();
  if (!putRes.ok || !data.id) {
    throw new Error(`YouTube 影片上傳失敗 (${putRes.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

async function publishToYouTube({ targetDir: explicitDir = null, dryRun = false, force = false, notify = true } = {}) {
  tg.loadEnv();
  const targetDir = resolveTargetDir(explicitDir);
  const dirName = path.basename(targetDir);
  const receiptPath = path.join(targetDir, '.youtube_published.json');

  if (fs.existsSync(receiptPath) && !force) {
    const prev = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    console.log(`⏭️ ${dirName} 已發布過 YouTube Shorts (id=${prev.id})，略過重複上傳。`);
    return prev;
  }

  const videoPath = path.join(targetDir, 'short_video.mp4');
  if (!fs.existsSync(videoPath)) {
    throw new Error(`找不到短影音檔案: ${videoPath}`);
  }

  const metadata = buildMetadata(targetDir);
  console.log(`🎬 準備上傳 YouTube Shorts：${dirName}`);
  console.log(`   標題：${metadata.title}`);

  if (dryRun) {
    console.log('🧪 [DRY-RUN] 檢查通過，未實際上傳。');
    return null;
  }

  const accessToken = await getAccessToken();
  const uploaded = await uploadShort(videoPath, metadata, accessToken);
  const videoUrl = `https://www.youtube.com/shorts/${uploaded.id}`;
  const receipt = {
    id: uploaded.id,
    url: videoUrl,
    title: metadata.title,
    publishedAt: new Date().toISOString()
  };

  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), 'utf8');

  console.log(`✅ YouTube Shorts 發布成功：${videoUrl}`);

  if (notify) {
    await tg.sendMessage(
      `▶️ YouTube Shorts 自動發布成功\n目錄：${dirName}\n標題：${metadata.title}\n連結：${videoUrl}`,
      { parse_mode: undefined }
    );
  }
  return receipt;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.auth) {
    await runAuthFlow();
    return;
  }
  await publishToYouTube({
    targetDir: args.dir,
    dryRun: args.dryRun,
    force: args.force,
    notify: args.notify
  });
}

if (require.main === module) {
  main().catch(err => {
    console.error('❌ YouTube 發布失敗:', err.message);
    process.exit(1);
  });
}

module.exports = { publishToYouTube };
