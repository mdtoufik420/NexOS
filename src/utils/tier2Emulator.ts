import { GoogleGenAI, Type } from '@google/genai';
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
import { compileCSource, executeCompiledCProgram } from './cCompilerRunner';
import {
  cloneVfs,
  getNodeAt,
  resolveAbsPath,
  serializeVfsSnapshot,
  tokenizeArgs
} from './posixShell';

export interface Tier2ExecInput {
  command: string;
  cwd: string;
  vfs: VfsNode;
  processes: ProcessRow[];
  env: Record<string, string>;
  stdinText?: string | null;
  installedPackages?: Record<string, InstalledPackageState>;
}

export interface Tier2ExecResult {
  lines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[];
  exitCode: number;
  subsystem: SubsystemName;
  pipelineNote: string;
  engineLabel: 'Tier 2 · Gemini AI Shell' | 'Tier 2 · Built-in Emulator';
  nextVfs?: VfsNode;
  scriptCommands?: string[];
}

function getClientApiKey(): string | undefined {
  if (typeof process !== 'undefined' && process.env && process.env.API_KEY) {
    return process.env.API_KEY;
  }
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  if (metaEnv?.VITE_GEMINI_API_KEY) {
    return metaEnv.VITE_GEMINI_API_KEY;
  }
  return undefined;
}

function getParentAndName(root: VfsNode, absPath: string): { parent: VfsNode | null; name: string } {
  const parts = absPath.split('/').filter(Boolean);
  if (parts.length === 0) return { parent: null, name: '' };
  const name = parts[parts.length - 1];
  const parentPath = `/${parts.slice(0, -1).join('/')}`;
  const parent = getNodeAt(root, parentPath);
  return { parent, name };
}

