export type StagePhase = 'Firmware & Boot' | 'Kernel Bring-Up' | 'Userland Shell' | 'Subsystem Dispatch' | 'Execution';

export interface StageCodePreview {
  filePath: string;
  language: 'asm' | 'c';
  code: string;
  lineExplanations: { line: string; explanation: string }[];
}

export interface WorkflowStage {
  id: number;
  title: string;
  subtitle: string;
  phase: StagePhase;
  ring: string;
  memoryAddress: string;
  avgLatency: string;
  summary: string;
  operations: string[];
  structures: { label: string; value: string }[];
  bootLog: string;
  nextStages: number[];
  bidirectionalWith?: number;
  iconKey:
    | 'power'
    | 'bios'
    | 'ram-load'
    | 'kernel-init'
    | 'hardware-init'
    | 'start-shell'
    | 'prompt'
    | 'keyboard'
    | 'process'
    | 'memory'
    | 'filesystem'
    | 'kernel-core'
    | 'execution';
  suggestedCommand?: string;
  codePreview: StageCodePreview;
}

export const WORKFLOW_STAGES: WorkflowStage[] = [
  {
    id: 1,
    title: 'Computer Start',
    subtitle: 'Power / Desktop',
    phase: 'Firmware & Boot',
    ring: 'Hardware Reset',
    memoryAddress: '0xFFFFFFF0',
    avgLatency: '42 ms',
    summary:
      'Power-good signal stabilizes system voltage rails and de-asserts CPU RESET#. The bootstrap processor (BSP) jumps directly to the reset vector in non-volatile SPI flash to begin firmware execution.',
    operations: [
      'Stabilize ATX 12V / 3.3V / VCore voltage regulators',
      'Synchronize crystal oscillator clock domains',
      'Set instruction pointer CS:IP to reset vector 0xFFFFFFF0',
      'Wake bootstrap processor while holding AP cores in SIPI wait'
    ],
    structures: [
      { label: 'Reset Vector', value: '0xFFFFFFF0' },
      { label: 'Initial Mode', value: '16-bit Real Mode' },
      { label: 'Active Core', value: 'BSP #0' }
    ],
    bootLog: '[0.000] PWR_GOOD asserted; BSP #0 jumping to reset vector 0xFFFFFFF0',
    nextStages: [2],
    iconKey: 'power',
    codePreview: {
      filePath: 'arch/x86_64/boot/reset.S',
      language: 'asm',
      code: `; x86_64 CPU Reset Vector at 0xFFFFFFF0 (16-bit Real Mode)
.section .reset_vec, "ax"
.code16
.global _reset_vector

_reset_vector:
    cli                     ; Mask hardware interrupts on cold power-on
    cld                     ; Clear direction flag for string ops
    xor     ax, ax
    mov     ds, ax          ; Zero real-mode data segment
    mov     ss, ax
    mov     sp, 0x7C00      ; Temporary stack below boot sector
    jmp     0x0000:early_boot16`,
      lineExplanations: [
        { line: '0xFFFFFFF0', explanation: 'Hardware-wired CS:IP entry address fetched by BSP #0 from SPI flash.' },
        { line: 'cli / cld', explanation: 'Disables maskable IRQs and clears DF before IDT or stack setup.' },
        { line: 'jmp early_boot16', explanation: 'Hands control out of the 16-byte reset stub into stage-1 firmware init.' }
      ]
    }
  },
  {
    id: 2,
    title: 'Bootloader',
    subtitle: 'BIOS / Boot Screen',
    phase: 'Firmware & Boot',
    ring: 'UEFI / Ring 0',
    memoryAddress: '0x00007C00',
    avgLatency: '185 ms',
    summary:
      'Firmware executes Power-On Self-Test (POST), enumerates PCIe root complexes, and hands control to the NexBoot stage-2 loader, which builds the E820 physical memory map and locates the signed kernel image.',
    operations: [
      'Execute POST diagnostics across DRAM channels and buses',
      'Parse ACPI RSDP/MADT tables and UEFI GOP framebuffer',
      'Verify NexOS ELF64 kernel checksum on ESP partition',
      'Transition CPU from Protected Mode into 64-bit Long Mode'
    ],
    structures: [
      { label: 'Boot Protocol', value: 'NexBoot v2 / Multiboot2' },
      { label: 'Stage-1 Base', value: '0x00007C00' },
      { label: 'Paging Mode', value: '4-Level PML4' }
    ],
    bootLog: '[0.185] NexBoot: POST passed · E820 map ready · Long Mode enabled',
    nextStages: [3, 4],
    iconKey: 'bios',
    codePreview: {
      filePath: 'arch/x86_64/boot/multiboot2.S',
      language: 'asm',
      code: `; Multiboot2 Header + 64-bit Long Mode Transition
.set MB2_MAGIC, 0xE85250D6
.section .multiboot2
    .long MB2_MAGIC
    .long 0                 ; Architecture: i386 protected mode

enable_long_mode:
    in      al, 0x92        ; Fast A20 gate enable
    or      al, 0x02
    out     0x92, al
    lgdt    [gdt64_ptr]     ; Load 64-bit GDT descriptor
    mov     ecx, 0xC0000080 ; IA32_EFER MSR
    rdmsr
    or      eax, (1 << 8)   ; Set IA32_EFER.LME (Long Mode Enable)
    wrmsr
    mov     eax, cr0
    or      eax, (1 << 31)  ; Enable paging (CR0.PG) -> active IA-32e
    mov     cr0, eax
    jmp     0x08:long_mode_entry`,
      lineExplanations: [
        { line: '0xE85250D6', explanation: 'Multiboot2 magic signature scanned in the first 32 KiB of the boot image.' },
        { line: 'out 0x92, al', explanation: 'Unlocks physical address line A20 so memory above 1 MiB is addressable.' },
        { line: 'IA32_EFER.LME + CR0.PG', explanation: 'Activates 4-level PML4 paging and switches CPU into 64-bit Long Mode.' }
      ]
    }
  },
  {
    id: 3,
    title: 'Load Kernel',
    subtitle: 'Kernel / RAM',
    phase: 'Firmware & Boot',
    ring: 'Ring 0',
    memoryAddress: '0xFFFFFFFF80000000',
    avgLatency: '94 ms',
    summary:
      'NexBoot streams the compressed ELF64 kernel binary (`nexkrnl.elf`) and initial RAM disk (`initrd.img`) from NVMe/AHCI storage into higher-half physical RAM and maps virtual kernel segments.',
    operations: [
      'Decompress LZ4-packed kernel .text, .rodata, and .bss segments',
      'Relocate kernel symbols to higher-half base 0xFFFFFFFF80000000',
      'Mount initial RAM filesystem (initrd) in temporary page pool',
      'Pass boot_info_t descriptor pointer in RDI register to kmain()'
    ],
    structures: [
      { label: 'Virtual Base', value: '0xFFFFFFFF80000000' },
      { label: 'Binary Format', value: 'ELF64 Static' },
      { label: 'Initrd Size', value: '14.2 MiB' }
    ],
    bootLog: '[0.279] ELF64 kernel mapped at 0xFFFFFFFF80000000; initrd mounted',
    nextStages: [5],
    iconKey: 'ram-load',
    codePreview: {
      filePath: 'boot/elf64_loader.c',
      language: 'c',
      code: `#include <boot/elf64.h>

uintptr_t elf64_load_kernel(const uint8_t *image) {
    const Elf64_Ehdr *ehdr = (const Elf64_Ehdr *)image;
    if (ehdr->e_ident[0] != 0x7F || ehdr->e_ident[1] != 'E')
        return 0;

    const Elf64_Phdr *phdr = (const Elf64_Phdr *)(image + ehdr->e_phoff);
    for (uint16_t i = 0; i < ehdr->e_phnum; i++) {
        if (phdr[i].p_type != PT_LOAD) continue;
        void *dst = (void *)(uintptr_t)phdr[i].p_paddr;
        memcpy(dst, image + phdr[i].p_offset, phdr[i].p_filesz);
        memset((uint8_t *)dst + phdr[i].p_filesz, 0,
               phdr[i].p_memsz - phdr[i].p_filesz);
    }
    return ehdr->e_entry; // 0xFFFFFFFF80140000 -> kmain
}`,
      lineExplanations: [
        { line: 'Elf64_Ehdr / e_phoff', explanation: 'Validates the ELF64 magic bytes and locates the program header table.' },
        { line: 'PT_LOAD', explanation: 'Copies .text/.rodata/.data segments into physical RAM frames.' },
        { line: 'p_memsz - p_filesz', explanation: 'Zero-initializes the unallocated .bss section before jumping to kmain().' }
      ]
    }
  },
  {
    id: 4,
    title: 'Kernel Initialization',
    subtitle: 'CPU / RAM / Drivers',
    phase: 'Kernel Bring-Up',
    ring: 'Ring 0 (Kernel)',
    memoryAddress: '0xFFFFFFFF80140000',
    avgLatency: '68 ms',
    summary:
      'Kernel entry `kmain()` establishes the Global Descriptor Table (GDT), Interrupt Descriptor Table (IDT), slab allocator, and core driver registry while coordinating device bring-up with the hardware layer.',
    operations: [
      'Install 64-bit GDT segments and 256-vector IDT exception handlers',
      'Initialize buddy frame allocator and kmem_cache slab pools',
      'Register syscall/sysret MSRs for Ring 3 -> Ring 0 transitions',
      'Exchange capability descriptors iteratively with hardware init'
    ],
    structures: [
      { label: 'Page Allocator', value: 'Buddy + Slab' },
      { label: 'Syscall Entry', value: 'IA32_LSTAR MSR' },
      { label: 'Timer Tick', value: '1000 Hz APIC' }
    ],
    bootLog: '[0.347] kmain: GDT/IDT active · buddy allocator managing 16,384 MiB',
    nextStages: [5, 6],
    bidirectionalWith: 5,
    iconKey: 'kernel-init',
    codePreview: {
      filePath: 'kernel/init/kmain.c',
      language: 'c',
      code: `#include <nexos/boot.h>
#include <nexos/gdt.h>
#include <nexos/idt.h>

void kmain(boot_info_t *boot_info) {
    early_serial_init(COM1_PORT, 115200);
    fb_console_init(&boot_info->framebuffer);

    gdt_init_64();          // Kernel CS=0x08, User CS=0x23, TSS
    idt_init_vectors();     // Install 256 Ring 0 exception/IRQ gates
    pmm_buddy_init(boot_info->e820_map, boot_info->e820_count);
    slab_cache_init();

    kprintf("kmain: GDT/IDT active · PMM ready\\n");
    hal_bringup_smp(boot_info->acpi_rsdp);
}`,
      lineExplanations: [
        { line: 'gdt_init_64()', explanation: 'Configures 64-bit code/data descriptors for Ring 0 and Ring 3 plus TSS.' },
        { line: 'idt_init_vectors()', explanation: 'Binds CPU fault handlers (#PF, #GP, #DF) and APIC IRQ vectors.' },
        { line: 'pmm_buddy_init()', explanation: 'Populates power-of-two physical page frame lists from the E820 map.' }
      ]
    }
  },
  {
    id: 5,
    title: 'Initialize Hardware',
    subtitle: 'CPU / Chipset / RAM / Drivers',
    phase: 'Kernel Bring-Up',
    ring: 'Ring 0 (HAL)',
    memoryAddress: '0xFED00000',
    avgLatency: '112 ms',
    summary:
      'Hardware Abstraction Layer probes the chipset, brings secondary SMP cores online via APIC SIPI, configures HPET/TSC timers, and binds NVMe, PS/2-USB HID, and framebuffer drivers.',
    operations: [
      'Enable Local APIC and I/O APIC IRQ routing across SMP cores',
      'Calibrate TSC frequency against HPET reference counter',
      'Probe PCIe bus (BDF scan) and attach AHCI/NVMe block drivers',
      'Report IRQ lines and DMA rings back to Kernel Initialization'
    ],
    structures: [
      { label: 'SMP Topology', value: '8 Cores / 16 Threads' },
      { label: 'APIC Base', value: '0xFEE00000' },
      { label: 'Active Drivers', value: 'NVMe · HID · VirtIO' }
    ],
    bootLog: '[0.459] HAL: 8 SMP cores online · NVMe & HID IRQ vectors bound',
    nextStages: [4, 6],
    bidirectionalWith: 4,
    iconKey: 'hardware-init',
    codePreview: {
      filePath: 'drivers/hal/apic_pci.c',
      language: 'c',
      code: `#include <hal/io.h>
#include <hal/apic.h>

uint32_t pci_cfg_read32(uint8_t bus, uint8_t slot, uint8_t fn, uint8_t off) {
    uint32_t addr = (1U << 31) | ((uint32_t)bus << 16) |
                    ((uint32_t)slot << 11) | ((uint32_t)fn << 8) | (off & 0xFC);
    outl(0xCF8, addr);      // Write PCI configuration address port
    return inl(0xCFC);      // Read 32-bit vendor/device register
}

void lapic_timer_init(uint32_t initial_count) {
    lapic_write(LAPIC_SVR, 0x100 | 0xFF);   // Enable Local APIC
    lapic_write(LAPIC_TDCR, 0x03);          // Divide by 16
    lapic_write(LAPIC_LVT_TIMER, 0x20020);  // Periodic IRQ vector 32
    lapic_write(LAPIC_TICR, initial_count);
}`,
      lineExplanations: [
        { line: 'outl(0xCF8) / inl(0xCFC)', explanation: 'Probes PCIe Configuration Space to discover NVMe, NIC, and GPU BDFs.' },
        { line: 'LAPIC_LVT_TIMER', explanation: 'Programs the per-core APIC timer to fire periodic 1000 Hz preemption ticks.' },
        { line: 'LAPIC_SVR', explanation: 'Activates the Local APIC unit via the Spurious Interrupt Vector Register.' }
      ]
    }
  },
  {
    id: 6,
    title: 'Start Shell',
    subtitle: 'CLI Prompt / Terminal',
    phase: 'Userland Shell',
    ring: 'Ring 3 (Userland)',
    memoryAddress: '0x0000000000401000',
    avgLatency: '31 ms',
    summary:
      'PID 1 (`nexinit`) spawns the root TTY session, opens stdin/stdout/stderr file descriptors, drops privilege level from Ring 0 to Ring 3 via `iretq`, and executes `/bin/nexsh`.',
    operations: [
      'Fork PID 1 init supervisor and mount root NexFS volume',
      'Allocate user-space stack and map `/bin/nexsh` ELF segments',
      'Open `/dev/tty0` virtual console streams (fd 0, 1, 2)',
      'Execute `iretq` into Ring 3 user space and render TTY banner'
    ],
    structures: [
      { label: 'Init PID', value: '1 (/sbin/nexinit)' },
      { label: 'Shell Binary', value: '/bin/nexsh' },
      { label: 'Privilege Ring', value: 'Ring 3 (CPL=3)' }
    ],
    bootLog: '[0.490] nexinit: spawned PID 2 (/bin/nexsh) on /dev/tty0',
    nextStages: [7],
    iconKey: 'start-shell',
    codePreview: {
      filePath: 'kernel/proc/exec_ring3.c',
      language: 'c',
      code: `#include <nexos/proc.h>

__attribute__((noreturn))
void enter_ring3_shell(uintptr_t entry_rip, uintptr_t user_rsp) {
    // Drop privilege from Ring 0 (CS=0x08) to Ring 3 (CS=0x23, SS=0x1B)
    __asm__ volatile (
        "cli\\n\\t"
        "pushq $0x1B\\n\\t"      // User SS (RPL=3)
        "pushq %0\\n\\t"         // User RSP stack top
        "pushq $0x202\\n\\t"     // RFLAGS: IF=1 (enable interrupts in Ring 3)
        "pushq $0x23\\n\\t"      // User CS (RPL=3)
        "pushq %1\\n\\t"         // User RIP (/bin/nexsh _start)
        "iretq\\n\\t"
        : : "r"(user_rsp), "r"(entry_rip) : "memory"
    );
    __builtin_unreachable();
}`,
      lineExplanations: [
        { line: 'CS=0x23 / SS=0x1B', explanation: 'GDT Ring 3 selectors with Request Privilege Level bits (RPL=3) set.' },
        { line: 'RFLAGS $0x202', explanation: 'Re-enables hardware interrupts (IF=1) immediately upon entering userland.' },
        { line: 'iretq', explanation: 'Atomically pops RIP, CS, RFLAGS, RSP, SS and transitions CPU to CPL=3.' }
      ]
    }
  },
  {
    id: 7,
    title: 'NexOS>_',
    subtitle: 'Active Shell Interface',
    phase: 'Userland Shell',
    ring: 'Ring 3 (TTY)',
    memoryAddress: '0x00007FFF00120000',
    avgLatency: '4 ms',
    summary:
      'The interactive NexOS shell prompt (`NexOS>_`) enters an event-driven read-eval-print loop, awaiting keyboard scan-code interrupts from the HID driver ring buffer.',
    operations: [
      'Flush TTY line discipline buffer and render `NexOS>_` prompt',
      'Block shell thread cleanly on `sys_read(STDIN_FILENO)` wait queue',
      'Yield CPU time slices to background kernel worker threads',
      'Wake immediately on IRQ1 / USB-HID keystroke arrival'
    ],
    structures: [
      { label: 'Session TTY', value: '/dev/tty0 (pts/0)' },
      { label: 'Line Mode', value: 'Canonical + Raw' },
      { label: 'Thread State', value: 'WAIT_STDIN' }
    ],
    bootLog: '[0.494] nexsh: prompt ready — awaiting user command input',
    nextStages: [8],
    iconKey: 'prompt',
    suggestedCommand: 'neofetch',
    codePreview: {
      filePath: 'userland/nexsh/main.c',
      language: 'c',
      code: `#include <unistd.h>
#include <sys/wait.h>

int main(void) {
    char line[512];
    char *argv[32];
    for (;;) {
        write(STDOUT_FILENO, "NexOS>_ ", 8);
        ssize_t n = read(STDIN_FILENO, line, sizeof(line) - 1);
        if (n <= 0) continue;
        line[n] = '\\0';

        if (nexsh_tokenize(line, argv, 32) == 0) continue;
        if (nexsh_run_builtin(argv)) continue;

        pid_t pid = fork();
        if (pid == 0) execve(argv[0], argv, environ);
        else waitpid(pid, NULL, 0);
    }
}`,
      lineExplanations: [
        { line: 'read(STDIN_FILENO)', explanation: 'Blocks the Ring 3 shell thread cleanly in WAIT_STDIN until TTY input arrives.' },
        { line: 'nexsh_tokenize()', explanation: 'Splits raw TTY characters into POSIX argv[] tokens and pipe chains.' },
        { line: 'fork() / execve()', explanation: 'Clones the shell task and loads ELF64 user utilities in isolated memory.' }
      ]
    }
  },
  {
    id: 8,
    title: 'User Command',
    subtitle: 'Keyboard / Typing',
    phase: 'Userland Shell',
    ring: 'Ring 3 -> Syscall',
    memoryAddress: '0x00007FFF00124800',
    avgLatency: '1.8 ms',
    summary:
      'User input is tokenized into an executable command and argument vector (`argv`), resolving paths and dispatching parallel system calls into Process, Memory, and File System managers.',
    operations: [
      'Decode HID scan codes into UTF-8 command tokens',
      'Resolve binary path via `$PATH` (`/bin`, `/usr/bin`)',
      'Dispatch `sys_fork` / `sys_execve` toward Process Manager',
      'Coordinate page allocation and VFS lookup in parallel'
    ],
    structures: [
      { label: 'Parser', value: 'nexsh AST Lexer' },
      { label: 'Dispatch Mode', value: '3-Way Syscall' },
      { label: 'Target Subsystems', value: 'Proc · Mem · VFS' }
    ],
    bootLog: '[0.512] nexsh: parsed command -> dispatching to Proc, Mem, VFS',
    nextStages: [9, 10, 11],
    iconKey: 'keyboard',
    suggestedCommand: 'boot --trace',
    codePreview: {
      filePath: 'drivers/input/ps2_kbd.c',
      language: 'c',
      code: `#include <hal/io.h>
#include <nexos/tty.h>

void irq1_keyboard_handler(struct interrupt_frame *frame) {
    (void)frame;
    uint8_t scancode = inb(0x60);   // Read PS/2 data port
    if (scancode & 0x80) {
        kbd_handle_release(scancode & 0x7F);
    } else {
        char ascii = kbd_set1_to_ascii[scancode];
        if (ascii != 0) {
            tty_ring_push(&tty0_rx_buf, ascii);
            waitqueue_wake(&tty0_waiters);
        }
    }
    lapic_send_eoi();
}`,
      lineExplanations: [
        { line: 'inb(0x60)', explanation: 'Reads the hardware keyboard controller scan code on IRQ1.' },
        { line: 'scancode & 0x80', explanation: 'Distinguishes key-release break codes from key-press make codes.' },
        { line: 'tty_ring_push()', explanation: 'Enqueues decoded ASCII into the TTY ring buffer and wakes nexsh.' }
      ]
    }
  },
  {
    id: 9,
    title: 'Process Manager',
    subtitle: 'Task Manager / Processes',
    phase: 'Subsystem Dispatch',
    ring: 'Ring 0 (Scheduler)',
    memoryAddress: '0xFFFFFFFF80420000',
    avgLatency: '0.4 ms',
    summary:
      'Preemptive EEVDF-inspired scheduler allocates a Task Control Block (TCB), assigns a unique PID, sets scheduling priority, and queues the runnable task onto an available CPU core.',
    operations: [
      'Allocate `task_struct` with PID, PPID, and saved CPU registers',
      'Clone parent credentials and open file descriptor table',
      'Insert runnable thread into per-CPU red-black runqueue',
      'Forward scheduling context switch request to Kernel Core'
    ],
    structures: [
      { label: 'Scheduler', value: 'Preemptive EEVDF' },
      { label: 'Quantum Slice', value: '4.0 ms' },
      { label: 'Context Cost', value: '380 ns' }
    ],
    bootLog: '[0.513] sched: allocated TCB and queued runnable task on CPU#0',
    nextStages: [12],
    iconKey: 'process',
    suggestedCommand: 'ps',
    codePreview: {
      filePath: 'kernel/sched/eevdf.c',
      language: 'c',
      code: `#include <nexos/sched.h>

struct task_struct *pick_next_entity(struct rq *rq, uint64_t delta_ns) {
    struct sched_entity *curr = rq->curr;
    curr->vruntime += (delta_ns * NICE_0_WEIGHT) / curr->weight;

    struct sched_entity *best = NULL;
    for (struct rb_node *n = rb_first(&rq->timeline); n; n = rb_next(n)) {
        struct sched_entity *se = rb_entry(n, struct sched_entity, node);
        if (!entity_is_eligible(rq, se)) continue;
        if (!best || se->vdeadline < best->vdeadline)
            best = se;
    }
    return best ? container_of(best, struct task_struct, se) : rq->idle;
}`,
      lineExplanations: [
        { line: 'curr->vruntime += ...', explanation: 'Scales elapsed CPU nanoseconds inversely by task nice weight.' },
        { line: 'entity_is_eligible()', explanation: 'Filters runqueue candidates whose lag >= 0 to guarantee fairness.' },
        { line: 'se->vdeadline', explanation: 'Selects the eligible task with the earliest virtual deadline (380 ns switch).' }
      ]
    }
  },
  {
    id: 10,
    title: 'Memory Manager',
    subtitle: 'RAM Modules / Usage',
    phase: 'Subsystem Dispatch',
    ring: 'Ring 0 (VMM)',
    memoryAddress: '0xFFFFFFFF80680000',
    avgLatency: '0.6 ms',
    summary:
      'Virtual Memory Manager constructs isolated 4-level page tables (CR3), enforces NX/RWX page permissions, and satisfies copy-on-write (CoW) and demand-paged heap allocations.',
    operations: [
      'Allocate private PML4 page directory for address-space isolation',
      'Map ELF `.text` (RX), `.rodata` (R), and `.data`/heap (RW+NX)',
      'Reserve 4 KiB physical frames from buddy allocator on page fault',
      'Synchronize TLB shootdowns across SMP cores via Kernel HAL'
    ],
    structures: [
      { label: 'Page Size', value: '4 KiB / 2 MiB' },
      { label: 'Protection', value: 'NX · SMEP · SMAP' },
      { label: 'CoW Policy', value: 'Lazy Demand Paging' }
    ],
    bootLog: '[0.514] vmm: mapped isolated PML4 page tables with NX protection',
    nextStages: [12],
    iconKey: 'memory',
    suggestedCommand: 'free -m',
    codePreview: {
      filePath: 'kernel/mm/vmm_pml4.c',
      language: 'c',
      code: `#include <nexos/vmm.h>

int vmm_map_page(pml4_t *pml4, uint64_t va, uint64_t pa, uint64_t flags) {
    uint64_t *pdpt = vmm_next_table(pml4, (va >> 39) & 0x1FF, flags);
    uint64_t *pd   = vmm_next_table(pdpt, (va >> 30) & 0x1FF, flags);
    uint64_t *pt   = vmm_next_table(pd,   (va >> 21) & 0x1FF, flags);
    if (!pt) return -ENOMEM;

    size_t pt_idx = (va >> 12) & 0x1FF;
    pt[pt_idx] = (pa & ~0xFFFULL) | flags | PTE_PRESENT;
    __asm__ volatile ("invlpg (%0)" : : "r"(va) : "memory");
    return 0;
}`,
      lineExplanations: [
        { line: '(va >> 39/30/21/12) & 0x1FF', explanation: 'Extracts the four 9-bit page table indices across PML4 -> PDPT -> PD -> PT.' },
        { line: 'pt[pt_idx] = ...', explanation: 'Writes the 4 KiB physical frame address with NX/User/Writable protection bits.' },
        { line: 'invlpg (%0)', explanation: 'Invalidates stale TLB entries for the modified virtual page address.' }
      ]
    }
  },
  {
    id: 11,
    title: 'File System',
    subtitle: 'Folders / Disk Drive',
    phase: 'Subsystem Dispatch',
    ring: 'Ring 0 (NexFS)',
    memoryAddress: '0xFFFFFFFF80910000',
    avgLatency: '1.2 ms',
    summary:
      'NexFS Virtual File System traverses the dentry and inode caches, resolves path permissions, reads target binary/data blocks through the page cache, and schedules NVMe I/O.',
    operations: [
      'Walk VFS dentry cache from root `/` to target path inode',
      'Validate UID/GID POSIX mode bits and file lock descriptors',
      'Check page cache before queuing DMA block read requests',
      'Submit block scatter-gather lists down to Kernel Core / HAL'
    ],
    structures: [
      { label: 'Filesystem', value: 'NexFS v2 (B+Tree)' },
      { label: 'Block Size', value: '4096 Bytes' },
      { label: 'Journal Mode', value: 'Metadata Write-Ahead' }
    ],
    bootLog: '[0.515] nexfs: resolved inode & queued cached block read to HAL',
    nextStages: [12],
    iconKey: 'filesystem',
    suggestedCommand: 'cat readme.txt',
    codePreview: {
      filePath: 'kernel/fs/vfs.c',
      language: 'c',
      code: `#include <nexos/vfs.h>

struct file *vfs_open(const char *path, int flags, mode_t mode) {
    struct dentry *cur = (path[0] == '/') ? vfs_root : current->cwd;
    char seg[NAME_MAX + 1];

    while (vfs_next_component(&path, seg)) {
        if (cur->d_mnt_root) cur = cur->d_mnt_root; // Cross mount point
        cur = dentry_lookup(cur, seg);
        if (!cur || !cur->d_inode) return ERR_PTR(-ENOENT);
    }
    if (!vfs_check_perm(cur->d_inode, flags))
        return ERR_PTR(-EACCES);

    return vfs_alloc_file(cur->d_inode, flags, mode);
}`,
      lineExplanations: [
        { line: 'cur->d_mnt_root', explanation: 'Crosses mounted filesystem boundaries such as /proc or /dev seamlessly.' },
        { line: 'dentry_lookup()', explanation: 'Resolves each path component against the LRU hash cache or B+Tree inode.' },
        { line: 'vfs_check_perm()', explanation: 'Verifies POSIX UID/GID read/write/exec bits before allocating struct file.' }
      ]
    }
  },
  {
    id: 12,
    title: 'Kernel',
    subtitle: 'System Core / HAL',
    phase: 'Execution',
    ring: 'Ring 0 (Core)',
    memoryAddress: '0xFFFFFFFF80001000',
    avgLatency: '0.2 ms',
    summary:
      'The unified Kernel Core and Hardware Abstraction Layer arbitrate outputs from Process, Memory, and File System managers, translating validated syscalls into privileged hardware instructions.',
    operations: [
      'Arbitrate IPC messages, IRQ locks, and DMA buffer ownership',
      'Load target CR3 page table base and switch kernel stack',
      'Program MMIO / Port I/O registers on NVMe, GPU, and TTY controllers',
      'Dispatch execution frame directly to physical CPU & peripherals'
    ],
    structures: [
      { label: 'Architecture', value: 'Hybrid Modular Core' },
      { label: 'IPC Bus', value: 'Zero-Copy Ring' },
      { label: 'HAL Targets', value: 'x86_64 · RISC-V' }
    ],
    bootLog: '[0.516] kernel: unified Proc/VMM/VFS frame -> dispatching to HAL',
    nextStages: [13],
    iconKey: 'kernel-core',
    suggestedCommand: 'dmesg',
    codePreview: {
      filePath: 'kernel/arch/syscall_entry.S',
      language: 'asm',
      code: `; IA32_LSTAR SYSCALL Entry Point (Ring 3 -> Ring 0)
.global syscall_entry
syscall_entry:
    swapgs                  ; Access per-CPU kernel GS scratchpad
    mov     %rsp, %gs:0x10  ; Save user RSP
    mov     %gs:0x08, %rsp  ; Switch to Ring 0 kernel stack
    push    %rcx            ; Save user return RIP
    push    %r11            ; Save user RFLAGS
    cmp     $NR_SYSCALLS, %rax
    jae     .Lbad_syscall
    call    *sys_call_table(,%rax,8)
    pop     %r11
    pop     %rcx
    mov     %gs:0x10, %rsp
    swapgs
    sysretq                 ; Return to Ring 3 with result in RAX`,
      lineExplanations: [
        { line: 'swapgs / %gs:0x08', explanation: 'Safely swaps user RSP for the private per-CPU Ring 0 kernel stack.' },
        { line: 'push %rcx / %r11', explanation: 'Preserves hardware-saved return RIP and RFLAGS across nested calls.' },
        { line: 'sys_call_table(,%rax,8)', explanation: 'Dispatches the validated syscall number and returns to Ring 3 via sysretq.' }
      ]
    }
  },
  {
    id: 13,
    title: 'Hardware Execution',
    subtitle: 'Laptop / Resources / Execution',
    phase: 'Execution',
    ring: 'Physical Silicon',
    memoryAddress: 'MMIO / ALU',
    avgLatency: '0.1 ms',
    summary:
      'Physical CPU cores, DRAM controllers, NVMe flash, and display pipelines execute the scheduled instructions at full native speed and stream completion interrupts back up to the shell.',
    operations: [
      'Retire decoded x86_64 instructions across out-of-order ALU pipelines',
      'Commit DMA transfers between NVMe controller and DRAM banks',
      'Render terminal glyph output to linear framebuffer scanout',
      'Raise completion IRQ when syscall finishes and return to Ring 3'
    ],
    structures: [
      { label: 'Execution Mode', value: 'Native Silicon' },
      { label: 'Bus Fabric', value: 'PCIe Gen4 / DDR5' },
      { label: 'Cycle Status', value: 'Completed -> TTY' }
    ],
    bootLog: '[0.517] hw_exec: instructions retired on silicon; output flushed to TTY',
    nextStages: [],
    iconKey: 'execution',
    suggestedCommand: 'uptime',
    codePreview: {
      filePath: 'drivers/hal/dma_mmio.c',
      language: 'c',
      code: `#include <hal/mmio.h>

void nvme_submit_dma(volatile struct nvme_sq *sq, const dma_cmd_t *cmd) {
    uint16_t tail = sq->tail;
    sq->ring[tail] = *cmd;          // Write 64B command descriptor to DMA ring

    // Ensure descriptor RAM writes are globally visible before doorbell
    __asm__ volatile ("mfence" ::: "memory");

    sq->tail = (tail + 1) % sq->depth;
    mmio_write32(sq->doorbell_reg, sq->tail); // Trigger hardware DMA engine
}`,
      lineExplanations: [
        { line: 'sq->ring[tail] = *cmd', explanation: 'Populates a 64-byte NVMe submission descriptor in DMA-coherent RAM.' },
        { line: 'mfence', explanation: 'Enforces strict memory ordering so silicon never reads half-written descriptors.' },
        { line: 'mmio_write32(doorbell)', explanation: 'Notifies the PCIe device controller over MMIO to execute the DMA transfer.' }
      ]
    }
  }
];

