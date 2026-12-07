import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IProjectCatalogItem } from '../../../models/IProjectService';
import { ITaskListItem } from '../../../models';
import { buildLotProgress, buildLotSchedule, fmtScheduleDate, ILotScheduleEntry, woScheduleDates } from '../utils/LotSchedule';
import { ensureReportFont, REPORT_FONT, REPORT_LATE, WO_STATUS_COLOR, WO_STATUS_LABEL, WoStatusKey } from '../utils/ReportStyle';
import { appToday } from '../utils/DateUtils';
import { GroupByGate } from '../utils/GroupByGate';
import { ViewerKey } from '../utils/viewerUtils';
import WOReportView, { fmtWeekRange, previousReportMonday, snapToMonday } from './WOReportView';

// Summary report (replica of the approved PPT slides), one version per viewer:
//  executive  — discreet: no indicators, colors or alerts (may be shared with suppliers)
//  operations — indicators band, status colors and late projections
// Pages: summary table · Production Purchase Order Schedule · one WO ledger per WO.

export interface SummaryModalProps {
  projects: IProjectCatalogItem[];
  statusMap: Record<string, WoStatusKey>;
  progressMap: Record<string, number>;
  /** Plan tasks of each WO (by project Title), reported by the catalog rows */
  tasksMap?: Record<string, ITaskListItem[]>;
  viewer: ViewerKey;
  onClose: () => void;
}

// ─── Data ─────────────────────────────────────────────────────────────────────

interface IWoRow {
  project: IProjectCatalogItem;
  po: string;
  wo: string;
  statusKey: WoStatusKey;
  pct?: number;
  schedule: ILotScheduleEntry[];
  need: string;
  projected: string;
  tasks?: ITaskListItem[];
}

