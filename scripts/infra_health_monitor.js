/**
 * 心茶記 (Mind Tea Journal) · 基礎設施健康採樣與圖卡渲染器
 *
 * 功能：
 *   1. 採樣 r3700 硬體（CPU 核心溫度 coretemp、GPU 溫度 nouveau、RAM、Disk）與倉庫體積（.git / social_posts）
 *   2. 每日去重寫入 _drafts/infra_metrics.jsonl（每日最多 1 筆基準快照）
 *   3. 異常門檻偵測（平時靜默，僅異常時才觸發警報）
 *   4. 週報圖卡渲染：純 SVG -> ffmpeg (svg_pipe) 轉 960x540 PNG 趨勢圖卡
 *
 * CLI：
 *   node scripts/infra_health_monitor.js --collect
 *   node scripts/infra_health_monitor.js --render [_drafts/infra_health_card.png]
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const METRICS_PATH = path.join(ROOT_DIR, '_drafts', 'infra_metrics.jsonl');
const DEFAULT_SVG_PATH = path.join(ROOT_DIR, '_drafts', 'infra_health_card.svg');
const DEFAULT_PNG_PATH = path.join(ROOT_DIR, '_drafts', 'infra_health_card.png');

function getTaipeiDateStr() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function readHwmonSensors() {
  const hwmonRoot = '/sys/class/hwmon';
  let cpuTemps = [];
  let gpuTemp = null;
  let acpiTemps = [];

  if (process.platform === 'linux' && fs.existsSync(hwmonRoot)) {
    for (const dir of fs.readdirSync(hwmonRoot)) {
      const full = path.join(hwmonRoot, dir);
      const namePath = path.join(full, 'name');
      if (!fs.existsSync(namePath)) continue;
      const name = fs.readFileSync(namePath, 'utf8').trim();
      const files = fs.readdirSync(full).filter(f => /^temp\d+_input$/.test(f));
      for (const f of files) {
        const raw = Number(fs.readFileSync(path.join(full, f), 'utf8').trim());
        if (!Number.isFinite(raw)) continue;
        const c = Number((raw / 1000).toFixed(1));
        if (name === 'coretemp') cpuTemps.push(c);
        else if (name === 'nouveau') gpuTemp = gpuTemp === null ? c : Math.max(gpuTemp, c);
        else if (name === 'acpitz') acpiTemps.push(c);
      }
    }
  }

  return {
    cpuTempC: cpuTemps.length ? Math.max(...cpuTemps) : (acpiTemps.length ? Math.max(...acpiTemps) : null),
    gpuTempC: gpuTemp
  };
}

function readMemoryStats() {
  if (process.platform === 'linux' && fs.existsSync('/proc/meminfo')) {
    const info = fs.readFileSync('/proc/meminfo', 'utf8');
    const totalMatch = info.match(/MemTotal:\s+(\d+)\s+kB/);
    const availMatch = info.match(/MemAvailable:\s+(\d+)\s+kB/);
    if (totalMatch && availMatch) {
      const totalMb = Math.round(Number(totalMatch[1]) / 1024);
      const availMb = Math.round(Number(availMatch[1]) / 1024);
      const usedPct = Math.round(((totalMb - availMb) / totalMb) * 100);
      return { ramUsedPct: usedPct, ramAvailMb: availMb, ramTotalMb: totalMb };
    }
  }
  const totalMb = Math.round(os.totalmem() / 1024 / 1024);
  const availMb = Math.round(os.freemem() / 1024 / 1024);
  const usedPct = Math.round(((totalMb - availMb) / totalMb) * 100);
  return { ramUsedPct: usedPct, ramAvailMb: availMb, ramTotalMb: totalMb };
}

function readDiskStats() {
  try {
    if (process.platform === 'linux') {
      const out = execSync('df -Pk /', { cwd: ROOT_DIR }).toString().trim().split('\n')[1];
      const parts = out.trim().split(/\s+/);
      const availGb = Number((Number(parts[3]) / 1024 / 1024).toFixed(1));
      const usedPct = Number(parts[4].replace('%', ''));
      return { diskUsedPct: usedPct, diskAvailGb: availGb };
    }
  } catch (e) {}
  return { diskUsedPct: null, diskAvailGb: null };
}

function readGitSizeMb() {
  try {
    const out = execSync('git count-objects -v', { cwd: ROOT_DIR }).toString();
    const sizeKb = Number((out.match(/^size:\s+(\d+)/m) || [])[1] || 0);
    const packKb = Number((out.match(/^size-pack:\s+(\d+)/m) || [])[1] || 0);
    return Number(((sizeKb + packKb) / 1024).toFixed(2));
  } catch (e) {
    return null;
  }
}

function dirSizeMb(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let totalBytes = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const p = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.isFile()) {
        try { totalBytes += fs.statSync(p).size; } catch (e) {}
      }
    }
  }
  return Number((totalBytes / 1024 / 1024).toFixed(1));
}

function collectSnapshot() {
  const sensors = readHwmonSensors();
  const mem = readMemoryStats();
  const disk = readDiskStats();
  return {
    date: getTaipeiDateStr(),
    timestamp: new Date().toISOString(),
    host: os.hostname(),
    cpuTempC: sensors.cpuTempC,
    gpuTempC: sensors.gpuTempC,
    ramUsedPct: mem.ramUsedPct,
    ramAvailMb: mem.ramAvailMb,
    diskUsedPct: disk.diskUsedPct,
    diskAvailGb: disk.diskAvailGb,
    gitSizeMb: readGitSizeMb(),
    socialPostsMb: dirSizeMb(path.join(ROOT_DIR, 'social_posts'))
  };
}

function loadMetrics(limit = 30) {
  if (!fs.existsSync(METRICS_PATH)) return [];
  const rows = fs.readFileSync(METRICS_PATH, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
  return rows.slice(-limit);
}

function collectAndRecord() {
  const snap = collectSnapshot();
  const dir = path.dirname(METRICS_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const existing = loadMetrics(365).filter(r => r.date !== snap.date);
  existing.push(snap);
  fs.writeFileSync(METRICS_PATH, existing.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return snap;
}

function checkAnomalies(snap) {
  const alerts = [];
  if (snap.cpuTempC !== null && snap.cpuTempC >= 78) alerts.push(`CPU 核心溫度過高 (${snap.cpuTempC}°C >= 78°C)`);
  if (snap.gpuTempC !== null && snap.gpuTempC >= 85) alerts.push(`GPU 晶片溫度過高 (${snap.gpuTempC}°C >= 85°C)`);
  if (snap.diskUsedPct !== null && snap.diskUsedPct >= 80) alerts.push(`磁碟空間接近飽和 (${snap.diskUsedPct}% >= 80%)`);
  if (snap.ramAvailMb !== null && snap.ramAvailMb <= 200) alerts.push(`可用記憶體過低 (${snap.ramAvailMb} MB <= 200 MB)`);
  if (snap.gitSizeMb !== null && snap.gitSizeMb >= 800) alerts.push(`Git 倉庫體積偏大 (${snap.gitSizeMb} MB >= 800 MB)`);
  return alerts;
}

function buildPolyline(values, x0, y0, w, h, minVal, maxVal) {
  const valid = values.map((v, i) => (v === null || v === undefined) ? null : { v, i }).filter(Boolean);
  if (valid.length === 0) return { points: '', dots: [] };
  const span = Math.max(maxVal - minVal, 1);
  const stepX = values.length > 1 ? w / (values.length - 1) : 0;
  const dots = valid.map(({ v, i }) => {
    const x = values.length === 1 ? x0 + w / 2 : x0 + i * stepX;
    const y = y0 + h - ((v - minVal) / span) * h;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), v };
  });
  return {
    points: dots.map(d => `${d.x},${d.y}`).join(' '),
    dots
  };
}

function renderHealthCardSvg(records) {
  const rows = records.slice(-14);
  const latest = rows[rows.length - 1] || collectSnapshot();
  const alerts = checkAnomalies(latest);
  const statusText = alerts.length === 0 ? 'ALL GREEN · 系統健康' : `ALERT · ${alerts.length} 項異常`;
  const statusColor = alerts.length === 0 ? '#2E6F5E' : '#B84A39';

  const cpuSeries = rows.map(r => r.cpuTempC);
  const gpuSeries = rows.map(r => r.gpuTempC);
  const gitSeries = rows.map(r => r.gitSizeMb);
  const socialSeries = rows.map(r => r.socialPostsMb);

  const tempVals = [...cpuSeries, ...gpuSeries].filter(v => v !== null && v !== undefined);
  const tempMin = tempVals.length ? Math.max(20, Math.floor(Math.min(...tempVals) - 8)) : 30;
  const tempMax = tempVals.length ? Math.min(100, Math.ceil(Math.max(...tempVals) + 10)) : 80;

  const sizeVals = [...gitSeries, ...socialSeries].filter(v => v !== null && v !== undefined);
  const sizeMin = 0;
  const sizeMax = sizeVals.length ? Math.max(20, Math.ceil(Math.max(...sizeVals) * 1.25)) : 100;

  const cpuLine = buildPolyline(cpuSeries, 70, 290, 360, 150, tempMin, tempMax);
  const gpuLine = buildPolyline(gpuSeries, 70, 290, 360, 150, tempMin, tempMax);
  const gitLine = buildPolyline(gitSeries, 530, 290, 360, 150, sizeMin, sizeMax);
  const socialLine = buildPolyline(socialSeries, 530, 290, 360, 150, sizeMin, sizeMax);

  const firstDate = rows[0] ? rows[0].date.slice(5) : latest.date.slice(5);
  const lastDate = latest.date.slice(5);

  const dotCircles = (dots, color) =>
    dots.map(d => `<circle cx="${d.x}" cy="${d.y}" r="4.5" fill="${color}" stroke="#FAF7F2" stroke-width="1.5"/>`).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <rect width="960" height="540" fill="#F6F3EC"/>
  <rect x="24" y="20" width="912" height="500" rx="18" fill="#FFFDF9" stroke="#DFD8CA" stroke-width="1.5"/>

  <!-- Header -->
  <text x="48" y="64" font-family="Noto Sans CJK TC, Noto Sans TC, sans-serif" font-size="24" font-weight="700" fill="#2C3531">心茶記 · 系統與倉庫健康週報</text>
  <text x="48" y="90" font-family="Noto Sans CJK TC, Noto Sans TC, sans-serif" font-size="14" fill="#6B746E">主機：${latest.host} ｜ 最新快照：${latest.date} ｜ 追蹤樣本：${rows.length} 天</text>
  <rect x="708" y="42" width="204" height="36" rx="18" fill="${statusColor}"/>
  <text x="810" y="65" text-anchor="middle" font-family="Noto Sans CJK TC, sans-serif" font-size="14" font-weight="700" fill="#FFFFFF">${statusText}</text>

  <!-- 4 KPI Cards -->
  <g transform="translate(48,116)">
    <rect width="204" height="96" rx="12" fill="#F3EFE6" stroke="#E5DEC9"/>
    <text x="16" y="28" font-family="Noto Sans CJK TC, sans-serif" font-size="13" fill="#6B746E">CPU 核心溫度 (coretemp)</text>
    <text x="16" y="66" font-family="Noto Sans CJK TC, sans-serif" font-size="30" font-weight="700" fill="#2E6F5E">${latest.cpuTempC ?? '--'} °C</text>
    <text x="16" y="84" font-family="Noto Sans CJK TC, sans-serif" font-size="12" fill="#858D87">警戒線：78 °C</text>
  </g>
  <g transform="translate(268,116)">
    <rect width="204" height="96" rx="12" fill="#F3EFE6" stroke="#E5DEC9"/>
    <text x="16" y="28" font-family="Noto Sans CJK TC, sans-serif" font-size="13" fill="#6B746E">GPU 顯示晶片 (nouveau)</text>
    <text x="16" y="66" font-family="Noto Sans CJK TC, sans-serif" font-size="30" font-weight="700" fill="#C27D38">${latest.gpuTempC ?? '--'} °C</text>
    <text x="16" y="84" font-family="Noto Sans CJK TC, sans-serif" font-size="12" fill="#858D87">警戒線：85 °C</text>
  </g>
  <g transform="translate(488,116)">
    <rect width="204" height="96" rx="12" fill="#F3EFE6" stroke="#E5DEC9"/>
    <text x="16" y="28" font-family="Noto Sans CJK TC, sans-serif" font-size="13" fill="#6B746E">磁碟 / 記憶體佔用</text>
    <text x="16" y="66" font-family="Noto Sans CJK TC, sans-serif" font-size="28" font-weight="700" fill="#2C3531">${latest.diskUsedPct ?? '--'}% / ${latest.ramUsedPct ?? '--'}%</text>
    <text x="16" y="84" font-family="Noto Sans CJK TC, sans-serif" font-size="11" fill="#858D87">剩 ${latest.diskAvailGb ?? '--'} GB · 可用 ${latest.ramAvailMb ?? '--'} MB</text>
  </g>
  <g transform="translate(708,116)">
    <rect width="204" height="96" rx="12" fill="#F3EFE6" stroke="#E5DEC9"/>
    <text x="16" y="28" font-family="Noto Sans CJK TC, sans-serif" font-size="13" fill="#6B746E">Git 倉庫 / 社群影音包</text>
    <text x="16" y="66" font-family="Noto Sans CJK TC, sans-serif" font-size="21" font-weight="700" fill="#3B5B76">${latest.gitSizeMb ?? '--'} / ${latest.socialPostsMb ?? '--'} MB</text>
    <text x="16" y="84" font-family="Noto Sans CJK TC, sans-serif" font-size="12" fill="#858D87">GitHub 建議上限：1000 MB</text>
  </g>

  <!-- Left Chart: Temperature -->
  <rect x="48" y="236" width="424" height="256" rx="12" fill="#FAF8F3" stroke="#E5DEC9"/>
  <text x="68" y="264" font-family="Noto Sans CJK TC, sans-serif" font-size="15" font-weight="700" fill="#2C3531">溫度趨勢 (°C)</text>
  <text x="275" y="264" font-family="Noto Sans CJK TC, sans-serif" font-size="12" fill="#2E6F5E">● CPU 核心</text>
  <text x="365" y="264" font-family="Noto Sans CJK TC, sans-serif" font-size="12" fill="#C27D38">● GPU 晶片</text>
  <line x1="70" y1="290" x2="430" y2="290" stroke="#E5DEC9" stroke-dasharray="4 4"/>
  <line x1="70" y1="365" x2="430" y2="365" stroke="#E5DEC9" stroke-dasharray="4 4"/>
  <line x1="70" y1="440" x2="430" y2="440" stroke="#CFC7B4"/>
  <text x="56" y="294" text-anchor="end" font-family="sans-serif" font-size="11" fill="#858D87">${tempMax}</text>
  <text x="56" y="444" text-anchor="end" font-family="sans-serif" font-size="11" fill="#858D87">${tempMin}</text>
  <text x="70" y="466" font-family="sans-serif" font-size="11" fill="#858D87">${firstDate}</text>
  <text x="430" y="466" text-anchor="end" font-family="sans-serif" font-size="11" fill="#858D87">${lastDate}</text>
  ${cpuLine.dots.length > 1 ? `<polyline fill="none" stroke="#2E6F5E" stroke-width="3" points="${cpuLine.points}"/>` : ''}
  ${gpuLine.dots.length > 1 ? `<polyline fill="none" stroke="#C27D38" stroke-width="3" points="${gpuLine.points}"/>` : ''}
  ${dotCircles(cpuLine.dots, '#2E6F5E')}
  ${dotCircles(gpuLine.dots, '#C27D38')}

  <!-- Right Chart: Storage Growth -->
  <rect x="488" y="236" width="424" height="256" rx="12" fill="#FAF8F3" stroke="#E5DEC9"/>
  <text x="508" y="264" font-family="Noto Sans CJK TC, sans-serif" font-size="15" font-weight="700" fill="#2C3531">空間增長趨勢 (MB)</text>
  <text x="715" y="264" font-family="Noto Sans CJK TC, sans-serif" font-size="12" fill="#3B5B76">● .git 倉庫</text>
  <text x="805" y="264" font-family="Noto Sans CJK TC, sans-serif" font-size="12" fill="#8A6B52">● 社群短影音</text>
  <line x1="530" y1="290" x2="890" y2="290" stroke="#E5DEC9" stroke-dasharray="4 4"/>
  <line x1="530" y1="365" x2="890" y2="365" stroke="#E5DEC9" stroke-dasharray="4 4"/>
  <line x1="530" y1="440" x2="890" y2="440" stroke="#CFC7B4"/>
  <text x="524" y="294" text-anchor="end" font-family="sans-serif" font-size="11" fill="#858D87">${sizeMax}</text>
  <text x="524" y="444" text-anchor="end" font-family="sans-serif" font-size="11" fill="#858D87">0</text>
  <text x="530" y="466" font-family="sans-serif" font-size="11" fill="#858D87">${firstDate}</text>
  <text x="890" y="466" text-anchor="end" font-family="sans-serif" font-size="11" fill="#858D87">${lastDate}</text>
  ${gitLine.dots.length > 1 ? `<polyline fill="none" stroke="#3B5B76" stroke-width="3" points="${gitLine.points}"/>` : ''}
  ${socialLine.dots.length > 1 ? `<polyline fill="none" stroke="#8A6B52" stroke-width="3" points="${socialLine.points}"/>` : ''}
  ${dotCircles(gitLine.dots, '#3B5B76')}
  ${dotCircles(socialLine.dots, '#8A6B52')}
</svg>`;
}

function renderHealthCardPng(outputPngPath = DEFAULT_PNG_PATH) {
  const rows = loadMetrics(14);
  const svg = renderHealthCardSvg(rows.length ? rows : [collectAndRecord()]);
  fs.writeFileSync(DEFAULT_SVG_PATH, svg, 'utf8');
  execSync(`ffmpeg -y -f svg_pipe -i "${DEFAULT_SVG_PATH}" -frames:v 1 "${outputPngPath}"`, {
    cwd: ROOT_DIR,
    stdio: 'pipe'
  });
  return outputPngPath;
}

function pruneOldSocialVideos(retentionDays = 30, dryRun = false) {
  // 安全鐵律：僅在遠端 Linux (r3700) 執行清理，絕不刪除本機 Windows 備份
  if (process.platform !== 'linux') {
    return { skipped: true, reason: 'non-linux-backup-host', deletedFiles: 0, freedMb: 0 };
  }
  const socialRoot = path.join(ROOT_DIR, 'social_posts');
  if (!fs.existsSync(socialRoot)) {
    return { skipped: false, deletedFiles: 0, freedMb: 0 };
  }
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let deletedFiles = 0;
  let freedBytes = 0;

  for (const ent of fs.readdirSync(socialRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const m = ent.name.match(/^(\d{4}-\d{2}-\d{2})_/);
    if (!m) continue;
    const dirTime = new Date(`${m[1]}T00:00:00+08:00`).getTime();
    if (!Number.isFinite(dirTime) || dirTime >= cutoffMs) continue;

    const dirPath = path.join(socialRoot, ent.name);
    for (const f of fs.readdirSync(dirPath)) {
      if (!/^short_video.*\.mp4$/i.test(f)) continue;
      const fp = path.join(dirPath, f);
      try {
        const size = fs.statSync(fp).size;
        if (!dryRun) fs.unlinkSync(fp);
        deletedFiles++;
        freedBytes += size;
      } catch (e) {}
    }
  }
  return {
    skipped: false,
    dryRun,
    retentionDays,
    deletedFiles,
    freedMb: Number((freedBytes / 1024 / 1024).toFixed(2))
  };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.includes('--prune')) {
    const dryRun = argv.includes('--dry-run');
    const res = pruneOldSocialVideos(30, dryRun);
    console.log(`🧹 30 天過期短影音清理${dryRun ? ' (DRY-RUN)' : ''}:`, JSON.stringify(res));
  } else if (argv.includes('--render')) {
    const idx = argv.indexOf('--render');
    const out = argv[idx + 1] && !argv[idx + 1].startsWith('--') ? path.resolve(ROOT_DIR, argv[idx + 1]) : DEFAULT_PNG_PATH;
    const snap = collectAndRecord();
    renderHealthCardPng(out);
    console.log(`✅ 健康圖卡已生成: ${out}`);
    console.log(`📊 最新快照:`, JSON.stringify(snap));
  } else {
    const snap = collectAndRecord();
    const alerts = checkAnomalies(snap);
    console.log(`✅ 已記錄今日基礎設施基準 (${snap.date}):`, JSON.stringify(snap));
    if (alerts.length > 0) {
      console.warn(`🚨 偵測到異常:`, alerts.join('；'));
      process.exitCode = 2;
    }
  }
}

module.exports = {
  collectSnapshot,
  collectAndRecord,
  loadMetrics,
  checkAnomalies,
  renderHealthCardSvg,
  renderHealthCardPng,
  pruneOldSocialVideos
};
