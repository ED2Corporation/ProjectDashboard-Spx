/* eslint-disable max-lines */
import React, { useEffect, useRef, useState } from "react";
import { ITaskListItem } from "../../../models";
import { INoteEntry, IEvidenceEntry, IApprovalEntry } from "../../../models/ITaskLogFields";
import styles from "./TaskCard.module.scss";
import NotesLog from "./NotesLog";
import EvidenceLog from "./EvidenceLog";
import ApprovalsLog from "./ApprovalsLog";
import SubprocessCard from "./SubprocessCard";
import TaskStepsTable from "./TaskStepsTable";
import DateConsistencyCard from "./DateConsistencyCard";
import { checkParentSpan, shiftChildrenWithParent, shiftSpan, workingDaysBetween, IDateSpan } from "../utils/TaskDateConsistency";
import { startedPercent } from "../utils/StartedPercent";
import { useQueuedTaskSave } from "../hooks/useQueuedTaskSave";
import { buildTaskPersistencePayload, ITaskJsonTableSizeStatus, ITaskPersistencePayload } from "../utils/TaskPersistencePayload";
import { checkTaskSave, confirmSaveWarnings, isSaveCancelled, SaveCancelledError } from "../utils/OperationalChecks";
import {
  getTaskReleaseUnits,
  getTaskReleaseDeclined,
  getTaskExecutiveTrack,
  getTaskSteps,
  getTaskSubprocess,
  getTaskLot,
  getTodayDateInputValue,
  toLocaleDateInputValue,
  ITaskStepEntry,
  ITaskStepsData,
  ITaskSubprocessData,
  ISubprocessSubTask,
} from "../utils/TaskDescriptionBlob";

type TaskTab = 'notes' | 'evidence' | 'approvals';
type TaskCardColumnFocus = 'balanced' | 'left' | 'right';
type TaskStepsSource = 'pieces' | 'lots';
type TaskStepsMode = 'fixed' | 'weekday';

const TASK_STEP_WEEKDAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: 'M' },
  { value: 2, label: 'T' },
  { value: 3, label: 'W' },
  { value: 4, label: 'T' },
  { value: 5, label: 'F' },
  { value: 6, label: 'S' },
];

export interface ITaskCardProjectInfo {
  projectNumber: string;   // e.g. "1003028"
  partNumber:    string;   // e.g. "ED2-0030 Rev-B"
}

interface TaskCardProps {
  task: ITaskListItem;
  isPlanner?: boolean;
  currentUserEmail?: string;
  currentUserDisplayName?: string;
  projectInfo?: ITaskCardProjectInfo;
  projectUnits?: number;
  /** All tasks of the project — resolves dependency tokens ("123", "123:sp-…") for the operational checks */
  projectTasks?: ITaskListItem[];
  remainingReleaseUnits?: number;
  onSaveLogField?: (taskId: string, field: 'Notes' | 'Evidence' | 'Approvals', entries: unknown[]) => Promise<void>;
  onSendEmail?: (to: string[], subject: string, body: string) => Promise<void>;
  onSearchUsers?: (query: string) => Promise<{ displayName: string; email: string }[]>;
  onTaskCompleted?: () => void;
  isCreating?: boolean;
  isDeleting?: boolean;
  hasPrev?: boolean;
  hasNext?: boolean;
  onNavigate?: (dir: 'prev' | 'next') => void;
  isMoveFirst?: boolean;
  isMoveLast?: boolean;
  isMoving?: boolean;
  onMoveFirst?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onMoveLast?: () => void;
  onClose?: () => void;
  onDelete: (id: string) => void;
  onNew: (task: ITaskListItem) => void;
  onSave: (
    item: string,
    payload?: string
  ) => void | Promise<void>;
  onUploadEvidenceFile?: (
    file: File,
    taskTitle: string
  ) => Promise<{ fileUrl: string; fileName: string }>;
}

const createEmptyTaskSteps = (): ITaskStepsData => ({
  enabled: false,
  totalUnits: 0,
  unitsPerStep: 0,
  stepCount: 0,
  mode: 'fixed',
  weekdays: [1],
  steps: [],
});

const createEmptySubprocess = (): ITaskSubprocessData => ({
  subTasks: [],
});
const asPositiveInteger = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.max(1, Math.floor(value));
};

const DEFAULT_TASK_STEP_PIECES = 30;

const clampPercentValue = (value: number): number =>
  Math.max(0, Math.min(100, Math.floor(Number.isFinite(value) ? value : 0)));

const SHIP_NAME_PATTERN = /ship\s+product/i;
const SHIP_UNITS_PATTERN = /(\d+)\s+units?/i;

interface IShipDetectionAlert {
  subtaskTitle: string;
  units: number;
}

const detectShipCompletion = (
  prev: ISubprocessSubTask[],
  next: ISubprocessSubTask[]
): IShipDetectionAlert | undefined => {
  for (const nextTask of next) {
    if (!SHIP_NAME_PATTERN.test(nextTask.task ?? "")) continue;
    if ((nextTask.complete ?? 0) < 100) continue;
    const prevTask = prev.find(p => p.id === nextTask.id);
    if (prevTask && (prevTask.complete ?? 0) >= 100) continue; // already was 100%
    const unitsMatch = SHIP_UNITS_PATTERN.exec(nextTask.task ?? "");
    const units = unitsMatch ? parseInt(unitsMatch[1], 10) : 0;
    return { subtaskTitle: nextTask.task ?? "Ship product", units };
  }
  return undefined;
};
const cloneSubprocessTemplateForStep = (
  template: ITaskSubprocessData,
  stepWbs: string
): ITaskSubprocessData => {
  // New ids per batch; sibling deps ("sp-…") are re-pointed to the cloned ids so they keep resolving.
  const stamp = Date.now();
  const newIds = new Map(template.subTasks.map((subTask, index) => [subTask.id, `sp-step-${stamp}-${index + 1}`]));
  const remap = (token: string): string => newIds.get(token) ?? token;
  return {
  subTasks: template.subTasks.map((subTask, index) => ({
    ...subTask,
    ...(subTask.deps && { deps: subTask.deps.map(remap) }),
    ...(subTask.depTypes && {
      depTypes: Object.keys(subTask.depTypes).reduce<Record<string, string>>(
        (acc, token) => ({ ...acc, [remap(token)]: subTask.depTypes![token] }), {}),
    }),
    id: newIds.get(subTask.id) ?? `sp-step-${stamp}-${index + 1}`,
    wbs: `${stepWbs}.${String(index + 1).padStart(2, "0")}`,
    sortOrder: index,
    complete: 0,
    actualFinish: "",
    notes: [],
    evidence: [],
    approvals: [],
  })),
  };
};

const formatTaskStepWbs = (parentWbs: string, index: number): string => {
  const prefix = parentWbs.trim();
  const suffix = String(index + 1).padStart(2, "0");
  return prefix ? `${prefix}.${suffix}` : suffix;
};

const normalizeTaskStepSubprocessWbs = (
  subprocessValue: ITaskSubprocessData | undefined,
  stepWbs: string
): ITaskSubprocessData | undefined => {
  if (!subprocessValue) return undefined;

  return {
    subTasks: subprocessValue.subTasks
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((subTask, index) => ({
        ...subTask,
        sortOrder: index,
        wbs: `${stepWbs}.${String(index + 1).padStart(2, "0")}`,
      })),
  };
};

const normalizeTaskStepOrder = (
  parentWbs: string,
  steps: ITaskStepEntry[]
): ITaskStepEntry[] =>
  steps
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((step, index) => {
      const stepWbs = formatTaskStepWbs(parentWbs, index);
      return {
        ...step,
        sortOrder: index,
        wbs: stepWbs,
        subprocess: normalizeTaskStepSubprocessWbs(step.subprocess, stepWbs),
      };
    });

const hasSubprocessExecutionData = (value?: ITaskSubprocessData): boolean =>
  (value?.subTasks ?? []).some(subTask =>
    clampPercentValue(subTask.complete) > 0 ||
    !!subTask.actualFinish ||
    (subTask.notes?.length ?? 0) > 0 ||
    (subTask.evidence?.length ?? 0) > 0 ||
    (subTask.approvals?.length ?? 0) > 0
  );

const hasTaskStepExecutionData = (value: ITaskStepsData): boolean =>
  value.steps.some(step =>
    clampPercentValue(step.complete) > 0 ||
    !!step.actualFinish ||
    (step.notes?.length ?? 0) > 0 ||
    (step.evidence?.length ?? 0) > 0 ||
    (step.approvals?.length ?? 0) > 0 ||
    hasSubprocessExecutionData(step.subprocess)
  );

const hasTaskStepSubprocessStructure = (value: ITaskStepsData): boolean =>
  value.steps.some(step => (step.subprocess?.subTasks.length ?? 0) > 0);

const hasTaskStepPreservedData = (value: ITaskStepsData): boolean =>
  hasTaskStepExecutionData(value) || hasTaskStepSubprocessStructure(value);
const aggregateWeightedComplete = (entries: Array<{ complete: number; weight: number }>): number => {
  if (!entries.length) return 0;

  const normalized = entries.map(entry => ({
    complete: clampPercentValue(entry.complete),
    weight: entry.weight > 0 ? entry.weight : 0,
  }));

  // If every entry is 100%, return exactly 100 — avoids floating-point floor bug (99.999... → 99)
  if (normalized.every(e => e.complete >= 100)) return 100;

  const totalWeight = normalized.reduce((sum, entry) => sum + entry.weight, 0);
  // Rounded down, but any progress reads at least 1% (short subtasks done next to long ones at 0%)
  if (totalWeight <= 0) {
    const average = normalized.reduce((sum, entry) => sum + entry.complete, 0) / normalized.length;
    return clampPercentValue(startedPercent(average));
  }

  const weighted = normalized.reduce((sum, entry) => sum + (entry.complete * entry.weight), 0) / totalWeight;
  return clampPercentValue(startedPercent(weighted));
};

const aggregateSubprocessCompleteValue = (subprocessValue: ITaskSubprocessData): number =>
  aggregateWeightedComplete(
    subprocessValue.subTasks.map(subTask => ({
      complete: subTask.complete,
      weight: typeof subTask.duration === "number" && Number.isFinite(subTask.duration) && subTask.duration > 0
        ? subTask.duration
        : 0,
    }))
  );

const getTaskStepDerivedCompleteValue = (step: ITaskStepEntry): number => {
  const stepSubprocess = step.subprocess ?? { subTasks: [] };
  return stepSubprocess.subTasks.length > 0
    ? aggregateSubprocessCompleteValue(stepSubprocess)
    : clampPercentValue(step.complete);
};

const daysBetween = (startValue: string, finishValue: string): number => {
  if (!startValue || !finishValue) return 0;
  const [sy, sm, sd] = startValue.split("-").map(Number);
  const [fy, fm, fd] = finishValue.split("-").map(Number);
  return Math.max(0, Math.round((Date.UTC(fy, fm - 1, fd) - Date.UTC(sy, sm - 1, sd)) / 86400000));
};

const addDaysToDateString = (dateValue: string, days: number): string => {
  if (!dateValue) return "";
  const [year, month, day] = dateValue.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day) + days * 86400000);
  return date.toISOString().slice(0, 10);
};

const getStepDateRanges = (startValue: string, finishValue: string, count: number): Array<{ start: string; finish: string }> => {
  if (!startValue || !finishValue || count <= 0) {
    return Array.from({ length: count }, () => ({ start: startValue, finish: finishValue }));
  }

  const inclusiveDays = daysBetween(startValue, finishValue) + 1;
  return Array.from({ length: count }, (_, index) => {
    const startOffset = Math.floor((index * inclusiveDays) / count);
    const endOffset = index === count - 1
      ? inclusiveDays - 1
      : Math.max(startOffset, Math.floor(((index + 1) * inclusiveDays) / count) - 1);

    return {
      start: addDaysToDateString(startValue, startOffset),
      finish: addDaysToDateString(startValue, endOffset),
    };
  });
};

const getTaskStepWeekdayDates = (
  startValue: string,
  finishValue: string,
  weekdays: number[]
): string[] => {
  if (!startValue || !finishValue || weekdays.length <= 0) return [];

  const totalDays = daysBetween(startValue, finishValue);
  const selected = weekdays
    .map(value => Math.floor(value))
    .filter((value, index, array) => value >= 1 && value <= 6 && array.indexOf(value) === index);

  if (selected.length <= 0) return [];

  return Array.from({ length: totalDays + 1 }, (_, offset) => addDaysToDateString(startValue, offset))
    .filter((dateValue) => {
      const date = new Date(`${dateValue}T00:00:00Z`);
      const day = date.getUTCDay();
      return day >= 1 && day <= 6 && selected.includes(day);
    });
};

const fmtDate = (v?: string): string => {
  if (!v) return "N/A";
  const p = v.split("-");
  return p.length === 3 ? `${p[1]}/${p[2]}/${p[0]}` : v;
};

