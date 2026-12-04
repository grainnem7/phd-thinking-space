import { useState } from 'react';
import { formatDistanceToNow, format } from 'date-fns';
import { Download, FileArchive, FileUp, Info, RotateCcw } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { useFirestore } from '../../hooks/useFirestore';
import { useConfirm } from '../common/ConfirmDialog';
import Button from '../common/Button';

const lastBackupKey = (uid) => `last-backup:${uid || 'anonymous'}`;

function readLastBackup(uid) {
  try {
    const value = localStorage.getItem(lastBackupKey(uid));
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  } catch {
    return null;
  }
}

function writeLastBackup(uid, date) {
  try {
    localStorage.setItem(lastBackupKey(uid), date.toISOString());
  } catch {
    // Storage unavailable: the time just isn't remembered
  }
}

function ActionCard({ icon, title, description, buttonLabel, busyLabel, busy, disabled, onClick }) {
  const Icon = icon;
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-4 bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-800 rounded-xl">
      <div className="flex items-start gap-3 flex-1 min-w-0">
        <Icon size={18} aria-hidden="true" className="mt-0.5 flex-shrink-0 text-neutral-400 dark:text-neutral-500" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">{title}</p>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-0.5">{description}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClick}
        disabled={busy || disabled}
        className="self-end sm:self-auto flex-shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2 text-sm rounded-lg bg-accent text-accent-fg hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-300 dark:focus-visible:ring-neutral-600"
      >
        {busy ? busyLabel : buttonLabel}
      </button>
    </div>
  );
}

// Backups and exports of all data, and importing a board from a board file.
// (A full backup can't be restored yet.)
export default function DataSettings({ onImportBoard }) {
  const { user, isDemo } = useAuth();
  const { sections, resetToDefaults } = useFirestore();
  const confirm = useConfirm();
  const uid = user?.uid;
  const [lastBackup, setLastBackup] = useState(() => readLastBackup(uid));
  const [busy, setBusy] = useState(null); // 'backup' | 'markdown'
  const [message, setMessage] = useState(null);

  const handleBackup = async () => {
    if (!user) return;
    setBusy('backup');
    setMessage(null);
    try {
      const { downloadBackup } = await import('../../lib/backup');
      const backup = await downloadBackup({ user, isDemo });
      const when = new Date();
      writeLastBackup(uid, when);
      setLastBackup(when);
      setMessage(backup.errors
        ? { error: true, text: `Backup downloaded, but some data couldn't be read: ${Object.keys(backup.errors).join(', ')}.` }
        : { text: 'Backup downloaded.' });
    } catch (err) {
      console.error('Backup failed:', err);
      setMessage({ error: true, text: "Couldn't create the backup. Check your connection and try again." });
    } finally {
      setBusy(null);
    }
  };

  const handleMarkdown = async () => {
    setBusy('markdown');
    setMessage(null);
    try {
      const { downloadNotesMarkdown } = await import('../../lib/backup');
      const count = await downloadNotesMarkdown(sections);
      setMessage({ text: `Exported ${count} ${count === 1 ? 'note' : 'notes'} as Markdown.` });
    } catch (err) {
      console.error('Markdown export failed:', err);
      setMessage({ error: true, text: "Couldn't export your notes. Please try again." });
    } finally {
      setBusy(null);
    }
  };

  const handleReset = async () => {
    const count = sections.length;
    const ok = await confirm({
      title: 'Reset all data',
      body: `This permanently deletes all your notes, boards and folders, including anything in Trash (${count} ${count === 1 ? 'item' : 'items'} in total), and brings back the starter sections. It can’t be undone, so download a backup first.`,
      confirmLabel: 'Delete all & reset',
      danger: true,
    });
    if (!ok) return;
    await resetToDefaults();
    setMessage({ text: 'Everything has been reset to the starter sections.' });
  };

  const noteCount = sections.filter((s) => s.type === 'note' || !s.type).length;

  return (
    <div className="space-y-6">
      <section aria-labelledby="backup-heading">
        <h3 id="backup-heading" className="text-xs text-neutral-400 dark:text-neutral-500 uppercase tracking-widest font-medium mb-3">Backup</h3>
        <div className="space-y-3">
          <ActionCard
            icon={Download}
            title="Download backup"
            description={isDemo
              ? 'A JSON file with everything in this demo session.'
              : 'A JSON file with all your notes, boards, papers, calendar, dashboard, reviews, templates and settings — including items in Trash.'}
            buttonLabel="Download backup"
            busyLabel="Preparing…"
            busy={busy === 'backup'}
            disabled={!user || Boolean(busy)}
            onClick={handleBackup}
          />
          <ActionCard
            icon={FileArchive}
            title="Export notes as Markdown"
            description={`A .zip with one Markdown file per note (${noteCount}), in folders matching your sidebar.`}
            buttonLabel="Export .zip"
            busyLabel="Exporting…"
            busy={busy === 'markdown'}
            disabled={Boolean(busy) || noteCount === 0}
            onClick={handleMarkdown}
          />
        </div>
      </section>

      <section aria-labelledby="boards-heading">
        <h3 id="boards-heading" className="text-xs text-neutral-400 dark:text-neutral-500 uppercase tracking-widest font-medium mb-3">Boards</h3>
        <ActionCard
          icon={FileUp}
          title="Import board from a file"
          description="Make a board from a board file (.json), or bring a board you imported before up to date. You see what will change before anything is saved."
          buttonLabel="Choose file…"
          disabled={!onImportBoard}
          onClick={onImportBoard}
        />
      </section>

      <section aria-labelledby="reset-heading">
        <h3 id="reset-heading" className="text-xs text-neutral-400 dark:text-neutral-500 uppercase tracking-widest font-medium mb-3">Start over</h3>
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-4 border border-rose-200 dark:border-rose-900/60 rounded-xl">
          <div className="flex items-start gap-3 flex-1 min-w-0">
            <RotateCcw size={18} className="mt-0.5 flex-shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">Reset to defaults</p>
              <p className="text-sm text-neutral-500 dark:text-neutral-400">Deletes all notes, boards and folders and restores the starter sections.</p>
            </div>
          </div>
          <Button variant="danger" onClick={handleReset}>Reset…</Button>
        </div>
      </section>

      <div role="status" aria-live="polite">
        {message && (
          <p className={`text-sm ${message.error ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
            {message.text}
          </p>
        )}
      </div>

      <div className="space-y-2 text-sm text-neutral-500 dark:text-neutral-400">
        <p>
          Last backup:{' '}
          <span className="text-neutral-900 dark:text-neutral-100">
            {lastBackup
              ? <time dateTime={lastBackup.toISOString()} title={format(lastBackup, 'd MMM yyyy, HH:mm')}>{formatDistanceToNow(lastBackup, { addSuffix: true })}</time>
              : 'Never on this device'}
          </span>
        </p>
        <p className="flex items-start gap-2">
          <Info size={14} aria-hidden="true" className="mt-0.5 flex-shrink-0" />
          <span>Attached PDFs aren’t included — keep your own copies of those files. Backups are for safekeeping; they can’t be imported back yet.</span>
        </p>
      </div>
    </div>
  );
}
