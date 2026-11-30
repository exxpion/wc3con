// Копирует иконки из connector/assets в два места:
//   build/        — для electron-builder (иконка .exe)
//   dist/assets/  — для окон приложения во время работы (попадает в app.asar)
const path = require('path');
const fs = require('fs');

const srcDir = path.join(__dirname, 'assets');
const targets = [
  path.join(__dirname, 'build'),
  path.join(__dirname, 'dist', 'assets'),
];
const files = ['icon.ico', 'icon.png'];

try {
  for (const f of files) {
    const from = path.join(srcDir, f);
    if (!fs.existsSync(from)) throw new Error(`нет файла ${from}`);
  }
  for (const dir of targets) {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) fs.copyFileSync(path.join(srcDir, f), path.join(dir, f));
    console.log(`✓ Иконки скопированы в ${path.relative(__dirname, dir)}`);
  }
} catch (err) {
  console.error('✗ Ошибка копирования иконок:', err.message);
  process.exit(1);
}
