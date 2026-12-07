import { WORKFLOW_STAGES } from '../data/nexosData';

export type SubsystemName =
  | 'Process Manager'
  | 'Memory Manager'
  | 'File System'
  | 'Kernel/HAL';

export interface VfsNode {
  name: string;
  type: 'file' | 'dir';
  perms: string;
  owner: string;
  group: string;
  size: number;
  mtime: string;
  content?: string;
  backing?: 'opfs-sparse';
  opfsKey?: string;
  children?: Record<string, VfsNode>;
}

export interface ProcessRow {
  pid: number;
  ppid: number;
  cmd: string;
  ring: 0 | 3;
  state: 'RUNNING' | 'SLEEPING' | 'WAIT_IO';
  cpuPct: number;
  memMiB: number;
  protected?: boolean;
}

export interface InstalledPackageState {
  name: string;
  version: string;
  arch: string;
  summary: string;
  binaries: string[];
  installedAt: string;
}

export const DEFAULT_HOME = '/home/nexos';
export const NEXOS_VM_STORAGE_KEY = 'nexos_virtualbox_vm_state_v1';

export const INITIAL_PROCESSES: ProcessRow[] = [
  { pid: 1, ppid: 0, cmd: '/sbin/nexinit', ring: 3, state: 'SLEEPING', cpuPct: 0.2, memMiB: 24, protected: true },
  { pid: 2, ppid: 1, cmd: '/bin/nexsh --tty=/dev/tty0', ring: 3, state: 'RUNNING', cpuPct: 1.8, memMiB: 48, protected: true },
  { pid: 9, ppid: 0, cmd: '[kworker/nvme0]', ring: 0, state: 'WAIT_IO', cpuPct: 2.4, memMiB: 64, protected: true },
  { pid: 14, ppid: 0, cmd: '[eevdf_sched]', ring: 0, state: 'RUNNING', cpuPct: 3.1, memMiB: 32, protected: true },
  { pid: 28, ppid: 1, cmd: '/usr/bin/nexfsd', ring: 3, state: 'RUNNING', cpuPct: 4.5, memMiB: 384 },
  { pid: 41, ppid: 1, cmd: '/usr/bin/net_ring', ring: 3, state: 'SLEEPING', cpuPct: 2.2, memMiB: 512 }
];

const README_CONTENT = [
  '====================================================================',
  '  NexOS — Modular Hybrid Kernel & Ubuntu 24.04 Guest Shell (v2.4.0)',
  '====================================================================',
  '',
  'Welcome to the NexOS VirtualBox-grade interactive shell (/bin/nexsh).',
  'Every command you execute traverses the exact kernel architecture:',
  '',
  '  [Stage 7] NexOS>_  ->  [Stage 8] User Command Parser',
  '      |-- [Stage 9]  Process Manager (EEVDF Scheduler & TCB)',
  '      |-- [Stage 10] Memory Manager  (4-Level PML4 / Buddy & Slab)',
  '      +-- [Stage 11] File System     (NexFS v2 B+Tree & Page Cache)',
  '  ->  [Stage 12] Kernel Core & HAL  ->  [Stage 13] Hardware Execution',
  '',
  'Try pipes & redirection: cat readme.txt | grep Stage > stages.log',
  'Install Ubuntu packages: sudo apt update && sudo apt install -y fio python3 util-linux'
].join('\n');

const BOOT_LOG_CONTENT = WORKFLOW_STAGES.slice(0, 7)
  .map((s) => `Stage ${String(s.id).padStart(2, '0')} (${s.title}): ${s.bootLog}`)
  .join('\n');

const OS_RELEASE_CONTENT = [
  'PRETTY_NAME="Ubuntu 24.04.1 LTS (NexOS VirtualBox Guest)"',
  'NAME="Ubuntu"',
  'VERSION_ID="24.04"',
  'VERSION="24.04.1 LTS (Noble Numbat)"',
  'VERSION_CODENAME=noble',
  'ID=ubuntu',
  'ID_LIKE=debian',
  'HOME_URL="https://nexos.dev/"',
  'SUPPORT_URL="https://nexos.dev/docs"',
  'UBUNTU_CODENAME=noble'
].join('\n') + '\n';

