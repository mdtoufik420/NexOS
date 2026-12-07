import { Fragment, useEffect, useRef, useState } from 'react';
import { Check, Copy, FileCode2 } from 'lucide-react';
import { StageCodePreview } from '../data/nexosData';
import { useTheme } from '../context/ThemeContext';

interface KernelCodeBlockProps {
  preview: StageCodePreview;
}

const C_KEYWORDS = new Set([
  'void',
  'int',
  'char',
  'struct',
  'const',
  'volatile',
  'return',
  'if',
  'else',
  'for',
  'while',
  'continue',
  'break',
  'sizeof',
  'static',
  'inline',
  'uint8_t',
  'uint16_t',
  'uint32_t',
  'uint64_t',
  'uintptr_t',
  'size_t',
  'ssize_t',
  'pid_t',
  'mode_t',
  'pml4_t',
  'boot_info_t',
  'dma_cmd_t',
  'Elf64_Ehdr',
  'Elf64_Phdr',
  '__asm__',
  '__attribute__',
  '__builtin_unreachable',
  'NULL'
]);

const ASM_MNEMONICS = new Set([
  'cli',
  'cld',
  'xor',
  'mov',
  'jmp',
  'in',
  'out',
  'or',
  'lgdt',
  'rdmsr',
  'wrmsr',
  'swapgs',
  'push',
  'pushq',
  'pop',
  'cmp',
  'jae',
  'call',
  'ret',
  'iretq',
  'sysretq',
  'syscall',
  'invlpg',
  'mfence',
  'noreturn'
]);

const X86_REGISTERS = new Set([
  'rax',
  'rbx',
  'rcx',
  'rdx',
  'rsi',
  'rdi',
  'rbp',
  'rsp',
  'rip',
  'r8',
  'r9',
  'r10',
  'r11',
  'r12',
  'r13',
  'r14',
  'r15',
  'eax',
  'ebx',
  'ecx',
  'edx',
  'esi',
  'edi',
  'ebp',
  'esp',
  'ax',
  'bx',
  'cx',
  'dx',
  'al',
  'bl',
  'cl',
  'dl',
  'sp',
  'cs',
  'ds',
  'ss',
  'es',
  'fs',
  'gs',
  'cr0',
  'cr2',
  'cr3',
  'cr4'
]);

interface CodeToken {
  text: string;
  className: string;
}

function tokenizeCodeSegment(segment: string, language: 'asm' | 'c', isEink: boolean): CodeToken[] {
  const tokens: CodeToken[] = [];
  const pattern =
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|0x[0-9A-Fa-f]+|\b\d+[UuLl]*\b|%[a-z0-9]+|\.[a-z_][a-z0-9_]*|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(segment)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        text: segment.slice(lastIndex, match.index),
        className: isEink ? 'text-[#2E2E2B]' : 'text-slate-300'
      });
    }

    const word = match[0];
    const lower = word.toLowerCase();
    const afterChar = segment[pattern.lastIndex] ?? '';

    let className = isEink ? 'text-[#141413]' : 'text-slate-200';
    if (word.startsWith('"') || word.startsWith("'")) {
      className = isEink ? 'text-[#2E2E2B] italic' : 'text-emerald-300';
    } else if (/^0x[0-9A-Fa-f]+$/i.test(word) || /^\d+[UuLl]*$/.test(word)) {
      className = isEink ? 'text-[#141413] font-semibold' : 'text-amber-300';
    } else if (word.startsWith('%') && X86_REGISTERS.has(lower.slice(1))) {
      className = isEink ? 'text-[#141413] font-semibold underline decoration-[rgba(20,20,19,0.45)]' : 'text-cyan-300 font-medium';
    } else if (language === 'asm' && word.startsWith('.')) {
      className = isEink ? 'text-[#141413] font-semibold' : 'text-violet-300';
    } else if (X86_REGISTERS.has(lower)) {
      className = isEink ? 'text-[#141413] font-semibold underline decoration-[rgba(20,20,19,0.45)]' : 'text-cyan-300 font-medium';
    } else if (ASM_MNEMONICS.has(lower) || C_KEYWORDS.has(word)) {
      className = isEink ? 'text-[#141413] font-bold' : 'text-sky-400 font-medium';
    } else if (afterChar === '(') {
      className = isEink ? 'text-[#141413] font-semibold' : 'text-teal-200';
    } else if (/^[A-Z0-9_]{2,}$/.test(word)) {
      className = isEink ? 'text-[#2E2E2B] font-semibold' : 'text-amber-200/90';
    }

    tokens.push({ text: word, className });
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < segment.length) {
    tokens.push({
      text: segment.slice(lastIndex),
      className: isEink ? 'text-[#2E2E2B]' : 'text-slate-300'
    });
  }

  return tokens;
}

