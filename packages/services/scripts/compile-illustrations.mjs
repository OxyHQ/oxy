import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const artRoot = resolve(here, '../src/ui/illustrations');
const destination = process.argv[2] ? resolve(process.argv[2]) : artRoot;
const themeDeclaration =
  /^(fill|stroke|stop-color):color-mix\(in srgb,var\(--(surface|vivid|secondary),(#[0-9a-f]{3}(?:[0-9a-f]{3})?)\) ([0-9]{1,3})%,\3\)$/i;

for (const entry of readdirSync(destination, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.svg')) continue;
  const path = join(entry.parentPath, entry.name);
  // Keep the editable SVG intact. The bundle entry encodes themed colors in a
  // form the renderer can resolve before handing the XML to react-native-svg.
  const svg = readFileSync(path, 'utf8')
    .replace(/ style="([^"]*)"/g, (original, style) => {
      const declarations = style
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean);
      if (!declarations.some((declaration) => declaration.includes('color-mix('))) return original;
      const themed = [];
      const other = [];
      for (const declaration of declarations) {
        const match = themeDeclaration.exec(declaration);
        if (match) {
          const [, attribute, role, base, strength] = match;
          themed.push(`${attribute}:${role}:${strength}:${base}`);
        } else if (declaration.includes('color-mix(')) {
          throw new Error(`Unsupported Bloom paint in ${path}: ${declaration}`);
        } else {
          other.push(declaration);
        }
      }
      const retainedStyle = other.length ? ` style="${other.join(';')}"` : '';
      return `${retainedStyle} data-bloom-paints="${themed.join(';')}"`;
    })
    .replace(/>\s+</g, '><')
    .trim();
  if (!svg.includes('data-bloom-role=') && !svg.includes('data-bloom-paints=')) {
    throw new Error(`Missing Bloom paint roles in ${path}`);
  }
  writeFileSync(`${path}.json`, `${JSON.stringify(svg)}\n`);
}

if (destination !== artRoot) {
  const renderer = readFileSync(join(artRoot, 'ThemedIllustration.tsx'), 'utf8');
  writeFileSync(
    join(destination, 'ThemedIllustration.tsx'),
    `// Generated from Oxy Services by compile-illustrations.mjs.\n${renderer}`,
  );
}
