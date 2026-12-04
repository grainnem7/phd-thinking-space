// Run with `npm test` (Node's built-in test runner; no dependencies).
// The cases from the board-file spec, on a small invented board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boardFromFile,
  boardToFile,
  estimateBoardSize,
  importCounts,
  MAX_DOCUMENT_BYTES,
  mergeBoardFile,
  parseBoardFile,
  planBoardImport,
} from './boardFile.js';
import { applyTaskMove, columnTasks } from './boardOps.js';

const NOW = '2026-12-04T12:00:00.000Z';

// Deterministic ids: col-1, task-2, ...
function idMaker() {
  let n = 0;
  return (prefix) => `${prefix}-${++n}`;
}

function gardenFile(edit) {
  const file = {
    format: 'thinking_space_board',
    version: 1,
    exported: '2026-12-01', // unknown fields are ignored
    board: {
      key: 'garden_shed',
      name: 'Garden Shed',
      columns: [
        { key: 'ideas', name: 'Ideas' },
        { key: 'doing', name: 'Doing' },
        { key: 'done', name: 'Done' },
      ],
      tasks: [
        { key: 'paint_door', column: 'ideas', title: 'Paint the door', description: 'Green.', priority: 'high', tags: ['Outside'], dueDate: '2026-12-09' },
        { key: 'fix_roof', column: 'doing', title: 'Fix the roof', description: '', priority: 'medium', tags: [], dueDate: null },
        { key: 'clear_path', column: 'ideas', title: 'Clear the path', priority: 'low', tags: ['outside', 'weekend'] },
        { key: 'buy_hinges', column: 'done', title: 'Buy hinges', description: 'Brass.', priority: 'low', tags: [], dueDate: null, colour: 'ignored' },
      ],
    },
  };
  edit?.(file.board);
  return JSON.stringify(file);
}

// What the app stores after an import: the section plus its id
function firstImport(text = gardenFile()) {
  const plan = planBoardImport({ text, makeId: idMaker() });
  assert.equal(plan.kind, 'create');
  return { id: 'board-1', ...plan.board, order: 0 };
}

const taskByKey = (board, key) => board.tasks.find((t) => t.importKey === key);
const columnByKey = (board, key) => board.columns.find((c) => c.importKey === key);
const titlesIn = (board, columnKey) => columnTasks(board.tasks, columnByKey(board, columnKey).id).map((t) => t.title);

// Applies a plan the way the dialog does (the write goes through mutateSection)
function applyUpdate(board, text, options = {}) {
  const plan = planBoardImport({ text, sections: [board], makeId: idMaker(), now: NOW, ...options });
  assert.equal(plan.kind, 'update');
  const next = plan.merge.changed ? { ...board, columns: plan.merge.columns, tasks: plan.merge.tasks } : board;
  return { plan, board: next, counts: importCounts(plan.merge.report) };
}

test('first import makes a board with the file\'s columns and cards, in order, remembering keys', () => {
  const plan = planBoardImport({ text: gardenFile(), makeId: idMaker() });
  assert.equal(plan.kind, 'create');
  const board = plan.board;
  assert.equal(board.name, 'Garden Shed');
  assert.equal(board.type, 'board');
  assert.equal(board.parentId, null);
  assert.equal(board.importKey, 'garden_shed');
  assert.deepEqual(board.columns.map((c) => [c.name, c.order, c.importKey]), [
    ['Ideas', 0, 'ideas'], ['Doing', 1, 'doing'], ['Done', 2, 'done'],
  ]);
  const withId = { id: 'board-1', ...board };
  assert.deepEqual(titlesIn(withId, 'ideas'), ['Paint the door', 'Clear the path']);
  assert.deepEqual(titlesIn(withId, 'doing'), ['Fix the roof']);
  const door = taskByKey(withId, 'paint_door');
  assert.equal(door.importColumn, 'ideas');
  assert.deepEqual(door.tags, ['outside'], 'tags go through cleanTags');
  assert.equal(door.dueDate, '2026-12-09');
  assert.equal(taskByKey(withId, 'clear_path').description, '');
  assert.equal(taskByKey(withId, 'buy_hinges').colour, undefined, 'unknown fields are ignored');
  assert.equal(taskByKey(withId, 'buy_hinges').completedAt, undefined, 'no invented completion date');
  assert.ok(board.tasks.every((t) => Object.values(t).every((v) => v !== undefined)), 'no undefined values (Firestore refuses them)');
});