function tokenizeLine(line: string, language: 'asm' | 'c', isEink: boolean): CodeToken[] {
  const trimmed = line.trimStart();
  if (language === 'c' && trimmed.startsWith('#')) {
    return [{ text: line, className: isEink ? 'text-[#141413] font-semibold' : 'text-violet-300' }];
  }

  const commentMarker = language === 'asm' ? ';' : '//';
  let inQuotes = false;
  let commentIdx = -1;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (language === 'asm' && ch === ';') {
        commentIdx = i;
        break;
      }
      if (language === 'c' && ch === '/' && line[i + 1] === '/') {
        commentIdx = i;
        break;
      }
    }
  }

  if (commentIdx >= 0) {
    const codePart = line.slice(0, commentIdx);
    const commentPart = line.slice(commentIdx);
    return [
      ...tokenizeCodeSegment(codePart, language, isEink),
      { text: commentPart, className: isEink ? 'text-[#5C5C57] italic' : 'text-slate-500 italic' }
    ];
  }

  if (commentMarker && trimmed.startsWith(commentMarker)) {
    return [{ text: line, className: isEink ? 'text-[#5C5C57] italic' : 'text-slate-500 italic' }];
  }

  return tokenizeCodeSegment(line, language, isEink);
}

export function KernelCodeBlock({ preview }: KernelCodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const { isEink } = useTheme();

  useEffect(() => {
    setCopied(false);
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [preview.filePath, preview.code]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(preview.code);
      setCopied(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const lines = preview.code.split('\n');

  return (
    <div className="space-y-4 min-w-0">
      {/* Terminal-style dark code card */}
      <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#060911] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E5E5DF] eink:shadow-none">
        {/* Code Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-[#0B111E] px-3 py-2 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
            <span className="truncate font-mono text-[11px] font-medium text-slate-200 eink:text-[#141413] eink:font-semibold">
              {preview.filePath}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300 whitespace-nowrap eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413]">
              {preview.language === 'asm' ? 'x86_64 ASM' : 'C17'}
            </span>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-slate-900/90 px-2 py-1 font-mono text-[10px] font-medium text-slate-300 transition-colors hover:border-cyan-500/50 hover:text-cyan-200 whitespace-nowrap cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#141413] eink:hover:text-[#F6F6F2]"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400 eink:text-current" aria-hidden="true" />
                  <span className="text-emerald-300 eink:text-current">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  <span>Copy Snippet</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Line-numbered Syntax-Highlighted Source */}
        <div className="overflow-x-auto p-3 font-mono text-[11px] leading-5">
          <table className="w-full border-collapse">
            <tbody>
              {lines.map((line, idx) => {
                const tokens = tokenizeLine(line, preview.language, isEink);
                return (
                  <tr key={idx} className="hover:bg-white/[0.025] eink:hover:bg-[#141413]/[0.05]">
                    <td className="w-7 select-none pr-3 text-right align-top text-slate-600 tabular-nums eink:text-[#4E4E4A]">
                      {idx + 1}
                    </td>
                    <td className="whitespace-pre text-slate-200 eink:text-[#141413]">
                      {tokens.length > 0 ? (
                        tokens.map((tok, tIdx) => (
                          <Fragment key={tIdx}>
                            <span className={tok.className}>{tok.text}</span>
                          </Fragment>
                        ))
                      ) : (
                        <span>&nbsp;</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Concise Key Instruction / Function Breakdown */}
      <div>
        <h4 className="text-xs font-semibold tracking-wide text-slate-200 eink:text-[#141413]">
          Key Instructions &amp; Functions
        </h4>
        <div className="mt-2 divide-y divide-slate-800/80 rounded-lg border border-slate-800/90 bg-[#090D16]/75 eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
          {preview.lineExplanations.map((item) => (
            <div key={item.line} className="px-3 py-2 text-xs">
              <code className="font-mono text-[11px] font-semibold text-cyan-300 eink:text-[#141413]">
                {item.line}
              </code>
              <p className="mt-0.5 leading-relaxed text-slate-300 eink:text-[#4E4E4A]">{item.explanation}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
