#!/usr/bin/env node
// Build a self-contained static demo site (with in-browser virtual backend) for GitHub Pages.
import { mkdirSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(root, 'dist-pages');
const pub = join(root, 'public');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'icons'), { recursive: true });

const staticFiles = [
  'style.css', 'pwa.css', 'history.css', 'management.css',
  'i18n.js', 'live-time.js', 'views.js', 'jobs.js', 'app.js',
  'system.js', 'slurm.js', 'custom.js', 'quotas.js', 'overview.js', 'history.js', 'management.js',
  'icons/icon.svg', 'icons/app-192.png', 'icons/app-512.png', 'icons/apple-touch-icon.png',
];

for (const file of staticFiles) {
  cpSync(join(pub, file), join(out, file));
}
cpSync(join(root, 'demo/pages-mock.js'), join(out, 'pages-mock.js'));

function rewriteHtml(raw, banner, bannerAnchor) {
  return raw
    .replace('<link rel="manifest" href="/manifest.webmanifest">', '')
    .replace('<script src="/pwa.js" defer></script>', '')
    .replace('<script src="/i18n.js" defer></script>', '<script src="./pages-mock.js"></script><script src="./i18n.js" defer></script>')
    .replaceAll('href="/', 'href="./')
    .replaceAll('src="/', 'src="./')
    .replace('href="./devices"', 'href="./devices.html"')
    .replace(bannerAnchor, `${bannerAnchor}${banner}`);
}

const indexBanner = '<p class="notice" role="status">LIVE DEMO · SYNTHETIC DATA / 在线演示（纯前端虚拟后端，无真实主机连接）</p>';
const devicesBanner = '<p class="notice" role="status">LIVE DEMO · SYNTHETIC DATA / 在线演示（所有增删改仅保存在当前页面内存中）</p>';

writeFileSync(
  join(out, 'index.html'),
  rewriteHtml(readFileSync(join(pub, 'index.html'), 'utf8'), indexBanner, '<div class="workspace">')
);
writeFileSync(
  join(out, 'devices.html'),
  rewriteHtml(readFileSync(join(pub, 'devices.html'), 'utf8'), devicesBanner, '<main class="management-main">')
);
writeFileSync(join(out, '.nojekyll'), '');

console.log(`Built static GitHub Pages demo -> ${out}`);
