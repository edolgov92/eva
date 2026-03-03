import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import qrcode from 'qrcode-terminal';
import { loadConfig } from '../config/parser';
import { Logger } from '../utils/logger';
import { renameSourceFiles } from '../utils/file-renamer';

const PREFERRED_PORT = 3456;
const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2GB

function findFreePort(start: number): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(start, '0.0.0.0', () => {
      srv.close(() => resolve(start));
    });
    srv.on('error', () => resolve(findFreePort(start + 1)));
  });
}

function getLocalIP(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}


function getOutputFiles(basePath: string): { name: string; size: number; path: string }[] {
  const outputDir = path.join(basePath, 'output');
  if (!fs.existsSync(outputDir)) return [];

  return fs.readdirSync(outputDir)
    .filter((f) => /\.(mp4|mov|wav|jpg|jpeg|png)$/i.test(f))
    .map((f) => {
      const filePath = path.join(outputDir, f);
      const stat = fs.statSync(filePath);
      return { name: f, size: stat.size, path: filePath };
    })
    .sort((a, b) => {
      const aStat = fs.statSync(a.path);
      const bStat = fs.statSync(b.path);
      return bStat.mtimeMs - aStat.mtimeMs;
    });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function buildHTML(basePath: string, videosDir: string): string {
  const outputFiles = getOutputFiles(basePath);
  const allVideoFiles = fs.existsSync(videosDir)
    ? fs.readdirSync(videosDir)
        .filter((f) => /\.(mov|mp4|m4v|avi|mkv|webm)$/i.test(f))
        .sort()
    : [];
  const renamedFiles = allVideoFiles.filter((f) => /^[ab]\d+\./i.test(f));
  const unnamedFiles = allVideoFiles.filter((f) => !/^[ab]\d+\./i.test(f));

  const outputHTML = outputFiles.length > 0
    ? outputFiles.map((f) => {
        const icon = /\.(jpg|jpeg|png)$/i.test(f.name) ? '🖼️' : '⬇️';
        return `
        <a href="/download/${encodeURIComponent(f.name)}" class="file-card download">
          <div class="file-icon">${icon}</div>
          <div class="file-info">
            <div class="file-name">${f.name}</div>
            <div class="file-size">${formatSize(f.size)}</div>
          </div>
        </a>`;
      }).join('')
    : '<div class="empty">No output files yet</div>';

  let existingHTML = '';
  if (renamedFiles.length > 0) {
    existingHTML += `<div class="existing-files">✅ ${renamedFiles.join(', ')}</div>`;
  }
  if (unnamedFiles.length > 0) {
    existingHTML += `<div class="existing-files">📁 Uploaded: ${unnamedFiles.join(', ')}</div>`;
    existingHTML += `<button class="rename-btn" id="renameBtn" onclick="doRename()">Rename → a1, a2, a3...</button>`;
  }
  if (allVideoFiles.length === 0) {
    existingHTML = '<div class="existing-files">No source files yet</div>';
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no">
<title>Eva Transfer</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro', system-ui, sans-serif;
    background: #0a0a0a;
    color: #fff;
    min-height: 100vh;
    padding: 20px;
    padding-top: env(safe-area-inset-top, 20px);
    padding-bottom: env(safe-area-inset-bottom, 20px);
  }
  h1 { font-size: 28px; font-weight: 700; margin-bottom: 6px; }
  .subtitle { color: #888; font-size: 14px; margin-bottom: 24px; }
  .section { margin-bottom: 32px; }
  .section-title { font-size: 13px; font-weight: 600; color: #666; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 12px; }
  .upload-zone {
    border: 2px dashed #333;
    border-radius: 16px;
    padding: 40px 20px;
    text-align: center;
    transition: all 0.2s;
    cursor: pointer;
    position: relative;
  }
  .upload-zone.dragover { border-color: #4a9eff; background: rgba(74, 158, 255, 0.05); }
  .upload-zone.uploading { border-color: #666; pointer-events: none; opacity: 0.7; }
  .upload-icon { font-size: 48px; margin-bottom: 12px; }
  .upload-text { font-size: 17px; color: #ccc; }
  .upload-hint { font-size: 13px; color: #666; margin-top: 8px; }
  input[type=file] { display: none; }
  .progress-bar {
    width: 100%; height: 4px; background: #222; border-radius: 2px;
    margin-top: 16px; overflow: hidden; display: none;
  }
  .progress-bar.active { display: block; }
  .progress-fill { height: 100%; background: #4a9eff; border-radius: 2px; width: 0; transition: width 0.3s; }
  .upload-status { font-size: 14px; color: #4a9eff; margin-top: 12px; display: none; }
  .upload-status.active { display: block; }
  .file-card {
    display: flex; align-items: center; gap: 14px;
    background: #161616; border-radius: 12px; padding: 16px;
    margin-bottom: 8px; text-decoration: none; color: #fff;
    transition: background 0.15s;
  }
  .file-card:active { background: #222; }
  .file-icon { font-size: 28px; }
  .file-info { flex: 1; }
  .file-name { font-size: 16px; font-weight: 500; }
  .file-size { font-size: 13px; color: #888; margin-top: 2px; }
  .existing-files { font-size: 13px; color: #555; margin-top: 8px; }
  .rename-btn {
    display: block; width: 100%; margin-top: 12px; padding: 14px;
    background: #1a3a5c; color: #4a9eff; border: 1px solid #2a4a6c;
    border-radius: 12px; font-size: 16px; font-weight: 600; cursor: pointer;
    transition: background 0.15s;
  }
  .rename-btn:active { background: #2a4a6c; }
  .rename-btn:disabled { opacity: 0.5; pointer-events: none; }
  .empty { font-size: 14px; color: #444; padding: 20px; text-align: center; }
  .toast {
    position: fixed; bottom: 40px; left: 50%; transform: translateX(-50%);
    background: #2d2d2d; color: #fff; padding: 12px 24px; border-radius: 12px;
    font-size: 15px; font-weight: 500; opacity: 0; transition: opacity 0.3s;
    pointer-events: none; z-index: 100;
  }
  .toast.show { opacity: 1; }
</style>
</head>
<body>
  <h1>Eva Transfer</h1>
  <div class="subtitle">${path.basename(path.dirname(basePath))}</div>

  <div class="section">
    <div class="section-title">Upload Source Videos</div>
    <div class="upload-zone" id="uploadZone">
      <div class="upload-icon">📱</div>
      <div class="upload-text">Tap to select videos</div>
      <div class="upload-hint">Upload all scene videos, then tap Rename to sort & number them</div>
      <input type="file" id="fileInput" multiple accept="video/*">
      <div class="progress-bar" id="progressBar"><div class="progress-fill" id="progressFill"></div></div>
      <div class="upload-status" id="uploadStatus"></div>
    </div>
    ${existingHTML}
  </div>

  <div class="section">
    <div class="section-title">Download Output</div>
    ${outputHTML}
  </div>

  <div class="toast" id="toast"></div>

<script>
const zone = document.getElementById('uploadZone');
const input = document.getElementById('fileInput');
const bar = document.getElementById('progressBar');
const fill = document.getElementById('progressFill');
const status = document.getElementById('uploadStatus');

zone.addEventListener('click', () => { if (!zone.classList.contains('uploading')) input.click(); });
zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragover'); });
zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('dragover'); uploadFiles(e.dataTransfer.files); });
input.addEventListener('change', () => { if (input.files.length) uploadFiles(input.files); });

async function uploadFiles(files) {
  zone.classList.add('uploading');
  bar.classList.add('active');
  status.classList.add('active');
  const total = files.length;
  let done = 0;

  for (const file of files) {
    status.textContent = 'Uploading ' + (done + 1) + ' of ' + total + ': ' + file.name;
    fill.style.width = ((done / total) * 100) + '%';

    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/upload');
      xhr.setRequestHeader('X-Original-Name', encodeURIComponent(file.name));
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const fileProgress = e.loaded / e.total;
          fill.style.width = (((done + fileProgress) / total) * 100) + '%';
        }
      };
      xhr.onload = () => { done++; resolve(); };
      xhr.onerror = () => reject(new Error('Upload failed'));
      xhr.send(file);
    });
  }

  fill.style.width = '100%';
  status.textContent = 'Done! Uploaded ' + total + ' file(s)';
  showToast('✅ ' + total + ' file(s) uploaded');

  setTimeout(() => location.reload(), 1500);
}

async function doRename() {
  const btn = document.getElementById('renameBtn');
  btn.disabled = true;
  btn.textContent = 'Renaming...';
  try {
    const resp = await fetch('/rename', { method: 'POST' });
    const data = await resp.json();
    if (data.renamed) {
      showToast('✅ Files renamed');
      setTimeout(() => location.reload(), 1000);
    } else {
      showToast('ℹ️ Nothing to rename');
      btn.disabled = false;
      btn.textContent = 'Rename → a1, a2, a3...';
    }
  } catch (e) {
    showToast('❌ Rename failed');
    btn.disabled = false;
    btn.textContent = 'Rename → a1, a2, a3...';
  }
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 3000);
}
</script>
</body>
</html>`;
}

async function main() {
  const configPath = process.argv[2];
  if (!configPath) {
    Logger.error('Usage: pnpm run transfer <path/to/config.json>');
    process.exit(1);
  }

  const config = await loadConfig(configPath);
  const basePath = config.basePath;
  const videosDir = basePath;

  if (!fs.existsSync(videosDir)) {
    fs.mkdirSync(videosDir, { recursive: true });
  }

  const outputDir = path.join(basePath, 'output');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildHTML(basePath, videosDir));
      return;
    }

    if (req.method === 'GET' && req.url?.startsWith('/download/')) {
      const fileName = decodeURIComponent(req.url.slice('/download/'.length));
      const filePath = path.join(outputDir, fileName);

      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('File not found');
        return;
      }

      const stat = fs.statSync(filePath);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${fileName}"`,
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    if (req.method === 'POST' && req.url === '/upload') {
      const originalName = req.headers['x-original-name']
        ? decodeURIComponent(req.headers['x-original-name'] as string)
        : `video_${Date.now()}.mov`;
      const targetPath = path.join(videosDir, originalName);

      let size = 0;
      const writeStream = fs.createWriteStream(targetPath);

      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_FILE_SIZE) {
          writeStream.destroy();
          fs.unlinkSync(targetPath);
          res.writeHead(413);
          res.end('File too large');
          return;
        }
        writeStream.write(chunk);
      });

      req.on('end', () => {
        writeStream.end();
        Logger.success(`Received: ${originalName} (${formatSize(size)})`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: originalName, size }));
      });

      req.on('error', () => {
        writeStream.destroy();
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
        res.writeHead(500);
        res.end('Upload error');
      });

      return;
    }

    if (req.method === 'POST' && req.url === '/rename') {
      try {
        const renamed = await renameSourceFiles(videosDir);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ renamed }));
      } catch (err: any) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  const ip = getLocalIP();
  const port = await findFreePort(PREFERRED_PORT);
  const url = `http://${ip}:${port}`;

  server.listen(port, '0.0.0.0', () => {
    const project = path.basename(path.dirname(basePath));
    console.log('');
    Logger.success(`Eva Transfer Server running`);
    console.log('');
    console.log(`  URL:     ${url}`);
    console.log(`  Project: ${project}`);
    console.log('');
    console.log('  Scan QR or open URL on your iPhone.');
    console.log('  Press Ctrl+C to stop.');
    console.log('');
    generateQR(url);
  });
}

function generateQR(url: string): void {
  qrcode.generate(url, { small: true }, (code: string) => {
    console.log(code);
  });
}

main().catch((err) => {
  Logger.error(err.message);
  process.exit(1);
});
