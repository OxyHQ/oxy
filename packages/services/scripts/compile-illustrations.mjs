import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const artRoot = resolve(here, '../src/ui/illustrations');
const destination = process.argv[2] ? resolve(process.argv[2]) : artRoot;

for (const entry of readdirSync(destination, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.svg')) continue;
  const path = join(entry.parentPath, entry.name);
  // Keep the editable SVG intact. The bundle entry retains only the paint roles
  // consumed by react-native-svg, whose native parser cannot resolve CSS variables.
  const svg = readFileSync(path, 'utf8')
    .replace(/ style="fill:color-mix\([^"]*\)"/g, '')
    .replace(/>\s+</g, '><')
    .trim();
  if (!svg.includes('data-bloom-role=')) throw new Error(`Missing Bloom paint roles in ${path}`);
  writeFileSync(`${path}.json`, `${JSON.stringify(svg)}\n`);
}

if (destination !== artRoot) {
  const renderer = readFileSync(join(artRoot, 'ThemedIllustration.tsx'), 'utf8');
  writeFileSync(
    join(destination, 'ThemedIllustration.tsx'),
    `// Generated from Oxy Services by compile-illustrations.mjs.\n${renderer}`,
  );
}
