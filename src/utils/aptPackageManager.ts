import {
  formatDpkgStatusFile,
  InstalledPackageState,
  VfsNode
} from '../types/osState';

export interface AptCatalogEntry {
  name: string;
  version: string;
  arch: 'amd64' | 'all';
  section: string;
  downloadKb: number;
  installedKb: number;
  deps: string[];
  binaries: string[];
  summary: string;
}

export const APT_CATALOG: Record<string, AptCatalogEntry> = {
  python3: {
    name: 'python3',
    version: '3.12.3-0ubuntu2',
    arch: 'amd64',
    section: 'python',
    downloadKb: 2480,
    installedKb: 8940,
    deps: [],
    binaries: ['python3', 'python'],
    summary: 'interactive high-level object-oriented language (default python3 version)'
  },
  pip: {
    name: 'pip',
    version: '24.0+dfsg-1ubuntu1',
    arch: 'all',
    section: 'python',
    downloadKb: 1320,
    installedKb: 6410,
    deps: ['python3'],
    binaries: ['pip', 'pip3'],
    summary: 'Python package installer (PyPA pip)'
  },
  fio: {
    name: 'fio',
    version: '3.36-1build2',
    arch: 'amd64',
    section: 'utils',
    downloadKb: 618,
    installedKb: 2140,
    deps: [],
    binaries: ['fio'],
    summary: 'flexible I/O tester and NVMe/block storage benchmark tool'
  },
  'util-linux': {
    name: 'util-linux',
    version: '2.39.3-9ubuntu6.2',
    arch: 'amd64',
    section: 'utils',
    downloadKb: 1184,
    installedKb: 4820,
    deps: [],
    binaries: ['lsblk', 'lscpu', 'fdisk', 'findmnt', 'lsmem', 'dmesg'],
    summary: 'miscellaneous system utilities (lsblk, lscpu, fdisk, findmnt, lsmem, dmesg)'
  },
  gcc: {
    name: 'gcc',
    version: '4:13.2.0-7ubuntu1',
    arch: 'amd64',
    section: 'devel',
    downloadKb: 4210,
    installedKb: 16400,
    deps: [],
    binaries: ['gcc', 'cc'],
    summary: 'GNU C compiler'
  },
  'g++': {
    name: 'g++',
    version: '4:13.2.0-7ubuntu1',
    arch: 'amd64',
    section: 'devel',
    downloadKb: 3890,
    installedKb: 14920,
    deps: ['gcc'],
    binaries: ['g++'],
    summary: 'GNU C++ compiler'
  },
  nodejs: {
    name: 'nodejs',
    version: '20.17.0-1nexos1',
    arch: 'amd64',
    section: 'javascript',
    downloadKb: 5140,
    installedKb: 21800,
    deps: [],
    binaries: ['node', 'nodejs', 'npm'],
    summary: 'evented I/O for V8 JavaScript - runtime executable'
  },
  git: {
    name: 'git',
    version: '1:2.43.0-1ubuntu7.1',
    arch: 'amd64',
    section: 'vcs',
    downloadKb: 3670,
    installedKb: 18400,
    deps: [],
    binaries: ['git'],
    summary: 'fast, scalable, distributed revision control system'
  },
  curl: {
    name: 'curl',
    version: '8.5.0-2ubuntu10.4',
    arch: 'amd64',
    section: 'web',
    downloadKb: 224,
    installedKb: 642,
    deps: [],
    binaries: ['curl'],
    summary: 'command line tool for transferring data with URL syntax'
  },
  wget: {
    name: 'wget',
    version: '1.21.4-1ubuntu4.1',
    arch: 'amd64',
    section: 'web',
    downloadKb: 334,
    installedKb: 980,
    deps: [],
    binaries: ['wget'],
    summary: 'retrieves files from the web'
  },
  htop: {
    name: 'htop',
    version: '3.3.0-4build1',
    arch: 'amd64',
    section: 'utils',
    downloadKb: 148,
    installedKb: 420,
    deps: [],
    binaries: ['htop'],
    summary: 'interactive processes viewer'
  },
  neofetch: {
    name: 'neofetch',
    version: '7.1.0-4',
    arch: 'all',
    section: 'utils',
    downloadKb: 79,
    installedKb: 368,
    deps: [],
    binaries: ['neofetch'],
    summary: 'Shows Linux System Information with Distribution Logo'
  },
  'net-tools': {
    name: 'net-tools',
    version: '2.10-0.1ubuntu4',
    arch: 'amd64',
    section: 'net',
    downloadKb: 204,
    installedKb: 840,
    deps: [],
    binaries: ['ifconfig', 'netstat', 'arp', 'route'],
    summary: 'NET-3 networking toolkit (ifconfig, netstat, arp, route)'
  },
  jq: {
    name: 'jq',
    version: '1.7.1-3build1',
    arch: 'amd64',
    section: 'utils',
    downloadKb: 176,
    installedKb: 512,
    deps: [],
    binaries: ['jq'],
    summary: 'lightweight and flexible command-line JSON processor'
  },
  tree: {
    name: 'tree',
    version: '2.1.1-2ubuntu3',
    arch: 'amd64',
    section: 'utils',
    downloadKb: 48,
    installedKb: 128,
    deps: [],
    binaries: ['tree'],
    summary: 'displays an indented directory tree, in color'
  },
  zip: {
    name: 'zip',
    version: '3.0-13build1',
    arch: 'amd64',
    section: 'utils',
    downloadKb: 174,
    installedKb: 540,
    deps: [],
    binaries: ['zip'],
    summary: 'Archiver for .zip files'
  },
  unzip: {
    name: 'unzip',
    version: '6.0-28ubuntu4.1',
    arch: 'amd64',
    section: 'utils',
    downloadKb: 168,
    installedKb: 492,
    deps: [],
    binaries: ['unzip'],
    summary: 'De-archiver for .zip files'
  },
  tmux: {
    name: 'tmux',
    version: '3.4-1build1',
    arch: 'amd64',
    section: 'admin',
    downloadKb: 458,
    installedKb: 1120,
    deps: [],
    binaries: ['tmux'],
    summary: 'terminal multiplexer'
  }
};

