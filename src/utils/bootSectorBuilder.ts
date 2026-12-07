export interface VgaColorOption {
  attr: number;
  hexLabel: string;
  name: string;
  previewTextClass: string;
  swatchBgClass: string;
}

export const VGA_COLOR_OPTIONS: VgaColorOption[] = [
  {
    attr: 0x0a,
    hexLabel: '0x0A',
    name: 'Phosphor Green',
    previewTextClass: 'text-emerald-400',
    swatchBgClass: 'bg-emerald-400'
  },
  {
    attr: 0x07,
    hexLabel: '0x07',
    name: 'Classic White',
    previewTextClass: 'text-slate-200',
    swatchBgClass: 'bg-slate-200'
  },
  {
    attr: 0x0e,
    hexLabel: '0x0E',
    name: 'Amber',
    previewTextClass: 'text-amber-300',
    swatchBgClass: 'bg-amber-400'
  },
  {
    attr: 0x0b,
    hexLabel: '0x0B',
    name: 'Cyan',
    previewTextClass: 'text-cyan-300',
    swatchBgClass: 'bg-cyan-400'
  }
];

export interface HexDumpRow {
  offsetLabel: string;
  regionLabel: string;
  hexPairs: string[];
  ascii: string;
  highlightTailSignature?: boolean;
}

export interface BootSectorBuildResult {
  bytes: Uint8Array;
  stringOffset: number;
  codeBytesLength: number;
  payloadBytesLength: number;
  bytesUsed: number;
  banner: string;
  prompt: string;
  colorAttr: number;
  hexRows: HexDumpRow[];
}

export interface BootSectorInput {
  bannerTitle: string;
  promptText: string;
  colorAttr: number;
}

const STRING_BASE_OFFSET = 0x63; // 99 bytes of 16-bit Real Mode machine code
const MAX_ASCII_CHARS = 509 - STRING_BASE_OFFSET; // Leaves room for \0 at <=509 and 0x55,0xAA at 510..511

function sanitizeAscii(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      out += raw[i];
    } else if (code === 0x09) {
      out += ' ';
    } else {
      out += '?';
    }
  }
  return out;
}

function formatHexRow(bytes: Uint8Array, startOffset: number, regionLabel: string): HexDumpRow {
  const hexPairs: string[] = [];
  let ascii = '';
  for (let i = 0; i < 16; i++) {
    const b = bytes[startOffset + i] ?? 0;
    hexPairs.push(b.toString(16).toUpperCase().padStart(2, '0'));
    ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
  }
  return {
    offsetLabel: startOffset.toString(16).toUpperCase().padStart(4, '0'),
    regionLabel,
    hexPairs,
    ascii,
    highlightTailSignature: startOffset === 0x01f0
  };
}

/**
 * Constructs a valid, bootable 512-byte x86 16-bit Real Mode MBR sector.
 * Assembles machine code starting at ORG 0x7C00:
 *  - Zeroes DS/ES/SS and initializes SP = 0x7C00
 *  - Switches to 80x25 VGA text mode (INT 0x10 / AH=0x00, AL=0x03)
 *  - Clears viewport with selected VGA color attribute (INT 0x10 / AH=0x06)
 *  - Prints null-terminated banner + prompt via BIOS teletype (INT 0x10 / AH=0x0E)
 *  - Enters interactive keyboard echo loop (INT 0x16 / AH=0x00)
 *  - Writes 0x55, 0xAA boot signature at bytes 510..511
 */
