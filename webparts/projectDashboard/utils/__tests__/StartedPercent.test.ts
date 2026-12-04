import { startedPercent } from '../StartedPercent';
import { GroupByGate } from '../GroupByGate';
import { ITaskListItem } from '../../../../models';

describe('startedPercent', () => {
  it('shows any progress as at least 1%', () => {
    expect(startedPercent(0)).toBe(0);
    expect(startedPercent(0.4)).toBe(1);
    expect(startedPercent(1)).toBe(1);
    expect(startedPercent(37.5)).toBe(37.5);
  });

  it('a gate with one started task is above 0%', () => {
    const task = (id: string, complete: number): ITaskListItem =>
      ({ Id: id, Title: id, Gate: 'Integration and Test', Complete: complete } as unknown as ITaskListItem);
    const [gate] = GroupByGate([task('1', 1), task('2', 0), task('3', 0), task('4', 0), task('5', 0)]);
    expect(gate.Complete).toBe(1);
  });
});