const PACKAGE_ALIASES: Record<string, string> = {
  'python3-pip': 'pip',
  pip3: 'pip',
  node: 'nodejs',
  python: 'python3'
};

export const ALL_MANAGED_BINARIES: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const entry of Object.values(APT_CATALOG)) {
    for (const bin of entry.binaries) {
      map[bin] = entry.name;
    }
  }
  return map;
})();

export function normalizePackageName(raw: string): string {
  const clean = raw.trim().toLowerCase();
  return PACKAGE_ALIASES[clean] ?? clean;
}

export function isBinaryInstalled(
  cmdName: string,
  installed: Record<string, InstalledPackageState>
): boolean {
  const pkgName = ALL_MANAGED_BINARIES[cmdName.toLowerCase()];
  if (!pkgName) return true; // Not an apt-managed binary
  return Boolean(installed[pkgName]);
}

export function getPackageForCommand(cmdName: string): string | null {
  return ALL_MANAGED_BINARIES[cmdName.toLowerCase()] ?? null;
}

export function formatUbuntuNotFoundMessage(cmdName: string, pkgName: string): string[] {
  return [
    `Command '${cmdName}' not found, but can be installed with:`,
    `sudo apt install ${pkgName}`
  ];
}

export function formatAptProgressBar(percent: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const totalSlots = 20;
  const filled = Math.round((clamped / 100) * totalSlots);
  const bar = `${'#'.repeat(filled)}${'.'.repeat(totalSlots - filled)}`;
  return `Progress: [${bar}] ${String(clamped).padStart(3, ' ')}%`;
}

export interface AptInstallPlan {
  toInstall: AptCatalogEntry[];
  toUpgrade: AptCatalogEntry[];
  alreadyNewest: string[];
  unknown: string[];
  totalDownloadKb: number;
  totalInstalledKb: number;
}

