const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { s2tw, tw2s } = require('../../cross-strait-localization/scripts/convert_text.js');

function findRepoRoot(startDir) {
  let cur = startDir;
  while (cur && path.dirname(cur) !== cur) {
    if (fs.existsSync(path.join(cur, '_posts')) || fs.existsSync(path.join(cur, '.git'))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return path.resolve(startDir, '../../../..');
}

function findFFmpeg() {
  try {
    execSync('ffmpeg -version', { stdio: 'ignore' });
    return 'ffmpeg';
  } catch (e) {}

  const wingetRoot = path.join(process.env.LOCALAPPDATA || '', 'Microsoft/WinGet/Packages');
  if (fs.existsSync(wingetRoot)) {
    const packages = fs.readdirSync(wingetRoot);
    const ffmpegPkg = packages.find(p => p.toLowerCase().includes('ffmpeg'));
    if (ffmpegPkg) {
      const candidate = path.join(wingetRoot, ffmpegPkg, 'ffmpeg-9.0.1-essentials_build/bin/ffmpeg.exe');
      if (fs.existsSync(candidate)) return candidate;

      const binDir = path.join(wingetRoot, ffmpegPkg);
      const walk = (d) => {
        const files = fs.readdirSync(d, { withFileTypes: true });
        for (const f of files) {
          const full = path.join(d, f.name);
          if (f.isDirectory()) {
            const found = walk(full);
            if (found) return found;
          } else if (f.name.toLowerCase() === 'ffmpeg.exe') {
            return full;
          }
        }
        return null;
      };
      const found = walk(binDir);
      if (found) return found;
    }
  }

  throw new Error('找不到 FFmpeg 執行檔，請確認已安裝 FFmpeg。');
}

function findEdgeTTS() {
  try {
    execSync('edge-tts --version', { stdio: 'ignore' });
    return 'edge-tts';
  } catch (e) {}

  const pythonScriptDir = path.join(process.env.LOCALAPPDATA || '', 'Programs/Python/Python312/Scripts');
  const edgeTtsExe = path.join(pythonScriptDir, 'edge-tts.exe');
  if (fs.existsSync(edgeTtsExe)) {
    return edgeTtsExe;
  }
  return null;
}

/**
 * Synthesize voiceover using Edge Neural TTS
 * 依作者 Sunny 性別規範：嚴格限定使用男性沉穩教練音 (zh-TW-YunJheNeural)
 * 參數：語速 -15% 留白節奏、音調 -5Hz 沉穩安定
 */
function synthesizeVoice(text, outAudioPath, leadInSec = 0) {
  const pyScript = path.join(__dirname, 'synthesize_voice.py');
  const geminiScript = path.join(__dirname, 'gemini_tts.js');
  const vttPath = outAudioPath.replace(/\.[^.]+$/, '.vtt');
  const tmpTextFile = outAudioPath.replace(/\.[^.]+$/, '.text.tmp');

  const textForTts = tw2s(text);
  const utf8Env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };

  // 1. Primary: Gemini 3.8 Flash TTS (Charon) - 電台質感沉穩男聲
  if (fs.existsSync(geminiScript)) {
    console.log('🎤 使用 Gemini 3.8 電台磁性男聲合成語音 (Charon)...');
    fs.writeFileSync(tmpTextFile, textForTts, 'utf8');
    try {
      const cmd = `node "${geminiScript}" "${tmpTextFile}" "${outAudioPath}" "${vttPath}" --lead-in ${leadInSec}`;
      execSync(cmd, { stdio: 'inherit', env: utf8Env, timeout: 90000 });
      if (fs.existsSync(outAudioPath) && fs.statSync(outAudioPath).size > 1000) {
        return;
      }
    } catch (err) {
      console.warn('⚠️ Gemini TTS 失敗，自動降級為 Edge Neural 男聲...', err.message);
    } finally {
      if (fs.existsSync(tmpTextFile)) {
        fs.unlinkSync(tmpTextFile);
      }
    }
  }

  // 2. Fallback: synthesize_voice.py (zh-TW-YunJheNeural -> zh-CN-YunyangNeural)
  if (fs.existsSync(pyScript)) {
    console.log('🎤 使用微軟自然神經教練男聲合成語音 (zh-TW-YunJheNeural / zh-CN-YunyangNeural)...');
    fs.writeFileSync(tmpTextFile, textForTts, 'utf8');
    const repoRoot = findRepoRoot(__dirname);
    const venvPy = path.join(repoRoot, 'venv', 'bin', 'python');
    const pyBin = fs.existsSync(venvPy) ? `"${venvPy}"` : (process.platform === 'win32' ? 'python' : 'python3');
    try {
      const cmd = `${pyBin} "${pyScript}" "${tmpTextFile}" "${outAudioPath}" "${vttPath}"`;
      execSync(cmd, { stdio: 'inherit', env: utf8Env, timeout: 120000 });
      if (fs.existsSync(outAudioPath) && fs.statSync(outAudioPath).size > 1000) {
        return;
      }
    } catch (err) {
      console.warn('⚠️ Python 腳本合成中斷，嘗試 CLI...', err.message);
    } finally {
      if (fs.existsSync(tmpTextFile)) {
        fs.unlinkSync(tmpTextFile);
      }
    }
  }

  const edgeTts = findEdgeTTS();
  if (edgeTts) {
    console.log('🎤 使用微軟自然神經語音 CLI (zh-CN-YunyangNeural)...');
    fs.writeFileSync(tmpTextFile, textForTts, 'utf8');
    try {
      const cmd = `"${edgeTts}" --voice zh-CN-YunyangNeural -f "${tmpTextFile}" --write-media "${outAudioPath}" --write-subtitles "${vttPath}"`;
      execSync(cmd, { stdio: 'inherit', env: utf8Env });
      if (fs.existsSync(outAudioPath) && fs.statSync(outAudioPath).size > 1000) {
        return;
      }
    } catch (err) {
      console.warn('⚠️ edge-tts CLI 失敗...', err.message);
    } finally {
      if (fs.existsSync(tmpTextFile)) {
        fs.unlinkSync(tmpTextFile);
      }
    }
  }

  if (!fs.existsSync(outAudioPath) || fs.statSync(outAudioPath).size < 1000) {
    throw new Error('微軟自然神經語音合成失敗 (zh-TW-YunJheNeural)。請檢查網絡連線或重試，嚴禁使用未授權的女聲或機械音！');
  }
}

function vttTimeToAss(vttTime) {
  const clean = vttTime.replace(',', '.');
  const parts = clean.split(':');
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const s = parseFloat(parts[2]);
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

/**
 * Automatically wrap CJK text to fit 9:16 vertical video width (1080px)
 * Wraps cleanly into 2, 3, or more lines so every line stays <= maxChars without clipping
 */
function wrapCjkText(text, maxChars = 15) {
  if (!text) return '';
  text = text.replace(/\\N/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;

  const lines = [];
  let remaining = text;
  const breakPunc = /[，；：。？！』」、]/;
  const leadingDangling = /^[，；：。？！』」、,.;:!?]/;

  while (remaining.length > maxChars) {
    let splitAt = -1;
    // Prefer breaking right after punctuation within [4 .. maxChars]
    for (let i = Math.min(maxChars - 1, remaining.length - 1); i >= 4; i--) {
      if (breakPunc.test(remaining[i])) {
        splitAt = i + 1;
        break;
      }
    }
    if (splitAt === -1) {
      splitAt = maxChars;
      // Avoid leaving a dangling punctuation mark at the start of the next line
      while (splitAt < remaining.length && leadingDangling.test(remaining[splitAt])) {
        splitAt++;
      }
    }
    lines.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) {
    lines.push(remaining);
  }
  return lines.join('\\N');
}

/**
 * Generate .ass subtitle file (dynamically from VTT if available)
 */
function createAssSubtitles(assPath, vttPath, isXhs = false) {
  let dialogueEvents = '';
  const convertText = isXhs ? tw2s : s2tw;
  const watermarkText = isXhs
    ? '🍵 心茶记 · 晨光微光 ｜ 30秒心智沉淀'
    : '🍵 心茶記 · 晨光微光 ｜ 30秒心智沈澱';

  if (vttPath && fs.existsSync(vttPath)) {
    const vttContent = fs.readFileSync(vttPath, 'utf8');
    const blocks = vttContent.trim().split(/\r?\n\r?\n/);

    for (const b of blocks) {
      const lines = b.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const timeLine = lines.find(l => l.includes('-->'));
      if (!timeLine) continue;
      const [start, end] = timeLine.split('-->').map(s => s.trim());
      const rawText = lines.slice(lines.indexOf(timeLine) + 1).join(' ').trim();
      if (!rawText) continue;
      const text = convertText(wrapCjkText(rawText, 15));
      dialogueEvents += `Dialogue: 0,${vttTimeToAss(start)},${vttTimeToAss(end)},Default,,0,0,0,,${text}\n`;
    }

    // Always include top branding watermark
    dialogueEvents = `Dialogue: 0,0:00:00.00,0:05:00.00,Watermark,,0,0,0,,${watermarkText}\n` + dialogueEvents;
  }

  if (!dialogueEvents) {
    dialogueEvents = `Dialogue: 0,0:00:00.00,0:00:34.00,Watermark,,0,0,0,,🍵 心茶記 · 晨光微光 ｜ 30秒心智沈澱
Dialogue: 0,0:00:00.00,0:00:04.50,TitleCard,,0,0,0,,好好說一句話，為什麼這麼難？
Dialogue: 0,0:00:00.00,0:00:04.50,Default,,0,0,0,,因為我們總想證明自己「贏」
Dialogue: 0,0:00:04.50,0:00:14.00,TitleCard,,0,0,0,,【開口前的三秒留白】
Dialogue: 0,0:00:04.50,0:00:09.00,Default,,0,0,0,,第一秒，鬆開咬緊的牙關
Dialogue: 0,0:00:09.00,0:00:14.00,Default,,0,0,0,,第二秒問自己：\\N我是想爭輸贏，還是想解決問題？
Dialogue: 0,0:00:14.00,0:00:23.50,TitleCard,,0,0,0,,【第三秒：點亮好奇】
Dialogue: 0,0:00:14.00,0:00:23.50,Default,,0,0,0,,看著對方的眼睛，\\N去聽聽他的世界正在經歷什麼
Dialogue: 0,0:00:23.50,0:00:34.00,TitleCard,,0,0,0,,所有真實的人生，皆在相遇之中
Dialogue: 0,0:00:23.50,0:00:34.00,Default,,0,0,0,,搜尋「心茶記 教練」，找回對話的初心
`;
  }

  const fontName = process.platform === 'win32'
    ? 'Microsoft JhengHei'
    : (isXhs ? 'Noto Sans CJK SC' : 'Noto Sans CJK TC');

  const assContent = `[Script Info]
Title: Mind Tea Journal Short Video
ScriptType: v4.00+
WrapStyle: 1
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.601
PlayResX: 1080
PlayResY: 1920

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},50,&H00FFFFFF,&H000000FF,&H00000000,&H90000000,-1,0,0,0,100,100,2,0,1,3.5,2,2,70,70,180,1
Style: Watermark,${fontName},52,&H00EAF2EC,&H000000FF,&H00182C1F,&H80000000,-1,0,0,0,100,100,2,0,1,3.2,2,8,40,40,160,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${dialogueEvents}`;

  fs.writeFileSync(assPath, assContent, 'utf8');
}

/**
 * Render complete 9:16 vertical short video (Immersive Full-Screen Presentation)
 */
function renderShortVideo(targetFolder, options = {}) {
  const ffmpeg = findFFmpeg();
  const folder = path.resolve(targetFolder);
  const isXhs = Boolean(options.xhs);

  const coverPath = path.join(folder, 'cover.jpg').replace(/\\/g, '/');
  let voicePath = path.join(folder, isXhs ? 'voiceover_xhs_sc.mp3' : 'voiceover_coach.mp3').replace(/\\/g, '/');
  const assPath = path.join(folder, isXhs ? 'subtitles_xhs_sc.ass' : 'subtitles.ass').replace(/\\/g, '/');
  const outVideo = path.join(folder, isXhs ? 'short_video_xhs_sc.mp4' : 'short_video.mp4').replace(/\\/g, '/');
  const scriptPath = path.join(folder, '08_短視頻腳本.txt');

  if (!fs.existsSync(coverPath)) {
    throw new Error(`找不到封面圖片: ${coverPath}`);
  }

  const repoRoot = findRepoRoot(__dirname);
  const bgmCandidate = path.join(repoRoot, 'assets', 'bgm', 'warm_piano.mp3').replace(/\\/g, '/');
  const hasBgm = fs.existsSync(bgmCandidate);
  const leadInSec = hasBgm ? 0.8 : 0;

  if (options.force) {
    if (fs.existsSync(voicePath)) fs.unlinkSync(voicePath);
    if (fs.existsSync(assPath)) fs.unlinkSync(assPath);
  }

  // 1. Synthesize voice if not exists
  if (!fs.existsSync(voicePath)) {
    const fallbackWav = path.join(folder, 'voiceover.wav').replace(/\\/g, '/');
    if (fs.existsSync(fallbackWav) && !options.force) {
      voicePath = fallbackWav;
    } else {
      console.log('🎤 正在生成 AI 自然神經語音旁白...');
      let text = '我是 Sunny，端上一杯溫熱的茶。好好說話……為什麼這麼難？因為我們的心裡，總想證明自己贏。開口前，請給自己留白三秒：第一秒，鬆開咬緊的牙關，讓肩膀沉下去；第二秒問問自己：我現在是想爭輸贏，還是想解決問題？第三秒，點亮好奇：看著對方的眼睛，去聽聽他的世界，正在經歷什麼。所有真實的人生，皆在相遇之中。搜尋「心茶記 教練」，找回對話的初心。';
      if (fs.existsSync(scriptPath)) {
        const scriptContent = fs.readFileSync(scriptPath, 'utf8');
        const m = scriptContent.match(/【二、\s*旁白純文字.*?】\r?\n([\s\S]*?)(?:\r?\n【三、|$)/);
        if (m && m[1]) {
          const cleaned = m[1]
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line && !line.startsWith('=') && !line.startsWith('-'))
            .join('');
          if (cleaned) {
            text = cleaned;
          }
        }
      }
      if (isXhs) {
        text = tw2s(text)
          .replace(/[，,。]?\s*搜[寻尋][「“"]?心茶[记記]\s*教[练練][」”"]?[，,。]?[^。！？]*[。！？]?/g, '')
          .trim();
        if (!text.endsWith('。')) text += '。';
        text += '这里是心茶记，在评论区留下你的感受，我们一起慢慢看见。';
      }
      synthesizeVoice(text, voicePath, leadInSec);
    }
  }

  const vttPath = voicePath.replace(/\.[^.]+$/, '.vtt');

  // 2. Generate subtitles if not exists
  if (!fs.existsSync(assPath)) {
    console.log('📝 正在生成動態字幕與排版...');
    createAssSubtitles(assPath, vttPath, isXhs);
  }

  // 3. Render video (Full-Screen 9:16 Vertical Immersive Visuals with Bottom Captions)
  console.log(`🎬 正在使用 FFmpeg 渲染 9:16 高清短影音（參考片風格：滿版直屏沉浸視角 + 底部清晰大字幕）...`);
  const coverFileName = path.basename(coverPath);
  const voiceFileName = path.basename(voicePath);
  const assFileName = path.basename(assPath);
  const outVideoFileName = path.basename(outVideo);

  // Check for multi-scene video clips or images
  let sceneFiles = fs.readdirSync(folder)
    .filter(f => /^scene[_-]?\d+\.(mp4|mov|mkv|jpg|jpeg|png)$/i.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  // Auto-provision scenes if missing: scene_1 from cover.jpg, scene_2-5 randomly sampled from unified zen_cover_pool
  if (sceneFiles.length <= 1) {
    const repoRoot = findRepoRoot(__dirname);
    const poolDir = path.join(repoRoot, 'assets', 'zen_cover_pool');
    const sourceDir = fs.existsSync(poolDir) ? poolDir : path.join(repoRoot, 'assets', 'default_scenes');
    const scene1Dest = path.join(folder, 'scene_1.jpg');
    if (fs.existsSync(coverPath) && !fs.existsSync(scene1Dest)) {
      fs.copyFileSync(coverPath, scene1Dest);
    }
    if (fs.existsSync(sourceDir)) {
      const candidates = fs.readdirSync(sourceDir).filter(f => /\.(jpg|jpeg|png)$/i.test(f));
      // Fisher-Yates shuffle for random distinct scene sampling
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
      }
      for (let idx = 2; idx <= 5; idx++) {
        const dest = path.join(folder, `scene_${idx}.jpg`);
        if (!fs.existsSync(dest) && candidates.length > 0) {
          const picked = candidates[(idx - 2) % candidates.length];
          fs.copyFileSync(path.join(sourceDir, picked), dest);
        }
      }
    }
    // Re-scan scene files
    sceneFiles = fs.readdirSync(folder)
      .filter(f => /^scene[_-]?\d+\.(mp4|mov|mkv|jpg|jpeg|png)$/i.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }

  let cmd = '';
  if (sceneFiles.length > 1) {
    console.log(`🎞️ 偵測到 ${sceneFiles.length} 個分鏡素材，執行多場景混剪拼接...`);
    // Determine exact audio duration using ffprobe (never silently default to 55s!)
    let dur = null;
    try {
      const ffprobeBin = ffmpeg.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
      const probeCmd = `"${ffprobeBin}" -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${voiceFileName}"`;
      const probeOut = execSync(probeCmd, { cwd: folder }).toString().trim();
      const parsed = parseFloat(probeOut);
      if (!Number.isNaN(parsed) && parsed > 1) {
        dur = parsed;
      }
    } catch (e) {
      // Fallback: ffmpeg exits 1 without output, so read stderr/stdout from error
      const out = (e.stdout ? e.stdout.toString() : '') + (e.stderr ? e.stderr.toString() : '');
      const m = out.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (m) {
        dur = parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
      }
    }
    if (!dur || dur <= 1) {
      throw new Error(`無法讀取旁白音訊實際時長 (${voiceFileName})，中止渲染以防音畫不同步！`);
    }
    console.log(`⏱️ 旁白實際時長: ${dur.toFixed(2)} 秒，5 組分鏡將精準平均分配時間。`);

    const totalDur = hasBgm ? (dur + 2.2) : dur;
    const transDur = 1.0; // 1.0s smooth crossfade transition
    const extraTime = (sceneFiles.length - 1) * transDur;
    const clipDur = (totalDur + extraTime) / sceneFiles.length;
    const totalLoopTime = Math.ceil(totalDur + 10);
    const step = clipDur - transDur;

    let inputArgs = '';
    let filterPipes = '';

    sceneFiles.forEach((file, idx) => {
      // Loop for full video length so later inputs don't reach EOF before their transition offset
      inputArgs += `-loop 1 -t ${totalLoopTime} -i "${file}" `;
      filterPipes += `[${idx}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30[v${idx}];`;
    });

    let lastStream = 'v0';
    for (let i = 1; i < sceneFiles.length; i++) {
      const offset = (i * step).toFixed(3);
      const outStream = (i === sceneFiles.length - 1) ? 'vfade' : `f${i}`;
      filterPipes += `[${lastStream}][v${i}]xfade=transition=fade:duration=${transDur}:offset=${offset}[${outStream}];`;
      lastStream = outStream;
    }

    const encPreset = process.platform === 'win32' ? '-preset fast' : '-preset veryfast -threads 2';
    if (hasBgm) {
      const voIdx = sceneFiles.length;
      const bgmIdx = sceneFiles.length + 1;
      const audioPipes = [
        `[${voIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=800|800,apad=pad_dur=1.4,loudnorm=I=-16:TP=-1.5:LRA=11[vo]`,
        `[${bgmIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=0.22,afade=t=in:st=0:d=1.0,afade=t=out:st=${Math.max(0.5, totalDur - 2.0).toFixed(2)}:d=2.0[bgm_raw]`,
        `[vo]asplit=2[vo_main][vo_sc]`,
        `[bgm_raw][vo_sc]sidechaincompress=threshold=0.02:ratio=6:attack=40:release=400[bgm_ducked]`,
        `[vo_main][bgm_ducked]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0[aout]`
      ].join(';');
      const filterComplex = `${filterPipes}[vfade]eq=contrast=1.04:brightness=0.01,subtitles=${assFileName}[v];${audioPipes}`;
      cmd = `"${ffmpeg}" -y ${inputArgs}-i "${voiceFileName}" -stream_loop -1 -i "${bgmCandidate}" -filter_complex "${filterComplex}" -map "[v]" -map "[aout]" -c:v libx264 ${encPreset} -crf 22 -pix_fmt yuv420p -c:a aac -b:a 192k -t ${totalDur.toFixed(2)} "${outVideoFileName}"`;
    } else {
      const filterComplex = `${filterPipes}[vfade]eq=contrast=1.04:brightness=0.01,subtitles=${assFileName}[v]`;
      cmd = `"${ffmpeg}" -y ${inputArgs}-i "${voiceFileName}" -filter_complex "${filterComplex}" -map "[v]" -map ${sceneFiles.length}:a -c:v libx264 ${encPreset} -crf 22 -pix_fmt yuv420p -c:a aac -b:a 192k -t ${dur} "${outVideoFileName}"`;
    }
  } else {
    // Single image fallback
    const encPreset = process.platform === 'win32' ? '-preset fast' : '-preset veryfast -threads 2';
    cmd = `"${ffmpeg}" -y -loop 1 -framerate 30 -i "${coverFileName}" -i "${voiceFileName}" -filter_complex "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,eq=contrast=1.04:brightness=0.01[bg];[bg]subtitles=${assFileName}[v]" -map "[v]" -map 1:a -c:v libx264 ${encPreset} -crf 22 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest "${outVideoFileName}"`;
  }

  execSync(cmd, { cwd: folder, stdio: 'inherit', timeout: process.platform === 'win32' ? 120000 : 480000 });

  if (fs.existsSync(outVideo)) {
    const stat = fs.statSync(outVideo);
    console.log(`\n🎉 影片成功生成！`);
    console.log(`📁 輸出檔案: ${outVideo}`);
    console.log(`📊 規格: 1080x1920 (9:16 直式) | 檔案大小: ${(stat.size / 1024 / 1024).toFixed(2)} MB`);
    // Clean up intermediate voiceover/subtitle files
    for (const tmpF of [voicePath, voicePath.replace(/\.mp3$/, '.vtt'), assPath]) {
      try { if (fs.existsSync(tmpF)) fs.unlinkSync(tmpF); } catch (_) {}
    }
    if (isXhs) {
      for (let i = 1; i <= 5; i++) {
        const scF = path.join(folder, `scene_${i}.jpg`);
        try { if (fs.existsSync(scF)) fs.unlinkSync(scF); } catch (_) {}
      }
    }
    return outVideo;
  } else {
    throw new Error('影片生成失敗，輸出檔案不存在');
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const isXhs = args.includes('--xhs');
  const isForce = args.includes('--force');
  const positional = args.filter(a => !a.startsWith('--'));
  const target = positional[0] || 'd:/blog/social_posts/2026-10-24_溝通因子整合篇';
  try {
    renderShortVideo(target, { xhs: isXhs, force: isForce });
  } catch (err) {
    console.error('❌ 渲染失敗:', err.message);
    process.exit(1);
  }
}

module.exports = {
  renderShortVideo,
  wrapCjkText
};
