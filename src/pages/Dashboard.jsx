import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { useFirestore } from '../hooks/useFirestore';
import { useSidebar } from '../contexts/SidebarContext';
import { useFocusMode } from '../contexts/FocusModeContext';
import { useConfirm } from '../components/common/ConfirmDialog';
import Layout from '../components/layout/Layout';
import Header from '../components/layout/Header';
import WidgetDashboard from '../components/dashboard/Dashboard';
import SettingsModal from '../components/settings/SettingsModal';
import MoveToModal from '../components/sections/MoveToModal';
import TemplatePickerModal from '../components/templates/TemplatePickerModal';
import WritingStatsRecorder from '../components/writing/WritingStatsRecorder';
import GoogleCalendarSync from '../components/calendar/GoogleCalendarSync';
import { readStartPage } from '../components/calendar/glance/glanceSettings';
import BoardImportDialog from '../components/board/BoardImportDialog';
import { pickBoardFile } from '../components/board/pickBoardFile';

// Heavier views load on first use to keep the initial download small
const NoteEditor = lazy(() => import('../components/notes/NoteEditor'));
const KanbanBoard = lazy(() => import('../components/board/KanbanBoard'));
const ReadingList = lazy(() => import('../components/reading-list/ReadingList'));
const CalendarView = lazy(() => import('../components/calendar/CalendarView'));
const WeeklyReview = lazy(() => import('../components/review/WeeklyReview'));
const TagsView = lazy(() => import('../components/tags/TagsView'));
const TrashView = lazy(() => import('../components/trash/TrashView'));
const GlanceView = lazy(() => import('../components/calendar/glance/GlanceView'));

// Views that aren't a note/board/folder
const SPECIAL_VIEWS = {
  'reading-list': 'Reading List',
  calendar: 'Calendar',
  review: 'Weekly Review',
  tags: 'Tags',
  trash: 'Trash',
  glance: 'Glance',
};

const viewItem = (type, extra = {}) => ({ id: type, type, name: SPECIAL_VIEWS[type], ...extra });

function ViewSpinner() {
  return (
    <div className="flex-1 flex items-center justify-center bg-[var(--bg-page)]" role="status" aria-label="Loading">
      <div className="w-6 h-6 border-2 border-neutral-300 dark:border-neutral-700 border-t-neutral-600 dark:border-t-neutral-300 rounded-full animate-spin" />
    </div>
  );
}
import { Menu, Search, Plus, FileText, FileUp, Kanban, Folder, MoreVertical, Pencil, Trash2, Copy, Moon, Sun, Maximize2, BookOpen, Keyboard, CalendarDays, ClipboardList, Tag, Settings, FolderInput, LayoutTemplate } from 'lucide-react';
import Button from '../components/common/Button';
import Modal from '../components/common/Modal';
import CommandPalette from '../components/common/CommandPalette';
import QuickAdd from '../components/layout/QuickAdd';
import { useTheme } from '../contexts/ThemeContext';
import { defaultBoardColumns } from '../lib/defaults';
import { subtreeIds } from '../lib/sectionTree';

