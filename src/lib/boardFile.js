// Board files: a kanban board as portable JSON. Used to make a board from a
// file, bring it up to date from a newer copy of the same file, and export it.
// Pure functions (no React, no Firebase) so the matching and merging can be run
// with `npm test`. Design: docs/superpowers/specs/2026-12-04-board-file-import-design.md
//
// What a board remembers between imports:
//   board.importKey, column.importKey, task.importKey  the file's keys
//   task.importColumn  the column key the last import put the task in
// The key of a board, column or task is its importKey, or its id if it has
// none. Import matches by that key and export writes it, so a hand-made board
// that goes out as a file comes back as the same board.

import { cleanTags } from './tags.js';
import { applyTaskMove, byOrder, columnTasks, newBoardItemId, stampCompletion } from './boardOps.js';

export const BOARD_FILE_FORMAT = 'thinking_space_board';
export const BOARD_FILE_VERSION = 1;
export const PRIORITIES = ['low', 'medium', 'high'];

// A board is one Firestore document, and a document holds at most 1 MiB
export const MAX_DOCUMENT_BYTES = 1024 * 1024;
// Anything bigger couldn't fit in a document anyway
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

const MAX_PROBLEMS_SHOWN = 5;

export const keyOf = (item) => item?.importKey || item?.id;

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function show(value) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 40 ? `${text.slice(0, 37)}…` : text;
}

// "YYYY-MM-DD" naming a real calendar day
export function isDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const failure = (message, problems = [], more = 0) => ({ ok: false, message, problems, more });

// ---- Reading a file ---------------------------------------------------------

// Checks a file's text. Returns { ok: true, board } with the board in a clean
// shape, or { ok: false, message, problems, more } saying what is wrong.
export function parseBoardFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return failure(`This isn't a board file: it can't be read as JSON (${err.message}).`);
  }
  if (!isObject(data)) return failure("This isn't a board file: it should hold one JSON object.");
  if (data.format !== BOARD_FILE_FORMAT) {
    return failure(`This isn't a board file: "format" should be "${BOARD_FILE_FORMAT}".`);
  }
  if (data.version !== BOARD_FILE_VERSION) {
    return failure(typeof data.version === 'number' && data.version > BOARD_FILE_VERSION
      ? `This board file is version ${data.version}, and this app reads version ${BOARD_FILE_VERSION}.`
      : `This board file's "version" should be ${BOARD_FILE_VERSION}.`);
  }
  const board = data.board;
  if (!isObject(board)) return failure('This board file has no "board".');

  const problems = [];
  if (!isText(board.key)) problems.push('The board needs a "key".');
  if (!isText(board.name)) problems.push('The board needs a "name".');

  const columns = [];
  const columnKeys = new Set();
  if (!Array.isArray(board.columns) || board.columns.length === 0) {
    problems.push('The board needs "columns": a list with at least one column.');
  } else {
    board.columns.forEach((column, i) => {
      if (!isObject(column)) {
        problems.push(`Column ${i + 1} should have a "key" and a "name".`);
        return;
      }
      const label = isText(column.key) ? `Column "${column.key}"` : `Column ${i + 1}`;
      if (!isText(column.key)) problems.push(`${label} needs a "key".`);
      else if (columnKeys.has(column.key)) problems.push(`${label} appears twice; column keys must be different.`);
      if (!isText(column.name)) problems.push(`${label} needs a "name".`);
      if (isText(column.key) && !columnKeys.has(column.key)) {
        columnKeys.add(column.key);
        columns.push({ key: column.key, name: isText(column.name) ? column.name.trim() : '' });
      }
    });
  }

  const tasks = [];
  const taskKeys = new Set();
  if (!Array.isArray(board.tasks)) {
    problems.push('The board needs "tasks": a list (it can be empty).');
  } else {
    board.tasks.forEach((task, i) => {
      if (!isObject(task)) {
        problems.push(`Card ${i + 1} should be an object.`);
        return;
      }
      const label = isText(task.key) ? `Card "${task.key}"` : `Card ${i + 1}`;
      const before = problems.length;
      if (!isText(task.key)) problems.push(`${label} needs a "key".`);
      else if (taskKeys.has(task.key)) problems.push(`${label} appears twice; card keys must be different.`);
      if (!isText(task.column)) problems.push(`${label} needs a "column".`);
      else if (!columnKeys.has(task.column)) problems.push(`${label} is in column "${task.column}", which the file doesn't list.`);
      if (!isText(task.title)) problems.push(`${label} needs a "title".`);
      if (task.description != null && typeof task.description !== 'string') {
        problems.push(`${label}: "description" should be text.`);
      }
      if (task.priority != null && !PRIORITIES.includes(task.priority)) {
        problems.push(`${label}: "priority" should be low, medium or high, not ${show(task.priority)}.`);
      }
      if (task.tags != null && !(Array.isArray(task.tags) && task.tags.every((t) => typeof t === 'string'))) {
        problems.push(`${label}: "tags" should be a list of text.`);
      }
      if (task.dueDate != null && !isDateKey(task.dueDate)) {
        problems.push(`${label}: "dueDate" should be a date like 2026-12-09, or null, not ${show(task.dueDate)}.`);
      }
      if (isText(task.key)) taskKeys.add(task.key);
      if (problems.length > before) return;
      tasks.push({
        key: task.key,
        column: task.column,
        title: task.title.trim(),
        description: (task.description ?? '').trim(),
        priority: task.priority ?? 'medium',
        tags: cleanTags(task.tags),
        dueDate: task.dueDate ?? null,
      });
    });
  }

  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_PROBLEMS_SHOWN);
    const message = problems.length === 1
      ? "This board file can't be imported:"
      : `This board file has ${problems.length} problems, so nothing was imported:`;
    return failure(message, shown, problems.length - shown.length);
  }
  return { ok: true, board: { key: board.key, name: board.name.trim(), columns, tasks } };
}

