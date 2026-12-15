import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  Flag,
  History,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Search,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { computeTaskProgress, formatMoney, getDateKey } from '@shared/finance';
import { strings } from '@shared/i18n';
import type {
  CurrencyCode,
  Subtask,
  Task,
  TaskHistoryAction,
  TaskPriority,
  TaskStatus,
} from '@shared/schemas';
import { BottomSheet } from '../components/BottomSheet';
import { useMaliUser } from '../hooks/useMaliUser';
import { useDisplayFx } from '../lib/fxRates';
import {
  addTaskNote,
  attachSpendToTask,
  deleteTask,
  deleteTaskNote,
  makeId,
  saveTask,
} from '../lib/maliData';
import { useUiStore } from '../store/uiStore';

type TaskFilter = 'active' | 'today' | 'upcoming' | 'priority' | 'association' | 'done';

const PRIORITY_META: Record<TaskPriority, { label: string; cls: string }> = {
  urgent: { label: 'Urgent', cls: 'text-red-600 dark:text-red-400' },
  high: { label: 'High', cls: 'text-amber-600 dark:text-amber-400' },
  med: { label: 'Medium', cls: 'text-slate-600 dark:text-slate-400' },
  low: { label: 'Low', cls: 'text-slate-400 dark:text-slate-500' },
};

const PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  med: 2,
  low: 3,
};

const HISTORY_ACTION_LABELS: Record<TaskHistoryAction, string> = {
  created: 'Created',
  status: 'Status',
  edited: 'Edited',
  subtask_added: 'Subtask',
  subtask_toggled: 'Subtask',
  note_added: 'Note',
  note_deleted: 'Note',
  spend_linked: 'Spend',
};

function formatTaskTimestamp(raw: string | unknown): string {
  if (!raw) return '';
  let d: Date | null = null;
  if (typeof raw === 'string') {
    d = new Date(raw);
  } else if (typeof raw === 'object' && raw !== null && 'toDate' in raw && typeof (raw as { toDate: () => Date }).toDate === 'function') {
    d = (raw as { toDate: () => Date }).toDate();
  }
  if (!d || Number.isNaN(d.getTime())) return typeof raw === 'string' ? raw : '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toTimestampMs(raw: string | unknown): number {
  if (!raw) return 0;
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof raw === 'object' && raw !== null && 'toDate' in raw && typeof (raw as { toDate: () => Date }).toDate === 'function') {
    return (raw as { toDate: () => Date }).toDate().getTime();
  }
  return 0;
}

