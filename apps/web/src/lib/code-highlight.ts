export type SyntaxTokenKind = 'plain' | 'kw' | 'str' | 'num' | 'cm' | 'fn' | 'type' | 'prop';

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

export type CodeLanguage =
  | 'js'
  | 'py'
  | 'sh'
  | 'json'
  | 'css'
  | 'markup'
  | 'yaml'
  | 'rust'
  | 'go'
  | 'c'
  | 'sql'
  | 'plain';

export function detectCodeLanguage(filePath: string): CodeLanguage {
  const name = filePath.split('/').pop()?.toLowerCase() ?? '';
  if (
    name === 'dockerfile' ||
    name === 'makefile' ||
    name.endsWith('.sh') ||
    name.endsWith('.bash') ||
    name.endsWith('.zsh') ||
    name.endsWith('.env') ||
    name.startsWith('.env.')
  ) {
    return 'sh';
  }
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'js';
    case 'py':
    case 'pyi':
      return 'py';
    case 'json':
    case 'jsonc':
    case 'webmanifest':
      return 'json';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
    case 'vue':
      return 'markup';
    case 'yml':
    case 'yaml':
    case 'toml':
    case 'ini':
    case 'conf':
      return 'yaml';
    case 'rs':
      return 'rust';
    case 'go':
      return 'go';
    case 'c':
    case 'h':
    case 'cc':
    case 'cpp':
    case 'hpp':
    case 'cu':
    case 'java':
    case 'kt':
    case 'swift':
      return 'c';
    case 'sql':
      return 'sql';
    default:
      return 'plain';
  }
}

const KEYWORDS: Record<CodeLanguage, Set<string>> = {
  js: new Set([
    'import',
    'export',
    'from',
    'default',
    'as',
    'type',
    'interface',
    'enum',
    'const',
    'let',
    'var',
    'function',
    'return',
    'async',
    'await',
    'class',
    'extends',
    'implements',
    'new',
    'this',
    'super',
    'if',
    'else',
    'for',
    'of',
    'in',
    'while',
    'do',
    'switch',
    'case',
    'break',
    'continue',
    'try',
    'catch',
    'finally',
    'throw',
    'typeof',
    'instanceof',
    'keyof',
    'readonly',
    'private',
    'public',
    'protected',
    'void',
    'true',
    'false',
    'null',
    'undefined',
  ]),
  py: new Set([
    'import',
    'from',
    'as',
    'def',
    'class',
    'return',
    'yield',
    'async',
    'await',
    'if',
    'elif',
    'else',
    'for',
    'in',
    'while',
    'break',
    'continue',
    'pass',
    'try',
    'except',
    'finally',
    'raise',
    'with',
    'lambda',
    'and',
    'or',
    'not',
    'is',
    'global',
    'nonlocal',
    'assert',
    'del',
    'True',
    'False',
    'None',
    'self',
  ]),
  sh: new Set([
    'if',
    'then',
    'else',
    'elif',
    'fi',
    'for',
    'do',
    'done',
    'while',
    'until',
    'case',
    'esac',
    'in',
    'function',
    'return',
    'export',
    'local',
    'readonly',
    'set',
    'unset',
    'shift',
    'exit',
    'echo',
    'printf',
    'cd',
    'pwd',
    'true',
    'false',
  ]),
  json: new Set(['true', 'false', 'null']),
  css: new Set(['@import', '@media', '@layer', '@keyframes', '@supports', 'from', 'to', 'important']),
  markup: new Set(),
  yaml: new Set(['true', 'false', 'null', 'yes', 'no']),
  rust: new Set([
    'use',
    'mod',
    'pub',
    'fn',
    'let',
    'mut',
    'const',
    'static',
    'struct',
    'enum',
    'trait',
    'impl',
    'for',
    'in',
    'while',
    'loop',
    'if',
    'else',
    'match',
    'return',
    'break',
    'continue',
    'async',
    'await',
    'move',
    'ref',
    'where',
    'type',
    'as',
    'self',
    'Self',
    'crate',
    'super',
    'true',
    'false',
    'Some',
    'None',
    'Ok',
    'Err',
  ]),
  go: new Set([
    'package',
    'import',
    'func',
    'var',
    'const',
    'type',
    'struct',
    'interface',
    'map',
    'chan',
    'if',
    'else',
    'for',
    'range',
    'switch',
    'case',
    'default',
    'break',
    'continue',
    'return',
    'go',
    'defer',
    'select',
    'true',
    'false',
    'nil',
  ]),
  c: new Set([
    'include',
    'define',
    'if',
    'else',
    'for',
    'while',
    'do',
    'switch',
    'case',
    'default',
    'break',
    'continue',
    'return',
    'struct',
    'enum',
    'union',
    'typedef',
    'const',
    'static',
    'extern',
    'inline',
    'void',
    'int',
    'long',
    'short',
    'char',
    'float',
    'double',
    'bool',
    'auto',
    'class',
    'public',
    'private',
    'protected',
    'namespace',
    'using',
    'template',
    'typename',
    'new',
    'delete',
    'nullptr',
    'true',
    'false',
  ]),
  sql: new Set([
    'SELECT',
    'FROM',
    'WHERE',
    'JOIN',
    'LEFT',
    'RIGHT',
    'INNER',
    'ON',
    'AS',
    'GROUP',
    'BY',
    'ORDER',
    'LIMIT',
    'INSERT',
    'INTO',
    'VALUES',
    'UPDATE',
    'SET',
    'DELETE',
    'CREATE',
    'TABLE',
    'INDEX',
    'DROP',
    'ALTER',
    'AND',
    'OR',
    'NOT',
    'NULL',
    'IS',
    'IN',
    'EXISTS',
    'DISTINCT',
    'ASC',
    'DESC',
  ]),
  plain: new Set(),
};