export function resolveAptInstallPlan(
  rawTargets: string[],
  installed: Record<string, InstalledPackageState>
): AptInstallPlan {
  const toInstallMap = new Map<string, AptCatalogEntry>();
  const toUpgradeMap = new Map<string, AptCatalogEntry>();
  const alreadyNewest: string[] = [];
  const unknown: string[] = [];

  const visit = (pkgName: string, explicit: boolean) => {
    const entry = APT_CATALOG[pkgName];
    if (!entry) {
      if (explicit) unknown.push(pkgName);
      return;
    }
    for (const dep of entry.deps) {
      visit(dep, false);
    }
    const cur = installed[pkgName];
    if (!cur) {
      toInstallMap.set(pkgName, entry);
    } else if (cur.version !== entry.version) {
      toUpgradeMap.set(pkgName, entry);
    } else if (explicit) {
      alreadyNewest.push(pkgName);
    }
  };

  for (const raw of rawTargets) {
    const norm = normalizePackageName(raw);
    visit(norm, true);
  }

  const toInstall = Array.from(toInstallMap.values());
  const toUpgrade = Array.from(toUpgradeMap.values());
  const combined = [...toInstall, ...toUpgrade];
  const totalDownloadKb = combined.reduce((s, p) => s + p.downloadKb, 0);
  const totalInstalledKb = toInstall.reduce((s, p) => s + p.installedKb, 0);

  return {
    toInstall,
    toUpgrade,
    alreadyNewest,
    unknown,
    totalDownloadKb,
    totalInstalledKb
  };
}

export function applyPackagesToVfs(
  vfs: VfsNode,
  installed: Record<string, InstalledPackageState>,
  logNote?: string
): VfsNode {
  const usr = vfs.children?.usr;
  const usrBin = usr?.children?.bin;
  if (usrBin && usrBin.type === 'dir') {
    if (!usrBin.children) usrBin.children = {};
    // Remove any managed binary whose package is not installed
    for (const [binName, ownerPkg] of Object.entries(ALL_MANAGED_BINARIES)) {
      if (!installed[ownerPkg] && usrBin.children[binName]) {
        delete usrBin.children[binName];
      }
    }
    // Register binaries for all installed packages
    for (const pkg of Object.values(installed)) {
      for (const binName of pkg.binaries) {
        const entry = APT_CATALOG[pkg.name];
        const sizeBytes = entry ? Math.max(16384, entry.installedKb * 256) : 65536;
        usrBin.children[binName] = {
          name: binName,
          type: 'file',
          perms: '-rwxr-xr-x',
          owner: 'root',
          group: 'root',
          size: sizeBytes,
          mtime: 'Dec 06 10:38',
          content: `[ELF64 binary /usr/bin/${binName} (${pkg.name} ${pkg.version})]`
        };
      }
    }
  }

  // Update /var/lib/dpkg/status
  const varNode = vfs.children?.var;
  const dpkgDir = varNode?.children?.lib?.children?.dpkg;
  if (dpkgDir?.type === 'dir' && dpkgDir.children) {
    const statusText = formatDpkgStatusFile(installed);
    dpkgDir.children.status = {
      name: 'status',
      type: 'file',
      perms: '-rw-r--r--',
      owner: 'root',
      group: 'root',
      size: statusText.length,
      mtime: 'Dec 06 10:38',
      content: statusText
    };
  }

  // Append to /var/log/dpkg.log if requested
  const logDir = varNode?.children?.log;
  if (logNote && logDir?.type === 'dir' && logDir.children) {
    const prevLog = logDir.children['dpkg.log']?.content ?? '';
    const nextLog = `${prevLog}${logNote}\n`;
    logDir.children['dpkg.log'] = {
      name: 'dpkg.log',
      type: 'file',
      perms: '-rw-r--r--',
      owner: 'root',
      group: 'root',
      size: nextLog.length,
      mtime: 'Dec 06 10:38',
      content: nextLog
    };
  }

  return vfs;
}