export const TasksPage: React.FC<{ data: ReturnType<typeof useMaliUser> }> = ({ data }) => {
  const { user, profile, accounts, tasks, people, businesses, transactions, transactionGroups, activityLogs } = data;
  const openAddSheet = useUiStore((s) => s.openAddSheet);
  const openEditTransaction = useUiStore((s) => s.openEditTransaction);
  const pushToast = useUiStore((s) => s.pushToast);

  const currency = (profile?.currency || 'RWF') as CurrencyCode;
  const displayFx = useDisplayFx(currency, accounts, transactions);
  const today = getDateKey();

  const [filter, setFilter] = useState<TaskFilter>('active');
  const [search, setSearch] = useState('');
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [editingTask, setEditingTask] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPriority, setEditPriority] = useState<TaskPriority>('med');
  const [editDue, setEditDue] = useState('');
  const [editAssocType, setEditAssocType] = useState<Task['associationType']>('none');
  const [editAssocId, setEditAssocId] = useState('');
  const [editAssocLabel, setEditAssocLabel] = useState('');
  const [savingTask, setSavingTask] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const [deletingTask, setDeletingTask] = useState(false);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [completingTask, setCompletingTask] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  // Create form state
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPriority, setNewPriority] = useState<TaskPriority>('med');
  const [newDue, setNewDue] = useState(today);
  const [newAssocType, setNewAssocType] = useState<Task['associationType']>('none');
  const [newAssocId, setNewAssocId] = useState('');
  const [newAssocLabel, setNewAssocLabel] = useState('');
  const [newCollabs, setNewCollabs] = useState<string[]>([]);

  // Detail & Spend Prompt state
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [newNoteText, setNewNoteText] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  const [spendPromptTask, setSpendPromptTask] = useState<Task | null>(null);
  const [attachTxIds, setAttachTxIds] = useState<string[]>([]);
  const [attachGroupIds, setAttachGroupIds] = useState<string[]>([]);

  useEffect(() => {
    if (!selectedTask) return;
    const live = tasks.find((t) => t.id === selectedTask.id);
    if (live) setSelectedTask(live);
  }, [tasks]);

  const timelineEntries = useMemo(() => {
    if (!selectedTask) return [];
    const base = (selectedTask.history ?? []).map((h) => ({
      id: h.id,
      action: h.action,
      summary: h.summary,
      detail: h.detail,
      timestamp: h.timestamp,
      ms: toTimestampMs(h.timestamp),
    }));
    const earliestBaseMs =
      base.length > 0 ? Math.min(...base.map((b) => b.ms || Date.now())) : Number.POSITIVE_INFINITY;

    const legacyLogs = activityLogs
      .filter((log) => log.entityType === 'task' && log.entityId === selectedTask.id)
      .map((log) => {
        const ms = toTimestampMs(log.createdAt);
        return {
          id: log.id,
          action: 'edited' as TaskHistoryAction,
          summary: log.summary,
          detail: log.after || log.before,
          timestamp: log.createdAt,
          ms,
        };
      })
      .filter((l) => base.length === 0 || (l.ms > 0 && l.ms < earliestBaseMs - 5000));

    return [...base, ...legacyLogs].sort((a, b) => b.ms - a.ms);
  }, [selectedTask, activityLogs]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = tasks.filter((t) => {
      if (q && !t.title.toLowerCase().includes(q) && !(t.associationLabel || '').toLowerCase().includes(q)) {
        return false;
      }
      if (filter === 'done') return t.status === 'done';
      if (t.status === 'done') return false;
      if (filter === 'today') return !t.dueDate || t.dueDate <= today;
      return true;
    });

    if (filter === 'priority') {
      return [...list].sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
    }
    if (filter === 'upcoming') {
      return [...list].sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'));
    }
    return list;
  }, [tasks, filter, search, today]);

  const groupedByAssoc = useMemo(() => {
    const groups = new Map<string, Task[]>();
    for (const t of filteredTasks) {
      const key = t.associationLabel || (t.associationType === 'none' ? 'Personal' : t.associationType);
      const arr = groups.get(key) || [];
      arr.push(t);
      groups.set(key, arr);
    }
    return Array.from(groups.entries());
  }, [filteredTasks]);

  const resetCreateForm = () => {
    setNewTitle('');
    setNewDesc('');
    setNewPriority('med');
    setNewDue(today);
    setNewAssocType('none');
    setNewAssocId('');
    setNewAssocLabel('');
    setNewCollabs([]);
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !newTitle.trim() || creatingTask) return;
    setCreatingTask(true);
    try {
      let label = newAssocLabel.trim();
      if (newAssocType === 'business' && newAssocId) {
        label = businesses.find((b) => b.id === newAssocId)?.name || label;
      } else if (newAssocType === 'person' && newAssocId) {
        label = people.find((p) => p.id === newAssocId)?.name || label;
      }

      await saveTask(user.uid, {
        title: newTitle.trim(),
        description: newDesc.trim() || undefined,
        status: 'todo',
        progress: 0,
        priority: newPriority,
        dueDate: newDue || undefined,
        associationType: newAssocType,
        associationId: newAssocId || undefined,
        associationLabel: label || undefined,
        collaborators: newCollabs,
        subtasks: [],
        linkedTransactionIds: [],
        linkedGroupIds: [],
        totalSpent: 0,
      });
      resetCreateForm();
      setCreateOpen(false);
      pushToast({ message: 'Task added', tone: 'success' });
    } catch {
      pushToast({ message: 'Could not save task. Please try again.', tone: 'error' });
    } finally {
      setCreatingTask(false);
    }
  };

  const toggleSubtask = async (task: Task, subId: string) => {
    if (!user) return;
    const prevTask = task;
    const nextSubs: Subtask[] = task.subtasks.map((s) => (s.id === subId ? { ...s, done: !s.done } : s));
    const nextProgress = computeTaskProgress(nextSubs, task.progress);
    const updated: Task = { ...task, subtasks: nextSubs, progress: nextProgress };
    setSelectedTask(updated);
    try {
      const saved = await saveTask(user.uid, updated);
      setSelectedTask(saved);
    } catch {
      setSelectedTask(prevTask);
      pushToast({ message: 'Could not update subtask. Please try again.', tone: 'error' });
    }
  };

  const addSubtask = async () => {
    if (!user || !selectedTask || !newSubtaskTitle.trim() || addingSubtask) return;
    setAddingSubtask(true);
    const prevTask = selectedTask;
    const draftTitle = newSubtaskTitle.trim().slice(0, 120);
    try {
      const nextSubs: Subtask[] = [
        ...selectedTask.subtasks,
        { id: makeId('sub'), title: draftTitle, done: false },
      ];
      const nextProgress = computeTaskProgress(nextSubs, selectedTask.progress);
      const updated: Task = { ...selectedTask, subtasks: nextSubs, progress: nextProgress };
      setSelectedTask(updated);
      setNewSubtaskTitle('');
      const saved = await saveTask(user.uid, updated);
      setSelectedTask(saved);
    } catch {
      setSelectedTask(prevTask);
      setNewSubtaskTitle(draftTitle);
      pushToast({ message: 'Could not add subtask. Please try again.', tone: 'error' });
    } finally {
      setAddingSubtask(false);
    }
  };

  const handleAddNote = async () => {
    if (!user || !selectedTask || !newNoteText.trim() || addingNote) return;
    setAddingNote(true);
    try {
      const saved = await addTaskNote(user.uid, selectedTask, newNoteText);
      setSelectedTask(saved);
      setNewNoteText('');
      pushToast({ message: 'Note added', tone: 'success' });
    } catch {
      pushToast({ message: 'Could not add note. Please try again.', tone: 'error' });
    } finally {
      setAddingNote(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!user || !selectedTask || deletingNoteId) return;
    setDeletingNoteId(noteId);
    try {
      const saved = await deleteTaskNote(user.uid, selectedTask, noteId);
      setSelectedTask(saved);
      pushToast({ message: 'Note removed', tone: 'neutral' });
    } catch {
      pushToast({ message: 'Could not remove note. Please try again.', tone: 'error' });
    } finally {
      setDeletingNoteId(null);
    }
  };

  const openTaskDetail = (task: Task) => {
    setSelectedTask(task);
    setEditingTask(false);
    setNewNoteText('');
    setNewSubtaskTitle('');
    setEditTitle(task.title);
    setEditDesc(task.description || '');
    setEditPriority(task.priority);
    setEditDue(task.dueDate || '');
    setEditAssocType(task.associationType);
    setEditAssocId(task.associationId || '');
    setEditAssocLabel(task.associationLabel || '');
  };

  const handleSaveTaskEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedTask || !editTitle.trim()) return;
    setSavingTask(true);
    try {
      let label = editAssocLabel.trim();
      if (editAssocType === 'business' && editAssocId) {
        label = businesses.find((b) => b.id === editAssocId)?.name || label;
      } else if (editAssocType === 'person' && editAssocId) {
        label = people.find((p) => p.id === editAssocId)?.name || label;
      }
      const updated = await saveTask(user.uid, {
        ...selectedTask,
        title: editTitle.trim(),
        description: editDesc.trim() || undefined,
        priority: editPriority,
        dueDate: editDue || undefined,
        associationType: editAssocType,
        associationId: editAssocId || undefined,
        associationLabel: label || undefined,
      });
      setSelectedTask(updated);
      setEditingTask(false);
      pushToast({ message: 'Task updated', tone: 'success' });
    } catch {
      pushToast({ message: 'Could not update task. Please try again.', tone: 'error' });
    } finally {
      setSavingTask(false);
    }
  };

  const handleOpenMarkDone = (task: Task) => {
    setSelectedTask(null);
    setEditingTask(false);
    setAttachTxIds([]);
    setAttachGroupIds([]);
    setSpendPromptTask(task);
  };

  const handleFinishMarkDone = async () => {
    if (!user || !spendPromptTask || completingTask) return;
    setCompletingTask(true);
    try {
      const txObjs = transactions.filter((t) => attachTxIds.includes(t.id));
      const grpObjs = transactionGroups.filter((g) => attachGroupIds.includes(g.id));
      await attachSpendToTask(user.uid, spendPromptTask, {
        transactionsToAdd: txObjs,
        groupsToAdd: grpObjs,
        markDone: true,
      });
      setAttachTxIds([]);
      setAttachGroupIds([]);
      setSpendPromptTask(null);
      pushToast({ message: 'Task completed', tone: 'success' });
    } catch {
      pushToast({ message: 'Could not complete task. Please try again.', tone: 'error' });
    } finally {
      setCompletingTask(false);
    }
  };

  const renderTaskCard = (task: Task) => {
    const pMeta = PRIORITY_META[task.priority];
    const collabNames = task.collaborators
      .map((pid) => people.find((p) => p.id === pid)?.name)
      .filter(Boolean) as string[];

    return (
      <div
        key={task.id}
        className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-4 flex items-start gap-3"
      >
        <button
          type="button"
          aria-label={task.status === 'done' ? 'Completed' : 'Mark done'}
          onClick={() => {
            if (task.status !== 'done') handleOpenMarkDone(task);
          }}
          className="mt-0.5 min-h-[32px] min-w-[32px] flex items-center justify-center text-slate-400 hover:text-[#0D7A5F]"
        >
          {task.status === 'done' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
          ) : (
            <Circle className="w-5 h-5" />
          )}
        </button>

        <button
          type="button"
          onClick={() => openTaskDetail(task)}
          className="flex-1 min-w-0 text-left"
        >
          <div className="flex items-start justify-between gap-2">
            <span
              className={`text-sm font-semibold ${
                task.status === 'done'
                  ? 'line-through text-slate-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {task.title}
            </span>
            {task.totalSpent > 0 && (
              <span className="font-money text-xs font-semibold text-slate-700 dark:text-slate-300 shrink-0">
                {displayFx.format(task.totalSpent, 'RWF', { compact: true })}
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span className={`inline-flex items-center gap-1 font-medium ${pMeta.cls}`}>
              <Flag className="w-3 h-3" />
              {pMeta.label}
            </span>
            {task.dueDate && (
              <>
                <span aria-hidden="true">·</span>
                <span>{task.dueDate}</span>
              </>
            )}
            {task.associationLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{task.associationLabel}</span>
              </>
            )}
            {collabNames.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>with: {collabNames.join(', ')}</span>
              </>
            )}
            {(task.notes?.length ?? 0) > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {task.notes.length} {task.notes.length === 1 ? 'note' : 'notes'}
                </span>
              </>
            )}
          </div>

          {(task.subtasks.length > 0 || task.progress > 0) && (
            <div className="mt-2.5 flex items-center gap-2">
              <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div className="h-full bg-[#0D7A5F]" style={{ width: `${task.progress}%` }} />
              </div>
              <span className="text-[11px] font-money text-slate-500">{task.progress}%</span>
            </div>
          )}
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Header + Search + New Task */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks..."
            className="w-full min-h-[44px] rounded-xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 pl-9 pr-3 text-sm"
          />
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="min-h-[44px] px-4 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          {strings.tasks.newTask}
        </button>
      </div>

      {/* Filter Tabs (borderless, no visible scrollbar) */}
      <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1">
        {(Object.keys(strings.tasks.filters) as TaskFilter[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              filter === f
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'bg-slate-100/90 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            {strings.tasks.filters[f]}
          </button>
        ))}
      </div>

      {/* Tasks List */}
      {filteredTasks.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">No tasks in this view.</p>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="mt-3 min-h-[44px] px-5 rounded-xl bg-[#0D7A5F] text-white text-sm font-medium"
          >
            {strings.tasks.newTask}
          </button>
        </div>
      ) : filter === 'association' ? (
        <div className="space-y-5">
          {groupedByAssoc.map(([label, list]) => (
            <div key={label} className="space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 px-1">
                {label} · {list.length}
              </h3>
              {list.map(renderTaskCard)}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-2.5">{filteredTasks.map(renderTaskCard)}</div>
      )}

      {/* New Task Sheet */}
      <BottomSheet open={createOpen} onClose={() => setCreateOpen(false)} title={strings.tasks.newTask}>
        <form onSubmit={handleCreateTask} className="space-y-4">
          <input
            type="text"
            required
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Task title"
            className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
          />
          <textarea
            rows={2}
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            placeholder="Notes (optional)"
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent p-3 text-sm"
          />
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Priority</label>
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value as TaskPriority)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="low">Low</option>
                <option value="med">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Due date</label>
              <input
                type="date"
                value={newDue}
                onChange={(e) => setNewDue(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Association</label>
              <select
                value={newAssocType}
                onChange={(e) => {
                  setNewAssocType(e.target.value as Task['associationType']);
                  setNewAssocId('');
                  setNewAssocLabel('');
                }}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
              >
                <option value="none">Personal</option>
                <option value="business">Business</option>
                <option value="project">Project</option>
                <option value="person">Person</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Target</label>
              {newAssocType === 'business' ? (
                <select
                  value={newAssocId}
                  onChange={(e) => setNewAssocId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  <option value="">Select business</option>
                  {businesses
                    .filter((b) => !b.archived)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              ) : newAssocType === 'person' ? (
                <select
                  value={newAssocId}
                  onChange={(e) => setNewAssocId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                >
                  <option value="">Select person</option>
                  {people
                    .filter((p) => !p.archived)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={newAssocLabel}
                  onChange={(e) => setNewAssocLabel(e.target.value)}
                  placeholder="Label (optional)"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                />
              )}
            </div>
          </div>

          {people.some((p) => !p.archived) && (
            <div>
              <div className="text-xs text-slate-500 mb-1.5">With (collaborators)</div>
              <div className="flex flex-wrap gap-1.5">
                {people
                  .filter((p) => !p.archived)
                  .map((p) => {
                  const active = newCollabs.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        setNewCollabs((prev) =>
                          prev.includes(p.id) ? prev.filter((id) => id !== p.id) : [...prev, p.id],
                        )
                      }
                      className={`min-h-[34px] px-2.5 rounded-lg border text-xs ${
                        active
                          ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F] dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={creatingTask || !newTitle.trim()}
            className="w-full min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {creatingTask && <Loader2 className="w-4 h-4 animate-spin" />}
            {creatingTask ? 'Saving...' : 'Save task'}
          </button>
        </form>
      </BottomSheet>

      {/* Task Detail & Edit Sheet */}
      <BottomSheet
        open={!!selectedTask}
        onClose={() => {
          setSelectedTask(null);
          setEditingTask(false);
        }}
        title={selectedTask?.title || ''}
        footer={
          selectedTask &&
          (editingTask ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={savingTask}
                onClick={() => setEditingTask(false)}
                className="flex-1 min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="edit-task-form"
                disabled={savingTask || !editTitle.trim()}
                className="flex-1 min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                {savingTask && <Loader2 className="w-4 h-4 animate-spin" />}
                {savingTask ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={deletingTask}
                onClick={async () => {
                  if (!user || deletingTask) return;
                  setDeletingTask(true);
                  try {
                    await deleteTask(user.uid, selectedTask.id);
                    setSelectedTask(null);
                    pushToast({ message: 'Task deleted (logged)', tone: 'neutral' });
                  } catch {
                    pushToast({ message: 'Could not delete task. Please try again.', tone: 'error' });
                  } finally {
                    setDeletingTask(false);
                  }
                }}
                aria-label="Delete task"
                className="min-h-[46px] min-w-[46px] shrink-0 flex items-center justify-center rounded-xl border border-red-200 dark:border-red-900 text-red-600 disabled:opacity-50"
              >
                {deletingTask ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              </button>
              <button
                type="button"
                disabled={deletingTask}
                onClick={() => setEditingTask(true)}
                className="flex-1 min-h-[46px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  const t = selectedTask;
                  setSelectedTask(null);
                  openAddSheet({
                    type: 'expense',
                    taskId: t.id,
                    businessId: t.associationType === 'business' ? t.associationId : undefined,
                  });
                }}
                className="flex-1 min-h-[46px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                + Spend
              </button>
              {selectedTask.status !== 'done' && (
                <button
                  type="button"
                  onClick={() => handleOpenMarkDone(selectedTask)}
                  className="flex-1 min-h-[46px] px-3 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold"
                >
                  Done
                </button>
              )}
            </div>
          ))
        }
      >
        {selectedTask &&
          (editingTask ? (
            <form id="edit-task-form" onSubmit={handleSaveTaskEdit} className="space-y-4">
              <div>
                <label className="block text-xs text-slate-500 mb-1">Title</label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Notes (optional)</label>
                <textarea
                  rows={2}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent p-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Priority</label>
                  <select
                    value={editPriority}
                    onChange={(e) => setEditPriority(e.target.value as TaskPriority)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                  >
                    <option value="low">Low</option>
                    <option value="med">Medium</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Due date</label>
                  <input
                    type="date"
                    value={editDue}
                    onChange={(e) => setEditDue(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Association</label>
                  <select
                    value={editAssocType}
                    onChange={(e) => {
                      setEditAssocType(e.target.value as Task['associationType']);
                      setEditAssocId('');
                      setEditAssocLabel('');
                    }}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                  >
                    <option value="none">Personal</option>
                    <option value="business">Business</option>
                    <option value="project">Project</option>
                    <option value="person">Person</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Target</label>
                  {editAssocType === 'business' ? (
                    <select
                      value={editAssocId}
                      onChange={(e) => setEditAssocId(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                    >
                      <option value="">Select business</option>
                      {businesses
                        .filter((b) => !b.archived || b.id === editAssocId)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                    </select>
                  ) : editAssocType === 'person' ? (
                    <select
                      value={editAssocId}
                      onChange={(e) => setEditAssocId(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs"
                    >
                      <option value="">Select person</option>
                      {people
                        .filter((p) => !p.archived || p.id === editAssocId)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={editAssocLabel}
                      onChange={(e) => setEditAssocLabel(e.target.value)}
                      placeholder="Label (optional)"
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 text-xs"
                    />
                  )}
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <select
                  value={selectedTask.status}
                  disabled={updatingStatus}
                  onChange={async (e) => {
                    if (!user || updatingStatus) return;
                    const prevTask = selectedTask;
                    const nextStatus = e.target.value as TaskStatus;
                    const updated: Task = {
                      ...selectedTask,
                      status: nextStatus,
                      progress:
                        nextStatus === 'done' && selectedTask.subtasks.length === 0
                          ? 100
                          : selectedTask.progress,
                    };
                    setSelectedTask(updated);
                    setUpdatingStatus(true);
                    try {
                      const saved = await saveTask(user.uid, updated);
                      setSelectedTask(saved);
                    } catch {
                      setSelectedTask(prevTask);
                      pushToast({ message: 'Could not update status. Please try again.', tone: 'error' });
                    } finally {
                      setUpdatingStatus(false);
                    }
                  }}
                  className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131922] px-2.5 text-xs font-medium disabled:opacity-50"
                >
                  <option value="todo">To do</option>
                  <option value="doing">Doing</option>
                  <option value="done">Done</option>
                </select>
                <span className="font-money font-semibold text-slate-800 dark:text-slate-200">
                  Total spent: {displayFx.format(selectedTask.totalSpent, 'RWF', { withSymbol: true })}
                </span>
              </div>

              {selectedTask.description && (
                <p className="text-sm text-slate-600 dark:text-slate-300">{selectedTask.description}</p>
              )}

              {/* Subtasks */}
              <div>
                <div className="text-xs font-semibold text-slate-500 mb-2">
                  Subtasks ({selectedTask.subtasks.filter((s) => s.done).length}/{selectedTask.subtasks.length})
                </div>
                <div className="space-y-1.5">
                  {selectedTask.subtasks.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => void toggleSubtask(selectedTask, sub.id)}
                      className="w-full flex items-center gap-2.5 py-2 text-left text-sm"
                    >
                      <span
                        className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                          sub.done
                            ? 'bg-[#0D7A5F] border-[#0D7A5F] text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {sub.done && <Check className="w-3.5 h-3.5" />}
                      </span>
                      <span className={sub.done ? 'line-through text-slate-400' : ''}>{sub.title}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    value={newSubtaskTitle}
                    onChange={(e) => setNewSubtaskTitle(e.target.value)}
                    placeholder="Add subtask..."
                    className="flex-1 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent px-3 text-xs"
                  />
                  <button
                    type="button"
                    disabled={addingSubtask || !newSubtaskTitle.trim()}
                    onClick={() => void addSubtask()}
                    className="min-h-[40px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    {addingSubtask && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {addingSubtask ? 'Adding...' : 'Add'}
                  </button>
                </div>
              </div>

              {/* Notes inside task */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500 inline-flex items-center gap-1.5">
                    <StickyNote className="w-3.5 h-3.5 text-[#0D7A5F]" />
                    Notes ({(selectedTask.notes ?? []).length})
                  </span>
                </div>
                <div className="space-y-2">
                  <textarea
                    rows={2}
                    value={newNoteText}
                    onChange={(e) => setNewNoteText(e.target.value)}
                    placeholder="Add progress note, update, or blocker..."
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent p-2.5 text-xs"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={addingNote || !newNoteText.trim()}
                      onClick={() => void handleAddNote()}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#0D7A5F] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {addingNote && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {addingNote ? 'Saving...' : 'Add note'}
                    </button>
                  </div>
                </div>
                {(selectedTask.notes ?? []).length > 0 && (
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {[...(selectedTask.notes ?? [])].reverse().map((n) => (
                      <div
                        key={n.id}
                        className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 p-2.5 flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                            {n.text}
                          </p>
                          <div className="mt-1 text-[10px] text-slate-400">
                            {formatTaskTimestamp(n.createdAt)}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={deletingNoteId === n.id}
                          onClick={() => void handleDeleteNote(n.id)}
                          aria-label="Delete note"
                          className="min-h-[32px] min-w-[32px] shrink-0 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-50"
                        >
                          {deletingNoteId === n.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Linked Spending */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <div className="text-xs font-semibold text-slate-500">Linked spending</div>
                {selectedTask.linkedGroupIds.map((gid) => {
                  const grp = transactionGroups.find((g) => g.id === gid);
                  if (!grp) return null;
                  return (
                    <div
                      key={gid}
                      className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60"
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Layers className="w-3.5 h-3.5 text-[#0D7A5F]" />
                        {grp.name} ({grp.transactionIds.length})
                      </span>
                      <span className="font-money font-semibold">{displayFx.format(grp.totalAmount, 'RWF')}</span>
                    </div>
                  );
                })}
                {selectedTask.linkedTransactionIds.map((tid) => {
                  const tx = transactions.find((t) => t.id === tid);
                  if (!tx) return null;
                  const txCur = displayFx.getTxCurrency(tx);
                  return (
                    <button
                      key={tid}
                      type="button"
                      onClick={() => {
                        setSelectedTask(null);
                        openEditTransaction(tx);
                      }}
                      className="w-full text-left flex items-center justify-between text-xs py-1.5 px-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <span className="text-slate-600 dark:text-slate-400 truncate">
                        {tx.date} · {tx.note || strings.add.types[tx.type]}
                      </span>
                      <span className="font-money shrink-0">{displayFx.format(tx.amount, txCur)}</span>
                    </button>
                  );
                })}
              </div>

              {/* Task History Timeline */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <div className="text-xs font-semibold text-slate-500 inline-flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-[#0D7A5F]" />
                  History ({timelineEntries.length})
                </div>
                {timelineEntries.length === 0 ? (
                  <p className="text-xs text-slate-400">No recorded activity yet.</p>
                ) : (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {timelineEntries.map((entry) => (
                      <div key={entry.id} className="flex items-start gap-2.5 text-xs">
                        <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[#0D7A5F] shrink-0" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="font-medium text-slate-800 dark:text-slate-200">
                              <span className="text-[#0D7A5F] dark:text-emerald-400 font-semibold mr-1.5">
                                {HISTORY_ACTION_LABELS[entry.action]}
                              </span>
                              {entry.summary}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              {formatTaskTimestamp(entry.timestamp)}
                            </span>
                          </div>
                          {entry.detail && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {entry.detail}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
      </BottomSheet>

      {/* Mark Done + "Any spending?" Prompt */}
      <BottomSheet
        open={!!spendPromptTask}
        onClose={() => {
          if (!completingTask) setSpendPromptTask(null);
        }}
        title={strings.tasks.markDonePrompt}
        footer={
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                if (!spendPromptTask) return;
                const t = spendPromptTask;
                setSpendPromptTask(null);
                openAddSheet({
                  type: 'expense',
                  taskId: t.id,
                  businessId: t.associationType === 'business' ? t.associationId : undefined,
                });
              }}
              className="min-h-[46px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              New spend
            </button>
            <button
              type="button"
              disabled={completingTask}
              onClick={() => void handleFinishMarkDone()}
              className="min-h-[46px] rounded-xl bg-[#0D7A5F] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {completingTask && <Loader2 className="w-4 h-4 animate-spin" />}
              {completingTask ? 'Completing...' : 'Complete task'}
            </button>
          </div>
        }
      >
        {spendPromptTask && (
          <div className="space-y-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Attach any transaction groups or entries for <strong>{spendPromptTask.title}</strong>, or finish directly.
              {spendPromptTask.associationType === 'business' && (
                <span className="block mt-1 text-[#0D7A5F] dark:text-emerald-400">
                  <AlertCircle className="w-3.5 h-3.5 inline mr-1" />
                  Attached spends count toward {spendPromptTask.associationLabel}.
                </span>
              )}
            </p>

            {transactionGroups.length > 0 && (
              <div>
                <div className="text-xs font-medium text-slate-500 mb-1.5">Transaction groups</div>
                <div className="space-y-1.5 max-h-32 overflow-y-auto">
                  {transactionGroups.map((g) => {
                    const checked = attachGroupIds.includes(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() =>
                          setAttachGroupIds((prev) =>
                            prev.includes(g.id) ? prev.filter((id) => id !== g.id) : [...prev, g.id],
                          )
                        }
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
                          checked ? 'border-[#0D7A5F] bg-[#0D7A5F]/10' : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <span>{g.name}</span>
                        <span className="font-money font-semibold">{displayFx.format(g.totalAmount, 'RWF')}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-medium text-slate-500 mb-1.5">Recent entries</div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {transactions.slice(0, 12).map((tx) => {
                  const checked = attachTxIds.includes(tx.id);
                  const txCur = displayFx.getTxCurrency(tx);
                  return (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() =>
                        setAttachTxIds((prev) =>
                          prev.includes(tx.id) ? prev.filter((id) => id !== tx.id) : [...prev, tx.id],
                        )
                      }
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
                        checked ? 'border-[#0D7A5F] bg-[#0D7A5F]/10' : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <span className="truncate">{tx.date} · {tx.note || strings.add.types[tx.type]}</span>
                      <span className="font-money font-semibold shrink-0 ml-2">{displayFx.format(tx.amount, txCur)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
