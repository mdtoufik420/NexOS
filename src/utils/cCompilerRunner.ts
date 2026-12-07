export interface CompileResult {
  ok: boolean;
  diagnostics: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[];
  compiledPayload?: string;
}

export interface RunCResult {
  stdoutLines: string[];
  exitCode: number;
}

function stripComments(src: string): string {
  let out = '';
  let inString = false;
  let inChar = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      } else if (ch === '\n') {
        out += '\n';
      }
      continue;
    }

    if (!inString && !inChar) {
      if (ch === '/' && next === '/') {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
    }

    if (ch === '"' && !inChar && src[i - 1] !== '\\') {
      inString = !inString;
    } else if (ch === "'" && !inString && src[i - 1] !== '\\') {
      inChar = !inChar;
    }

    out += ch;
  }

  return out;
}

export function compileCSource(
  source: string,
  filename: string,
  outName: string,
  compilerName = 'gcc'
): CompileResult {
  const lines = source.split('\n');
  let braceDepth = 0;
  let parenDepth = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    let inStr = false;
    let inChar = false;

    for (let j = 0; j < rawLine.length; j++) {
      const ch = rawLine[j];
      const next = rawLine[j + 1] ?? '';
      if (!inStr && !inChar && ch === '/' && next === '/') break;
      if (ch === '"' && !inChar && rawLine[j - 1] !== '\\') {
        inStr = !inStr;
      } else if (ch === "'" && !inStringEscaped(rawLine, j) && !inStr) {
        inChar = !inChar;
      } else if (!inStr && !inChar) {
        if (ch === '{') braceDepth++;
        if (ch === '}') {
          braceDepth--;
          if (braceDepth < 0) {
            return {
              ok: false,
              diagnostics: [
                { type: 'error', text: `${filename}:${lineNo}: error: expected declaration or statement before '}' token` },
                { type: 'error', text: 'compilation terminated.' }
              ]
            };
          }
        }
        if (ch === '(') parenDepth++;
        if (ch === ')') {
          parenDepth--;
          if (parenDepth < 0) {
            return {
              ok: false,
              diagnostics: [
                { type: 'error', text: `${filename}:${lineNo}: error: expected identifier or '(' before ')' token` },
                { type: 'error', text: 'compilation terminated.' }
              ]
            };
          }
        }
      }
    }

    if (inStr) {
      return {
        ok: false,
        diagnostics: [
          { type: 'error', text: `${filename}:${lineNo}: error: missing terminating " character` },
          { type: 'error', text: 'compilation terminated.' }
        ]
      };
    }
  }

  if (parenDepth !== 0) {
    return {
      ok: false,
      diagnostics: [
        { type: 'error', text: `${filename}:${lines.length}: error: expected ')' before end of input` },
        { type: 'error', text: 'compilation terminated.' }
      ]
    };
  }

  if (braceDepth !== 0) {
    return {
      ok: false,
      diagnostics: [
        { type: 'error', text: `${filename}:${lines.length}: error: expected declaration or statement at end of input (unclosed '{')` },
        { type: 'error', text: 'compilation terminated.' }
      ]
    };
  }

  const stripped = stripComments(source);
  if (!/\bmain\s*\([^)]*\)\s*\{/.test(stripped)) {
    return {
      ok: false,
      diagnostics: [
        { type: 'error', text: `/usr/bin/ld: /lib/crt0.o: in function '_start': undefined reference to 'main'` },
        { type: 'error', text: `${compilerName}: error: ld returned 1 exit status` }
      ]
    };
  }

  // Check obvious missing semicolons on printf / puts / return lines
  for (let idx = 0; idx < lines.length; idx++) {
    const clean = lines[idx].replace(/\/\/.*$/, '').trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('/*') || clean.startsWith('*')) continue;
    if (
      /^(?:printf|puts|return\b|int\b|float\b|double\b|char\b)/.test(clean) &&
      !/\bmain\s*\(/.test(clean) &&
      !clean.endsWith(';') &&
      !clean.endsWith('{') &&
      !clean.endsWith('}') &&
      !clean.endsWith(',') &&
      !clean.endsWith('\\')
    ) {
      return {
        ok: false,
        diagnostics: [
          { type: 'error', text: `${filename}:${idx + 1}: error: expected ';' at end of statement` },
          { type: 'output', text: `  ${String(idx + 1).padStart(3)} | ${lines[idx]}` },
          { type: 'error', text: 'compilation terminated.' }
        ]
      };
    }
  }

  const encoded = encodeURIComponent(source);
  return {
    ok: true,
    diagnostics: [
      {
        type: 'accent',
        text: `[${compilerName}] x86_64-nexos-gcc 14.2.0 · compiling ${filename} -> ${outName} (ELF64)`
      },
      {
        type: 'emerald',
        text: `ld: linked crt0.o + libc.a · wrote executable '${outName}' (16,840 bytes, -rwxr-xr-x)`
      }
    ],
    compiledPayload: `[ELF64 x86_64 executable compiled by ${compilerName} from ${filename}]\n__NEXOS_C_SOURCE__:${encoded}`
  };
}

