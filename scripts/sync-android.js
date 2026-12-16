'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const androidDir = path.join(root, 'android');

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ' failed with exit code ' + result.status);
}

if (!fs.existsSync(androidDir)) {
  run('npx', ['cap', 'add', 'android']);
}
run(process.execPath, [path.join(root, 'scripts', 'install-native-plugins.js')]);
run('npx', ['cap', 'sync', 'android']);
console.log('AK POS Android project synchronized. Open android/ in Android Studio and build the APK.');