export function buildBootSectorBin({
  bannerTitle,
  promptText,
  colorAttr
}: BootSectorInput): BootSectorBuildResult {
  const bytes = new Uint8Array(512);
  const safeAttr = colorAttr & 0xff;
  const cleanBanner = sanitizeAscii(bannerTitle.trim() || 'NexOS v2.4 Custom Kernel').slice(0, 72);
  const cleanPrompt = sanitizeAscii(promptText || 'NexOS>_ ').slice(0, 48);

  const strAddr = 0x7c00 + STRING_BASE_OFFSET;
  const strAddrLo = strAddr & 0xff;
  const strAddrHi = (strAddr >> 8) & 0xff;

  const machineCode: number[] = [
    // 0x00: xor ax, ax ; mov ds/es/ss, ax ; mov sp, 0x7C00
    0x31, 0xc0,
    0x8e, 0xd8,
    0x8e, 0xc0,
    0x8e, 0xd0,
    0xbc, 0x00, 0x7c,

    // 0x0B: mov ax, 0x0003 ; int 0x10 (set 80x25 VGA text mode)
    0xb8, 0x03, 0x00,
    0xcd, 0x10,

    // 0x10: mov ax, 0x0600 ; mov bh, attr ; xor cx, cx ; mov dx, 0x184F ; int 0x10
    0xb8, 0x00, 0x06,
    0xb7, safeAttr,
    0x31, 0xc9,
    0xba, 0x4f, 0x18,
    0xcd, 0x10,

    // 0x1C: mov ah, 0x02 ; xor bh, bh ; xor dx, dx ; int 0x10 (home cursor)
    0xb4, 0x02,
    0x30, 0xff,
    0x31, 0xd2,
    0xcd, 0x10,

    // 0x24: mov si, 0x7C63 ; mov bx, (0x00 << 8) | attr
    0xbe, strAddrLo, strAddrHi,
    0xbb, safeAttr, 0x00,

    // 0x2A: print_loop: lodsb ; or al, al ; jz key_loop (+6 -> 0x35) ; mov ah, 0x0E ; int 0x10 ; jmp print_loop (-11 -> 0x2A)
    0xac,
    0x08, 0xc0,
    0x74, 0x06,
    0xb4, 0x0e,
    0xcd, 0x10,
    0xeb, 0xf5,

    // 0x35: key_loop: xor ah, ah ; int 0x16
    0x30, 0xe4,
    0xcd, 0x16,

    // 0x39: cmp al, 0x0D ; jne echo_char (+10 -> 0x47) ; mov ah, 0x0E ; int 0x10 ; mov al, 0x0A ; int 0x10 ; jmp key_loop (-18 -> 0x35)
    0x3c, 0x0d,
    0x75, 0x0a,
    0xb4, 0x0e,
    0xcd, 0x10,
    0xb0, 0x0a,
    0xcd, 0x10,
    0xeb, 0xee,

    // 0x47: echo_char: cmp al, 0x08 ; jne print_normal (+14 -> 0x59) ; BS + ' ' + BS ; jmp key_loop (-36 -> 0x35)
    0x3c, 0x08,
    0x75, 0x0e,
    0xb4, 0x0e,
    0xcd, 0x10,
    0xb0, 0x20,
    0xcd, 0x10,
    0xb0, 0x08,
    0xcd, 0x10,
    0xeb, 0xdc,

    // 0x59: print_normal: cmp al, 0x20 ; jb key_loop (-40 -> 0x35) ; mov ah, 0x0E ; int 0x10 ; jmp key_loop (-46 -> 0x35)
    0x3c, 0x20,
    0x72, 0xd8,
    0xb4, 0x0e,
    0xcd, 0x10,
    0xeb, 0xd2
  ];

  // machineCode length must equal STRING_BASE_OFFSET (0x62)
  for (let i = 0; i < machineCode.length; i++) {
    bytes[i] = machineCode[i];
  }

  const fullMessage = `${cleanBanner}\r\nNexOS Real-Mode 512B MBR [0x7C00] Ready.\r\n${cleanPrompt}`.slice(
    0,
    MAX_ASCII_CHARS
  );

  for (let i = 0; i < fullMessage.length; i++) {
    bytes[STRING_BASE_OFFSET + i] = fullMessage.charCodeAt(i) & 0x7f;
  }
  const nullIdx = STRING_BASE_OFFSET + fullMessage.length;
  bytes[nullIdx] = 0x00;

  // Classic MBR Boot Signature
  bytes[510] = 0x55;
  bytes[511] = 0xaa;

  const payloadBytesLength = fullMessage.length + 1; // ASCII + NUL
  const bytesUsed = machineCode.length + payloadBytesLength + 2; // Opcodes + ASCII/NUL + 55 AA

  const hexRows: HexDumpRow[] = [
    formatHexRow(bytes, 0x0000, 'OPCODES'),
    formatHexRow(bytes, 0x0020, 'VGA+SI '),
    formatHexRow(bytes, 0x0060, 'ASCII  '),
    formatHexRow(bytes, 0x0070, 'ASCII  '),
    formatHexRow(bytes, 0x01f0, 'MBR SIG')
  ];

  return {
    bytes,
    stringOffset: STRING_BASE_OFFSET,
    codeBytesLength: machineCode.length,
    payloadBytesLength,
    bytesUsed,
    banner: cleanBanner,
    prompt: cleanPrompt,
    colorAttr: safeAttr,
    hexRows
  };
}