// ---- Making and merging -----------------------------------------------------

const taskFields = (fileTask) => ({
  title: fileTask.title,
  description: fileTask.description,
  priority: fileTask.priority,
  tags: fileTask.tags,
  dueDate: fileTask.dueDate,
});

// A stored task's fields in the same shape (older tasks may lack some)
const storedFields = (task) => ({
  title: task.title ?? '',
  description: task.description ?? '',
  priority: task.priority || 'medium',
  tags: cleanTags(task.tags),
  dueDate: task.dueDate || null,
});

const sameFields = (a, b) => a.title === b.title
  && a.description === b.description
  && a.priority === b.priority
  && a.dueDate === b.dueDate
  && a.tags.length === b.tags.length
  && a.tags.every((tag, i) => tag === b.tags[i]);

// key -> item. Items an import made are found by their importKey; other items
// by their id (the key export gave them).
function indexByKey(items) {
  const map = new Map();
  for (const item of items) if (item.importKey && !map.has(item.importKey)) map.set(item.importKey, item);
  for (const item of items) if (!item.importKey && !map.has(item.id)) map.set(item.id, item);
  return map;
}

// The fields of a new board section made from a file (the caller adds `order`).
// Cards that start in a done column get no completedAt: the file doesn't say
// when they were finished.
export function boardFromFile(fileBoard, { makeId = newBoardItemId } = {}) {
  const columns = fileBoard.columns.map((c, order) => ({ id: makeId('col'), name: c.name, order, importKey: c.key }));
  const columnId = new Map(fileBoard.columns.map((c, i) => [c.key, columns[i].id]));
  const nextOrder = new Map();
  const tasks = fileBoard.tasks.map((t) => {
    const id = columnId.get(t.column);
    const order = nextOrder.get(id) ?? 0;
    nextOrder.set(id, order + 1);
    return { id: makeId('task'), ...taskFields(t), columnId: id, order, importKey: t.key, importColumn: t.column };
  });
  return {
    name: fileBoard.name,
    type: 'board',
    icon: 'kanban',
    parentId: null,
    importKey: fileBoard.key,
    columns,
    tasks,
  };
}

