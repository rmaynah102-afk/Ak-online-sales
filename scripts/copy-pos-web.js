'use strict';
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const pos = path.join(root, 'v2');
const www = path.join(root, 'www');
const vendor = path.join(www, 'vendor');

function copyRequired(source, target) {
  if (!fs.existsSync(source)) throw new Error('Required AK POS source file missing: ' + source);
  fs.copyFileSync(source, target);
}

async function main() {
  fs.mkdirSync(www, { recursive: true });
  fs.mkdirSync(vendor, { recursive: true });

  let html = fs.readFileSync(path.join(pos, 'index.html'), 'utf8');
  if (!html.includes('../firebase-config.js')) {
    throw new Error('Expected v2 Firebase config path was not found; refusing to create a broken APK web bundle.');
  }
  html = html.replace('../firebase-config.js', './firebase-config.js');
  fs.writeFileSync(path.join(www, 'index.html'), html, 'utf8');
  fs.writeFileSync(path.join(www, 'app.html'), html, 'utf8');

  let receiptHtml = fs.readFileSync(path.join(pos, 'receipt.html'), 'utf8');
  if (!receiptHtml.includes('../firebase-config.js')) {
    throw new Error('Expected online receipt Firebase config path was not found.');
  }
  receiptHtml = receiptHtml.replace('../firebase-config.js', './firebase-config.js');
  fs.writeFileSync(path.join(www, 'receipt.html'), receiptHtml, 'utf8');

  copyRequired(path.join(root, 'firebase-config.js'), path.join(www, 'firebase-config.js'));
  copyRequired(path.join(pos, 'manifest.webmanifest'), path.join(www, 'manifest.webmanifest'));
  copyRequired(path.join(pos, 'icon.svg'), path.join(www, 'icon.svg'));
  copyRequired(path.join(pos, 'sw.js'), path.join(www, 'sw.js'));

  const xlsxSource = path.join(root, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js');
  copyRequired(xlsxSource, path.join(vendor, 'xlsx.full.min.js'));

  const firebaseEntry = [
    'import firebase from "firebase/compat/app";',
    'import "firebase/compat/auth";',
    'import "firebase/compat/firestore";',
    'window.firebase = firebase;'
  ].join('\n');
  await esbuild.build({
    stdin: {
      contents: firebaseEntry,
      resolveDir: root,
      sourcefile: 'ak-firebase-compat-entry.js',
      loader: 'js'
    },
    bundle: true,
    format: 'iife',
    target: ['es2019'],
    outfile: path.join(vendor, 'firebase-compat.js')
  });

  // Keep the public marketplace source separate from the POS APK entry point.
  if (fs.existsSync(path.join(root, 'app.html'))) {
    fs.copyFileSync(path.join(root, 'app.html'), path.join(www, 'market.html'));
  }
  console.log('AK POS v2 copied to www/index.html with local Firebase, Excel and barcode libraries.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
