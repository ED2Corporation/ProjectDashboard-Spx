// Shared look of the WO report and the Summary report (replica of the approved PPT slides).

export type WoStatusKey = 'ontime' | 'stalled' | 'delayed' | 'completed' | 'archived' | 'waiting-approval';

export const WO_STATUS_LABEL: Record<string, string> = {
  completed:          'DELIVERED',
  ontime:             'ON TRACK',
  stalled:            'OFF TRACK',
  delayed:            'AT RISK',
  archived:           'ARCHIVED',
  'waiting-approval': 'PENDING',
};

/** Slide palette */
export const WO_STATUS_COLOR: Record<string, string> = {
  completed:          '#00A060',
  ontime:             '#0FA3D8',
  stalled:            '#F5A800',
  delayed:            '#C00000',
  archived:           '#94A3B8',
  'waiting-approval': '#7C3AED',
};

export const REPORT_LATE = '#C00000';
export const REPORT_FONT = "'Ubuntu Condensed', 'Arial Narrow', 'Segoe UI', Arial, sans-serif";

const FONT_URL = 'https://fonts.googleapis.com/css2?family=Ubuntu+Condensed&display=swap';
let fontLoaded = false;

/** Loads the slide font once; the reports fall back to Arial Narrow when it is not reachable. */
export const ensureReportFont = (): void => {
  if (fontLoaded) return;
  fontLoaded = true;
  try {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = FONT_URL;
    document.head.appendChild(link);
  } catch { /* fallback font */ }
};

const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

const ordinal = (d: number): string => {
  if (d % 100 >= 11 && d % 100 <= 13) return `${d}th`;
  return `${d}${['th', 'st', 'nd', 'rd'][d % 10] ?? 'th'}`;
};

/** "November 30th, 2026" (yyyy-mm-dd in) */
export const fmtLongDate = (ymd?: string): string => {
  const [y, m, d] = (ymd || '').split('-').map(Number);
  if (!y || !m || !d) return 'TBD';
  return `${MONTHS_LONG[m - 1]} ${ordinal(d)}, ${y}`;
};
