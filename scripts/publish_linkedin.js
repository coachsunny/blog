/**
 * 心茶記 (Mind Tea Journal) · LinkedIn 自動發布與 OAuth2 授權腳本
 *
 * 使用方式：
 *   node scripts/publish_linkedin.js --auth
 *   node scripts/publish_linkedin.js [--dir <social_posts目錄>] [--dry-run] [--force] [--no-notify]
 *
 * 環境變數 (.env)：
 *   LINKEDIN_CLIENT_ID
 *   LINKEDIN_CLIENT_SECRET
 *   LINKEDIN_ACCESS_TOKEN
 *   LINKEDIN_PERSON_URN
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const tg = require('./telegram_bot');
const { splitMainPostAndFirstComment } = require('./social_comment_helper');

const ROOT_DIR = path.resolve(__dirname, '..');
const SOCIAL_DIR = path.join(ROOT_DIR, 'social_posts');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const REDIRECT_URI = 'http://localhost:8766/callback';
const SCOPES = 'openid profile w_member_social';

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

function buildAuthUrl(clientId, state) {
  const u = new URL('https://www.linkedin.com/oauth/v2/authorization');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('state', state);
  u.searchParams.set('scope', SCOPES);
  return u.toString();
}

async function runAuthFlow() {
  tg.loadEnv();
  const clientId = process.env.LINKEDIN_CLIENT_ID;
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('缺少 LINKEDIN_CLIENT_ID 或 LINKEDIN_CLIENT_SECRET');
  }

  const state = crypto.randomBytes(12).toString('hex');
  const authUrl = buildAuthUrl(clientId, state);
  console.log(`AUTH_URL=${authUrl}`);

  await new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url, 'http://localhost:8766');
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const err = reqUrl.searchParams.get('error');
        const errDesc = reqUrl.searchParams.get('error_description');
        const code = reqUrl.searchParams.get('code');
        if (err || !code) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<h2>LinkedIn 授權未完成</h2><p>${err || ''} ${errDesc || '未收到授權碼'}</p>`);
          server.close();
          reject(new Error(errDesc || err || 'Missing auth code'));
          return;
        }

        const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: REDIRECT_URI
          })
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.access_token) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<h2>換取 Token 失敗</h2><pre>${JSON.stringify(tokenData, null, 2)}</pre>`);
          server.close();
          reject(new Error(`Token exchange failed: ${JSON.stringify(tokenData)}`));
          return;
        }

        const meRes = await fetch('https://api.linkedin.com/v2/userinfo', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` }
        });
        const me = await meRes.json();
        if (!meRes.ok || !me.sub) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<h2>讀取個人檔案失敗</h2><pre>${JSON.stringify(me, null, 2)}</pre>`);
          server.close();
          reject(new Error(`userinfo failed: ${JSON.stringify(me)}`));
          return;
        }

        const personUrn = `urn:li:person:${me.sub}`;
        const expiresAt = new Date(Date.now() + (tokenData.expires_in || 5184000) * 1000).toISOString();
        upsertEnv({
          LINKEDIN_ACCESS_TOKEN: tokenData.access_token,
          LINKEDIN_PERSON_URN: personUrn,
          LINKEDIN_EXPIRES_AT: expiresAt
        });

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <div style="font-family:sans-serif;max-width:520px;margin:60px auto;text-align:center;">
            <h2>✅ LinkedIn 授權成功！</h2>
            <p>已綁定帳號：<strong>${me.name || me.sub}</strong></p>
            <p>Access Token 已安全存入 .env（效期至 ${expiresAt.slice(0, 10)}），您可以關閉這個分頁了。</p>
          </div>
        `);
        console.log(`AUTH_SUCCESS name="${me.name || ''}" urn="${personUrn}"`);
        server.close();
        resolve();
      } catch (e) {
        server.close();
        reject(e);
      }
    });

    server.listen(8766, '127.0.0.1', () => {
      console.log('LISTENING=http://127.0.0.1:8766/callback');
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

function validateText(rawText) {
  const text = (rawText || '').trim();
  if (text.length < 20) throw new Error('02_LinkedIn.txt 內容過短或為空');
  const lower = text.toLowerCase();
  for (const bad of FORBIDDEN_DOMAINS) {
    const escaped = bad.replace(/\./g, '\\.');
    const re = new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:$|[^a-z0-9-])`, 'i');
    if (re.test(lower)) {
      throw new Error(`偵測到禁用網域 (${bad})，違反心茶記網址規範，已中止發布`);
    }
  }
  return text.slice(0, 2950);
}

async function uploadImage(personUrn, imagePath, accessToken) {
  const regRes = await fetch('https://api.linkedin.com/v2/assets?action=registerUpload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0'
    },
    body: JSON.stringify({
      registerUploadRequest: {
        recipes: ['urn:li:digitalmediaRecipe:feedshare-image'],
        owner: personUrn,
        serviceRelationships: [{
          relationshipType: 'OWNER',
          identifier: 'urn:li:userGeneratedContent'
        }]
      }
    })
  });
  const regData = await regRes.json();
  if (!regRes.ok || !regData.value?.uploadMechanism?.['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest']?.uploadUrl) {
    throw new Error(`註冊 LinkedIn 圖片上傳失敗 (${regRes.status}): ${JSON.stringify(regData)}`);
  }

  const uploadUrl = regData.value.uploadMechanism['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'].uploadUrl;
  const asset = regData.value.asset;
  const buf = fs.readFileSync(imagePath);

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'image/jpeg'
    },
    body: buf
  });
  if (!putRes.ok) {
    throw new Error(`上傳 LinkedIn 圖片失敗 (${putRes.status})`);
  }
  return asset;
}

async function publishToLinkedIn({ targetDir: explicitDir = null, dryRun = false, force = false, notify = true } = {}) {
  tg.loadEnv();
  const targetDir = resolveTargetDir(explicitDir);
  const dirName = path.basename(targetDir);
  const receiptPath = path.join(targetDir, '.linkedin_published.json');

  if (fs.existsSync(receiptPath) && !force) {
    const prev = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    console.log(`⏭️ ${dirName} 已發布過 LinkedIn (${prev.id})，略過重複發布。`);
    return prev;
  }

  const textPath = path.join(targetDir, '02_LinkedIn.txt');
  if (!fs.existsSync(textPath)) throw new Error(`找不到 ${textPath}`);
  const rawText = validateText(fs.readFileSync(textPath, 'utf8'));
  const { mainText: text, commentText } = splitMainPostAndFirstComment(rawText);
  const coverPath = path.join(targetDir, 'cover.jpg');
  const hasCover = fs.existsSync(coverPath);

  console.log(`💼 準備發布 LinkedIn：${dirName}（字數 ${text.length}，附圖：${hasCover ? 'cover.jpg' : '無'}）`);

  if (dryRun) {
    console.log('🧪 [DRY-RUN] 檢查通過，未實際發布。');
    return null;
  }

  const accessToken = process.env.LINKEDIN_ACCESS_TOKEN;
  const personUrn = process.env.LINKEDIN_PERSON_URN;
  if (!accessToken || !personUrn) {
    throw new Error('缺少 LINKEDIN_ACCESS_TOKEN 或 LINKEDIN_PERSON_URN，請先執行 --auth');
  }

  let mediaAsset = null;
  if (hasCover) {
    mediaAsset = await uploadImage(personUrn, coverPath, accessToken);
  }

  const body = {
    author: personUrn,
    lifecycleState: 'PUBLISHED',
    specificContent: {
      'com.linkedin.ugc.ShareContent': {
        shareCommentary: { text },
        shareMediaCategory: mediaAsset ? 'IMAGE' : 'NONE',
        ...(mediaAsset ? {
          media: [{
            status: 'READY',
            media: mediaAsset
          }]
        } : {})
      }
    },
    visibility: {
      'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC'
    }
  };

  const postRes = await fetch('https://api.linkedin.com/v2/ugcPosts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0'
    },
    body: JSON.stringify(body)
  });

  const postId = postRes.headers.get('x-restli-id') || (await postRes.clone().json().catch(() => ({}))).id || '';
  if (!postRes.ok) {
    const errText = await postRes.text();
    throw new Error(`LinkedIn 發布失敗 (${postRes.status}): ${errText}`);
  }

  const postUrl = postId ? `https://www.linkedin.com/feed/update/${postId}/` : 'https://www.linkedin.com/feed/';

  if (commentText && postId) {
    try {
      const cResp = await fetch(`https://api.linkedin.com/v2/socialActions/${encodeURIComponent(postId)}/comments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Restli-Protocol-Version': '2.0.0'
        },
        body: JSON.stringify({
          actor: personUrn,
          message: { text: commentText }
        })
      });
      if (cResp.ok) {
        console.log('💬 LinkedIn 第一則留言已自動附帶文章連結');
      } else {
        console.warn(`⚠️ LinkedIn 第一則留言未送出 (${cResp.status}): ${await cResp.text()}`);
      }
    } catch (cErr) {
      console.warn(`⚠️ LinkedIn 第一則留言異常: ${cErr.message}`);
    }
  }

  const receipt = {
    id: postId,
    url: postUrl,
    publishedAt: new Date().toISOString()
  };
  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), 'utf8');

  console.log(`✅ LinkedIn 發布成功：${postUrl}`);

  if (notify) {
    await tg.sendMessage(
      `💼 【心茶記 · LinkedIn 已自動發布】\n📂 篇名：${dirName}\n🔗 直達貼文：${postUrl}`,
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
  await publishToLinkedIn({
    targetDir: args.dir,
    dryRun: args.dryRun,
    force: args.force,
    notify: args.notify
  });
}

if (require.main === module) {
  main().catch(err => {
    console.error('❌ LinkedIn 發布失敗:', err.message);
    process.exit(1);
  });
}

module.exports = { publishToLinkedIn };
