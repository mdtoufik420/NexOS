import {
  BASE_INSTALLED_PACKAGES,
  DEFAULT_HOME,
  InstalledPackageState,
  ProcessRow,
  SubsystemName,
  VfsNode
} from '../types/osState';
import {
  ALL_MANAGED_BINARIES,
  formatUbuntuNotFoundMessage,
  getPackageForCommand,
  isBinaryInstalled
} from './aptPackageManager';

export interface ShellExecutionContext {
  vfs: VfsNode;
  cwd: string; // absolute path, e.g. '/home/nexos'
  processes: ProcessRow[];
  env: Record<string, string>;
  history: string[];
  installedPackages?: Record<string, InstalledPackageState>;
}

export interface EditorLaunchTarget {
  editor: 'nano' | 'vim';
  filename: string;
  absPath: string;
}

export interface KernelPanicTrigger {
  kind: 'vfs-destroy' | 'nmi-test';
  reason: string;
}

export interface ShellExecutionResult {
  fallbackNeeded: boolean;
  exitCode: number;
  lines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[];
  nextVfs?: VfsNode;
  nextCwd?: string;
  nextProcesses?: ProcessRow[];
  nextEnv?: Record<string, string>;
  subsystem: SubsystemName;
  routedStages: number[];
  routeSummary: string;
  action?: 'clear' | 'boot-trace' | 'exit' | 'open-editor' | 'kernel-panic';
  editorTarget?: EditorLaunchTarget;
  panicTrigger?: KernelPanicTrigger;
}

export const TIER1_COMMANDS = [
  'help',
  'ls',
  'cd',
  'pwd',
  'mkdir',
  'touch',
  'rm',
  'cp',
  'mv',
  'cat',
  'head',
  'tail',
  'grep',
  'find',
  'tree',
  'chmod',
  'chown',
  'wc',
  'sort',
  'uniq',
  'sed',
  'awk',
  'diff',
  'tar',
  'zip',
  'unzip',
  'jq',
  'ps',
  'top',
  'htop',
  'kill',
  'free',
  'df',
  'du',
  'uptime',
  'uname',
  'dmesg',
  'lscpu',
  'lsblk',
  'fdisk',
  'findmnt',
  'lsmem',
  'neofetch',
  'dpkg',
  'boot',
  'echo',
  'env',
  'export',
  'whoami',
  'id',
  'hostname',
  'date',
  'cal',
  'history',
  'man',
  'which',
  'sudo',
  'ip',
  'ifconfig',
  'ping',
  'curl',
  'nano',
  'vim',
  'vi',
  'panic',
  'clear',
  'exit'
] as const;

export function formatPromptCwd(absPath: string, homeDir = DEFAULT_HOME): string {
  if (absPath === homeDir) return '~';
  if (absPath.startsWith(`${homeDir}/`)) return `~/${absPath.slice(homeDir.length + 1)}`;
  return absPath || '/';
}

export function resolveAbsPath(cwd: string, target?: string, homeDir = DEFAULT_HOME): string {
  if (!target || target === '~') return homeDir;
  let base = target.startsWith('/') ? '' : cwd;
  let raw = target;
  if (raw.startsWith('~/')) {
    base = homeDir;
    raw = raw.slice(2);
  }
  const parts = `${base}/${raw}`.split('/').filter(Boolean);
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return `/${resolved.join('/')}`;
}

export function cloneVfs(node: VfsNode): VfsNode {
  if (node.type === 'file') {
    return { ...node };
  }
  const clonedChildren: Record<string, VfsNode> = {};
  if (node.children) {
    for (const [k, v] of Object.entries(node.children)) {
      clonedChildren[k] = cloneVfs(v);
    }
  }
  return { ...node, children: clonedChildren };
}

export function getNodeAt(root: VfsNode, absPath: string): VfsNode | null {
  if (absPath === '/') return root;
  const parts = absPath.split('/').filter(Boolean);
  let cur: VfsNode = root;
  for (const part of parts) {
    if (cur.type !== 'dir' || !cur.children || !cur.children[part]) {
      return null;
    }
    cur = cur.children[part];
  }
  return cur;
}

export function getParentAndName(root: VfsNode, absPath: string): { parent: VfsNode | null; name: string } {
  const parts = absPath.split('/').filter(Boolean);
  if (parts.length === 0) return { parent: null, name: '' };
  const name = parts[parts.length - 1];
  const parentPath = `/${parts.slice(0, -1).join('/')}`;
  const parent = getNodeAt(root, parentPath);
  return { parent, name };
}

function formatHumanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')}K`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')}M`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}G`;
}

function computeDirSize(node: VfsNode): number {
  if (node.type === 'file') return node.size;
  let total = node.size;
  if (node.children) {
    for (const child of Object.values(node.children)) {
      total += computeDirSize(child);
    }
  }
  return total;
}

export function splitPipelineAndRedirect(rawLine: string): {
  segments: string[];
  redirect?: { mode: 'overwrite' | 'append'; target: string };
} {
  let inSingle = false;
  let inDouble = false;
  const rawSegments: string[] = [];
  let buf = '';

  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
    } else if (ch === '|' && !inSingle && !inDouble) {
      rawSegments.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) rawSegments.push(buf.trim());

  if (rawSegments.length === 0) return { segments: [] };

  // Check trailing redirection (> or >>) on last segment outside quotes
  const last = rawSegments[rawSegments.length - 1];
  inSingle = false;
  inDouble = false;
  let redirIdx = -1;
  let redirMode: 'overwrite' | 'append' = 'overwrite';

  for (let i = 0; i < last.length; i++) {
    const ch = last[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '>' && !inSingle && !inDouble) {
      redirIdx = i;
      if (last[i + 1] === '>') {
        redirMode = 'append';
      } else {
        redirMode = 'overwrite';
      }
      break;
    }
  }

  if (redirIdx >= 0) {
    const cmdPart = last.slice(0, redirIdx).trim();
    const offset = redirMode === 'append' ? 2 : 1;
    const targetRaw = last.slice(redirIdx + offset).trim();
    const target = tokenizeArgs(targetRaw)[0] ?? '';
    rawSegments[rawSegments.length - 1] = cmdPart;
    return {
      segments: rawSegments.filter(Boolean),
      redirect: target ? { mode: redirMode, target } : undefined
    };
  }

  return { segments: rawSegments };
}

export function tokenizeArgs(segment: string, env?: Record<string, string>): string[] {
  const args: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === '\\' && !inSingle && i + 1 < segment.length) {
      cur += segment[i + 1];
      hasToken = true;
      i++;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
    } else if (/\s/.test(ch) && !inSingle && !inDouble) {
      if (hasToken) {
        args.push(cur);
        cur = '';
        hasToken = false;
      }
    } else if (ch === '$' && !inSingle && env) {
      let varName = '';
      let j = i + 1;
      if (segment[j] === '{') {
        j++;
        while (j < segment.length && segment[j] !== '}') {
          varName += segment[j++];
        }
        i = j;
      } else {
        while (j < segment.length && /[A-Za-z0-9_]/.test(segment[j])) {
          varName += segment[j++];
        }
        i = j - 1;
      }
      cur += varName ? (env[varName] ?? '') : '$';
      hasToken = true;
    } else {
      cur += ch;
      hasToken = true;
    }
  }
  if (hasToken) args.push(cur);
  return args;
}

function parseOctalPerms(octal: string, isDir: boolean): string | null {
  if (!/^[0-7]{3}$/.test(octal)) return null;
  const mapDigit = (d: string) => {
    const n = parseInt(d, 8);
    return `${n & 4 ? 'r' : '-'}${n & 2 ? 'w' : '-'}${n & 1 ? 'x' : '-'}`;
  };
  return `${isDir ? 'd' : '-'}${mapDigit(octal[0])}${mapDigit(octal[1])}${mapDigit(octal[2])}`;
}