function evaluateSimpleExpr(expr: string): string | null {
  const clean = expr.trim();
  // Match print(...) or console.log(...)
  const printMatch = clean.match(/^(?:print|console\.log)\((.+)\);?$/);
  const inner = printMatch ? printMatch[1].trim() : clean;

  if (
    (inner.startsWith('"') && inner.endsWith('"')) ||
    (inner.startsWith("'") && inner.endsWith("'"))
  ) {
    return inner.slice(1, -1);
  }

  // Safe numeric arithmetic expression only (digits, spaces, +, -, *, /, %, **, parentheses)
  if (/^[0-9+\-*/%().\s]+$/.test(inner)) {
    try {
      const jsExpr = inner.replace(/\*\*/g, '**');
      const fn = new Function(`"use strict"; return (${jsExpr});`);
      const val = fn();
      if (typeof val === 'number' && Number.isFinite(val)) {
        return String(val);
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function runLocalTier2Emulator(input: Tier2ExecInput): Tier2ExecResult {
  const tokens = tokenizeArgs(input.command, input.env);
  let cmd = tokens[0] ?? '';
  let args = tokens.slice(1);

  if (cmd === 'sudo' && args.length > 0) {
    cmd = args[0];
    args = args.slice(1);
  }

  const lowerCmd = cmd.toLowerCase();
  const homeDir = input.env.HOME || DEFAULT_HOME;
  const installedPkgs = input.installedPackages ?? BASE_INSTALLED_PACKAGES;
  const nextVfs = cloneVfs(input.vfs);

  // Enforce Ubuntu apt package pre-install check
  if (
    input.installedPackages &&
    ALL_MANAGED_BINARIES[lowerCmd] &&
    !isBinaryInstalled(lowerCmd, installedPkgs)
  ) {
    const reqPkg = getPackageForCommand(lowerCmd) ?? lowerCmd;
    const msgLines = formatUbuntuNotFoundMessage(lowerCmd, reqPkg);
    return {
      lines: msgLines.map((text, idx) => ({
        type: idx === 0 ? ('error' as const) : ('accent' as const),
        text
      })),
      exitCode: 127,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> PATH Lookup (-ENOENT: install via apt '${reqPkg}')`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 1. Direct binary or shell script execution: ./binary or /path/to/binary
  if (cmd.startsWith('./') || cmd.startsWith('/')) {
    const abs = resolveAbsPath(input.cwd, cmd, homeDir);
    const node = getNodeAt(nextVfs, abs);
    if (!node) {
      return {
        lines: [{ type: 'error', text: `nexsh: ${cmd}: No such file or directory` }],
        exitCode: 127,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (VFS lookup '${cmd}' -> -ENOENT)`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (node.type === 'dir') {
      return {
        lines: [{ type: 'error', text: `nexsh: ${cmd}: Is a directory` }],
        exitCode: 126,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (VFS '${cmd}' -> -EISDIR)`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (!node.perms.includes('x')) {
      return {
        lines: [{ type: 'error', text: `nexsh: ${cmd}: Permission denied` }],
        exitCode: 126,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (execve '${cmd}' -> -EACCES)`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const content = node.content ?? '';
    const cSourceMarker = '__NEXOS_C_SOURCE__:';
    const cIdx = content.indexOf(cSourceMarker);
    if (cIdx >= 0) {
      const encoded = content.slice(cIdx + cSourceMarker.length).split('\n')[0] ?? '';
      let decoded = '';
      try {
        decoded = decodeURIComponent(encoded);
      } catch {
        decoded = encoded;
      }
      const runResult = executeCompiledCProgram(decoded, args);
      const outLines: Tier2ExecResult['lines'] = runResult.stdoutLines.map((text) => ({
        type: 'output',
        text
      }));
      if (runResult.exitCode !== 0) {
        outLines.push({
          type: 'error',
          text: `[NexOS Ring 3] Process '${node.name}' exited with code ${runResult.exitCode}`
        });
      }
      return {
        lines: outLines,
        exitCode: runResult.exitCode,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (execve ${node.name}, exit=${runResult.exitCode}) -> Stage 12 -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const stdoutMatch = content.match(/__NEXOS_STDOUT__:([^\n]+)/);
    if (stdoutMatch) {
      return {
        lines: [{ type: 'output', text: stdoutMatch[1] }],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (execve ${node.name}) -> Stage 12 -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    // Shell script execution (.sh or text script with +x)
    const rawScriptLines = content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    if (rawScriptLines.length > 0) {
      return {
        lines: [],
        scriptCommands: rawScriptLines,
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (execve /bin/bash ${node.name}) -> Stage 12 -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    return {
      lines: [
        { type: 'emerald', text: `[NexOS Ring 3] Executed ${abs} (${args.join(' ') || 'no args'})` },
        { type: 'output', text: `Process '${node.name}' exited with status 0` }
      ],
      exitCode: 0,
      subsystem: 'Process Manager',
      pipelineNote: `Stage 8 -> Stage 9 (execve ${node.name}) -> Stage 12 -> Stage 13`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 1b. bash / sh script runner: bash run.sh, sh script.sh, or bash -c "..."
  if (lowerCmd === 'bash' || lowerCmd === 'sh') {
    const cIdx = args.indexOf('-c');
    if (cIdx >= 0 && args[cIdx + 1]) {
      return {
        lines: [],
        scriptCommands: [args[cIdx + 1]],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd} -c) -> Stage 12 -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const scriptTarget = args.find((a) => !a.startsWith('-'));
    if (!scriptTarget) {
      return {
        lines: [
          {
            type: 'accent',
            text: `${lowerCmd}: interactive subshell ready (try: ${lowerCmd} <script.sh>)`
          }
        ],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd})`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const abs = resolveAbsPath(input.cwd, scriptTarget, homeDir);
    const node = getNodeAt(nextVfs, abs);
    if (!node) {
      return {
        lines: [{ type: 'error', text: `${lowerCmd}: ${scriptTarget}: No such file or directory` }],
        exitCode: 127,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (${lowerCmd} '${scriptTarget}' -> -ENOENT)`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (node.type === 'dir') {
      return {
        lines: [{ type: 'error', text: `${lowerCmd}: ${scriptTarget}: Is a directory` }],
        exitCode: 126,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (${lowerCmd} '${scriptTarget}' -> -EISDIR)`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const rawScriptLines = (node.content ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    return {
      lines: [],
      scriptCommands: rawScriptLines,
      exitCode: 0,
      subsystem: 'Process Manager',
      pipelineNote: `Stage 8 -> Stage 9 (execve /bin/${lowerCmd} ${node.name}) -> Stage 12 -> Stage 13`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 2. gcc / g++ / clang / cc compiler simulation
  if (lowerCmd === 'gcc' || lowerCmd === 'g++' || lowerCmd === 'clang' || lowerCmd === 'cc') {
    if (args.includes('--version') || args.includes('-v')) {
      return {
        lines: [
          { type: 'accent', text: `${lowerCmd} (NexOS GCC 14.2.0-amd64) 14.2.0` },
          { type: 'output', text: 'Target: x86_64-unknown-nexos-elf' }
        ],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd} --version) -> Stage 12 -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    let outName = 'a.out';
    const srcFiles: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-o' && args[i + 1]) {
        outName = args[++i];
      } else if (!args[i].startsWith('-')) {
        srcFiles.push(args[i]);
      }
    }

    if (srcFiles.length === 0) {
      return {
        lines: [
          { type: 'error', text: `${lowerCmd}: fatal error: no input files` },
          { type: 'error', text: 'compilation terminated.' }
        ],
        exitCode: 1,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (VFS check) -> ${lowerCmd} aborted`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const srcAbs = resolveAbsPath(input.cwd, srcFiles[0], homeDir);
    const srcNode = getNodeAt(nextVfs, srcAbs);
    if (!srcNode || srcNode.type === 'dir') {
      return {
        lines: [
          { type: 'error', text: `${lowerCmd}: error: ${srcFiles[0]}: No such file or directory` },
          { type: 'error', text: `${lowerCmd}: fatal error: no input files` },
          { type: 'error', text: 'compilation terminated.' }
        ],
        exitCode: 1,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (VFS '${srcFiles[0]}' -> -ENOENT)`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const srcText = srcNode.content ?? '';
    const compiled = compileCSource(srcText, srcFiles[0], outName, lowerCmd);
    if (!compiled.ok || !compiled.compiledPayload) {
      return {
        lines: compiled.diagnostics,
        exitCode: 1,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd} syntax check failed) -> Stage 11`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const outAbs = resolveAbsPath(input.cwd, outName, homeDir);
    const { parent, name } = getParentAndName(nextVfs, outAbs);
    if (!parent || parent.type !== 'dir' || !parent.children) {
      return {
        lines: [{ type: 'error', text: `${lowerCmd}: error: cannot open output file ${outName}: No such directory` }],
        exitCode: 1,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (VFS output error)`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    parent.children[name] = {
      name,
      type: 'file',
      perms: '-rwxr-xr-x',
      owner: input.env.USER || 'root',
      group: 'nexfs',
      size: 16840,
      mtime: 'Nov 27 23:16',
      content: compiled.compiledPayload
    };

    return {
      lines: compiled.diagnostics,
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd}) -> Stage 11 (wrote ${outName}) -> Stage 12`,
      engineLabel: 'Tier 2 · Built-in Emulator',
      nextVfs
    };
  }

  // 3. systemctl
  if (lowerCmd === 'systemctl') {
    const action = (args[0] ?? 'list-units').toLowerCase();
    const unit = args[1] ?? 'nexfsd.service';
    const cleanUnit = unit.endsWith('.service') ? unit : `${unit}.service`;

    if (action === 'status') {
      const matchedProc = input.processes.find((p) =>
        p.cmd.toLowerCase().includes(unit.replace('.service', '').toLowerCase())
      );
      const pid = matchedProc?.pid ?? 28;
      const mem = matchedProc?.memMiB ?? 384;
      return {
        lines: [
          { type: 'emerald', text: `● ${cleanUnit} - NexOS ${unit.replace('.service', '')} System Service` },
          { type: 'output', text: `     Loaded: loaded (/etc/systemd/system/${cleanUnit}; enabled; preset: enabled)` },
          { type: 'emerald', text: `     Active: active (running) since Thu 2026-11-27 05:26:14 UTC; 1h 05min ago` },
          { type: 'output', text: `   Main PID: ${pid} (${matchedProc?.cmd ?? `/usr/bin/${unit.replace('.service', '')}`})` },
          { type: 'output', text: `      Tasks: 4 (limit: 4915)` },
          { type: 'output', text: `     Memory: ${mem}.0M` },
          { type: 'output', text: `        CPU: 1.420s` },
          { type: 'output', text: `Nov 27 05:26:14 nexos systemd[1]: Started ${cleanUnit}.` }
        ],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (systemd unit ${cleanUnit}) -> Stage 12 -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    if (action === 'restart' || action === 'start' || action === 'stop' || action === 'reload') {
      return {
        lines: [
          { type: 'emerald', text: `systemd[1]: ${action} ${cleanUnit} completed (status: ${action === 'stop' ? 'inactive' : 'active'}).` }
        ],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (systemctl ${action} ${cleanUnit}) -> Stage 12`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    return {
      lines: [
        { type: 'accent', text: 'UNIT                     LOAD   ACTIVE SUB     DESCRIPTION' },
        { type: 'output', text: 'nexinit.service          loaded active running NexOS PID 1 Supervisor' },
        { type: 'output', text: 'nexfsd.service           loaded active running NexFS B+Tree Filesystem Daemon' },
        { type: 'output', text: 'net_ring.service         loaded active running Zero-Copy Network Ring Service' },
        { type: 'output', text: 'systemd-journald.service loaded active running Kernel Ring & Journal Logger' }
      ],
      exitCode: 0,
      subsystem: 'Process Manager',
      pipelineNote: 'Stage 8 -> Stage 9 (systemctl list-units) -> Stage 12',
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 4. journalctl
  if (lowerCmd === 'journalctl') {
    const uIdx = args.indexOf('-u');
    const unitName = uIdx >= 0 && args[uIdx + 1] ? args[uIdx + 1] : 'kernel';
    return {
      lines: [
        { type: 'accent', text: `-- Journal begins at Thu 2026-11-27 05:26:09 UTC --` },
        { type: 'output', text: `Nov 27 05:26:09 nexos ${unitName}[1]: initialized HAL capability descriptors` },
        { type: 'output', text: `Nov 27 05:26:10 nexos ${unitName}[14]: EEVDF scheduler balanced across 8 SMP cores` },
        { type: 'output', text: `Nov 27 05:26:11 nexos ${unitName}[28]: NexFS WAL metadata checkpoint clean` }
      ],
      exitCode: 0,
      subsystem: 'Kernel/HAL',
      pipelineNote: `Stage 8 -> Stage 12 (journalctl ${unitName}) -> Stage 13`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 5. python3 / python / node / nodejs / pip / pip3 / wget / tmux
  if (lowerCmd === 'python3' || lowerCmd === 'python' || lowerCmd === 'node' || lowerCmd === 'nodejs') {
    const isNode = lowerCmd === 'node' || lowerCmd === 'nodejs';
    if (args.includes('--version') || args.includes('-V') || args.includes('-v') || args.length === 0) {
      return {
        lines: [
          {
            type: 'output',
            text: isNode ? 'v20.17.0' : 'Python 3.12.3'
          }
        ],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd}) -> Stage 12`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    const inlineIdx = args.findIndex((a) => a === '-c' || a === '-e');
    if (inlineIdx >= 0 && args[inlineIdx + 1]) {
      const code = args[inlineIdx + 1];
      const evaluated = evaluateSimpleExpr(code);
      return {
        lines: [
          {
            type: 'output',
            text: evaluated ?? `[${lowerCmd}] executed inline script cleanly (exit 0)`
          }
        ],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd} VM) -> Stage 10 (VMM) -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }

    const scriptFile = args.find((a) => !a.startsWith('-'));
    if (scriptFile) {
      const node = getNodeAt(nextVfs, resolveAbsPath(input.cwd, scriptFile, homeDir));
      if (!node) {
        return {
          lines: [{ type: 'error', text: `${lowerCmd}: can't open file '${scriptFile}': No such file or directory` }],
          exitCode: 2,
          subsystem: 'File System',
          pipelineNote: `Stage 8 -> Stage 11 (VFS '${scriptFile}' -> -ENOENT)`,
          engineLabel: 'Tier 2 · Built-in Emulator'
        };
      }
      const scriptLines = (node.content ?? '').split('\n');
      const evaluatedOut = scriptLines
        .map((l) => evaluateSimpleExpr(l))
        .filter((x): x is string => x !== null);
      return {
        lines:
          evaluatedOut.length > 0
            ? evaluatedOut.map((text) => ({ type: 'output' as const, text }))
            : [{ type: 'output', text: `[${lowerCmd}] executed '${scriptFile}' (exit 0)` }],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: `Stage 8 -> Stage 9 (${lowerCmd} ${scriptFile}) -> Stage 12 -> Stage 13`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
  }

  if (lowerCmd === 'pip' || lowerCmd === 'pip3') {
    const sub = (args[0] ?? 'list').toLowerCase();
    if (sub === '--version' || sub === '-V') {
      return {
        lines: [{ type: 'output', text: 'pip 24.0 from /usr/lib/python3/dist-packages/pip (python 3.12)' }],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: 'Stage 8 -> Stage 9 (pip --version)',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (sub === 'install') {
      const pkg = args.slice(1).find((a) => !a.startsWith('-')) ?? 'requests';
      return {
        lines: [
          { type: 'output', text: `Collecting ${pkg}` },
          { type: 'output', text: `  Downloading ${pkg}-2.32.3-py3-none-any.whl (64 kB)` },
          { type: 'emerald', text: `Successfully installed ${pkg}-2.32.3` }
        ],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (pip install ${pkg})`,
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    return {
      lines: [
        { type: 'accent', text: 'Package    Version' },
        { type: 'output', text: '---------- -------' },
        { type: 'output', text: 'pip        24.0' },
        { type: 'output', text: 'setuptools 68.1.2' },
        { type: 'output', text: 'wheel      0.42.0' }
      ],
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: 'Stage 8 -> Stage 11 (pip list)',
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  if (lowerCmd === 'wget') {
    const url = args.find((a) => !a.startsWith('-'));
    if (!url) {
      return {
        lines: [{ type: 'error', text: 'wget: missing URL' }],
        exitCode: 1,
        subsystem: 'Kernel/HAL',
        pipelineNote: 'Stage 8 -> net_ring (wget missing URL)',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    const oIdx = args.indexOf('-O');
    const targetName =
      (oIdx >= 0 && args[oIdx + 1]) || url.split('/').filter(Boolean).pop() || 'index.html';
    const abs = resolveAbsPath(input.cwd, targetName, homeDir);
    const { parent, name } = getParentAndName(nextVfs, abs);
    const body = `# Downloaded from ${url} via NexOS wget\nstatus=200\nserver=nex-http/2.4\n`;
    if (parent?.type === 'dir' && parent.children) {
      parent.children[name] = {
        name,
        type: 'file',
        perms: '-rw-r--r--',
        owner: input.env.USER || 'nexos',
        group: 'nexfs',
        size: body.length,
        mtime: 'Dec 06 10:40',
        content: body
      };
    }
    return {
      lines: [
        { type: 'output', text: `--2026-12-06 10:40:12--  ${url}` },
        { type: 'output', text: 'Connecting to remote host ... connected.' },
        { type: 'output', text: 'HTTP request sent, awaiting response... 200 OK' },
        { type: 'emerald', text: `‘${targetName}’ saved [${body.length}/${body.length}]` }
      ],
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> Stage 11 (wget wrote ${targetName})`,
      engineLabel: 'Tier 2 · Built-in Emulator',
      nextVfs
    };
  }

  if (lowerCmd === 'tmux') {
    if (args.includes('-V')) {
      return {
        lines: [{ type: 'output', text: 'tmux 3.4' }],
        exitCode: 0,
        subsystem: 'Process Manager',
        pipelineNote: 'Stage 8 -> Stage 9 (tmux -V)',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    return {
      lines: [
        { type: 'accent', text: '0: nexsh (1 windows) [120x36] [attached]' }
      ],
      exitCode: 0,
      subsystem: 'Process Manager',
      pipelineNote: 'Stage 8 -> Stage 9 (tmux)',
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 6. git
  if (lowerCmd === 'git') {
    const sub = (args[0] ?? 'status').toLowerCase();
    if (sub === '--version') {
      return {
        lines: [{ type: 'output', text: 'git version 2.43.0' }],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (git) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (sub === 'init') {
      return {
        lines: [{ type: 'emerald', text: `Initialized empty Git repository in ${input.cwd}/.git/` }],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (git init) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (sub === 'add') {
      return {
        lines: [],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (git add) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (sub === 'commit') {
      const mIdx = args.indexOf('-m');
      const msg = (mIdx >= 0 && args[mIdx + 1]) || 'snapshot';
      return {
        lines: [
          { type: 'emerald', text: `[main 4d8f201] ${msg}` },
          { type: 'output', text: ' 1 file changed, 12 insertions(+)' }
        ],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (git commit) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (sub === 'log') {
      return {
        lines: [
          { type: 'accent', text: 'commit 9a4e71c (HEAD -> main, origin/main)' },
          { type: 'output', text: 'Author: NexOS Core Maintainers <kernel@nexos.dev>' },
          { type: 'output', text: '    sched/eevdf: reduce Ring 0 context switch latency to 380 ns' },
          { type: 'output', text: '' },
          { type: 'accent', text: 'commit 3c18f02' },
          { type: 'output', text: '    fs/nexfs: enable write-ahead metadata journaling on NVMe' }
        ],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (git log) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    if (sub === 'branch') {
      return {
        lines: [
          { type: 'emerald', text: '* main' },
          { type: 'output', text: '  kernel-v2' },
          { type: 'output', text: '  nexfs-wal' }
        ],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (git branch) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    const cwdNode = getNodeAt(nextVfs, input.cwd);
    const files = Object.keys(cwdNode?.children ?? {});
    return {
      lines: [
        { type: 'output', text: 'On branch main' },
        { type: 'output', text: "Your branch is up to date with 'origin/main'." },
        { type: 'output', text: `Tracked workspace entries in ${input.cwd}: ${files.length}` },
        { type: 'emerald', text: 'nothing to commit, working tree clean' }
      ],
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: 'Stage 8 -> Stage 11 (git status) -> Stage 12',
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 7. tar
  if (lowerCmd === 'tar') {
    const flags = args[0] ?? '';
    const archiveName = args.find((a) => a.endsWith('.tar.gz') || a.endsWith('.tar') || a.endsWith('.tgz')) ?? 'archive.tar.gz';
    if (flags.includes('c')) {
      const abs = resolveAbsPath(input.cwd, archiveName);
      const { parent, name } = getParentAndName(nextVfs, abs);
      if (parent?.type === 'dir' && parent.children) {
        parent.children[name] = {
          name,
          type: 'file',
          perms: '-rw-r--r--',
          owner: input.env.USER || 'root',
          group: 'nexfs',
          size: 4096,
          mtime: 'Nov 27 06:31',
          content: `[tar+gzip archive created in ${input.cwd}]`
        };
      }
      return {
        lines: [{ type: 'emerald', text: `tar: created compressed archive '${archiveName}' in ${input.cwd}` }],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: `Stage 8 -> Stage 11 (tar -> ${archiveName}) -> Stage 12`,
        engineLabel: 'Tier 2 · Built-in Emulator',
        nextVfs
      };
    }
    return {
      lines: [
        { type: 'output', text: `./${archiveName}: archived entries verified (gzip stream OK)` }
      ],
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> Stage 11 (tar) -> Stage 12`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 8. apt / apt-get / pkg
  if (lowerCmd === 'apt' || lowerCmd === 'apt-get') {
    const sub = (args[0] ?? 'update').toLowerCase();
    if (sub === 'update') {
      return {
        lines: [
          { type: 'output', text: 'Hit:1 https://pkg.nexos.dev/stable main InRelease' },
          { type: 'output', text: 'Reading package lists... Done' },
          { type: 'emerald', text: 'All core NexOS packages are up to date.' }
        ],
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (apt update) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    const pkg = args.slice(1).find((a) => !a.startsWith('-')) ?? 'build-essential';
    return {
      lines: [
        { type: 'output', text: `Reading package lists... Done` },
        { type: 'output', text: `Selecting previously unselected package ${pkg}.` },
        { type: 'emerald', text: `Setting up ${pkg} (2.4.0-nexos1) ... done.` }
      ],
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> Stage 11 (apt ${sub} ${pkg}) -> Stage 12`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 9. nmap
  if (lowerCmd === 'nmap') {
    const target = args.find((a) => !a.startsWith('-')) ?? '127.0.0.1';
    return {
      lines: [
        { type: 'accent', text: `Starting Nmap 7.95 ( https://nmap.org ) on NexOS` },
        { type: 'output', text: `Nmap scan report for ${target}` },
        { type: 'output', text: 'Host is up (0.00041s latency).' },
        { type: 'output', text: 'PORT    STATE SERVICE' },
        { type: 'emerald', text: '22/tcp  open  ssh' },
        { type: 'emerald', text: '80/tcp  open  http' },
        { type: 'emerald', text: '443/tcp open  https' },
        { type: 'output', text: 'Nmap done: 1 IP address (1 host up) scanned in 0.14 seconds' }
      ],
      exitCode: 0,
      subsystem: 'Kernel/HAL',
      pipelineNote: `Stage 8 -> Stage 12 (net_ring nmap ${target}) -> Stage 13`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 10. Pipe text utilities: sort, uniq, sed, awk
  if (lowerCmd === 'sort' || lowerCmd === 'uniq') {
    let textData = input.stdinText ?? '';
    const fileArg = args.find((a) => !a.startsWith('-'));
    if (fileArg) {
      const node = getNodeAt(nextVfs, resolveAbsPath(input.cwd, fileArg));
      if (!node || node.type === 'dir') {
        return {
          lines: [{ type: 'error', text: `${lowerCmd}: cannot read: ${fileArg}: No such file` }],
          exitCode: 2,
          subsystem: 'File System',
          pipelineNote: `Stage 8 -> Stage 11 (${lowerCmd} error)`,
          engineLabel: 'Tier 2 · Built-in Emulator'
        };
      }
      textData = node.content ?? '';
    }
    const rawLines = textData.split('\n');
    const resultLines =
      lowerCmd === 'sort'
        ? (args.includes('-r') ? [...rawLines].sort().reverse() : [...rawLines].sort())
        : rawLines.filter((line, idx) => idx === 0 || line !== rawLines[idx - 1]);
    return {
      lines: resultLines.map((text) => ({ type: 'output', text })),
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> Stage 11 (${lowerCmd}) -> Stage 12`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  if (lowerCmd === 'sed' || lowerCmd === 'awk') {
    let textData = input.stdinText ?? '';
    const fileArg = args.length >= 2 && !args[args.length - 1].startsWith('-') ? args[args.length - 1] : undefined;
    if (fileArg) {
      const node = getNodeAt(nextVfs, resolveAbsPath(input.cwd, fileArg));
      if (node && node.type === 'file') textData = node.content ?? '';
    }
    const expr = args[0] ?? '';
    if (lowerCmd === 'sed' && expr.startsWith('s/')) {
      const parts = expr.split('/');
      const pat = parts[1] ?? '';
      const rep = parts[2] ?? '';
      const global = (parts[3] ?? '').includes('g');
      const re = new RegExp(pat, global ? 'g' : '');
      const out = textData.split('\n').map((l) => l.replace(re, rep));
      return {
        lines: out.map((text) => ({ type: 'output', text })),
        exitCode: 0,
        subsystem: 'File System',
        pipelineNote: 'Stage 8 -> Stage 11 (sed stream transform) -> Stage 12',
        engineLabel: 'Tier 2 · Built-in Emulator'
      };
    }
    return {
      lines: textData
        .split('\n')
        .filter(Boolean)
        .map((text) => ({ type: 'output', text })),
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> Stage 11 (${lowerCmd}) -> Stage 12`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 11. make / vim / nano / docker
  if (lowerCmd === 'make') {
    return {
      lines: [
        { type: 'accent', text: 'CC      kernel/sched/eevdf.o' },
        { type: 'accent', text: 'CC      kernel/mm/vmm.o' },
        { type: 'accent', text: 'LD      build/nexkrnl.elf' },
        { type: 'emerald', text: 'Build target completed cleanly in 0.42s.' }
      ],
      exitCode: 0,
      subsystem: 'Process Manager',
      pipelineNote: 'Stage 8 -> Stage 9 (make toolchain) -> Stage 11 -> Stage 12',
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  if (lowerCmd === 'vim' || lowerCmd === 'vi' || lowerCmd === 'nano') {
    const file = args[0] ?? 'untitled.txt';
    return {
      lines: [
        { type: 'accent', text: `[${lowerCmd}] Interactive full-screen curses TTY not attached; use 'echo "..." > ${file}' or 'cat ${file}' in nexsh.` }
      ],
      exitCode: 0,
      subsystem: 'File System',
      pipelineNote: `Stage 8 -> Stage 11 (${lowerCmd} ${file}) -> Stage 12`,
      engineLabel: 'Tier 2 · Built-in Emulator'
    };
  }

  // 12. Generic fallback for any other arbitrary Linux command
  return {
    lines: [
      {
        type: 'accent',
        text: `[nexsh] execve("${cmd}", [${args.map((a) => `"${a}"`).join(', ')}]) -> PID ${Math.floor(100 + Math.random() * 800)}`
      },
      {
        type: 'output',
        text: `NexOS Ring 3 runtime dispatched '${cmd}' via Stage 12 Kernel/HAL (exit status 0).`
      }
    ],
    exitCode: 0,
    subsystem: 'Kernel/HAL',
    pipelineNote: `Stage 8 -> Stage 9 (${cmd}) -> Stage 12 (Kernel/HAL) -> Stage 13`,
    engineLabel: 'Tier 2 · Built-in Emulator'
  };
}

export async function executeTier2ClientCommand(
  input: Tier2ExecInput
): Promise<Tier2ExecResult> {
  const firstTokens = tokenizeArgs(input.command, input.env);
  const firstCmd = (firstTokens[0] === 'sudo' ? firstTokens[1] : firstTokens[0]) ?? '';
  const lowerFirst = firstCmd.toLowerCase();

  // Always execute VFS-mutating C compiler, scripts, and managed Linux tools deterministically client-side
  if (
    firstCmd.startsWith('./') ||
    firstCmd.startsWith('/') ||
    [
      'bash',
      'sh',
      'gcc',
      'g++',
      'clang',
      'cc',
      'python3',
      'python',
      'pip',
      'pip3',
      'fio',
      'apt',
      'apt-get',
      'wget',
      'node',
      'nodejs',
      'tmux',
      'git'
    ].includes(lowerFirst)
  ) {
    return runLocalTier2Emulator(input);
  }

  const apiKey = getClientApiKey();

  if (apiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const envLines = Object.entries(input.env)
        .slice(0, 10)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ');

      const systemInstruction = [
        'You are the NexOS v2.4.0-amd64 (/bin/nexsh) kernel shell execution engine.',
        'Return ONLY raw, authentic terminal stdout and/or stderr text inside JSON fields.',
        'NEVER use markdown code fences (no ```) and NEVER include conversational explanations.',
        'Classify the primary subsystem as one of: "Process Manager", "Memory Manager", "File System", or "Kernel/HAL".'
      ].join('\n');

      const prompt = [
        `CWD: ${input.cwd}`,
        `Environment: ${envLines}`,
        `VFS Snapshot:\n${serializeVfsSnapshot(input.vfs, input.cwd)}`,
        input.stdinText ? `Piped STDIN:\n${input.stdinText.slice(0, 1500)}` : '',
        `Command: ${input.command}`
      ]
        .filter(Boolean)
        .join('\n\n');

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              stdout: { type: Type.STRING },
              stderr: { type: Type.STRING },
              exitCode: { type: Type.INTEGER },
              subsystem: { type: Type.STRING },
              pipelineNote: { type: Type.STRING }
            },
            required: ['stdout', 'stderr', 'exitCode', 'subsystem', 'pipelineNote']
          }
        }
      });

      const raw = (response.text ?? '').trim();
      const parsed = JSON.parse(raw) as {
        stdout?: string;
        stderr?: string;
        exitCode?: number;
        subsystem?: string;
        pipelineNote?: string;
      };

      const lines: Tier2ExecResult['lines'] = [];
      if (parsed.stdout) {
        for (const l of parsed.stdout.split('\n')) {
          lines.push({ type: 'output', text: l });
        }
      }
      if (parsed.stderr) {
        for (const l of parsed.stderr.split('\n')) {
          lines.push({ type: 'error', text: l });
        }
      }

      const subsystem: SubsystemName =
        parsed.subsystem === 'Process Manager' ||
        parsed.subsystem === 'Memory Manager' ||
        parsed.subsystem === 'File System' ||
        parsed.subsystem === 'Kernel/HAL'
          ? parsed.subsystem
          : 'Kernel/HAL';

      return {
        lines,
        exitCode: typeof parsed.exitCode === 'number' ? parsed.exitCode : 0,
        subsystem,
        pipelineNote:
          parsed.pipelineNote ||
          `Stage 8 -> ${subsystem} -> Stage 12 (Kernel/HAL) -> Stage 13`,
        engineLabel: 'Tier 2 · Gemini AI Shell'
      };
    } catch {
      // Seamless fallback to rich built-in client-side Linux emulator
    }
  }

  return runLocalTier2Emulator(input);
}
