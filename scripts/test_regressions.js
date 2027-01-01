/**
 * 心茶記 · 黃金回歸測試集 (Golden Regression Test Suite)
 * 將所有曾踩過的歷史地雷轉化為自動化斷言，確保任何程式或規則修改後「永不退化」。
 * 執行：node scripts/test_regressions.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

function run() {
  let passed = 0;

  // Test 1: Local Knowledge Base indexing & semantic retrieval
  {
    const { buildKnowledgeBase, queryKnowledgeBase } = require('./build_knowledge_base');
    const { count } = buildKnowledgeBase();
    assert(count >= 70, `KB 應收錄 >= 70 篇文章，實際為 ${count}`);
    const hits = queryKnowledgeBase('語言背後的框架 溝通 失敗者', 5);
    assert(hits.length > 0, 'KB 檢索應回傳相關文章');
    assert(
      hits.some(h => h.slug.includes('hearing-the-frame') || h.title.includes('框架')),
      'KB 檢索應能命中「語言的魔力／框架」相關前文'
    );
    console.log(`✅ [PASS 1/5] 本地知識庫索引 (${count} 篇) 與相關檢索正常`);
    passed++;
  }

  // Test 2: Dynamic short-video script (zero hardcoded clichés, distinct per post)
  {
    const { createVideoScriptContent } = require('../.agents/skills/mindtea-publish/scripts/generate_video_script');
    const s1 = createVideoScriptContent(
      '「不是都講過了嗎？」：看懂溝通中的刪除與扭曲',
      '我們太容易相信自己說出的話等於心裏的意思。\n\n### 一、為何會誤解\n\n每個人大腦地圖不同，說出口前已經刪除細節。\n\n> 1. **「哪個詞你預設對方一定懂？」**\n\n> ☕ **心茶金句：**\n> **把模糊的詞拆開，共識才有地方落腳。**',
      'post-a'
    );
    const s2 = createVideoScriptContent(
      '身體比嘴巴更早說實話：讀懂緊繃的肩頸',
      '夜裏十一點，廚房的燈還亮著。\n\n### 一、理智守門人\n\n情緒如果長期不被表達，就會寄存於肩頸與呼吸之間。\n\n> 1. **「此刻身體哪裡最有感覺？」**\n\n> ☕ **心茶金句：**\n> **真正的照顧，是從願意聽見身體開始。**',
      'post-b'
    );
    assert(!s1.includes('為什麼在最在乎的人面前，我們反而最容易說出帶刺的話？'), '不可出現寫死 Hook');
    assert(!s1.includes('試著在開口前深呼吸一次，把「你為什麼」換成「我很想聽聽看」。'), '不可出現寫死 Shift');
    assert.notStrictEqual(s1, s2, '不同文章必須產出不同短影音腳本');
    assert(s1.includes('搜尋「心茶記 教練」') && s2.includes('搜尋「心茶記 教練」'), '必須包含品牌搜尋引導');
    console.log('✅ [PASS 2/5] 短影音腳本動態生成正常（零寫死套話）');
    passed++;
  }

  // Test 3: Feedback learning loop filters operational noise
  {
    const { getRecentCoachFeedback } = require('./generate_daily_post');
    const feedback = getRecentCoachFeedback(10);
    assert(feedback.length > 0, '學習庫應包含有效蒸餾經驗');
    for (const item of feedback) {
      assert(!/沒收到通知|沒有回應|解決了嗎|日期是/.test(item), `學習庫不應殘留維運雜訊: ${item}`);
    }
    console.log(`✅ [PASS 3/5] 自主學習庫雜訊過濾正常（有效學習 ${feedback.length} 條）`);
    passed++;
  }

  // Test 4: Social package UTM + same-date folder collision guard
  {
    const genSrc = fs.readFileSync(
      path.join(ROOT_DIR, '.agents/skills/mindtea-publish/scripts/generate_social_package.js'),
      'utf8'
    );
    assert(genSrc.includes("withUtm(permalink, 'facebook'"), 'generate_social_package 應包含 Facebook UTM');
    assert(genSrc.includes("withUtm(permalink, 'wechat'"), 'generate_social_package 應包含 WeChat UTM');
    assert(genSrc.includes('existingFolders.find'), 'generate_social_package 應包含同日撞名防覆蓋比對');
    console.log('✅ [PASS 4/5] 社群 UTM 與同日資料夾防覆蓋保護正常');
    passed++;
  }

  // Test 5: NotebookLM queue integrity + latest social package linter
  {
    const qPath = path.join(ROOT_DIR, '_drafts', 'coach_notes_queue.jsonl');
    if (fs.existsSync(qPath)) {
      const items = fs.readFileSync(qPath, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
      assert(items.length > 0, '選題佇列不可為空');
      assert(items.every(i => i.id && i.status && i.noteText), '佇列每筆須具備 id/status/noteText');
    }
    const socialDir = path.join(ROOT_DIR, 'social_posts');
    const latestFolder = fs.readdirSync(socialDir)
      .filter(f => fs.statSync(path.join(socialDir, f)).isDirectory())
      .sort()
      .reverse()[0];
    if (latestFolder) {
      execSync(`node .agents/skills/cross-strait-localization/scripts/lint_social_posts.js "${latestFolder}"`, {
        cwd: ROOT_DIR,
        stdio: 'pipe'
      });
    }
    console.log(`✅ [PASS 5/5] 選題佇列結構與最新社群包 (${latestFolder}) Linter 全部通過`);
    passed++;
  }

  // Test 6: Generator module integrity (no stray dryRun scope leaks + recordLearning exported)
  {
    const genPostSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'generate_daily_post.js'), 'utf8');
    const dryRunMatches = genPostSrc.match(/if\s*\(\s*!dryRun\s*\)/g) || [];
    assert.strictEqual(dryRunMatches.length, 1, `if (!dryRun) 應只出現 1 次，實際出現 ${dryRunMatches.length} 次`);
    const { recordLearning } = require('./generate_daily_post');
    assert.strictEqual(typeof recordLearning, 'function', 'recordLearning 應正常匯出');
    console.log('✅ [PASS 6/6] 產文腳本作用域與自主學習寫入函數完整');
    passed++;
  }

  // Test 7: Multi-line CJK subtitle wrapping (never clip on 1080px width)
  {
    const { wrapCjkText } = require('../.agents/skills/mindtea-publish/scripts/render_short_video');
    const sample = '今天試著問自己一句：如果把你原本想給對方的負面評價詞，換成一個看見他背後好意的正向特質，這段對話會怎麼重新開始？';
    const wrapped = wrapCjkText(sample, 15);
    const lines = wrapped.split('\\N');
    assert(lines.length >= 3, `長句字幕應折行成 3 行以上，實際為 ${lines.length} 行`);
    assert(lines.every(l => l.length <= 16), `每行字幕不可超過 16 字，實際: ${lines.map(l => l.length).join(',')}`);
    console.log(`✅ [PASS 7/7] 短影音長句字幕多行自動折行正常（共 ${lines.length} 行，最長 ${Math.max(...lines.map(l => l.length))} 字）`);
    passed++;
  }

  // Test 8: Autonomous service uses --autostash on git pull --rebase (never blocked by dirty .pyc/local files)
  {
    const autoSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'daily_autonomous_service.js'), 'utf8');
    assert(autoSrc.includes('git pull --rebase --autostash origin main'), 'daily_autonomous_service 必須包含 --autostash 避免推送被卡住');
    console.log('✅ [PASS 8/8] 晨間自動推送具備 --autostash 防卡死保護');
    passed++;
  }

  // Test 9: Telegram /note priority & --listen-only daemon mode
  {
    const genPostSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'generate_daily_post.js'), 'utf8');
    const autoSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'daily_autonomous_service.js'), 'utf8');
    assert(genPostSrc.includes("startsWith('note_')"), 'getNextPendingCoachNote 應優先抽取 note_ 即時心得');
    assert(autoSrc.includes('--listen-only'), 'daily_autonomous_service 應支援 --listen-only 常駐監聽模式');
    console.log('✅ [PASS 9/9] Telegram /note 優先插單與 24/7 純監聽模式檢查通過');
    passed++;
  }

  // Test 10: Daily pipeline auto-renders both Traditional and XHS Simplified short videos
  {
    const genPostSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'generate_daily_post.js'), 'utf8');
    assert(genPostSrc.includes('render_short_video.js') && genPostSrc.includes('--xhs'), 'generate_daily_post 必須同時自動渲染繁體版與 --xhs 小紅書簡體版短影音');
    console.log('✅ [PASS 10/10] 每日產製管線已同時納入繁體版與 --xhs 小紅書簡體版短影音');
    passed++;
  }

  // Test 11: Scene rotation & recent opening anti-repetition guard (prevents consecutive identical scenes)
  {
    const { WORKPLACE_SCENES, getRecentOpeningClues } = require('./generate_daily_post');
    assert(Array.isArray(WORKPLACE_SCENES) && WORKPLACE_SCENES.length >= 6, '應具備至少 6 種職場微場景輪替');
    const clues = getRecentOpeningClues(3);
    assert(Array.isArray(clues.bannedWords) && Array.isArray(clues.recentOpenings) && clues.recentOpenings.length >= 1, '應能回傳近期開頭場景與禁用詞清單');
    console.log(`✅ [PASS 11/13] 職場微場景輪替 (${WORKPLACE_SCENES.length} 種) 與開頭防重複偵測正常 (禁用: ${clues.bannedWords.join(',') || '無'})`);
    passed++;
  }

  // Test 12: Gemini text fallback uses active model (not deprecated gemini-2.5-flash) and supports 404 self-healing
  {
    const tgSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'telegram_bot.js'), 'utf8');
    assert(!tgSrc.includes('models/gemini-2.5-flash:generateContent'), 'telegram_bot.js 不可使用已淘汰的 gemini-2.5-flash 文字端點');
    assert(tgSrc.includes('gemini-3.5-flash-lite'), 'telegram_bot.js 應預設使用有效的 gemini-3.5-flash-lite');
    assert(tgSrc.includes('resolveActiveGeminiFlashModel'), 'telegram_bot.js 應具備 404 模型淘汰自動自癒切換函數');
    console.log('✅ [PASS 12/12] Gemini 備援端點版本與 404 自動自癒機制檢查通過');
    passed++;
  }

  // Test 13: Daily pipeline passes social.fullPath (not undefined social.dirPath) to Facebook publisher
  {
    const dailySrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'daily_autonomous_service.js'), 'utf8');
    assert(!dailySrc.includes('social.dirPath'), 'daily_autonomous_service.js 不可使用不存在的 social.dirPath');
    assert(dailySrc.includes('social.fullPath') && dailySrc.includes('publishToFacebookPage'), 'daily_autonomous_service.js 必須傳入 social.fullPath 給 publishToFacebookPage');
    console.log('✅ [PASS 13/13] 每日管線 Facebook 自動發布路徑屬性 (social.fullPath) 檢查通過');
    passed++;
  }

  // Test 14: Threads auto-publishing wiring and domain/length validation
  {
    const dailySrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'daily_autonomous_service.js'), 'utf8');
    assert(dailySrc.includes('publishToThreads') && dailySrc.includes('social.fullPath'), 'daily_autonomous_service.js 必須接入 publishToThreads');
    const { validateAndFitThreadsText } = require('./publish_threads');
    const ok = validateAndFitThreadsText('心茶記測試串文 https://blog.portal-coachsunny.com/post/test/?utm_source=threads');
    assert(ok.includes('blog.portal-coachsunny.com'), '合法網域應通過驗證');
    let blocked = false;
    try { validateAndFitThreadsText('錯誤網域 https://coachsunny.com/test 測試串文內容'); } catch { blocked = true; }
    assert(blocked, '禁用網域 coachsunny.com 應被阻斷');
    console.log('✅ [PASS 14/14] Threads 自動發布接入與網域防呆驗證通過');
    passed++;
  }

  // Test 15: s2tw post-conversion Taiwan standard fix (prevents 行复 overlapping match from breaking 复盘 -> 覆盤)
  {
    const { s2tw } = require('../.agents/skills/cross-strait-localization/scripts/convert_text');
    assert.strictEqual(s2tw('三行复盘'), '三行覆盤', '三行复盘 必須正確轉譯為 三行覆盤');
    assert.strictEqual(s2tw('复盘'), '覆盤', '复盘 必須正確轉譯為 覆盤');
    console.log('✅ [PASS 15/15] 簡轉繁詞組重疊防護 (三行复盘 -> 三行覆盤) 檢查通過');
    passed++;
  }

  // Test 16: Unified Inbox cross-channel memory sync & 4-layer routing
  {
    const inbox = require('./unified_inbox');
    const tgSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'telegram_bot.js'), 'utf8');
    assert(tgSrc.includes('unified_inbox') && tgSrc.includes('recordEvent'), 'telegram_bot.js 必須將收到的訊息同步寫入 unified_inbox');
    assert(typeof inbox.recordEvent === 'function' && typeof inbox.resolveItem === 'function' && typeof inbox.pullTelegramUpdatesOnce === 'function', 'unified_inbox.js 必須匯出完整雙向同步函數');
    console.log('✅ [PASS 16/16] Telegram ✕ Antigravity 統一收件匣與四層記憶路由檢查通過');
    passed++;
  }

  // Test 17: Prevent OpenCC / s2tw from turning 还是只是 / 只是 into 隻是 (both backend & frontend)
  {
    const { s2tw } = require('../.agents/skills/cross-strait-localization/scripts/convert_text');
    assert.strictEqual(s2tw('还是只是'), '還是只是', '还是只是 必須正確轉譯為 還是只是');
    assert.strictEqual(s2tw('只是在“尝试”'), '只是在「嘗試」', '只是在嘗試不可誤轉為 隻是');
    assert.strictEqual(s2tw('别只品尝变味的水'), '別只品嚐變味的水', '别只 不可誤轉為 別隻');
    assert(s2tw('不是只盯着悬崖').startsWith('不是只'), '不是只 不可誤轉為 不是隻');
    const defHtml = fs.readFileSync(path.join(ROOT_DIR, '_layouts', 'default.html'), 'utf8');
    assert(defHtml.includes("replace(/隻("), 'default.html 前端繁簡轉換必須包含 隻->只 防呆');
    console.log('✅ [PASS 17/17] 簡轉繁「隻是 -> 只是」前後端雙重防呆檢查通過');
    passed++;
  }

  // Test 18: Prevent OpenCC / s2tw from turning 面对 / 方面 / 画面 into 麵對 / 方麵 / 畫麵
  {
    const { s2tw } = require('../.agents/skills/cross-strait-localization/scripts/convert_text');
    assert.strictEqual(s2tw('喝杯茶面对人生小议题'), '喝杯茶面對人生小議題', '面对 必須正確轉譯為 面對');
    assert.strictEqual(s2tw('心理层面与表面'), '心理層面與表面', '层面/表面不可誤轉為 麵');
    assert.strictEqual(s2tw('不必等到“不难了”才开口'), '不必等到「不難了」才開口', '才 不可誤轉為 纔');
    const defHtml = fs.readFileSync(path.join(ROOT_DIR, '_layouts', 'default.html'), 'utf8');
    assert(defHtml.includes("replace(/[麵麪]("), 'default.html 前端繁簡轉換必須包含 麵/麪->面 防呆');
    console.log('✅ [PASS 18/18] 簡轉繁「麵對 -> 面對」前後端雙重防呆檢查通過');
    passed++;
  }

  // Test 19: Tea Zen comparison blockquote hard line breaks (trailing 2 spaces) & no literal '· 四字' placeholder
  {
    const genSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'generate_daily_post.js'), 'utf8');
    assert(genSrc.includes('formatComparisonBlockquotes'), 'generate_daily_post.js 必須包含 formatComparisonBlockquotes 行尾雙空白換行修正');
    assert(!genSrc.includes('[別名 · 4字]'), 'generate_daily_post.js 不可殘留易被模型照抄的 [別名 · 4字] 佔位符');
    const post21 = fs.readFileSync(path.join(ROOT_DIR, '_posts', '2026-12-21-silent-bias-email-cold-war-office.md'), 'utf8');
    assert(!post21.includes('· 四字'), '12/21 文章不可殘留 · 四字');
    assert(/・思维焦点：[^\n]+  \r?\n/.test(post21), '12/21 文章心智框架對比卡必須有行尾雙空白硬換行');
    console.log('✅ [PASS 19/19] 官網 Markdown 引用塊硬換行與佔位符防呆檢查通過');
    passed++;
  }

  // Test 20: Prevent ZH/EN permalink collisions in _posts/ and ensure *-en.md permalinks end with -en/
  {
    const postsDir = path.join(ROOT_DIR, '_posts');
    const files = fs.readdirSync(postsDir).filter(f => f.endsWith('.md'));
    const seen = new Map();
    for (const f of files) {
      const txt = fs.readFileSync(path.join(postsDir, f), 'utf8');
      const fm = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fm) continue;
      const pm = fm[1].match(/^permalink:\s*(.+)$/m);
      if (!pm) continue;
      const p = pm[1].trim().replace(/^['"]|['"]$/g, '');
      assert(!seen.has(p), `Duplicate permalink "${p}" in ${seen.get(p)} and ${f}`);
      seen.set(p, f);
      if (f.endsWith('-en.md')) {
        assert(p.endsWith('-en/') || p.startsWith('/en/post/'), `English post ${f} permalink "${p}" must end with -en/ or start with /en/post/`);
      }
    }
    const genSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'generate_daily_post.js'), 'utf8');
    assert(genSrc.includes('permalink: /post/${slug}-en/'), 'generate_daily_post.js 英文版必須使用 /post/${slug}-en/ permalink');
    console.log('✅ [PASS 20/20] 中英文文章 Permalink 防碰撞與 -en/ 規範檢查通過');
    passed++;
  }

  // Test 21: XHS 3:4 圖文卡與單線敘事防呆檢查
  {
    const rwXhs = fs.readFileSync(path.join(ROOT_DIR, '.agents/skills/mindtea-publish/scripts/rewrite_xhs_copy.js'), 'utf8');
    const cardGen = fs.readFileSync(path.join(ROOT_DIR, '.agents/skills/mindtea-publish/scripts/generate_xhs_cards.js'), 'utf8');
    const dailyGen = fs.readFileSync(path.join(ROOT_DIR, 'scripts/generate_daily_post.js'), 'utf8');
    assert(rwXhs.includes('保持单线连贯叙事'), 'rewrite_xhs_copy.js 須包含單線連貫敘事限制');
    assert(cardGen.includes('stripEmojiForAss'), 'generate_xhs_cards.js 須清洗 keycap emoji 防 libass 缺字方框');
    assert(cardGen.includes('combinedPain'), 'generate_xhs_cards.js 須完整保留第2張卡鋪陳與轉折');
    assert(dailyGen.includes('generate_xhs_cards.js'), 'generate_daily_post.js 須於生成 cover.jpg 後自動呼叫 generate_xhs_cards.js');
    console.log('✅ [PASS 21/21] 小紅書單線敘事防跳題與 3:4 圖文卡排版防呆檢查通過');
    passed++;
  }

  // Test 22: 嚴禁任何含 Jekyll Front Matter 的 .html / .md 檔案帶有 UTF-8 BOM (會導致首頁/頁面破版)
  {
    const targets = [
      ...fs.readdirSync(ROOT_DIR).filter(f => /\.(html|md)$/i.test(f)).map(f => path.join(ROOT_DIR, f)),
      ...fs.readdirSync(path.join(ROOT_DIR, '_posts')).filter(f => f.endsWith('.md')).map(f => path.join(ROOT_DIR, '_posts', f))
    ];
    for (const fp of targets) {
      const buf = fs.readFileSync(fp);
      const hasBom = buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
      assert(!hasBom, `檔案不可含有 UTF-8 BOM (會破壞 Jekyll Front Matter): ${path.relative(ROOT_DIR, fp)}`);
    }
    console.log('✅ [PASS 22/22] 全站 Front Matter 檔案無 UTF-8 BOM 檢查通過');
    passed++;
  }

  // Test 23: 5 大分類自動輪替與 80/20 職場家庭選題均衡檢查
  {
    const genSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'generate_daily_post.js'), 'utf8');
    assert(genSrc.includes('getUnderrepresentedCategories'), 'generate_daily_post.js 須具備 5 大分類輪替補齊函式');
    assert(genSrc.includes('recentPostsNeedFamily'), 'generate_daily_post.js 須具備 80/20 職場與家庭選題自動穿插機制');
    assert(!genSrc.includes('===CATEGORIES===\n自我觉察, 核心信念\n'), 'generate_daily_post.js 不可再寫死單一分類範例');
    console.log('✅ [PASS 23/23] 5 大分類自動輪替與 80/20 職場家庭均衡機制檢查通過');
    passed++;
  }

  console.log(`\n🎉 回歸測試全部通過：${passed}/23`);
}

run();
