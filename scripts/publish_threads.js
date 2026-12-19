/**
 * 心茶記 (Mind Tea Journal) · Threads 自動發布與長效權杖續期腳本
 *
 * 使用方式：
 *   node scripts/publish_threads.js [--dir <social_posts目錄>] [--dry-run] [--force] [--no-notify]
 *   node scripts/publish_threads.js --refresh-token
 *
 * 環境變數 (.env)：
 *   THREADS_USER_ID       - Threads 用戶 ID (例如 29599948826330828)
 *   THREADS_ACCESS_TOKEN  - 長效 Threads Access Token (60 天效期，可自動續期)
 */

const fs = require('fs');
const path = require('path');
const tg = require('./telegram_bot');
const { splitMainPostAndFirstComment } = require('./social_comment_helper');

const ROOT_DIR = path.resolve(__dirname, '..');
const SOCIAL_DIR = path.join(ROOT_DIR, 'social_posts');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const GRAPH_VERSION = 'v1.0';
const MAX_THREADS_CHARS = 500;
const FORBIDDEN_DOMAINS = [
  'sunnycoach.com',
  'coachsunny.com',
  'coachsunny.github.io',
  'sunnycoach.github.io'
];

function getTaipeiDateStr() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function resolveTargetDir(explicitDir) {
  if (explicitDir) {
    const abs = path.isAbsolute(explicitDir) ? explicitDir : path.resolve(ROOT_DIR, explicitDir);
    if (!fs.existsSync(abs)) {
      throw new Error(`找不到指定目錄: ${abs}`);
    }
    return abs;
  }

  const today = getTaipeiDateStr();
  const dirs = fs.readdirSync(SOCIAL_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name.startsWith(`${today}_`))
    .map(d => path.join(SOCIAL_DIR, d.name))
    .sort();

  if (dirs.length === 0) {
    throw new Error(`找不到今日 (${today}) 的 social_posts 目錄，請使用 --dir 指定目錄`);
  }
  return dirs[dirs.length - 1];
}

function parseArgs(argv) {
  const args = { dryRun: false, force: false, notify: true, refreshToken: false, dir: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--force') args.force = true;
    else if (a === '--no-notify') args.notify = false;
    else if (a === '--refresh-token') args.refreshToken = true;
    else if (a === '--dir' && argv[i + 1]) args.dir = argv[++i];
  }
  return args;
}