// Brings `board` (the latest stored board) up to date from a checked file.
// Returns { columns, tasks, changed, report }; `changed` is false when there is
// nothing to write. Report lists hold { id, title } (missing also `column`).
export function mergeBoardFile(board, fileBoard, {
  removeMissing = false,
  makeId = newBoardItemId,
  now = new Date().toISOString(),
} = {}) {
  const report = {
    added: [],
    changed: [],
    moved: [],
    unchanged: [],
    missing: [],
    removed: false,
    linked: 0,
    newColumns: [],
    renamedColumns: [],
  };
  let dirty = false;

  // Columns: matched by key, renamed from the file, new ones placed after the
  // file's previous column. None are removed or reordered.
  const storedColumns = [...(board.columns || [])].sort(byOrder);
  const columnByKey = indexByKey(storedColumns);
  const columnIdFor = new Map();
  const firstMatched = fileBoard.columns.map((c) => columnByKey.get(c.key)).find(Boolean);
  let columns = storedColumns;
  let anchorId = null;
  for (const fileColumn of fileBoard.columns) {
    const existing = columnByKey.get(fileColumn.key);
    if (existing) {
      if (existing.name !== fileColumn.name) {
        columns = columns.map((c) => (c.id === existing.id ? { ...c, name: fileColumn.name } : c));
        report.renamedColumns.push({ from: existing.name, to: fileColumn.name });
        dirty = true;
      }
      columnIdFor.set(fileColumn.key, existing.id);
      anchorId = existing.id;
      continue;
    }
    const column = { id: makeId('col'), name: fileColumn.name, importKey: fileColumn.key };
    let at = columns.length;
    if (anchorId) at = columns.findIndex((c) => c.id === anchorId) + 1;
    else if (firstMatched) at = columns.findIndex((c) => c.id === firstMatched.id);
    columns = [...columns.slice(0, at), column, ...columns.slice(at)];
    report.newColumns.push(fileColumn.name);
    columnIdFor.set(fileColumn.key, column.id);
    anchorId = column.id;
    dirty = true;
  }
  if (report.newColumns.length > 0) {
    columns = columns.map((c, order) => (c.order === order ? c : { ...c, order }));
  }

  // Tasks, in file order
  const before = board.tasks || [];
  const taskByKey = indexByKey(before);
  let tasks = before;
  for (const fileTask of fileBoard.tasks) {
    const columnId = columnIdFor.get(fileTask.column);
    const fields = taskFields(fileTask);
    const existing = taskByKey.get(fileTask.key);

    if (!existing) {
      const order = columnTasks(tasks, columnId).reduce((max, t) => Math.max(max, t.order ?? 0), -1) + 1;
      tasks = [...tasks, {
        id: makeId('task'),
        ...fields,
        columnId,
        order,
        importKey: fileTask.key,
        importColumn: fileTask.column,
      }];
      report.added.push({ id: null, title: fields.title });
      dirty = true;
      continue;
    }

    const current = tasks.find((t) => t.id === existing.id);
    const changed = !sameFields(storedFields(current), fields);
    // Moves only when the file itself moved it since the last import
    const fileMovedIt = current.importColumn !== fileTask.column;
    const patch = {
      ...(changed && fields),
      ...(current.importKey !== fileTask.key && { importKey: fileTask.key }),
      ...(fileMovedIt && { importColumn: fileTask.column }),
    };
    if (Object.keys(patch).length > 0) {
      tasks = tasks.map((t) => (t.id === current.id ? { ...t, ...patch } : t));
      dirty = true;
    }
    if (!current.importKey) report.linked += 1;
    const moves = fileMovedIt && current.columnId !== columnId;
    if (moves) tasks = applyTaskMove(tasks, current.id, columnId, Infinity);

    const entry = { id: current.id, title: fields.title };
    if (changed) report.changed.push(entry);
    if (moves) report.moved.push(entry);
    if (!changed && !moves) report.unchanged.push(entry);
  }

  // Cards an import made that the file no longer has: kept unless asked
  const fileKeys = new Set(fileBoard.tasks.map((t) => t.key));
  const missing = tasks.filter((t) => t.importKey && !fileKeys.has(t.importKey));
  const columnName = new Map(columns.map((c) => [c.id, c.name]));
  report.missing = missing.map((t) => ({
    id: t.id,
    title: t.title || 'Untitled task',
    column: columnName.get(t.columnId) ?? '',
  }));
  if (removeMissing && missing.length > 0) {
    const gone = new Set(missing.map((t) => t.id));
    tasks = tasks.filter((t) => !gone.has(t.id));
    for (const id of new Set(missing.map((t) => t.columnId))) {
      const orders = new Map(columnTasks(tasks, id).map((t, i) => [t.id, i]));
      tasks = tasks.map((t) => (orders.has(t.id) && t.order !== orders.get(t.id) ? { ...t, order: orders.get(t.id) } : t));
    }
    report.removed = true;
    dirty = true;
  }

  // completedAt for cards moved (or added) into or out of a done column
  tasks = stampCompletion(columns, before, tasks, now);

  return { columns, tasks, changed: dirty, report };
}

export function importCounts(report) {
  return {
    new: report.added.length,
    changed: report.changed.length,
    moved: report.moved.length,
    unchanged: report.unchanged.length,
    missing: report.missing.length,
  };
}

// ---- Size -------------------------------------------------------------------

const encoder = new TextEncoder();
const textSize = (s) => encoder.encode(s).length + 1;

// Storage size of a value by Firestore's published rules: strings are UTF-8
// bytes + 1, numbers and timestamps 8, booleans and null 1, maps the sum of
// their field names (+1 each) and values, arrays the sum of their values.
export function firestoreValueSize(value) {
  if (value === null || value === undefined) return 1;
  if (typeof value === 'boolean') return 1;
  if (typeof value === 'number') return 8;
  if (typeof value === 'string') return textSize(value);
  if (typeof value !== 'object') return 0;
  if (value instanceof Date || typeof value.toDate === 'function') return 8;
  if (Array.isArray(value)) return value.reduce((sum, v) => sum + firestoreValueSize(v), 0);
  return Object.entries(value).reduce(
    (sum, [k, v]) => (v === undefined ? sum : sum + textSize(k) + firestoreValueSize(v)),
    0,
  );
}

