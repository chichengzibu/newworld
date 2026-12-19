import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ElementPlusIcons from '@element-plus/icons-vue';
import { describe, expect, it } from 'vitest';
import { runtimeIcons } from '../../src/icons/runtimeIcons';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const srcDir = path.join(repoRoot, 'src');
const iconNames = new Set(Object.keys(ElementPlusIcons));

function walk(directory: string): string[] {
  // 【inc-423】locales 目录承载用户文案: 英文 message 值可能与 EP 图标名同词
  // (如 Open/Select), 文案非代码引用, 排除出图标扫描范围。
  if (directory === path.join(srcDir, 'locales')) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(filePath);
    return /\.(ts|vue)$/.test(entry.name) ? [filePath] : [];
  });
}

describe('runtime icon registry', () => {
  it('covers every Element Plus icon name referenced as a string in renderer source', () => {
    const referenced = new Set<string>();

    for (const filePath of walk(srcDir)) {
      const source = fs.readFileSync(filePath, 'utf8');
      for (const match of source.matchAll(/['"]([A-Z][A-Za-z0-9]+)['"]/g)) {
        if (iconNames.has(match[1])) referenced.add(match[1]);
      }
    }

    const missing = [...referenced].filter((name) => !(name in runtimeIcons)).sort();
    expect(missing).toEqual([]);
  });
});