export interface SystemModuleSpec {
  id: 'process' | 'memory' | 'filesystem' | 'hal';
  name: string;
  subtitle: string;
  stageRef: number;
  summary: string;
  highlights: string[];
  metrics: { label: string; value: string; note: string }[];
  sourceFile: string;
  codeExcerpt: string;
}

export const SYSTEM_MODULES: SystemModuleSpec[] = [
  {
    id: 'process',
    name: 'Process Manager',
    subtitle: 'Preemptive EEVDF Scheduler & IPC',
    stageRef: 9,
    summary:
      'Coordinates thread lifecycles across symmetric multi-processing cores using an Earliest Eligible Virtual Deadline First runqueue with lock-free per-CPU work stealing.',
    highlights: [
      'Per-CPU red-black tree runqueues eliminate global scheduler lock contention',
      '380 ns Ring 0 context switch preserving FPU/AVX state lazily via XSAVE',
      'Wait queues for blocking I/O (`WAIT_STDIN`, `WAIT_BLK`) with zero busy-polling'
    ],
    metrics: [
      { label: 'Context Switch', value: '380 ns', note: 'Measured on x86_64' },
      { label: 'Max Tasks', value: '65,536', note: 'Dynamic PID bitmap' },
      { label: 'Timer Tick', value: '1000 Hz', note: 'Tickless idle supported' },
      { label: 'IPC Throughput', value: '4.2M msg/s', note: 'Shared ring buffers' }
    ],
    sourceFile: 'kernel/sched/eevdf.c',
    codeExcerpt: `struct task_struct *sched_pick_next(struct rq *rq) {
  struct sched_entity *se = rb_first_cached(&rq->timeline);
  if (!se || !entity_eligible(rq, se)) {
    return rq->idle_task;
  }
  return container_of(se, struct task_struct, se);
}`
  },
  {
    id: 'memory',
    name: 'Memory Manager',
    subtitle: '4-Level Paging, Buddy & Slab Allocator',
    stageRef: 10,
    summary:
      'Provides strict virtual address-space isolation between userland processes and the higher-half kernel, combining power-of-two physical frame allocation with zero-fragmentation kernel object slabs.',
    highlights: [
      'Hardware-enforced NX (No-Execute), SMEP, and SMAP memory protection bits',
      'Copy-on-Write (`fork`) shares read-only pages until first write fault',
      '2 MiB huge-page promotion for high-throughput framebuffers and DMA pools'
    ],
    metrics: [
      { label: 'Page Granularity', value: '4 KiB', note: '2 MiB / 1 GiB huge' },
      { label: 'Kernel Base', value: '0xFFFF8000...', note: 'Higher-half split' },
      { label: 'Slab Overhead', value: '< 1.8%', note: 'Magazine-cached' },
      { label: 'CoW Fault Time', value: '1.1 µs', note: 'Zeroed frame pool' }
    ],
    sourceFile: 'kernel/mm/vmm.c',
    codeExcerpt: `int vmm_map_page(pml4_t *root, virt_t va, phys_t pa, uint64_t flags) {
  pte_t *pte = vmm_walk_or_alloc(root, va, flags & VMM_USER);
  if (!pte) return -ENOMEM;
  *pte = (pa & PAGE_MASK) | flags | PTE_PRESENT;
  invlpg(va);
  return 0;
}`
  },
  {
    id: 'filesystem',
    name: 'NexFS File System',
    subtitle: 'B+Tree Virtual File System & Page Cache',
    stageRef: 11,
    summary:
      'A crash-consistent, extent-based filesystem anchored behind a unified VFS layer supporting virtual pseudo-filesystems (`/proc`, `/dev`) alongside NVMe block storage.',
    highlights: [
      'Copy-on-write metadata B+Tree with write-ahead intent journaling',
      'Unified radix-tree page cache shared across VFS reads and `mmap`',
      'Sub-millisecond dentry lookup hash table for rapid command resolution'
    ],
    metrics: [
      { label: 'Block Size', value: '4,096 B', note: 'Extent-aligned' },
      { label: 'Dentry Hit Rate', value: '98.4%', note: 'LRU hash cache' },
      { label: 'Max File Size', value: '16 TiB', note: '64-bit extents' },
      { label: 'Journal Sync', value: '0.9 ms', note: 'NVMe FUA barrier' }
    ],
    sourceFile: 'kernel/fs/vfs.c',
    codeExcerpt: `ssize_t vfs_read(struct file *fp, void *buf, size_t len) {
  if (!fp || !(fp->mode & FMODE_READ)) return -EBADF;
  if (!fp->f_ops->read) return -EINVAL;
  return fp->f_ops->read(fp, buf, len, &fp->offset);
}`
  },
  {
    id: 'hal',
    name: 'Kernel Core & HAL',
    subtitle: 'Hardware Abstraction Layer & Interrupts',
    stageRef: 12,
    summary:
      'Isolates architecture-specific register programming, APIC interrupt routing, and PCIe DMA setup behind a clean capability interface so upper subsystems remain portable.',
    highlights: [
      'Unified IRQ dispatcher with MSI-X multi-queue support for NVMe and NICs',
      'Architecture-neutral bus interface targeting x86_64 and RISC-V Sv48',
      'Deterministic panic guard and ring-buffered kernel log (`dmesg`)'
    ],
    metrics: [
      { label: 'IRQ Latency', value: '290 ns', note: 'APIC fast-EOI path' },
      { label: 'Syscall ABI', value: '64 vectors', note: 'Register-passed' },
      { label: 'Targets', value: 'x86_64 · RV64', note: 'Modular HAL' },
      { label: 'Ring Buffer', value: '256 KiB', note: 'Lockless klog' }
    ],
    sourceFile: 'kernel/hal/apic.c',
    codeExcerpt: `void hal_irq_dispatch(struct interrupt_frame *frame) {
  uint8_t vec = (uint8_t)frame->vector;
  if (irq_handlers[vec]) {
    irq_handlers[vec](frame);
  }
  lapic_send_eoi();
}`
  }
];

