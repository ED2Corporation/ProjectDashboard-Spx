import { ITaskListItem } from '../../../../models';
import { buildLotProgress, buildMonthColumns, fmtMonthLabel, buildLotSchedule, fmtScheduleDate, lotEndRange, woScheduleDates } from '../LotSchedule';
import { fmtLongDate } from '../ReportStyle';

const lotTask = (id: string, name: string, lotNo: number, finish: string, complete = 0): ITaskListItem => ({
  Id: id, Title: `5.0${lotNo}`, Gate: 'G', Task: name, Complete: complete,
  Finish: finish as unknown as Date, jsonTable: JSON.stringify({ lot: { lotNo, units: 10 } }),
});

describe('LotSchedule', () => {
  const projectDetails = JSON.stringify({ lots: [
    { lotNo: 2, units: 40, eta: '2027-01-22' },
    { lotNo: 1, units: 80, eta: '2027-01-15' },
    { lotNo: 3, units: 40, eta: '2027-01-29' },
  ] });

  it('joins the PO commitment with the LOT task projection and flags late lots', () => {
    const progress = buildLotProgress([
      lotTask('10', 'LOT 1', 1, '2027-01-14', 100),
      lotTask('11', 'LOT 2', 2, '2027-01-26'),
      { Id: '12', Title: '1.01', Gate: 'G', Task: 'Not a lot', Complete: 0, jsonTable: '{}' },
    ]);
    const schedule = buildLotSchedule(projectDetails, progress);

    expect(schedule.map(e => [e.label, e.eta, e.projected, e.units, e.late])).toEqual([
      ['LOT 1', '2027-01-15', '2027-01-14', 80, false],
      ['LOT 2', '2027-01-22', '2027-01-26', 40, true],
      ['L3', '2027-01-29', '', 40, false],
    ]);
    expect(schedule[0].complete).toBe(100);
    expect(lotEndRange(schedule)).toEqual({ min: '2027-01-14', max: '2027-01-29' });
  });

  it('formats dates like the PPT: year only when it is not the current one', () => {
    expect(fmtScheduleDate('2026-11-13', 2026)).toBe('13-Nov');
    expect(fmtScheduleDate('2027-01-15', 2026)).toBe('15-Jan-27');
    expect(fmtScheduleDate('', 2026)).toBe('—');
  });

  it('returns an empty schedule when the WO has no lots', () => {
    expect(buildLotSchedule(undefined, [])).toEqual([]);
  });

  it('WO dates: need = last lot ETA, projected = last LOT task finish', () => {
    const details = JSON.stringify({ lots: [
      { lotNo: 1, units: 80, eta: '2026-11-25' },
      { lotNo: 2, units: 90, eta: '2026-11-30' },
    ] });
    const schedule = buildLotSchedule(details, [
      { lotNo: 1, task: 'Ship 80', finish: '2026-11-25', complete: 100 },
      { lotNo: 2, task: 'Ship 90', finish: '2026-12-04', complete: 0 },
    ]);
    expect(woScheduleDates(schedule)).toEqual({ need: '2026-11-30', projected: '2026-12-04' });
    expect(woScheduleDates([])).toEqual({ need: '', projected: '' });
  });

  it('formats long dates like the WO slide', () => {
    expect(fmtLongDate('2026-11-30')).toBe('November 30th, 2026');
    expect(fmtLongDate('2026-12-01')).toBe('December 1st, 2026');
    expect(fmtLongDate('2026-12-12')).toBe('December 12th, 2026');
    expect(fmtLongDate('2026-12-22')).toBe('December 22nd, 2026');
    expect(fmtLongDate('')).toBe('TBD');
  });
});

describe('Target Schedule months', () => {
  it('fills every month between the first and the last delivery', () => {
    expect(buildMonthColumns(['2026-12-18', '2027-02-01', '2026-12-05'])).toEqual(['2026-12', '2027-01', '2027-02']);
  });

  it('keeps only the months with deliveries when the range is too long', () => {
    expect(buildMonthColumns(['2025-02-19', '2026-03-11', '2026-03-18'], 12)).toEqual(['2025-02', '2026-03']);
  });

  it('returns no columns without dates', () => {
    expect(buildMonthColumns(['', ''])).toEqual([]);
  });

  it('formats the month header', () => {
    expect(fmtMonthLabel('2026-12')).toBe('Dec-26');
  });
});
