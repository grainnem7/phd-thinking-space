# Board files: import, update and export

Date: 2026-12-04
Status: design, built on `feature/board-file-import`

## Goal

Load a kanban board from a JSON file, bring it up to date from a newer copy of
the same file, and write a board back out in the same format. The first use
is a board for another project whose adviser keeps about 120 cards in one
file and changes it after every step. It is also a first step towards
importing a backup.

## The file

```json
{
  "format": "thinking_space_board",
  "version": 1,
  "board": {
    "key": "garden_shed",
    "name": "Garden Shed",
    "columns": [
      { "key": "ideas", "name": "Ideas" },
      { "key": "done", "name": "Done" }
    ],
    "tasks": [
      {
        "key": "paint_door",
        "column": "ideas",
        "title": "Paint the door",
        "description": "Plain text.",
        "priority": "high",
        "tags": ["outside"],
        "dueDate": "2026-12-09"
      }
    ]
  }
}
```

- `format` must be `thinking_space_board` and `version` must be `1`.
- `board.key` and `board.name` are non-empty text. `columns` is a non-empty
  list and `tasks` a list (it may be empty).
- Column and task keys are non-empty text, unique within their list. A
  task's `column` names one of the file's column keys. `title` is non-empty.
- `description` is text (missing or null means empty). `priority` is `low`,
  `medium` or `high` (missing means `medium`, the app's default). `tags` is a
  list of text, cleaned by the app's own `cleanTags`. `dueDate` is
  `YYYY-MM-DD` (a real date) or null.
- Titles and descriptions are trimmed, as the task form does.
- Unknown fields anywhere are ignored.
- A bad file gives a plain message listing what is wrong (the first five
  problems and a count of the rest) and changes nothing.

## What a board remembers

| Where | Field | Meaning |
| --- | --- | --- |
| board | `importKey` | the file's `board.key` |
| column | `importKey` | the file's column key |
| task | `importKey` | the file's task key |
| task | `importColumn` | the column key the last import put the task in |

**The key of** a board, column or task is its `importKey`, or its `id` if it
has none. This one rule is used both ways: import matches by it and export
writes it. A board that was made by hand, exported, edited and imported again
is therefore matched as the same board, with the same columns and cards.

Duplicating a board drops the board's `importKey`, so two boards never carry
the same file. No Firestore rule change is needed: the rules let a user write
any field under `users/{uid}`.

## Import when no board carries the file's key

A new board at the top level of the sidebar, named from the file, with the
file's columns and tasks in the file's order. The board, every column and
every task get their `importKey`, and every task gets `importColumn`.
Tasks that land in a done column get no `completedAt`, because the file does
not say when they were finished. Without this, a first import would fill this
week's Weekly Review with old work.

## Import when a board with the key exists

The merge runs inside `mutateSection`, starting from the latest stored board,
in one write, like every other board change.

- **Columns** are matched by key. A changed name is taken from the file. A new
  column is placed after the column that comes before it in the file, or
  before the first matched column if it is the file's first. Existing columns
  are never removed or reordered, and columns added by hand are left alone.
- **A task new in the file** goes at the end of its column.
- **A task already on the board** takes title, description, priority, tags and
  due date from the file. It moves (to the end of the file's column) only when
  the file's column differs from its `importColumn`. A card dragged by hand
  therefore stays where it is until the file itself moves it. A task matched
  by its `id` (a hand-made card that went out in an export) has no
  `importColumn`, so it goes to the file's column if it is not already there.
  It then gets its `importKey` and `importColumn` like any imported card.
- **A task with an `importKey` that the file no longer has** is left alone and
  listed in the preview. One tick box, off by default, removes such tasks.
- **Tasks without a key in the file** (made by hand and never exported) are
  never touched.
- Moves use the board helpers `applyTaskMove` and `stampCompletion`, so order
  stays 0…n−1 and `completedAt` is set or cleared as for a drag.
- The board keeps its own name. It may have been renamed by hand, and the
  preview shows the file's name when it differs.
- If the only board with the key is in Trash, the import says so and stops.
- "Update from a file" on an open board only accepts a file whose key is that
  board's key. Any other file gets a plain message naming the board it
  belongs to, or a button to import it as a new board.

## Preview and result

Nothing is written until the preview is accepted. The preview shows the
board's name, whether it will be made or updated, and counts of cards that are
new, changed, moved, unchanged and no longer in the file. It also lists new
and renamed columns, the cards no longer in the file (with the tick box) and
how much of the one-board size limit the result uses. The buttons are Import
and Cancel. When the board already matches the file, it says so and offers
only Close. Afterwards one line says what was done, with a button to open the
board.

## Export

"Export as a file" downloads `<board name>.json` in the same format: columns
in board order, tasks by column then by position, every item under its key.
Export writes nothing to the board. Tasks in a column that no longer exists
are left out, because the file could not name their column.

## Where it lives

- **Import board from a file:** in the command palette next to "New board",
  in the phone's + sheet, and in Settings → Data & backup under a new
  "Boards" heading.
- **Update from a file** and **Export as a file:** in the open board's ⋮
  menu, between Rename and Delete board.
- Both paths open the same preview dialog. It works in demo mode, because it
  only uses `addSection` and `mutateSection`.

## Size

A board is one Firestore document, limited to 1 MiB (1,048,576 bytes). The
size is estimated with Firestore's published storage-size rules (strings are
UTF-8 bytes + 1, numbers 8, field names bytes + 1, 32 bytes per document,
plus the document's path and the two timestamps). An import whose result
would pass the limit is refused with a plain message, both in the preview and
again inside the write.

## Architecture

| File | Purpose |
| --- | --- |
| `src/lib/boardOps.js` | Pure task helpers moved out of `useBoards.js` (`isDoneColumn`, `columnTasks`, `applyTaskMove`, `stampCompletion`); `useBoards.js` re-exports them |
| `src/lib/boardFile.js` | Pure: parse and check a file, find the board for a key, plan an import, build a new board, merge into an existing one, export, estimate the document size. No React, no Firebase |
| `src/lib/boardFile.test.js` | The cases below, run with Node's built-in test runner |
| `src/lib/download.js` | `downloadBlob`, moved out of `backup.js` so export does not load Firestore helpers |
| `src/components/board/BoardImportDialog.jsx` | Preview, Import/Cancel, result line |
| `src/components/board/pickBoardFile.js` | Opens the file picker and reads the chosen file |

Changes: `KanbanBoard.jsx` (menu items), `pages/Dashboard.jsx` (palette
action, dialog state, wiring), `QuickAdd.jsx`, `SettingsModal.jsx`,
`DataSettings.jsx`, `SectionsContext.jsx` (duplicate drops `importKey`),
`useBoards.js` (imports from `boardOps.js`), `README.md`.

## Verification

- `npm test` (`node --test`, built into Node; no new dependency) runs these
  cases against the pure merge: a first import; the same file again, where
  nothing changes; a card dragged by hand and then the same file, where it
  stays; the file moves that card, and it moves; a card dropped from the
  file, listed and kept (and removed with the tick box); a card added by
  hand, untouched; a renamed column; bad files. Also: a new column's place,
  Trash, the size limit, and export followed by import changing nothing.
- `npm run lint` and `npm run build` pass.
- In demo mode, with a real 118-card file: import, the preview counts, a drag
  followed by the same file, export, and the size the board reaches.

## Out of scope

- Restoring a full backup (this is the board-sized first step).
- Deleting or reordering columns from a file.
- Merging edits made to the same card both by hand and in the file: the file
  wins for the fields it carries.