export interface DocSection {
  id: string;
  title: string;
  summary: string;
  details: { label: string; value: string }[];
  snippetTitle: string;
  snippet: string;
}

export const DOC_SECTIONS: DocSection[] = [
  {
    id: 'build',
    title: 'Build & QEMU Boot',
    summary: 'Cross-compile the x86_64 freestanding ELF64 kernel and launch inside QEMU with serial telemetry.',
    details: [
      { label: 'Toolchain', value: 'clang-19 / lld / nasm' },
      { label: 'Target Triple', value: 'x86_64-unknown-none-elf' },
      { label: 'ISO Image', value: 'build/nexos-x86_64.iso' }
    ],
    snippetTitle: 'Build & Run Commands',
    snippet: `git clone https://github.com/nexos-kernel/nexos.git
cd nexos
make toolchain-check && make iso -j$(nproc)
qemu-system-x86_64 -cdrom build/nexos-x86_64.iso -m 2G -smp 4 -serial stdio`
  },
  {
    id: 'syscalls',
    title: 'Syscall ABI Reference',
    summary: 'NexOS uses the System V AMD64 syscall convention via `SYSCALL`/`SYSRET` with register-passed arguments.',
    details: [
      { label: '0x00 · sys_read', value: 'Read bytes from fd into user buffer' },
      { label: '0x01 · sys_write', value: 'Write user buffer to fd / TTY' },
      { label: '0x02 · sys_open', value: 'Resolve VFS path and allocate fd' },
      { label: '0x3B · sys_execve', value: 'Replace address space with ELF64 image' }
    ],
    snippetTitle: 'Register Calling Convention',
    snippet: `RAX = syscall_number
RDI = arg0   RSI = arg1   RDX = arg2
R10 = arg3   R8  = arg4   R9  = arg5
Return value -> RAX (negative errno on failure)`
  },
  {
    id: 'memory-map',
    title: 'Virtual Memory Map',
    summary: 'Canonical 48-bit 4-level paging split cleanly separates Ring 3 userland from the higher-half Ring 0 kernel.',
    details: [
      { label: '0x0000000000400000', value: 'User ELF .text & heap (Ring 3)' },
      { label: '0x00007FFFFFFFFFFF', value: 'User stack top (grows downward)' },
      { label: '0xFFFF800000000000', value: 'Direct physical memory identity map' },
      { label: '0xFFFFFFFF80000000', value: 'NexOS Kernel ELF64 & HAL image' }
    ],
    snippetTitle: 'Linker Layout (kernel.ld)',
    snippet: `KERNEL_VMA = 0xFFFFFFFF80000000;
SECTIONS {
  . = KERNEL_VMA + 0x100000;
  .text   ALIGN(4K) : { *(.text*) }
  .rodata ALIGN(4K) : { *(.rodata*) }
  .data   ALIGN(4K) : { *(.data*) }
  .bss    ALIGN(4K) : { *(.bss*) }
}`
  }
];