// users/{28-character uid}/sections/{20-character id}: each segment + 1, plus 16
const DOCUMENT_NAME_BYTES = 6 + 29 + 9 + 21 + 16;
// createdAt and updatedAt timestamps
const TIMESTAMPS_BYTES = 2 * (textSize('createdAt') + 8);

// Estimated stored size of a board document, in bytes
export function estimateBoardSize(board) {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = board;
  return DOCUMENT_NAME_BYTES + 32 + TIMESTAMPS_BYTES + firestoreValueSize(fields);
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function tooBigMessage(bytes) {
  return `This board would take ${formatBytes(bytes)}, more than the 1 MB one board can hold, so nothing was imported. Splitting the file into smaller boards would fit.`;
}

// ---- Planning (what the preview shows) --------------------------------------

export function findBoardsForKey(sections, trashedSections, key) {
  const carries = (s) => s.type === 'board' && keyOf(s) === key;
  return {
    live: sections.find(carries) || null,
    trashed: trashedSections.find(carries) || null,
  };
}

// Decides what importing `text` would do, without writing anything.
// targetBoardId: the open board, for "Update from a file". Returns one of
//   { kind: 'invalid', message, problems, more }
//   { kind: 'trashed' | 'other-board', file, message, board? }
//   { kind: 'create', file, board, size, tooBig }
//   { kind: 'update', file, board, merge, size, tooBig }
export function planBoardImport({
  text,
  sections = [],
  trashedSections = [],
  targetBoardId = null,
  removeMissing = false,
  makeId,
  now,
}) {
  const parsed = parseBoardFile(text);
  if (!parsed.ok) return { kind: 'invalid', ...parsed };
  const file = parsed.board;
  const found = findBoardsForKey(sections, trashedSections, file.key);

  let board = found.live;
  if (targetBoardId) {
    const target = sections.find((s) => s.id === targetBoardId);
    if (!target) {
      return { kind: 'other-board', file, message: 'This board is no longer here, so nothing was imported.' };
    }
    if (keyOf(target) !== file.key) {
      const owner = found.live || found.trashed;
      return {
        kind: 'other-board',
        file,
        board: owner,
        message: owner
          ? `This file belongs to the board "${owner.name}"${found.live ? '' : ', which is in Trash'}, not "${target.name}". Nothing was changed.`
          : `This file is for a board called "${file.name}", not "${target.name}". Nothing was changed.`,
      };
    }
    board = target;
  }

  if (board) {
    const merge = mergeBoardFile(board, file, { removeMissing, makeId, now });
    const size = estimateBoardSize({ ...board, columns: merge.columns, tasks: merge.tasks });
    return { kind: 'update', file, board, merge, size, tooBig: size > MAX_DOCUMENT_BYTES };
  }
  if (found.trashed) {
    return {
      kind: 'trashed',
      file,
      board: found.trashed,
      message: `The board "${found.trashed.name}" that this file updates is in Trash, so nothing was imported. Restore it from Trash and import the file again, or delete it there for good to make a new board from the file.`,
    };
  }
  const created = boardFromFile(file, { makeId });
  const size = estimateBoardSize({ ...created, order: 0 });
  return { kind: 'create', file, board: created, size, tooBig: size > MAX_DOCUMENT_BYTES };
}

// ---- Export -----------------------------------------------------------------

// The board in the file format. Every column and card goes out under its key
// (its importKey, else its id). Cards in a column that no longer exists are
// left out, because the file couldn't name their column.
export function boardToFile(board) {
  const columns = [...(board.columns || [])].sort(byOrder);
  const columnKey = new Map(columns.map((c) => [c.id, keyOf(c)]));
  const tasks = columns.flatMap((c) => columnTasks(board.tasks || [], c.id));
  return {
    format: BOARD_FILE_FORMAT,
    version: BOARD_FILE_VERSION,
    board: {
      key: keyOf(board),
      name: board.name?.trim() || 'Untitled board',
      columns: columns.map((c) => ({ key: keyOf(c), name: c.name?.trim() || 'Untitled column' })),
      tasks: tasks.map((t) => ({
        key: keyOf(t),
        column: columnKey.get(t.columnId),
        title: t.title?.trim() || 'Untitled task',
        description: (t.description || '').trim(),
        priority: PRIORITIES.includes(t.priority) ? t.priority : 'medium',
        tags: cleanTags(t.tags),
        dueDate: isDateKey(t.dueDate) ? t.dueDate : null,
      })),
    },
  };
}

export const boardFileText = (board) => `${JSON.stringify(boardToFile(board), null, 2)}\n`;

export function boardFileName(board) {
  const base = (board.name || 'Board')
    // eslint-disable-next-line no-control-regex -- strip characters file systems refuse
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100);
  return `${base || 'Board'}.json`;
}
