// 构建前场景校验：scene.schema.json v1.3 × public/scenes/*.scene.json
// v1.3 向后兼容 v1 / v1.1 / v1.2 场景（version enum: 1, 1.1, 1.2, 1.3）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schemaPath = path.join(ROOT, 'public', 'schemas', 'scene.schema.json');
const scenesDir = path.join(ROOT, 'public', 'scenes');

const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

let failed = 0;
const files = fs.readdirSync(scenesDir).filter((f) => f.endsWith('.scene.json'));
if (!files.length) {
  console.error('[validate] public/scenes 下没有 .scene.json');
  process.exit(1);
}

for (const file of files) {
  const scenePath = path.join(scenesDir, file);
  const data = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
  if (validate(data)) {
    console.log(`[validate] OK  ${file}  (id=${data.id}, nodes=${data.nodes.length})`);
  } else {
    failed++;
    console.error(`[validate] FAIL ${file}`);
    for (const e of validate.errors || []) {
      console.error(`  ${e.instancePath || '/'} ${e.message}`);
    }
  }
}

process.exit(failed ? 1 : 0);