function applySymbolicChmod(currentPerms: string, modeSpec: string): string | null {
  const m = modeSpec.match(/^([ugoa]*)([+-=])([rwx]+)$/);
  if (!m) return null;
  const who = m[1] || 'a';
  const op = m[2];
  const flags = m[3];
  const chars = currentPerms.padEnd(10, '-').slice(0, 10).split('');

  const scopes: number[] = [];
  if (who.includes('a') || who.includes('u')) scopes.push(1);
  if (who.includes('a') || who.includes('g')) scopes.push(4);
  if (who.includes('a') || who.includes('o')) scopes.push(7);

  for (const start of scopes) {
    if (op === '=') {
      chars[start] = '-';
      chars[start + 1] = '-';
      chars[start + 2] = '-';
    }
    if (flags.includes('r')) chars[start] = op === '-' ? '-' : 'r';
    if (flags.includes('w')) chars[start + 1] = op === '-' ? '-' : 'w';
    if (flags.includes('x')) chars[start + 2] = op === '-' ? '-' : 'x';
  }
  return chars.join('');
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function getManPage(topic?: string): string[] | null {
  if (!topic) return null;
  const pages: Record<string, string[]> = {
    ls: [
      'LS(1)                    NexOS User Commands                   LS(1)',
      'NAME',
      '       ls - list directory contents in NexFS',
      'SYNOPSIS',
      '       ls [-l] [-a] [-h] [FILE...]',
      'DESCRIPTION',
      '       Supports long format (-l), hidden dotfiles (-a), and human sizes (-h).'
    ],
    ps: [
      'PS(1)                    NexOS User Commands                   PS(1)',
      'NAME',
      '       ps - report a snapshot of active EEVDF scheduler processes',
      'SYNOPSIS',
      '       ps [aux | -ef]'
    ],
    free: [
      'FREE(1)                  NexOS User Commands                 FREE(1)',
      'NAME',
      '       free - display physical, kernel, user, and slab memory usage',
      'SYNOPSIS',
      '       free [-m | -h | -k]'
    ],
    grep: [
      'GREP(1)                  NexOS User Commands                 GREP(1)',
      'NAME',
      '       grep - print lines that match patterns (supports pipes)',
      'SYNOPSIS',
      '       grep [-i] [-n] [-v] [-c] PATTERN [FILE]'
    ]
  };
  return (
    pages[topic] ?? [
      `${topic.toUpperCase()}(1)              NexOS Manual              ${topic.toUpperCase()}(1)`,
      'NAME',
      `       ${topic} - NexOS POSIX / hybrid userland utility`,
      'DESCRIPTION',
      `       Executed through /bin/nexsh Stage 8 command dispatch.`
    ]
  );
}

function stageListForSubsystem(subsystem: SubsystemName): {
  stages: number[];
  summary: string;
} {
  switch (subsystem) {
    case 'Process Manager':
      return {
        stages: [7, 8, 9, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 9 (Process Manager) -> Stage 12 (Kernel) -> Stage 13 (HW)'
      };
    case 'Memory Manager':
      return {
        stages: [7, 8, 10, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 10 (Memory Manager) -> Stage 12 (Kernel) -> Stage 13 (HW)'
      };
    case 'File System':
      return {
        stages: [7, 8, 11, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 11 (File System) -> Stage 12 (Kernel) -> Stage 13 (HW)'
      };
    case 'Kernel/HAL':
    default:
      return {
        stages: [7, 8, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 12 (Kernel Core / HAL) -> Stage 13 (HW Execution)'
      };
  }
}

export function serializeVfsSnapshot(vfs: VfsNode, cwd: string): string {
  const lines: string[] = [];
  const cwdNode = getNodeAt(vfs, cwd);
  if (cwdNode?.type === 'dir' && cwdNode.children) {
    lines.push(
      `CWD (${cwd}) contents: ${Object.values(cwdNode.children)
        .map((c) => `${c.name}${c.type === 'dir' ? '/' : ''}`)
        .join(', ')}`
    );
  }
  if (vfs.children) {
    lines.push(
      `Root (/) dirs: ${Object.values(vfs.children)
        .map((c) => `/${c.name}`)
        .join(', ')}`
    );
  }
  return lines.join('\n');
}

export function getAutocompleteSuggestions(
  rawInput: string,
  cwd: string,
  vfs: VfsNode,
  installedPackages?: Record<string, InstalledPackageState>,
  homeDir = DEFAULT_HOME
): string[] {
  const trimmedStart = rawInput.trimStart();
  const hasSpace = /\s/.test(trimmedStart);

  if (!hasSpace) {
    const prefix = trimmedStart.toLowerCase();
    const candidates = new Set<string>([
      ...TIER1_COMMANDS,
      'apt',
      'apt-get',
      'bash',
      'sh',
      'python3',
      'fio',
      'git',
      'wget',
      'node',
      'nodejs',
      'pip',
      'g++',
      'tmux'
    ]);
    if (installedPackages) {
      for (const pkg of Object.values(installedPackages)) {
        for (const bin of pkg.binaries) {
          candidates.add(bin);
        }
      }
    }
    return Array.from(candidates)
      .filter((c) => c.startsWith(prefix))
      .sort();
  }

  const lastSpaceIdx = rawInput.lastIndexOf(' ');
  const beforeArg = rawInput.slice(0, lastSpaceIdx + 1);
  const partialRaw = rawInput.slice(lastSpaceIdx + 1);
  const partialPath = partialRaw.replace(/^["']/, '').replace(/\\ /g, ' ');

  if (partialPath === '~') {
    return [`${beforeArg}~/`];
  }

  const slashIdx = partialPath.lastIndexOf('/');
  const dirPart = slashIdx >= 0 ? partialPath.slice(0, slashIdx + 1) : '';
  const namePrefix = slashIdx >= 0 ? partialPath.slice(slashIdx + 1) : partialPath;

  const lookupDir = dirPart ? resolveAbsPath(cwd, dirPart, homeDir) : cwd;
  const dirNode = getNodeAt(vfs, lookupDir);
  if (!dirNode || dirNode.type !== 'dir' || !dirNode.children) return [];

  return Object.values(dirNode.children)
    .filter((child) => child.name.startsWith(namePrefix))
    .map((child) => {
      const escapedDir = dirPart.replace(/ /g, '\\ ');
      const escapedName = child.name.replace(/ /g, '\\ ');
      return `${beforeArg}${escapedDir}${escapedName}${child.type === 'dir' ? '/' : ''}`;
    })
    .sort();
}

export interface ChainedStep {
  command: string;
  operatorAfter: '&&' | '||' | ';' | null;
}

export function splitChainedCommands(rawLine: string): ChainedStep[] {
  const steps: ChainedStep[] = [];
  let inSingle = false;
  let inDouble = false;
  let buf = '';

  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
    } else if (!inSingle && !inDouble && ch === '&' && rawLine[i + 1] === '&') {
      if (buf.trim()) {
        steps.push({ command: buf.trim(), operatorAfter: '&&' });
      }
      buf = '';
      i++;
    } else if (!inSingle && !inDouble && ch === '|' && rawLine[i + 1] === '|') {
      if (buf.trim()) {
        steps.push({ command: buf.trim(), operatorAfter: '||' });
      }
      buf = '';
      i++;
    } else if (!inSingle && !inDouble && ch === ';') {
      if (buf.trim()) {
        steps.push({ command: buf.trim(), operatorAfter: ';' });
      }
      buf = '';
    } else {
      buf += ch;
    }
  }

  if (buf.trim()) {
    steps.push({ command: buf.trim(), operatorAfter: null });
  }

  return steps;
}

const KNOWN_LINUX_TOOLS = [
  ...TIER1_COMMANDS,
  'bash',
  'sh',
  'gcc',
  'g++',
  'clang',
  'python3',
  'python',
  'pip',
  'pip3',
  'fio',
  'node',
  'nodejs',
  'npm',
  'systemctl',
  'journalctl',
  'git',
  'tar',
  'apt',
  'apt-get',
  'dpkg',
  'nmap',
  'awk',
  'sed',
  'sort',
  'uniq',
  'make',
  'vim',
  'nano',
  'wget',
  'tmux',
  'docker'
];

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

export function findTypoSuggestion(cmdName: string): string | null {
  const clean = cmdName.toLowerCase();
  if (!clean || clean.startsWith('./') || clean.startsWith('/')) return null;
  if (KNOWN_LINUX_TOOLS.includes(clean)) return null;

  let best: string | null = null;
  let bestDist = Infinity;
  const maxAllowed = clean.length <= 3 ? 1 : 2;

  for (const candidate of KNOWN_LINUX_TOOLS) {
    if (Math.abs(candidate.length - clean.length) > maxAllowed) continue;
    const dist = levenshtein(clean, candidate);
    if (dist <= maxAllowed && dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

export function executeTier1Command(
  rawInput: string,
  ctx: ShellExecutionContext
): ShellExecutionResult {
  const trimmed = rawInput.trim();
  const { segments, redirect } = splitPipelineAndRedirect(trimmed);

  if (segments.length === 0) {
    return {
      fallbackNeeded: false,
      exitCode: 0,
      lines: [],
      subsystem: 'Kernel/HAL',
      routedStages: [7],
      routeSummary: 'Stage 7 (NexOS>_ idle)'
    };
  }

  // Handle clear / exit / boot --trace immediately if single command
  const firstTokens = tokenizeArgs(segments[0], ctx.env);
  const firstCmd = (firstTokens[0] ?? '').toLowerCase();

  if (segments.length === 1 && firstCmd === 'clear') {
    return {
      fallbackNeeded: false,
      exitCode: 0,
      lines: [],
      action: 'clear',
      subsystem: 'Kernel/HAL',
      routedStages: [7, 8, 12],
      routeSummary: 'Stage 7 -> Stage 8 -> TTY Buffer Clear'
    };
  }

  if (segments.length === 1 && firstCmd === 'exit') {
    return {
      fallbackNeeded: false,
      exitCode: 0,
      lines: [
        { type: 'accent', text: 'logout' },
        { type: 'output', text: 'nexinit: respawned /bin/nexsh on /dev/tty0 (PID 2)' }
      ],
      action: 'exit',
      subsystem: 'Process Manager',
      routedStages: [6, 7, 9, 12],
      routeSummary: 'Stage 9 (Process Exit) -> Stage 6 (Respawn Shell) -> Stage 7 (NexOS>_)'
    };
  }

  // Detect Kernel Panic triggers across segments (sudo rm -rf /, rm -rf /, sudo rm -rf /*, panic --test)
  for (const seg of segments) {
    const segTokens = tokenizeArgs(seg, ctx.env);
    const unwrapped =
      (segTokens[0] ?? '').toLowerCase() === 'sudo' ? segTokens.slice(1) : segTokens;
    const segCmd = (unwrapped[0] ?? '').toLowerCase();
    const segArgs = unwrapped.slice(1);

    if (segCmd === 'panic' && (segArgs.includes('--test') || segArgs.includes('-t'))) {
      return {
        fallbackNeeded: false,
        exitCode: 137,
        lines: [
          {
            type: 'error',
            text: 'KERNEL PANIC: NMI Watchdog: Manual Ring 0 Fault Injected'
          }
        ],
        action: 'kernel-panic',
        panicTrigger: {
          kind: 'nmi-test',
          reason: 'NMI Watchdog: Manual Ring 0 Fault Injected'
        },
        subsystem: 'Kernel/HAL',
        routedStages: [7, 8, 12, 13],
        routeSummary: 'Stage 7 -> Stage 8 -> Ring 0 NMI Fault -> KERNEL PANIC'
      };
    }

    if (segCmd === 'rm') {
      let hasR = false;
      let hasF = false;
      const targets: string[] = [];
      for (const a of segArgs) {
        if (a.startsWith('--')) {
          if (a === '--recursive') hasR = true;
          if (a === '--force') hasF = true;
        } else if (a.startsWith('-') && a.length > 1) {
          if (a.includes('r') || a.includes('R')) hasR = true;
          if (a.includes('f')) hasF = true;
        } else {
          targets.push(a);
        }
      }
      const destroysRoot = targets.some((t) => t === '/' || t === '/*');
      if (hasR && hasF && destroysRoot) {
        return {
          fallbackNeeded: false,
          exitCode: 137,
          lines: [
            {
              type: 'error',
              text: 'KERNEL PANIC: VFS: Root filesystem destroyed — Attempted to kill init! (exitcode=0x00000009)'
            }
          ],
          action: 'kernel-panic',
          panicTrigger: {
            kind: 'vfs-destroy',
            reason:
              'VFS: Root filesystem destroyed — Attempted to kill init! (exitcode=0x00000009)'
          },
          subsystem: 'File System',
          routedStages: [7, 8, 11, 12, 13],
          routeSummary: 'Stage 8 -> Stage 11 (vfs_unlink "/") -> Stage 12 -> KERNEL PANIC'
        };
      }
    }
  }

  if (segments.length === 1 && firstCmd === 'boot') {
    return {
      fallbackNeeded: false,
      exitCode: 0,
      lines: [],
      action: 'boot-trace',
      subsystem: 'Kernel/HAL',
      routedStages: [1, 2, 3, 4, 5, 6, 7],
      routeSummary: 'Live Boot Trace: Stages 1 -> 2 -> 3 -> 4 <-> 5 -> 6 -> 7 (NexOS>_)'
    };
  }

  const homeDir = ctx.env.HOME || DEFAULT_HOME;
  const installedPkgs = ctx.installedPackages ?? BASE_INSTALLED_PACKAGES;

  if (
    segments.length === 1 &&
    (firstCmd === 'nano' || firstCmd === 'vim' || firstCmd === 'vi')
  ) {
    const targetArg = firstTokens[1] ?? 'untitled.txt';
    const absPath = resolveAbsPath(ctx.cwd, targetArg, homeDir);
    const existingNode = getNodeAt(ctx.vfs, absPath);
    if (existingNode?.type === 'dir') {
      return {
        fallbackNeeded: false,
        exitCode: 1,
        lines: [{ type: 'error', text: `nexsh: ${firstCmd}: '${targetArg}' is a directory` }],
        subsystem: 'File System',
        routedStages: [7, 8, 11, 12],
        routeSummary: `Stage 8 -> Stage 11 (VFS '${targetArg}' -> -EISDIR)`
      };
    }
    const { parent } = getParentAndName(ctx.vfs, absPath);
    if (!parent || parent.type !== 'dir') {
      return {
        fallbackNeeded: false,
        exitCode: 1,
        lines: [{ type: 'error', text: `nexsh: ${firstCmd}: cannot open '${targetArg}': No such directory` }],
        subsystem: 'File System',
        routedStages: [7, 8, 11, 12],
        routeSummary: `Stage 8 -> Stage 11 (VFS parent missing -> -ENOENT)`
      };
    }

    return {
      fallbackNeeded: false,
      exitCode: 0,
      lines: [],
      action: 'open-editor',
      editorTarget: {
        editor: firstCmd === 'nano' ? 'nano' : 'vim',
        filename: targetArg,
        absPath
      },
      subsystem: 'File System',
      routedStages: [7, 8, 11, 12, 13],
      routeSummary: `Stage 7 -> Stage 8 -> Stage 11 (Open '${targetArg}' in ${firstCmd})`
    };
  }

  // Verify package availability & Tier 1 membership across pipeline segments
  for (const seg of segments) {
    const tokens = tokenizeArgs(seg, ctx.env);
    let cmdName = (tokens[0] ?? '').toLowerCase();
    if (cmdName === 'sudo' && tokens[1]) {
      cmdName = tokens[1].toLowerCase();
    }

    // Authentic Ubuntu pre-install check for apt-managed binaries
    if (
      ctx.installedPackages &&
      ALL_MANAGED_BINARIES[cmdName] &&
      !isBinaryInstalled(cmdName, installedPkgs)
    ) {
      const requiredPkg = getPackageForCommand(cmdName) ?? cmdName;
      const msgLines = formatUbuntuNotFoundMessage(cmdName, requiredPkg);
      return {
        fallbackNeeded: false,
        exitCode: 127,
        lines: msgLines.map((text, idx) => ({
          type: idx === 0 ? ('error' as const) : ('accent' as const),
          text
        })),
        subsystem: 'File System',
        routedStages: [7, 8, 11, 12],
        routeSummary: `Stage 8 -> PATH Lookup (-ENOENT: install via apt '${requiredPkg}')`
      };
    }

    if (!TIER1_COMMANDS.includes(cmdName as (typeof TIER1_COMMANDS)[number])) {
      const suggestion = findTypoSuggestion(cmdName);
      if (suggestion) {
        return {
          fallbackNeeded: false,
          exitCode: 127,
          lines: [
            {
              type: 'error',
              text: `nexsh: ${cmdName}: command not found — did you mean '${suggestion}'?`
            }
          ],
          subsystem: 'Kernel/HAL',
          routedStages: [7, 8, 11, 12],
          routeSummary: `Stage 7 -> Stage 8 -> PATH Lookup (-ENOENT, suggested '${suggestion}')`
        };
      }
      return {
        fallbackNeeded: true,
        exitCode: 0,
        lines: [],
        subsystem: 'Kernel/HAL',
        routedStages: [7, 8, 12, 13],
        routeSummary: 'Stage 7 -> Stage 8 -> Dynamic Kernel Executor -> Stage 12 -> Stage 13'
      };
    }
  }

  // Clone mutable copies for stateful execution
  let vfs = cloneVfs(ctx.vfs);
  let cwd = ctx.cwd;
  let processes = ctx.processes.map((p) => ({ ...p }));
  let env: Record<string, string> = { ...ctx.env, PWD: cwd };

  let stdinText: string | null = null;
  let lastLines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
  let primarySubsystem: SubsystemName = 'Kernel/HAL';

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    let tokens = tokenizeArgs(segments[segIdx], env);
    let isSudo = false;
    if ((tokens[0] ?? '').toLowerCase() === 'sudo') {
      isSudo = true;
      tokens = tokens.slice(1);
      if (tokens.length === 0) {
        lastLines = [{ type: 'error', text: 'usage: sudo <command> [args...]' }];
        primarySubsystem = 'Process Manager';
        break;
      }
    }

    const cmd = (tokens[0] ?? '').toLowerCase();
    const args = tokens.slice(1);

    const runSingle = (): {
      lines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[];
      subsystem: SubsystemName;
    } => {
      // --- HELP ---
      if (cmd === 'help') {
        return {
          subsystem: 'Kernel/HAL',
          lines: [
            { type: 'accent', text: 'Ubuntu 24.04.1 LTS / NexOS v2.4.0-amd64 (/bin/nexsh) — Command Reference' },
            { type: 'output', text: '' },
            { type: 'emerald', text: 'Package Manager & Runtime (persistent in localStorage):' },
            { type: 'output', text: '  sudo apt update | upgrade | install [-y] <pkgs> | remove <pkg>' },
            { type: 'output', text: '  apt search <query> | apt list --installed | dpkg -l | python3 | fio' },
            { type: 'emerald', text: 'File & Directory Operations:' },
            { type: 'output', text: '  ls [-la|-h], cd, pwd, mkdir [-p], touch, rm [-rf], cp [-r], mv, diff' },
            { type: 'output', text: '  cat, head [-n], tail [-n], grep, awk, sed, sort, uniq, wc, tar, zip, unzip, jq' },
            { type: 'emerald', text: 'System, Storage & Hardware:' },
            { type: 'output', text: '  lsblk, lscpu, fdisk -l, findmnt, lsmem, dmesg, free -h, df -h, du -sh' },
            { type: 'output', text: '  ps aux, top, htop, kill, uname -a, uptime, neofetch, boot --trace, panic --test' },
            { type: 'emerald', text: 'Editor, C Toolchain & Scripting:' },
            { type: 'output', text: '  nano <file>, vim <file>, gcc <src.c> -o <out>, chmod +x <sh>, ./<bin>' },
            { type: 'output', text: '' },
            {
              type: 'accent',
              text: 'Supports pipes (|), redirection (> / >>), chains (&&, ||, ;), env ($VAR), and Tab completion.'
            }
          ]
        };
      }

      // --- FILE & DIRECTORY OPS ---
      if (cmd === 'pwd') {
        return {
          subsystem: 'File System',
          lines: [{ type: 'output', text: cwd }]
        };
      }

      if (cmd === 'cd') {
        const target = args[0] ?? homeDir;
        const resolved = resolveAbsPath(cwd, target, homeDir);
        const node = getNodeAt(vfs, resolved);
        if (!node) {
          return {
            subsystem: 'File System',
            lines: [{ type: 'error', text: `nexsh: cd: ${target}: No such file or directory` }]
          };
        }
        if (node.type !== 'dir') {
          return {
            subsystem: 'File System',
            lines: [{ type: 'error', text: `nexsh: cd: ${target}: Not a directory` }]
          };
        }
        cwd = resolved;
        env.PWD = resolved;
        return { subsystem: 'File System', lines: [] };
      }

      if (cmd === 'ls') {
        let longFmt = false;
        let showAll = false;
        let human = false;
        const paths: string[] = [];

        for (const a of args) {
          if (a.startsWith('-') && a.length > 1) {
            if (a.includes('l')) longFmt = true;
            if (a.includes('a')) showAll = true;
            if (a.includes('h')) human = true;
          } else {
            paths.push(a);
          }
        }

        const targets = paths.length > 0 ? paths : ['.'];
        const out: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];

        for (const t of targets) {
          const abs = resolveAbsPath(cwd, t, homeDir);
          const node = getNodeAt(vfs, abs);
          if (!node) {
            out.push({ type: 'error', text: `ls: cannot access '${t}': No such file or directory` });
            continue;
          }
          if (targets.length > 1) {
            out.push({ type: 'accent', text: `${t}:` });
          }
          if (node.type === 'file') {
            const sizeStr = human ? formatHumanSize(node.size) : String(node.size);
            out.push({
              type: 'output',
              text: longFmt
                ? `${node.perms} 1 ${node.owner.padEnd(5)} ${node.group.padEnd(6)} ${sizeStr.padStart(6)} ${node.mtime} ${node.name}`
                : node.name
            });
            continue;
          }
          const entries = Object.values(node.children ?? {})
            .filter((e) => showAll || !e.name.startsWith('.'))
            .sort((a, b) => a.name.localeCompare(b.name));

          if (longFmt) {
            if (showAll) {
              out.push({
                type: 'accent',
                text: `drwxr-xr-x 1 root  nexfs   ${(human ? '4.0K' : '4096').padStart(6)} Nov 27 06:15 .`
              });
              out.push({
                type: 'accent',
                text: `drwxr-xr-x 1 root  nexfs   ${(human ? '4.0K' : '4096').padStart(6)} Nov 27 06:15 ..`
              });
            }
            for (const e of entries) {
              const sz = human ? formatHumanSize(e.size) : String(e.size);
              out.push({
                type: e.type === 'dir' ? 'accent' : 'output',
                text: `${e.perms} 1 ${e.owner.padEnd(5)} ${e.group.padEnd(6)} ${sz.padStart(6)} ${e.mtime} ${e.name}${e.type === 'dir' ? '/' : ''}`
              });
            }
          } else {
            const names = entries.map((e) => `${e.name}${e.type === 'dir' ? '/' : ''}`);
            if (showAll) names.unshift('.', '..');
            out.push({ type: 'output', text: names.join('   ') });
          }
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'mkdir') {
        let recursive = false;
        const targets: string[] = [];
        for (const a of args) {
          if (a.startsWith('-')) {
            if (a.includes('p')) recursive = true;
          } else {
            targets.push(a);
          }
        }
        if (targets.length === 0) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'mkdir: missing operand' }] };
        }
        const out: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
        for (const t of targets) {
          const abs = resolveAbsPath(cwd, t, homeDir);
          const parts = abs.split('/').filter(Boolean);
          if (parts.length === 0) continue;

          if (recursive) {
            let cur: VfsNode = vfs;
            for (const part of parts) {
              if (!cur.children) cur.children = {};
              if (!cur.children[part]) {
                cur.children[part] = {
                  name: part,
                  type: 'dir',
                  perms: 'drwxr-xr-x',
                  owner: env.USER || 'root',
                  group: 'nexfs',
                  size: 4096,
                  mtime: 'Nov 27 06:18',
                  children: {}
                };
              } else if (cur.children[part].type !== 'dir') {
                out.push({ type: 'error', text: `mkdir: cannot create directory '${t}': File exists` });
                break;
              }
              cur = cur.children[part];
            }
          } else {
            const { parent, name } = getParentAndName(vfs, abs);
            if (!parent || parent.type !== 'dir' || !parent.children) {
              out.push({ type: 'error', text: `mkdir: cannot create directory '${t}': No such file or directory` });
            } else if (parent.children[name]) {
              out.push({ type: 'error', text: `mkdir: cannot create directory '${t}': File exists` });
            } else {
              parent.children[name] = {
                name,
                type: 'dir',
                perms: 'drwxr-xr-x',
                owner: env.USER || 'root',
                group: 'nexfs',
                size: 4096,
                mtime: 'Nov 27 06:18',
                children: {}
              };
            }
          }
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'touch') {
        const targets = args.filter((a) => !a.startsWith('-'));
        if (targets.length === 0) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'touch: missing file operand' }] };
        }
        const out: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
        for (const t of targets) {
          const abs = resolveAbsPath(cwd, t, homeDir);
          const { parent, name } = getParentAndName(vfs, abs);
          if (!parent || parent.type !== 'dir' || !parent.children) {
            out.push({ type: 'error', text: `touch: cannot touch '${t}': No such file or directory` });
          } else if (parent.children[name]) {
            parent.children[name].mtime = 'Nov 27 06:18';
          } else {
            parent.children[name] = {
              name,
              type: 'file',
              perms: '-rw-r--r--',
              owner: env.USER || 'root',
              group: 'nexfs',
              size: 0,
              mtime: 'Nov 27 06:18',
              content: ''
            };
          }
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'rm') {
        let recursive = false;
        let force = false;
        const targets: string[] = [];
        for (const a of args) {
          if (a.startsWith('-')) {
            if (a.includes('r') || a.includes('R')) recursive = true;
            if (a.includes('f')) force = true;
          } else {
            targets.push(a);
          }
        }
        if (targets.length === 0 && !force) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'rm: missing operand' }] };
        }
        const out: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
        for (const t of targets) {
          const abs = resolveAbsPath(cwd, t, homeDir);
          if (abs === '/' || abs === '/boot' || abs === '/bin') {
            out.push({ type: 'error', text: `rm: refusing to remove protected system path '${abs}'` });
            continue;
          }
          const { parent, name } = getParentAndName(vfs, abs);
          const targetNode = parent?.children?.[name];
          if (!targetNode) {
            if (!force) {
              out.push({ type: 'error', text: `rm: cannot remove '${t}': No such file or directory` });
            }
            continue;
          }
          if (targetNode.type === 'dir' && !recursive) {
            out.push({ type: 'error', text: `rm: cannot remove '${t}': Is a directory (use -r)` });
            continue;
          }
          if (parent?.children) {
            delete parent.children[name];
          }
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'cp' || cmd === 'mv') {
        let recursive = false;
        const paths: string[] = [];
        for (const a of args) {
          if (a.startsWith('-')) {
            if (a.includes('r') || a.includes('R')) recursive = true;
          } else {
            paths.push(a);
          }
        }
        if (paths.length < 2) {
          return {
            subsystem: 'File System',
            lines: [{ type: 'error', text: `${cmd}: missing destination file operand after '${paths[0] ?? ''}'` }]
          };
        }
        const srcAbs = resolveAbsPath(cwd, paths[0], homeDir);
        const dstAbs = resolveAbsPath(cwd, paths[1], homeDir);
        const { parent: srcParent, name: srcName } = getParentAndName(vfs, srcAbs);
        const srcNode = srcParent?.children?.[srcName];
        if (!srcNode) {
          return {
            subsystem: 'File System',
            lines: [{ type: 'error', text: `${cmd}: cannot stat '${paths[0]}': No such file or directory` }]
          };
        }
        if (cmd === 'cp' && srcNode.type === 'dir' && !recursive) {
          return {
            subsystem: 'File System',
            lines: [{ type: 'error', text: `cp: -r not specified; omitting directory '${paths[0]}'` }]
          };
        }
        const existingDst = getNodeAt(vfs, dstAbs);
        if (existingDst && existingDst.type === 'dir' && existingDst.children) {
          const cloned = cloneVfs(srcNode);
          cloned.name = srcName;
          existingDst.children[srcName] = cloned;
        } else {
          const { parent: dstParent, name: dstName } = getParentAndName(vfs, dstAbs);
          if (!dstParent || dstParent.type !== 'dir' || !dstParent.children) {
            return {
              subsystem: 'File System',
              lines: [{ type: 'error', text: `${cmd}: cannot create '${paths[1]}': No such directory` }]
            };
          }
          const cloned = cloneVfs(srcNode);
          cloned.name = dstName;
          dstParent.children[dstName] = cloned;
        }
        if (cmd === 'mv' && srcParent?.children) {
          delete srcParent.children[srcName];
        }
        return { subsystem: 'File System', lines: [] };
      }

      if (cmd === 'cat') {
        const files = args.filter((a) => !a.startsWith('-'));
        if (files.length === 0) {
          if (stdinText !== null) {
            return {
              subsystem: 'File System',
              lines: stdinText.split('\n').map((text) => ({ type: 'output', text }))
            };
          }
          return {
            subsystem: 'File System',
            lines: [{ type: 'error', text: 'cat: missing file operand (try: cat readme.txt)' }]
          };
        }
        const out: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
        for (const f of files) {
          const abs = resolveAbsPath(cwd, f, homeDir);
          const node = getNodeAt(vfs, abs);
          if (!node) {
            out.push({ type: 'error', text: `cat: ${f}: No such file or directory` });
          } else if (node.type === 'dir') {
            out.push({ type: 'error', text: `cat: ${f}: Is a directory` });
          } else {
            const contentLines = (node.content ?? '').split('\n');
            for (const l of contentLines) {
              out.push({ type: 'output', text: l });
            }
          }
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'head' || cmd === 'tail') {
        let count = 10;
        const files: string[] = [];
        for (let i = 0; i < args.length; i++) {
          if (args[i] === '-n' && args[i + 1]) {
            count = Math.max(0, parseInt(args[i + 1], 10) || 10);
            i++;
          } else if (/^-\d+$/.test(args[i])) {
            count = Math.max(0, parseInt(args[i].slice(1), 10) || 10);
          } else if (!args[i].startsWith('-')) {
            files.push(args[i]);
          }
        }
        let textData = stdinText ?? '';
        if (files.length > 0) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, files[0], homeDir));
          if (!node) {
            return { subsystem: 'File System', lines: [{ type: 'error', text: `${cmd}: cannot open '${files[0]}': No such file` }] };
          }
          if (node.type === 'dir') {
            return { subsystem: 'File System', lines: [{ type: 'error', text: `${cmd}: error reading '${files[0]}': Is a directory` }] };
          }
          textData = node.content ?? '';
        }
        const allLines = textData.split('\n');
        const sliced = cmd === 'head' ? allLines.slice(0, count) : allLines.slice(-count);
        return {
          subsystem: 'File System',
          lines: sliced.map((text) => ({ type: 'output', text }))
        };
      }

      if (cmd === 'grep') {
        let ignoreCase = false;
        let lineNumbers = false;
        let invert = false;
        let countOnly = false;
        const posArgs: string[] = [];

        for (const a of args) {
          if (a.startsWith('-') && a.length > 1) {
            if (a.includes('i')) ignoreCase = true;
            if (a.includes('n')) lineNumbers = true;
            if (a.includes('v')) invert = true;
            if (a.includes('c')) countOnly = true;
          } else {
            posArgs.push(a);
          }
        }

        const pattern = posArgs[0];
        if (!pattern) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'usage: grep [-inv] PATTERN [FILE]' }] };
        }
        let content = stdinText ?? '';
        if (posArgs[1]) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, posArgs[1], homeDir));
          if (!node) {
            return { subsystem: 'File System', lines: [{ type: 'error', text: `grep: ${posArgs[1]}: No such file or directory` }] };
          }
          if (node.type === 'dir') {
            return { subsystem: 'File System', lines: [{ type: 'error', text: `grep: ${posArgs[1]}: Is a directory` }] };
          }
          content = node.content ?? '';
        }
        const regex = new RegExp(pattern, ignoreCase ? 'i' : '');
        const lines = content.split('\n');
        const matched: { type: 'output' | 'accent'; text: string }[] = [];
        lines.forEach((line, idx) => {
          const hit = regex.test(line);
          if (invert ? !hit : hit) {
            matched.push({
              type: 'output',
              text: lineNumbers ? `${idx + 1}:${line}` : line
            });
          }
        });
        if (countOnly) {
          return { subsystem: 'File System', lines: [{ type: 'output', text: String(matched.length) }] };
        }
        return { subsystem: 'File System', lines: matched };
      }

      if (cmd === 'wc') {
        let showL = false;
        let showW = false;
        let showC = false;
        const files: string[] = [];
        for (const a of args) {
          if (a.startsWith('-')) {
            if (a.includes('l')) showL = true;
            if (a.includes('w')) showW = true;
            if (a.includes('c')) showC = true;
          } else {
            files.push(a);
          }
        }
        if (!showL && !showW && !showC) {
          showL = true;
          showW = true;
          showC = true;
        }
        let textData = stdinText ?? '';
        let label = '';
        if (files[0]) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, files[0], homeDir));
          if (!node || node.type === 'dir') {
            return { subsystem: 'File System', lines: [{ type: 'error', text: `wc: ${files[0]}: No such regular file` }] };
          }
          textData = node.content ?? '';
          label = ` ${files[0]}`;
        }
        const lineCount = textData ? textData.split('\n').length : 0;
        const wordCount = textData.trim() ? textData.trim().split(/\s+/).length : 0;
        const byteCount = textData.length;
        const parts: string[] = [];
        if (showL) parts.push(String(lineCount).padStart(4));
        if (showW) parts.push(String(wordCount).padStart(5));
        if (showC) parts.push(String(byteCount).padStart(6));
        return { subsystem: 'File System', lines: [{ type: 'output', text: `${parts.join(' ')}${label}`.trimStart() }] };
      }

      if (cmd === 'find') {
        let startArg = '.';
        let nameGlob: string | null = null;
        let typeFilter: 'f' | 'd' | null = null;

        for (let i = 0; i < args.length; i++) {
          if (args[i] === '-name' && args[i + 1]) {
            nameGlob = args[++i];
          } else if (args[i] === '-type' && args[i + 1]) {
            const t = args[++i];
            if (t === 'f' || t === 'd') typeFilter = t;
          } else if (!args[i].startsWith('-')) {
            startArg = args[i];
          }
        }
        const startAbs = resolveAbsPath(cwd, startArg, homeDir);
        const startNode = getNodeAt(vfs, startAbs);
        if (!startNode) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `find: '${startArg}': No such file or directory` }] };
        }
        const nameRegex = nameGlob ? globToRegex(nameGlob) : null;
        const results: { type: 'output'; text: string }[] = [];
        const walk = (node: VfsNode, dispPath: string) => {
          const typeMatches =
            !typeFilter ||
            (typeFilter === 'f' && node.type === 'file') ||
            (typeFilter === 'd' && node.type === 'dir');
          const nameMatches = !nameRegex || nameRegex.test(node.name);
          if (typeMatches && nameMatches) {
            results.push({ type: 'output', text: dispPath });
          }
          if (node.type === 'dir' && node.children) {
            for (const child of Object.values(node.children)) {
              const nextDisp = dispPath === '/' ? `/${child.name}` : `${dispPath}/${child.name}`;
              walk(child, nextDisp);
            }
          }
        };
        walk(startNode, startArg === '.' ? '.' : startAbs);
        return { subsystem: 'File System', lines: results };
      }

      if (cmd === 'tree') {
        const target = args.find((a) => !a.startsWith('-')) ?? '.';
        const abs = resolveAbsPath(cwd, target, homeDir);
        const rootNode = getNodeAt(vfs, abs);
        if (!rootNode || rootNode.type !== 'dir') {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `tree: '${target}': Not a directory` }] };
        }
        const out: { type: 'output' | 'accent'; text: string }[] = [{ type: 'accent', text: target }];
        let dirs = 0;
        let files = 0;
        const walkTree = (node: VfsNode, prefix: string) => {
          const children = Object.values(node.children ?? {}).sort((a, b) => a.name.localeCompare(b.name));
          children.forEach((child, idx) => {
            const isLast = idx === children.length - 1;
            const branch = isLast ? '└── ' : '├── ';
            out.push({
              type: child.type === 'dir' ? 'accent' : 'output',
              text: `${prefix}${branch}${child.name}${child.type === 'dir' ? '/' : ''}`
            });
            if (child.type === 'dir') {
              dirs++;
              walkTree(child, `${prefix}${isLast ? '    ' : '│   '}`);
            } else {
              files++;
            }
          });
        };
        walkTree(rootNode, '');
        out.push({ type: 'output', text: `\n${dirs} directories, ${files} files` });
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'chmod') {
        if (args.length < 2) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'usage: chmod <mode|+x> <file>' }] };
        }
        const mode = args[0];
        const target = args[1];
        const node = getNodeAt(vfs, resolveAbsPath(cwd, target, homeDir));
        if (!node) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `chmod: cannot access '${target}': No such file or directory` }] };
        }
        const parsedPerms =
          parseOctalPerms(mode, node.type === 'dir') ?? applySymbolicChmod(node.perms, mode);
        if (!parsedPerms) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `chmod: invalid mode '${mode}' (use octal like 755 or symbolic like +x)` }] };
        }
        node.perms = parsedPerms;
        return { subsystem: 'File System', lines: [] };
      }

      if (cmd === 'chown') {
        if (args.length < 2) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'usage: chown <owner[:group]> <file>' }] };
        }
        const [newOwner, newGroup] = args[0].split(':');
        const node = getNodeAt(vfs, resolveAbsPath(cwd, args[1], homeDir));
        if (!node) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `chown: cannot access '${args[1]}': No such file or directory` }] };
        }
        if (newOwner) node.owner = newOwner;
        if (newGroup) node.group = newGroup;
        return { subsystem: 'File System', lines: [] };
      }

      if (cmd === 'sort' || cmd === 'uniq') {
        let textData = stdinText ?? '';
        const reverse = args.includes('-r');
        const numeric = args.includes('-n');
        const fileArg = args.find((a) => !a.startsWith('-'));
        if (fileArg) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, fileArg, homeDir));
          if (!node || node.type === 'dir') {
            return {
              subsystem: 'File System',
              lines: [{ type: 'error', text: `${cmd}: cannot read '${fileArg}': No such file` }]
            };
          }
          textData = node.content ?? '';
        }
        const rawLines = textData.split('\n');
        if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop();
        let resultLines: string[];
        if (cmd === 'sort') {
          resultLines = [...rawLines].sort((a, b) =>
            numeric ? (parseFloat(a) || 0) - (parseFloat(b) || 0) : a.localeCompare(b)
          );
          if (reverse) resultLines.reverse();
        } else {
          resultLines = rawLines.filter((line, idx) => idx === 0 || line !== rawLines[idx - 1]);
        }
        return {
          subsystem: 'File System',
          lines: resultLines.map((text) => ({ type: 'output' as const, text }))
        };
      }

      if (cmd === 'sed') {
        let textData = stdinText ?? '';
        const expr = args.find((a) => !a.startsWith('-')) ?? '';
        const fileArg = args.filter((a) => !a.startsWith('-'))[1];
        if (fileArg) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, fileArg, homeDir));
          if (!node || node.type === 'dir') {
            return {
              subsystem: 'File System',
              lines: [{ type: 'error', text: `sed: can't read ${fileArg}: No such file or directory` }]
            };
          }
          textData = node.content ?? '';
        }
        if (expr.startsWith('s/')) {
          const parts = expr.split('/');
          const pat = parts[1] ?? '';
          const rep = parts[2] ?? '';
          const flags = parts[3] ?? '';
          const re = new RegExp(pat, flags.includes('g') ? 'g' : '');
          const out = textData.split('\n').map((l) => l.replace(re, rep));
          return {
            subsystem: 'File System',
            lines: out.map((text) => ({ type: 'output' as const, text }))
          };
        }
        return {
          subsystem: 'File System',
          lines: textData.split('\n').map((text) => ({ type: 'output' as const, text }))
        };
      }

      if (cmd === 'awk') {
        let fieldSep: RegExp | string = /\s+/;
        const pos: string[] = [];
        for (let i = 0; i < args.length; i++) {
          if (args[i] === '-F' && args[i + 1]) {
            fieldSep = args[++i];
          } else if (args[i].startsWith('-F') && args[i].length > 2) {
            fieldSep = args[i].slice(2);
          } else {
            pos.push(args[i]);
          }
        }
        const program = pos[0] ?? '{print $0}';
        let textData = stdinText ?? '';
        if (pos[1]) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, pos[1], homeDir));
          if (!node || node.type === 'dir') {
            return {
              subsystem: 'File System',
              lines: [{ type: 'error', text: `awk: fatal: cannot open file \`${pos[1]}' for reading` }]
            };
          }
          textData = node.content ?? '';
        }
        const printMatch = program.match(/\{print\s+([^}]+)\}/);
        const colRefs = printMatch
          ? printMatch[1].split(',').map((s) => s.trim())
          : ['$0'];
        const out: { type: 'output'; text: string }[] = [];
        for (const row of textData.split('\n')) {
          if (!row) continue;
          const fields =
            typeof fieldSep === 'string'
              ? row.split(fieldSep)
              : row.trim().split(fieldSep);
          const rendered = colRefs
            .map((ref) => {
              if (ref === '$0') return row;
              const idxMatch = ref.match(/^\$(\d+)$/);
              if (idxMatch) {
                const idx = parseInt(idxMatch[1], 10);
                return idx === 0 ? row : (fields[idx - 1] ?? '');
              }
              return ref.replace(/^["']|["']$/g, '');
            })
            .join(' ');
          out.push({ type: 'output', text: rendered });
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'diff') {
        const files = args.filter((a) => !a.startsWith('-'));
        if (files.length < 2) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'diff: missing operand (usage: diff <file1> <file2>)' }] };
        }
        const n1 = getNodeAt(vfs, resolveAbsPath(cwd, files[0], homeDir));
        const n2 = getNodeAt(vfs, resolveAbsPath(cwd, files[1], homeDir));
        if (!n1 || n1.type === 'dir' || !n2 || n2.type === 'dir') {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `diff: cannot compare '${files[0]}' and '${files[1]}'` }] };
        }
        const l1 = (n1.content ?? '').split('\n');
        const l2 = (n2.content ?? '').split('\n');
        const out: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
        const maxLen = Math.max(l1.length, l2.length);
        for (let i = 0; i < maxLen; i++) {
          if (l1[i] !== l2[i]) {
            out.push({ type: 'accent', text: `@@ line ${i + 1} @@` });
            if (l1[i] !== undefined) out.push({ type: 'error', text: `- ${l1[i]}` });
            if (l2[i] !== undefined) out.push({ type: 'emerald', text: `+ ${l2[i]}` });
          }
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'tar') {
        const flags = args.find((a) => a.startsWith('-')) ?? args[0] ?? '';
        const nonFlags = args.filter((a) => !a.startsWith('-'));
        const archiveName =
          nonFlags.find((a) => /\.(tar\.gz|tgz|tar|txz)$/i.test(a)) ?? nonFlags[0] ?? 'archive.tar.gz';
        const archAbs = resolveAbsPath(cwd, archiveName, homeDir);

        if (flags.includes('c')) {
          const targets = nonFlags.filter((t) => t !== archiveName);
          const packed: Record<string, string> = {};
          for (const t of targets) {
            const node = getNodeAt(vfs, resolveAbsPath(cwd, t, homeDir));
            if (node && node.type === 'file') {
              packed[t] = node.content ?? '';
            }
          }
          const { parent, name } = getParentAndName(vfs, archAbs);
          if (parent?.type === 'dir' && parent.children) {
            const payload = `__NEXOS_ARCHIVE__:${JSON.stringify(packed)}`;
            parent.children[name] = {
              name,
              type: 'file',
              perms: '-rw-r--r--',
              owner: env.USER || 'nexos',
              group: 'nexfs',
              size: Math.max(512, payload.length),
              mtime: 'Dec 06 10:38',
              content: payload
            };
          }
          return {
            subsystem: 'File System',
            lines: [{ type: 'emerald', text: `tar: created archive '${archiveName}' (${Object.keys(packed).length} entries)` }]
          };
        }

        const existing = getNodeAt(vfs, archAbs);
        if (!existing || existing.type === 'dir') {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `tar: ${archiveName}: Cannot open: No such file or directory` }] };
        }
        if ((existing.content ?? '').startsWith('__NEXOS_ARCHIVE__:')) {
          try {
            const parsed = JSON.parse(existing.content!.slice('__NEXOS_ARCHIVE__:'.length)) as Record<string, string>;
            const entries = Object.keys(parsed);
            if (flags.includes('x')) {
              const curDir = getNodeAt(vfs, cwd);
              if (curDir?.type === 'dir' && curDir.children) {
                for (const [fn, fc] of Object.entries(parsed)) {
                  const base = fn.split('/').pop() || fn;
                  curDir.children[base] = {
                    name: base,
                    type: 'file',
                    perms: '-rw-r--r--',
                    owner: env.USER || 'nexos',
                    group: 'nexfs',
                    size: fc.length,
                    mtime: 'Dec 06 10:38',
                    content: fc
                  };
                }
              }
            }
            return {
              subsystem: 'File System',
              lines: entries.map((e) => ({ type: 'output' as const, text: e }))
            };
          } catch {
            // fall through
          }
        }
        return {
          subsystem: 'File System',
          lines: [{ type: 'output', text: `./${archiveName}: archive verified` }]
        };
      }

      if (cmd === 'zip') {
        const nonFlags = args.filter((a) => !a.startsWith('-'));
        if (nonFlags.length < 2) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'usage: zip <archive.zip> <file1> [file2 ...]' }] };
        }
        const zipName = nonFlags[0].endsWith('.zip') ? nonFlags[0] : `${nonFlags[0]}.zip`;
        const targets = nonFlags.slice(1);
        const entries: Record<string, string> = {};
        const out: { type: 'output' | 'emerald' | 'error'; text: string }[] = [];
        for (const t of targets) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, t, homeDir));
          if (!node || node.type === 'dir') {
            out.push({ type: 'error', text: `zip warning: name not matched: ${t}` });
            continue;
          }
          entries[t] = node.content ?? '';
          out.push({ type: 'output', text: `  adding: ${t} (deflated 62%)` });
        }
        const { parent, name } = getParentAndName(vfs, resolveAbsPath(cwd, zipName, homeDir));
        if (parent?.type === 'dir' && parent.children) {
          const payload = `__NEXOS_ZIP__:${JSON.stringify(entries)}`;
          parent.children[name] = {
            name,
            type: 'file',
            perms: '-rw-r--r--',
            owner: env.USER || 'nexos',
            group: 'nexfs',
            size: Math.max(256, payload.length),
            mtime: 'Dec 06 10:38',
            content: payload
          };
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'unzip') {
        const archive = args.find((a) => !a.startsWith('-'));
        if (!archive) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'usage: unzip <archive.zip>' }] };
        }
        const node = getNodeAt(vfs, resolveAbsPath(cwd, archive, homeDir));
        if (!node || node.type === 'dir') {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `unzip: cannot find or open ${archive}` }] };
        }
        const content = node.content ?? '';
        if (!content.startsWith('__NEXOS_ZIP__:')) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `End-of-central-directory signature not found in ${archive}` }] };
        }
        const parsed = JSON.parse(content.slice('__NEXOS_ZIP__:'.length)) as Record<string, string>;
        const out: { type: 'output' | 'accent'; text: string }[] = [
          { type: 'accent', text: `Archive:  ${archive}` }
        ];
        const curDir = getNodeAt(vfs, cwd);
        if (curDir?.type === 'dir' && curDir.children) {
          for (const [fn, fc] of Object.entries(parsed)) {
            const base = fn.split('/').pop() || fn;
            curDir.children[base] = {
              name: base,
              type: 'file',
              perms: '-rw-r--r--',
              owner: env.USER || 'nexos',
              group: 'nexfs',
              size: fc.length,
              mtime: 'Dec 06 10:38',
              content: fc
            };
            out.push({ type: 'output', text: `  inflating: ${base}` });
          }
        }
        return { subsystem: 'File System', lines: out };
      }

      if (cmd === 'jq') {
        const filter = args.find((a) => !a.startsWith('-')) ?? '.';
        const rawMode = args.includes('-r') || args.includes('--raw-output');
        const fileArg = args.filter((a) => !a.startsWith('-'))[1];
        let jsonText = stdinText ?? '';
        if (fileArg) {
          const node = getNodeAt(vfs, resolveAbsPath(cwd, fileArg, homeDir));
          if (!node || node.type === 'dir') {
            return { subsystem: 'File System', lines: [{ type: 'error', text: `jq: error: Could not open file ${fileArg}: No such file` }] };
          }
          jsonText = node.content ?? '';
        }
        try {
          const parsed = JSON.parse(jsonText.trim() || '{}') as unknown;
          let target: unknown = parsed;
          if (filter !== '.') {
            const keys = filter.replace(/^\./, '').split('.').filter(Boolean);
            for (const k of keys) {
              if (k === '[]' && Array.isArray(target)) continue;
              if (target && typeof target === 'object' && !Array.isArray(target)) {
                target = (target as Record<string, unknown>)[k];
              } else {
                target = null;
              }
            }
          }
          if (rawMode && typeof target === 'string') {
            return { subsystem: 'File System', lines: [{ type: 'output', text: target }] };
          }
          const formatted = JSON.stringify(target, null, 2) ?? 'null';
          return {
            subsystem: 'File System',
            lines: formatted.split('\n').map((text) => ({ type: 'output' as const, text }))
          };
        } catch (err) {
          return {
            subsystem: 'File System',
            lines: [{ type: 'error', text: `parse error: ${err instanceof Error ? err.message : 'Invalid JSON'}` }]
          };
        }
      }

      // --- SYSTEM, PROCESS & HARDWARE INFO ---
      if (cmd === 'ps') {
        const modeEf = args.includes('-ef') || args.includes('-e');
        const header = modeEf
          ? 'UID        PID  PPID  C STIME TTY          TIME CMD'
          : 'USER       PID %CPU %MEM  RING STATE       RSS CMD';
        const rows = processes.map((p) =>
          modeEf
            ? `${(p.ring === 0 ? 'kernel' : 'root').padEnd(8)} ${String(p.pid).padStart(5)} ${String(p.ppid).padStart(5)}  0 06:15 tty0     00:00:01 ${p.cmd}`
            : `${(p.ring === 0 ? 'kernel' : 'root').padEnd(8)} ${String(p.pid).padStart(5)} ${p.cpuPct.toFixed(1).padStart(4)} ${((p.memMiB / 16384) * 100).toFixed(1).padStart(4)}     ${p.ring} ${p.state.padEnd(10)} ${String(p.memMiB).padStart(4)}M ${p.cmd}`
        );
        return {
          subsystem: 'Process Manager',
          lines: [{ type: 'accent', text: header }, ...rows.map((text) => ({ type: 'output' as const, text }))]
        };
      }

      if (cmd === 'top' || cmd === 'htop') {
        const totalCpu = processes.reduce((s, p) => s + p.cpuPct, 0);
        const usedMem = 1536 + processes.reduce((s, p) => s + p.memMiB, 0);
        const sorted = [...processes].sort((a, b) => b.cpuPct - a.cpuPct);
        const barFill = Math.min(20, Math.max(1, Math.round((totalCpu / 100) * 20)));
        const cpuBar = `[${'|'.repeat(barFill)}${' '.repeat(20 - barFill)}] ${totalCpu.toFixed(1)}%`;

        const out: { type: 'output' | 'accent' | 'emerald'; text: string }[] = [
          {
            type: 'accent',
            text: cmd === 'htop'
              ? `htop (NexOS SMP)  CPU ${cpuBar}   Tasks: ${processes.length}, thr: 16`
              : `top - 06:18:50 up 14 days,  3:18,  1 user,  load average: 0.14, 0.12, 0.09`
          },
          {
            type: 'emerald',
            text: `MiB Mem :  16384.0 total,  ${(16384 - usedMem).toFixed(1).padStart(7)} free,  ${usedMem.toFixed(1).padStart(7)} used,   1792.0 buff/cache`
          },
          { type: 'output', text: '' },
          { type: 'accent', text: '  PID USER      RING  STATE       %CPU    MEM(M) COMMAND' }
        ];
        for (const p of sorted) {
          out.push({
            type: 'output',
            text: `${String(p.pid).padStart(5)} ${(p.ring === 0 ? 'kernel' : 'root').padEnd(9)} ${p.ring}     ${p.state.padEnd(10)} ${p.cpuPct.toFixed(1).padStart(5)} ${String(p.memMiB).padStart(8)}M ${p.cmd}`
          });
        }
        return { subsystem: 'Process Manager', lines: out };
      }

      if (cmd === 'kill') {
        const pidArg = args.find((a) => !a.startsWith('-'));
        const pid = pidArg ? parseInt(pidArg, 10) : NaN;
        if (!pidArg || Number.isNaN(pid)) {
          return { subsystem: 'Process Manager', lines: [{ type: 'error', text: 'usage: kill [-9] <pid>' }] };
        }
        const targetProc = processes.find((p) => p.pid === pid);
        if (!targetProc) {
          return { subsystem: 'Process Manager', lines: [{ type: 'error', text: `nexsh: kill: (${pid}) - No such process` }] };
        }
        if (targetProc.protected) {
          return {
            subsystem: 'Process Manager',
            lines: [{ type: 'error', text: `kill: (${pid}) '${targetProc.cmd}' is a protected kernel/init task (-EPERM)` }]
          };
        }
        processes = processes.filter((p) => p.pid !== pid);
        return {
          subsystem: 'Process Manager',
          lines: [{ type: 'emerald', text: `[1]+  Terminated              PID ${pid} (${targetProc.cmd})` }]
        };
      }

      if (cmd === 'free') {
        const human = args.includes('-h');
        const kb = args.includes('-k');
        const userProcMem = processes.filter((p) => p.ring === 3).reduce((s, p) => s + p.memMiB, 0);
        const kernelProcMem = processes.filter((p) => p.ring === 0).reduce((s, p) => s + p.memMiB, 0);
        const kernelMiB = 1536 + kernelProcMem;
        const userMiB = 1024 + userProcMem;
        const cacheMiB = 1792;
        const usedMiB = kernelMiB + userMiB;
        const freeMiB = Math.max(0, 16384 - usedMiB - cacheMiB);
        const availMiB = freeMiB + Math.round(cacheMiB * 0.8);

        if (human) {
          return {
            subsystem: 'Memory Manager',
            lines: [
              { type: 'accent', text: '               total        used        free      shared  buff/cache   available' },
              {
                type: 'output',
                text: `Mem:            16Gi     ${(usedMiB / 1024).toFixed(1).padStart(5)}Gi     ${(freeMiB / 1024).toFixed(1).padStart(5)}Gi        48Mi     ${(cacheMiB / 1024).toFixed(1).padStart(5)}Gi     ${(availMiB / 1024).toFixed(1).padStart(5)}Gi`
              },
              { type: 'output', text: 'Swap:             0B          0B          0B' }
            ]
          };
        }
        const mult = kb ? 1024 : 1;
        return {
          subsystem: 'Memory Manager',
          lines: [
            { type: 'accent', text: '               total        used        free      shared  buff/cache   available' },
            {
              type: 'output',
              text: `Mem:        ${String(16384 * mult).padStart(8)}    ${String(usedMiB * mult).padStart(8)}    ${String(freeMiB * mult).padStart(8)}    ${String(48 * mult).padStart(8)}    ${String(cacheMiB * mult).padStart(8)}    ${String(availMiB * mult).padStart(8)}`
            },
            { type: 'output', text: `Slab:       ${String(192 * mult).padStart(8)}    ${String(118 * mult).padStart(8)}    ${String(74 * mult).padStart(8)}` }
          ]
        };
      }

      if (cmd === 'df') {
        const kbMode = args.includes('-k') || args.includes('--kilobytes');
        if (kbMode) {
          return {
            subsystem: 'File System',
            lines: [
              { type: 'accent', text: 'Filesystem     1K-blocks     Used Available Use% Mounted on' },
              { type: 'output', text: '/dev/sda1       50331648 12582912  37748736  25% /' },
              { type: 'output', text: '/dev/sda2         524288    22528    501760   5% /boot/efi' },
              { type: 'output', text: 'tmpfs            8388608     1228   8387380   1% /tmp' },
              { type: 'output', text: 'procfs                 0        0         0   - /proc' },
              { type: 'output', text: 'devfs                  0        0         0   - /dev' }
            ]
          };
        }
        return {
          subsystem: 'File System',
          lines: [
            { type: 'accent', text: 'Filesystem      Size  Used Avail Use% Mounted on' },
            { type: 'output', text: '/dev/sda1        48G   12G   36G  25% /' },
            { type: 'output', text: '/dev/sda2       512M   22M  490M   5% /boot/efi' },
            { type: 'output', text: 'tmpfs           8.0G  1.2M  8.0G   1% /tmp' },
            { type: 'output', text: 'procfs             0     0     0    - /proc' },
            { type: 'output', text: 'devfs              0     0     0    - /dev' }
          ]
        };
      }

      if (cmd === 'du') {
        const targets = args.filter((a) => !a.startsWith('-'));
        const t = targets[0] ?? '.';
        const node = getNodeAt(vfs, resolveAbsPath(cwd, t, homeDir));
        if (!node) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `du: cannot access '${t}': No such file or directory` }] };
        }
        const total = computeDirSize(node);
        return { subsystem: 'File System', lines: [{ type: 'output', text: `${formatHumanSize(total).padEnd(6)}  ${t}` }] };
      }

      if (cmd === 'uptime') {
        return {
          subsystem: 'Kernel/HAL',
          lines: [{ type: 'output', text: ' 06:18:50 up 14 days,  3:18,  1 user,  load average: 0.14, 0.12, 0.09' }]
        };
      }

      if (cmd === 'uname') {
        if (args.includes('-r')) return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: '6.8.0-45-generic' }] };
        if (args.includes('-m')) return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: 'x86_64' }] };
        if (args.includes('-n')) return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: env.HOSTNAME || 'nexos-vbox' }] };
        if (args.includes('-v')) return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: '#45-Ubuntu SMP PREEMPT_DYNAMIC' }] };
        if (args.includes('-s')) return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: 'Linux' }] };
        if (args.includes('-o')) return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: 'GNU/Linux' }] };
        if (args.includes('-a')) {
          return {
            subsystem: 'Kernel/HAL',
            lines: [
              {
                type: 'output',
                text: `Linux ${env.HOSTNAME || 'nexos-vbox'} 6.8.0-45-generic #45-Ubuntu SMP PREEMPT_DYNAMIC x86_64 x86_64 x86_64 GNU/Linux`
              }
            ]
          };
        }
        return {
          subsystem: 'Kernel/HAL',
          lines: [{ type: 'output', text: 'Linux' }]
        };
      }

      if (cmd === 'dmesg') {
        return {
          subsystem: 'Kernel/HAL',
          lines: [
            { type: 'output', text: '[    0.000000] Linux version 6.8.0-45-nexos (gcc-13.2.0) #45-Ubuntu SMP PREEMPT_DYNAMIC' },
            { type: 'output', text: '[    0.012400] BIOS-provided physical RAM map: [mem 0x0000000000100000-0x00000003ffffffff]' },
            { type: 'output', text: '[    0.041200] DMI: innotek GmbH VirtualBox/VirtualBox, BIOS VirtualBox 12/01/2006' },
            { type: 'output', text: '[    0.095120] Hypervisor detected: KVM / VirtualBox Paravirtual HAL' },
            { type: 'output', text: '[    0.185210] mm: 4-level PML4 higher-half mapped 16384 MiB usable DRAM' },
            { type: 'output', text: '[    0.261004] ACPI: Core revision 20230628 · APIC IRQ routing initialized' },
            { type: 'output', text: '[    0.347004] smp: Bringing up secondary CPUs ... 8 cores / 16 threads online' },
            { type: 'output', text: '[    0.412880] pci 0000:00:04.0: VirtualBox Guest Service device 80ee:cafe' },
            { type: 'output', text: '[    0.459120] nvme0: PCIe Gen4 x4 controller online (16 MSI-X queues)' },
            { type: 'output', text: '[    0.464210] scsi host0: ahci · sda: 64 GiB VirtualBox HARDDISK' },
            { type: 'output', text: '[    0.471890] nvme0n1: p1 (512M /boot) p2 (255.5G /)' },
            { type: 'output', text: '[    0.476512] EXT4-fs (sda1): mounted filesystem with ordered data mode' },
            { type: 'output', text: '[    0.481002] nexfs: mounted root volume /dev/nvme0n1p2 with WAL metadata journal' },
            { type: 'output', text: '[    0.488910] e1000 0000:00:03.0 eth0: Link is Up 1000 Mbps Full Duplex' },
            { type: 'emerald', text: '[    0.494510] nexsh: /dev/tty0 active Ubuntu 24.04.1 LTS guest shell ready' }
          ]
        };
      }

      if (cmd === 'lscpu') {
        return {
          subsystem: 'Kernel/HAL',
          lines: [
            { type: 'accent', text: 'Architecture:             x86_64' },
            { type: 'output', text: '  CPU op-mode(s):         32-bit, 64-bit' },
            { type: 'output', text: '  Address sizes:          48 bits physical, 48 bits virtual' },
            { type: 'output', text: '  Byte Order:             Little Endian' },
            { type: 'output', text: 'CPU(s):                   16' },
            { type: 'output', text: '  On-line CPU(s) list:    0-15' },
            { type: 'output', text: 'Vendor ID:                GenuineIntel' },
            { type: 'output', text: '  Model name:             NexCore VirtualBox SMP @ 4.20GHz' },
            { type: 'output', text: '  Thread(s) per core:     2' },
            { type: 'output', text: '  Core(s) per socket:     8' },
            { type: 'output', text: 'Virtualization features:  VT-x' },
            { type: 'output', text: '  Hypervisor vendor:      VirtualBox / KVM' },
            { type: 'output', text: 'Caches (sum of all):' },
            { type: 'output', text: '  L1d / L1i:              256 KiB (8 instances) / 256 KiB (8 instances)' },
            { type: 'output', text: '  L2 / L3:                4 MiB (8 instances) / 32 MiB (1 instance)' },
            { type: 'output', text: 'Flags:                    fpu vme de pse tsc msr pae nx lm avx avx2 smep smap apic hypervisor' }
          ]
        };
      }

      if (cmd === 'lsblk') {
        const jsonMode = args.includes('-J') || args.includes('--json');
        const bytesMode = args.includes('-b') || args.includes('--bytes');
        if (jsonMode) {
          const payload = {
            blockdevices: [
              {
                name: 'sda',
                'maj:min': '8:0',
                rm: false,
                size: bytesMode ? 52076478464 : '48.5G',
                ro: false,
                type: 'disk',
                rota: false,
                model: 'VBOX HARDDISK',
                mountpoints: [null],
                children: [
                  {
                    name: 'sda1',
                    'maj:min': '8:1',
                    rm: false,
                    size: bytesMode ? 51539607552 : '48G',
                    ro: false,
                    type: 'part',
                    rota: false,
                    mountpoints: ['/']
                  },
                  {
                    name: 'sda2',
                    'maj:min': '8:2',
                    rm: false,
                    size: bytesMode ? 536870912 : '512M',
                    ro: false,
                    type: 'part',
                    rota: false,
                    mountpoints: ['/boot/efi']
                  }
                ]
              },
              {
                name: 'nvme0n1',
                'maj:min': '259:0',
                rm: false,
                size: bytesMode ? 274877906944 : '256G',
                ro: false,
                type: 'disk',
                rota: false,
                model: 'NexOS NVMe Gen4 Controller',
                mountpoints: [null],
                children: [
                  {
                    name: 'nvme0n1p1',
                    'maj:min': '259:1',
                    rm: false,
                    size: bytesMode ? 536870912 : '512M',
                    ro: false,
                    type: 'part',
                    rota: false,
                    mountpoints: ['/boot']
                  },
                  {
                    name: 'nvme0n1p2',
                    'maj:min': '259:2',
                    rm: false,
                    size: bytesMode ? 274341036032 : '255.5G',
                    ro: false,
                    type: 'part',
                    rota: false,
                    mountpoints: ['/mnt/nvme']
                  }
                ]
              }
            ]
          };
          return {
            subsystem: 'File System',
            lines: [{ type: 'output', text: JSON.stringify(payload, null, 2) }]
          };
        }

        return {
          subsystem: 'File System',
          lines: [
            { type: 'accent', text: 'NAME        MAJ:MIN RM   SIZE RO TYPE MOUNTPOINTS' },
            { type: 'output', text: 'sda           8:0    0  48.5G  0 disk ' },
            { type: 'output', text: '├─sda1        8:1    0    48G  0 part /' },
            { type: 'output', text: '└─sda2        8:2    0   512M  0 part /boot/efi' },
            { type: 'output', text: 'nvme0n1     259:0    0   256G  0 disk ' },
            { type: 'output', text: '├─nvme0n1p1 259:1    0   512M  0 part /boot' },
            { type: 'output', text: '└─nvme0n1p2 259:2    0 255.5G  0 part /mnt/nvme' }
          ]
        };
      }

      if (cmd === 'fdisk') {
        return {
          subsystem: 'File System',
          lines: [
            { type: 'accent', text: 'Disk /dev/sda: 48.5 GiB, 52076478464 bytes, 101711872 sectors' },
            { type: 'output', text: 'Disk model: VBOX HARDDISK   · Disklabel type: gpt' },
            { type: 'output', text: 'Device       Start       End   Sectors  Size Type' },
            { type: 'output', text: '/dev/sda1     2048 100665343 100663296   48G Linux root (x86-64)' },
            { type: 'output', text: '/dev/sda2  100665344 101711838   1046495  512M EFI System' },
            { type: 'output', text: '' },
            { type: 'accent', text: 'Disk /dev/nvme0n1: 256 GiB, 274877906944 bytes, 536870912 sectors' },
            { type: 'output', text: 'Disk model: NexOS NVMe Gen4 Controller · Disklabel type: gpt' },
            { type: 'output', text: 'Device           Start       End   Sectors   Size Type' },
            { type: 'output', text: '/dev/nvme0n1p1    2048   1050623   1048576   512M EFI System' },
            { type: 'output', text: '/dev/nvme0n1p2 1050624 536868863 535818240 255.5G Linux filesystem' }
          ]
        };
      }

      if (cmd === 'findmnt') {
        return {
          subsystem: 'File System',
          lines: [
            { type: 'accent', text: 'TARGET      SOURCE         FSTYPE OPTIONS' },
            { type: 'output', text: '/           /dev/sda1      ext4   rw,relatime' },
            { type: 'output', text: '├─/boot/efi /dev/sda2      vfat   ro,relatime,fmask=0022' },
            { type: 'output', text: '├─/mnt/nvme /dev/nvme0n1p2 nexfs  rw,relatime,journal=wal' },
            { type: 'output', text: '├─/proc     procfs         procfs rw,nosuid,nodev' },
            { type: 'output', text: '├─/dev      devfs          devfs  rw,nosuid' },
            { type: 'output', text: '└─/tmp      tmpfs          tmpfs  rw,nosuid,nodev' }
          ]
        };
      }

      if (cmd === 'lsmem') {
        return {
          subsystem: 'Memory Manager',
          lines: [
            { type: 'accent', text: 'RANGE                                  SIZE  STATE REMOVABLE  BLOCK' },
            { type: 'output', text: '0x0000000000000000-0x000000007fffffff    2G online       yes   0-15' },
            { type: 'output', text: '0x0000000100000000-0x000000047fffffff   14G online       yes 32-143' },
            { type: 'output', text: '' },
            { type: 'emerald', text: 'Memory block size:       128M' },
            { type: 'output', text: 'Total online memory:      16G' },
            { type: 'output', text: 'Total offline memory:      0B' }
          ]
        };
      }

      if (cmd === 'dpkg') {
        const listMode = args.includes('-l') || args.includes('--list') || args.length === 0;
        if (listMode) {
          const out: { type: 'output' | 'accent'; text: string }[] = [
            { type: 'accent', text: 'Desired=Unknown/Install/Remove/Purge/Hold' },
            { type: 'accent', text: '| Status=Not/Inst/Conf-files/Unpacked/halF-conf/Half-inst/trig-aWait/Trig-pend' },
            { type: 'accent', text: '||/ Name           Version                  Architecture Description' },
            { type: 'output', text: '+++-==============-========================-============-====================================' }
          ];
          for (const pkg of Object.values(installedPkgs).sort((a, b) => a.name.localeCompare(b.name))) {
            out.push({
              type: 'output',
              text: `ii  ${pkg.name.padEnd(14)} ${pkg.version.padEnd(24)} ${pkg.arch.padEnd(12)} ${pkg.summary}`
            });
          }
          return { subsystem: 'File System', lines: out };
        }
        const statusNode = getNodeAt(vfs, '/var/lib/dpkg/status');
        return {
          subsystem: 'File System',
          lines: (statusNode?.content ?? '').split('\n').map((text) => ({ type: 'output' as const, text }))
        };
      }

      if (cmd === 'neofetch') {
        const usedMem = 1536 + processes.reduce((s, p) => s + p.memMiB, 0);
        const pkgCount = Object.keys(installedPkgs).length;
        return {
          subsystem: 'Kernel/HAL',
          lines: [
            { type: 'accent', text: `   _   _            ____   _____    ${env.USER || 'nexos'}@${env.HOSTNAME || 'nexos-vbox'}` },
            { type: 'accent', text: '  | \\ | |          / __ \\ / ____|   ----------------------------------' },
            { type: 'accent', text: '  |  \\| | _____  _| |  | | (___     OS:      Ubuntu 24.04.1 LTS (NexOS v2.4.0)' },
            { type: 'accent', text: '  | . ` |/ _ \\ \\/ / |  | |\\___ \\    Kernel:  6.8.0-45-nexos x86_64' },
            { type: 'accent', text: '  | |\\  |  __/>  <| |__| |____) |   Uptime:  14 days, 03 hours, 18 mins' },
            { type: 'accent', text: `  |_| \\_|\\___/_/\\_\\\\____/|_____/    Packages: ${pkgCount} (dpkg / apt)` },
            { type: 'emerald', text: '                                    Shell:   /bin/nexsh (Ring 3 TTY)' },
            { type: 'emerald', text: `  [VirtualBox Guest · 13-Stage]     Memory:  ${usedMem} MiB / 16384 MiB (PML4)` },
            { type: 'emerald', text: '                                    Disks:   /dev/sda1 (48G, 36G free) + nvme0n1' }
          ]
        };
      }

      // --- ENVIRONMENT, NETWORK & UTILITIES ---
      if (cmd === 'echo') {
        const noNewline = args[0] === '-n';
        const textArgs = noNewline ? args.slice(1) : args;
        return {
          subsystem: 'Kernel/HAL',
          lines: [{ type: 'output', text: textArgs.join(' ') }]
        };
      }

      if (cmd === 'env') {
        return {
          subsystem: 'Process Manager',
          lines: Object.entries(env).map(([k, v]) => ({ type: 'output' as const, text: `${k}=${v}` }))
        };
      }

      if (cmd === 'export') {
        if (args.length === 0) {
          return {
            subsystem: 'Process Manager',
            lines: Object.entries(env).map(([k, v]) => ({ type: 'output' as const, text: `declare -x ${k}="${v}"` }))
          };
        }
        for (const pair of args) {
          const eq = pair.indexOf('=');
          if (eq > 0) {
            const key = pair.slice(0, eq);
            const val = pair.slice(eq + 1);
            env[key] = val;
          }
        }
        return { subsystem: 'Process Manager', lines: [] };
      }

      if (cmd === 'whoami') {
        return { subsystem: 'Process Manager', lines: [{ type: 'output', text: env.USER || 'root' }] };
      }

      if (cmd === 'id') {
        const userName = isSudo ? 'root' : (env.USER || 'nexos');
        const uidLine =
          userName === 'root'
            ? 'uid=0(root) gid=0(root) groups=0(root),4(adm),27(sudo)'
            : `uid=1000(${userName}) gid=1000(${userName}) groups=1000(${userName}),4(adm),24(cdrom),27(sudo),100(users)`;
        return {
          subsystem: 'Process Manager',
          lines: [{ type: 'output', text: uidLine }]
        };
      }

      if (cmd === 'hostname') {
        return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: env.HOSTNAME || 'nexos' }] };
      }

      if (cmd === 'date') {
        return { subsystem: 'Kernel/HAL', lines: [{ type: 'output', text: new Date().toUTCString() }] };
      }

      if (cmd === 'cal') {
        const now = new Date();
        const year = now.getFullYear();
        const month = now.getMonth();
        const monthName = now.toLocaleString('en-US', { month: 'long' });
        const header = `${monthName} ${year}`.padStart(Math.floor((20 + `${monthName} ${year}`.length) / 2));
        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const rows: string[] = [header, 'Su Mo Tu We Th Fr Sa'];
        let line = '   '.repeat(firstDay);
        for (let d = 1; d <= daysInMonth; d++) {
          line += String(d).padStart(2) + ' ';
          if ((firstDay + d) % 7 === 0 || d === daysInMonth) {
            rows.push(line.trimEnd());
            line = '';
          }
        }
        return { subsystem: 'Kernel/HAL', lines: rows.map((text) => ({ type: 'output' as const, text })) };
      }

      if (cmd === 'history') {
        const ordered = [...ctx.history].reverse();
        return {
          subsystem: 'Process Manager',
          lines: ordered.map((item, idx) => ({
            type: 'output',
            text: `${String(idx + 1).padStart(4)}  ${item}`
          }))
        };
      }

      if (cmd === 'man') {
        const lines = getManPage(args[0]);
        if (!lines) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: 'What manual page do you want?' }] };
        }
        return {
          subsystem: 'File System',
          lines: lines.map((text, idx) => ({ type: idx === 0 ? 'accent' : 'output', text }))
        };
      }

      if (cmd === 'which') {
        const target = args[0];
        if (!target) return { subsystem: 'File System', lines: [] };
        if (ALL_MANAGED_BINARIES[target.toLowerCase()] && !isBinaryInstalled(target, installedPkgs)) {
          return { subsystem: 'File System', lines: [{ type: 'error', text: `${target} not found in PATH` }] };
        }
        if (getNodeAt(vfs, `/usr/bin/${target}`)) {
          return { subsystem: 'File System', lines: [{ type: 'output', text: `/usr/bin/${target}` }] };
        }
        if (getNodeAt(vfs, `/bin/${target}`)) {
          return { subsystem: 'File System', lines: [{ type: 'output', text: `/bin/${target}` }] };
        }
        if (getNodeAt(vfs, `/sbin/${target}`)) {
          return { subsystem: 'File System', lines: [{ type: 'output', text: `/sbin/${target}` }] };
        }
        if (TIER1_COMMANDS.includes(target as (typeof TIER1_COMMANDS)[number])) {
          return { subsystem: 'File System', lines: [{ type: 'output', text: `${target}: nexsh built-in command` }] };
        }
        return { subsystem: 'File System', lines: [{ type: 'error', text: `${target} not found in PATH` }] };
      }

      if (cmd === 'ip' || cmd === 'ifconfig') {
        return {
          subsystem: 'Kernel/HAL',
          lines: [
            { type: 'accent', text: '1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 state UNKNOWN' },
            { type: 'output', text: '    inet 127.0.0.1/8 scope host lo' },
            { type: 'accent', text: '2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 state UP' },
            { type: 'output', text: '    link/ether 52:54:00:9e:x0:5a brd ff:ff:ff:ff:ff:ff' },
            { type: 'output', text: '    inet 10.0.2.15/24 brd 10.0.2.255 scope global dynamic eth0' },
            { type: 'output', text: '    inet6 fe80::5054:ff:fe9e:x05a/64 scope link' }
          ]
        };
      }

      if (cmd === 'ping') {
        const host = args.find((a, idx) => !a.startsWith('-') && args[idx - 1] !== '-c') ?? 'localhost';
        const cIdx = args.indexOf('-c');
        const count = cIdx >= 0 && args[cIdx + 1] ? Math.min(6, Math.max(1, parseInt(args[cIdx + 1], 10) || 4)) : 4;
        const out: { type: 'output' | 'accent'; text: string }[] = [
          { type: 'accent', text: `PING ${host} (10.0.2.2) 56(84) bytes of data.` }
        ];
        for (let i = 1; i <= count; i++) {
          const rtt = (0.38 + i * 0.04).toFixed(2);
          out.push({ type: 'output', text: `64 bytes from ${host} (10.0.2.2): icmp_seq=${i} ttl=64 time=${rtt} ms` });
        }
        out.push({ type: 'output', text: `--- ${host} ping statistics ---` });
        out.push({ type: 'output', text: `${count} packets transmitted, ${count} received, 0% packet loss` });
        return { subsystem: 'Kernel/HAL', lines: out };
      }

      if (cmd === 'curl') {
        const headOnly = args.includes('-I') || args.includes('--head');
        const url = args.find((a) => !a.startsWith('-')) ?? 'https://nexos.dev';
        if (headOnly) {
          return {
            subsystem: 'Kernel/HAL',
            lines: [
              { type: 'accent', text: 'HTTP/2 200' },
              { type: 'output', text: 'server: nex-http/2.4' },
              { type: 'output', text: 'content-type: text/html; charset=utf-8' },
              { type: 'output', text: `x-nexos-target: ${url}` },
              { type: 'output', text: 'cache-control: max-age=3600' }
            ]
          };
        }
        return {
          subsystem: 'Kernel/HAL',
          lines: [
            { type: 'output', text: `<!doctype html><html><title>NexOS Endpoint: ${url}</title></html>` }
          ]
        };
      }

      if (cmd === 'panic') {
        return {
          subsystem: 'Kernel/HAL',
          lines: [
            {
              type: 'accent',
              text: 'usage: panic --test   (injects a simulated Ring 0 NMI watchdog fault)'
            }
          ]
        };
      }

      return { subsystem: 'Kernel/HAL', lines: [] };
    };

    const res = runSingle();
    if (isSudo && res.lines.length > 0 && segIdx === 0) {
      // Elevate notice silently or keep clean output
    }
    primarySubsystem = res.subsystem;
    lastLines = res.lines;
    stdinText = res.lines.map((l) => l.text).join('\n');
  }

  // Handle output redirection (> or >>)
  if (redirect) {
    const absTarget = resolveAbsPath(cwd, redirect.target, homeDir);
    const { parent, name } = getParentAndName(vfs, absTarget);
    if (!parent || parent.type !== 'dir' || !parent.children) {
      return {
        fallbackNeeded: false,
        exitCode: 1,
        lines: [{ type: 'error', text: `nexsh: ${redirect.target}: No such directory` }],
        subsystem: 'File System',
        ...(() => {
          const r = stageListForSubsystem('File System');
          return { routedStages: r.stages, routeSummary: r.summary };
        })()
      };
    }
    const existing = parent.children[name];
    if (existing && existing.type === 'dir') {
      return {
        fallbackNeeded: false,
        exitCode: 1,
        lines: [{ type: 'error', text: `nexsh: ${redirect.target}: Is a directory` }],
        subsystem: 'File System',
        ...(() => {
          const r = stageListForSubsystem('File System');
          return { routedStages: r.stages, routeSummary: r.summary };
        })()
      };
    }
    const payload = lastLines
      .filter((l) => l.type !== 'error')
      .map((l) => l.text)
      .join('\n');
    const errorLines = lastLines.filter((l) => l.type === 'error');
    const nextContent =
      redirect.mode === 'append' && existing?.content
        ? `${existing.content}\n${payload}`
        : payload;

    parent.children[name] = {
      name,
      type: 'file',
      perms: existing?.perms ?? '-rw-r--r--',
      owner: existing?.owner ?? (env.USER || 'root'),
      group: existing?.group ?? 'nexfs',
      size: nextContent.length,
      mtime: 'Nov 27 06:18',
      content: nextContent
    };

    const route = stageListForSubsystem('File System');
    return {
      fallbackNeeded: false,
      exitCode: errorLines.length > 0 ? 1 : 0,
      lines: errorLines,
      nextVfs: vfs,
      nextCwd: cwd,
      nextProcesses: processes,
      nextEnv: env,
      subsystem: 'File System',
      routedStages: route.stages,
      routeSummary: `${route.summary} (${redirect.mode === 'append' ? '>>' : '>'} ${redirect.target})`
    };
  }

  const hasError = lastLines.some((l) => l.type === 'error');
  const route = stageListForSubsystem(primarySubsystem);
  return {
    fallbackNeeded: false,
    exitCode: hasError ? 1 : 0,
    lines: lastLines,
    nextVfs: vfs,
    nextCwd: cwd,
    nextProcesses: processes,
    nextEnv: env,
    subsystem: primarySubsystem,
    routedStages: route.stages,
    routeSummary: route.summary
  };
}