const SYSLOG_CONTENT = [
  'Dec 06 06:14:58 nexos-vbox kernel: [    0.000000] Linux version 6.8.0-45-nexos (nexos@buildd) (gcc-13.2.0) #45-Ubuntu SMP',
  'Dec 06 06:14:58 nexos-vbox kernel: [    0.041200] DMI: innotek GmbH VirtualBox/VirtualBox, BIOS VirtualBox 12/01/2006',
  'Dec 06 06:14:58 nexos-vbox kernel: [    0.185210] mm: 4-level PML4 higher-half mapped 16384 MiB usable DRAM',
  'Dec 06 06:14:59 nexos-vbox kernel: [    0.347004] smp: APIC brought up 8 cores (16 hardware threads)',
  'Dec 06 06:14:59 nexos-vbox kernel: [    0.459120] nvme0: PCIe Gen4 x4 controller online (16 MSI-X queues)',
  'Dec 06 06:14:59 nexos-vbox kernel: [    0.471890] scsi 0:0:0:0: Direct-Access     VBOX     HARDDISK   1.0  PQ: 0 ANSI: 5',
  'Dec 06 06:14:59 nexos-vbox kernel: [    0.481002] nexfs: mounted root volume /dev/nvme0n1p2 with WAL metadata journal',
  'Dec 06 06:15:00 nexos-vbox systemd[1]: Started systemd-journald.service - Journal Service.',
  'Dec 06 06:15:01 nexos-vbox systemd[1]: Started nexfsd.service - NexFS B+Tree Filesystem Daemon.',
  'Dec 06 06:15:01 nexos-vbox systemd[1]: Started net_ring.service - Zero-Copy Network Ring Service.',
  'Dec 06 06:15:02 nexos-vbox nexinit[1]: /bin/nexsh interactive TTY active on /dev/tty0'
].join('\n') + '\n';

export const BASE_INSTALLED_PACKAGES: Record<string, InstalledPackageState> = {
  'util-linux': {
    name: 'util-linux',
    version: '2.39.3-9ubuntu6',
    arch: 'amd64',
    summary: 'miscellaneous system utilities (lsblk, lscpu, fdisk, findmnt, lsmem, dmesg)',
    binaries: ['lsblk', 'lscpu', 'fdisk', 'findmnt', 'lsmem', 'dmesg'],
    installedAt: '2026-12-06T06:15:00Z'
  },
  gcc: {
    name: 'gcc',
    version: '4:13.2.0-7ubuntu1',
    arch: 'amd64',
    summary: 'GNU C compiler',
    binaries: ['gcc', 'cc'],
    installedAt: '2026-12-06T06:15:00Z'
  },
  neofetch: {
    name: 'neofetch',
    version: '7.1.0-4',
    arch: 'all',
    summary: 'Shows Linux System Information with Distribution Logo',
    binaries: ['neofetch'],
    installedAt: '2026-12-06T06:15:00Z'
  },
  curl: {
    name: 'curl',
    version: '8.5.0-2ubuntu10.4',
    arch: 'amd64',
    summary: 'command line tool for transferring data with URL syntax',
    binaries: ['curl'],
    installedAt: '2026-12-06T06:15:00Z'
  },
  htop: {
    name: 'htop',
    version: '3.3.0-4build1',
    arch: 'amd64',
    summary: 'interactive processes viewer',
    binaries: ['htop'],
    installedAt: '2026-12-06T06:15:00Z'
  },
  tree: {
    name: 'tree',
    version: '2.1.1-2ubuntu3',
    arch: 'amd64',
    summary: 'displays an indented directory tree, in color',
    binaries: ['tree'],
    installedAt: '2026-12-06T06:15:00Z'
  }
};

export function formatDpkgStatusFile(packages: Record<string, InstalledPackageState>): string {
  return (
    Object.values(packages)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((pkg) =>
        [
          `Package: ${pkg.name}`,
          'Status: install ok installed',
          'Priority: optional',
          'Section: utils',
          'Maintainer: NexOS Ubuntu Maintainers <pkg@nexos.dev>',
          `Architecture: ${pkg.arch}`,
          `Version: ${pkg.version}`,
          `Description: ${pkg.summary}`
        ].join('\n')
      )
      .join('\n\n') + '\n'
  );
}

function fileNode(
  name: string,
  content: string,
  perms = '-rw-r--r--',
  owner = 'root',
  group = 'nexfs',
  sizeOverride?: number
): VfsNode {
  return {
    name,
    type: 'file',
    perms,
    owner,
    group,
    size: sizeOverride ?? content.length,
    mtime: 'Dec 06 06:15',
    content
  };
}

function dirNode(
  name: string,
  children: Record<string, VfsNode>,
  perms = 'drwxr-xr-x',
  owner = 'root',
  group = 'nexfs'
): VfsNode {
  return {
    name,
    type: 'dir',
    perms,
    owner,
    group,
    size: 4096,
    mtime: 'Dec 06 06:15',
    children
  };
}