function inStringEscaped(str: string, idx: number): boolean {
  let backslashes = 0;
  let k = idx - 1;
  while (k >= 0 && str[k] === '\\') {
    backslashes++;
    k--;
  }
  return backslashes % 2 === 1;
}

type CValue = number | string;

interface ExprToken {
  type: 'num' | 'str' | 'ident' | 'op' | 'paren';
  val: string;
}

function tokenizeExpr(expr: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let s = '';
      i++;
      while (i < expr.length && expr[i] !== quote) {
        if (expr[i] === '\\' && i + 1 < expr.length) {
          const esc = expr[i + 1];
          if (esc === 'n') s += '\n';
          else if (esc === 't') s += '\t';
          else if (esc === '\\') s += '\\';
          else if (esc === '"') s += '"';
          else if (esc === "'") s += "'";
          else s += esc;
          i += 2;
        } else {
          s += expr[i++];
        }
      }
      i++; // closing quote
      tokens.push({ type: 'str', val: s });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(expr[i + 1] ?? ''))) {
      let numStr = '';
      if (ch === '0' && (expr[i + 1] === 'x' || expr[i + 1] === 'X')) {
        numStr = '0x';
        i += 2;
        while (i < expr.length && /[0-9a-fA-F]/.test(expr[i])) numStr += expr[i++];
      } else {
        while (i < expr.length && /[0-9.]/.test(expr[i])) numStr += expr[i++];
        if (expr[i] === 'f' || expr[i] === 'L' || expr[i] === 'u') i++;
      }
      tokens.push({ type: 'num', val: numStr });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let id = '';
      while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i])) id += expr[i++];
      tokens.push({ type: 'ident', val: id });
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', val: ch });
      i++;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (['<=', '>=', '==', '!=', '&&', '||', '<<', '>>'].includes(two)) {
      tokens.push({ type: 'op', val: two });
      i += 2;
      continue;
    }
    tokens.push({ type: 'op', val: ch });
    i++;
  }
  return tokens;
}

