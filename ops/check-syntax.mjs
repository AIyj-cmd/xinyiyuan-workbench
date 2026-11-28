import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const sourceDirectories = ['chrome-binding', 'lib', 'ops', 'public', 'skills'];

function* modulesIn(directory) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
      yield* modulesIn(file);
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      yield file;
    }
  }
}

const files = ['server.mjs', ...sourceDirectories.flatMap(directory => [...modulesIn(directory)])];
for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
}
console.log(`语法检查通过，共 ${files.length} 个模块。`);
