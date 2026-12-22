// Arrête la construction si un texte affiché ou un message du serveur n'a pas de traduction arabe.
import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'rolldown/parseAst';

const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const parse = (file) => parseAst(fs.readFileSync(file, 'utf8'), { lang: file.endsWith('x') ? 'tsx' : 'ts' });
const visit = (node, found) => {
  if (!node || typeof node.type !== 'string') return;
  found(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => visit(child, found));
    else if (value && typeof value === 'object') visit(value, found);
  }
};

const translated = new Set();
visit(parse('src/ar.ts'), (n) => { if (n.type === 'Property') translated.add(n.key.value); });

const keys = new Set();
const collect = (a) => {
  if (a?.type === 'Literal' && typeof a.value === 'string') keys.add(a.value);
  if (a?.type === 'ConditionalExpression') { collect(a.consequent); collect(a.alternate); }
};
for (const file of walk('src').filter((f) => /\.tsx?$/.test(f))) {
  visit(parse(file), (n) => { if (n.type === 'CallExpression' && n.callee.name === 't') collect(n.arguments[0]); });
}
// Le code du serveur n'est pas présent dans toutes les images de construction.
if (fs.existsSync('../server/src')) {
  for (const file of walk('../server/src')) {
    const code = fs.readFileSync(file, 'utf8');
    for (const m of code.matchAll(/(?:HttpError\(\d+,\s*|message:\s*)'([^']+)'/g)) keys.add(m[1]);
  }
}

const missing = [...keys].filter((key) => !translated.has(key));
if (missing.length) {
  console.error(`Traductions arabes manquantes :\n${missing.join('\n')}`);
  process.exit(1);
}
console.log(`Traductions complètes (${keys.size} textes).`);