export function bumpProcDiskstats(
  vfs: VfsNode,
  readsCompleted: number,
  readsSectors: number,
  writesCompleted: number,
  writesSectors: number,
  ioMs: number
): VfsNode {
  const next = cloneVfs(vfs);
  const dsNode = getNodeAt(next, '/proc/diskstats');
  if (!dsNode || dsNode.type !== 'file') return next;
  const lines = (dsNode.content ?? '').split('\n');
  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 14) return line;
    const devName = cols[2];
    if (devName === 'sda' || devName === 'sda2' || devName === 'nvme0n1' || devName === 'nvme0n1p2') {
      const rComp = (parseInt(cols[3], 10) || 0) + Math.max(0, Math.round(readsCompleted));
      const rSect = (parseInt(cols[5], 10) || 0) + Math.max(0, Math.round(readsSectors));
      const rMs = (parseInt(cols[6], 10) || 0) + Math.max(0, Math.round(ioMs * 0.5));
      const wComp = (parseInt(cols[7], 10) || 0) + Math.max(0, Math.round(writesCompleted));
      const wSect = (parseInt(cols[9], 10) || 0) + Math.max(0, Math.round(writesSectors));
      const wMs = (parseInt(cols[10], 10) || 0) + Math.max(0, Math.round(ioMs * 0.5));
      const totIo = (parseInt(cols[12], 10) || 0) + Math.max(1, Math.round(ioMs));
      const weightedIo = (parseInt(cols[13], 10) || 0) + Math.max(1, Math.round(ioMs));
      const rest = cols.slice(14).join(' ');
      return `${cols[0].padStart(4)} ${cols[1].padStart(7)} ${devName} ${rComp} ${cols[4]} ${rSect} ${rMs} ${wComp} ${cols[8]} ${wSect} ${wMs} 0 ${totIo} ${weightedIo}${rest ? ` ${rest}` : ''}`;
    }
    return line;
  });
  const text = `${updatedLines.filter(Boolean).join('\n')}\n`;
  dsNode.content = text;
  dsNode.size = text.length;
  return next;
}
