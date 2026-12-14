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

// Prefer Google's Maven Central mirror before Maven Central to avoid transient 429 rate limits in CI.
const mirror = "maven { url 'https://maven-central.storage-download.googleapis.com/maven2' }";
for (const gradleFile of [
  path.join(root, 'android', 'settings.gradle'),
  path.join(root, 'android', 'build.gradle'),
  path.join(root, 'android', 'app', 'build.gradle')
]) {
  if (!fs.existsSync(gradleFile)) continue;
  let source = fs.readFileSync(gradleFile, 'utf8');
  if (!source.includes('maven-central.storage-download.googleapis.com')) {
    source = source.replace(/mavenCentral\\(\\)/g, mirror + '\\n            mavenCentral()');
    fs.writeFileSync(gradleFile, source, 'utf8');
  }
}
console.log('AK native printer plugin registered, Bluetooth permissions installed and Maven Central mirror configured.');
