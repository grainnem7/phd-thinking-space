import { useId, useMemo, useState } from 'react';
import Modal from '../common/Modal';
import Button from '../common/Button';
import { useFirestore } from '../../hooks/useFirestore';
import { useAuth } from '../../hooks/useAuth';
import {
  estimateBoardSize,
  formatBytes,
  importCounts,
  MAX_DOCUMENT_BYTES,
  mergeBoardFile,
  planBoardImport,
  tooBigMessage,
} from '../../lib/boardFile';

const MISSING_SHOWN = 8;

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function updateSummary(name, report) {
  const c = importCounts(report);
  const parts = [
    c.new && `${plural(c.new, 'new card')}`,
    c.changed && `${c.changed} changed`,
    c.moved && `${c.moved} moved`,
    `${c.unchanged} unchanged`,
  ].filter(Boolean);
  let line = `Updated "${name}": ${parts.join(', ')}`;
  if (report.newColumns.length) line += `, ${plural(report.newColumns.length, 'new column')}`;
  if (c.missing) {
    line += report.removed
      ? `; removed ${plural(c.missing, 'card')} no longer in the file`
      : `; kept ${plural(c.missing, 'card')} no longer in the file`;
  }
  return `${line}.`;
}

function Count({ label, value }) {
  return (
    // Label first for screen readers; the number shows above it
    <div className="flex flex-col-reverse justify-end px-3 py-2 rounded-lg bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-100 dark:border-neutral-800">
      <dt className="text-xs text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="text-lg font-medium tabular-nums text-neutral-900 dark:text-neutral-100">{value}</dd>
    </div>
  );
}

function Actions({ children }) {
  return <div className="flex flex-wrap justify-end gap-2 mt-6">{children}</div>;
}

function Message({ error, children }) {
  return (
    <p className={`text-sm leading-relaxed ${error ? 'text-rose-600 dark:text-rose-400' : 'text-neutral-700 dark:text-neutral-200'}`}>
      {children}
    </p>
  );
}

