import * as React from 'react';
import { useMemo, useRef } from 'react';
import { IProjectCatalogItem } from '../../../models/IProjectService';
import { buildLotSchedule, fmtScheduleDate, ILotProgress, ILotScheduleEntry, lotEndRange } from '../utils/LotSchedule';

type StatusKey = 'ontime' | 'stalled' | 'delayed' | 'completed' | 'archived' | 'waiting-approval';

const LABEL: Record<string, string> = {
  completed:          'COMPLETED',
  ontime:             'ON TRACK',
  stalled:            'OFF TRACK',
  delayed:            'AT RISK',
  archived:           'ARCHIVED',
  'waiting-approval': 'PENDING',
};

const COLOR: Record<string, string> = {
  completed:          '#16A34A',
  ontime:             '#0284C7',
  stalled:            '#D97706',
  delayed:            '#DC2626',
  archived:           '#94A3B8',
  'waiting-approval': '#7C3AED',
};

const LATE = '#DC2626';

export interface SummaryModalProps {
  projects: IProjectCatalogItem[];
  statusMap: Record<string, StatusKey>;
  progressMap: Record<string, number>;
  /** LOT tasks of each WO plan (by project Title) — projected delivery of each lot */
  lotProgressMap?: Record<string, ILotProgress[]>;
  onClose: () => void;
}

// ─── Data ─────────────────────────────────────────────────────────────────────

interface IWoRow {
  project: IProjectCatalogItem;
  statusKey: StatusKey;
  pct?: number;
  schedule: ILotScheduleEntry[];
  range: { min: string; max: string };
}

interface IPoGroup {
  po: string;
  customer: string;
  internalPo: string;
  pct?: number;
  range: { min: string; max: string };
  wos: IWoRow[];
}

function buildGroups(
  projects: IProjectCatalogItem[],
  statusMap: Record<string, StatusKey>,
  progressMap: Record<string, number>,
  lotProgressMap: Record<string, ILotProgress[]>
): IPoGroup[] {
  const map = new Map<string, IProjectCatalogItem[]>();
  projects.forEach(p => {
    const po = p.poNumberCustomer || '—';
    map.set(po, [...(map.get(po) ?? []), p]);
  });

  return Array.from(map.entries())
    .sort(([a], [b]) => (a === '—' ? 1 : b === '—' ? -1 : a.localeCompare(b)))
    .map(([po, items]) => {
      const wos: IWoRow[] = items
        .slice()
        .sort((a, b) => (a.ProjectNumber ?? '').localeCompare(b.ProjectNumber ?? ''))
        .map(p => {
          const schedule = buildLotSchedule(p.ProjectDetails, lotProgressMap[p.Title]);
          return {
            project: p,
            statusKey: statusMap[p.Title] ?? 'ontime',
            pct: progressMap[p.Title],
            schedule,
            range: lotEndRange(schedule),
          };
        });
      const pcts = wos.map(w => w.pct).filter((v): v is number => v !== undefined);
      const mins = wos.map(w => w.range.min).filter(Boolean).sort();
      const maxs = wos.map(w => w.range.max).filter(Boolean).sort();
      return {
        po,
        customer: items.find(p => p.Customer)?.Customer ?? '',
        internalPo: items.find(p => p.poNumberED2)?.poNumberED2 ?? '—',
        pct: pcts.length ? Math.round(pcts.reduce((s, v) => s + v, 0) / pcts.length) : undefined,
        range: { min: mins[0] ?? '', max: maxs[maxs.length - 1] ?? '' },
        wos,
      };
    });
}

// ─── Styles (inline, so the PDF prints the same markup) ───────────────────────

