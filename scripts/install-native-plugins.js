'use strict';
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const javaTarget = path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'ak', 'hardware', 'sales');
const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

if (!fs.existsSync(manifestPath)) {
  throw new Error('Android platform is not initialized. Run npx cap add android first.');
}
fs.mkdirSync(javaTarget, { recursive: true });
for (const file of ['AkPrinterPlugin.java', 'MainActivity.java']) {
  const source = path.join(root, 'native', 'android', file);
  if (!fs.existsSync(source)) throw new Error('Native plugin source missing: ' + source);
  fs.copyFileSync(source, path.join(javaTarget, file));
}

let manifest = fs.readFileSync(manifestPath, 'utf8');
const permissions = [
  '<uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />',
  '<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />',
  '<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />'
];
for (const permission of permissions) {
  const name = permission.match(/android:name="([^"]+)"/)[1];
  if (!manifest.includes(name)) {
    manifest = manifest.replace(/<application\b/, '    ' + permission + '\n    <application');
  }
}
fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('AK native printer plugin registered and Bluetooth permissions installed.');
