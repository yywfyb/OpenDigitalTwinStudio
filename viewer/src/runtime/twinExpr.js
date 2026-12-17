// 安全表达式求值器（P3-M1 孪生体业务属性 / 事件条件 / v1.9 编排条件）
// 设计目标：无副作用、可静态校验（Studio 保存前）且与 Runtime 共用同一实现。
// 支持：数字/字符串/布尔/null 字面量、变量、算术、比较、逻辑、三元表达式、
// 白名单函数调用；v1.9 起支持安全的属性/索引访问（仅自有属性、拒绝原型链与函数）。
// 不支持赋值、循环、eval / new Function，也不接触全局对象。
export const TWIN_EXPR_LIMITS = {
  MAX_LENGTH: 2000,
  MAX_DEPTH: 64,
  MAX_ARGS: 8,
};

export class TwinExprError extends Error {
  constructor(message, position = -1) {
    super(message);
    this.name = 'TwinExprError';
    this.position = position;
  }
}

function clampInt(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

// 白名单函数：全部为纯函数，参数按值传递（无对象可访问原型）
const FUNCS = {
  abs: { min: 1, max: 1, fn: (a) => Math.abs(Number(a[0])) },
  round: {
    min: 1,
    max: 2,
    fn: (a) => {
      const m = 10 ** clampInt(a[1], 0, 6);
      return Math.round(Number(a[0]) * m) / m;
    },
  },
  floor: { min: 1, max: 1, fn: (a) => Math.floor(Number(a[0])) },
  ceil: { min: 1, max: 1, fn: (a) => Math.ceil(Number(a[0])) },
  sqrt: { min: 1, max: 1, fn: (a) => Math.sqrt(Number(a[0])) },
  pow: { min: 2, max: 2, fn: (a) => Number(a[0]) ** Number(a[1]) },
  min: { min: 1, max: TWIN_EXPR_LIMITS.MAX_ARGS, fn: (a) => Math.min(...a.map(Number)) },
  max: { min: 1, max: TWIN_EXPR_LIMITS.MAX_ARGS, fn: (a) => Math.max(...a.map(Number)) },
  clamp: { min: 3, max: 3, fn: (a) => Math.min(Math.max(Number(a[0]), Number(a[1])), Number(a[2])) },
  fixed: { min: 1, max: 2, fn: (a) => Number(a[0]).toFixed(clampInt(a[1] ?? 1, 0, 6)) },
  str: { min: 1, max: 1, fn: (a) => (a[0] === null || a[0] === undefined ? '' : String(a[0])) },
  num: { min: 1, max: 1, fn: (a) => Number(a[0]) },
  len: {
    min: 1,
    max: 1,
    fn: (a) => (typeof a[0] === 'string' ? a[0].length : Array.isArray(a[0]) ? a[0].length : String(a[0] ?? '').length),
  },
  if: { min: 3, max: 3, fn: (a) => (a[0] ? a[1] : a[2]) },
  contains: { min: 2, max: 2, fn: (a) => String(a[0] ?? '').includes(String(a[1] ?? '')) },
};

export const TWIN_EXPR_FUNCTIONS = Object.keys(FUNCS);
export const TWIN_EXPR_CONSTANTS = { PI: Math.PI, E: Math.E };

const PUNCT3 = new Set(['===', '!==']);
const PUNCT2 = new Set(['==', '!=', '<=', '>=', '&&', '||', '??', '?.']);
const PUNCT1 = new Set(['+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '(', ')', ',', '.', '[', ']']);

// 属性访问安全约束：仅允许自有属性，拒绝原型链/函数逃逸
const MEMBER_DENY = new Set(['__proto__', 'constructor', 'prototype']);
function safeMember(obj, key) {
  if (obj === null || obj === undefined) return undefined;
  if (typeof obj !== 'object') throw new TwinExprError(`无法读取 ${typeof obj} 的属性「${key}」`);
  const name = String(key);
  if (MEMBER_DENY.has(name)) throw new TwinExprError(`禁止访问属性「${name}」`);
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null && proto !== Array.prototype) {
    throw new TwinExprError('仅支持普通对象/数组的属性访问');
  }
  if (!Object.prototype.hasOwnProperty.call(obj, name)) return undefined;
  const val = obj[name];
  if (typeof val === 'function') throw new TwinExprError(`属性「${name}」不可读取`);
  return val;
}
const PRECEDENCE = {
  '??': 1,
  '||': 2,
  '&&': 3,
  '==': 4, '!=': 4, '===': 4, '!==': 4,
  '<': 5, '<=': 5, '>': 5, '>=': 5,
  '+': 6, '-': 6,
  '*': 7, '/': 7, '%': 7,
};

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch >= '0' && ch <= '9') {
      let j = i;
      while (j < src.length && src[j] >= '0' && src[j] <= '9') j++;
      if (src[j] === '.') {
        j++;
        while (j < src.length && src[j] >= '0' && src[j] <= '9') j++;
      }
      tokens.push({ type: 'number', value: Number(src.slice(i, j)), pos: i });
      i = j;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let out = '';
      let closed = false;
      while (j < src.length) {
        const c = src[j];
        if (c === '\\') {
          const n = src[j + 1];
          out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n !== undefined ? n : '';
          j += 2;
          continue;
        }
        if (c === quote) { closed = true; j++; break; }
        out += c;
        j++;
      }
      if (!closed) throw new TwinExprError('字符串缺少结尾引号', i);
      tokens.push({ type: 'string', value: out, pos: i });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      tokens.push({ type: 'ident', value: src.slice(i, j), pos: i });
      i = j;
      continue;
    }
    const three = src.slice(i, i + 3);
    if (PUNCT3.has(three)) {
      tokens.push({ type: 'punct', value: three, pos: i });
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (PUNCT2.has(two)) {
      tokens.push({ type: 'punct', value: two, pos: i });
      i += 2;
      continue;
    }
    if (PUNCT1.has(ch)) {
      tokens.push({ type: 'punct', value: ch, pos: i });
      i++;
      continue;
    }
    throw new TwinExprError(`无法识别的字符「${ch}」`, i);
  }
  return tokens;
}