test('the same file again changes nothing', () => {
  const board = firstImport();
  const { plan, counts } = applyUpdate(board, gardenFile());
  assert.equal(plan.merge.changed, false);
  assert.deepEqual(counts, { new: 0, changed: 0, moved: 0, unchanged: 4, missing: 0 });
});

test('a card dragged by hand stays where it is when the same file comes again', () => {
  let board = firstImport();
  const door = taskByKey(board, 'paint_door');
  // What a drag does (moveTask -> applyTaskMove)
  board = { ...board, tasks: applyTaskMove(board.tasks, door.id, columnByKey(board, 'doing').id, 0) };
  assert.deepEqual(titlesIn(board, 'doing'), ['Paint the door', 'Fix the roof']);

  const { plan, board: after, counts } = applyUpdate(board, gardenFile());
  assert.equal(plan.merge.changed, false);
  assert.equal(counts.moved, 0);
  assert.deepEqual(titlesIn(after, 'doing'), ['Paint the door', 'Fix the roof']);
});

test('when the file moves that card, it moves (to the end of the file\'s column)', () => {
  let board = firstImport();
  const door = taskByKey(board, 'paint_door');
  board = { ...board, tasks: applyTaskMove(board.tasks, door.id, columnByKey(board, 'doing').id, 0) };

  const moved = gardenFile((b) => { b.tasks[0].column = 'done'; });
  const { board: after, counts } = applyUpdate(board, moved);
  assert.equal(counts.moved, 1);
  assert.deepEqual(titlesIn(after, 'done'), ['Buy hinges', 'Paint the door']);
  assert.deepEqual(titlesIn(after, 'doing'), ['Fix the roof']);
  assert.ok(after.tasks.every((t) => columnTasks(after.tasks, t.columnId).indexOf(t) === t.order), 'order stays 0..n-1');
  const doorAfter = taskByKey(after, 'paint_door');
  assert.equal(doorAfter.importColumn, 'done');
  assert.equal(doorAfter.completedAt, NOW, 'moving into Done stamps completedAt, as a drag does');

  // And the same newer file again leaves it alone
  const again = applyUpdate(after, moved);
  assert.equal(again.plan.merge.changed, false);
});

test('a card dropped from the file is listed and kept; the tick box removes it', () => {
  const board = firstImport();
  const dropped = gardenFile((b) => { b.tasks = b.tasks.filter((t) => t.key !== 'paint_door'); });

  const kept = applyUpdate(board, dropped);
  assert.equal(kept.counts.missing, 1);
  assert.deepEqual(kept.plan.merge.report.missing.map((m) => [m.title, m.column]), [['Paint the door', 'Ideas']]);
  assert.equal(kept.plan.merge.changed, false, 'kept means nothing is written');
  assert.ok(taskByKey(kept.board, 'paint_door'));

  const removed = applyUpdate(board, dropped, { removeMissing: true });
  assert.equal(taskByKey(removed.board, 'paint_door'), undefined);
  assert.deepEqual(titlesIn(removed.board, 'ideas'), ['Clear the path']);
  assert.equal(taskByKey(removed.board, 'clear_path').order, 0, 'the column is renumbered');
});