const TaskCard: React.FC<TaskCardProps> = ({ task, isPlanner, isCreating, isDeleting, hasPrev, hasNext, onNavigate, isMoveFirst, isMoveLast, isMoving, onMoveFirst, onMoveUp, onMoveDown, onMoveLast, currentUserEmail, currentUserDisplayName, projectInfo, projectUnits, projectTasks, remainingReleaseUnits, onClose, onSave, onDelete, onNew, onUploadEvidenceFile, onSaveLogField, onSendEmail, onSearchUsers, onTaskCompleted }) => {
  const [activeTab, setActiveTab] = useState<TaskTab>('notes');
  const canManageApprovers = true; // All users can manage approvers
  const [wbs,             setWbs]             = useState(task.Title ?? "");
  const [gate,            setGate]            = useState(task.Gate ?? "");
  const [gateEditEnabled, setGateEditEnabled] = useState(false);
  const [renameAllGateTasks, setRenameAllGateTasks] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [shipAlert, setShipAlert] = useState<IShipDetectionAlert | undefined>(undefined);
  const shipAlertTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [isRelease, setIsRelease] = useState(task.isRelease ?? false);
  const [releaseUnits, setReleaseUnits] = useState<number>(task.releaseUnits ?? getTaskReleaseUnits(task.jsonTable) ?? 0);
  const [executiveTrack, setExecutiveTrack] = useState(() => getTaskExecutiveTrack(task.jsonTable));
  const [taskTitle, setTaskTitle] = useState(task.Task ?? "");
  const [complete, setComplete] = useState<number>(task.Complete ?? 0);
  const [start, setStart] = useState<string>(toLocaleDateInputValue(task.Start));
  const [finish, setFinish] = useState<string>(toLocaleDateInputValue(task.Finish));

  // Duration (days) derived from start/finish; editing it adjusts finish
  const durationDays = (s: string, f: string): number => {
    if (!s || !f) return 0;
    const [sy, sm, sd] = s.split("-").map(Number);
    const [fy, fm, fd] = f.split("-").map(Number);
    return Math.max(0, Math.round((Date.UTC(fy, fm - 1, fd) - Date.UTC(sy, sm - 1, sd)) / 86400000));
  };
  const duration = durationDays(start, finish);
  const handleDurationChange = (days: number): void => {
    if (!start || days < 0) return;
    const [sy, sm, sd] = start.split("-").map(Number);
    const d = new Date(Date.UTC(sy, sm - 1, sd) + days * 86400000);
    setFinish(d.toISOString().slice(0, 10));
  };
  const [effort, setEffort] = useState<string>(
    task.Effort !== undefined ? task.Effort.toString() : ""
  );
  const [barriers, setBarriers] = useState(task.Barriers ?? "");
  const [actionableStatus, setActionableStatus] = useState(task.ActionableStatus ?? "");
  const [evidenceOfCompletion, setEvidenceOfCompletion] = useState<ITaskListItem["EvidenceOfCompletion"]>(task.EvidenceOfCompletion);
  const [notesLog, setNotesLog] = useState<INoteEntry[]>(task.Notes ?? []);
  const [evidenceLog, setEvidenceLog] = useState<IEvidenceEntry[]>(task.Evidence ?? []);
  const initialTaskSteps = getTaskSteps(task.jsonTable);
  const rawInitialSubprocess = getTaskSubprocess(task.jsonTable);
  const currentTaskLot = React.useMemo(() => getTaskLot(task.jsonTable), [task.jsonTable]);
  const isReleaseDeclined = React.useMemo(() => getTaskReleaseDeclined(task.jsonTable), [task.jsonTable]);
  const initialHasSubprocessWorkspace =
    rawInitialSubprocess.subTasks.length > 0 ||
    initialTaskSteps.enabled ||
    initialTaskSteps.steps.length > 0;
  const initialSubprocess = rawInitialSubprocess;
  const [showSubprocess, setShowSubprocess] = useState(initialHasSubprocessWorkspace);
  const [subprocess, setSubprocess] = useState<ITaskSubprocessData>(initialSubprocess);
  const [showTaskSteps, setShowTaskSteps] = useState(initialTaskSteps.enabled || initialTaskSteps.steps.length > 0);
  const [isTaskStepsSectionExpanded, setIsTaskStepsSectionExpanded] = useState(initialTaskSteps.enabled || initialTaskSteps.steps.length > 0);
  const [isTaskStepsConfigExpanded, setIsTaskStepsConfigExpanded] = useState(true);
  const [taskSteps, setTaskSteps] = useState<ITaskStepsData>(initialTaskSteps);
  const effectiveLotUnits = currentTaskLot?.units && currentTaskLot.units > 0 ? currentTaskLot.units : 0;
  const initialBatchReleaseDefault = releaseUnits > 0
    ? releaseUnits
    : (effectiveLotUnits > 0 ? effectiveLotUnits : asPositiveInteger(projectUnits ?? 0));
  // batchRemaining: derived each render — no state needed
  const batchRemaining = Math.max(0, initialBatchReleaseDefault - taskSteps.steps.reduce((s, step) => s + Math.max(0, step.units || 0), 0));
  // Default pieces = remaining; lots = 1 (always reset when panel opens — see useEffect below)
  const initialTaskStepsPieces = DEFAULT_TASK_STEP_PIECES;
  const initialTaskStepsLots = 1;
  const [taskStepsPieces, setTaskStepsPieces] = useState<number>(initialTaskStepsPieces);
  const [taskStepsLots, setTaskStepsLots] = useState<number>(initialTaskStepsLots);
  const [taskStepsMode, setTaskStepsMode] = useState<TaskStepsMode>(initialTaskSteps.mode === 'weekday' ? 'weekday' : 'fixed');
  const [taskStepsWeekdays, setTaskStepsWeekdays] = useState<number[]>(initialTaskSteps.weekdays && initialTaskSteps.weekdays.length > 0 ? initialTaskSteps.weekdays : [1]);
  const [isTaskStepsProcessing, setIsTaskStepsProcessing] = useState(false);
  const [selectedTaskStepId, setSelectedTaskStepId] = useState<string | undefined>(undefined);
  const [isTaskStepWorkspaceExpanded, setIsTaskStepWorkspaceExpanded] = useState(false);
  const [isTaskStepDetailsExpanded, setIsTaskStepDetailsExpanded] = useState(false);
  const [isTaskStepSubprocessExpanded, setIsTaskStepSubprocessExpanded] = useState(true);
  const [taskStepTitleEdit, setTaskStepTitleEdit] = useState(initialTaskSteps.steps[0]?.title ?? "");
  const [taskStepUnitsEdit, setTaskStepUnitsEdit] = useState<number>(initialTaskSteps.steps[0]?.units ?? 0);
  const [taskStepCompleteEdit, setTaskStepCompleteEdit] = useState<number>(initialTaskSteps.steps[0]?.complete ?? 0);
  const [taskStepStartEdit, setTaskStepStartEdit] = useState(initialTaskSteps.steps[0]?.start ?? "");
  const [taskStepFinishEdit, setTaskStepFinishEdit] = useState(initialTaskSteps.steps[0]?.finish ?? "");
  const [taskStepActualFinishEdit, setTaskStepActualFinishEdit] = useState(initialTaskSteps.steps[0]?.actualFinish ?? "");
  const [taskStepIsReleaseEdit, setTaskStepIsReleaseEdit] = useState(initialTaskSteps.steps[0]?.isRelease ?? false);
  const [taskStepReleaseUnitsEdit, setTaskStepReleaseUnitsEdit] = useState<number>(initialTaskSteps.steps[0]?.releaseUnits ?? initialTaskSteps.steps[0]?.units ?? 0);
  const [columnFocus, setColumnFocus] = useState<TaskCardColumnFocus>('balanced');
  const [bodyCollapsed, setBodyCollapsed] = useState(initialHasSubprocessWorkspace);
  const notesLogRef        = useRef<INoteEntry[]>(task.Notes ?? []);
  const previousCompleteRef = useRef<number>(task.Complete ?? 0);
  const previousTaskIdRef = useRef<string>(task.Id);
  const latestJsonTableRef = useRef<string | undefined>(task.jsonTable);
  const skipNextCompleteEffectRef = useRef(false);
  const skipNextTaskStepsRecalcRef = useRef(true);
  // Reliable template store — immune to stale closures on batch operations
  const batchSubprocessTemplateRef = useRef<ITaskSubprocessData | null>(
    initialTaskSteps.subprocessTemplate?.subTasks.length ? initialTaskSteps.subprocessTemplate : null
  );
  const hasTaskSteps = taskSteps.enabled && taskSteps.steps.length > 0;
  const totalProjectUnits = asPositiveInteger(projectUnits ?? 0);
  const hasSubprocessWorkspace = showSubprocess || subprocess.subTasks.length > 0 || hasTaskSteps;
  const taskCompleteLockMessage = hasTaskSteps
    ? "Complete is calculated from Batches. Update progress in Batches."
    : subprocess.subTasks.length > 0
      ? "Complete is calculated from subprocess tasks. Update progress in Subprocess Workspace."
      : undefined;
  const isTaskCompleteLocked = !!taskCompleteLockMessage;
  const queueTaskSaveUnchecked = useQueuedTaskSave(task.Id, onSave);
  /**
   * Alert first, then save. Every save of this card ends here, so the operational checks (dependencies,
   * dates, baseline, lot ETA, sizing) cover all progress paths. Cancel keeps the edits on screen, unsaved.
   */
  const queueTaskSave = (data: ITaskPersistencePayload): Promise<void> =>
    confirmSaveWarnings(checkTaskSave(projectTasks ?? [task], task, data))
      ? queueTaskSaveUnchecked(data)
      : Promise.reject(new SaveCancelledError());

  // ── Save error (inline banner instead of blocking alert) ────────────────────
  const [saveError, setSaveError] = useState<string | null>(null);
  const retrySaveRef = useRef<(() => void) | null>(null);

  const reportJsonTableSize = (jsonTableSize: ITaskJsonTableSizeStatus): void => {
    if (jsonTableSize.level === "ok") return;
    console.warn("[TaskCard] Large jsonTable payload", {
      taskId: task.Id,
      level: jsonTableSize.level,
      length: jsonTableSize.length,
      message: jsonTableSize.message,
    });
  };

  const buildTaskStepsData = (source: TaskStepsSource, rawValue: number, enabled = true, overrideUnitsPerStep?: number): ITaskStepsData => {
    const totalUnits = batchRemaining;
    const effectiveBatchTemplate =
      batchSubprocessTemplateRef.current?.subTasks.length ? batchSubprocessTemplateRef.current :
      taskSteps.subprocessTemplate?.subTasks.length ? taskSteps.subprocessTemplate :
      subprocess;
    if (effectiveBatchTemplate.subTasks.length > 0 && !batchSubprocessTemplateRef.current?.subTasks.length) {
      batchSubprocessTemplateRef.current = effectiveBatchTemplate;
    }
    const storedTemplate = effectiveBatchTemplate.subTasks.length > 0 ? effectiveBatchTemplate : undefined;
    if (totalUnits <= 0) {
      return {
        enabled,
        totalUnits: 0,
        unitsPerStep: 0,
        stepCount: 0,
        mode: 'fixed',
        weekdays: taskStepsWeekdays,
        steps: [],
        subprocessTemplate: storedTemplate,
      };
    }

    let stepCount = 0;
    let unitsPerStep = 0;

    if (source === "pieces") {
      unitsPerStep = asPositiveInteger(rawValue);
      if (unitsPerStep <= 0) {
        return {
          enabled,
          totalUnits,
          unitsPerStep: 0,
          stepCount: 0,
          mode: 'fixed',
          weekdays: taskStepsWeekdays,
          steps: [],
          subprocessTemplate: storedTemplate,
        };
      }
      stepCount = Math.ceil(totalUnits / unitsPerStep);
    } else {
      stepCount = asPositiveInteger(rawValue);
      if (stepCount <= 0) {
        return {
          enabled,
          totalUnits,
          unitsPerStep: 0,
          stepCount: 0,
          mode: 'fixed',
          weekdays: taskStepsWeekdays,
          steps: [],
          subprocessTemplate: storedTemplate,
        };
      }
      unitsPerStep = overrideUnitsPerStep
        ? asPositiveInteger(overrideUnitsPerStep)
        : Math.max(1, Math.floor(totalUnits / stepCount));
    }

    const dateRanges = getStepDateRanges(start, finish, stepCount);
    const baseWbs = wbs || task.Title || "1";
    const previousSteps = taskSteps.steps;
    let remainingUnits = totalUnits;

    const steps = Array.from({ length: stepCount }, (_, index) => {
      const previousStep = previousSteps[index];
      const defaultUnits = source === "pieces"
        ? Math.min(unitsPerStep, remainingUnits)
        : Math.min(Math.max(1, Math.floor(totalUnits / stepCount)), remainingUnits);
      const units = overrideUnitsPerStep
        ? asPositiveInteger(overrideUnitsPerStep)
        : (index === stepCount - 1 ? remainingUnits : defaultUnits);
      remainingUnits -= units;
      const stepWbs = `${baseWbs}.${String(index + 1).padStart(2, "0")}`;
      const templateSubprocess = effectiveBatchTemplate.subTasks.length > 0
        ? cloneSubprocessTemplateForStep(effectiveBatchTemplate, stepWbs)
        : createEmptySubprocess();

      return {
        id: `step-${index + 1}`,
        wbs: stepWbs,
        sortOrder: index,
        title: `Batch ${index + 1}`,
        units,
        complete: previousStep?.complete ?? 0,
        start: dateRanges[index]?.start ?? start,
        finish: dateRanges[index]?.finish ?? finish,
        actualFinish: previousStep?.actualFinish ?? "",
        notes: previousStep?.notes ?? [],
        evidence: previousStep?.evidence ?? [],
        approvals: previousStep?.approvals ?? [],
        subprocess: templateSubprocess,
      };
    });

    return {
      enabled,
      totalUnits: overrideUnitsPerStep ? stepCount * asPositiveInteger(overrideUnitsPerStep) : totalUnits,
      unitsPerStep,
      stepCount,
      mode: 'fixed',
      weekdays: taskStepsWeekdays,
      steps,
      subprocessTemplate: storedTemplate,
    };
  };

  const buildTaskStepsDataFromWeekdays = (weekdays: number[], enabled = true): ITaskStepsData => {
    const totalUnits = batchRemaining;
    const effectiveBatchTemplate =
      batchSubprocessTemplateRef.current?.subTasks.length ? batchSubprocessTemplateRef.current :
      taskSteps.subprocessTemplate?.subTasks.length ? taskSteps.subprocessTemplate :
      subprocess;
    if (effectiveBatchTemplate.subTasks.length > 0 && !batchSubprocessTemplateRef.current?.subTasks.length) {
      batchSubprocessTemplateRef.current = effectiveBatchTemplate;
    }
    const storedTemplate = effectiveBatchTemplate.subTasks.length > 0 ? effectiveBatchTemplate : undefined;
    const normalizedWeekdays = weekdays
      .map(value => Math.floor(value))
      .filter((value, index, array) => value >= 1 && value <= 6 && array.indexOf(value) === index)
      .sort((a, b) => a - b);

    if (totalUnits <= 0 || normalizedWeekdays.length <= 0) {
      return {
        enabled,
        totalUnits,
        unitsPerStep: 0,
        stepCount: 0,
        mode: 'weekday',
        weekdays: normalizedWeekdays.length > 0 ? normalizedWeekdays : [1],
        steps: [],
        subprocessTemplate: storedTemplate,
      };
    }

    const scheduledDates = getTaskStepWeekdayDates(start, finish, normalizedWeekdays);
    const stepCount = scheduledDates.length;
    if (stepCount <= 0) {
      return {
        enabled,
        totalUnits,
        unitsPerStep: 0,
        stepCount: 0,
        mode: 'weekday',
        weekdays: normalizedWeekdays,
        steps: [],
        subprocessTemplate: storedTemplate,
      };
    }

    const unitsPerStep = Math.max(1, Math.floor(totalUnits / stepCount));
    const baseWbs = wbs || task.Title || "1";
    const previousSteps = taskSteps.steps;
    let remainingUnits = totalUnits;

    const steps = scheduledDates.map((dateValue, index) => {
      const previousStep = previousSteps[index];
      const units = index === stepCount - 1 ? remainingUnits : Math.min(unitsPerStep, remainingUnits);
      remainingUnits -= units;
      const stepWbs = `${baseWbs}.${String(index + 1).padStart(2, "0")}`;
      const templateSubprocess = effectiveBatchTemplate.subTasks.length > 0
        ? cloneSubprocessTemplateForStep(effectiveBatchTemplate, stepWbs)
        : createEmptySubprocess();

      return {
        id: `step-${index + 1}`,
        wbs: stepWbs,
        sortOrder: index,
        title: `Batch ${index + 1}`,
        units,
        complete: previousStep?.complete ?? 0,
        start: dateValue,
        finish: dateValue,
        actualFinish: previousStep?.actualFinish ?? "",
        notes: previousStep?.notes ?? [],
        evidence: previousStep?.evidence ?? [],
        approvals: previousStep?.approvals ?? [],
        subprocess: templateSubprocess,
      };
    });

    return {
      enabled,
      totalUnits,
      unitsPerStep,
      stepCount,
      mode: 'weekday',
      weekdays: normalizedWeekdays,
      steps,
      subprocessTemplate: storedTemplate,
    };
  };
  const aggregateSubprocessComplete = (subprocessValue: ITaskSubprocessData): number =>
    aggregateSubprocessCompleteValue(subprocessValue);

  const normalizeTaskStepsAggregation = (value: ITaskStepsData): ITaskStepsData => ({
    ...value,
    steps: normalizeTaskStepOrder(wbs || task.Title || "1", value.steps).map(step => {
      const derivedComplete = getTaskStepDerivedCompleteValue(step);

      return {
        ...step,
        complete: derivedComplete,
        finish: derivedComplete === 100 && !step.finish ? getTodayDateInputValue() : step.finish,
        actualFinish: derivedComplete === 100 ? (step.actualFinish || getTodayDateInputValue()) : "",
      };
    }),
  });

  const aggregateTaskStepsComplete = (value: ITaskStepsData): number =>
    aggregateWeightedComplete(
      normalizeTaskStepsAggregation(value).steps.map(step => ({
        complete: step.complete,
        weight: step.units > 0 ? step.units : 0,
      }))
    );

  const deriveTaskComplete = (nextTaskSteps?: ITaskStepsData, nextSubprocess?: ITaskSubprocessData): number => {
    if (nextTaskSteps && nextTaskSteps.enabled && nextTaskSteps.steps.length > 0) {
      return aggregateTaskStepsComplete(nextTaskSteps);
    }

    if (nextSubprocess && nextSubprocess.subTasks.length > 0) {
      return aggregateSubprocessComplete(nextSubprocess);
    }

    return clampPercentValue(complete);
  };

  const triggerShipAlert = (alert: IShipDetectionAlert): void => {
    if (shipAlertTimerRef.current) clearTimeout(shipAlertTimerRef.current);
    setIsRelease(true);
    if (alert.units > 0 && releaseUnits <= 0) setReleaseUnits(alert.units);
    setShipAlert(alert);
    shipAlertTimerRef.current = setTimeout(() => {
      setShipAlert(undefined);
      shipAlertTimerRef.current = undefined;
    }, 6000);
  };


  const applyTaskStepsFromBoth = (lotsValue: number, piecesValue: number, enabled = true): ITaskStepsData => {
    const normalizedLots = asPositiveInteger(lotsValue);
    const normalizedPieces = asPositiveInteger(piecesValue);
    const nextTaskSteps = normalizeTaskStepsAggregation(buildTaskStepsData("lots", normalizedLots, enabled, normalizedPieces));
    setTaskStepsMode("fixed");
    setTaskSteps(nextTaskSteps);
    setComplete(deriveTaskComplete(nextTaskSteps, undefined));
    return nextTaskSteps;
  };

  const addTaskStepBatches = (lotsValue: number, piecesValue: number): ITaskStepsData => {
    const normalizedLots = asPositiveInteger(lotsValue);
    const normalizedPieces = asPositiveInteger(piecesValue);
    if (normalizedLots <= 0 || normalizedPieces <= 0) return taskSteps;

    const effectiveBatchTemplate =
      batchSubprocessTemplateRef.current?.subTasks.length ? batchSubprocessTemplateRef.current :
      taskSteps.subprocessTemplate?.subTasks.length ? taskSteps.subprocessTemplate :
      subprocess;
    if (effectiveBatchTemplate.subTasks.length > 0 && !batchSubprocessTemplateRef.current?.subTasks.length) {
      batchSubprocessTemplateRef.current = effectiveBatchTemplate;
    }
    const storedTemplate = effectiveBatchTemplate.subTasks.length > 0 ? effectiveBatchTemplate : (batchSubprocessTemplateRef.current ?? taskSteps.subprocessTemplate);

    const existingSteps = taskSteps.steps;
    const nextIndex = existingSteps.length;
    const baseWbs = wbs || task.Title || "1";
    const lastFinish = existingSteps[existingSteps.length - 1]?.finish || start;
    const rangeStart = lastFinish || start;
    const rangeEnd = finish || lastFinish;
    const dateRanges = getStepDateRanges(rangeStart, rangeEnd, normalizedLots);

    const newSteps = Array.from({ length: normalizedLots }, (_, index) => {
      const stepWbs = `${baseWbs}.${String(nextIndex + index + 1).padStart(2, "0")}`;
      const templateSubprocess = effectiveBatchTemplate.subTasks.length > 0
        ? cloneSubprocessTemplateForStep(effectiveBatchTemplate, stepWbs)
        : createEmptySubprocess();
      return {
        id: `step-${nextIndex + index + 1}-${Date.now()}`,
        wbs: stepWbs,
        sortOrder: nextIndex + index,
        title: `Batch ${nextIndex + index + 1}`,
        units: normalizedPieces,
        complete: 0,
        start: dateRanges[index]?.start ?? (rangeStart || start),
        finish: dateRanges[index]?.finish ?? (rangeEnd || finish),
        actualFinish: "",
        notes: [],
        evidence: [],
        approvals: [],
        subprocess: templateSubprocess,
      };
    });

    const allSteps = [...existingSteps, ...newSteps];
    const nextTaskSteps = normalizeTaskStepsAggregation({
      enabled: true,
      totalUnits: allSteps.reduce((sum, s) => sum + Math.max(0, s.units || 0), 0),
      unitsPerStep: normalizedPieces,
      stepCount: allSteps.length,
      mode: 'fixed',
      weekdays: taskStepsWeekdays,
      steps: allSteps,
      subprocessTemplate: storedTemplate,
    });

    setTaskSteps(nextTaskSteps);
    setComplete(deriveTaskComplete(nextTaskSteps, undefined));
    return nextTaskSteps;
  };

  const applyTaskStepsFromWeekdays = (weekdays: number[], enabled = true): ITaskStepsData => {
    const normalizedWeekdays = weekdays
      .map(value => Math.floor(value))
      .filter((value, index, array) => value >= 1 && value <= 6 && array.indexOf(value) === index)
      .sort((a, b) => a - b);
    const nextWeekdays = normalizedWeekdays.length > 0 ? normalizedWeekdays : [1];
    const nextTaskSteps = normalizeTaskStepsAggregation(buildTaskStepsDataFromWeekdays(nextWeekdays, enabled));
    setTaskStepsMode("weekday");
    setTaskStepsWeekdays(nextWeekdays);
    setTaskStepsLots(nextTaskSteps.stepCount);
    setTaskStepsPieces(nextTaskSteps.unitsPerStep);
    setTaskSteps(nextTaskSteps);
    setComplete(deriveTaskComplete(nextTaskSteps, undefined));
    return nextTaskSteps;
  };

  const commitTaskSteps = (nextTaskSteps: ITaskStepsData): ITaskStepsData => {
    setTaskSteps(nextTaskSteps);
    setSelectedTaskStepId(current => (current && nextTaskSteps.steps.some(step => step.id === current) ? current : undefined));
    return nextTaskSteps;
  };

  useEffect(() => {
    const isSameTask = previousTaskIdRef.current === task.Id;
    if (!isSameTask) latestJsonTableRef.current = task.jsonTable;
    setWbs(task.Title ?? "");
    setGate(task.Gate ?? "");
    setGateEditEnabled(false);
    setRenameAllGateTasks(true);
    const initIsRelease = task.isRelease ?? false;
    const initReleaseUnits = task.releaseUnits ?? getTaskReleaseUnits(task.jsonTable) ?? 0;
    setIsRelease(initIsRelease);
    // Auto-fill lot.units only when the user has not explicitly declined release for this LOT task.
    // releaseDeclined is written to jsonTable on any save with Ship=OFF on a LOT task.
    const isReleaseDeclined = getTaskReleaseDeclined(task.jsonTable);
    if (!isReleaseDeclined && initReleaseUnits <= 0 && (currentTaskLot?.units ?? 0) > 0) {
      setReleaseUnits(currentTaskLot!.units);
    } else {
      setReleaseUnits(initReleaseUnits);
    }
    setExecutiveTrack(getTaskExecutiveTrack(task.jsonTable));
    setTaskTitle(task.Task ?? "");
    setComplete(task.Complete ?? 0);
    setStart(toLocaleDateInputValue(task.Start));
    setFinish(toLocaleDateInputValue(task.Finish));
    setEffort(task.Effort !== undefined ? task.Effort.toString() : "");
    setBarriers(task.Barriers ?? "");
    setActionableStatus(task.ActionableStatus ?? "");
    setEvidenceOfCompletion(task.EvidenceOfCompletion);
    setNotesLog(task.Notes ?? []);
    notesLogRef.current = task.Notes ?? [];
    setEvidenceLog(task.Evidence ?? []);
    const nextTaskSteps = getTaskSteps(task.jsonTable);
    const rawNextSubprocess = getTaskSubprocess(task.jsonTable);
    const nextHasSubprocessWorkspace =
      rawNextSubprocess.subTasks.length > 0 ||
      nextTaskSteps.enabled ||
      nextTaskSteps.steps.length > 0;
    const nextSubprocess = nextTaskSteps.enabled || nextTaskSteps.steps.length > 0
      ? createEmptySubprocess()
      : rawNextSubprocess;
    setShowSubprocess(nextHasSubprocessWorkspace);
    setSubprocess(nextSubprocess);
    setShowTaskSteps(nextTaskSteps.enabled || nextTaskSteps.steps.length > 0);
    setIsTaskStepsSectionExpanded(nextTaskSteps.enabled || nextTaskSteps.steps.length > 0);
    setTaskSteps(nextTaskSteps);
    setTaskStepsMode(nextTaskSteps.mode === "weekday" ? "weekday" : "fixed");
    setTaskStepsWeekdays(nextTaskSteps.weekdays && nextTaskSteps.weekdays.length > 0 ? nextTaskSteps.weekdays : [1]);
    setSelectedTaskStepId(current => (isSameTask && current && nextTaskSteps.steps.some(step => step.id === current) ? current : undefined));
    setIsTaskStepWorkspaceExpanded(current => isSameTask && current);
    if (!isSameTask) {
      setIsTaskStepDetailsExpanded(false);
      setIsTaskStepSubprocessExpanded(true);
    }
    setIsTaskStepsProcessing(false);
    skipNextTaskStepsRecalcRef.current = true;
    if (!isSameTask) {
      setColumnFocus('balanced');
      setBodyCollapsed(nextHasSubprocessWorkspace);
      batchSubprocessTemplateRef.current = nextTaskSteps.subprocessTemplate?.subTasks.length
        ? nextTaskSteps.subprocessTemplate
        : null;
    }
    previousCompleteRef.current = task.Complete ?? 0;
    previousTaskIdRef.current = task.Id;
  }, [projectUnits, task, currentTaskLot]);

  useEffect(() => {
    if (skipNextTaskStepsRecalcRef.current) {
      skipNextTaskStepsRecalcRef.current = false;
      return;
    }

    if (!taskSteps.enabled) return;
    if (hasTaskStepPreservedData(taskSteps)) return;
    // Only recalculate existing batches when task date/title changes, not when config inputs change
    if (taskStepsMode === "weekday") {
      setTaskSteps(buildTaskStepsDataFromWeekdays(taskStepsWeekdays, true));
      return;
    }

    if (taskStepsPieces > 0) {
      setTaskSteps(buildTaskStepsData("pieces", taskStepsPieces, true));
    }
  }, [projectUnits, start, finish, wbs, taskTitle]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset config inputs whenever the batches panel becomes visible or task reloads after save
  useEffect(() => {
    if (!showTaskSteps) return;
    const savedSteps = getTaskSteps(task.jsonTable).steps;
    const existingTotal = savedSteps.reduce((s, step) => s + Math.max(0, step.units || 0), 0);
    const lotFallback = currentTaskLot?.units && currentTaskLot.units > 0 ? currentTaskLot.units : 0;
    const releaseDefault = releaseUnits > 0
      ? releaseUnits
      : (lotFallback > 0 ? lotFallback : asPositiveInteger(projectUnits ?? 0));
    const remaining = Math.max(0, releaseDefault - existingTotal);
    setTaskStepsPieces(remaining > 0 ? remaining : 0);
    setTaskStepsLots(remaining > 0 ? 1 : 0);
  }, [showTaskSteps, task]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (taskSteps.enabled) return;
    if (taskStepsMode !== "weekday") return;
    setTaskStepsLots(getTaskStepWeekdayDates(start, finish, taskStepsWeekdays).length);
  }, [start, finish, taskSteps.enabled, taskStepsMode, taskStepsWeekdays]);

  useEffect(() => {
    if (!taskSteps.steps.length) {
      setSelectedTaskStepId(undefined);
      setIsTaskStepWorkspaceExpanded(false);
      setIsTaskStepDetailsExpanded(false);
      setIsTaskStepSubprocessExpanded(true);
      setTaskStepTitleEdit("");
      setTaskStepUnitsEdit(0);
      setTaskStepCompleteEdit(0);
      setTaskStepStartEdit("");
      setTaskStepFinishEdit("");
      setTaskStepActualFinishEdit("");
      return;
    }

    if (selectedTaskStepId && taskSteps.steps.some(step => step.id === selectedTaskStepId)) {
      return;
    }

    setSelectedTaskStepId(undefined);
    setIsTaskStepWorkspaceExpanded(false);
    setIsTaskStepDetailsExpanded(false);
    setIsTaskStepSubprocessExpanded(true);
  }, [taskSteps.steps, selectedTaskStepId]);

  useEffect(() => {
    const selectedStep = selectedTaskStepId
      ? taskSteps.steps.find(step => step.id === selectedTaskStepId)
      : undefined;

    if (!selectedStep) return;

    setTaskStepTitleEdit(selectedStep.title);
    setTaskStepUnitsEdit(selectedStep.units);
    setTaskStepCompleteEdit(getTaskStepDerivedCompleteValue(selectedStep));
    setTaskStepStartEdit(selectedStep.start);
    setTaskStepFinishEdit(selectedStep.finish);
    setTaskStepActualFinishEdit(selectedStep.actualFinish ?? "");
    setTaskStepIsReleaseEdit(selectedStep.isRelease ?? false);
    setTaskStepReleaseUnitsEdit(selectedStep.releaseUnits ?? selectedStep.units);
  }, [selectedTaskStepId, taskSteps.steps]);

  const handleSave = (overrides?: {
    complete?: number;
    evidenceOfCompletion?: ITaskListItem["EvidenceOfCompletion"];
  }): void => {
    let effectiveIsRelease = isRelease;
    if (isRelease && releaseUnits <= 0) {
      const proceed = window.confirm(
        "Release Units is not set while Ship is enabled. Save and disable Ship for this task?"
      );
      if (!proceed) return;
      effectiveIsRelease = false;
      setIsRelease(false);
    }

    const derivedTaskSteps = taskSteps.enabled
      ? normalizeTaskStepsAggregation(taskSteps)
      : { ...createEmptyTaskSteps(), subprocessTemplate: taskSteps.subprocessTemplate };
    const derivedSubprocess = subprocess;
    const effectiveComplete = overrides?.complete ?? deriveTaskComplete(derivedTaskSteps, derivedSubprocess);
    const effectiveEvidence = overrides && Object.prototype.hasOwnProperty.call(overrides, 'evidenceOfCompletion')
      ? overrides.evidenceOfCompletion
      : evidenceOfCompletion;
    const effectiveFinish = effectiveComplete === 100 && !finish ? getTodayDateInputValue() : finish;
    const actualFinish: Date | undefined =
      effectiveComplete === 100
        ? task.ActualFinish ? new Date(task.ActualFinish) : new Date()
        : undefined;
    const gateChanged = gate !== task.Gate;
    const sourceJsonTable = latestJsonTableRef.current ?? task.jsonTable;
    const nextTaskSteps = derivedTaskSteps;
    const hasTaskStepsData = nextTaskSteps.enabled && nextTaskSteps.steps.length > 0;
    const hasTemplate = !!nextTaskSteps.subprocessTemplate?.subTasks.length;
    const hasSubprocessData = subprocess.subTasks.length > 0;
    const { payload, jsonTable, jsonTableSize } = buildTaskPersistencePayload({
      task,
      sourceJsonTable,
      title: wbs,
      gate,
      taskTitle,
      complete: effectiveComplete,
      effort,
      barriers,
      actionableStatus,
      start,
      finish: effectiveFinish,
      actualFinish,
      isRelease: effectiveIsRelease,
      releaseUnits,
      releaseDeclined: !effectiveIsRelease && !!currentTaskLot ? true : undefined,
      executiveTrack,
      evidenceOfCompletion: effectiveEvidence,
      subprocess: hasSubprocessData ? subprocess : undefined,
      clearSubprocess: !hasSubprocessData,
      taskSteps: (hasTaskStepsData || hasTemplate) ? nextTaskSteps : undefined,
      clearTaskSteps: !hasTaskStepsData && !hasTemplate,
      ...(gateChanged && { originalGate: task.Gate, renameGate: renameAllGateTasks }),
    });

    setComplete(effectiveComplete); setFinish(effectiveFinish); latestJsonTableRef.current = jsonTable;
    reportJsonTableSize(jsonTableSize);
    setSaveError(null);
    retrySaveRef.current = () => handleSave(overrides);
    setIsSaving(true);
    void queueTaskSave(payload)
      .catch(error => {
        if (isSaveCancelled(error)) return;
        console.error("[TaskCard] Save failed", error);
        const msg = String((error as { message?: string })?.message ?? error);
        const isConflict = msg.includes("409") || msg.toLowerCase().includes("save conflict") || msg.toLowerCase().includes("conflict");
        setSaveError(isConflict
          ? "Sync conflict with server. Your changes are preserved — click Retry to try again."
          : "Unable to sync changes. Click Retry or refresh the page."
        );
      })
      .finally(() => { setIsSaving(false); });
  };

  const handleSaveSubprocessOnly = async (nextSubprocess: ITaskSubprocessData): Promise<void> => {
    const hasSubprocessData = nextSubprocess.subTasks.length > 0;
    const aggregatedComplete = hasSubprocessData ? aggregateSubprocessComplete(nextSubprocess) : 0;
    const aggregatedFinish = aggregatedComplete === 100 && !finish ? getTodayDateInputValue() : finish;
    const currentTaskSteps = taskSteps.enabled
      ? normalizeTaskStepsAggregation(taskSteps)
      : { ...createEmptyTaskSteps(), subprocessTemplate: taskSteps.subprocessTemplate };
    const hasTaskStepsData = currentTaskSteps.enabled && currentTaskSteps.steps.length > 0;
    const hasTemplate = !!currentTaskSteps.subprocessTemplate?.subTasks.length;
    const sourceJsonTable = latestJsonTableRef.current ?? task.jsonTable;
    const { payload, jsonTable, jsonTableSize } = buildTaskPersistencePayload({
      task,
      sourceJsonTable,
      title: wbs,
      gate,
      taskTitle,
      complete: aggregatedComplete,
      effort,
      barriers,
      actionableStatus,
      start,
      finish: aggregatedFinish,
      actualFinish: aggregatedComplete === 100 ? (task.ActualFinish ?? new Date()) : undefined,
      isRelease,
      releaseUnits,
      executiveTrack,
      evidenceOfCompletion,
      subprocess: hasSubprocessData ? nextSubprocess : undefined,
      clearSubprocess: !hasSubprocessData,
      taskSteps: (hasTaskStepsData || hasTemplate) ? currentTaskSteps : undefined,
      clearTaskSteps: !hasTaskStepsData && !hasTemplate,
      ...(gate !== task.Gate && { originalGate: task.Gate, renameGate: renameAllGateTasks }),
    });

    setSubprocess(nextSubprocess); setComplete(aggregatedComplete); setFinish(aggregatedFinish);
    latestJsonTableRef.current = jsonTable;
    reportJsonTableSize(jsonTableSize);
    await queueTaskSave(payload);
  };

  const handleSaveTaskStepsOnly = async (nextTaskSteps: ITaskStepsData, subprocessOverride?: ITaskSubprocessData): Promise<void> => {
    const normalizedTaskSteps = normalizeTaskStepsAggregation(nextTaskSteps);
    const hasTaskStepsData = normalizedTaskSteps.enabled && normalizedTaskSteps.steps.length > 0;
    const hasTemplate = !!normalizedTaskSteps.subprocessTemplate?.subTasks.length;
    const aggregatedComplete = hasTaskStepsData ? aggregateTaskStepsComplete(normalizedTaskSteps) : 0;
    const aggregatedFinish = aggregatedComplete === 100 && !finish ? getTodayDateInputValue() : finish;
    const sourceJsonTable = latestJsonTableRef.current ?? task.jsonTable;
    const effectiveSubprocess = subprocessOverride ?? subprocess;
    const { payload, jsonTable, jsonTableSize } = buildTaskPersistencePayload({
      task,
      sourceJsonTable,
      title: wbs,
      gate,
      taskTitle,
      complete: aggregatedComplete,
      effort,
      barriers,
      actionableStatus,
      start,
      finish: aggregatedFinish,
      actualFinish: aggregatedComplete === 100 ? (task.ActualFinish ?? new Date()) : undefined,
      isRelease,
      releaseUnits,
      executiveTrack,
      evidenceOfCompletion,
      subprocess: effectiveSubprocess.subTasks.length > 0 ? effectiveSubprocess : undefined,
      clearSubprocess: effectiveSubprocess.subTasks.length <= 0,
      taskSteps: (hasTaskStepsData || hasTemplate) ? normalizedTaskSteps : undefined,
      clearTaskSteps: !hasTaskStepsData && !hasTemplate,
      ...(gate !== task.Gate && { originalGate: task.Gate, renameGate: renameAllGateTasks }),
    });

    setTaskSteps(normalizedTaskSteps); setComplete(aggregatedComplete); setFinish(aggregatedFinish);
    latestJsonTableRef.current = jsonTable;
    reportJsonTableSize(jsonTableSize);
    await queueTaskSave(payload);
  };

  const handleSaveTaskStepSubprocessOnly = async (stepId: string, nextSubprocess: ITaskSubprocessData): Promise<void> => {
    const nextTaskSteps: ITaskStepsData = {
      ...taskSteps,
      enabled: true,
      steps: taskSteps.steps.map(step => (
        step.id === stepId
          ? {
              ...step,
              subprocess: nextSubprocess,
            }
          : step
      )),
    };

    const normalizedTaskSteps = normalizeTaskStepsAggregation(nextTaskSteps);
    commitTaskSteps(normalizedTaskSteps);
    await handleSaveTaskStepsOnly(normalizedTaskSteps);
  };

  // ── Date span sync: task vs its batches + subprocess (derived, never blocks Save) ──
  const taskSpanCheck = checkParentSpan(
    { start, finish },
    [...(taskSteps.enabled ? taskSteps.steps : []), ...subprocess.subTasks],
  );

  const applyTaskSpan = (): void => {
    if (!taskSpanCheck) return;
    setStart(taskSpanCheck.expected.start);
    setFinish(taskSpanCheck.expected.finish);
  };

  // Shift is offered when the parent moved since its last save, or a child sits outside its span.
  const canShiftChildren = (saved: IDateSpan, current: IDateSpan, outside: string[]): boolean =>
    workingDaysBetween(saved.start, current.start) !== 0 || outside.length > 0;

  const shiftStepSubprocess = (step: ITaskStepEntry, offset: number): ITaskStepEntry => step.subprocess
    ? { ...step, subprocess: { subTasks: step.subprocess.subTasks.map(st => shiftSpan(st, offset)) } }
    : step;

  const taskSavedSpan: IDateSpan = { start: toLocaleDateInputValue(task.Start), finish: toLocaleDateInputValue(task.Finish) };

  const shiftTaskChildren = (): void => {
    const span = { start, finish };
    const nextSubprocess = { subTasks: shiftChildrenWithParent(taskSavedSpan, span, subprocess.subTasks) };
    if (taskSteps.enabled && taskSteps.steps.length > 0) {
      const steps = shiftChildrenWithParent(taskSavedSpan, span, taskSteps.steps, shiftStepSubprocess);
      setSubprocess(nextSubprocess);
      void handleSaveTaskStepsOnly({ ...taskSteps, steps }, nextSubprocess);
    } else {
      void handleSaveSubprocessOnly(nextSubprocess);
    }
  };

  // Batch dates follow its subtasks and the task follows its batches; persisted by the next subprocess/step save.
  const updateStepSpanCascade = (stepId: string, span: IDateSpan): void => {
    const withSpan = (s: ITaskStepEntry): ITaskStepEntry => s.id === stepId ? { ...s, start: span.start, finish: span.finish } : s;
    // Functional update so it composes with a subtask change applied in the same event
    setTaskSteps(prev => ({ ...prev, steps: prev.steps.map(withSpan) }));
    if (selectedTaskStepId === stepId) {
      setTaskStepStartEdit(span.start);
      setTaskStepFinishEdit(span.finish);
    }
    const taskSpan = checkParentSpan({ start, finish }, [...taskSteps.steps.map(withSpan), ...subprocess.subTasks]);
    if (taskSpan) {
      setStart(taskSpan.expected.start);
      setFinish(taskSpan.expected.finish);
    }
  };

  const saveStepSpan = (step: ITaskStepEntry, span: IDateSpan, subTasks?: ISubprocessSubTask[]): void => {
    setTaskStepStartEdit(span.start);
    setTaskStepFinishEdit(span.finish);
    void handleSaveTaskStepsOnly({
      ...taskSteps,
      steps: taskSteps.steps.map(s => s.id !== step.id ? s : {
        ...s,
        start: span.start,
        finish: span.finish,
        ...(subTasks && { subprocess: { subTasks } }),
      }),
    });
  };

  const handleSaveTaskStepEvidenceEntries = async (stepId: string, entries: IEvidenceEntry[]): Promise<void> => {
    const nextTaskSteps: ITaskStepsData = {
      ...taskSteps,
      enabled: true,
      steps: taskSteps.steps.map(step => (
        step.id === stepId
          ? {
              ...step,
              evidence: entries,
            }
          : step
      )),
    };

    const normalizedTaskSteps = normalizeTaskStepsAggregation(nextTaskSteps);
    commitTaskSteps(normalizedTaskSteps);
    await handleSaveTaskStepsOnly(normalizedTaskSteps);
  };

  const handleTaskStepCompleteAction = (step: ITaskStepEntry): void => {
    const stepComplete = getTaskStepDerivedCompleteValue(step);
    if (stepComplete >= 100) {
      setSelectedTaskStepId(step.id);
      setIsTaskStepWorkspaceExpanded(true);
      setIsTaskStepDetailsExpanded(true);
      setIsTaskStepSubprocessExpanded(true);
      return;
    }

    const hasStepSubprocess = (step.subprocess?.subTasks.length ?? 0) > 0;
    if (hasStepSubprocess) {
      setSelectedTaskStepId(step.id);
      setIsTaskStepWorkspaceExpanded(true);
      setIsTaskStepDetailsExpanded(false);
      setIsTaskStepSubprocessExpanded(true);
      return;
    }

    const today = getTodayDateInputValue();
    const nextTaskSteps: ITaskStepsData = {
      ...taskSteps,
      enabled: true,
      steps: taskSteps.steps.map(currentStep => (
        currentStep.id === step.id
          ? {
              ...currentStep,
              complete: 100,
              finish: currentStep.finish || today,
              actualFinish: currentStep.actualFinish || today,
            }
          : currentStep
      )),
    };

    const normalizedTaskSteps = normalizeTaskStepsAggregation(nextTaskSteps);
    commitTaskSteps(normalizedTaskSteps);
    void handleSaveTaskStepsOnly(normalizedTaskSteps);
  };

  const handleSaveSelectedTaskStep = (): void => {
    if (!selectedTaskStepId) return;
    const selectedStep = taskSteps.steps.find(step => step.id === selectedTaskStepId);
    if (!selectedStep) return;

    if (taskStepStartEdit && taskStepFinishEdit) {
      const startMs = Date.parse(taskStepStartEdit);
      const finishMs = Date.parse(taskStepFinishEdit);
      if (Number.isFinite(startMs) && Number.isFinite(finishMs) && finishMs < startMs) {
        alert("Step Finish date cannot be earlier than Step Start date.");
        return;
      }
    }

    const normalizedUnits = Math.max(1, Math.floor(taskStepUnitsEdit || 0));
    const stepSubprocess = selectedStep.subprocess ?? { subTasks: [] };
    const isStepCompleteLocked = stepSubprocess.subTasks.length > 0;
    const normalizedComplete = isStepCompleteLocked
      ? aggregateSubprocessComplete(stepSubprocess)
      : Math.max(0, Math.min(100, Math.floor(taskStepCompleteEdit || 0)));
    const normalizedFinish = normalizedComplete === 100 && !taskStepFinishEdit ? getTodayDateInputValue() : taskStepFinishEdit;
    const normalizedActualFinish = normalizedComplete === 100 ? (taskStepActualFinishEdit || getTodayDateInputValue()) : "";

    const nextTaskSteps: ITaskStepsData = {
      ...taskSteps,
      enabled: true,
      steps: taskSteps.steps.map(step => (
        step.id === selectedTaskStepId
          ? {
              ...step,
              title: taskStepTitleEdit || step.title,
              units: normalizedUnits,
              complete: normalizedComplete,
              start: taskStepStartEdit,
              finish: normalizedFinish,
              actualFinish: normalizedActualFinish,
              isRelease: taskStepIsReleaseEdit ? true : undefined,
              releaseUnits: taskStepIsReleaseEdit
                ? Math.max(0, Math.floor(taskStepReleaseUnitsEdit || normalizedUnits))
                : undefined,
            }
          : step
      )),
    };
    nextTaskSteps.totalUnits = nextTaskSteps.steps.reduce((sum, step) => sum + Math.max(0, step.units || 0), 0);

    const normalizedTaskSteps = normalizeTaskStepsAggregation(nextTaskSteps);
    commitTaskSteps(normalizedTaskSteps);
    void handleSaveTaskStepsOnly(normalizedTaskSteps);
  };

  const handleMoveTaskStep = (stepId: string, direction: "first" | "up" | "down" | "last"): void => {
    const orderedSteps = normalizeTaskStepOrder(wbs || task.Title || "1", taskSteps.steps);
    const currentIndex = orderedSteps.findIndex(step => step.id === stepId);
    if (currentIndex < 0) return;

    if ((direction === "first" || direction === "up") && currentIndex === 0) return;
    if ((direction === "last" || direction === "down") && currentIndex === orderedSteps.length - 1) return;

    const nextSteps = orderedSteps.slice();
    const [currentStep] = nextSteps.splice(currentIndex, 1);
    let targetIndex = currentIndex;

    switch (direction) {
      case "first":
        targetIndex = 0;
        break;
      case "up":
        targetIndex = currentIndex - 1;
        break;
      case "down":
        targetIndex = currentIndex + 1;
        break;
      case "last":
        targetIndex = nextSteps.length;
        break;
    }

    nextSteps.splice(targetIndex, 0, currentStep);
    const normalizedTaskSteps = normalizeTaskStepsAggregation({
      ...taskSteps,
      enabled: true,
      steps: nextSteps.map((step, index) => ({
        ...step,
        sortOrder: index,
      })),
    });

    const keepCurrentStepExpanded = selectedTaskStepId === stepId && isTaskStepWorkspaceExpanded;
    setSelectedTaskStepId(stepId);
    setIsTaskStepWorkspaceExpanded(keepCurrentStepExpanded);
    commitTaskSteps(normalizedTaskSteps);
    void handleSaveTaskStepsOnly(normalizedTaskSteps);
  };

  const handleAddTaskStepAfter = (stepId: string): void => {
    const orderedSteps = normalizeTaskStepOrder(wbs || task.Title || "1", taskSteps.steps);
    const pivotIndex = orderedSteps.findIndex(step => step.id === stepId);
    if (pivotIndex < 0) return;

    const pivotStep = orderedSteps[pivotIndex];
    const nextIndex = pivotIndex + 1;
    const nextWbs = formatTaskStepWbs(wbs || task.Title || "1", nextIndex);
    const nextUnits = taskSteps.unitsPerStep > 0
      ? taskSteps.unitsPerStep
      : Math.max(1, pivotStep.units || 1);
    const nextStep: ITaskStepEntry = {
      id: `step-${Date.now()}`,
      wbs: nextWbs,
      sortOrder: nextIndex,
      title: `Batch ${nextIndex + 1}`,
      units: nextUnits,
      complete: 0,
      start: pivotStep.finish || pivotStep.start || start,
      finish: pivotStep.finish || finish,
      actualFinish: "",
      notes: [],
      evidence: [],
      approvals: [],
      subprocess: subprocess.subTasks.length > 0
        ? cloneSubprocessTemplateForStep(subprocess, nextWbs)
        : createEmptySubprocess(),
    };

    const nextSteps = orderedSteps.slice();
    nextSteps.splice(nextIndex, 0, nextStep);

    const normalizedTaskSteps = normalizeTaskStepsAggregation({
      ...taskSteps,
      enabled: true,
      stepCount: nextSteps.length,
      totalUnits: nextSteps.reduce((sum, step) => sum + Math.max(0, step.units || 0), 0),
      steps: nextSteps.map((step, index) => ({
        ...step,
        sortOrder: index,
      })),
    });

    setSelectedTaskStepId(nextStep.id);
    setIsTaskStepWorkspaceExpanded(false);
    setIsTaskStepDetailsExpanded(false);
    setIsTaskStepSubprocessExpanded(true);
    commitTaskSteps(normalizedTaskSteps);
    void handleSaveTaskStepsOnly(normalizedTaskSteps);
  };

  const handleRemoveTaskStep = (stepId: string): void => {
    const orderedSteps = normalizeTaskStepOrder(wbs || task.Title || "1", taskSteps.steps);
    const stepToRemove = orderedSteps.find(step => step.id === stepId);
    if (!stepToRemove) return;

    const hasExecutionData =
      clampPercentValue(stepToRemove.complete) > 0 ||
      !!stepToRemove.actualFinish ||
      (stepToRemove.notes?.length ?? 0) > 0 ||
      (stepToRemove.evidence?.length ?? 0) > 0 ||
      (stepToRemove.approvals?.length ?? 0) > 0 ||
      hasSubprocessExecutionData(stepToRemove.subprocess);

    if (hasExecutionData && !window.confirm("This Batch has execution data. Remove it anyway?")) {
      return;
    }

    const nextSteps = orderedSteps.filter(step => step.id !== stepId);
    const normalizedTaskSteps = normalizeTaskStepsAggregation({
      ...taskSteps,
      enabled: nextSteps.length > 0,
      stepCount: nextSteps.length,
      totalUnits: nextSteps.reduce((sum, step) => sum + Math.max(0, step.units || 0), 0),
      steps: nextSteps.map((step, index) => ({
        ...step,
        sortOrder: index,
      })),
    });

    if (selectedTaskStepId === stepId) {
      setSelectedTaskStepId(undefined);
      setIsTaskStepWorkspaceExpanded(false);
    }
    commitTaskSteps(normalizedTaskSteps);
    void handleSaveTaskStepsOnly(normalizedTaskSteps);
  };

  const buildApprovalEmail = (requestedBy: string): { subject: string; body: string } => {
    const jobNumber  = projectInfo?.projectNumber ?? '';
    const partNumber = projectInfo?.partNumber    ?? '';
    const subject = `Approval requested: ${task.Task}`;
    const body = `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#1a1a1a;">
  <h2 style="color:#0078d4;margin-bottom:4px;">Task Approval Required</h2>
  <p style="margin:0 0 16px;">Task <strong>${task.Task}</strong> requires your approval.</p>

  <div style="background:#f3f8fd;border-left:4px solid #0078d4;border-radius:4px;padding:16px 20px;margin-bottom:16px;">
    <p style="margin:0 0 12px;font-weight:600;color:#0078d4;">How to find this task</p>
    <ol style="margin:0;padding-left:20px;line-height:2;">
      <li>Go to the <a href="https://ed2corp.sharepoint.com/" style="color:#0078d4;">Jobs Management page</a></li>
      ${jobNumber ? `<li>Find Job <strong>${jobNumber}</strong> in the Jobs table${partNumber ? ` (Part Number: <strong>${partNumber}</strong>)` : ''}</li>` : ''}
      <li>Click on gate <strong>${task.Gate}</strong> to expand its tasks</li>
      <li>Click on task name <strong>${task.Task}</strong> to open its detail panel</li>
      <li>In the right column, open the <strong>Approvals</strong> tab</li>
    </ol>
  </div>

  <p style="color:#444;">Review the task and <strong>approve or reject</strong> based on your assessment.</p>
  <p style="color:#999;font-size:12px;margin-top:20px;">Requested by: <strong>${requestedBy}</strong></p>
</div>`.trim();
    return { subject, body };
  };

  const saveNotesEntries = async (entries: INoteEntry[], shouldSaveTask = false): Promise<void> => {
    setNotesLog(entries);
    notesLogRef.current = entries;
    await onSaveLogField?.(task.Id, 'Notes', entries);
    if (shouldSaveTask) {
      handleSave();
    }
  };

  const saveEvidenceEntries = async (entries: IEvidenceEntry[], shouldSaveTask = false): Promise<void> => {
    setEvidenceLog(entries);
    await onSaveLogField?.(task.Id, 'Evidence', entries);
    if (shouldSaveTask) {
      handleSave();
    }
  };

  const appendAuditNote = async (text: string): Promise<void> => {
    const entry: INoteEntry = {
      date: new Date().toISOString(),
      user: currentUserDisplayName ?? '',
      note: text,
    };
    await saveNotesEntries([...notesLogRef.current, entry]);
  };

  const handleToggleEvidenceOfCompletion = async (entry: IEvidenceEntry): Promise<void> => {
    const nextEntries = evidenceLog.map(current => {
      const isTarget =
        current.date === entry.date &&
        current.fileUrl === entry.fileUrl &&
        current.fileName === entry.fileName;

      if (isTarget) {
        return {
          ...current,
          isEvidenceOfCompletion: !current.isEvidenceOfCompletion,
        };
      }

      if (!entry.isEvidenceOfCompletion) {
        return {
          ...current,
          isEvidenceOfCompletion: false,
        };
      }

      return current;
    });

    const activeEvidence = nextEntries.find(current => current.isEvidenceOfCompletion);
    const nextEvidenceOfCompletion = activeEvidence
      ? {
          Url: activeEvidence.fileUrl,
          Description: activeEvidence.note || activeEvidence.fileName,
        }
      : undefined;

    setEvidenceOfCompletion(nextEvidenceOfCompletion);
    await saveEvidenceEntries(nextEntries, false);
    handleSave({ evidenceOfCompletion: nextEvidenceOfCompletion });
    await appendAuditNote(
      activeEvidence && activeEvidence.fileUrl === entry.fileUrl && activeEvidence.date === entry.date
        ? `Evidence of completion marked for file ${entry.fileName} by ${currentUserDisplayName ?? 'system'}`
        : `Evidence of completion removed for file ${entry.fileName} by ${currentUserDisplayName ?? 'system'}`
    );
  };

  const handleSaveClick: React.MouseEventHandler<HTMLButtonElement> = () => {
    handleSave();
  };

  useEffect(() => {
    if (skipNextCompleteEffectRef.current) {
      skipNextCompleteEffectRef.current = false;
      previousCompleteRef.current = complete;
      return;
    }

    const crossedToComplete = previousCompleteRef.current < 100 && complete === 100;
    previousCompleteRef.current = complete;

    if (!crossedToComplete) {
      return;
    }

    handleSave({ complete: 100 });
    appendAuditNote(`Task marked as 100% complete by ${currentUserDisplayName ?? 'system'}`).catch(() => undefined);
  }, [complete]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasCompletionEvidence = evidenceLog.some(entry => entry.isEvidenceOfCompletion);
  const handleToggleSubprocess = (): void => {
    setShowSubprocess(prev => {
      const next = !prev;
      if (next) {
        setBodyCollapsed(true);
      }
      return next;
    });
  };
  const handleToggleTaskSteps = (): void => {
    setShowTaskSteps(prev => {
      const next = !prev;
      if (next) {
        setShowSubprocess(true);
        setIsTaskStepsSectionExpanded(true);
        setBodyCollapsed(false);
      }
      return next;
    });
  };


  const handleTaskStepsModeChange = (nextMode: TaskStepsMode): void => {
    setTaskStepsMode(nextMode);
    if (nextMode === "weekday") {
      setTaskStepsWeekdays(prev => prev.length > 0 ? prev : [1]);
    }
  };

  const handleToggleTaskStepWeekday = (weekday: number): void => {
    const nextWeekdays = taskStepsWeekdays.includes(weekday)
      ? taskStepsWeekdays.filter(value => value !== weekday)
      : [...taskStepsWeekdays, weekday].sort((a, b) => a - b);

    if (nextWeekdays.length <= 0) return;
    setTaskStepsWeekdays(nextWeekdays);
  };

  const handleCreateTaskStepsClick = (): void => {
    if (isTaskStepsProcessing) return;

    setIsTaskStepsProcessing(true);
    window.setTimeout(() => {
      let nextTaskSteps: ITaskStepsData;
      if (taskStepsMode === "weekday") {
        if (taskSteps.steps.length > 0 && hasTaskStepPreservedData(taskSteps)) {
          const confirmed = window.confirm(
            "Regenerating Batches will replace the current batch structure and reset batch progress. Continue?"
          );
          if (!confirmed) {
            setIsTaskStepsProcessing(false);
            return;
          }
        }
        nextTaskSteps = applyTaskStepsFromWeekdays(taskStepsWeekdays, true);
      } else {
        const lots = taskStepsLots > 0 ? taskStepsLots : 1;
        const pieces = taskStepsPieces > 0 ? taskStepsPieces : DEFAULT_TASK_STEP_PIECES;
        if (taskSteps.steps.length > 0 && hasTaskStepPreservedData(taskSteps)) {
          nextTaskSteps = addTaskStepBatches(lots, pieces);
        } else {
          nextTaskSteps = applyTaskStepsFromBoth(lots, pieces, true);
        }
      }

      setIsTaskStepsSectionExpanded(true);
      setSelectedTaskStepId(undefined);
      setIsTaskStepWorkspaceExpanded(false);
      setIsTaskStepDetailsExpanded(false);
      setIsTaskStepSubprocessExpanded(true);
      // Reset config to new remaining so the next Add Batches shows fresh defaults
      const newExistingTotal = nextTaskSteps.steps.reduce((s, step) => s + Math.max(0, step.units || 0), 0);
      const newRemaining = Math.max(0, initialBatchReleaseDefault - newExistingTotal);
      setTaskStepsPieces(newRemaining > 0 ? newRemaining : DEFAULT_TASK_STEP_PIECES);
      setTaskStepsLots(1);
      void handleSaveTaskStepsOnly(nextTaskSteps)
        .catch(error => {
          if (isSaveCancelled(error)) return;
          console.error("[TaskCard] Batch save failed", error);
          alert("Unable to save Batches. Refresh before continuing.");
        })
        .finally(() => setIsTaskStepsProcessing(false));
    }, 0);
  };

  const taskStepsGeneratedCount = taskSteps.steps.length;
  const taskStepsCompletedCount = taskSteps.steps.filter(step => clampPercentValue(step.complete) >= 100).length;
  const taskStepsSummaryComplete = taskStepsGeneratedCount > 0
    ? aggregateWeightedComplete(taskSteps.steps.map(step => ({ complete: step.complete, weight: step.units })))
    : 0;
  const taskStepsStartDates = taskSteps.steps.map(step => step.start).filter(Boolean).sort();
  const taskStepsFinishDates = taskSteps.steps.map(step => step.finish).filter(Boolean).sort();
  const taskStepsSummaryStart = taskStepsStartDates[0] || start || "N/A";
  const taskStepsSummaryFinish = taskStepsFinishDates[taskStepsFinishDates.length - 1] || finish || "N/A";
  const taskStepUnitGroups = taskSteps.steps.reduce<Record<number, number>>((groups, step) => {
    const units = Math.max(0, Math.floor(step.units || 0));
    if (units <= 0) return groups;
    return {
      ...groups,
      [units]: (groups[units] ?? 0) + 1,
    };
  }, {});
  const taskStepsPackagesSummary = Object.entries(taskStepUnitGroups).sort(([left], [right]) => Number(left) - Number(right))
    .map(([units, count]) => `${count} ${Number(count) === 1 ? "batch" : "batches"} of ${units} units`).join(" + ")
    || `${taskStepsGeneratedCount || taskStepsLots || 0} batches`;
  const taskStepsConfigSummary = taskStepsMode === "weekday"
    ? `${taskStepsLots || 0} batches by weekday`
    : `${taskStepsPieces || DEFAULT_TASK_STEP_PIECES} pieces / ${taskStepsLots || 0} batches`;
  const taskStepsPanel = !showTaskSteps ? null : (
    <div className={styles.taskStepsCard}>
      <div className={styles.taskStepsHeader}>
        <strong>Batches</strong>
        <div className={styles.taskStepsHeaderActions}>
          <button
            type="button"
            className={`${styles.taskButton} ${styles.taskButtonCollapse}`}
            onClick={() => setIsTaskStepsSectionExpanded(prev => !prev)}
            title={isTaskStepsSectionExpanded ? "Collapse Batches" : "Expand Batches"}
            aria-label={isTaskStepsSectionExpanded ? "Collapse Batches" : "Expand Batches"}
          >
            <svg className={styles.iconSmall} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {isTaskStepsSectionExpanded ? <path d="M3 10l5-5 5 5" /> : <path d="M3 6l5 5 5-5" />}
            </svg>
          </button>
        </div>
      </div>

      {!isTaskStepsSectionExpanded && (
        <div className={styles.taskStepsCollapsedSummary}>
          <div className={styles.taskStepsSummaryGrid}>
            <div className={styles.taskStepsSummaryBlock}>
              <div className={styles.taskStepsSummaryLabel}>Batches</div>
              <div className={styles.taskStepsSummaryValue}>{taskStepsPackagesSummary}</div>
            </div>
            <div className={styles.taskStepsSummaryBlock}>
              <div className={styles.taskStepsSummaryLabel}>Complete</div>
              <div className={styles.taskStepsSummaryValue}>{`${taskStepsSummaryComplete}%`}</div>
            </div>
            <div className={styles.taskStepsSummaryBlock}>
              <div className={styles.taskStepsSummaryLabel}>Status</div>
              <div className={styles.taskStepsSummaryValue}>{`${taskStepsCompletedCount} done / ${Math.max(0, taskStepsGeneratedCount - taskStepsCompletedCount)} open`}</div>
            </div>
            <div className={styles.taskStepsSummaryBlock}>
              <div className={styles.taskStepsSummaryLabel}>Calendar</div>
              <div className={styles.taskStepsSummaryValue}>{`${taskStepsSummaryStart} - ${taskStepsSummaryFinish}`}</div>
            </div>
          </div>
        </div>
      )}

      {isTaskStepsSectionExpanded && (
      <div className={styles.taskStepsSectionBody}>
        <div className={styles.taskStepsConfigCard}>
          <div className={styles.taskStepsConfigHeader}>
            <div className={styles.taskStepsConfigTitleGroup}>
              <strong>Batch Configuration</strong>
              {isTaskStepsConfigExpanded && taskStepsMode === "weekday" && (
                <div className={styles.taskStepsWeekdayRow}>
                  {TASK_STEP_WEEKDAY_OPTIONS.map(option => (
                    <label key={option.value} className={styles.taskStepsWeekdayOption}>
                      <input
                        type="checkbox"
                        checked={taskStepsWeekdays.includes(option.value)}
                        onChange={() => handleToggleTaskStepWeekday(option.value)}
                      />
                      <span>{option.label}</span>
                    </label>
                  ))}
                </div>
              )}
              {!isTaskStepsConfigExpanded && (
                <span className={styles.taskStepsConfigSummary}>{taskStepsConfigSummary}</span>
              )}
            </div>
            <div className={styles.taskStepsConfigActions}>
              <button
                type="button"
                className={`${styles.taskButton} ${styles.taskButtonCollapse}`}
                onClick={() => setIsTaskStepsConfigExpanded(prev => !prev)}
                title={isTaskStepsConfigExpanded ? "Collapse Batch Configuration" : "Expand Batch Configuration"}
                aria-label={isTaskStepsConfigExpanded ? "Collapse Batch Configuration" : "Expand Batch Configuration"}
              >
                <svg className={styles.iconSmall} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {isTaskStepsConfigExpanded ? <path d="M3 10l5-5 5 5" /> : <path d="M3 6l5 5 5-5" />}
                </svg>
              </button>
            </div>
          </div>
          {isTaskStepsConfigExpanded && (
            <>
              <div className={styles.taskStepsConfigRow}>
                <label className={styles.taskStepsField}>
                  <span>Generation Mode</span>
                  <select
                    className={styles.inputSmall}
                    value={taskStepsMode}
                    onChange={e => handleTaskStepsModeChange(e.target.value === "weekday" ? "weekday" : "fixed")}
                  >
                    <option value="fixed">Fixed batches</option>
                    <option value="weekday">Batches by weekday</option>
                  </select>
                </label>
                <label className={styles.taskStepsField}>
                  <span>Total Units</span>
                  <input
                    type="number"
                    min={1}
                    value={batchRemaining}
                    className={styles.inputSmall}
                    readOnly
                    title={releaseUnits > 0 ? `Default from task Release Units (${releaseUnits})` : `Default from WO Project Units (${totalProjectUnits})`}
                  />
                </label>
                {taskStepsMode === "fixed" ? (
                  <>
                    <label className={styles.taskStepsField}>
                      <span># Pieces</span>
                      <input
                        type="number"
                        min={1}
                        value={taskStepsPieces || ""}
                        className={styles.inputSmall}
                        onChange={e => {
                          setTaskStepsPieces(Math.max(1, Number(e.target.value) || 1));
                        }}
                      />
                    </label>
                    <label className={styles.taskStepsField}>
                      <span># Batches</span>
                      <input
                        type="number"
                        min={1}
                        value={taskStepsLots || ""}
                        className={styles.inputSmall}
                        onChange={e => setTaskStepsLots(Math.max(1, Number(e.target.value) || 1))}
                      />
                    </label>
                  </>
                ) : (
                  <label className={styles.taskStepsField}>
                    <span># Batches</span>
                    <input type="number" value={taskStepsLots || ""} className={styles.inputSmall} disabled />
                  </label>
                )}

              </div>

              {batchRemaining <= 0 && initialBatchReleaseDefault <= 0 && (
                <div className={styles.taskStepsHint}>
                  Batches need units — set task Release Units or WO Project Units first.
                </div>
              )}
              <div className={styles.taskStepsConfigActions}>
                {taskStepsMode === "fixed" && taskStepsLots > 0 && taskStepsPieces > 0 && (() => {
                  const releaseUnits = initialBatchReleaseDefault;
                  const existingTotal = taskSteps.steps.reduce((s, step) => s + Math.max(0, step.units || 0), 0);
                  const newBatches = taskStepsLots * taskStepsPieces;
                  const futureUnits = releaseUnits - existingTotal - newBatches;
                  const futureClass = futureUnits > 0 ? styles.futureAmber : futureUnits < 0 ? styles.futureRed : styles.futureGray;
                  return (
                    <span
                      className={styles.taskStepsRemaining}
                      title={`Release ${releaseUnits} − Planned ${existingTotal} − New ${newBatches} = Future ${futureUnits}`}
                    >
                      {`Release (${releaseUnits}) − Planned (${existingTotal}) − New Batches (${newBatches}) = Future `}
                      <span className={futureClass}>({futureUnits})</span>
                    </span>
                  );
                })()}
                <button
                  type="button"
                  className={`${styles.taskButton} ${styles.taskButtonSave}`}
                  onClick={handleCreateTaskStepsClick}
                  disabled={initialBatchReleaseDefault <= 0 || isTaskStepsProcessing}
                  title={taskSteps.enabled && taskSteps.steps.length > 0 ? "Add Batches to existing" : "Create Batches"}
                >
                  <span className={styles.taskButtonLabel}>
                    {isTaskStepsProcessing ? "Processing..." : taskSteps.enabled && taskSteps.steps.length > 0 ? "Add Batches" : "Create Batches"}
                  </span>
                </button>
                {taskSteps.enabled && taskSteps.steps.length > 0 && (
                  <button
                    type="button"
                    className={`${styles.taskButton} ${styles.taskButtonSave}`}
                    onClick={async () => {
                      const template = taskSteps.subprocessTemplate;
                      const nextTaskSteps = { ...createEmptyTaskSteps(), subprocessTemplate: template };
                      const nextSubprocess = template?.subTasks.length ? template : subprocess;
                      const taskBaseUnits = (task.releaseUnits ?? 0) > 0
                        ? (task.releaseUnits ?? 0)
                        : asPositiveInteger(projectUnits ?? 0);
                      const resetUnits = taskBaseUnits > 0 ? taskBaseUnits : DEFAULT_TASK_STEP_PIECES;
                      setTaskSteps(nextTaskSteps);
                      if (template?.subTasks.length) setSubprocess(nextSubprocess);
                      setTaskStepsPieces(resetUnits);
                      setTaskStepsLots(1);
                      setTaskStepsMode('fixed');
                      setTaskStepsWeekdays([1]);
                      setSelectedTaskStepId(undefined);
                      setIsTaskStepWorkspaceExpanded(false);
                      setIsTaskStepDetailsExpanded(false);
                      setIsTaskStepSubprocessExpanded(true);
                      setShowTaskSteps(false);
                      await handleSaveTaskStepsOnly(nextTaskSteps, nextSubprocess);
                    }}
                  >
                    <span className={styles.taskButtonLabel}>Clear Batches</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        {taskSteps.enabled && taskSteps.steps.length > 0 && (
          <>
            <div className={styles.taskStepsSummary}>
              <span>{taskSteps.steps.length} batches generated</span>
            </div>

          <TaskStepsTable
            steps={taskSteps.steps}
            selectedTaskStepId={selectedTaskStepId}
            isTaskStepWorkspaceExpanded={isTaskStepWorkspaceExpanded}
            getStepComplete={getTaskStepDerivedCompleteValue}
            onMoveStep={handleMoveTaskStep}
            onAddStepAfter={handleAddTaskStepAfter}
            onRemoveStep={handleRemoveTaskStep}
            onCompleteStepAction={handleTaskStepCompleteAction}
            onSaveStepEvidenceEntries={handleSaveTaskStepEvidenceEntries}
            onUploadEvidenceFile={onUploadEvidenceFile}
            currentUserDisplayName={currentUserDisplayName}
            onToggleWorkspace={(step) => {
              if (step.id === selectedTaskStepId) {
                setIsTaskStepWorkspaceExpanded(prev => !prev);
                return;
              }

              setSelectedTaskStepId(step.id);
              setIsTaskStepWorkspaceExpanded(true);
              setIsTaskStepDetailsExpanded(false);
              setIsTaskStepSubprocessExpanded(true);
            }}
            renderWorkspace={(selectedStep) => (
              <div className={styles.taskStepWorkspace}>
                <div className={styles.taskStepDetail}>

                  {/* Batch Detail card (collapsible) */}
                  <div className={styles.taskDetailsShell}>
                    <div className={styles.taskDetailsToolbar}>
                      {!isTaskStepDetailsExpanded ? (
                        <div className={styles.taskDetailsSummary}>
                          <div className={styles.taskDetailsSummaryTop}>
                            <div className={styles.taskDetailsSummaryHeading}>
                              <div className={styles.taskDetailsSummaryTitle}>Batch Detail</div>
                              <div className={styles.taskDetailsSummarySubtitle}>Expand to edit step data.</div>
                            </div>
                            <button
                              type="button"
                              className={`${styles.taskButton} ${styles.taskButtonCollapse} ${styles.taskDetailsSummaryToggle}`}
                              onClick={() => setIsTaskStepDetailsExpanded(true)}
                              title="Expand batch details"
                              aria-label="Expand batch details"
                            >
                              <svg className={styles.iconSmall} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M3 6l5 5 5-5" />
                              </svg>
                            </button>
                          </div>
                          <div className={styles.taskDetailsSummaryGridStepTask}>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryLabel}>Step Name</div>
                            </div>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryLabel}>{selectedStep.isRelease ? 'Shipped / Planned' : 'Units'}</div>
                            </div>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryLabel}>% Complete</div>
                            </div>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryLabel}>Calendar</div>
                            </div>
                          </div>
                          <div className={styles.taskDetailsSummaryGridStepTask}>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryValue}>{selectedStep.title || "N/A"}</div>
                            </div>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryValue}>
                                {selectedStep.isRelease
                                  ? `${selectedStep.complete === 100 ? (selectedStep.releaseUnits ?? selectedStep.units) : 0} of ${selectedStep.units}`
                                  : (selectedStep.units ?? 0)}
                              </div>
                            </div>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryValue}>{`${taskStepCompleteEdit}%`}</div>
                            </div>
                            <div className={styles.taskDetailsSummaryBlock}>
                              <div className={styles.taskDetailsSummaryValue}>{`(${fmtDate(selectedStep.start)} - ${fmtDate(selectedStep.finish)})`}</div>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className={styles.taskDetailsInlineHeader}>
                          <div>
                            <div className={styles.taskDetailsKicker}>Batch Detail</div>
                            <div className={styles.taskDetailsSubtitle}>Edit step data.</div>
                          </div>
                          <button
                            type="button"
                            className={`${styles.taskButton} ${styles.taskButtonCollapse} ${styles.taskDetailsSummaryToggle}`}
                            onClick={() => setIsTaskStepDetailsExpanded(false)}
                            title="Collapse batch details"
                            aria-label="Collapse batch details"
                          >
                            <svg className={styles.iconSmall} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M3 10l5-5 5 5" />
                            </svg>
                          </button>
                        </div>
                      )}
                    </div>
                    {isTaskStepDetailsExpanded && (
                      <div className={styles.taskDetailsBody}>
                        <div className={styles.taskStepEditor}>
                          <label className={styles.taskStepEditorField}>
                            <span>Step Name</span>
                            <input
                              type="text"
                              value={taskStepTitleEdit}
                              className={styles.inputSmall}
                              onChange={e => setTaskStepTitleEdit(e.target.value)}
                              placeholder="Mnemonic step name"
                            />
                          </label>
                          <label className={styles.taskStepEditorField}>
                            <span>Units</span>
                            <input
                              type="number"
                              min={1}
                              value={taskStepUnitsEdit}
                              className={styles.inputSmall}
                              onChange={e => setTaskStepUnitsEdit(Math.max(1, Number(e.target.value) || 0))}
                            />
                          </label>
                          <label
                            className={styles.taskStepEditorField}
                            title={(selectedStep.subprocess?.subTasks.length ?? 0) > 0
                              ? "Complete is calculated from this Batch subprocess. Update progress in its Subprocess Workspace."
                              : undefined}
                          >
                            <span>% Complete</span>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={taskStepCompleteEdit}
                              className={styles.inputSmall}
                              onChange={e => setTaskStepCompleteEdit(Number(e.target.value) || 0)}
                              disabled={(selectedStep.subprocess?.subTasks.length ?? 0) > 0}
                              title={(selectedStep.subprocess?.subTasks.length ?? 0) > 0
                                ? "Complete is calculated from this Batch subprocess. Update progress in its Subprocess Workspace."
                                : undefined}
                            />
                          </label>
                          <label className={styles.taskStepEditorField}>
                            <span>Start</span>
                            <input
                              type="date"
                              value={taskStepStartEdit}
                              className={styles.inputSmall}
                              onChange={e => setTaskStepStartEdit(e.target.value)}
                            />
                          </label>
                          <label className={styles.taskStepEditorField}>
                            <span>Delivery Date</span>
                            <input
                              type="date"
                              value={taskStepFinishEdit}
                              className={styles.inputSmall}
                              onChange={e => setTaskStepFinishEdit(e.target.value)}
                            />
                          </label>
                          <label className={styles.taskStepEditorField}>
                            <span>Actual Finish</span>
                            <input
                              type="date"
                              value={taskStepActualFinishEdit}
                              className={styles.inputSmall}
                              onChange={e => setTaskStepActualFinishEdit(e.target.value)}
                              disabled={taskStepCompleteEdit < 100}
                            />
                          </label>
                          <label className={styles.taskStepEditorField}>
                            <span>Ship</span>
                            <input
                              type="checkbox"
                              checked={taskStepIsReleaseEdit}
                              onChange={e => {
                                setTaskStepIsReleaseEdit(e.target.checked);
                                if (e.target.checked && taskStepReleaseUnitsEdit <= 0) {
                                  setTaskStepReleaseUnitsEdit(taskStepUnitsEdit);
                                }
                              }}
                            />
                          </label>
                          <label className={styles.taskStepEditorField}>
                            <span>Ship Units</span>
                            <input
                              type="number"
                              min={0}
                              value={taskStepReleaseUnitsEdit}
                              className={styles.inputSmall}
                              onChange={e => setTaskStepReleaseUnitsEdit(Math.max(0, Number(e.target.value) || 0))}
                              disabled={!taskStepIsReleaseEdit}
                            />
                          </label>
                          {(() => {
                            const stepSubTasks = selectedStep.subprocess?.subTasks ?? [];
                            const stepSpan = { start: taskStepStartEdit, finish: taskStepFinishEdit };
                            const stepCheck = checkParentSpan(stepSpan, stepSubTasks);
                            const stepSavedSpan = { start: selectedStep.start, finish: selectedStep.finish };
                            return stepCheck && (
                              <DateConsistencyCard
                                check={stepCheck}
                                parentLabel="Batch"
                                childLabel="subtasks"
                                onApplyParent={() => saveStepSpan(selectedStep, stepCheck.expected)}
                                onShiftChildren={canShiftChildren(stepSavedSpan, stepSpan, stepCheck.childrenOutside)
                                  ? () => saveStepSpan(selectedStep, stepSpan, shiftChildrenWithParent(stepSavedSpan, stepSpan, stepSubTasks))
                                  : undefined}
                              />
                            );
                          })()}
                          <div className={styles.taskStepEditorActions}>
                            <button
                              type="button"
                              className={`${styles.taskButton} ${styles.taskButtonSave}`}
                              onClick={handleSaveSelectedTaskStep}
                            >
                              <span className={styles.taskButtonLabel}>Save Step</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* ── StepTask Subprocesses card ── */}
                  <SubprocessCard
                    parentWbs={selectedStep.wbs}
                    parentStart={selectedStep.start}
                    parentFinish={selectedStep.finish}
                    value={selectedStep.subprocess ?? { subTasks: [] }}
                    onChange={(nextValue) => {
                      const prevSubTasks = selectedStep.subprocess?.subTasks ?? [];
                      const alert = detectShipCompletion(prevSubTasks, nextValue.subTasks);
                      if (alert) triggerShipAlert(alert);
                      const normalizedTaskSteps = normalizeTaskStepsAggregation({
                        ...taskSteps,
                        enabled: true,
                        steps: taskSteps.steps.map(taskStep => (
                          taskStep.id === selectedStep.id
                            ? { ...taskStep, subprocess: nextValue }
                            : taskStep
                        )),
                      });
                      commitTaskSteps(normalizedTaskSteps);
                      setComplete(deriveTaskComplete(normalizedTaskSteps, undefined));
                    }}
                    onUpdateParentDates={(newStart, newFinish) => updateStepSpanCascade(selectedStep.id, { start: newStart, finish: newFinish })}
                    onSaveSubprocess={(nextValue) => handleSaveTaskStepSubprocessOnly(selectedStep.id, nextValue)}
                    currentUserEmail={currentUserEmail}
                    currentUserDisplayName={currentUserDisplayName}
                    onUploadEvidenceFile={onUploadEvidenceFile}
                    onSendEmail={onSendEmail}
                    onSearchUsers={onSearchUsers}
                    visualLevel="taskStep"
                    headerKicker="SUBPROCESS WORKAREA"
                    headerTitle="Batch"
                    subprocessTemplate={taskSteps.subprocessTemplate}
                    isCollapsed={!isTaskStepSubprocessExpanded}
                    onClose={() => setIsTaskStepSubprocessExpanded(prev => !prev)}
                  />
                </div>
              </div>
            )}
          />
        </>
      )}
      </div>
      )}
    </div>
  );

  return (
    <div className={styles.taskCard}>
        <div className={styles.taskCardHeader}>
          <div className={styles.taskDetailsTitleGroup}>
            <h1 className={styles.taskTitle}>{taskTitle || task.Task}</h1>
          </div>
          <div className={styles.taskBtnGroup}>
          {!hasSubprocessWorkspace && (
            <button
              type="button"
              className={`${styles.taskButton} ${styles.taskButtonSave}`}
              onClick={handleToggleSubprocess}
              title="Add subprocess"
            >
              <span className={styles.taskButtonLabel}>Add Subprocess</span>
            </button>
          )}

          {onClose && (
            <button
              type="button"
              className={`${styles.taskButton} ${styles.taskButtonClose}`}
              onClick={onClose}
              title="Close"
              aria-label="Close task card"
              style={{ marginLeft: 4 }}
            >
              <svg className={styles.iconSmall} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 4l8 8M12 4 4 12" />
              </svg>
            </button>
          )}

          </div>
        </div>
      <div className={styles.taskCardPanels}>
        <div className={styles.taskDetailsShell}>
        <div className={styles.taskDetailsToolbar}>
          {bodyCollapsed ? (
            <>
              <div className={styles.taskDetailsSummary}>
                <div className={styles.taskDetailsSummaryTop}>
                  <div className={styles.taskDetailsSummaryHeading}>
                    <div className={styles.taskDetailsSummaryTitle}>Task Details</div>
                    <div className={styles.taskDetailsSummarySubtitle}>Expand to edit task data and review its log.</div>
                  </div>
                  <button
                    type="button"
                    className={`${styles.taskButton} ${styles.taskButtonCollapse} ${styles.taskDetailsSummaryToggle}`}
                    onClick={() => setBodyCollapsed(false)}
                    title="Expand task card details"
                    aria-label="Expand task card details"
                  >
                    <svg className={styles.iconSmall} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M3 6l5 5 5-5" />
                    </svg>
                  </button>
                </div>
                {(() => {
                  const isShipment = isRelease || (releaseUnits !== undefined && releaseUnits !== null && releaseUnits > 0) || !!currentTaskLot;
                  const gridCls = isShipment ? styles.taskDetailsSummaryGridShipment : styles.taskDetailsSummaryGrid;
                  return (
                    <>
                      <div className={gridCls}>
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryLabel}>WBS</div>
                        </div>
                        {isShipment && (
                          <div className={styles.taskDetailsSummaryBlock}>
                            <div className={styles.taskDetailsSummaryLabel}>
                              {(isRelease || taskSteps.steps.some(s => s.isRelease === true)) ? 'Shipped / Planned' : 'Units'}
                            </div>
                          </div>
                        )}
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryLabel}>Gate / Task</div>
                        </div>
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryLabel}>% Complete</div>
                        </div>
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryLabel}>Calendar</div>
                        </div>
                      </div>
                      <div className={gridCls}>
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryValue}>{wbs || "N/A"}</div>
                        </div>
                        {isShipment && (
                          <div className={styles.taskDetailsSummaryBlock}>
                            <div className={styles.taskDetailsSummaryValue}>
                              {(() => {
                                const plannedAmt = releaseUnits > 0 ? releaseUnits : (!isReleaseDeclined ? (currentTaskLot?.units ?? 0) : 0);
                                const shipActive = isRelease || taskSteps.steps.some(s => s.isRelease === true);
                                if (!shipActive) return plannedAmt;
                                const releasedAmt = taskSteps.steps
                                  .filter(s => s.complete === 100)
                                  .reduce((acc, s) => {
                                    if (s.isRelease === true) return acc + (s.releaseUnits ?? s.units ?? 0);
                                    if (isRelease) return acc + (s.units ?? 0);
                                    return acc;
                                  }, 0);
                                if (taskSteps.steps.length === 0) {
                                  return `${complete === 100 ? releaseUnits : 0} of ${plannedAmt}`;
                                }
                                return `${releasedAmt} of ${plannedAmt}`;
                              })()}
                            </div>
                          </div>
                        )}
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryValue}>{`${gate || "N/A"} / ${taskTitle || "N/A"}`}</div>
                        </div>
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryValue}>{`${complete}%`}</div>
                        </div>
                        <div className={styles.taskDetailsSummaryBlock}>
                          <div className={styles.taskDetailsSummaryValue}>{`(${start || "N/A"} - ${finish || "N/A"})`}</div>
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>
            </>
          ) : (
          <>
          <div className={styles.taskDetailsInlineHeader}>
            <div>
              <div className={styles.taskDetailsKicker}>Task Details</div>
              <div className={styles.taskDetailsSubtitle}>Edit task data and review its log.</div>
            </div>
          </div>
          <div className={styles.taskBtnGroup}>
          <div className={styles.taskViewCard}>
            <button
              type="button"
              className={`${styles.taskButton} ${columnFocus === 'right' ? styles.taskButtonToggleActive : ""}`}
              onClick={() => setColumnFocus('right')}
              title="Expand right section"
              aria-label="Expand right section"
              disabled={bodyCollapsed}
            >
              <span className={styles.taskButtonLabel}>&lt;</span>
            </button>
            <button
              type="button"
              className={`${styles.taskButton} ${columnFocus === 'balanced' ? styles.taskButtonToggleActive : ""}`}
              onClick={() => setColumnFocus('balanced')}
              title="Balanced view"
              aria-label="Balanced view"
              disabled={bodyCollapsed}
            >
              <span className={styles.taskButtonLabel}>||</span>
            </button>
            <button
              type="button"
              className={`${styles.taskButton} ${columnFocus === 'left' ? styles.taskButtonToggleActive : ""}`}
              onClick={() => setColumnFocus('left')}
              title="Expand left section"
              aria-label="Expand left section"
              disabled={bodyCollapsed}
            >
              <span className={styles.taskButtonLabel}>&gt;</span>
            </button>
          </div>

          {/* Save error banner */}
          {saveError && (
            <div className={styles.saveErrorBanner}>
              <span className={styles.saveErrorMsg}>{saveError}</span>
              <button
                type="button"
                className={styles.saveErrorRetry}
                onClick={() => { setSaveError(null); retrySaveRef.current?.(); }}
              >Retry</button>
              <button
                type="button"
                className={styles.saveErrorDismiss}
                onClick={() => setSaveError(null)}
                title="Dismiss"
              >✕</button>
            </div>
          )}

          {/* Completion warning */}
          <button
            type="button"
            className={`${styles.taskButton} ${isSaving ? styles.taskButtonSaving : styles.taskButtonSave}`}
            onClick={handleSaveClick}
            disabled={isSaving}
            title={isSaving ? "Saving…" : "Save"}
          >
            <span className={styles.taskButtonLabel}>{isSaving ? "Saving…" : "Save"}</span>
          </button>
          <button
            type="button"
            className={`${styles.taskButton} ${styles.taskButtonCollapse}`}
            onClick={() => setBodyCollapsed(true)}
            title="Collapse task card details"
            aria-label="Collapse task card details"
          >
            <svg className={styles.iconSmall} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 10l5-5 5 5" />
            </svg>
          </button>
          </div>
          </>
          )}
        </div>
        {!bodyCollapsed && (
        <div className={styles.taskDetailsBody}>
        <div
          className={[
            styles.taskCardRow,
            columnFocus === 'left' ? styles.taskCardRowLeftFocus : "",
            columnFocus === 'right' ? styles.taskCardRowRightFocus : "",
          ].filter(Boolean).join(" ")}
        >
          <div className={styles.taskCardBody}>
            <div className={styles.taskForm}>

            {/* Row 1: Gate */}
            <div className={styles.formRow}>
              <label className={`${styles.field} ${styles.fieldFull}`}>
                <span>Gate</span>
                <input
                  type="text"
                  value={gate}
                  onChange={e => { setGate(e.target.value); setRenameAllGateTasks(true); }}
                  className={styles.inputSmall}
                  disabled={!gateEditEnabled}
                />
              </label>
              <label className={styles.gateEditToggle}>
                <input
                  type="checkbox"
                  checked={gateEditEnabled}
                  onChange={e => setGateEditEnabled(e.target.checked)}
                />
                <span className={styles.gateEditTrack}>
                  <span className={styles.gateEditThumb} />
                </span>
                <span className={styles.gateEditLabel}>Edit</span>
              </label>
            </div>

            {/* Gate rename checkbox */}
            {gateEditEnabled && (
              <div className={styles.gateRenameToggle}>
                <label className={styles.gateRenameLabel}>
                  <input type="checkbox" checked={renameAllGateTasks} onChange={e => setRenameAllGateTasks(e.target.checked)} />
                  {renameAllGateTasks ? "Rename gate for all tasks in this gate" : "Move only this task to new gate"}
                </label>
              </div>
            )}
 
            {/* Row 2: Task + Exec toggle */}
            <div className={styles.formRow}>
              <label className={`${styles.field} ${styles.fieldFull}`}>
                <span>Task</span>
                <input type="text" value={taskTitle} onChange={e => setTaskTitle(e.target.value)} className={styles.inputSmall} />
              </label>
              <label className={styles.gateEditToggle} title="Show this task in Executive View">
                <input
                  type="checkbox"
                  checked={executiveTrack}
                  onChange={e => setExecutiveTrack(e.target.checked)}
                />
                <span className={styles.gateEditTrack}>
                  <span className={styles.gateEditThumb} />
                </span>
                <span className={styles.gateEditLabel}>Exec</span>
              </label>
            </div>

            {/* Row 3: Ship toggle + Release Units (always visible) */}
            <div className={styles.formRow}>
              <label className={styles.gateEditToggle}>
                <input
                  type="checkbox"
                  checked={isRelease}
                  onChange={e => {
                    const checked = e.target.checked;
                    setIsRelease(checked);
                    if (checked && releaseUnits <= 0) {
                      const lotUnits = currentTaskLot?.units;
                      setReleaseUnits(lotUnits && lotUnits > 0 ? lotUnits : Math.max(0, remainingReleaseUnits ?? 0));
                    }
                  }}
                />
                <span className={styles.gateEditTrack}>
                  <span className={styles.gateEditThumb} />
                </span>
                <span className={styles.gateEditLabel}>Ship</span>
              </label>
              <label className={`${styles.field} ${styles.fieldHalf}`}>
                <span>Release Units</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={releaseUnits}
                  onChange={e => setReleaseUnits(Math.max(0, Number(e.target.value) || 0))}
                  className={`${styles.inputSmall} ${styles.releaseUnitsInput}`}
                  disabled={!isRelease}
                  title={!isRelease ? "Enable Ship to set release units" : undefined}
                />
              </label>
            </div>

            {/* Row 3: % Complete | Duration + WBS (compact group) */}
            <div className={styles.formRow}>
              <label className={`${styles.field} ${styles.fieldHalf}`} title={taskCompleteLockMessage}>
                <span>% Complete</span>
                {isPlanner ? (
                  <select
                    value={complete}
                    onChange={e => setComplete(Number(e.target.value) || 0)}
                    className={styles.selectComplete}
                    onClick={e => e.stopPropagation()}
                    disabled={isTaskCompleteLocked}
                    title={taskCompleteLockMessage}
                  >
                    <option value={0}>0%</option>
                    <option value={50}>50%</option>
                    <option value={100}>100%</option>
                  </select>
                ) : (
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={complete}
                    onChange={e => setComplete(Number(e.target.value) || 0)}
                    className={styles.inputSmall}
                    onClick={e => e.stopPropagation()}
                    disabled={isTaskCompleteLocked}
                    title={taskCompleteLockMessage}
                  />
                )}
              </label>
              <div className={styles.fieldRightGroup}>
                <span className={styles.fieldGroupLabel}>Duration</span>
                <input
                  type="number" min={0}
                  value={start && finish ? duration : ""}
                  onChange={e => handleDurationChange(Number(e.target.value) || 0)}
                  className={`${styles.inputFixed} ${styles.inputFixed50}`}
                  disabled={!start || subprocess.subTasks.length > 0}
                  title={subprocess.subTasks.length > 0 ? "This task has subtasks — adjust dates through the subtask list" : undefined}
                />
                <span className={styles.fieldGroupLabel}>WBS</span>
                <input
                  type="text"
                  value={wbs}
                  onChange={e => setWbs(e.target.value)}
                  className={styles.inputFixed}
                />
              </div>
            </div>

            {/* Row 4: Start (full width) */}
            <div className={styles.formRow}>
              <label className={`${styles.field} ${styles.fieldFull}`}>
                <span>Start</span>
                <input
                  type="date" value={start}
                  onChange={e => {
                    const v = e.target.value;
                    if (v && finish) {
                      const [sy,sm,sd] = v.split("-").map(Number);
                      const [fy,fm,fd] = finish.split("-").map(Number);
                      if (Date.UTC(fy,fm-1,fd) < Date.UTC(sy,sm-1,sd)) { alert("Finish date cannot be earlier than Start date."); return; }
                    }
                    setStart(v);
                  }}
                  className={styles.inputSmall}
                  disabled={subprocess.subTasks.length > 0}
                  title={subprocess.subTasks.length > 0 ? "This task has subtasks — adjust dates through the subtask list" : undefined}
                />
              </label>
            </div>

            {/* Row 5: Finish (full width) */}
            <div className={styles.formRow}>
              <label className={`${styles.field} ${styles.fieldFull}`}>
                <span>Finish</span>
                <input
                  type="date" value={finish}
                  onChange={e => {
                    const v = e.target.value;
                    if (start && v) {
                      const [sy,sm,sd] = start.split("-").map(Number);
                      const [fy,fm,fd] = v.split("-").map(Number);
                      if (Date.UTC(fy,fm-1,fd) < Date.UTC(sy,sm-1,sd)) { alert("Finish date cannot be earlier than Start date."); return; }
                    }
                    setFinish(v);
                  }}
                  className={styles.inputSmall}
                  disabled={subprocess.subTasks.length > 0}
                  title={subprocess.subTasks.length > 0 ? "This task has subtasks — adjust dates through the subtask list" : undefined}
                />
              </label>
            </div>

            {taskSpanCheck && (
              <DateConsistencyCard
                check={taskSpanCheck}
                parentLabel="Task"
                childLabel={taskSteps.enabled && taskSteps.steps.length > 0 ? "batches" : "subtasks"}
                onApplyParent={applyTaskSpan}
                onShiftChildren={canShiftChildren(taskSavedSpan, { start, finish }, taskSpanCheck.childrenOutside) ? shiftTaskChildren : undefined}
              />
            )}

            {/* Completion warning */}
            {complete === 100 && !hasCompletionEvidence && (
              <div className={styles.completionWarning}>
                No file is marked as Evidence of Completion.
              </div>
            )}

            </div>
          </div>
          <div className={styles.taskCardColumn}>
          {/* Tab bar */}
          <div className={styles.tabBar}>
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'notes' ? styles.tabActive : ''}`}
              onClick={() => setActiveTab('notes')}
            >Notes</button>
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'evidence' ? styles.tabActive : ''}`}
              onClick={() => setActiveTab('evidence')}
            >Evidence</button>
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'approvals' ? styles.tabActive : ''}`}
              onClick={() => setActiveTab('approvals')}
            >Approvals</button>
          </div>

          {/* Tab content */}
          <div className={styles.tabContent}>
            {activeTab === 'notes' && (
              <NotesLog
                notes={notesLog}
                currentUserDisplayName={currentUserDisplayName ?? ''}
                onSave={async (entries: INoteEntry[]) => {
                  await saveNotesEntries(entries);
                }}
              />
            )}

            {activeTab === 'evidence' && (
              <EvidenceLog
                evidence={evidenceLog}
                taskTitle={taskTitle || task.Task || 'Task'}
                currentUserDisplayName={currentUserDisplayName ?? ''}
                onSave={async (entries: IEvidenceEntry[], uploadedEntry?: IEvidenceEntry) => {
                  await saveEvidenceEntries(entries, false);

                  if (uploadedEntry) {
                    const uploadNote = uploadedEntry.note
                      ? `File uploaded by ${uploadedEntry.user}: ${uploadedEntry.fileName}. Note: ${uploadedEntry.note}`
                      : `File uploaded by ${uploadedEntry.user}: ${uploadedEntry.fileName}`;
                    await saveNotesEntries([
                      ...notesLogRef.current,
                      { date: uploadedEntry.date, user: uploadedEntry.user, note: uploadNote },
                    ], false);
                  }

                  if (uploadedEntry?.isEvidenceOfCompletion) {
                    const nextEvidenceOfCompletion = {
                      Url: uploadedEntry.fileUrl,
                      Description: uploadedEntry.note || uploadedEntry.fileName,
                    };
                    setEvidenceOfCompletion(nextEvidenceOfCompletion);
                    handleSave({ evidenceOfCompletion: nextEvidenceOfCompletion });
                    await appendAuditNote(`Evidence of completion uploaded by ${uploadedEntry.user}: ${uploadedEntry.fileName}`);
                  } else {
                    handleSave();
                  }
                }}
                onToggleEvidenceOfCompletion={handleToggleEvidenceOfCompletion}
                onUploadFile={onUploadEvidenceFile}
              />
            )}

            {activeTab === 'approvals' && (
              <ApprovalsLog
                taskTitle={taskTitle || task.Task || 'Task'}
                approvals={task.Approvals}
                currentUserEmail={currentUserEmail ?? ''}
                currentUserDisplayName={currentUserDisplayName ?? ''}
                canManageApprovers={canManageApprovers}
                onSave={async (entries: IApprovalEntry[]) => {
                  await onSaveLogField?.(task.Id, 'Approvals', entries);
                  handleSave();
                }}
                onSendEmail={onSendEmail ?? (async () => undefined)}
                onAllApproved={onTaskCompleted}
                onSearchUsers={onSearchUsers}
                onSaveNote={appendAuditNote}
                buildApprovalEmail={buildApprovalEmail}
              />
            )}
          </div>
        </div>
        </div>
        </div>
        )}
        </div>
        {shipAlert && (
          <div className={styles.shipAlert}>
            <span className={styles.shipAlertIcon}>🚢</span>
            <div className={styles.shipAlertBody}>
              <strong>Shipping detectado</strong>
              <span>
                {`"${shipAlert.subtaskTitle}" marcada al 100% — SHIP activado`}
                {shipAlert.units > 0 ? `, ${shipAlert.units} unidades registradas para invoicing.` : "."}
              </span>
            </div>
            <button
              type="button"
              className={styles.shipAlertClose}
              onClick={() => { setShipAlert(undefined); if (shipAlertTimerRef.current) clearTimeout(shipAlertTimerRef.current); }}
              title="Cerrar"
            >✕</button>
          </div>
        )}
        {hasTaskSteps && taskStepsPanel}
        {hasSubprocessWorkspace && !hasTaskSteps && (
          <SubprocessCard
            parentWbs={wbs}
            parentStart={start}
            parentFinish={finish}
            value={subprocess}
            onChange={(nextValue) => {
              const alert = detectShipCompletion(subprocess.subTasks, nextValue.subTasks);
              if (alert) triggerShipAlert(alert);
              setSubprocess(nextValue);
              setComplete(deriveTaskComplete(undefined, nextValue));
            }}
            onUpdateParentDates={(newStart, newFinish) => {
              setStart(newStart);
              setFinish(newFinish);
            }}
            onSaveSubprocess={handleSaveSubprocessOnly}
            onClose={handleToggleSubprocess}
            closeLabel={showSubprocess ? "Collapse" : "Expand"}
            isCollapsed={!showSubprocess}
            currentUserEmail={currentUserEmail}
            currentUserDisplayName={currentUserDisplayName}
            onUploadEvidenceFile={onUploadEvidenceFile}
            onSendEmail={onSendEmail}
            onSearchUsers={onSearchUsers}
            showTaskStepsToggle
            taskStepsToggleActive={showTaskSteps}
            taskStepsToggleHighlighted={hasTaskSteps}
            onToggleTaskSteps={handleToggleTaskSteps}
            taskStepsPanel={taskStepsPanel}
          />
        )}
      </div>
    </div>
  );
};

export default TaskCard;