function validateAndFitThreadsText(rawText) {
  const text = (rawText || '').trim();
  if (text.length < 20) {
    throw new Error('03_Threads.txt 內容過短或為空，已中止發布');
  }
  const lower = text.toLowerCase();
  for (const bad of FORBIDDEN_DOMAINS) {
    const escaped = bad.replace(/\./g, '\\.');
    const re = new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:$|[^a-z0-9-])`, 'i');
    if (re.test(lower)) {
      throw new Error(`偵測到禁用網域 (${bad})，違反心茶記網址規範，已中止發布`);
    }
  }
  if (text.length <= MAX_THREADS_CHARS) return text;

  // 若超過 500 字，保留文末完整連結行，裁剪前段內文
  const lines = text.split('\n');
  const urlIdx = lines.findIndex(l => l.includes('https://blog.portal-coachsunny.com/'));
  const footer = urlIdx >= 0 ? lines.slice(urlIdx).join('\n') : '';
  const body = urlIdx >= 0 ? lines.slice(0, urlIdx).join('\n') : text;
  const maxBody = MAX_THREADS_CHARS - (footer ? footer.length + 4 : 0);
  const trimmed = body.slice(0, Math.max(50, maxBody)).trimEnd() + '…';
  return footer ? `${trimmed}\n.\n${footer}` : trimmed.slice(0, MAX_THREADS_CHARS);
}

async function refreshThreadsToken() {
  tg.loadEnv();
  const token = (process.env.THREADS_ACCESS_TOKEN || '').trim();
  if (!token) throw new Error('缺少 THREADS_ACCESS_TOKEN');

  const url = `https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`;
  const resp = await fetch(url);
  const json = await resp.json();
  if (!resp.ok || json.error || !json.access_token) {
    throw new Error(`Threads 權杖續期失敗: ${JSON.stringify(json)}`);
  }

  if (fs.existsSync(ENV_PATH)) {
    let envContent = fs.readFileSync(ENV_PATH, 'utf8');
    const re = /^THREADS_ACCESS_TOKEN=.*$/m;
    envContent = re.test(envContent)
      ? envContent.replace(re, `THREADS_ACCESS_TOKEN=${json.access_token}`)
      : envContent.trimEnd() + `\nTHREADS_ACCESS_TOKEN=${json.access_token}\n`;
    fs.writeFileSync(ENV_PATH, envContent, 'utf8');
  }
  process.env.THREADS_ACCESS_TOKEN = json.access_token;
  console.log(`🔄 Threads 長效權杖已續期（新效期約 ${Math.round((json.expires_in || 5184000) / 86400)} 天）`);
  return json;
}

async function publishToThreads({ targetDir, dryRun, force, notify }) {
  tg.loadEnv();
  const userId = (process.env.THREADS_USER_ID || '').trim();
  const token = (process.env.THREADS_ACCESS_TOKEN || '').trim();

  if (!userId || !token) {
    throw new Error('缺少 THREADS_USER_ID 或 THREADS_ACCESS_TOKEN，請檢查 .env 設定');
  }

  const markerPath = path.join(targetDir, '.threads_published.json');
  if (!force && fs.existsSync(markerPath)) {
    const prev = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    console.log(`⏭️  此目錄已於 ${prev.publishedAt} 發布過 Threads (id=${prev.threadId})，跳過重複發布。`);
    return { skipped: true, ...prev };
  }

  const threadsTextPath = path.join(targetDir, '03_Threads.txt');
  if (!fs.existsSync(threadsTextPath)) {
    throw new Error(`找不到 Threads 文案: ${threadsTextPath}`);
  }
  const rawThreadsText = fs.readFileSync(threadsTextPath, 'utf8');
  validateAndFitThreadsText(rawThreadsText);
  const { mainText: mainRaw, commentText } = splitMainPostAndFirstComment(rawThreadsText);
  const text = validateAndFitThreadsText(mainRaw);

  // 檢查是否有公開的茶禪封面圖片 URL 可供 IMAGE 串文使用
  let imageUrl = null;
  const slugMatch = rawThreadsText.match(/https:\/\/blog\.portal-coachsunny\.com\/post\/([^/?#\s]+)\/?/i);
  if (slugMatch) {
    const slug = slugMatch[1];
    const candidateUrl = `https://blog.portal-coachsunny.com/social_assets/${slug}.jpg`;
    const localCover = path.join(ROOT_DIR, 'social_assets', `${slug}.jpg`);
    const maxAttempts = fs.existsSync(localCover) ? 4 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const headResp = await fetch(candidateUrl, { method: 'HEAD' });
        if (headResp.ok) {
          imageUrl = candidateUrl;
          break;
        }
      } catch (e) {}
      if (!dryRun && attempt < maxAttempts) {
        console.log(`⏳ 等待 GitHub Pages 封面生效 (${attempt}/${maxAttempts})...`);
        await new Promise(r => setTimeout(r, 12000));
      }
    }
  }

  console.log(`🧵 準備發布至 Threads (User ID: ${userId})`);
  console.log(`📁 來源目錄: ${path.basename(targetDir)}`);
  console.log(`🖼️  串文模式: ${imageUrl ? `IMAGE (${imageUrl})` : 'TEXT 純文字'}`);
  console.log(`📝 串文字數: ${text.length} / ${MAX_THREADS_CHARS} 字`);

  if (dryRun) {
    console.log('\n--- [DRY-RUN 預覽] ---');
    console.log(text);
    console.log('--- [DRY-RUN 驗證通過，未實際發送] ---');
    return { dryRun: true, imageUrl };
  }

  // Step 1: 建立串文容器
  const createParams = new URLSearchParams(
    imageUrl
      ? { media_type: 'IMAGE', image_url: imageUrl, text, access_token: token }
      : { media_type: 'TEXT', text, access_token: token }
  );
  const createResp = await fetch(`https://graph.threads.net/${GRAPH_VERSION}/${userId}/threads`, {
    method: 'POST',
    body: createParams
  });
  const createJson = await createResp.json();
  if (!createResp.ok || createJson.error || !createJson.id) {
    throw new Error(`Threads 建立容器失敗 (${createResp.status}): ${JSON.stringify(createJson)}`);
  }

  await new Promise(r => setTimeout(r, 2500));

  // Step 2: 正式發布串文
  const pubParams = new URLSearchParams({
    creation_id: createJson.id,
    access_token: token
  });
  const pubResp = await fetch(`https://graph.threads.net/${GRAPH_VERSION}/${userId}/threads_publish`, {
    method: 'POST',
    body: pubParams
  });
  const pubJson = await pubResp.json();
  if (!pubResp.ok || pubJson.error || !pubJson.id) {
    throw new Error(`Threads 發布失敗 (${pubResp.status}): ${JSON.stringify(pubJson)}`);
  }

  // Step 3: 若有文章連結，自動於第 2 樓回覆放連結（主串文保持 0 外部連結）
  if (commentText && pubJson.id) {
    try {
      const rCreate = await fetch(`https://graph.threads.net/${GRAPH_VERSION}/${userId}/threads`, {
        method: 'POST',
        body: new URLSearchParams({
          media_type: 'TEXT',
          text: commentText,
          reply_to_id: pubJson.id,
          access_token: token
        })
      });
      const rCreateJson = await rCreate.json();
      if (rCreate.ok && rCreateJson.id) {
        await new Promise(r => setTimeout(r, 2000));
        const rPub = await fetch(`https://graph.threads.net/${GRAPH_VERSION}/${userId}/threads_publish`, {
          method: 'POST',
          body: new URLSearchParams({ creation_id: rCreateJson.id, access_token: token })
        });
        if (rPub.ok) {
          console.log('💬 Threads 第一則回覆已自動附帶文章連結');
        }
      }
    } catch (rErr) {
      console.warn(`⚠️ Threads 第一則回覆異常: ${rErr.message}`);
    }
  }

  // Step 4: 查詢正式永久連結
  let postUrl = `https://www.threads.com/@${process.env.THREADS_USERNAME || 'sunny.lee.5268'}`;
  try {
    const metaResp = await fetch(`https://graph.threads.net/${GRAPH_VERSION}/${pubJson.id}?fields=permalink&access_token=${encodeURIComponent(token)}`);
    const metaJson = await metaResp.json();
    if (metaJson && metaJson.permalink) postUrl = metaJson.permalink;
  } catch (e) {}

  const record = {
    userId,
    threadId: pubJson.id,
    postUrl,
    publishedAt: new Date().toISOString(),
    dirName: path.basename(targetDir)
  };
  fs.writeFileSync(markerPath, JSON.stringify(record, null, 2), 'utf8');

  console.log(`✅ Threads 發布成功！`);
  console.log(`🔗 串文連結: ${postUrl}`);

  if (notify) {
    const tgMsg = [
      `🧵 【心茶記 · Threads 已自動發布】`,
      `📂 篇名：${path.basename(targetDir)}`,
      `🔗 直達串文：${postUrl}`
    ].join('\n');
    await tg.sendMessage(tgMsg, { parse_mode: undefined });
  }

  return record;
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  Promise.resolve()
    .then(() => {
      if (args.refreshToken) return refreshThreadsToken();
      const targetDir = resolveTargetDir(args.dir);
      return publishToThreads({
        targetDir,
        dryRun: args.dryRun,
        force: args.force,
        notify: args.notify
      });
    })
    .catch(err => {
      console.error(`❌ Threads 執行失敗: ${err.message}`);
      process.exit(1);
    });
}

module.exports = { publishToThreads, refreshThreadsToken, validateAndFitThreadsText };
