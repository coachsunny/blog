/**
 * Xiaohongshu 3:4 Carousel Card Generator (1080x1440)
 * Uses FFmpeg + libass (Noto Sans CJK SC) for zero-dependency cross-platform rendering.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FFMPEG = process.platform === 'win32'
  ? (fs.existsSync('C:\\ffmpeg\\bin\\ffmpeg.exe') ? 'C:\\ffmpeg\\bin\\ffmpeg.exe' : 'ffmpeg')
  : 'ffmpeg';

const HEAD_FONT = process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC';
const BODY_FONT = process.platform === 'win32' ? 'SimSun' : 'Noto Serif CJK SC';

function wrapLines(text, maxChars = 13) {
  const clean = String(text || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  const out = [];
  let cur = '';
  const chars = Array.from(clean);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    cur += ch;
    const next = chars[i + 1] || '';
    const isClosingPunct = /[，。！？、：；）】」”\s]/.test(ch);
    const nextIsClosingPunct = /[，。！？、：；）】」”]/.test(next);
    if (cur.length >= maxChars && isClosingPunct && !nextIsClosingPunct) {
      out.push(cur.trim());
      cur = '';
    } else if (cur.length >= maxChars + 2 && !nextIsClosingPunct) {
      out.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function stripEmojiForAss(text) {
  return String(text || '')
    .replace(/1️⃣\s*/g, '① ')
    .replace(/2️⃣\s*/g, '② ')
    .replace(/3️⃣\s*/g, '③ ')
    .replace(/4️⃣\s*/g, '④ ')
    .replace(/[\u{1F300}-\u{1FAFF}\uFE0F\u20E3]/gu, '')
    .trim();
}

function escAss(text) {
  return stripEmojiForAss(text)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N');
}

function writeAssFile(assPath, events) {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1440
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: CoverTitle,${HEAD_FONT},104,&H0066E8FF,&H000000FF,&H00121815,&H80000000,1,0,0,0,100,100,3,0,1,5,3,5,80,80,80,1
Style: CoverSub,${BODY_FONT},46,&H00FFFFFF,&H000000FF,&H00121815,&H80000000,1,0,0,0,100,100,2,0,1,3,2,2,80,80,110,1
Style: CardHead,${HEAD_FONT},72,&H008CE0AC,&H000000FF,&H00141B17,&H00000000,1,0,0,0,100,100,2,0,1,2,0,7,95,95,120,1
Style: CardBody,${BODY_FONT},58,&H00F4F1EA,&H000000FF,&H00141B17,&H00000000,0,0,0,0,100,100,2,0,1,1,0,7,95,95,120,1
Style: CardFooter,${HEAD_FONT},38,&H009CB0A3,&H000000FF,&H00141B17,&H00000000,0,0,0,0,100,100,2,0,1,0,0,2,80,80,85,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const lines = events.map(e => `Dialogue: 0,0:00:00.00,0:00:05.00,${e.style},,0,0,0,,${e.pos ? `{\\pos(${e.pos})}` : ''}${escAss(e.text)}`);
  fs.writeFileSync(assPath, header + lines.join('\n') + '\n', 'utf8');
}

function renderCardFromImage(bgImagePath, assPath, outPath, darken = 0.48) {
  const assEsc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
  const vf = `scale=1080:1440:force_original_aspect_ratio=increase,crop=1080:1440,eq=brightness=-${darken * 0.4}:contrast=1.05,drawbox=x=0:y=0:w=1080:h=1440:color=black@${darken}:t=fill,subtitles='${assEsc}'`;
  execFileSync(FFMPEG, ['-y', '-i', bgImagePath, '-vf', vf, '-frames:v', '1', '-q:v', '2', outPath], { stdio: 'pipe' });
}

function renderSolidCard(bgHex, assPath, outPath) {
  const assEsc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
  const vf = `drawbox=x=52:y=52:w=976:h=1336:color=#5E7C64@0.45:t=3,subtitles='${assEsc}'`;
  execFileSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', `color=c=${bgHex}:s=1080x1440:d=1`, '-vf', vf, '-frames:v', '1', '-q:v', '2', outPath], { stdio: 'pipe' });
}

