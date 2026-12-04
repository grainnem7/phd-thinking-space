// Pure board task helpers (no React, no Firebase), shared by useBoards and the
// board-file import. Imports carry the .js extension so Node can run them too.

export const newBoardItemId = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

export const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);

// Same rule the calendar and dashboard use to treat a task as finished
export function isDoneColumn(column) {
  const name = column?.name?.toLowerCase() || '';
  return name.includes('done') || name.includes('complete');
}

// Tasks of one column in display order (stable for equal `order` values)
export function columnTasks(tasks, columnId) {
  return tasks.filter((t) => t.columnId === columnId).sort(byOrder);
}

// Moves a task to `toIndex` within `toColumnId` (arrayMove semantics: the index
// is the task's final position in that column) and renumbers `order` 0..n-1 in
// both the source and destination columns. Returns the input when nothing moves.
export function applyTaskMove(tasks, taskId, toColumnId, toIndex) {
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return tasks;

  const dest = columnTasks(tasks, toColumnId).filter((t) => t.id !== taskId);
  const index = Math.max(0, Math.min(toIndex ?? dest.length, dest.length));
  dest.splice(index, 0, task);

  const orders = new Map(dest.map((t, i) => [t.id, i]));
  if (task.columnId !== toColumnId) {
    columnTasks(tasks, task.columnId)
      .filter((t) => t.id !== taskId)
      .forEach((t, i) => orders.set(t.id, i));
  }

  let changed = false;
  const next = tasks.map((t) => {
    if (!orders.has(t.id)) return t;
    const order = orders.get(t.id);
    const columnId = t.id === taskId ? toColumnId : t.columnId;
    if (t.order === order && t.columnId === columnId) return t;
    changed = true;
    return { ...t, columnId, order };
  });
  return changed ? next : tasks;
}

// Stamps `completedAt` (ISO string) on tasks that moved into a done column and
// removes it from tasks that moved out of one. `before` is the task list prior
// to the change; tasks whose column didn't change are returned untouched.
export function stampCompletion(columns, before, after, now = new Date().toISOString()) {
  if (after === before) return after;
  const done = new Set(columns.filter(isDoneColumn).map((c) => c.id));
  const previousColumn = new Map(before.map((t) => [t.id, t.columnId]));
  let changed = false;
  const next = after.map((task) => {
    const wasIn = previousColumn.get(task.id);
    if (wasIn === task.columnId) return task;
    const wasDone = wasIn !== undefined && done.has(wasIn);
    const isDone = done.has(task.columnId);
    if (isDone && !wasDone && !task.completedAt) {
      changed = true;
      return { ...task, completedAt: now };
    }
    if (!isDone && 'completedAt' in task) {
      changed = true;
      const { completedAt: _completedAt, ...rest } = task;
      return rest;
    }
    return task;
  });
  return changed ? next : after;
}
