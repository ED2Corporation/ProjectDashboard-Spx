import { ITaskListItem } from '../../../../models';
import { buildLotProgress, buildLotSchedule, fmtScheduleDate, lotEndRange } from '../LotSchedule';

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
});