export function createInitialVfs(): VfsNode {
  const rootHomeChildren: Record<string, VfsNode> = {
    'readme.txt': fileNode('readme.txt', README_CONTENT),
    'boot.log': fileNode('boot.log', BOOT_LOG_CONTENT),
    '.nexshrc': fileNode('.nexshrc', 'export PATH=/usr/local/bin:/usr/bin:/bin:/sbin\nexport SHELL=/bin/bash\n')
  };

  const usrBinChildren: Record<string, VfsNode> = {
    nexfsd: fileNode('nexfsd', '[ELF64 NexFS daemon]', '-rwxr-xr-x', 'root', 'nexfs', 180224),
    net_ring: fileNode('net_ring', '[ELF64 network ring service]', '-rwxr-xr-x', 'root', 'nexfs', 110592),
    env: fileNode('env', '[ELF64 binary]', '-rwxr-xr-x', 'root', 'nexfs', 24576),
    wc: fileNode('wc', '[ELF64 binary]', '-rwxr-xr-x', 'root', 'nexfs', 28672),
    apt: fileNode('apt', '[ELF64 Debian APT frontend]', '-rwxr-xr-x', 'root', 'nexfs', 98304),
    dpkg: fileNode('dpkg', '[ELF64 Debian package manager]', '-rwxr-xr-x', 'root', 'nexfs', 262144)
  };

  for (const pkg of Object.values(BASE_INSTALLED_PACKAGES)) {
    for (const bin of pkg.binaries) {
      usrBinChildren[bin] = fileNode(
        bin,
        `[ELF64 binary /usr/bin/${bin} (${pkg.name} ${pkg.version})]`,
        '-rwxr-xr-x',
        'root',
        'root',
        65536
      );
    }
  }

  return dirNode('/', {
    root: dirNode('root', rootHomeChildren),
    home: dirNode('home', {
      nexos: dirNode(
        'nexos',
        {
          'readme.txt': fileNode('readme.txt', README_CONTENT, '-rw-r--r--', 'nexos', 'nexos'),
          'boot.log': fileNode('boot.log', BOOT_LOG_CONTENT, '-rw-r--r--', 'nexos', 'nexos'),
          '.bashrc': fileNode(
            '.bashrc',
            'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\nexport HOME=/home/nexos\n',
            '-rw-r--r--',
            'nexos',
            'nexos'
          )
        },
        'drwxr-xr-x',
        'nexos',
        'nexos'
      )
    }),
    bin: dirNode('bin', {
      bash: fileNode('bash', '[ELF64 GNU Bourne-Again SHell]', '-rwxr-xr-x', 'root', 'root', 1249280),
      nexsh: fileNode('nexsh', '[ELF64 binary /bin/nexsh]', '-rwxr-xr-x', 'root', 'nexfs', 319488),
      ls: fileNode('ls', '[ELF64 binary /bin/ls]', '-rwxr-xr-x', 'root', 'nexfs', 65536),
      cat: fileNode('cat', '[ELF64 binary /bin/cat]', '-rwxr-xr-x', 'root', 'nexfs', 28672),
      ps: fileNode('ps', '[ELF64 binary /bin/ps]', '-rwxr-xr-x', 'root', 'nexfs', 49152),
      free: fileNode('free', '[ELF64 binary /bin/free]', '-rwxr-xr-x', 'root', 'nexfs', 36864),
      grep: fileNode('grep', '[ELF64 binary /bin/grep]', '-rwxr-xr-x', 'root', 'nexfs', 94208),
      dmesg: fileNode('dmesg', '[ELF64 binary /bin/dmesg]', '-rwxr-xr-x', 'root', 'root', 73728)
    }),
    sbin: dirNode('sbin', {
      nexinit: fileNode('nexinit', '[ELF64 PID 1 supervisor]', '-rwxr-xr-x', 'root', 'nexfs', 143360),
      modprobe: fileNode('modprobe', '[ELF64 kernel module loader]', '-rwxr-xr-x', 'root', 'nexfs', 53248),
      fdisk: fileNode('fdisk', '[ELF64 partition table manipulator]', '-rwxr-xr-x', 'root', 'root', 118784)
    }),
    usr: dirNode('usr', {
      bin: dirNode('bin', usrBinChildren)
    }),
    var: dirNode('var', {
      log: dirNode('log', {
        syslog: fileNode('syslog', SYSLOG_CONTENT, '-rw-r-----', 'syslog', 'adm'),
        'dpkg.log': fileNode('dpkg.log', '2026-12-06 06:15:00 startup packages configure\n', '-rw-r--r--', 'root', 'root')
      }),
      lib: dirNode('lib', {
        dpkg: dirNode('dpkg', {
          status: fileNode('status', formatDpkgStatusFile(BASE_INSTALLED_PACKAGES), '-rw-r--r--', 'root', 'root')
        }),
        apt: dirNode('apt', {
          lists: dirNode('lists', {})
        })
      })
    }),
    boot: dirNode('boot', {
      'nexboot.efi': fileNode('nexboot.efi', '[UEFI Stage-2 Bootloader]', '-rwxr-xr-x', 'root', 'nexfs', 524288),
      'nexkrnl.elf': fileNode('nexkrnl.elf', '[ELF64 NexOS Kernel Image]', '-rw-r--r--', 'root', 'nexfs', 5033164),
      'initrd.img': fileNode('initrd.img', '[LZ4 Initial RAM Disk]', '-rw-r--r--', 'root', 'nexfs', 14889779)
    }),
    dev: dirNode('dev', {
      tty0: fileNode('tty0', '', 'crw--w----', 'root', 'devfs', 0),
      sda: fileNode('sda', '', 'brw-rw----', 'root', 'disk', 0),
      nvme0n1: fileNode('nvme0n1', '', 'brw-rw----', 'root', 'devfs', 0),
      fb0: fileNode('fb0', '', 'crw-rw----', 'root', 'devfs', 0),
      null: fileNode('null', '', 'crw-rw-rw-', 'root', 'devfs', 0)
    }),
    etc: dirNode('etc', {
      'os-release': fileNode('os-release', OS_RELEASE_CONTENT),
      'nexos.conf': fileNode(
        'nexos.conf',
        'KERNEL_IMAGE=/boot/nexkrnl.elf\nBOOT_PROTOCOL=NexBoot_v2\nSCHED_POLICY=EEVDF_PREEMPT\nPAGING_MODE=PML4_4LEVEL\nROOT_FS=nexfs_v2\nDEFAULT_SHELL=/bin/nexsh\n'
      ),
      fstab: fileNode(
        'fstab',
        '/dev/sda1       /      ext4    rw,relatime        0 1\n/dev/sda2       /boot/efi vfat ro,relatime        0 2\n/dev/nvme0n1p2  /mnt/nvme nexfs rw,journal=wal    0 2\nprocfs          /proc  procfs  nosuid,nodev       0 0\ndevfs           /dev   devfs   nosuid             0 0\n'
      ),
      hostname: fileNode('hostname', 'nexos-vbox\n'),
      apt: dirNode('apt', {
        'sources.list': fileNode(
          'sources.list',
          'deb http://archive.nexos.dev/ubuntu noble main restricted universe multiverse\ndeb http://security.nexos.dev/ubuntu noble-security main restricted\n'
        )
      })
    }),
    proc: dirNode('proc', {
      meminfo: fileNode(
        'meminfo',
        'MemTotal:       16777216 kB\nMemFree:        13526630 kB\nMemAvailable:   14994636 kB\nBuffers:          245760 kB\nCached:          1499136 kB\nPageTables:        14208 kB\nSlab:             196608 kB\n',
        '-r--r--r--',
        'root',
        'procfs'
      ),
      cpuinfo: fileNode(
        'cpuinfo',
        'processor   : 0..7 (8 Cores / 16 Threads)\nvendor_id   : GenuineIntel\nmodel name  : NexCore VirtualBox x86_64 SMP @ 4.20 GHz\ncache size  : 32768 KB\nflags       : fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ht nx rdtscp lm constant_tsc avx avx2 smep smap hypervisor\n',
        '-r--r--r--',
        'root',
        'procfs'
      ),
      version: fileNode(
        'version',
        'Linux version 6.8.0-45-generic (buildd@lcy02-amd64-044) (x86_64-linux-gnu-gcc-13 (Ubuntu 13.2.0-23ubuntu4) 13.2.0, GNU ld (GNU Binutils for Ubuntu) 2.42) #45-Ubuntu SMP PREEMPT_DYNAMIC Thu Aug 29 14:18:22 UTC 2026\n',
        '-r--r--r--',
        'root',
        'procfs'
      ),
      diskstats: fileNode(
        'diskstats',
        [
          '   8       0 sda 18420 142 1428192 4820 9240 310 812440 2910 0 3810 7730 0 0 0 0 0 0',
          '   8       1 sda1 1120 12 65536 310 140 0 8192 90 0 210 400 0 0 0 0 0 0',
          '   8       2 sda2 17240 130 1362656 4510 9100 310 804248 2820 0 3600 7330 0 0 0 0 0 0',
          ' 259       0 nvme0n1 32140 0 2894120 3120 18420 0 1924800 2210 0 4120 5330 0 0 0 0 0 0',
          ' 259       1 nvme0n1p1 820 0 45056 84 42 0 2048 16 0 70 100 0 0 0 0 0 0',
          ' 259       2 nvme0n1p2 31320 0 2849064 3036 18378 0 1922752 2194 0 4050 5230 0 0 0 0 0 0'
        ].join('\n') + '\n',
        '-r--r--r--',
        'root',
        'procfs'
      ),
      uptime: fileNode('uptime', '1221480.42 9418220.11\n', '-r--r--r--', 'root', 'procfs')
    }),
    sys: dirNode('sys', {
      block: dirNode('block', {
        sda: dirNode('sda', {
          size: fileNode('size', '101711872\n', '-r--r--r--', 'root', 'sysfs'),
          queue: dirNode('queue', {
            rotational: fileNode('rotational', '0\n', '-rw-r--r--', 'root', 'sysfs'),
            logical_block_size: fileNode('logical_block_size', '512\n', '-r--r--r--', 'root', 'sysfs')
          }),
          device: dirNode('device', {
            vendor: fileNode('vendor', 'VBOX    \n', '-r--r--r--', 'root', 'sysfs'),
            model: fileNode('model', 'HARDDISK        \n', '-r--r--r--', 'root', 'sysfs')
          })
        }),
        nvme0n1: dirNode('nvme0n1', {
          size: fileNode('size', '536870912\n', '-r--r--r--', 'root', 'sysfs'),
          queue: dirNode('queue', {
            rotational: fileNode('rotational', '0\n', '-rw-r--r--', 'root', 'sysfs'),
            logical_block_size: fileNode('logical_block_size', '512\n', '-r--r--r--', 'root', 'sysfs')
          })
        })
      }),
      class: dirNode('class', {
        dmi: dirNode('dmi', {
          id: dirNode('id', {
            product_name: fileNode('product_name', 'VirtualBox\n', '-r--r--r--', 'root', 'sysfs'),
            sys_vendor: fileNode('sys_vendor', 'innotek GmbH\n', '-r--r--r--', 'root', 'sysfs'),
            bios_vendor: fileNode('bios_vendor', 'innotek GmbH\n', '-r--r--r--', 'root', 'sysfs'),
            bios_version: fileNode('bios_version', 'VirtualBox\n', '-r--r--r--', 'root', 'sysfs')
          })
        })
      })
    }),
    tmp: dirNode('tmp', {}, 'drwxrwxrwt', 'root', 'root')
  });
}

