// 轻量 JSON Patch（RFC 6902 子集）实现：AI 场景修改结果在服务端应用前校验。
// 支持 add / remove / replace / test / copy / move；禁止原型链键，避免补丁污染对象原型。
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_OPERATIONS = 200;

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function parsePointer(pointer) {
  const text = String(pointer ?? '');
  if (text === '') return [];
  if (!text.startsWith('/')) throw new Error(`JSON Pointer 必须以 / 开头：${text}`);
  return text.slice(1).split('/').map((token) => {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`JSON Pointer 含禁止键：${key}`);
    return key;
  });
}

function getAt(doc, tokens) {
  let node = doc;
  for (const token of tokens) {
    if (node === null || typeof node !== 'object') throw new Error('路径不存在：' + tokens.join('/'));
    if (Array.isArray(node)) {
      const index = Number(token);
      if (!Number.isInteger(index) || index < 0 || index >= node.length) throw new Error('数组下标越界：' + token);
      node = node[index];
    } else {
      if (!Object.prototype.hasOwnProperty.call(node, token)) throw new Error('路径不存在：' + tokens.join('/'));
      node = node[token];
    }
  }
  return node;
}

function setAt(parent, token, value, { add = false } = {}) {
  if (Array.isArray(parent)) {
    if (token === '-') {
      if (!add) throw new Error('数组 - 只能用于 add');
      parent.push(value);
      return;
    }
    const index = Number(token);
    if (!Number.isInteger(index) || index < 0) throw new Error('非法数组下标：' + token);
    if (add) {
      if (index > parent.length) throw new Error('add 数组下标越界：' + token);
      parent.splice(index, 0, value);
    } else {
      if (index >= parent.length) throw new Error('replace 数组下标越界：' + token);
      parent[index] = value;
    }
    return;
  }
  if (parent === null || typeof parent !== 'object') throw new Error('目标父级不是对象');
  parent[token] = value;
}

function removeAt(parent, token) {
  if (Array.isArray(parent)) {
    const index = Number(token);
    if (!Number.isInteger(index) || index < 0 || index >= parent.length) throw new Error('remove 数组下标越界：' + token);
    return parent.splice(index, 1)[0];
  }
  if (!parent || typeof parent !== 'object' || !Object.prototype.hasOwnProperty.call(parent, token)) {
    throw new Error('remove 路径不存在：' + token);
  }
  const old = parent[token];
  delete parent[token];
  return old;
}

/**
 * 应用 JSON Patch 子集。返回新文档，不修改输入。
 * @param {object} document
 * @param {Array<{op:string,path:string,value?:any,from?:string}>} operations
 */
export function applyJsonPatch(document, operations) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('补丁目标必须是对象');
  if (!Array.isArray(operations)) throw new Error('patch 必须是数组');
  if (operations.length > MAX_OPERATIONS) throw new Error(`patch 操作过多（>${MAX_OPERATIONS}）`);
  let doc = clone(document);
  for (let i = 0; i < operations.length; i++) {
    const operation = operations[i];
    if (!operation || typeof operation !== 'object') throw new Error(`patch[${i}] 不是对象`);
    const op = String(operation.op || '');
    const tokens = parsePointer(operation.path);
    if (op === 'add' || op === 'replace') {
      if (!('value' in operation)) throw new Error(`patch[${i}] 缺少 value`);
      if (tokens.length === 0) {
        if (op === 'replace' || op === 'add') doc = clone(operation.value);
        continue;
      }
      const parent = getAt(doc, tokens.slice(0, -1));
      setAt(parent, tokens[tokens.length - 1], clone(operation.value), { add: op === 'add' });
    } else if (op === 'remove') {
      if (tokens.length === 0) throw new Error('不允许移除根对象');
      const parent = getAt(doc, tokens.slice(0, -1));
      removeAt(parent, tokens[tokens.length - 1]);
    } else if (op === 'test') {
      const actual = getAt(doc, tokens);
      if (JSON.stringify(actual) !== JSON.stringify(operation.value)) {
        throw new Error(`patch[${i}] test 失败：${operation.path}`);
      }
    } else if (op === 'copy' || op === 'move') {
      const fromTokens = parsePointer(operation.from);
      const value = clone(getAt(doc, fromTokens));
      if (tokens.length === 0) {
        doc = value;
      } else {
        setAt(getAt(doc, tokens.slice(0, -1)), tokens[tokens.length - 1], value, { add: true });
      }
      if (op === 'move') {
        if (fromTokens.length === 0) throw new Error('不允许 move 根对象');
        removeAt(getAt(doc, fromTokens.slice(0, -1)), fromTokens[fromTokens.length - 1]);
      }
    } else {
      throw new Error(`不支持的 patch 操作：${op}`);
    }
  }
  return doc;
}

export const JSON_PATCH_LIMITS = { MAX_OPERATIONS };
