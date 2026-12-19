/**
 * 心茶記 (Mind Tea Journal) · Facebook 粉絲專頁自動發布腳本
 *
 * 使用方式：
 *   node scripts/publish_facebook.js [--dir <social_posts目錄>] [--dry-run] [--force] [--no-notify]
 *
 * 環境變數 (.env)：
 *   FB_PAGE_ID            - 目標粉絲專頁 ID (例如 1558388957347651)
 *   FB_PAGE_ACCESS_TOKEN  - 永久有效的 Page Access Token
 */

const fs = require('fs');
const path = require('path');
const tg = require('./telegram_bot');
const { splitMainPostAndFirstComment } = require('./social_comment_helper');

const ROOT_DIR = path.resolve(__dirname, '..');
const SOCIAL_DIR = path.join(ROOT_DIR, 'social_posts');
const GRAPH_VERSION = 'v21.0';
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
  const args = { dryRun: false, force: false, notify: true, dir: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--force') args.force = true;
    else if (a === '--no-notify') args.notify = false;
    else if (a === '--dir' && argv[i + 1]) args.dir = argv[++i];
  }
  return args;
}

function validatePostText(text) {
  if (!text || text.trim().length < 20) {
    throw new Error('01_Facebook.txt 內容過短或為空，已中止發布');
  }
  const lower = text.toLowerCase();
  for (const bad of FORBIDDEN_DOMAINS) {
    const escaped = bad.replace(/\./g, '\\.');
    const re = new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:$|[^a-z0-9-])`, 'i');
    if (re.test(lower)) {
      throw new Error(`偵測到禁用網域 (${bad})，違反心茶記網址規範，已中止發布`);
    }
  }
}

async function publishToFacebookPage({ targetDir, dryRun, force, notify }) {
  tg.loadEnv();
  const pageId = (process.env.FB_PAGE_ID || '').trim();
  const pageToken = (process.env.FB_PAGE_ACCESS_TOKEN || '').trim();

  if (!pageId || !pageToken) {
    throw new Error('缺少 FB_PAGE_ID 或 FB_PAGE_ACCESS_TOKEN，請檢查 .env 設定');
  }

  const markerPath = path.join(targetDir, '.fb_published.json');
  if (!force && fs.existsSync(markerPath)) {
    const prev = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    console.log(`⏭️  此目錄已於 ${prev.publishedAt} 發布過 (post_id=${prev.postId})，跳過重複發布（若需重發請加 --force）。`);
    return { skipped: true, ...prev };
  }

  const fbTextPath = path.join(targetDir, '01_Facebook.txt');
  if (!fs.existsSync(fbTextPath)) {
    throw new Error(`找不到貼文文案: ${fbTextPath}`);
  }
  const rawMessage = fs.readFileSync(fbTextPath, 'utf8').trim();
  validatePostText(rawMessage);
  const { mainText: message, commentText } = splitMainPostAndFirstComment(rawMessage);

  const coverPath = path.join(targetDir, 'cover.jpg');
  const hasCover = fs.existsSync(coverPath);

  console.log(`📘 準備發布至 Facebook 粉絲專頁 (Page ID: ${pageId})`);
  console.log(`📁 來源目錄: ${path.basename(targetDir)}`);
  console.log(`🖼️  附圖: ${hasCover ? `cover.jpg (${(fs.statSync(coverPath).size / 1024).toFixed(1)} KB)` : '無附圖（純文字貼文）'}`);
  console.log(`📝 文案長度: ${message.length} 字`);

  if (dryRun) {
    console.log('\n--- [DRY-RUN 預覽前 200 字] ---');
    console.log(message.slice(0, 200) + (message.length > 200 ? '...' : ''));
    console.log('--- [DRY-RUN 驗證通過，未實際發送] ---');
    return { dryRun: true };
  }

  let resJson;
  if (hasCover) {
    const form = new FormData();
    const imgBuf = fs.readFileSync(coverPath);
    form.append('source', new Blob([imgBuf], { type: 'image/jpeg' }), 'cover.jpg');
    form.append('caption', message);
    form.append('published', 'true');
    form.append('access_token', pageToken);

    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pageId}/photos`, {
      method: 'POST',
      body: form
    });
    resJson = await resp.json();
    if (!resp.ok || resJson.error) {
      throw new Error(`Graph API /photos 失敗 (${resp.status}): ${JSON.stringify(resJson)}`);
    }
  } else {
    const params = new URLSearchParams({
      message,
      access_token: pageToken
    });
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pageId}/feed`, {
      method: 'POST',
      body: params
    });
    resJson = await resp.json();
    if (!resp.ok || resJson.error) {
      throw new Error(`Graph API /feed 失敗 (${resp.status}): ${JSON.stringify(resJson)}`);
    }
  }

  const postId = resJson.post_id || resJson.id;
  const postUrl = `https://www.facebook.com/${postId}`;

  if (commentText && postId) {
    try {
      const cResp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${postId}/comments`, {
        method: 'POST',
        body: new URLSearchParams({ message: commentText, access_token: pageToken })
      });
      const cJson = await cResp.json();
      if (cResp.ok && !cJson.error) {
        console.log(`💬 Facebook 第一則留言已自動附帶文章連結 (comment_id=${cJson.id})`);
      } else {
        console.warn(`⚠️ Facebook 第一則留言未送出: ${JSON.stringify(cJson)}`);
      }
    } catch (cErr) {
      console.warn(`⚠️ Facebook 第一則留言異常: ${cErr.message}`);
    }
  }

  const record = {
    pageId,
    postId,
    photoId: resJson.id || null,
    postUrl,
    publishedAt: new Date().toISOString(),
    dirName: path.basename(targetDir)
  };
  fs.writeFileSync(markerPath, JSON.stringify(record, null, 2), 'utf8');

  console.log(`✅ Facebook 粉專發布成功！`);
  console.log(`🔗 貼文連結: ${postUrl}`);

  if (notify) {
    const tgMsg = [
      `📘 【心茶記 · Facebook 粉專已自動發布】`,
      `📂 篇名：${path.basename(targetDir)}`,
      `🔗 直達貼文：${postUrl}`
    ].join('\n');
    await tg.sendMessage(tgMsg, { parse_mode: undefined });
  }

  return record;
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  Promise.resolve()
    .then(() => {
      const targetDir = resolveTargetDir(args.dir);
      return publishToFacebookPage({
        targetDir,
        dryRun: args.dryRun,
        force: args.force,
        notify: args.notify
      });
    })
    .catch(err => {
      console.error(`❌ 發布失敗: ${err.message}`);
      process.exit(1);
    });
}

module.exports = { publishToFacebookPage, validatePostText };
