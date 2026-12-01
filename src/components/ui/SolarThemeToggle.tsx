import React, { useState, useRef, useEffect } from 'react';
import {
  Sun,
  Moon,
  MapPin,
  RefreshCw,
  Clock,
  Sunrise,
  Sunset,
  Compass,
  X,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { AnimatePresence, motion } from 'motion/react';

export const SolarThemeToggle: React.FC = () => {
  const {
    themeMode,
    isDark,
    solarTimeline,
    setThemeMode,
    refreshLocation,
  } = useTheme();

  const [isOpen, setIsOpen] = useState(false);
  const [isRefreshingLoc, setIsRefreshingLoc] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(event.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleRefreshLocation = async () => {
    setIsRefreshingLoc(true);
    try {
      await refreshLocation();
    } finally {
      setTimeout(() => setIsRefreshingLoc(false), 500);
    }
  };

  const headerButtonText = () => {
    const city = solarTimeline.location.city;
    if (themeMode === 'auto') {
      if (solarTimeline.isDaytime) {
        return `Day (Auto) · ${city}`;
      }
      return `Night (Auto) · ${city}`;
    }
    return themeMode === 'dark' ? 'Night (Manual)' : 'Day (Manual)';
  };

  const svgWidth = 360;
  const svgHeight = 110;
  const sunX = Math.round(30 + solarTimeline.progress * 300);
  const normalizedElevation = Math.sin(solarTimeline.progress * Math.PI);
  const sunY = Math.round(85 - normalizedElevation * 55);

  return (
    <div className="relative inline-block text-left">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label="Theme and Solar Timeline Settings"
        className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 min-h-[38px] rounded-md text-[13px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary border bg-white dark:bg-[#142924] hover:bg-slate-50 dark:hover:bg-[#18322C] text-slate-800 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]"
      >
        <span className="flex items-center justify-center shrink-0">
          {isDark ? (
            <Moon className="w-4 h-4 text-[#10B981]" />
          ) : (
            <Sun className="w-4 h-4 text-[#0B5D4A]" />
          )}
        </span>

        <span className="hidden md:inline text-[13px] font-medium whitespace-nowrap">
          {headerButtonText()}
        </span>
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            ref={popoverRef}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="absolute right-0 mt-2 w-[320px] sm:w-[360px] rounded-lg p-4 z-50 border bg-white dark:bg-[#142924] text-slate-900 dark:text-[#E7F0ED] border-slate-200 dark:border-[#1E3B33]"
            role="dialog"
            aria-label="Solar Theme Controls"
          >
            <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#1E3B33]">
              <div>
                <h3 className="text-[14px] font-semibold flex items-center gap-1.5 text-slate-900 dark:text-[#E7F0ED]">
                  <span>Theme &amp; Solar Timeline</span>
                </h3>
                <div className="flex items-center gap-1.5 text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-1">
                  <MapPin className="w-3.5 h-3.5 text-brand-primary shrink-0" />
                  <span className="truncate">
                    {solarTimeline.location.city}, {solarTimeline.location.country}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleRefreshLocation}
                  disabled={isRefreshingLoc}
                  className="p-1.5 rounded-md text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-100 dark:hover:bg-[#18322C] transition-colors cursor-pointer"
                  title="Detect GPS location"
                  aria-label="Refresh Location"
                >
                  <RefreshCw className={`w-4 h-4 ${isRefreshingLoc ? 'animate-spin text-brand-primary' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="p-1.5 rounded-md text-slate-600 dark:text-[#9FB3AC] hover:bg-slate-100 dark:hover:bg-[#18322C] transition-colors cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="mt-3.5">
              <div className="text-[13px] font-medium text-slate-600 dark:text-[#9FB3AC] mb-1.5">
                Operating mode
              </div>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33]">
                <button
                  type="button"
                  onClick={() => setThemeMode('auto')}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-[13px] font-semibold transition-colors cursor-pointer ${
                    themeMode === 'auto'
                      ? 'bg-brand-primary text-white dark:text-[#062019]'
                      : 'text-slate-700 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED]'
                  }`}
                >
                  <span>Auto (Solar)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setThemeMode('light')}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-[13px] font-semibold transition-colors cursor-pointer ${
                    themeMode === 'light'
                      ? 'bg-white dark:bg-[#18322C] text-slate-900 dark:text-[#E7F0ED] border border-slate-200 dark:border-[#1E3B33]'
                      : 'text-slate-700 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED]'
                  }`}
                >
                  <span>Light</span>
                </button>
                <button
                  type="button"
                  onClick={() => setThemeMode('dark')}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-[13px] font-semibold transition-colors cursor-pointer ${
                    themeMode === 'dark'
                      ? 'bg-brand-primary text-white dark:text-[#062019]'
                      : 'text-slate-700 dark:text-[#9FB3AC] hover:text-slate-900 dark:hover:text-[#E7F0ED]'
                  }`}
                >
                  <span>Dark</span>
                </button>
              </div>
              <p className="text-[13px] text-slate-600 dark:text-[#9FB3AC] mt-2 leading-snug">
                {themeMode === 'auto'
                  ? `Automatic: currently in ${isDark ? 'night mode' : 'day mode'} based on local solar time.`
                  : `Manual override active (${themeMode === 'dark' ? 'night mode forced' : 'day mode forced'}).`}
              </p>
            </div>

            <div className="mt-4 p-3 rounded-lg bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33]">
              <div className="flex items-center justify-between text-[13px] font-medium mb-2">
                <span className="flex items-center gap-1.5 text-slate-800 dark:text-[#E7F0ED]">
                  <Compass className="w-3.5 h-3.5 text-brand-primary" />
                  Solar Arc Timeline
                </span>
                <span className="text-[13px] font-mono text-brand-primary font-semibold">
                  {solarTimeline.nextEvent.type === 'sunset' ? 'Daytime' : 'Nighttime'}
                </span>
              </div>

              <div className="relative w-full h-[90px] flex items-center justify-center overflow-hidden">
                <svg viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="w-full h-full overflow-visible" aria-hidden="true">
                  <line
                    x1="20"
                    y1="85"
                    x2="340"
                    y2="85"
                    stroke={isDark ? '#1E3B33' : '#CBD5E1'}
                    strokeWidth="1.5"
                    strokeDasharray="4 4"
                  />
                  <path
                    d="M 30,85 Q 180,-15 330,85"
                    fill="none"
                    stroke="#10B981"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                  <circle cx="30" cy="85" r="4" fill="#10B981" />
                  <text x="30" y="102" fontSize="13" textAnchor="middle" fill={isDark ? '#9FB3AC' : '#475569'} fontFamily="monospace">
                    {solarTimeline.sunriseFormatted.replace(/:\d{2}\s/, ' ')}
                  </text>
                  <circle cx="180" cy="35" r="4" fill="#10B981" />
                  <text x="180" y="22" fontSize="13" textAnchor="middle" fill={isDark ? '#9FB3AC' : '#475569'} fontFamily="monospace">
                    Noon
                  </text>
                  <circle cx="330" cy="85" r="4" fill="#10B981" />
                  <text x="330" y="102" fontSize="13" textAnchor="middle" fill={isDark ? '#9FB3AC' : '#475569'} fontFamily="monospace">
                    {solarTimeline.sunsetFormatted.replace(/:\d{2}\s/, ' ')}
                  </text>
                  <g transform={`translate(${sunX}, ${sunY})`}>
                    <circle r="6" fill="#10B981" stroke={isDark ? '#0F201C' : '#FFFFFF'} strokeWidth="2" />
                  </g>
                </svg>
              </div>

              <div className="grid grid-cols-2 gap-3 mt-2 pt-2.5 border-t border-slate-200 dark:border-[#1E3B33]">
                <div className="flex items-center gap-2">
                  <Sunrise className="w-4 h-4 text-slate-600 dark:text-[#9FB3AC] shrink-0" />
                  <div>
                    <span className="block text-[13px] text-slate-600 dark:text-[#9FB3AC]">Sunrise</span>
                    <span className="text-[13px] font-mono tabular-nums font-semibold text-slate-900 dark:text-[#E7F0ED]">
                      {solarTimeline.sunriseFormatted}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Sunset className="w-4 h-4 text-slate-600 dark:text-[#9FB3AC] shrink-0" />
                  <div>
                    <span className="block text-[13px] text-slate-600 dark:text-[#9FB3AC]">Sunset</span>
                    <span className="text-[13px] font-mono tabular-nums font-semibold text-slate-900 dark:text-[#E7F0ED]">
                      {solarTimeline.sunsetFormatted}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-slate-50 dark:bg-[#0F201C] border border-slate-200 dark:border-[#1E3B33] text-[13px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <Clock className="w-3.5 h-3.5 text-brand-primary shrink-0" />
                <span className="font-medium text-slate-800 dark:text-[#E7F0ED] truncate">
                  {solarTimeline.shift.label}
                </span>
              </div>
              <span className="font-mono tabular-nums text-slate-600 dark:text-[#9FB3AC] shrink-0">
                {solarTimeline.nextEvent.type === 'sunset' ? 'Sunset' : 'Sunrise'} in {Math.floor(solarTimeline.nextEvent.minutesUntil / 60)}h {solarTimeline.nextEvent.minutesUntil % 60}m
              </span>
            </div>

            {themeMode !== 'auto' && (
              <button
                type="button"
                onClick={() => setThemeMode('auto')}
                className="w-full mt-2.5 py-1.5 text-center text-[13px] font-semibold text-brand-primary hover:underline cursor-pointer flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reset to automatic schedule
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