export default function Dashboard() {
  const { sections, loading, error: sectionsError, addSection, updateSection, deleteSection, duplicateSection } = useFirestore();
  const { toggle, close: closeSidebar, isOpen, isMobile } = useSidebar();
  const { focusMode, toggle: toggleFocusMode } = useFocusMode();
  const { isDark, toggle: toggleTheme } = useTheme();
  const confirm = useConfirm();
  // What's open: a section id, or a special view (reading list / calendar).
  // The section itself is always read from live data so it never goes stale.
  // Devices set to start on the glance calendar (Settings → Appearance) open on it
  const [selection, setSelectedItem] = useState(() => (readStartPage() === 'glance' ? viewItem('glance') : null));
  const isSpecialView = Boolean(selection && SPECIAL_VIEWS[selection.type]);
  const selectedItem = !selection ? null : isSpecialView ? selection : (sections.find(s => s.id === selection.id) || null);
  // One-shot navigation details: which paper, task or calendar day to open
  const [navParams, setNavParams] = useState({});
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState(null);
  // undefined = template picker closed; null/id = open, creating in that folder
  const [templateParentId, setTemplateParentId] = useState(undefined);
  const [isCreating, setIsCreating] = useState(false);
  const [itemMenuOpen, setItemMenuOpen] = useState(false);
  const [renameModalOpen, setRenameModalOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState(null);
  const [newName, setNewName] = useState('');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  // A chosen board file awaiting its preview: { name, text?, error?, targetBoardId? }
  const [boardImport, setBoardImport] = useState(null);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Cmd/Ctrl + K: Open search
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
      // Cmd/Ctrl + B: Toggle sidebar
      if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
        e.preventDefault();
        toggle();
      }
      // ?: open keyboard shortcuts help (only when not typing)
      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const el = document.activeElement;
        const tag = el?.tagName;
        const inEditable = tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable;
        if (!inEditable) {
          e.preventDefault();
          setShortcutsOpen(true);
        }
      }
      // Escape: Close modals
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setIsCreating(false);
        setItemMenuOpen(false);
        setShortcutsOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [toggle]);

  // Close dropdowns when clicking outside
  useEffect(() => {
    if (!isCreating && !itemMenuOpen) return;

    const handleClickOutside = () => {
      setIsCreating(false);
      setItemMenuOpen(false);
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, [isCreating, itemMenuOpen]);

  const handleSelect = useCallback((item) => {
    if (!item) {
      setSelectedItem(null);
      setNavParams({});
      if (isMobile) closeSidebar();
      return;
    }

    // Handle special views (reading list, calendar, review, tags, trash)
    if (SPECIAL_VIEWS[item.type]) {
      setSelectedItem(item);
      setNavParams({ paperId: item.paperId, date: item.date, tag: item.tag });
      if (isMobile) closeSidebar();
      return;
    }

    setSelectedItem({ id: item.id });
    setNavParams({ taskId: item.openTaskId });
    // Close the drawer on mobile after choosing something
    if (isMobile) closeSidebar();
  }, [isMobile, closeSidebar]);

  const getBreadcrumbs = () => {
    if (!selectedItem) return [{ label: 'Home' }];

    const crumbs = [{ label: 'Home', onClick: () => setSelectedItem(null) }];

    // Build parent chain
    const getParentChain = (item) => {
      const chain = [];
      let current = item;
      while (current) {
        chain.unshift(current);
        current = sections.find(s => s.id === current.parentId);
      }
      return chain;
    };

    const chain = getParentChain(selectedItem);
    chain.forEach((item, index) => {
      if (index < chain.length - 1) {
        crumbs.push({
          label: item.name,
          onClick: () => handleSelect(item),
        });
      } else {
        crumbs.push({ label: item.name });
      }
    });

    return crumbs;
  };

  const handleCreateItem = async (type) => {
    // New items go inside the open folder, next to the open note/board, or at the top level
    const isFolder = selectedItem && !isSpecialView
      && (selectedItem.type === 'folder' || (!selectedItem.type && sections.some(s => s.parentId === selectedItem.id)));
    const parentId = isFolder ? selectedItem.id : (!isSpecialView && selectedItem?.parentId) || null;
    const siblings = sections.filter(s => s.parentId === parentId);
    const maxOrder = siblings.length > 0 ? Math.max(...siblings.map(s => s.order || 0)) : -1;

    const newItem = {
      name: type === 'note' ? 'Untitled Note' : type === 'board' ? 'Untitled Board' : 'New Folder',
      type,
      parentId,
      order: maxOrder + 1,
      ...(type === 'board' && {
        columns: defaultBoardColumns(),
        tasks: [],
      }),
    };

    const newId = await addSection(newItem);
    if (newId) {
      // Navigate to the new item
      handleSelect({ id: newId, ...newItem });
    }
    setIsCreating(false);
  };

  // Opens the file picker (must run straight from a click or key press), then
  // the preview. targetBoardId: the open board, for "Update from a file".
  const startBoardImport = async (targetBoardId = null) => {
    const picked = await pickBoardFile();
    if (picked) setBoardImport({ ...picked, targetBoardId });
  };

  // Item action handlers
  const openRename = (item) => {
    setRenameTarget(item);
    setNewName(item.name);
    setRenameModalOpen(true);
  };

  const handleRename = () => {
    if (selectedItem) {
      openRename(selectedItem);
      setItemMenuOpen(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (renameTarget && newName.trim()) {
      await updateSection(renameTarget.id, { name: newName.trim() });
      setRenameModalOpen(false);
      setRenameTarget(null);
      setNewName('');
    }
  };

  const handleDuplicate = async () => {
    if (selectedItem) {
      await duplicateSection(selectedItem.id);
      setItemMenuOpen(false);
    }
  };

  const confirmDeleteSection = async (item) => {
    const childCount = subtreeIds(sections, item.id).length - 1;
    return confirm({
      title: `Move "${item.name}" to Trash?`,
      body: `${childCount > 0
        ? `The ${childCount} ${childCount === 1 ? 'item' : 'items'} inside it will move to Trash too. `
        : ''}You can restore ${childCount > 0 ? 'them' : 'it'} from Trash for 30 days.`,
      confirmLabel: 'Move to Trash',
      danger: false,
    });
  };

  const handleDelete = async () => {
    if (!selectedItem) return;
    setItemMenuOpen(false);
    const item = selectedItem;
    if (!(await confirmDeleteSection(item))) return;
    // Navigate to parent or home before deleting
    setSelectedItem(item.parentId ? { id: item.parentId } : null);
    await deleteSection(item.id);
  };

  const handleChildRename = (e, child) => {
    e.stopPropagation();
    openRename(child);
  };

  const handleChildDelete = async (e, child) => {
    e.stopPropagation();
    const ok = await confirmDeleteSection(child);
    if (ok) {
      // If we deleted the currently-selected item, navigate to its parent
      if (selectedItem && (selectedItem.id === child.id || sections.some(s => s.id === selectedItem.id && s.parentId === child.id))) {
        const parent = sections.find(s => s.id === child.parentId);
        setSelectedItem(parent ? { id: parent.id } : null);
      }
      await deleteSection(child.id);
    }
  };

  const renderContent = () => {
    if (loading) {
      return (
        <div className="flex-1 flex items-center justify-center bg-[#fafafa] dark:bg-neutral-950">
          <div className="w-6 h-6 border-2 border-neutral-300 border-t-neutral-600 rounded-full animate-spin" />
        </div>
      );
    }

    if (sectionsError) {
      return (
        <div className="flex-1 flex items-center justify-center p-6 bg-[#fafafa] dark:bg-neutral-950">
          <div role="alert" className="max-w-sm text-center">
            <p className="font-serif text-xl text-neutral-900 dark:text-neutral-100 mb-2">Couldn't load your workspace</p>
            <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-5">
              {sectionsError.code === 'permission-denied'
                ? 'Your account does not have permission to read this data.'
                : 'Check your connection and try again.'}
            </p>
            <Button onClick={() => window.location.reload()}>Try again</Button>
          </div>
        </div>
      );
    }

    if (selection && !selectedItem) {
      // The open item was deleted (possibly on another device)
      return <WidgetDashboard notes={sections.filter(s => s.type === 'note')} sections={sections} onSelect={handleSelect} />;
    }

    if (!selectedItem) {
      // Get all notes for the recent notes widget
      const allNotes = sections.filter(s => s.type === 'note' || (!s.type && !sections.some(child => child.parentId === s.id)));
      return <WidgetDashboard notes={allNotes} sections={sections} onSelect={handleSelect} />;
    }

    // Reading List special view
    if (selectedItem.type === 'reading-list') {
      return (
        <ReadingList
          key={navParams.paperId || 'reading-list'}
          initialPaperId={navParams.paperId}
          onOpenNote={(id) => handleSelect({ id })}
        />
      );
    }

    if (selectedItem.type === 'review') {
      return <WeeklyReview onSelect={handleSelect} />;
    }

    if (selectedItem.type === 'tags') {
      return <TagsView key={navParams.tag || 'tags'} initialTag={navParams.tag} onSelect={handleSelect} />;
    }

    if (selectedItem.type === 'trash') {
      return <TrashView onSelect={handleSelect} />;
    }

    if (selectedItem.type === 'glance') {
      return <GlanceView sections={sections} onClose={() => handleSelect(viewItem('calendar'))} />;
    }

    if (selectedItem.type === 'calendar') {
      return (
        <CalendarView
          key={navParams.date || 'calendar'}
          initialDate={navParams.date}
          sections={sections}
          onSelect={handleSelect}
        />
      );
    }

    if (selectedItem.type === 'board') {
      return (
        <KanbanBoard
          board={selectedItem}
          initialTaskId={navParams.taskId}
          onRename={(b) => openRename(b)}
          onUpdateFromFile={(b) => startBoardImport(b.id)}
          onDelete={async (id) => {
            setSelectedItem(selectedItem.parentId ? { id: selectedItem.parentId } : null);
            await deleteSection(id);
          }}
        />
      );
    }

    // Check if this is a folder with children
    const children = sections.filter(s => s.parentId === selectedItem.id);

    // If it's explicitly a note, or has no children (leaf node), show editor
    if (selectedItem.type === 'note' || (selectedItem.type !== 'folder' && children.length === 0)) {
      return (
        <NoteEditor
          note={selectedItem}
          sections={sections}
          updateSection={updateSection}
          onOpenNote={(id) => handleSelect({ id })}
          onDelete={async (id) => {
            setSelectedItem(selectedItem.parentId ? { id: selectedItem.parentId } : null);
            await deleteSection(id);
          }}
        />
      );
    }

    // Folder - show children
    return (
      <div className="flex-1 p-6 sm:p-10 bg-[#fafafa] dark:bg-neutral-950">
        <div className="flex items-center justify-between mb-6">
          <h2 className="font-serif text-2xl font-medium text-neutral-900 dark:text-neutral-100 tracking-tight">{selectedItem.name}</h2>
          <div className="relative">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsCreating(!isCreating); }}
              aria-haspopup="menu"
              aria-expanded={isCreating}
              className="flex items-center gap-2 px-3 py-2 text-sm text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-neutral-100 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg hover:border-neutral-300 dark:hover:border-neutral-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-300 dark:focus-visible:ring-neutral-600"
            >
              <Plus size={16} aria-hidden="true" />
              Add
            </button>
            {isCreating && (
              <div role="menu" aria-label="Add to folder" onClick={(e) => e.stopPropagation()} className="absolute right-0 top-full mt-2 w-48 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg shadow-lg dark:shadow-black/40 py-1 z-10">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleCreateItem('note')}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 focus:outline-none focus-visible:bg-neutral-50 dark:focus-visible:bg-neutral-800 transition-colors"
                >
                  <FileText size={16} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
                  New Note
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleCreateItem('board')}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 focus:outline-none focus-visible:bg-neutral-50 dark:focus-visible:bg-neutral-800 transition-colors"
                >
                  <Kanban size={16} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
                  New Board
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleCreateItem('folder')}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 focus:outline-none focus-visible:bg-neutral-50 dark:focus-visible:bg-neutral-800 transition-colors"
                >
                  <Folder size={16} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
                  New Folder
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setIsCreating(false); setTemplateParentId(selectedItem.id); }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 focus:outline-none focus-visible:bg-neutral-50 dark:focus-visible:bg-neutral-800 transition-colors"
                >
                  <LayoutTemplate size={16} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
                  From template…
                </button>
              </div>
            )}
          </div>
        </div>
        {children.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="w-16 h-16 bg-neutral-100 dark:bg-neutral-800 rounded-full flex items-center justify-center mb-4">
              <Folder size={24} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
            </div>
            <p className="text-neutral-500 dark:text-neutral-400 mb-4">This folder is empty</p>
            <div className="flex gap-3">
              <button
                onClick={() => handleCreateItem('note')}
                className="flex items-center gap-2 px-4 py-2 text-sm text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-neutral-100 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg hover:border-neutral-300 dark:hover:border-neutral-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-300 dark:focus-visible:ring-neutral-600"
              >
                <FileText size={16} aria-hidden="true" />
                Add Note
              </button>
              <button
                onClick={() => handleCreateItem('board')}
                className="flex items-center gap-2 px-4 py-2 text-sm text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-neutral-100 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg hover:border-neutral-300 dark:hover:border-neutral-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-300 dark:focus-visible:ring-neutral-600"
              >
                <Kanban size={16} aria-hidden="true" />
                Add Board
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {children.map((child) => (
              <div
                key={child.id}
                role="button"
                tabIndex={0}
                onClick={() => handleSelect(child)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSelect(child);
                  }
                }}
                className="relative p-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-left hover:border-neutral-300 dark:hover:border-neutral-700 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:focus:ring-neutral-600 transition-colors cursor-pointer group"
              >
                <div className="flex items-center gap-3 pr-24">
                  {child.type === 'note' && <FileText size={18} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />}
                  {child.type === 'board' && <Kanban size={18} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />}
                  {child.type === 'folder' && <Folder size={18} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />}
                  {!child.type && <FileText size={18} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />}
                  <p className="text-base text-neutral-900 dark:text-neutral-100 group-hover:text-neutral-700 dark:group-hover:text-neutral-300 truncate">{child.name}</p>
                </div>
                <div className="absolute top-3 right-3 flex items-center gap-1 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={(e) => handleChildRename(e, child)}
                    aria-label={`Rename ${child.name}`}
                    title="Rename"
                    className="p-1.5 text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200 bg-white dark:bg-neutral-900 rounded transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-300 dark:focus-visible:ring-neutral-600"
                  >
                    <Pencil size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setMoveTarget(child); }}
                    aria-label={`Move ${child.name}`}
                    title="Move to…"
                    className="p-1.5 text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200 bg-white dark:bg-neutral-900 rounded transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-300 dark:focus-visible:ring-neutral-600"
                  >
                    <FolderInput size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleChildDelete(e, child)}
                    aria-label={`Move ${child.name} to Trash`}
                    title="Move to Trash"
                    className="p-1.5 text-neutral-400 hover:text-rose-600 dark:text-neutral-500 dark:hover:text-rose-400 bg-white dark:bg-neutral-900 rounded transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 dark:focus-visible:ring-rose-800"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <Layout selectedId={selectedItem?.id} onSelect={handleSelect} onOpenSettings={() => setSettingsOpen(true)} onQuickAdd={() => setQuickAddOpen(true)}>
      <WritingStatsRecorder />
      <GoogleCalendarSync />
      {!focusMode && (
      <Header
        breadcrumbs={getBreadcrumbs()}
        actions={
          <>
            {!isMobile && !isOpen && (
              <Button variant="ghost" size="icon" onClick={toggle} aria-label="Open sidebar" title="Open sidebar (Ctrl+B)">
                <Menu className="w-5 h-5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSearchOpen(true)}
              title="Search (Ctrl+K)"
              aria-label="Search"
            >
              <Search className="w-5 h-5" />
            </Button>
            {/* Item actions menu - shown when viewing an item */}
            {selectedItem && !isSpecialView && (
              <div className="relative">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={(e) => { e.stopPropagation(); setItemMenuOpen(!itemMenuOpen); }}
                  title="More actions"
                  aria-label="More actions"
                  aria-haspopup="menu"
                  aria-expanded={itemMenuOpen}
                >
                  <MoreVertical className="w-5 h-5" />
                </Button>
                {itemMenuOpen && (
                  <div
                    role="menu"
                    aria-label="More actions"
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg shadow-lg dark:shadow-black/40 py-1 z-20"
                  >
                    <button
                      onClick={handleRename}
                      type="button"
                      role="menuitem"
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 active:bg-neutral-100 dark:active:bg-neutral-700 focus:outline-none focus-visible:bg-neutral-50 dark:focus-visible:bg-neutral-800 transition-colors touch-manipulation"
                    >
                      <Pencil size={16} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
                      Rename
                    </button>
                    <button
                      onClick={handleDuplicate}
                      type="button"
                      role="menuitem"
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 active:bg-neutral-100 dark:active:bg-neutral-700 focus:outline-none focus-visible:bg-neutral-50 dark:focus-visible:bg-neutral-800 transition-colors touch-manipulation"
                    >
                      <Copy size={16} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
                      Duplicate
                    </button>
                    <button
                      onClick={() => { setItemMenuOpen(false); setMoveTarget(selectedItem); }}
                      type="button"
                      role="menuitem"
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 active:bg-neutral-100 dark:active:bg-neutral-700 focus:outline-none focus-visible:bg-neutral-50 dark:focus-visible:bg-neutral-800 transition-colors touch-manipulation"
                    >
                      <FolderInput size={16} aria-hidden="true" className="text-neutral-400 dark:text-neutral-500" />
                      Move to…
                    </button>
                    <div role="separator" className="border-t border-neutral-100 dark:border-neutral-800 my-1" />
                    <button
                      onClick={handleDelete}
                      type="button"
                      role="menuitem"
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 active:bg-rose-100 dark:active:bg-rose-950/60 focus:outline-none focus-visible:bg-rose-50 dark:focus-visible:bg-rose-950/40 transition-colors touch-manipulation"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                      Delete
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        }
      />
      )}
      <Suspense fallback={<ViewSpinner />}>
        {renderContent()}
      </Suspense>

      {/* Phone quick add (the bottom bar's + button) */}
      <QuickAdd
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        sections={sections}
        onCreateNote={() => handleCreateItem('note')}
        onCreateBoard={() => handleCreateItem('board')}
        onImportBoard={() => startBoardImport()}
      />

      {/* Command Palette */}
      <CommandPalette
        open={searchOpen}
        onOpenChange={setSearchOpen}
        sections={sections}
        actions={[
          { id: 'add-note', label: 'New note', icon: FileText, keywords: 'create add', run: () => handleCreateItem('note') },
          { id: 'add-board', label: 'New board', icon: Kanban, keywords: 'create add tasks kanban', run: () => handleCreateItem('board') },
          { id: 'import-board', label: 'Import board from a file', icon: FileUp, keywords: 'json upload kanban update load', run: () => startBoardImport() },
          { id: 'add-folder', label: 'New folder', icon: Folder, keywords: 'create add', run: () => handleCreateItem('folder') },
          { id: 'add-from-template', label: 'New note from template', icon: LayoutTemplate, keywords: 'create add template supervision meeting summary', run: () => setTemplateParentId(null) },
          { id: 'calendar', label: 'Open Calendar', icon: CalendarDays, keywords: 'schedule events agenda todo day week month google', run: () => handleSelect(viewItem('calendar')) },
          { id: 'glance', label: 'Open glance calendar', icon: CalendarDays, keywords: 'full screen screensaver e-ink boox today week month', run: () => handleSelect(viewItem('glance')) },
          { id: 'reading-list', label: 'Open Reading List', icon: BookOpen, keywords: 'papers references', run: () => handleSelect(viewItem('reading-list')) },
          { id: 'review', label: 'Open Weekly Review', icon: ClipboardList, keywords: 'progress summary supervision week', run: () => handleSelect(viewItem('review')) },
          { id: 'tags', label: 'Open Tags', icon: Tag, keywords: 'labels filter', run: () => handleSelect(viewItem('tags')) },
          { id: 'trash', label: 'Open Trash', icon: Trash2, keywords: 'deleted restore bin', run: () => handleSelect(viewItem('trash')) },
          { id: 'settings', label: 'Settings', icon: Settings, keywords: 'appearance theme colour color font backup export preferences', run: () => setSettingsOpen(true) },
          ...(selectedItem && !isSpecialView ? [{ id: 'move', label: `Move "${selectedItem.name}" to…`, icon: FolderInput, keywords: 'folder relocate', run: () => setMoveTarget(selectedItem) }] : []),
          { id: 'toggle-dark', label: isDark ? 'Switch to light mode' : 'Switch to dark mode', icon: isDark ? Sun : Moon, keywords: 'theme color', run: toggleTheme },
          { id: 'toggle-focus', label: focusMode ? 'Exit focus mode' : 'Enter focus mode', icon: Maximize2, keywords: 'distraction-free zen', shortcut: 'Ctrl+Shift+F', run: toggleFocusMode },
          { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard, keywords: 'help hotkeys', shortcut: '?', run: () => setShortcutsOpen(true) },
        ]}
        onNavigate={handleSelect}
      />

      {/* Rename Modal */}
      <Modal
        isOpen={renameModalOpen}
        onClose={() => {
          setRenameModalOpen(false);
          setRenameTarget(null);
          setNewName('');
        }}
        title="Rename"
        size="sm"
      >
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Enter new name…"
          aria-label="New name"
          autoFocus
          className="w-full px-4 py-3 text-base bg-white dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:ring-2 focus:ring-neutral-300 dark:focus:ring-neutral-600 focus:border-neutral-300 dark:focus:border-neutral-600 outline-none"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              handleRenameSubmit();
            }
          }}
        />
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="secondary" onClick={() => { setRenameModalOpen(false); setRenameTarget(null); setNewName(''); }}>
            Cancel
          </Button>
          <Button onClick={handleRenameSubmit}>
            Save
          </Button>
        </div>
      </Modal>

      {/* Keyboard shortcuts help */}
      <Modal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title="Keyboard shortcuts"
        size="sm"
      >
        <ul className="space-y-3" aria-label="Keyboard shortcuts">
          {[
            { keys: 'Ctrl + K', label: 'Open command palette' },
            { keys: 'Ctrl + B', label: 'Toggle sidebar' },
            { keys: 'Ctrl + Shift + F', label: 'Toggle focus mode' },
            { keys: '?', label: 'Show this help' },
            { keys: 'Esc', label: 'Close modals / exit focus mode' },
            { keys: 'Enter', label: 'Confirm forms; save inline edits' },
          ].map((row) => (
            <li key={row.keys} className="flex items-center justify-between gap-4">
              <span className="text-sm text-neutral-700 dark:text-neutral-200">{row.label}</span>
              <kbd className="text-xs px-2 py-1 bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded text-neutral-600 dark:text-neutral-300 font-mono whitespace-nowrap">
                {row.keys}
              </kbd>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-xs text-neutral-400 dark:text-neutral-500">
          On Mac, Ctrl works the same way (or use ⌘).
        </p>
      </Modal>
      <SettingsModal isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} onImportBoard={() => startBoardImport()} />
      {/* After Settings, so the preview opens on top of it */}
      <BoardImportDialog
        request={boardImport}
        onClose={() => setBoardImport(null)}
        onOpenBoard={(id) => {
          setBoardImport(null);
          setSettingsOpen(false);
          handleSelect({ id });
        }}
      />
      <MoveToModal isOpen={Boolean(moveTarget)} item={moveTarget} onClose={() => setMoveTarget(null)} />
      <TemplatePickerModal
        isOpen={templateParentId !== undefined}
        parentId={templateParentId ?? null}
        onClose={() => setTemplateParentId(undefined)}
        onCreated={(id) => { setTemplateParentId(undefined); handleSelect({ id }); }}
      />
    </Layout>
  );
}