function pushToken(tokens: SyntaxToken[], kind: SyntaxTokenKind, text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    tokens.push({ kind, text });
  }
}

function usesHashComment(lang: CodeLanguage): boolean {
  return lang === 'py' || lang === 'sh' || lang === 'yaml';
}

function usesSlashComment(lang: CodeLanguage): boolean {
  return (
    lang === 'js' || lang === 'css' || lang === 'rust' || lang === 'go' || lang === 'c' || lang === 'json'
  );
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_@$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$-]/.test(ch);
}

/**
 * Tokenize source code into per-line syntax tokens with zero external dependencies.
 * Tracks multi-line block comments across lines cleanly.
 */
export function highlightCodeLines(code: string, lang: CodeLanguage): SyntaxToken[][] {
  const rawLines = code.split('\n');
  if (lang === 'plain') {
    return rawLines.map((line) => (line ? [{ kind: 'plain', text: line }] : []));
  }

  const kwSet = KEYWORDS[lang];
  let inBlockComment = false;

  return rawLines.map((line) => {
    const tokens: SyntaxToken[] = [];
    const n = line.length;
    let i = 0;

    // Fast path for YAML/TOML key: value
    if (lang === 'yaml' && !inBlockComment) {
      const m = /^(\s*)([^#\s:][^:]*)(:)(\s*)(.*)$/.exec(line);
      if (m && !line.trimStart().startsWith('#')) {
        if (m[1]) pushToken(tokens, 'plain', m[1]);
        pushToken(tokens, 'prop', m[2]!);
        pushToken(tokens, 'plain', m[3]! + (m[4] || ''));
        i = m[1]!.length + m[2]!.length + m[3]!.length + (m[4]?.length ?? 0);
      }
    }

    while (i < n) {
      if (inBlockComment) {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          pushToken(tokens, 'cm', line.slice(i));
          i = n;
        } else {
          pushToken(tokens, 'cm', line.slice(i, end + 2));
          i = end + 2;
          inBlockComment = false;
        }
        continue;
      }

      const ch = line[i]!;
      const next = i + 1 < n ? line[i + 1] : '';

      // Line / block comments
      if (usesSlashComment(lang) && ch === '/' && next === '/') {
        pushToken(tokens, 'cm', line.slice(i));
        break;
      }
      if (usesSlashComment(lang) && ch === '/' && next === '*') {
        const end = line.indexOf('*/', i + 2);
        if (end === -1) {
          pushToken(tokens, 'cm', line.slice(i));
          inBlockComment = true;
          break;
        }
        pushToken(tokens, 'cm', line.slice(i, end + 2));
        i = end + 2;
        continue;
      }
      if (usesHashComment(lang) && ch === '#') {
        pushToken(tokens, 'cm', line.slice(i));
        break;
      }
      if (lang === 'sql' && ch === '-' && next === '-') {
        pushToken(tokens, 'cm', line.slice(i));
        break;
      }
      if (lang === 'markup' && line.startsWith('<!--', i)) {
        const end = line.indexOf('-->', i + 4);
        if (end === -1) {
          pushToken(tokens, 'cm', line.slice(i));
          break;
        }
        pushToken(tokens, 'cm', line.slice(i, end + 3));
        i = end + 3;
        continue;
      }

      // Markup tags
      if (lang === 'markup' && ch === '<') {
        const tagMatch = /^<\/?([A-Za-z][A-Za-z0-9:-]*)/.exec(line.slice(i));
        if (tagMatch) {
          const prefixLen = line[i + 1] === '/' ? 2 : 1;
          pushToken(tokens, 'plain', line.slice(i, i + prefixLen));
          pushToken(tokens, 'type', tagMatch[1]!);
          i += tagMatch[0].length;
          continue;
        }
      }

      // Strings
      if (ch === '"' || ch === "'" || (ch === '`' && (lang === 'js' || lang === 'sh' || lang === 'go'))) {
        const quote = ch;
        let j = i + 1;
        while (j < n) {
          if (line[j] === '\\' && j + 1 < n) {
            j += 2;
            continue;
          }
          if (line[j] === quote) {
            j += 1;
            break;
          }
          j += 1;
        }
        const rawStr = line.slice(i, j);
        // JSON object key highlighting
        if (lang === 'json' && /^\s*:/.test(line.slice(j))) {
          pushToken(tokens, 'prop', rawStr);
        } else {
          pushToken(tokens, 'str', rawStr);
        }
        i = j;
        continue;
      }

      // Numbers
      if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]!))) {
        let j = i + 1;
        while (j < n && /[0-9a-fA-FxXoObB._]/.test(line[j]!)) j += 1;
        pushToken(tokens, 'num', line.slice(i, j));
        i = j;
        continue;
      }

      // Identifiers / keywords / types / functions
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < n && (lang === 'css' ? isIdentPart(line[j]!) : /[A-Za-z0-9_$]/.test(line[j]!))) {
          j += 1;
        }
        const word = line.slice(i, j);
        const isKw = kwSet.has(word) || (lang === 'sql' && kwSet.has(word.toUpperCase()));
        if (isKw) {
          pushToken(tokens, 'kw', word);
        } else if (lang === 'css' && /^\s*:/.test(line.slice(j))) {
          pushToken(tokens, 'prop', word);
        } else if (lang === 'markup' && /^\s*=/.test(line.slice(j))) {
          pushToken(tokens, 'prop', word);
        } else if (line[j] === '(') {
          pushToken(tokens, 'fn', word);
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
          pushToken(tokens, 'type', word);
        } else if ((lang === 'js' || lang === 'rust') && /^\s*:(?!:)/.test(line.slice(j)) && i > 0) {
          pushToken(tokens, 'prop', word);
        } else {
          pushToken(tokens, 'plain', word);
        }
        i = j;
        continue;
      }

      pushToken(tokens, 'plain', ch);
      i += 1;
    }

    return tokens;
  });
}

export const TOKEN_COLOR_VAR: Record<SyntaxTokenKind, string | undefined> = {
  plain: undefined,
  kw: 'var(--syn-kw)',
  str: 'var(--syn-str)',
  num: 'var(--syn-num)',
  cm: 'var(--syn-cm)',
  fn: 'var(--syn-fn)',
  type: 'var(--syn-type)',
  prop: 'var(--syn-prop)',
};