export function parseExpression(source) {
  const src = String(source ?? '').trim();
  if (!src) throw new TwinExprError('表达式为空', 0);
  if (src.length > TWIN_EXPR_LIMITS.MAX_LENGTH) {
    throw new TwinExprError(`表达式过长（上限 ${TWIN_EXPR_LIMITS.MAX_LENGTH} 字符）`, 0);
  }
  const tokens = tokenize(src);
  let pos = 0;
  let depth = 0;

  const peek = () => tokens[pos] || null;
  const next = () => tokens[pos++] || null;
  function expect(value) {
    const t = next();
    if (!t || t.type !== 'punct' || t.value !== value) {
      throw new TwinExprError(`缺少「${value}」`, t ? t.pos : src.length);
    }
  }
  function enter() {
    depth++;
    if (depth > TWIN_EXPR_LIMITS.MAX_DEPTH) throw new TwinExprError('表达式嵌套过深', pos);
  }

  function parsePrimary() {
    const t = next();
    if (!t) throw new TwinExprError('表达式意外结束', src.length);
    if (t.type === 'number' || t.type === 'string') return t;
    if (t.type === 'ident') {
      if (t.value === 'true') return { type: 'boolean', value: true, pos: t.pos };
      if (t.value === 'false') return { type: 'boolean', value: false, pos: t.pos };
      if (t.value === 'null') return { type: 'null', value: null, pos: t.pos };
      const p = peek();
      if (p && p.type === 'punct' && p.value === '(') {
        if (!FUNCS[t.value]) throw new TwinExprError(`未知函数「${t.value}」（仅支持白名单函数）`, t.pos);
        next();
        const args = [];
        if (peek() && peek().type === 'punct' && peek().value === ')') {
          next();
        } else {
          while (true) {
            enter();
            args.push(parseTernary());
            depth--;
            const sep = next();
            if (sep && sep.type === 'punct' && sep.value === ',') continue;
            if (sep && sep.type === 'punct' && sep.value === ')') break;
            throw new TwinExprError('函数参数缺少「,」或「)」', sep ? sep.pos : src.length);
          }
        }
        if (args.length > TWIN_EXPR_LIMITS.MAX_ARGS) {
          throw new TwinExprError(`函数参数过多（上限 ${TWIN_EXPR_LIMITS.MAX_ARGS}）`, t.pos);
        }
        const def = FUNCS[t.value];
        if (args.length < def.min || args.length > def.max) {
          throw new TwinExprError(`函数 ${t.value} 参数个数不匹配（期望 ${def.min}~${def.max} 个）`, t.pos);
        }
        return { type: 'call', name: t.value, args, pos: t.pos };
      }
      return { type: 'ident', name: t.value, pos: t.pos };
    }
    if (t.type === 'punct' && t.value === '(') {
      enter();
      const expr = parseTernary();
      depth--;
      expect(')');
      return expr;
    }
    throw new TwinExprError(`意外的符号「${t.value}」`, t.pos);
  }

  function parsePostfix() {
    let node = parsePrimary();
    while (true) {
      const t = peek();
      if (!t || t.type !== 'punct') break;
      if (t.value === '.' || t.value === '?.') {
        next();
        const name = next();
        if (!name || name.type !== 'ident') {
          throw new TwinExprError('「.」后需要属性名', name ? name.pos : src.length);
        }
        node = {
          type: 'member',
          object: node,
          property: { type: 'string', value: name.value, pos: name.pos },
          computed: false,
          pos: t.pos,
        };
        continue;
      }
      if (t.value === '[') {
        next();
        enter();
        const key = parseTernary();
        depth--;
        expect(']');
        node = { type: 'member', object: node, property: key, computed: true, pos: t.pos };
        continue;
      }
      break;
    }
    return node;
  }

  function parseUnary() {
    const t = peek();
    if (t && t.type === 'punct' && (t.value === '!' || t.value === '-' || t.value === '+')) {
      next();
      enter();
      const arg = parseUnary();
      depth--;
      return { type: 'unary', op: t.value, arg, pos: t.pos };
    }
    return parsePostfix();
  }

  function parseBinary(minPrec) {
    let left = parseUnary();
    while (true) {
      const t = peek();
      if (!t || t.type !== 'punct' || !(t.value in PRECEDENCE)) break;
      const prec = PRECEDENCE[t.value];
      if (prec < minPrec) break;
      next();
      enter();
      const right = parseBinary(prec + 1);
      depth--;
      left = { type: 'binary', op: t.value, left, right, pos: t.pos };
    }
    return left;
  }

  function parseTernary() {
    const test = parseBinary(0);
    const t = peek();
    if (t && t.type === 'punct' && t.value === '?') {
      next();
      enter();
      const cons = parseTernary();
      depth--;
      expect(':');
      enter();
      const alt = parseTernary();
      depth--;
      return { type: 'cond', test, cons, alt, pos: t.pos };
    }
    return test;
  }

  const ast = parseTernary();
  if (pos < tokens.length) {
    const t = tokens[pos];
    throw new TwinExprError(`多余的内容「${t.value}」`, t.pos);
  }
  return ast;
}

