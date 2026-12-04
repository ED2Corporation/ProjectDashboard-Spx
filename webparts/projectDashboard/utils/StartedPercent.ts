/**
 * Any real progress shows as at least 1%: a value above 0 and below 1 becomes 1.
 * Used by every % rollup (subprocess / batches → task, tasks → gate, gates → project), so a task
 * that has started never reads 0% / "Not Started" because its progress rounds down.
 */
export const startedPercent = (value: number): number =>
  value > 0 && value < 1 ? 1 : value;