function ImportBody({ request, onClose, onOpenBoard }) {
  const { sections, trashedSections, addSection, mutateSection } = useFirestore();
  const { isDemo } = useAuth();
  const checkboxId = useId();
  const [removeMissing, setRemoveMissing] = useState(false);
  // Leave "Update from a file" for a plain import (the file is for another board)
  const [ignoreTarget, setIgnoreTarget] = useState(false);
  // 'preview' | 'working' | { done, boardId } | { error }
  const [status, setStatus] = useState('preview');

  const targetBoardId = ignoreTarget ? null : request.targetBoardId ?? null;
  const plan = useMemo(() => (request.error ? null : planBoardImport({
    text: request.text,
    sections,
    trashedSections,
    targetBoardId,
    removeMissing,
  })), [request, sections, trashedSections, targetBoardId, removeMissing]);

  if (status?.done || status?.error) {
    return (
      <div role="status">
        <Message error={Boolean(status.error)}>{status.done || status.error}</Message>
        <Actions>
          {status.boardId && onOpenBoard && (
            <Button variant="secondary" onClick={() => onOpenBoard(status.boardId)}>Open board</Button>
          )}
          <Button onClick={onClose} autoFocus>Done</Button>
        </Actions>
      </div>
    );
  }

  if (request.error || plan.kind === 'invalid' || plan.kind === 'trashed' || plan.kind === 'other-board') {
    const owner = plan?.kind === 'other-board' ? plan.board : null;
    const canSwitch = plan?.kind === 'other-board' && request.targetBoardId && (!owner || !owner.deletedAt)
      && sections.some((s) => s.id === request.targetBoardId);
    return (
      <div>
        <Message error>{request.error || plan.message}</Message>
        {plan?.problems?.length > 0 && (
          <ul className="mt-3 space-y-1.5 text-sm text-neutral-700 dark:text-neutral-200 list-disc pl-5">
            {plan.problems.map((p) => <li key={p}>{p}</li>)}
            {plan.more > 0 && <li className="list-none -ml-5 text-neutral-500 dark:text-neutral-400">…and {plural(plan.more, 'more problem')}.</li>}
          </ul>
        )}
        <Actions>
          {canSwitch && (
            <Button variant="secondary" onClick={() => setIgnoreTarget(true)}>
              {owner ? `Update "${owner.name}" instead` : 'Make a new board instead'}
            </Button>
          )}
          <Button onClick={onClose} autoFocus>Close</Button>
        </Actions>
      </div>
    );
  }

  const isCreate = plan.kind === 'create';
  const report = isCreate ? null : plan.merge.report;
  const counts = isCreate
    ? { new: plan.board.tasks.length, changed: 0, moved: 0, unchanged: 0, missing: 0 }
    : importCounts(report);
  const nothingToDo = !isCreate && !plan.merge.changed;
  const name = isCreate ? plan.board.name : plan.board.name || 'Untitled board';
  const working = status === 'working';

  const handleImport = async () => {
    setStatus('working');
    try {
      if (isCreate) {
        const topLevel = sections.filter((s) => (s.parentId ?? null) === null);
        const order = topLevel.reduce((max, s) => Math.max(max, s.order ?? 0), -1) + 1;
        const boardId = await addSection({ ...plan.board, order });
        setStatus({
          done: `Made the board "${name}" with ${plural(plan.board.tasks.length, 'card')} in ${plural(plan.board.columns.length, 'column')}.`,
          boardId,
        });
        return;
      }

      // Merge again from the latest stored board, in the same write
      let outcome = null;
      await mutateSection(plan.board.id, (latest) => {
        if (latest.deletedAt) {
          outcome = { error: `"${name}" moved to Trash before the import, so nothing was changed.` };
          return {};
        }
        const merge = mergeBoardFile(latest, plan.file, { removeMissing });
        const size = estimateBoardSize({ ...latest, columns: merge.columns, tasks: merge.tasks });
        if (size > MAX_DOCUMENT_BYTES) {
          outcome = { error: tooBigMessage(size) };
          return {};
        }
        outcome = { report: merge.report };
        return merge.changed ? { columns: merge.columns, tasks: merge.tasks } : {};
      });
      if (!outcome && !isDemo) {
        setStatus({ error: `"${name}" is no longer here, so nothing was changed.` });
      } else if (outcome?.error) {
        setStatus({ error: outcome.error });
      } else {
        // Demo mode may apply the change after this point; the preview's numbers stand in
        setStatus({ done: updateSummary(name, outcome?.report ?? report), boardId: plan.board.id });
      }
    } catch (err) {
      console.error('Board import failed:', err);
      setStatus({ error: "Couldn't save the board. Check your connection and try again; nothing was changed." });
    }
  };

  return (
    <div>
      <p className="font-serif text-xl font-medium text-neutral-900 dark:text-neutral-100 break-words">{name}</p>
      <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
        {isCreate
          ? `A new board at the top level of your sidebar, with ${plural(plan.board.columns.length, 'column')}.`
          : `Brings this board up to date from ${request.name ? `“${request.name}”` : 'the file'}.`}
        {!isCreate && plan.file.name !== plan.board.name && ` The file calls it “${plan.file.name}”; the board keeps its name.`}
      </p>

      <dl className="mt-4 grid grid-cols-3 sm:grid-cols-5 gap-2" aria-label="Cards">
        <Count label="New" value={counts.new} />
        <Count label="Changed" value={counts.changed} />
        <Count label="Moved" value={counts.moved} />
        <Count label="Unchanged" value={counts.unchanged} />
        <Count label="No longer in the file" value={counts.missing} />
      </dl>

      {report && (report.newColumns.length > 0 || report.renamedColumns.length > 0) && (
        <ul className="mt-3 space-y-1 text-sm text-neutral-600 dark:text-neutral-300">
          {report.newColumns.length > 0 && <li>New {report.newColumns.length === 1 ? 'column' : 'columns'}: {report.newColumns.join(', ')}</li>}
          {report.renamedColumns.map((r) => <li key={`${r.from}>${r.to}`}>Column “{r.from}” becomes “{r.to}”</li>)}
        </ul>
      )}

      {counts.moved > 0 && counts.changed > 0 && report.moved.some((m) => report.changed.some((c) => c.id === m.id)) && (
        <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">A card can be both changed and moved.</p>
      )}

      {report && report.missing.length > 0 && (
        <div className="mt-4 p-3 rounded-lg border border-neutral-200 dark:border-neutral-800">
          <p className="text-sm text-neutral-700 dark:text-neutral-200">
            {report.missing.length === 1
              ? `This card is no longer in the file. ${removeMissing ? 'It will be removed.' : 'It stays on the board.'}`
              : `These ${report.missing.length} cards are no longer in the file. ${removeMissing ? 'They will be removed.' : 'They stay on the board.'}`}
          </p>
          <ul className="mt-2 space-y-1 text-sm text-neutral-600 dark:text-neutral-300">
            {report.missing.slice(0, MISSING_SHOWN).map((m) => (
              <li key={m.id} className="truncate">
                {m.title}
                {m.column && <span className="text-neutral-400 dark:text-neutral-500"> · {m.column}</span>}
              </li>
            ))}
            {report.missing.length > MISSING_SHOWN && (
              <li className="text-neutral-400 dark:text-neutral-500">and {report.missing.length - MISSING_SHOWN} more</li>
            )}
          </ul>
          <label htmlFor={checkboxId} className="mt-3 flex items-center gap-2.5 min-h-[44px] sm:min-h-0 text-sm text-neutral-700 dark:text-neutral-200 cursor-pointer">
            <input
              id={checkboxId}
              type="checkbox"
              checked={removeMissing}
              onChange={(e) => setRemoveMissing(e.target.checked)}
              className="w-4 h-4 accent-rose-600"
            />
            Remove {report.missing.length === 1 ? 'it' : 'them'} from the board
          </label>
        </div>
      )}

      {nothingToDo ? (
        <div className="mt-4">
          <Message>
            {report.missing.length > 0
              ? `Apart from ${report.missing.length === 1 ? 'the card' : 'the cards'} no longer in the file, the board already matches it. Tick the box to remove ${report.missing.length === 1 ? 'it' : 'them'}, or close.`
              : 'The board already matches this file. There is nothing to import.'}
          </Message>
        </div>
      ) : plan.tooBig ? (
        <div className="mt-4"><Message error>{tooBigMessage(plan.size)}</Message></div>
      ) : (
        <p className="mt-4 text-xs text-neutral-500 dark:text-neutral-400">
          {!isCreate && counts.new + counts.changed + counts.moved === 0 && !report.removed && report.newColumns.length + report.renamedColumns.length === 0 && report.linked > 0
            ? `The cards already match the file; importing records the file’s keys on ${plural(report.linked, 'card')}. `
            : ''}
          The board will use about {formatBytes(plan.size)} of the 1 MB one board can hold.
        </p>
      )}

      <Actions>
        {nothingToDo ? (
          <Button onClick={onClose} autoFocus>Close</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={working}>Cancel</Button>
            <Button onClick={handleImport} disabled={working || plan.tooBig}>
              {working ? 'Importing…' : 'Import'}
            </Button>
          </>
        )}
      </Actions>
    </div>
  );
}

// Preview of a board file import; nothing is written until Import is chosen.
// request: { name, text?, error?, targetBoardId? } from pickBoardFile.
export default function BoardImportDialog({ request, onClose, onOpenBoard }) {
  return (
    <Modal
      isOpen={Boolean(request)}
      onClose={onClose}
      title={request?.targetBoardId ? 'Update from a file' : 'Import board from a file'}
      size="lg"
    >
      {request && <ImportBody request={request} onClose={onClose} onOpenBoard={onOpenBoard} />}
    </Modal>
  );
}
