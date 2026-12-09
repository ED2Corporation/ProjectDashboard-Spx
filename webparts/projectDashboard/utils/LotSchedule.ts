// Delivery schedule of a WO: the PO commitment of each lot (ProjectDetails.lots[].eta / units, written by PO-Inbounds)
// next to its projection (Finish of the LOT task in the plan). Pure helpers used by the Summary report.

import { ITaskListItem } from "../../../models";
import { toAppDate } from "./DateUtils";
import { getTaskLot } from "./TaskDescriptionBlob";

/** Execution of one lot, read from its LOT task in the WO plan. */
export interface ILotProgress {
  lotNo: number;
  task: string;
  /** Finish of the LOT task (yyyy-mm-dd) — the projected delivery */
  finish: string;
  complete: number;
}

/** One column of the Target Schedule. */
export interface ILotScheduleEntry {
  lotNo: number;
  label: string;
  units: number;
  /** PO commitment (yyyy-mm-dd) */
  eta: string;
  /** Plan projection (yyyy-mm-dd) */
  projected: string;
  complete: number;
  /** Projected after its ETA */
  late: boolean;
}

export const buildLotProgress = (tasks: ITaskListItem[]): ILotProgress[] =>
  tasks
    .map(t => ({ t, lot: getTaskLot(t.jsonTable) }))
    .filter(x => !!x.lot)
    .map(({ t, lot }) => ({
      lotNo: lot!.lotNo,
      task: t.Task || t.Title || `L${lot!.lotNo}`,
      finish: toAppDate(t.Finish),
      complete: t.Complete ?? 0,
    }));

/** Lots of the PO table joined with their LOT task (by lotNo); lots only found in the plan are kept too. */
export const buildLotSchedule = (projectDetails: string | undefined, progress: ILotProgress[] = []): ILotScheduleEntry[] => {
  let lots: Array<{ lotNo: number; units: number; eta: string }> = [];
  try {
    const pd = JSON.parse(projectDetails || "{}");
    if (Array.isArray(pd.lots)) {
      lots = (pd.lots as Array<Record<string, unknown>>).map(l => ({
        lotNo: Number(l.lotNo) || 0,
        units: Number(l.units) || 0,
        eta: typeof l.eta === "string" ? l.eta.slice(0, 10) : "",
      })).filter(l => l.lotNo > 0);
    }
  } catch { /* no lots */ }

  const byLot = new Map(progress.map(p => [p.lotNo, p]));
  const entries: ILotScheduleEntry[] = lots.map(l => {
    const p = byLot.get(l.lotNo);
    const projected = p?.finish ?? "";
    return {
      lotNo: l.lotNo,
      label: p?.task ?? `L${l.lotNo}`,
      units: l.units,
      eta: l.eta,
      projected,
      complete: p?.complete ?? 0,
      late: !!projected && !!l.eta && projected > l.eta,
    };
  });
  progress.filter(p => !lots.some(l => l.lotNo === p.lotNo)).forEach(p => entries.push({
    lotNo: p.lotNo, label: p.task, units: 0, eta: "", projected: p.finish, complete: p.complete, late: false,
  }));
  return entries.sort((a, b) => (a.eta || a.projected).localeCompare(b.eta || b.projected) || a.lotNo - b.lotNo);
};

/** Delivery dates of the lots: projection when the plan has it, otherwise the commitment. */
export const lotEndRange = (entries: ILotScheduleEntry[]): { min: string; max: string } => {
  const dates = entries.map(e => e.projected || e.eta).filter(Boolean).sort();
  return { min: dates[0] ?? "", max: dates[dates.length - 1] ?? "" };
};

/** WO dates: Need = ETA of the last lot (PO table); Projected = Finish of the last LOT task. */
export const woScheduleDates = (entries: ILotScheduleEntry[]): { need: string; projected: string } => {
  const max = (values: string[]): string => values.filter(Boolean).sort().pop() ?? "";
  return { need: max(entries.map(e => e.eta)), projected: max(entries.map(e => e.projected)) };
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "13-Nov"; "15-Jan-27" when the year is not the current one (PPT format). */
export const fmtScheduleDate = (ymd: string, currentYear = new Date().getFullYear()): string => {
  const [y, m, d] = (ymd || "").split("-").map(Number);
  if (!y || !m || !d) return "—";
  const base = `${d}-${MONTHS[m - 1]}`;
  return y === currentYear ? base : `${base}-${String(y).slice(2)}`;
};

/** Delivery date of a lot: projection when the plan has it, otherwise the commitment. */
export const lotDeliveryDate = (e: ILotScheduleEntry): string => e.projected || e.eta;