/** PO number as the slides show it: "Purchase #9215" / "Purchase Order 9215" → "9215" */
export const poLabel = (value?: string): string =>
  (value || '').replace(/^\s*purchase(\s+order)?\s*/i, '').replace(/^#\s*/, '').trim();

const numericFirst = (a: string, b: string): number =>
  (Number(a) || Infinity) - (Number(b) || Infinity) || a.localeCompare(b);

function buildRows(
  projects: IProjectCatalogItem[],
  statusMap: Record<string, WoStatusKey>,
  progressMap: Record<string, number>,
  tasksMap: Record<string, ITaskListItem[]>
): IWoRow[] {
  return projects
    .map(p => {
      const tasks = tasksMap[p.Title];
      const schedule = buildLotSchedule(p.ProjectDetails, tasks ? buildLotProgress(tasks) : []);
      const { need, projected } = woScheduleDates(schedule);
      return {
        project: p,
        po: poLabel(p.poNumberCustomer),
        wo: p.WorkOrder || p.ProjectNumber || p.Title,
        statusKey: statusMap[p.Title] ?? 'ontime',
        pct: progressMap[p.Title],
        schedule, need, projected, tasks,
      };
    })
    .sort((a, b) => numericFirst(a.po, b.po) || numericFirst(a.wo, b.wo));
}

// ─── Styles (slide look) ──────────────────────────────────────────────────────

const TEXT = '#262626';
const MUTED = '#595959';

const S = {
  overlay: {
    position: 'fixed' as const, inset: 0, zIndex: 9500,
    background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(2px)',
    // Anchored to the bottom so the SharePoint suite bar (top) never covers the header
    display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: '0 3vw 2vh',
  },
  // Card sized to the screen: fixed header with the actions, scrollable report body
  modal: {
    background: '#fff', borderRadius: 10, boxShadow: '0 12px 48px rgba(0,0,0,.22)',
    width: '94vw', maxWidth: 1400, height: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
    fontFamily: "'Segoe UI', Arial, sans-serif",
  } as React.CSSProperties,
  cardHeader: {
    display: 'flex', alignItems: 'center', gap: 10, padding: '10px 16px',
    borderBottom: '1px solid #E2E8F0', background: '#F8FAFC', flexShrink: 0,
  } as React.CSSProperties,
  cardTitle: { flex: 1, fontSize: 14, fontWeight: 600, color: '#1E293B' },
  weekLabel: { fontSize: 12, color: '#475569', whiteSpace: 'nowrap' as const },
  weekInput: { fontSize: 12, padding: '5px 8px', border: '1px solid #CBD5E1', borderRadius: 6, color: '#1E293B', background: '#fff' },
  cardBody: { flex: 1, minHeight: 0, overflowY: 'auto' as const, padding: '16px 20px' },
  report: { fontFamily: REPORT_FONT, color: TEXT } as React.CSSProperties,
  page: { padding: '12px 28px 28px', WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' } as React.CSSProperties,
  pageGap: { borderTop: '1px dashed #CBD5E1', margin: '8px 0 16px' },
  title: { fontSize: 36, fontWeight: 400, color: TEXT, lineHeight: 1.1, margin: 0 },
  rule: { borderBottom: '1px solid #A6A6A6', paddingBottom: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 },
  updated: { fontSize: 13, color: '#FF0000', letterSpacing: '.04em', whiteSpace: 'nowrap' as const, alignSelf: 'flex-end', transform: 'translateY(20px)' },
  subtitle: { fontSize: 17, color: MUTED, margin: '8px 0 0 12px' },
  band: { display: 'flex', justifyContent: 'space-around', alignItems: 'center', margin: '28px 0 8px' },
  bandItem: (last: boolean): React.CSSProperties => ({
    display: 'flex', alignItems: 'center', gap: 14, flex: 1, justifyContent: 'center',
    borderRight: last ? undefined : '3px solid #D9D9D9', padding: '6px 0',
  }),
  dot: (color: string): React.CSSProperties => ({ width: 14, height: 14, borderRadius: '50%', background: color, display: 'inline-block' }),
  bandNum: (color: string): React.CSSProperties => ({ fontSize: 34, fontWeight: 700, color, lineHeight: 1 }),
  bandLabel: { fontSize: 17, fontWeight: 700, color: TEXT, textTransform: 'uppercase' as const },
  tableWrap: { display: 'flex', justifyContent: 'flex-start', marginTop: 32, paddingLeft: 12, boxSizing: 'border-box' as const, width: '100%' },
  table: { borderCollapse: 'collapse' as const, fontSize: 16, color: TEXT },
  th: { background: '#E7EAF6', fontWeight: 700, padding: '12px 14px', textAlign: 'center' as const, whiteSpace: 'nowrap' as const, borderRight: '2px solid #fff' },
  td: { padding: '12px 14px', textAlign: 'center' as const, whiteSpace: 'nowrap' as const, borderRight: '2px solid #fff' },
  rowBg: (i: number): React.CSSProperties => ({ background: i % 2 ? '#F3F6FB' : '#fff' }),
  empty: { color: '#94A3B8', fontSize: 14, padding: '24px 0', textAlign: 'center' as const },
  btnPdf: { padding: '7px 18px', borderRadius: 6, border: '1px solid #185FA5', background: '#185FA5', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' },
  btnClose: { padding: '7px 18px', borderRadius: 6, border: '1px solid #CBD5E1', background: '#fff', color: '#475569', fontSize: 12, fontWeight: 600, cursor: 'pointer' },
};

const fmt = (ymd: string): string => (ymd ? fmtScheduleDate(ymd) : '—');
const pctText = (v?: number): string => (v === undefined ? '—' : `${Math.round(v)}%`);

// ─── Pieces ───────────────────────────────────────────────────────────────────

const PageHeader: React.FC<{ title: string; subtitle: string; updated?: string }> = ({ title, subtitle, updated }) => (
  <>
    <div style={S.rule}>
      <h2 style={S.title}>{title}</h2>
      {updated && <span style={S.updated}>UPDATED: {updated}</span>}
    </div>
    <div style={S.subtitle}>{subtitle}</div>
  </>
);

const IndicatorBand: React.FC<{ rows: IWoRow[] }> = ({ rows }) => {
  const count = (key: WoStatusKey): number => rows.filter(r => r.statusKey === key).length;
  const items: Array<{ key: WoStatusKey; label: string }> = [
    { key: 'completed', label: 'Delivered' },
    { key: 'ontime',    label: 'On Track' },
    { key: 'stalled',   label: 'Off Track' },
    { key: 'delayed',   label: 'At-Risk' },
  ];
  return (
    <div style={S.band}>
      {items.map((it, i) => (
        <div key={it.key} style={S.bandItem(i === items.length - 1)}>
          <span style={S.dot(WO_STATUS_COLOR[it.key])} />
          <span style={S.bandNum(WO_STATUS_COLOR[it.key])}>{count(it.key)}</span>
          <span style={S.bandLabel}>{it.label}</span>
        </div>
      ))}
    </div>
  );
};

const StatusText: React.FC<{ statusKey: WoStatusKey; plain: boolean }> = ({ statusKey, plain }) => (
  <span style={plain ? undefined : { color: WO_STATUS_COLOR[statusKey] }}>{WO_STATUS_LABEL[statusKey] ?? 'ON TRACK'}</span>
);

/** Page 1 — Executive: PO / Customer columns, no status. Operations: WO Status in color.
 *  Never wider than the page: long texts wrap instead of being cut. */
const SummaryTable: React.FC<{ rows: IWoRow[]; executive: boolean }> = ({ rows, executive }) => {
  const td = { ...S.td, whiteSpace: 'normal' as const };
  return (
    <div style={S.tableWrap}>
      <table style={{ ...S.table, maxWidth: '100%' }}>
        <thead>
          <tr>
            {executive && <th style={S.th}>PO Number</th>}
            {executive && <th style={S.th}>Customer</th>}
            <th style={S.th}>WO</th>
            <th style={{ ...S.th, minWidth: 150 }}>Part Number</th>
            <th style={S.th}>Qty</th>
            {!executive && <th style={S.th}>WO Status</th>}
            <th style={{ ...S.th, minWidth: 90 }}>Overall</th>
            <th style={S.th}>Need Date</th>
            <th style={S.th}>Projected Date</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.project.Title} style={{ ...S.rowBg(i), pageBreakInside: 'avoid' }}>
              {executive && <td style={td}>{r.po || '—'}</td>}
              {executive && <td style={td}>{r.project.Customer || '—'}</td>}
              <td style={td}>{r.wo}</td>
              <td style={td}>{r.project.PartNumber || '—'}</td>
              <td style={td}>{r.project.Units ?? '—'}</td>
              {!executive && <td style={td}><StatusText statusKey={r.statusKey} plain={false} /></td>}
              <td style={td}>{pctText(r.pct)}</td>
              <td style={td}>{fmt(r.need)}</td>
              <td style={td}>{fmt(r.projected)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** Page 2 — one column per lot: projected date over its quantity. Executive (plain): no Status column.
 *  Fills the page width: PO / PN / QTY / Status keep a fixed width and the lot columns share the rest;
 *  the text gets smaller as the number of lots grows, so the table never leaves the page. */
const ScheduleTable: React.FC<{ rows: IWoRow[]; plain: boolean }> = ({ rows, plain }) => {
  const lotCols = Math.max(1, ...rows.map(r => r.schedule.length));
  const cols = Array.from({ length: lotCols }, (_, i) => i);
  const fontSize = lotCols <= 6 ? 15 : lotCols <= 9 ? 13 : lotCols <= 12 ? 12 : 10;
  const cell: React.CSSProperties = {
    padding: lotCols <= 9 ? '6px 6px' : '5px 3px', textAlign: 'center', borderRight: '2px solid #fff',
    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
  };
  const th: React.CSSProperties = { ...S.th, padding: '10px 6px', overflow: 'hidden', textOverflow: 'ellipsis' };
  return (
    <div style={{ ...S.tableWrap, marginTop: 20 }}>
      <table style={{ ...S.table, fontSize, width: '100%', tableLayout: 'fixed' }}>
        <colgroup>
          <col style={{ width: 130 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 52 }} />
          {!plain && <col style={{ width: 84 }} />}
          {cols.map(c => <col key={c} />)}
        </colgroup>
        <thead>
          <tr>
            <th style={th}>PO</th>
            <th style={th}>PN</th>
            <th style={th}>QTY</th>
            {!plain && <th style={th}>Status</th>}
            <th style={th} colSpan={lotCols}>Target Schedule</th>
          </tr>
        </thead>
        {rows.map((r, i) => (
          // One tbody per WO so its two rows (date / qty) never split across PDF pages
          <tbody key={r.project.Title} style={{ ...S.rowBg(i), pageBreakInside: 'avoid' }}>
            <tr>
              {/* PO and PN wrap to a second line instead of being cut */}
              <td style={{ ...cell, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{r.po || '—'}</td>
              <td style={{ ...cell, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{r.project.PartNumber || '—'}</td>
              <td style={cell}>{r.project.Units ?? '—'}</td>
              {!plain && <td style={{ ...cell, whiteSpace: 'normal' }}><StatusText statusKey={r.statusKey} plain={false} /></td>}
              {cols.map(c => {
                const e = r.schedule[c];
                const late = !plain && !!e?.late;
                return (
                  <td key={c} style={{ ...cell, ...(late ? { color: REPORT_LATE } : {}) }}
                    title={late ? 'Projected after the PO delivery date' : undefined}>
                    {e ? fmt(e.projected || e.eta) : ''}
                  </td>
                );
              })}
            </tr>
            <tr>
              <td style={cell} /><td style={cell} /><td style={cell} />
              {!plain && <td style={cell} />}
              {cols.map(c => <td key={c} style={cell}>{r.schedule[c] ? r.schedule[c].units : ''}</td>)}
            </tr>
          </tbody>
        ))}
      </table>
    </div>
  );
};

const noop = (): void => undefined;

// ─── Component ────────────────────────────────────────────────────────────────

const SummaryModal: React.FC<SummaryModalProps> = ({ projects, statusMap, progressMap, tasksMap = {}, viewer, onClose }) => {
  useEffect(ensureReportFont, []);
  const reportRef = useRef<HTMLDivElement>(null);
  // Week of the report (Monday): drives the notes of each WO ledger; defaults to the previous week
  const [reportWeek, setReportWeek] = useState(previousReportMonday);
  const executive = viewer === 'executive';
  // Customer filter (both versions): '' = all customers; the Executive pages also print the customer
  const [customer, setCustomer] = useState('');
  const customers = useMemo(
    () => Array.from(new Set(projects.map(p => (p.Customer || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [projects]
  );
  const customerFilter = customer;
  const rows = useMemo(
    () => buildRows(
      customerFilter ? projects.filter(p => (p.Customer || '').trim() === customerFilter) : projects,
      statusMap, progressMap, tasksMap
    ),
    [projects, customerFilter, statusMap, progressMap, tasksMap]
  );
  const [y, m, d] = appToday().split('-').map(Number);
  const updated = `${m}/${d}/${y}`;

  // Print the report itself (CSS modules of the WO ledgers stay applied); one page per slide.
  const handleDownloadPdf = useCallback((): void => {
    const el = reportRef.current;
    if (!el) return;
    const CLONE_ID = 'wo-summary-print-clone';
    const STYLE_ID = 'wo-summary-print-style';
    const clone = el.cloneNode(true) as HTMLElement;
    clone.id = CLONE_ID;
    clone.querySelectorAll<HTMLElement>('[data-no-print]').forEach(n => n.remove());
    document.body.appendChild(clone);
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      @media print {
        @page { size: landscape; margin: 10mm; }
        body { margin: 0 !important; padding: 0 !important; }
        body > *:not(#${CLONE_ID}) { display: none !important; }
        #${CLONE_ID} { position: static !important; width: 100% !important; background: #fff !important; }
        #${CLONE_ID} [data-page-gap] { display: none !important; }
      }
    `;
    document.head.appendChild(style);
    const title = document.title;
    document.title = `${executive ? 'Executive' : 'Operations'} Summary — ${updated}`;
    window.print();
    document.title = title;
    document.head.removeChild(style);
    document.body.removeChild(clone);
  }, [executive, updated]);

  const pageStyle = (last: boolean): React.CSSProperties => ({ ...S.page, pageBreakAfter: last ? 'auto' : 'always' });
  const gap = <div style={S.pageGap} data-page-gap />;

  return (
    <div style={S.overlay} onClick={onClose}>
      <div style={S.modal} onClick={e => e.stopPropagation()} role="dialog" aria-label="Summary report">
        <div style={S.cardHeader}>
          <span style={S.cardTitle}>{executive ? 'Executive' : 'Operations'} Summary</span>
          {/* The week drives the WO notes, shown only in the Operations ledgers */}
          {customers.length > 0 && (
            <select
              style={S.weekInput}
              value={customer}
              onChange={e => setCustomer(e.target.value)}
              title="Show the work orders of one customer"
              aria-label="Customer"
            >
              <option value="">All customers</option>
              {customers.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
          {!executive && (
            <>
              <span style={S.weekLabel}>Week {fmtWeekRange(reportWeek)}</span>
              <input
                type="date"
                style={S.weekInput}
                value={reportWeek}
                onChange={e => { if (e.target.value) setReportWeek(snapToMonday(e.target.value)); }}
                title="Week of the report: the WO notes of that week are shown"
                aria-label="Report week"
              />
            </>
          )}
          <button type="button" style={S.btnPdf} onClick={handleDownloadPdf}>⬇ PDF</button>
          <button type="button" style={S.btnClose} onClick={onClose}>Close</button>
        </div>
        <div style={S.cardBody}>
        <div ref={reportRef} style={S.report}>

          {/* ── Page 1: summary ─────────────────────────────────────────── */}
          <div style={pageStyle(false)}>
            {executive ? (
              <PageHeader title="Production Purchase & Work Order Summary" subtitle={customerFilter ? `Executive Summary Readout · Customer: ${customerFilter}` : 'Executive Summary Readout'} updated={updated} />
            ) : (
              <PageHeader title="Work Order Summary" subtitle="Operations Summary Readout" updated={updated} />
            )}
            {!executive && <IndicatorBand rows={rows} />}
            {rows.length === 0
              ? <div style={S.empty}>No open work orders.</div>
              : <SummaryTable rows={rows} executive={executive} />}
          </div>
          {gap}

          {/* ── Page 2: Production Purchase Order Schedule ──────────────── */}
          <div style={pageStyle(executive || rows.length === 0)}>
            <PageHeader title="Production Purchase Order Schedule" subtitle={executive && customerFilter ? `Execution Readout · Customer: ${customerFilter}` : 'Execution Readout'} />
            {!executive && <IndicatorBand rows={rows} />}
            {rows.length > 0 && <ScheduleTable rows={rows} plain={executive} />}
          </div>

          {/* ── Pages 3+ (Operations only): one WO ledger per WO ───────── */}
          {!executive && rows.map((r, i) => {
            const ledgerTasks = r.tasks ?? [];
            // Every production phase, with or without progress (same as the WO report)
            const gates = GroupByGate(ledgerTasks);
            return (
              <React.Fragment key={r.project.Title}>
                {gap}
                <div style={{ ...pageStyle(i === rows.length - 1), padding: 0 }}>
                  {r.tasks ? (
                    <WOReportView
                      tasks={ledgerTasks}
                      gates={gates}
                      activeGate={undefined}
                      onGateClick={noop}
                      project={r.project}
                      projectTitle={r.project.Title}
                      statusKey={r.statusKey}
                      reportWeek={reportWeek}
                      plain={executive}
                    />
                  ) : (
                    <div style={S.page}>
                      <PageHeader title={`Work Order: ${r.wo}`} subtitle="Individual Purchase & Work Order Detail Ledgers" />
                      <div style={S.empty} data-no-print>The plan of this WO is not loaded — show it in the Work Orders list and open Summary again.</div>
                    </div>
                  )}
                </div>
              </React.Fragment>
            );
          })}
        </div>
        </div>
      </div>
    </div>
  );
};

export default SummaryModal;
