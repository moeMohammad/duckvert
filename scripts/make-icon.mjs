// Renders resources/build/icon.svg to the 1024 px PNG electron-builder turns into each
// platform's icon (.ico, .icns, Linux hicolor sizes). Run after editing the SVG.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const dir = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'resources', 'build');
await sharp(join(dir, 'icon.svg'), { density: 300 })
  .resize(1024, 1024)
  .png({ compressionLevel: 9 })
  .toFile(join(dir, 'icon.png'));
console.log('icon: resources/build/icon.png');