function evalNode(node, scope) {
  switch (node.type) {
    case 'number':
    case 'string':
      return node.value;
    case 'boolean':
      return node.value;
    case 'null':
      return null;
    case 'ident': {
      if (Object.prototype.hasOwnProperty.call(scope, node.name)) return scope[node.name];
      if (Object.prototype.hasOwnProperty.call(TWIN_EXPR_CONSTANTS, node.name)) return TWIN_EXPR_CONSTANTS[node.name];
      throw new TwinExprError(`未知变量「${node.name}」`, node.pos);
    }
    case 'unary': {
      const v = evalNode(node.arg, scope);
      if (node.op === '!') return !v;
      if (node.op === '-') return -Number(v);
      return Number(v);
    }
    case 'binary': {
      if (node.op === '&&') {
        const l = evalNode(node.left, scope);
        return l ? evalNode(node.right, scope) : l;
      }
      if (node.op === '||') {
        const l = evalNode(node.left, scope);
        return l ? l : evalNode(node.right, scope);
      }
      if (node.op === '??') {
        const l = evalNode(node.left, scope);
        return l === null || l === undefined ? evalNode(node.right, scope) : l;
      }
      const a = evalNode(node.left, scope);
      const b = evalNode(node.right, scope);
      switch (node.op) {
        case '+': return typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : Number(a) + Number(b);
        case '-': return Number(a) - Number(b);
        case '*': return Number(a) * Number(b);
        case '/': return Number(a) / Number(b);
        case '%': return Number(a) % Number(b);
        // eslint-disable-next-line eqeqeq
        case '==': return a == b;
        // eslint-disable-next-line eqeqeq
        case '!=': return a != b;
        case '===': return a === b;
        case '!==': return a !== b;
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        case '>=': return a >= b;
        default: throw new TwinExprError(`不支持的运算符「${node.op}」`, node.pos);
      }
    }
    case 'cond':
      return evalNode(node.test, scope) ? evalNode(node.cons, scope) : evalNode(node.alt, scope);
    case 'member': {
      const obj = evalNode(node.object, scope);
      const key = evalNode(node.property, scope);
      return safeMember(obj, key);
    }
    case 'call': {
      const def = FUNCS[node.name];
      if (!def) throw new TwinExprError(`未知函数「${node.name}」`, node.pos);
      const args = node.args.map((a) => evalNode(a, scope));
      if (args.length < def.min || args.length > def.max) {
        throw new TwinExprError(`函数 ${node.name} 参数个数不匹配`, node.pos);
      }
      return def.fn(args);
    }
    default:
      throw new TwinExprError('表达式节点无效', node.pos);
  }
}