export const INITIAL_ENV: Record<string, string> = {
  USER: 'nexos',
  LOGNAME: 'nexos',
  HOME: DEFAULT_HOME,
  PWD: DEFAULT_HOME,
  SHELL: '/bin/nexsh',
  HOSTNAME: 'nexos-vbox',
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  TERM: 'xterm-256color',
  LANG: 'C.UTF-8',
  OS: 'Ubuntu 24.04.1 LTS (NexOS v2.4.0-amd64)'
};

export const LARGE_FILE_LOCALSTORAGE_LIMIT = 4 * 1024 * 1024; // 4 MiB cap

export function sanitizeVfsForLocalStorage(node: VfsNode): VfsNode {
  if (node.type === 'file') {
    const contentLen = node.content ? node.content.length : 0;
    const isLarge =
      node.backing === 'opfs-sparse' ||
      node.size > LARGE_FILE_LOCALSTORAGE_LIMIT ||
      contentLen > LARGE_FILE_LOCALSTORAGE_LIMIT;

    if (!isLarge) {
      return { ...node };
    }

    const sizeLabel =
      node.size >= 1024 * 1024 * 1024
        ? `${(node.size / (1024 * 1024 * 1024)).toFixed(2)} GiB`
        : `${(node.size / (1024 * 1024)).toFixed(1)} MiB`;

    return {
      name: node.name,
      type: 'file',
      perms: node.perms,
      owner: node.owner,
      group: node.group,
      size: node.size,
      mtime: node.mtime,
      backing: 'opfs-sparse',
      ...(node.opfsKey ? { opfsKey: node.opfsKey } : {}),
      content: `[NexOS OPFS/Sparse Binary File: ${sizeLabel} (${node.size.toLocaleString()} bytes)${
        node.opfsKey ? ` · opfs=${node.opfsKey}` : ''
      }]`
    };
  }

  const nextChildren: Record<string, VfsNode> = {};
  if (node.children) {
    for (const [k, child] of Object.entries(node.children)) {
      nextChildren[k] = sanitizeVfsForLocalStorage(child);
    }
  }
  return {
    ...node,
    children: nextChildren
  };
}