test('a card added by hand is never touched or listed', () => {
  let board = firstImport();
  const handMade = { id: 'task-by-hand', title: 'Oil the lock', description: '', columnId: columnByKey(board, 'ideas').id, priority: 'medium', tags: [], dueDate: null, order: 2 };
  board = { ...board, tasks: [...board.tasks, handMade] };

  const changedFile = gardenFile((b) => {
    b.tasks[0].title = 'Paint the door blue';
    b.tasks.push({ key: 'new_shelf', column: 'ideas', title: 'Put up a shelf' });
  });
  const { board: after, counts, plan } = applyUpdate(board, changedFile);
  assert.deepEqual(counts, { new: 1, changed: 1, moved: 0, unchanged: 3, missing: 0 });
  assert.equal(after.tasks.find((t) => t.id === 'task-by-hand'), handMade, 'same object: untouched');
  assert.deepEqual(titlesIn(after, 'ideas'), ['Paint the door blue', 'Clear the path', 'Oil the lock', 'Put up a shelf']);
  assert.equal(plan.merge.report.missing.length, 0);
});

test('a renamed column takes the file\'s name; a new column goes in the file\'s place; hand-made columns stay', () => {
  let board = firstImport();
  board = { ...board, columns: [...board.columns, { id: 'col-by-hand', name: 'Someday', order: 3 }] };

  const renamed = gardenFile((b) => {
    b.columns[1].name = 'In progress';
    b.columns.splice(2, 0, { key: 'check', name: 'To check' });
  });
  const { board: after, plan } = applyUpdate(board, renamed);
  assert.deepEqual(after.columns.map((c) => [c.name, c.order]), [
    ['Ideas', 0], ['In progress', 1], ['To check', 2], ['Done', 3], ['Someday', 4],
  ]);
  assert.equal(columnByKey(after, 'doing').id, columnByKey(board, 'doing').id, 'same column, new name');
  assert.deepEqual(titlesIn(after, 'doing'), ['Fix the roof']);
  assert.deepEqual(plan.merge.report.renamedColumns, [{ from: 'Doing', to: 'In progress' }]);
  assert.deepEqual(plan.merge.report.newColumns, ['To check']);

  // A column removed from the file is never removed from the board
  const fewer = applyUpdate(after, gardenFile((b) => { b.columns = b.columns.filter((c) => c.key !== 'doing'); b.tasks = b.tasks.filter((t) => t.column !== 'doing'); }));
  assert.ok(columnByKey(fewer.board, 'doing'));
});