function evalExpr(expr: string, vars: Record<string, CValue>): CValue {
  const tokens = tokenizeExpr(expr);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const toNum = (v: CValue): number => (typeof v === 'number' ? v : Number(v) || 0);

  const parsePrimary = (): CValue => {
    const t = peek();
    if (!t) return 0;
    if (t.type === 'num') {
      consume();
      return t.val.startsWith('0x') ? Number.parseInt(t.val, 16) : Number(t.val);
    }
    if (t.type === 'str') {
      consume();
      return t.val;
    }
    if (t.type === 'ident') {
      consume();
      if (t.val === 'true') return 1;
      if (t.val === 'false' || t.val === 'NULL') return 0;
      return vars[t.val] ?? 0;
    }
    if (t.type === 'paren' && t.val === '(') {
      consume();
      const val = parseOr();
      if (peek()?.val === ')') consume();
      return val;
    }
    return 0;
  };

  const parseUnary = (): CValue => {
    const t = peek();
    if (t?.type === 'op' && (t.val === '-' || t.val === '+' || t.val === '!')) {
      consume();
      const v = toNum(parseUnary());
      if (t.val === '-') return -v;
      if (t.val === '!') return v === 0 ? 1 : 0;
      return v;
    }
    return parsePrimary();
  };

  const parseMul = (): CValue => {
    let left = parseUnary();
    while (peek()?.type === 'op' && ['*', '/', '%'].includes(peek()!.val)) {
      const op = consume().val;
      const right = toNum(parseUnary());
      const l = toNum(left);
      if (op === '*') left = l * right;
      else if (op === '/') left = right === 0 ? 0 : l / right;
      else left = right === 0 ? 0 : l % right;
    }
    return left;
  };

  const parseAdd = (): CValue => {
    let left = parseMul();
    while (peek()?.type === 'op' && (peek()!.val === '+' || peek()!.val === '-')) {
      const op = consume().val;
      const right = parseMul();
      if (op === '+' && (typeof left === 'string' || typeof right === 'string')) {
        left = `${left}${right}`;
      } else {
        left = op === '+' ? toNum(left) + toNum(right) : toNum(left) - toNum(right);
      }
    }
    return left;
  };

  const parseRel = (): CValue => {
    let left = parseAdd();
    while (peek()?.type === 'op' && ['<', '<=', '>', '>='].includes(peek()!.val)) {
      const op = consume().val;
      const right = toNum(parseAdd());
      const l = toNum(left);
      if (op === '<') left = l < right ? 1 : 0;
      else if (op === '<=') left = l <= right ? 1 : 0;
      else if (op === '>') left = l > right ? 1 : 0;
      else left = l >= right ? 1 : 0;
    }
    return left;
  };

  const parseEq = (): CValue => {
    let left = parseRel();
    while (peek()?.type === 'op' && (peek()!.val === '==' || peek()!.val === '!=')) {
      const op = consume().val;
      const right = parseRel();
      left = op === '==' ? (left === right ? 1 : 0) : left !== right ? 1 : 0;
    }
    return left;
  };

  const parseAnd = (): CValue => {
    let left = parseEq();
    while (peek()?.type === 'op' && peek()!.val === '&&') {
      consume();
      const right = parseEq();
      left = toNum(left) !== 0 && toNum(right) !== 0 ? 1 : 0;
    }
    return left;
  };

  const parseOr = (): CValue => {
    let left = parseAnd();
    while (peek()?.type === 'op' && peek()!.val === '||') {
      consume();
      const right = parseAnd();
      left = toNum(left) !== 0 || toNum(right) !== 0 ? 1 : 0;
    }
    return left;
  };

  return parseOr();
}

function splitCallArgs(argText: string): string[] {
  const args: string[] = [];
  let cur = '';
  let inStr = false;
  let inChar = false;
  let depth = 0;

  for (let i = 0; i < argText.length; i++) {
    const ch = argText[i];
    if (ch === '"' && !inChar && !inStringEscaped(argText, i)) inStr = !inStr;
    else if (ch === "'" && !inStr && !inStringEscaped(argText, i)) inChar = !inChar;
    else if (!inStr && !inChar) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 0) {
        args.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) args.push(cur.trim());
  return args;
}

