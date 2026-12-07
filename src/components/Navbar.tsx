import { useEffect, useState } from 'react';
import { BookOpen, FileText, Menu, Moon, X } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

interface NavbarProps {
  onOpenDocs: () => void;
}

const NAV_ITEMS = [
  { label: 'Architecture', href: '#architecture', id: 'architecture' },
  { label: 'Kernel Labs', href: '#kernel-labs', id: 'kernel-labs' },
  { label: 'Live x86 VM', href: '#live-x86-vm', id: 'live-x86-vm' },
  { label: 'Live Terminal', href: '#live-terminal', id: 'live-terminal' },
  { label: 'Monitor', href: '#subsystem-monitor', id: 'subsystem-monitor' },
  { label: 'System Modules', href: '#system-modules', id: 'system-modules' }
];

export function Navbar({ onOpenDocs }: NavbarProps) {
  const { theme, setTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [activeSectionId, setActiveSectionId] = useState<string>('');

  useEffect(() => {
    let rafId = 0;

    const updateScrollState = () => {
      const scrollTop = window.scrollY;
      const docHeight =
        document.documentElement.scrollHeight - window.innerHeight;
      const pct = docHeight > 0 ? Math.min(100, Math.max(0, (scrollTop / docHeight) * 100)) : 0;
      setScrollProgress(pct);

      const probeY = scrollTop + 160;
      let matched = '';
      for (const item of NAV_ITEMS) {
        const el = document.getElementById(item.id);
        if (!el) continue;
        const top = el.offsetTop;
        const bottom = top + el.offsetHeight;
        if (probeY >= top && probeY < bottom) {
          matched = item.id;
          break;
        }
      }
      setActiveSectionId(matched);
    };

    const handleScroll = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(updateScrollState);
    };

    updateScrollState();
    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', handleScroll, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleScroll);
    };
  }, []);

  const handleNavClick = () => {
    setMobileOpen(false);
  };

  return (
    <>
      {/* Fixed 2px Scroll Progress Bar */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed top-0 left-0 right-0 z-50 h-[2px] bg-transparent"
      >
        <div
          className="h-full bg-gradient-to-r from-cyan-400 via-cyan-300 to-emerald-400 shadow-[0_0_12px_rgba(6,182,212,0.85)] transition-[width] duration-75 ease-out eink:bg-none eink:bg-[#141413] eink:shadow-none"
          style={{ width: `${scrollProgress}%` }}
        />
      </div>

      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#05070E]/75 backdrop-blur-xl transition-colors duration-200 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#ECECE8]/95 eink:backdrop-blur-none">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-4 py-3 sm:gap-6 sm:px-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <a
            href="#top"
            className="font-display text-xl font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-400 eink:text-[#141413] eink:focus-visible:outline-[#141413]"
          >
            Nex<span className="text-cyan-400 eink:text-[#141413] eink:underline eink:decoration-2 eink:underline-offset-4">OS</span>
          </a>

          {/* Zone 2: Clean single-line text navigation links */}
          <nav
            className="hidden lg:flex items-center gap-4 xl:gap-6 text-[13px] xl:text-sm font-medium text-slate-300 eink:text-[#4E4E4A]"
            aria-label="Primary Navigation"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = activeSectionId === item.id;
              return (
                <a
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative py-1 transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-400 eink:focus-visible:outline-[#141413] after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:origin-left after:bg-gradient-to-r after:from-cyan-400 after:to-emerald-400 eink:after:bg-none eink:after:bg-[#141413] after:transition-transform after:duration-200 ${
                    isActive
                      ? 'text-cyan-300 after:scale-x-100 eink:text-[#141413] eink:font-semibold'
                      : 'text-slate-300 hover:text-cyan-300 after:scale-x-0 hover:after:scale-x-100 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
                  }`}
                >
                  {item.label}
                </a>
              );
            })}
          </nav>

          {/* Zone 3: Tactile Dual-Theme Pill Switcher + Primary Docs action + mobile toggle */}
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <div
              role="group"
              aria-label="Theme Switcher"
              className="inline-flex items-center rounded-full border border-white/[0.14] bg-white/[0.04] p-0.5 transition-colors duration-200 eink:border-[1.5px] eink:border-[#141413] eink:bg-[#E1E1DC] eink:shadow-[2px_2px_0px_#141413]"
            >
              <button
                type="button"
                onClick={() => setTheme('obsidian')}
                aria-pressed={theme === 'obsidian'}
                title="Obsidian Gradient Theme"
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cyan-400 eink:focus-visible:outline-[#141413] ${
                  theme === 'obsidian'
                    ? 'border border-cyan-400/50 bg-cyan-500/20 text-cyan-200 shadow-[0_0_12px_rgba(6,182,212,0.25)]'
                    : 'border border-transparent text-[#4E4E4A] hover:text-[#141413]'
                }`}
              >
                <Moon
                  className={`h-3 w-3 shrink-0 ${
                    theme === 'obsidian' ? 'text-cyan-300' : 'text-[#4E4E4A]'
                  }`}
                  aria-hidden="true"
                />
                <span>Obsidian</span>
              </button>

              <button
                type="button"
                onClick={() => setTheme('eink')}
                aria-pressed={theme === 'eink'}
                title="Bigme E-Ink Paper Theme"
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cyan-400 eink:focus-visible:outline-[#141413] ${
                  theme === 'eink'
                    ? 'border border-[#141413] bg-[#141413] text-[#F6F6F2]'
                    : 'border border-transparent text-slate-400 hover:text-slate-100'
                }`}
              >
                <FileText
                  className={`h-3 w-3 shrink-0 ${
                    theme === 'eink' ? 'text-[#F6F6F2]' : 'text-slate-400'
                  }`}
                  aria-hidden="true"
                />
                <span>E-Ink</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onOpenDocs}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-200 shadow-[0_0_18px_rgba(6,182,212,0.2)] transition-all duration-200 hover:border-cyan-300/80 hover:bg-cyan-500/20 hover:shadow-[0_0_24px_rgba(6,182,212,0.42)] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400 cursor-pointer sm:px-3.5 eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:shadow-[2px_2px_0px_#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC] eink:hover:shadow-[2px_2px_0px_#141413] eink:focus-visible:outline-[#141413]"
            >
              <BookOpen className="w-3.5 h-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
              <span className="hidden sm:inline">GitHub / Docs</span>
              <span className="sm:hidden">Docs</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              className="inline-flex lg:hidden items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] p-2 text-slate-300 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-400 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#E1E1DC] eink:hover:text-[#141413] eink:focus-visible:outline-[#141413]"
              aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Navigation Drawer */}
        {mobileOpen && (
          <nav
            className="border-t border-white/[0.08] bg-[#05070E]/95 px-5 py-4 backdrop-blur-xl lg:hidden eink:border-[rgba(20,20,19,0.22)] eink:bg-[#ECECE8] eink:backdrop-blur-none"
            aria-label="Mobile Navigation"
          >
            <div className="flex flex-col gap-1.5">
              {NAV_ITEMS.map((item) => {
                const isActive = activeSectionId === item.id;
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    onClick={handleNavClick}
                    className={`rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 eink:bg-[#141413] eink:text-[#F6F6F2] eink:border-[#141413]'
                        : 'text-slate-200 hover:bg-white/[0.04] hover:text-cyan-300 eink:text-[#141413] eink:hover:bg-[#E1E1DC] eink:hover:text-[#141413]'
                    }`}
                  >
                    {item.label}
                  </a>
                );
              })}
            </div>
          </nav>
        )}
      </header>
    </>
  );
}