const S = {
  overlay: {
    position: 'fixed' as const, inset: 0, zIndex: 9500,
    background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(2px)',
    display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
    padding: '40px 20px', overflowY: 'auto' as const,
  },
  modal: {
    background: '#fff', borderRadius: 10, boxShadow: '0 12px 48px rgba(0,0,0,.22)',
    width: '100%', maxWidth: 1240, padding: '28px 32px 32px',
    fontFamily: "'Segoe UI', Arial, sans-serif",
  } as React.CSSProperties,
  title: { fontSize: 26, fontWeight: 600, color: '#2C2C2A', margin: 0 },
  subtitle: { fontSize: 12, color: '#64748B', margin: '4px 0 2px' },
  dateLabel: { fontSize: 10, fontWeight: 700, color: '#EF4444', letterSpacing: '.06em', textTransform: 'uppercase' as const },
  divider: { border: 'none', borderTop: '1px solid #56B3FA', margin: '12px 0 20px' },
  badgesRow: { display: 'flex', gap: 28, marginBottom: 22, flexWrap: 'wrap' as const },
  badge: (last: boolean): React.CSSProperties => ({
    display: 'flex', alignItems: 'center', gap: 10, paddingRight: 28, borderRight: last ? undefined : '1px solid #E2E8F0',
  }),
  // PO row: a soft frame that holds the PO card and its WO rows
  poBlock: {
    display: 'flex', gap: 10, alignItems: 'stretch', padding: 8, marginBottom: 12,
    background: '#F1F5F9', border: '1px solid #CBD5E1', borderLeft: '4px solid #185FA5', borderRadius: 8,
    pageBreakInside: 'avoid' as const,
  },
  card: {
    flex: '0 0 auto', padding: '8px 10px', display: 'grid', gridTemplateColumns: 'auto auto', columnGap: 10, rowGap: 3,
    alignContent: 'start', fontSize: 11,
  } as React.CSSProperties,
  // WO row: a white card that holds the WO summary and its Target Schedule
  woRowFrame: {
    display: 'flex', gap: 8, alignItems: 'stretch', background: '#fff',
    border: '1px solid #E2E8F0', borderRadius: 6, padding: 4,
  },
  woCardFill: { background: '#F8FAFC', borderRadius: 4, borderRight: '1px solid #E2E8F0' },
  cardLabel: { fontSize: 9, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' as const, letterSpacing: '.05em', whiteSpace: 'nowrap' as const },
  cardValue: { color: '#1E293B', fontWeight: 600, whiteSpace: 'nowrap' as const },
  cardTitle: { gridColumn: '1 / -1', fontSize: 14, fontWeight: 800, color: '#0F172A', marginBottom: 2 },
  woList: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' as const, gap: 8 },
  scheduleWrap: { flex: 1, minWidth: 0, overflowX: 'auto' as const, alignSelf: 'center' },
  table: { borderCollapse: 'collapse' as const, fontSize: 11 },
  thLabel: { background: '#E5EAF5', color: '#334155', fontWeight: 700, fontSize: 9, textTransform: 'uppercase' as const, padding: '4px 8px', textAlign: 'left' as const, whiteSpace: 'nowrap' as const, border: '1px solid #fff' },
  th: { background: '#E5EAF5', color: '#334155', fontWeight: 700, padding: '4px 10px', textAlign: 'center' as const, whiteSpace: 'nowrap' as const, border: '1px solid #fff', minWidth: 70 },
  td: { padding: '4px 10px', textAlign: 'center' as const, whiteSpace: 'nowrap' as const, border: '1px solid #fff', background: '#F4F7FC', color: '#334155' },
  empty: { color: '#94A3B8', fontSize: 11, padding: '6px 0' },
  actions: { display: 'flex', gap: 10, marginTop: 24, justifyContent: 'flex-end' },
  btnPdf: { padding: '7px 18px', borderRadius: 6, border: '1px solid #185FA5', background: '#185FA5', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' },
  btnClose: { padding: '7px 18px', borderRadius: 6, border: '1px solid #CBD5E1', background: '#fff', color: '#475569', fontSize: 12, fontWeight: 600, cursor: 'pointer' },
};

const fmt = (ymd: string): string => (ymd ? fmtScheduleDate(ymd) : '—');
const pctText = (v?: number): string => (v === undefined ? '—' : `${v}%`);

// ─── Pieces ───────────────────────────────────────────────────────────────────

const Field: React.FC<{ label: string; value: React.ReactNode; color?: string }> = ({ label, value, color }) => (
  <>
    <span style={S.cardLabel}>{label}</span>
    <span style={{ ...S.cardValue, ...(color ? { color } : {}) }}>{value}</span>
  </>
);

const TargetSchedule: React.FC<{ schedule: ILotScheduleEntry[] }> = ({ schedule }) => {
  if (schedule.length === 0) return <div style={S.empty}>No lots defined in the PO table.</div>;
  return (
    <table style={S.table}>
      <thead>
        <tr>
          <th style={S.thLabel}>Lot</th>
          {schedule.map(e => <th key={e.lotNo} style={S.th}>{e.label}</th>)}
        </tr>
      </thead>
      <tbody>
        <tr>
          <td style={{ ...S.thLabel, background: '#EEF2F9' }}>ETA (PO)</td>
          {schedule.map(e => <td key={e.lotNo} style={S.td}>{fmt(e.eta)}</td>)}
        </tr>
        <tr>
          <td style={{ ...S.thLabel, background: '#EEF2F9' }}>Projected</td>
          {schedule.map(e => (
            <td
              key={e.lotNo}
              style={{ ...S.td, ...(e.late ? { color: LATE, fontWeight: 700 } : {}), ...(e.complete >= 100 ? { color: COLOR.completed, fontWeight: 700 } : {}) }}
              title={e.late ? 'Projected after the PO delivery date' : e.complete >= 100 ? 'Lot completed' : undefined}
            >
              {fmt(e.projected)}{e.complete >= 100 ? ' ✓' : ''}
            </td>
          ))}
        </tr>
        <tr>
          <td style={{ ...S.thLabel, background: '#EEF2F9' }}>Qty</td>
          {schedule.map(e => <td key={e.lotNo} style={{ ...S.td, fontWeight: 700 }}>{e.units || '—'}</td>)}
        </tr>
      </tbody>
    </table>
  );
};

// ─── Component ────────────────────────────────────────────────────────────────

const SummaryModal: React.FC<SummaryModalProps> = ({ projects, statusMap, progressMap, lotProgressMap = {}, onClose }) => {
  const reportRef = useRef<HTMLDivElement>(null);
  const groups = useMemo(
    () => buildGroups(projects, statusMap, progressMap, lotProgressMap),
    [projects, statusMap, progressMap, lotProgressMap]
  );
  const dateLabel = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  const total = projects.length;
  const count = (key: StatusKey): number => projects.filter(p => (statusMap[p.Title] ?? 'ontime') === key).length;
  const BADGES = [
    { label: 'ON TRACK',  count: count('ontime'),    color: COLOR.ontime },
    { label: 'OFF TRACK', count: count('stalled'),   color: COLOR.stalled },
    { label: 'AT RISK',   count: count('delayed'),   color: COLOR.delayed },
    { label: 'COMPLETED', count: count('completed'), color: COLOR.completed },
  ];

  /** The report markup uses inline styles only, so the PDF prints exactly what is on screen. */
  const handleDownloadPdf = (): void => {
    const win = window.open('', '_blank');
    if (!win) { alert('Please allow pop-ups for this site to download the PDF.'); return; }
    win.document.open();
    win.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8">
      <title>Production Purchase Order Schedule — ${dateLabel}</title>
      <style>*{box-sizing:border-box}body{font-family:'Segoe UI',Arial,sans-serif;margin:0;padding:20px 24px;}
      @page{size:landscape;margin:12mm}@media print{body{padding:0}}</style>
      </head><body>${reportRef.current?.innerHTML ?? ''}</body></html>`);
    win.document.close();
    window.setTimeout(() => {
      try { win.focus(); win.print(); } catch { /* browser may block */ }
    }, 350);
  };

  return (
    <div style={S.overlay} onClick={onClose}>
      <div style={S.modal} onClick={e => e.stopPropagation()}>
        <div ref={reportRef}>

          {/* ── Header ──────────────────────────────────────────────────── */}
          <h2 style={S.title}>Production Purchase Order Schedule</h2>
          <p style={S.subtitle}>Execution Readout</p>
          <p style={S.dateLabel}>Updated: {dateLabel}</p>
          <hr style={S.divider} />

          {/* ── Indicators ──────────────────────────────────────────────── */}
          <div style={S.badgesRow}>
            {BADGES.map((b, i) => (
              <div key={b.label} style={S.badge(i === BADGES.length - 1)}>
                <span style={{ width: 12, height: 12, borderRadius: '50%', background: b.color, display: 'inline-block' }} />
                <div>
                  <div style={{ fontSize: 28, fontWeight: 800, color: b.color, lineHeight: 1 }}>{b.count}</div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#334155', letterSpacing: '.06em' }}>{b.label}</div>
                  <div style={{ fontSize: 9, color: '#94A3B8' }}>{b.count}/{total}</div>
                </div>
              </div>
            ))}
          </div>

          {/* ── One block per PO: PO card | WO rows (WO card + Target Schedule) ── */}
          {groups.map(g => (
            <div key={g.po} style={S.poBlock}>
              <div style={{ ...S.card, width: 210 }}>
                <span style={S.cardTitle}>{g.po === '—' ? 'No PO' : `PO #${g.po}`}</span>
                <Field label="Customer" value={g.customer || '—'} />
                <Field label="Internal ED2 #" value={g.internalPo} />
                <Field label="% Completed" value={pctText(g.pct)} color="#185FA5" />
                <Field label="# WOs" value={g.wos.length} />
                <Field label="Min End Date" value={fmt(g.range.min)} />
                <Field label="Max End Date" value={fmt(g.range.max)} />
              </div>

              <div style={S.woList}>
                {g.wos.map(w => {
                  const statusColor = COLOR[w.statusKey] ?? COLOR.ontime;
                  return (
                    <div key={w.project.Title} style={S.woRowFrame}>
                      <div style={{ ...S.card, ...S.woCardFill, width: 220 }}>
                        <span style={S.cardTitle}>WO {w.project.ProjectNumber ?? '—'}</span>
                        <Field label="Part Number" value={w.project.PartNumber ?? '—'} />
                        <Field label="Qty" value={w.project.Units ?? '—'} />
                        <Field label="Status" value={LABEL[w.statusKey] ?? 'ON TRACK'} color={statusColor} />
                        <Field label="% Complete" value={pctText(w.pct)} color="#185FA5" />
                        <Field label="Min End Date" value={fmt(w.range.min)} />
                        <Field
                          label="Max End Date"
                          value={fmt(w.range.max)}
                          color={w.schedule.some(e => e.late) ? LATE : undefined}
                        />
                      </div>
                      <div style={S.scheduleWrap}>
                        <TargetSchedule schedule={w.schedule} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* ── Actions ─────────────────────────────────────────────────────── */}
        <div style={S.actions}>
          <button type="button" style={S.btnPdf} onClick={handleDownloadPdf}>⬇ Download PDF</button>
          <button type="button" style={S.btnClose} onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};

export default SummaryModal;