function formatPrintf(fmtRaw: string, argExprs: string[], vars: Record<string, CValue>): string {
  const fmtVal = evalExpr(fmtRaw, vars);
  const fmt = typeof fmtVal === 'string' ? fmtVal : String(fmtVal);
  const evaluated = argExprs.map((e) => evalExpr(e, vars));
  let argIdx = 0;
  let out = '';

  for (let i = 0; i < fmt.length; i++) {
    if (fmt[i] !== '%') {
      out += fmt[i];
      continue;
    }
    if (fmt[i + 1] === '%') {
      out += '%';
      i++;
      continue;
    }

    const match = fmt.slice(i).match(/^%([+\-#0 ]*)(\d*)(?:\.(\d+))?(l{0,2})([diuxXfsc])/);
    if (!match) {
      out += fmt[i];
      continue;
    }
    const [, , , prec, , spec] = match;
    const val = evaluated[argIdx++] ?? 0;

    if (spec === 's') {
      out += String(val);
    } else if (spec === 'c') {
      out += typeof val === 'number' ? String.fromCharCode(val) : String(val).charAt(0);
    } else if (spec === 'f') {
      const num = typeof val === 'number' ? val : Number(val) || 0;
      const digits = prec !== undefined ? Number(prec) : 6;
      out += num.toFixed(digits);
    } else if (spec === 'x' || spec === 'X') {
      const num = Math.trunc(typeof val === 'number' ? val : Number(val) || 0) >>> 0;
      const hex = num.toString(16);
      out += spec === 'X' ? hex.toUpperCase() : hex;
    } else {
      const num = Math.trunc(typeof val === 'number' ? val : Number(val) || 0);
      out += String(num);
    }

    i += match[0].length - 1;
  }

  return out;
}

function findMatchingBrace(code: string, openIdx: number): number {
  let depth = 0;
  let inStr = false;
  let inChar = false;
  for (let i = openIdx; i < code.length; i++) {
    const ch = code[i];
    if (ch === '"' && !inChar && !inStringEscaped(code, i)) inStr = !inStr;
    else if (ch === "'" && !inStr && !inStringEscaped(code, i)) inChar = !inChar;
    else if (!inStr && !inChar) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return code.length - 1;
}

function findMatchingParen(code: string, openIdx: number): number {
  let depth = 0;
  let inStr = false;
  let inChar = false;
  for (let i = openIdx; i < code.length; i++) {
    const ch = code[i];
    if (ch === '"' && !inChar && !inStringEscaped(code, i)) inStr = !inStr;
    else if (ch === "'" && !inStr && !inStringEscaped(code, i)) inChar = !inChar;
    else if (!inStr && !inChar) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return code.length - 1;
}

export function executeCompiledCProgram(source: string, args: string[]): RunCResult {
  const clean = stripComments(source);
  const mainMatch = clean.match(/\bmain\s*\([^)]*\)\s*\{/);
  if (!mainMatch || mainMatch.index === undefined) {
    return { stdoutLines: ['[ld] missing main() entry symbol'], exitCode: 1 };
  }

  const openBraceIdx = clean.indexOf('{', mainMatch.index);
  const closeBraceIdx = findMatchingBrace(clean, openBraceIdx);
  const mainBody = clean.slice(openBraceIdx + 1, closeBraceIdx);

  const vars: Record<string, CValue> = {
    argc: args.length + 1
  };
  let stdoutBuf = '';
  let returnCode: number | null = null;
  let opsBudget = 0;
  const MAX_OPS = 2000;

  const execSimpleStatement = (stmtRaw: string) => {
    const stmt = stmtRaw.trim();
    if (!stmt || returnCode !== null) return;
    if (++opsBudget > MAX_OPS) return;

    // return expr
    if (stmt === 'return') {
      returnCode = 0;
      return;
    }
    const retMatch = stmt.match(/^return\s+(.+)$/);
    if (retMatch) {
      const val = evalExpr(retMatch[1], vars);
      returnCode = typeof val === 'number' ? Math.trunc(val) : 0;
      return;
    }

    // printf(...)
    const printfMatch = stmt.match(/^printf\s*\(([\s\S]*)\)$/);
    if (printfMatch) {
      const callArgs = splitCallArgs(printfMatch[1]);
      if (callArgs.length > 0) {
        stdoutBuf += formatPrintf(callArgs[0], callArgs.slice(1), vars);
      }
      return;
    }

    // puts(...)
    const putsMatch = stmt.match(/^puts\s*\(([\s\S]*)\)$/);
    if (putsMatch) {
      const v = evalExpr(putsMatch[1], vars);
      stdoutBuf += `${String(v)}\n`;
      return;
    }

    // char* / char[] declaration
    const strDecl = stmt.match(/^(?:const\s+)?char\s*(?:\*\s*([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*\[\s*\])\s*=\s*(.+)$/);
    if (strDecl) {
      const name = strDecl[1] || strDecl[2];
      vars[name] = evalExpr(strDecl[3], vars);
      return;
    }

    // numeric declarations: int/long/float/double a = 1, b = 2
    const numDecl = stmt.match(/^(?:const\s+|unsigned\s+|long\s+|short\s+)*(?:int|float|double|size_t|long|char)\s+(.+)$/);
    if (numDecl) {
      const parts = splitCallArgs(numDecl[1]);
      for (const p of parts) {
        const eqIdx = p.indexOf('=');
        if (eqIdx >= 0) {
          const lhs = p.slice(0, eqIdx).trim();
          const rhs = p.slice(eqIdx + 1).trim();
          vars[lhs] = evalExpr(rhs, vars);
        } else {
          vars[p.trim()] = 0;
        }
      }
      return;
    }

    // i++ / ++i / i-- / --i
    const incDec = stmt.match(/^(?:(\+\+|--)([A-Za-z_]\w*)|([A-Za-z_]\w*)(\+\+|--))$/);
    if (incDec) {
      const name = incDec[2] || incDec[3];
      const op = incDec[1] || incDec[4];
      const cur = Number(vars[name] ?? 0);
      vars[name] = op === '++' ? cur + 1 : cur - 1;
      return;
    }

    // Compound assignment += -= *= /=
    const compAssign = stmt.match(/^([A-Za-z_]\w*)\s*(\+=|-=|\*=|\/=)\s*(.+)$/);
    if (compAssign) {
      const [, name, op, rhs] = compAssign;
      const cur = Number(vars[name] ?? 0);
      const val = Number(evalExpr(rhs, vars));
      if (op === '+=') vars[name] = cur + val;
      else if (op === '-=') vars[name] = cur - val;
      else if (op === '*=') vars[name] = cur * val;
      else vars[name] = val === 0 ? 0 : cur / val;
      return;
    }

    // Simple assignment x = expr
    const assign = stmt.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/);
    if (assign) {
      vars[assign[1]] = evalExpr(assign[2], vars);
    }
  };

  const execBlock = (blockCode: string) => {
    let i = 0;
    const len = blockCode.length;

    while (i < len && returnCode === null && opsBudget <= MAX_OPS) {
      while (i < len && /[\s;]/.test(blockCode[i])) i++;
      if (i >= len) break;

      const rest = blockCode.slice(i);

      // Nested standalone block { ... }
      if (blockCode[i] === '{') {
        const end = findMatchingBrace(blockCode, i);
        execBlock(blockCode.slice(i + 1, end));
        i = end + 1;
        continue;
      }

      // for (...) { ... }
      const forMatch = rest.match(/^for\s*\(/);
      if (forMatch) {
        const openP = i + forMatch[0].length - 1;
        const closeP = findMatchingParen(blockCode, openP);
        const header = blockCode.slice(openP + 1, closeP);
        const [initPart = '', condPart = '1', stepPart = ''] = header.split(';');

        let cursor = closeP + 1;
        while (cursor < len && /\s/.test(blockCode[cursor])) cursor++;

        let body = '';
        if (blockCode[cursor] === '{') {
          const closeB = findMatchingBrace(blockCode, cursor);
          body = blockCode.slice(cursor + 1, closeB);
          i = closeB + 1;
        } else {
          const semi = blockCode.indexOf(';', cursor);
          body = semi >= 0 ? blockCode.slice(cursor, semi + 1) : blockCode.slice(cursor);
          i = semi >= 0 ? semi + 1 : len;
        }

        if (initPart.trim()) execSimpleStatement(initPart);
        let loopCount = 0;
        while (
          returnCode === null &&
          opsBudget <= MAX_OPS &&
          loopCount < 500 &&
          Number(evalExpr(condPart.trim() || '1', vars)) !== 0
        ) {
          execBlock(body);
          if (stepPart.trim()) execSimpleStatement(stepPart);
          loopCount++;
        }
        continue;
      }

      // while (...) { ... }
      const whileMatch = rest.match(/^while\s*\(/);
      if (whileMatch) {
        const openP = i + whileMatch[0].length - 1;
        const closeP = findMatchingParen(blockCode, openP);
        const condExpr = blockCode.slice(openP + 1, closeP);

        let cursor = closeP + 1;
        while (cursor < len && /\s/.test(blockCode[cursor])) cursor++;

        let body = '';
        if (blockCode[cursor] === '{') {
          const closeB = findMatchingBrace(blockCode, cursor);
          body = blockCode.slice(cursor + 1, closeB);
          i = closeB + 1;
        } else {
          const semi = blockCode.indexOf(';', cursor);
          body = semi >= 0 ? blockCode.slice(cursor, semi + 1) : blockCode.slice(cursor);
          i = semi >= 0 ? semi + 1 : len;
        }

        let loopCount = 0;
        while (
          returnCode === null &&
          opsBudget <= MAX_OPS &&
          loopCount < 500 &&
          Number(evalExpr(condExpr.trim() || '0', vars)) !== 0
        ) {
          execBlock(body);
          loopCount++;
        }
        continue;
      }

      // if (...) { ... } [else { ... }]
      const ifMatch = rest.match(/^if\s*\(/);
      if (ifMatch) {
        const openP = i + ifMatch[0].length - 1;
        const closeP = findMatchingParen(blockCode, openP);
        const condExpr = blockCode.slice(openP + 1, closeP);

        let cursor = closeP + 1;
        while (cursor < len && /\s/.test(blockCode[cursor])) cursor++;

        let thenBody = '';
        if (blockCode[cursor] === '{') {
          const closeB = findMatchingBrace(blockCode, cursor);
          thenBody = blockCode.slice(cursor + 1, closeB);
          cursor = closeB + 1;
        } else {
          const semi = blockCode.indexOf(';', cursor);
          thenBody = semi >= 0 ? blockCode.slice(cursor, semi + 1) : blockCode.slice(cursor);
          cursor = semi >= 0 ? semi + 1 : len;
        }

        let elseBody: string | null = null;
        let probe = cursor;
        while (probe < len && /\s/.test(blockCode[probe])) probe++;
        if (blockCode.slice(probe).startsWith('else')) {
          probe += 4;
          while (probe < len && /\s/.test(blockCode[probe])) probe++;
          if (blockCode[probe] === '{') {
            const closeE = findMatchingBrace(blockCode, probe);
            elseBody = blockCode.slice(probe + 1, closeE);
            cursor = closeE + 1;
          } else {
            const semi = blockCode.indexOf(';', probe);
            elseBody = semi >= 0 ? blockCode.slice(probe, semi + 1) : blockCode.slice(probe);
            cursor = semi >= 0 ? semi + 1 : len;
          }
        }

        if (Number(evalExpr(condExpr, vars)) !== 0) {
          execBlock(thenBody);
        } else if (elseBody !== null) {
          execBlock(elseBody);
        }
        i = cursor;
        continue;
      }

      // Standard semicolon-terminated statement
      let stmtEnd = i;
      let inStr = false;
      let inChar = false;
      while (stmtEnd < len) {
        const ch = blockCode[stmtEnd];
        if (ch === '"' && !inChar && !inStringEscaped(blockCode, stmtEnd)) inStr = !inStr;
        else if (ch === "'" && !inStr && !inStringEscaped(blockCode, stmtEnd)) inChar = !inChar;
        else if (!inStr && !inChar && ch === ';') break;
        stmtEnd++;
      }

      const stmt = blockCode.slice(i, stmtEnd);
      execSimpleStatement(stmt);
      i = stmtEnd + 1;
    }
  };

  execBlock(mainBody);

  const rawLines = stdoutBuf.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  return {
    stdoutLines: rawLines,
    exitCode: returnCode ?? 0
  };
}