test('a bad file gives a plain message and plans nothing', () => {
  const cases = [
    ['{ not json', /can't be read as JSON/],
    [JSON.stringify({ format: 'something_else', version: 1, board: {} }), /"format" should be "thinking_space_board"/],
    [JSON.stringify({ format: 'thinking_space_board', version: 2, board: {} }), /version 2, and this app reads version 1/],
    [JSON.stringify([1, 2]), /one JSON object/],
  ];
  for (const [text, pattern] of cases) {
    const plan = planBoardImport({ text });
    assert.equal(plan.kind, 'invalid');
    assert.match(plan.message, pattern);
    assert.equal(plan.board, undefined);
  }

  const broken = parseBoardFile(gardenFile((b) => {
    b.tasks[0].priority = 'urgent';
    b.tasks[1].column = 'later';
    b.tasks[2].dueDate = '2026-02-30';
    b.tasks[3].key = 'paint_door';
    b.columns.push({ key: 'ideas', name: 'Again' });
    b.tasks.push({ key: 'no_title', column: 'ideas', title: '  ' });
  }));
  assert.equal(broken.ok, false);
  assert.match(broken.message, /6 problems, so nothing was imported/);
  assert.deepEqual(broken.problems, [
    'Column "ideas" appears twice; column keys must be different.',
    'Card "paint_door": "priority" should be low, medium or high, not "urgent".',
    'Card "fix_roof" is in column "later", which the file doesn\'t list.',
    'Card "clear_path": "dueDate" should be a date like 2026-12-09, or null, not "2026-02-30".',
    'Card "paint_door" appears twice; card keys must be different.',
  ]);
  assert.equal(broken.more, 1);
});

test('a board in Trash stops the import; a file for another board is refused', () => {
  const board = firstImport();
  const trashed = { ...board, deletedAt: NOW, trashRootId: board.id };
  const plan = planBoardImport({ text: gardenFile(), sections: [], trashedSections: [trashed] });
  assert.equal(plan.kind, 'trashed');
  assert.match(plan.message, /"Garden Shed" that this file updates is in Trash/);

  const other = { id: 'board-2', type: 'board', name: 'Thesis', columns: [], tasks: [] };
  const refused = planBoardImport({ text: gardenFile(), sections: [other, board], targetBoardId: 'board-2' });
  assert.equal(refused.kind, 'other-board');
  assert.match(refused.message, /belongs to the board "Garden Shed", not "Thesis"/);
});

test('an import that would pass Firestore\'s 1 MiB document limit is refused', () => {
  const huge = gardenFile((b) => {
    for (let i = 0; i < 300; i++) b.tasks.push({ key: `note_${i}`, column: 'ideas', title: `Note ${i}`, description: 'x'.repeat(4000) });
  });
  const plan = planBoardImport({ text: huge, makeId: idMaker() });
  assert.equal(plan.kind, 'create');
  assert.ok(plan.size > MAX_DOCUMENT_BYTES);
  assert.equal(plan.tooBig, true);

  const small = planBoardImport({ text: gardenFile(), makeId: idMaker() });
  assert.equal(small.tooBig, false);
  assert.ok(small.size > 500 && small.size < 3000, `about 1-2 KB, got ${small.size}`);
});

test('export, then import of the same file, changes nothing (hand-made board round trip)', () => {
  // A board made by hand: no import keys anywhere
  const handBoard = {
    id: 'Xk2pQ7',
    type: 'board',
    name: 'Thesis',
    columns: [{ id: 'todo', name: 'To Do', order: 0 }, { id: 'done', name: 'Done', order: 1 }],
    tasks: [
      { id: 'task-a', title: 'Draft chapter 3', columnId: 'todo', order: 0, description: '', priority: 'high', tags: ['Writing'], dueDate: null },
      { id: 'task-b', title: 'Ethics form', columnId: 'done', order: 0, completedAt: NOW },
    ],
  };
  const file = boardToFile(handBoard);
  assert.equal(file.board.key, 'Xk2pQ7');
  assert.deepEqual(file.board.tasks.map((t) => [t.key, t.column, t.priority]), [['task-a', 'todo', 'high'], ['task-b', 'done', 'medium']]);

  const plan = planBoardImport({ text: JSON.stringify(file), sections: [handBoard], now: NOW });
  assert.equal(plan.kind, 'update', 'found by its id');
  assert.deepEqual(importCounts(plan.merge.report), { new: 0, changed: 0, moved: 0, unchanged: 2, missing: 0 });
  assert.equal(plan.merge.report.linked, 2);

  // Imported boards export with the file's own keys
  const imported = firstImport();
  assert.deepEqual(boardToFile(imported).board.tasks.map((t) => t.key), ['paint_door', 'clear_path', 'fix_roof', 'buy_hinges']);
  assert.ok(estimateBoardSize(imported) > 0);
});

test('mergeBoardFile does not change the board it is given', () => {
  const board = firstImport();
  const snapshot = JSON.stringify(board);
  mergeBoardFile(board, parseBoardFile(gardenFile((b) => { b.tasks[0].column = 'done'; b.columns[0].name = 'Maybe'; })).board, { removeMissing: true, makeId: idMaker(), now: NOW });
  assert.equal(JSON.stringify(board), snapshot);
});

test('boardFromFile keeps ids unique across columns and tasks', () => {
  const board = boardFromFile(parseBoardFile(gardenFile()).board);
  const ids = [...board.columns, ...board.tasks].map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
});