const SET1_SCANCODES: Record<string, number> = {
  Escape: 0x01,
  '1': 0x02,
  '!': 0x02,
  '2': 0x03,
  '@': 0x03,
  '3': 0x04,
  '#': 0x04,
  '4': 0x05,
  $: 0x05,
  '5': 0x06,
  '%': 0x06,
  '6': 0x07,
  '^': 0x07,
  '7': 0x08,
  '&': 0x08,
  '8': 0x09,
  '*': 0x09,
  '9': 0x0a,
  '(': 0x0a,
  '0': 0x0b,
  ')': 0x0b,
  '-': 0x0c,
  _: 0x0c,
  '=': 0x0d,
  '+': 0x0d,
  Backspace: 0x0e,
  Tab: 0x0f,
  q: 0x10,
  w: 0x11,
  e: 0x12,
  r: 0x13,
  t: 0x14,
  y: 0x15,
  u: 0x16,
  i: 0x17,
  o: 0x18,
  p: 0x19,
  '[': 0x1a,
  '{': 0x1a,
  ']': 0x1b,
  '}': 0x1b,
  Enter: 0x1c,
  a: 0x1e,
  s: 0x1f,
  d: 0x20,
  f: 0x21,
  g: 0x22,
  h: 0x23,
  j: 0x24,
  k: 0x25,
  l: 0x26,
  ';': 0x27,
  ':': 0x27,
  "'": 0x28,
  '"': 0x28,
  '`': 0x29,
  '~': 0x29,
  '\\': 0x2b,
  '|': 0x2b,
  z: 0x2c,
  x: 0x2d,
  c: 0x2e,
  v: 0x2f,
  b: 0x30,
  n: 0x31,
  m: 0x32,
  ',': 0x33,
  '<': 0x33,
  '.': 0x34,
  '>': 0x34,
  '/': 0x35,
  '?': 0x35,
  ' ': 0x39
};

export function getKeystrokeAx(key: string): { scancode: number; ascii: number; ax: number } {
  let ascii = 0;
  if (key === 'Enter') ascii = 0x0d;
  else if (key === 'Backspace') ascii = 0x08;
  else if (key === 'Tab') ascii = 0x09;
  else if (key === 'Escape') ascii = 0x1b;
  else if (key.length === 1) ascii = key.charCodeAt(0) & 0x7f;

  const scancode = SET1_SCANCODES[key] ?? SET1_SCANCODES[key.toLowerCase()] ?? 0x39;
  return {
    scancode,
    ascii,
    ax: ((scancode & 0xff) << 8) | (ascii & 0xff)
  };
}

export function formatHex32(val: number): string {
  return `0x${(val >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

export function formatHex16(val: number): string {
  return `0x${(val & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
}
