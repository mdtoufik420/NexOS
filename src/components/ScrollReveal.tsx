import { CSSProperties, ReactNode, useEffect, useRef, useState } from 'react';

export type RevealDelay = 0 | 75 | 150 | 225 | 300;

interface ScrollRevealProps {
  children: ReactNode;
  delay?: RevealDelay;
  className?: string;
  style?: CSSProperties;
}

const DELAY_CLASS_MAP: Record<RevealDelay, string> = {
  0: '',
  75: 'delay-75',
  150: 'delay-150',
  225: 'delay-[225ms]',
  300: 'delay-300'
};

export function ScrollReveal({
  children,
  delay = 0,
  className = '',
  style
}: ScrollRevealProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || isVisible) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motionQuery.matches || typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsVisible(true);
            observer.unobserve(entry.target);
          }
        }
      },
      {
        threshold: 0.1,
        rootMargin: '0px 0px -45px 0px'
      }
    );

    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [isVisible]);

  const delayClass = isVisible ? DELAY_CLASS_MAP[delay] : '';

  return (
    <div
      ref={ref}
      style={style}
      className={`scroll-reveal transform-gpu transition-all duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${delayClass} ${
        isVisible
          ? 'opacity-100 translate-y-0 scale-100'
          : 'opacity-0 translate-y-5 scale-[0.985]'
      } ${className}`}
    >
      {children}
    </div>
  );
}