// 收集静态属性访问中的禁止属性（Studio 保存前校验用）
function collectUnsafeMembers(node, out) {
  if (!node) return;
  switch (node.type) {
    case 'member':
      if (!node.computed && node.property && MEMBER_DENY.has(node.property.value)) {
        out.add(node.property.value);
      }
      collectUnsafeMembers(node.object, out);
      if (node.computed) collectUnsafeMembers(node.property, out);
      break;
    case 'unary':
      collectUnsafeMembers(node.arg, out);
      break;
    case 'binary':
      collectUnsafeMembers(node.left, out);
      collectUnsafeMembers(node.right, out);
      break;
    case 'cond':
      collectUnsafeMembers(node.test, out);
      collectUnsafeMembers(node.cons, out);
      collectUnsafeMembers(node.alt, out);
      break;
    case 'call':
      for (const a of node.args) collectUnsafeMembers(a, out);
      break;
    default:
      break;
  }
}

export function exprUnsafeMembers(sourceOrAst) {
  const ast = typeof sourceOrAst === 'string' ? parseExpression(sourceOrAst) : sourceOrAst;
  const set = new Set();
  collectUnsafeMembers(ast, set);
  return [...set];
}

function collectIdentifiers(node, out) {
  if (!node) return;
  switch (node.type) {
    case 'ident':
      if (!Object.prototype.hasOwnProperty.call(TWIN_EXPR_CONSTANTS, node.name)) out.add(node.name);
      break;
    case 'unary':
      collectIdentifiers(node.arg, out);
      break;
    case 'binary':
      collectIdentifiers(node.left, out);
      collectIdentifiers(node.right, out);
      break;
    case 'cond':
      collectIdentifiers(node.test, out);
      collectIdentifiers(node.cons, out);
      collectIdentifiers(node.alt, out);
      break;
    case 'member':
      collectIdentifiers(node.object, out);
      if (node.computed) collectIdentifiers(node.property, out);
      break;
    case 'call':
      for (const a of node.args) collectIdentifiers(a, out);
      break;
    default:
      break;
  }
}

// 返回表达式引用的变量名（不含白名单函数/常量），用于依赖校验与求值顺序
export function exprIdentifiers(sourceOrAst) {
  const ast = typeof sourceOrAst === 'string' ? parseExpression(sourceOrAst) : sourceOrAst;
  const set = new Set();
  collectIdentifiers(ast, set);
  return [...set].sort();
}

export function compileExpression(source) {
  const ast = parseExpression(source);
  return (scope = {}) => evalNode(ast, scope);
}

export function evaluateExpression(source, scope = {}) {
  return compileExpression(source)(scope);
}

export function tryParseExpression(source) {
  try {
    return { ok: true, ast: parseExpression(source) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function tryEvaluateExpression(source, scope = {}) {
  try {
    return { ok: true, value: evaluateExpression(source, scope) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