function generateXhsCards(targetDir, opts = {}) {
  const xhsTxtPath = path.join(targetDir, '06_小紅書.txt');
  if (!fs.existsSync(xhsTxtPath)) {
    throw new Error(`找不到 06_小紅書.txt: ${xhsTxtPath}`);
  }
  const raw = fs.readFileSync(xhsTxtPath, 'utf8');
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  const coverTitle = (opts.coverHeadline || lines[0] || '别再内耗了')
    .replace(/[｜|].*$/, '')
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')
    .trim();

  const cardsDir = path.join(targetDir, 'xhs_cards');
  fs.mkdirSync(cardsDir, { recursive: true });
  const tmpDir = path.join(cardsDir, '.tmp');
  fs.mkdirSync(tmpDir, { recursive: true });

  const coverBg = fs.existsSync(path.join(targetDir, 'cover.jpg'))
    ? path.join(targetDir, 'cover.jpg')
    : path.resolve(__dirname, '../../../../assets/default_scenes/scene_1.jpg');

  // Slide 1: Cover with big pain-point headline
  const ass1 = path.join(tmpDir, 'c1.ass');
  const wrappedTitle = wrapLines(coverTitle, 9).slice(0, 3).join('\n');
  writeAssFile(ass1, [
    { style: 'CoverTitle', text: wrappedTitle },
    { style: 'CoverSub', text: '🍵 心茶记 · Coach Sunny 觉察笔记' }
  ]);
  renderCardFromImage(coverBg, ass1, path.join(cardsDir, '01_cover.jpg'), 0.48);

  // Extract body paragraphs & bullets from 06_小紅書.txt
  const bodyLines = lines.slice(1).filter(l => !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('☕ 这里是'));
  const bullets = bodyLines.filter(l => /^[1-4]️⃣|^[•·\-]|^❌|^💡/.test(l));
  const prose = bodyLines.filter(l => !/^[1-4]️⃣|^[•·\-]|^☕|^👇|^❌|^💡/.test(l));
  const questionIdx = bodyLines.findIndex(l => l.startsWith('☕') || l.startsWith('👇'));
  const questionLines = questionIdx >= 0 ? bodyLines.slice(questionIdx, questionIdx + 4) : ['你最近最常卡在哪一件事上？', '评论区聊聊你的真实感受'];

  // Slide 2: Relatable Pain Scene (complete setup + turn, never cut mid-thought)
  const ass2 = path.join(tmpDir, 'c2.ass');
  const p0 = prose[0] || '很多时候不是你不努力，而是大脑悄悄开启了高耗能的自动驾驶。';
  const p1 = prose[1] || '';
  const combinedPain = (p0.length < 55 && p1) ? `${p0}\n${p1}` : p0;
  const rawPain = combinedPain.length > 96
    ? (combinedPain.slice(0, 96).replace(/[^。！？]*$/, '') || combinedPain.slice(0, 92))
    : combinedPain;
  const slide2Body = rawPain.split('\n').map(seg => wrapLines(seg, 12).join('\n')).join('\n').split('\n').slice(0, 8).join('\n');
  writeAssFile(ass2, [
    { style: 'CardHead', pos: '95,170', text: '01｜你也有这种时刻吗？' },
    { style: 'CardBody', pos: '95,350', text: slide2Body },
    { style: 'CardFooter', text: '向右滑动看解法 →   ｜   心茶记' }
  ]);
  renderSolidCard('0x1D2722', ass2, path.join(cardsDir, '02_pain.jpg'));

  // Slide 3: Key Points / Reframe (Screenshot bait!)
  const ass3 = path.join(tmpDir, 'c3.ass');
  const pts = (bullets.length ? bullets : ['1️⃣ 先停下来，看清真正卡住你的信念', '2️⃣ 把“我应该”换成“我可以选择”', '3️⃣ 跨出一个小到不需要意志力的微步'])
    .slice(0, 3)
    .map(b => wrapLines(b, 12).join('\n'))
    .join('\n\n');
  writeAssFile(ass3, [
    { style: 'CardHead', pos: '95,170', text: '02｜建议截图保存的关键' },
    { style: 'CardBody', pos: '95,340', text: pts },
    { style: 'CardFooter', text: '收藏起来，内耗时翻出来看   ｜   心茶记' }
  ]);
  renderSolidCard('0x232D27', ass3, path.join(cardsDir, '03_shift.jpg'));

  // Slide 4: Interactive Question for Comments (CES x4 weight!)
  const ass4 = path.join(tmpDir, 'c4.ass');
  const qText = questionLines.slice(0, 3).map(q => wrapLines(q, 13).join('\n')).join('\n\n');
  writeAssFile(ass4, [
    { style: 'CardHead', pos: '95,190', text: '03｜留给今天的一句提问' },
    { style: 'CardBody', pos: '95,370', text: qText },
    { style: 'CardFooter', text: '在评论区留下 A 或 B ☕' }
  ]);
  renderSolidCard('0x1B241F', ass4, path.join(cardsDir, '04_question.jpg'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
  return [
    path.join(cardsDir, '01_cover.jpg'),
    path.join(cardsDir, '02_pain.jpg'),
    path.join(cardsDir, '03_shift.jpg'),
    path.join(cardsDir, '04_question.jpg')
  ];
}

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node generate_xhs_cards.js <social_posts/dir>');
    process.exit(1);
  }
  const files = generateXhsCards(path.resolve(dir));
  console.log('✅ 小紅書 3:4 圖文卡生成完成:', files.map(f => path.basename(f)).join(', '));
}

module.exports = { generateXhsCards };
