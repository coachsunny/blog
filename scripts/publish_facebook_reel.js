/**
 * 心茶記 (Mind Tea Journal) · Facebook 粉專 Reels 短影音自動發布腳本
 *
 * 使用方式：
 *   node scripts/publish_facebook_reel.js [--dir <social_posts目錄>] [--dry-run] [--force] [--no-notify]
 *
 * 環境變數 (.env)：
 *   FB_PAGE_ID            - 目標粉絲專頁 ID
 *   FB_PAGE_ACCESS_TOKEN  - 永久有效的 Page Access Token
 */

const fs = require('fs');
const path = require('path');
const tg = require('./telegram_bot');

const ROOT_DIR = path.resolve(__dirname, '..');
const SOCIAL_DIR = path.join(ROOT_DIR, 'social_posts');
const POSTS_DIR = path.join(ROOT_DIR, '_posts');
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

function buildReelDescription(targetDir) {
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
  const permalink = slug
    ? `https://blog.portal-coachsunny.com/post/${slug}/?utm_source=facebook_reel&utm_medium=video`
    : 'https://blog.portal-coachsunny.com/';

  const bodyPreview = threadsText
    ? threadsText.replace(/https?:\/\/\S+/g, '').replace(/^\.\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
    : fallbackTopic;

  const desc = [
    bodyPreview,
    '',
    `🍵 完整專欄閱讀：${permalink}`,
    '#心茶記 #自我覺察 #ICF教練 #Reels #情緒管理'
  ].join('\n').slice(0, 2000);

  assertNoForbiddenDomains(desc);
  return desc;
}

async function publishToFacebookReel({ targetDir: explicitDir = null, dryRun = false, force = false, notify = true } = {}) {
  tg.loadEnv();
  const pageId = (process.env.FB_PAGE_ID || '').trim();
  const pageToken = (process.env.FB_PAGE_ACCESS_TOKEN || '').trim();
  if (!pageId || !pageToken) {
    throw new Error('缺少 FB_PAGE_ID 或 FB_PAGE_ACCESS_TOKEN');
  }

  const targetDir = resolveTargetDir(explicitDir);
  const dirName = path.basename(targetDir);
  const receiptPath = path.join(targetDir, '.fb_reel_published.json');

  if (fs.existsSync(receiptPath) && !force) {
    const prev = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    console.log(`⏭️ ${dirName} 已發布過 FB Reel (video_id=${prev.videoId})，略過重複上傳。`);
    return prev;
  }

  const videoPath = path.join(targetDir, 'short_video.mp4');
  if (!fs.existsSync(videoPath)) {
    throw new Error(`找不到短影音檔案: ${videoPath}`);
  }

  const description = buildReelDescription(targetDir);
  const fileSize = fs.statSync(videoPath).size;
  console.log(`🎞️ 準備上傳 Facebook 粉專 Reel：${dirName} (${(fileSize / 1024 / 1024).toFixed(2)} MB)`);

  if (dryRun) {
    console.log('🧪 [DRY-RUN] 檢查通過，未實際上傳。');
    return { dryRun: true };
  }

  // Step 1: Initialize upload session
  const startResp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pageId}/video_reels`, {
    method: 'POST',
    body: new URLSearchParams({
      upload_phase: 'start',
      access_token: pageToken
    })
  });
  const startJson = await startResp.json();
  if (!startResp.ok || startJson.error || !startJson.video_id || !startJson.upload_url) {
    throw new Error(`FB Reels 初始化失敗 (${startResp.status}): ${JSON.stringify(startJson)}`);
  }

  const { video_id: videoId, upload_url: uploadUrl } = startJson;

  // Step 2: Upload binary MP4
  const videoBuf = fs.readFileSync(videoPath);
  const upResp = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${pageToken}`,
      offset: '0',
      file_size: String(fileSize),
      'Content-Type': 'application/octet-stream'
    },
    body: videoBuf
  });
  const upJson = await upResp.json().catch(() => ({}));
  if (!upResp.ok || (upJson.success === false)) {
    throw new Error(`FB Reels 影片上傳失敗 (${upResp.status}): ${JSON.stringify(upJson)}`);
  }

  // Step 3: Finish and publish
  const finishResp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pageId}/video_reels`, {
    method: 'POST',
    body: new URLSearchParams({
      upload_phase: 'finish',
      video_id: videoId,
      video_state: 'PUBLISHED',
      description,
      access_token: pageToken
    })
  });
  const finishJson = await finishResp.json();
  if (!finishResp.ok || finishJson.error || !finishJson.success) {
    throw new Error(`FB Reels 發布失敗 (${finishResp.status}): ${JSON.stringify(finishJson)}`);
  }

  const reelUrl = `https://www.facebook.com/reel/${videoId}`;
  const receipt = {
    pageId,
    videoId,
    reelUrl,
    publishedAt: new Date().toISOString()
  };
  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), 'utf8');

  console.log(`✅ Facebook 粉專 Reel 發布成功：${reelUrl}`);

  if (notify) {
    await tg.sendMessage(
      `🎞️ 【心茶記 · Facebook 粉專 Reel 已自動發布】\n📂 篇名：${dirName}\n🔗 直達短片：${reelUrl}`,
      { parse_mode: undefined }
    );
  }
  return receipt;
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  publishToFacebookReel({
    targetDir: args.dir,
    dryRun: args.dryRun,
    force: args.force,
    notify: args.notify
  }).catch(err => {
    console.error(`❌ FB Reel 發布失敗: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { publishToFacebookReel };
