import * as React from "react";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { SPFI, spfi } from "@pnp/sp";
import { SPFx } from "@pnp/sp/presets/all";
import "@pnp/sp/lists";
import { BaseComponentContext } from "@microsoft/sp-component-base";
import { SPHttpClient } from "@microsoft/sp-http";
import { getStorageEndpoint, getProjectWebUrl, buildListName, buildRepoName, resolveStorageVersion } from "../utils/StorageVersionResolver";

import { ITaskListItem } from "../../../models";
import { IProjectCatalogItem } from "../../../models/IProjectService";
import { ProjectService } from "../services/ProjectService";
import { useProjectState } from "../hooks/useProjectState";
import { GetBucketStatusFromTasks, getDeepGateStatusFromTasks } from "../utils/GetGateStatus";
import { GroupByProject } from "../utils/GroupByProject";
import { IProjectDashboardWebPartProps } from "../../../models";

import GateProgressBar from "./GateProgressBar";
import ListTasks from "./ListTasks";
import WOReportView from "./WOReportView";
import TaskCard from "./TaskCard";
import ProjectActionsBar from "./ProjectActionsBar";
import ProjectCatalogEditor from "./ProjectCatalogEditor";
import ValidatePanel from "./ValidatePanel";
import { checkTaskSave, confirmSaveWarnings, ITaskSaveChange, lotIssues, OpFix, validateProject } from "../utils/OperationalChecks";
import { buildFixPayloads } from "../utils/OperationalFixes";
import { buildLotProgress, ILotProgress } from "../utils/LotSchedule";
import styles from "./ProjectRowDashboard.module.scss";
import { getTaskCompleteLockMessageFromJsonTable } from "../utils/TaskPersistencePayload";
import { ViewerKey, filterTasksForViewer } from "../utils/viewerUtils";

// ─── Types ────────────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyContext = BaseComponentContext & { spHttpClient: SPHttpClient; msGraphClientFactory: any };

export interface ProjectRowDashboardProps {
  project: IProjectCatalogItem;
  context: AnyContext;
  sp: SPFI;
  catalogSp: SPFI;
  /** Called once gate data is ready so the parent can compute aggregate counts */
  onStatusReady?: (projectId: string, statusKey: "ontime" | "stalled" | "delayed" | "completed" | "archived", overallPct: number) => void;
  /** Called when the LOT tasks of the plan are known — feeds the Summary report's Target Schedule */
  onLotProgressReady?: (projectId: string, lots: ILotProgress[]) => void;
  /** Called after a catalog item is saved — use to reload the parent catalog list */
  onCatalogItemSaved?: () => void;
  /** App-level viewer selection — controls which tasks drive indicators and the task list. */
  viewer?: ViewerKey;
  /** Called when the user wants to switch the viewer from within a row. */
  onViewerChange?: (v: ViewerKey) => void;
  // ── Sort-order controls (visible when ProjectCatalogEditor is open) ──
  isMoveFirst?: boolean;
  isMoveLast?: boolean;
  isReordering?: boolean;
  onMoveFirst?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onMoveLast?: () => void;
}

const toAbsoluteSharePointUrl = (baseUrl: string, path: string): string =>
  new URL(path, baseUrl).toString();

const buildEvidenceLibraryRootServerRelative = (
  siteRel: string,
  evidenceLibrary: string,
  evidenceBasePath?: string
): string => {
  if (evidenceBasePath) return evidenceBasePath.replace(/\/+$/, "");

  if (siteRel === "/") {
    return `/ED2 Repository Internal/Engineering/ProjectDashboard/${evidenceLibrary}`.replace(/\/+$/, "");
  }

  return `${siteRel.replace(/\/+$/, "")}/Shared Documents/${evidenceLibrary}`.replace(/\/+$/, "");
};

const buildRepoBrowseUrl = (
  baseUrl: string,
  folderServerRelative: string,
  libraryRootServerRelative?: string
): string => {
  const normalized = folderServerRelative.replace(/\/+$/, "");
  if (!normalized) return "";

  const normalizedLibraryRoot = (libraryRootServerRelative || "").replace(/\/+$/, "");
  const lower = normalized.toLowerCase();
  const sharedDocsToken = "/shared documents";
  const sharedDocsIndex = lower.indexOf(sharedDocsToken);

  let documentLibraryRoot = "";
  if (sharedDocsIndex >= 0) {
    documentLibraryRoot = normalized.slice(0, sharedDocsIndex + sharedDocsToken.length);
  } else if (normalizedLibraryRoot && !normalizedLibraryRoot.toLowerCase().includes(`${sharedDocsToken}/`)) {
    documentLibraryRoot = normalizedLibraryRoot;
  } else {
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length > 0) {
      documentLibraryRoot = `/${parts[0]}`;
      if (parts[0].toLowerCase() === "sites" && parts.length > 2) {
        documentLibraryRoot = `/${parts.slice(0, 3).join("/")}`;
      }
    }
  }

  if (documentLibraryRoot) {
    const libraryViewUrl = toAbsoluteSharePointUrl(baseUrl, `${documentLibraryRoot}/Forms/AllItems.aspx`);
    return `${libraryViewUrl}?id=${encodeURIComponent(normalized)}`;
  }

  return toAbsoluteSharePointUrl(baseUrl, normalized);
};

const SettingsIcon: React.FC = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M9.405 1.05c-.413-1.4-2.397-1.4-2.81 0l-.1.34a1.464 1.464 0 0 1-2.105.872l-.31-.17c-1.283-.698-2.686.705-1.987 1.987l.169.311c.446.82.023 1.841-.872 2.105l-.34.1c-1.4.413-1.4 2.397 0 2.81l.34.1a1.464 1.464 0 0 1 .872 2.105l-.17.31c-.698 1.283.705 2.686 1.987 1.987l.311-.169a1.464 1.464 0 0 1 2.105.872l.1.34c.413 1.4 2.397 1.4 2.81 0l.1-.34a1.464 1.464 0 0 1 2.105-.872l.31.17c1.283.698 2.686-.705 1.987-1.987l-.169-.311a1.464 1.464 0 0 1 .872-2.105l.34-.1c1.4-.413 1.4-2.397 0-2.81l-.34-.1a1.464 1.464 0 0 1-.872-2.105l.17-.31c.698-1.283-.705-2.686-1.987-1.987l-.311.169a1.464 1.464 0 0 1-2.105-.872l-.1-.34zM8 10.93a2.929 2.929 0 1 1 0-5.86 2.929 2.929 0 0 1 0 5.858z"/>
  </svg>
);

// ─── Component ────────────────────────────────────────────────────────────────

const ProjectRowDashboard: React.FC<ProjectRowDashboardProps> = ({
  project, context, sp, catalogSp, onStatusReady, onLotProgressReady, onCatalogItemSaved,
  viewer: viewerProp, onViewerChange,
  isMoveFirst, isMoveLast, isReordering, onMoveFirst, onMoveUp, onMoveDown, onMoveLast,
}) => {
  const [localProject, setLocalProject] = useState(project);
  // ── Storage version resolution ─────────────────────────────────────────────
  const storageVersion = localProject.resolvedStorageVersion ?? resolveStorageVersion(localProject);
  const fallbackWebUrl = context.pageContext.web.absoluteUrl;
  const fallbackRelPath = context.pageContext.web.serverRelativeUrl;

  // SPFI bound to the correct web (v2 → WO-Plans, v1 → current site)
  const projectSp = useMemo(() => {
    const targetWebUrl = getProjectWebUrl(storageVersion, fallbackWebUrl);
    return storageVersion === 'v2'
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? spfi(targetWebUrl).using(SPFx(context as any))
      : sp;
  }, [storageVersion, fallbackWebUrl, sp, context]);

  // Storage endpoint (siteRelPath, evidenceLibrary, evidenceBasePath)
  const storageEndpoint = useMemo(
    () => getStorageEndpoint(storageVersion, fallbackRelPath),
    [storageVersion, fallbackRelPath]
  );

  // ── List / repo names — same convention for v1 and v2 ────────────────────
  const listName = buildListName(localProject.Title ?? localProject.ProjectNumber ?? '');
  const repoName = buildRepoName(localProject.Title ?? localProject.ProjectNumber ?? '');

  // For v1 use the current web URL; for v2 use the resolved web URL
  const siteUrl = getProjectWebUrl(storageVersion, fallbackWebUrl);
  const siteRel = storageEndpoint.siteRelPath;

  const evidenceLibraryRootServerRelative = buildEvidenceLibraryRootServerRelative(
    siteRel,
    storageEndpoint.evidenceLibrary,
    storageEndpoint.evidenceBasePath ?? undefined
  );
  const evidenceFolderServerRelative = `${evidenceLibraryRootServerRelative}/${repoName}`.replace(/\/{2,}/g, "/");
  const projectListUrlFallback = `${siteUrl.replace(/\/+$/, "")}/Lists/${encodeURIComponent(listName)}/AllItems.aspx`;
  const [resolvedProjectListUrl, setResolvedProjectListUrl] = useState(projectListUrlFallback);
  const repoBrowseUrl = useMemo(
    () => buildRepoBrowseUrl(siteUrl, evidenceFolderServerRelative, evidenceLibraryRootServerRelative),
    [siteUrl, evidenceFolderServerRelative, evidenceLibraryRootServerRelative]
  );

  useEffect(() => {
    setLocalProject(project);
  }, [project]);

  useEffect(() => {
    let disposed = false;

    const resolveProjectListUrl = async (): Promise<void> => {
      try {
        const data = await projectSp.web.lists
          .getByTitle(listName)
          .select("DefaultViewUrl", "RootFolder/ServerRelativeUrl")
          .expand("RootFolder")();

        const defaultViewUrl =
          (data.DefaultViewUrl as string | undefined) ||
          `${data.RootFolder?.ServerRelativeUrl || ""}/AllItems.aspx`;

        if (!disposed) {
          setResolvedProjectListUrl(
            defaultViewUrl ? toAbsoluteSharePointUrl(siteUrl, defaultViewUrl) : projectListUrlFallback
          );
        }
      } catch {
        if (!disposed) setResolvedProjectListUrl(projectListUrlFallback);
      }
    };

    void resolveProjectListUrl();
    return () => { disposed = true; };
  }, [projectSp, siteUrl, listName, projectListUrlFallback]);

  // projectSp -> task lists (may target WO-Plans for v2)
  // catalogSp -> ED2-Projects catalog (environment-specific)
  const projectService = useMemo(
    () => new ProjectService(projectSp, listName, catalogSp),
    [projectSp, listName, catalogSp]
  );

  // no-op: properties are fixed per catalog row
  const noop = (_patch: Partial<IProjectDashboardWebPartProps>): void => { return; };

  const [activeGate,         setActiveGate]         = useState<string | null>(null);
  const [showCard,           setShowCard]           = useState(false);
  const [selectedTask,       setSelectedTask]       = useState<ITaskListItem | null>(null);
  const [creatingId,         setCreatingId]         = useState<string | null>(null);
  const [deletingId,         setDeletingId]         = useState<string | null>(null);
  const [navTasks,           setNavTasks]           = useState<ITaskListItem[]>([]);
  const [showProjectActions, setShowProjectActions] = useState(false);
  const lastStatusReportRef = useRef<string | null>(null);
  const [showReport,         setShowReport]         = useState(false);
  const [isReportLoading,    setIsReportLoading]    = useState(false);
  const [reportPrintFn,      setReportPrintFn]      = useState<(() => void) | null>(null);
  const viewer = viewerProp ?? 'operations';

  const {
    tasks, gates, filteredTasks,
    onReset, onGateFilterChange, onSelectItem,
    onNewTask, onDeleteTask, onMoveTask: onMoveTaskPersist, onUpdateTask, onUploadFile,
    onSaveLogField: _onSaveLogField, onSendEmail, onSearchUsers,
  } = useProjectState({
    context,
    sp:             projectSp,
    projectService,
    projectName:    localProject.Title,
    projectNumber:  localProject.ProjectNumber ?? localProject.Title,
    sourceName:     listName,
    isPlanner:      false,
    showLog:        false,
    projectURL:     resolvedProjectListUrl,
    onPatchProperties: noop,
    onReleaseRegistered: (release) => {
      setLocalProject(prev => {
        const existing = prev.releases ?? [];
        const nextReleases = existing.some(r => r.id === release.id)
          ? existing.map(r => r.id === release.id ? release : r)
          : [...existing, release];
        return {
          ...prev,
          releases: nextReleases,
        };
      });
    },
    storageEndpoint,
    projectUnits: localProject.Units ?? 0,
  });

  // Wrap onSaveLogField so the local selectedTask also reflects log changes immediately
  const onSaveLogField = useCallback(async (
    taskId: string,
    field: 'Notes' | 'Evidence' | 'Approvals',
    entries: unknown[]
  ): Promise<void> => {
    await _onSaveLogField(taskId, field, entries);
    setSelectedTask(prev => prev?.Id === taskId ? { ...prev, [field]: entries } : prev);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [_onSaveLogField]);

  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);

  const handleMoveTask = useCallback(async (
    taskId: string,
    gate: string,
    direction: 'first' | 'up' | 'down' | 'last'
  ): Promise<void> => {
    if (movingTaskId) return;
    setMovingTaskId(taskId);
    try {
      await onMoveTaskPersist(taskId, gate, direction);

      // Assign sequential sortOrders — only update changed items
    } catch (e) {
      console.error('[handleMoveTask] Error:', e);
    } finally {
      setMovingTaskId(null);
    }
  }, [movingTaskId, onMoveTaskPersist]);

  // Local copy of catalog fields — updated optimistically after a successful save


  const execTasks = useMemo(() => filterTasksForViewer(tasks, viewer), [tasks, viewer]);

  // Minimal IProjectListItem shape required by ProjectActionsBar
  const projectListItem = useMemo(() => ({
    Id:             localProject.Title,
    Title:          localProject.Title,
    ListName:       listName,
    RepositoryName: repoName,
    isPlanner:      false,
    Link:           { Url: resolvedProjectListUrl, Description: localProject.Title },
  }), [localProject, listName, repoName, resolvedProjectListUrl]);

  // Report project status to parent whenever viewer or task data changes
  useEffect(() => {
    if (!onStatusReady || gates.length === 0) return;
    let key: "ontime" | "stalled" | "delayed" | "completed" | "archived" = "ontime";
    const s = localProject.Status?.toLowerCase();
    if (s === "archived" || s === "closed") {
      key = "archived";
    } else {
      const tasksForStatus = viewer === 'executive' ? execTasks : tasks;
      const overall = getDeepGateStatusFromTasks(tasksForStatus);
      const allDone = viewer === 'executive'
        ? (execTasks.length > 0 && execTasks.every(t => (t.Complete ?? 0) >= 100))
        : gates.every(g => g.Complete >= 100);
      if (overall === "red")                key = "delayed";
      else if (overall === "yellow")        key = "stalled";
      else if (overall === "green" && allDone) key = "completed";
      else                                  key = "ontime";
    }
    const overallPct = GroupByProject(gates).Complete;
    const reportKey = `${viewer}:${key}:${overallPct}`;
    if (lastStatusReportRef.current === reportKey) return;
    lastStatusReportRef.current = reportKey;
    onStatusReady(localProject.Title, key, overallPct);
  }, [gates, tasks, execTasks, viewer, localProject, onStatusReady]);

  // Report the LOT tasks (finish / progress) to the catalog for the Summary report
  const lastLotReportRef = useRef<string>('');
  useEffect(() => {
    if (!onLotProgressReady || tasks.length === 0) return;
    const lots = buildLotProgress(tasks);
    const reportKey = JSON.stringify(lots);
    if (lastLotReportRef.current === reportKey) return;
    lastLotReportRef.current = reportKey;
    onLotProgressReady(localProject.Title, lots);
  }, [tasks, localProject.Title, onLotProgressReady]);

  // Sync executionStatus to ED2-Projects.ProjectDetails so PO-Inbounds can read it
  const lastWrittenExecutionStatus = useRef<string | null>(null);
  useEffect(() => {
    if (gates.length === 0) return;
    const overallPct = GroupByProject(gates).Complete;
    const bucketStatus = GetBucketStatusFromTasks(tasks);
    const allGatesClosed = gates.every(g => g.Complete >= 100);
    const status =
      bucketStatus === 'green' && allGatesClosed ? 'completed'  :
      bucketStatus === 'red'                      ? 'delayed'    :
      bucketStatus === 'yellow'                   ? 'stalled'    :
      'in-progress';
    const writeKey = `${status}:${overallPct}`;
    if (lastWrittenExecutionStatus.current === writeKey) return;
    lastWrittenExecutionStatus.current = writeKey;
    projectService.patchProjectDetails(localProject.ProjectNumber ?? localProject.Title, {
      executionStatus: { status, overallPct, updatedAt: new Date().toISOString() },
    }).catch(e => console.error('[ProjectRowDashboard] executionStatus sync:', e));
  }, [gates, tasks, localProject.Title, localProject.ProjectNumber, projectService]);

  const handleGateClick = (gate: string): void => {
    const next = activeGate === gate ? null : gate;
    setActiveGate(next);
    setShowCard(false);
    if (next === null) {
      void onGateFilterChange?.("all");
      onSelectItem("all", "gate");
    } else {
      onSelectItem(next, "gate");
      void onGateFilterChange?.(next);
    }
  };

  // ── Operational validation (contract with PO-Inbounds) ──────────────────
  // Alert first, then save: quick saves from the list ask before they persist; the Validate panel lists every
  // issue of the project and only changes data when the user presses Apply / Apply all.
  const [showValidate, setShowValidate] = useState(false);
  const projectLotsInput = { units: localProject.Units, projectDetails: localProject.ProjectDetails, releases: localProject.releases };
  const validationIssues = useMemo(
    () => (showValidate ? validateProject(tasks, projectLotsInput) : []),
    [showValidate, tasks, localProject.Units, localProject.ProjectDetails, localProject.releases] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const handleApplyFixes = async (fixes: OpFix[]): Promise<void> => {
    for (const payload of buildFixPayloads(tasks, fixes)) {
      await onUpdateTask(payload.Id, "full-update", JSON.stringify(payload));
    }
  };
  /** True when the save may go on: nothing to warn about, or the user chose to save anyway. */
  const confirmTaskChange = (taskId: string, change: ITaskSaveChange): boolean => {
    const task = tasks.find(t => t.Id === taskId);
    return !task || confirmSaveWarnings(checkTaskSave(tasks, task, change));
  };
  const confirmQuickSave = (taskId: string, payloadJson?: string): boolean => {
    if (!payloadJson) return true;
    try {
      return confirmTaskChange(taskId, JSON.parse(payloadJson) as ITaskSaveChange);
    } catch {
      return true;
    }
  };

  const handleTaskCompleted = (): void => {
    if (!selectedTask) return;
    const completeLockMessage = getTaskCompleteLockMessageFromJsonTable(selectedTask.jsonTable);
    if (completeLockMessage) {
      alert(completeLockMessage);
      return;
    }
    if (!confirmTaskChange(selectedTask.Id, { Complete: 100 })) return;

    const payload = JSON.stringify({ ...selectedTask, Complete: 100, ActualFinish: new Date() });
    void onUpdateTask?.(selectedTask.Id, 'quick-complete', payload);
  };

  const handleOverallClick = (): void => {
    const next = activeGate === "all" ? null : "all";
    setActiveGate(next);
    setShowCard(false);
    void onGateFilterChange?.("all");
    onSelectItem("all", "gate");
  };

  const showAllTasks = activeGate === "all";
  const baseVisible  = showAllTasks ? tasks : filteredTasks;
  const visibleTasks = viewer === 'executive' ? filterTasksForViewer(baseVisible, 'executive') : baseVisible;
  const tasksHeading = showAllTasks
    ? "All Tasks"
    : filteredTasks[0]?.Gate || activeGate || "";

  // ── Task navigation (prev / next in the visible sorted list) ───────────────
  const currentNavIdx = selectedTask ? navTasks.findIndex(t => t.Id === selectedTask.Id) : -1;
  const prevNavTask   = currentNavIdx > 0 ? navTasks[currentNavIdx - 1] : null;
  const nextNavTask   = currentNavIdx >= 0 && currentNavIdx < navTasks.length - 1 ? navTasks[currentNavIdx + 1] : null;

  const handleNavigate = useCallback((dir: 'prev' | 'next'): void => {
    const target = dir === 'prev' ? prevNavTask : nextNavTask;
    if (!target) return;
    setSelectedTask(target);
    setShowCard(true);
    // Scroll to the target row after render
    setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-task-id="${target.Id}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  }, [prevNavTask, nextNavTask]);

  const remainingReleaseUnits = Math.max(
    0,
    (localProject.Units ?? 0) - (localProject.releases ?? []).reduce((sum, release) => sum + (release.units ?? 0), 0)
  );

  const resolveFreshTaskById = useCallback((taskId: string): ITaskListItem | null => {
    return tasks.find(task => task.Id === taskId)
      ?? filteredTasks.find(task => task.Id === taskId)
      ?? navTasks.find(task => task.Id === taskId)
      ?? null;
  }, [tasks, filteredTasks, navTasks]);

  useEffect(() => {
    if (!selectedTask?.Id) return;
    const freshTask = resolveFreshTaskById(selectedTask.Id);
    if (!freshTask) return;

    setSelectedTask(prev => {
      if (!prev || prev.Id !== freshTask.Id) return prev;
      return prev === freshTask ? prev : freshTask;
    });
  }, [selectedTask?.Id, resolveFreshTaskById]);

  const expandedTaskCard = showCard && selectedTask ? (
    <TaskCard
      task={selectedTask}
      isPlanner={false}
      currentUserEmail={context.pageContext.user.email}
      currentUserDisplayName={context.pageContext.user.displayName}
      projectInfo={{
        projectNumber: localProject.ProjectNumber ?? '',
        partNumber: localProject.PartNumber ?? localProject.Title ?? '',
      }}
      projectUnits={localProject.Units ?? 0}
      projectTasks={tasks}
      remainingReleaseUnits={remainingReleaseUnits}
      onSaveLogField={onSaveLogField}
      onSendEmail={onSendEmail}
      onSearchUsers={onSearchUsers}
      onTaskCompleted={handleTaskCompleted}
      onClose={() => setShowCard(false)}
      hasPrev={!!prevNavTask}
      hasNext={!!nextNavTask}
      onNavigate={handleNavigate}
      onNew={(task) => {
        if (creatingId) return;
        setCreatingId(task.Id);
        void (async () => {
          try {
            const newTask = await (onNewTask?.(task.Gate, task.Title || undefined) ?? Promise.resolve(null));
            if (newTask) { setSelectedTask(newTask); setShowCard(true); }
          } finally {
            setCreatingId(null);
          }
        })();
      }}
      isCreating={!!creatingId}
      isDeleting={!!deletingId}
      onDelete={(taskId) => {
        if (deletingId) return;
        setDeletingId(taskId);
        void (async () => {
          try {
            const nextTask = await onDeleteTask?.(taskId, selectedTask?.Gate, selectedTask?.Title || undefined);
            if (nextTask) { setSelectedTask(nextTask); setShowCard(true); }
            else { setShowCard(false); }
          } finally {
            setDeletingId(null);
          }
        })();
      }}
      onSave={(taskId, payloadJson) => {
        if (payloadJson) {
          try {
            const parsed = JSON.parse(payloadJson) as Partial<ITaskListItem>;
            setSelectedTask(prev => prev?.Id === taskId ? {
              ...prev,
              ...parsed,
              Start: parsed.Start ? new Date(parsed.Start) : prev.Start,
              Finish: parsed.Finish ? new Date(parsed.Finish) : prev.Finish,
              ActualFinish: parsed.ActualFinish ? new Date(parsed.ActualFinish) : prev.ActualFinish,
            } : prev);
          } catch (error) {
            console.error("[ProjectRowDashboard] Failed to parse TaskCard save payload", error);
          }
        }
        setShowCard(true);
        return onUpdateTask?.(taskId, "full-update", payloadJson);
      }}
      onUploadEvidenceFile={async (file, taskTitle) => {
        if (!onUploadFile) throw new Error("onUploadFile not provided");
        return onUploadFile(file, taskTitle);
      }}
      isMoving={movingTaskId === selectedTask?.Id}
      isMoveFirst={(() => {
        if (!selectedTask) return true;
        const g = navTasks.filter(t => t.Gate === selectedTask.Gate);
        return g.length === 0 || g[0].Id === selectedTask.Id;
      })()}
      isMoveLast={(() => {
        if (!selectedTask) return true;
        const g = navTasks.filter(t => t.Gate === selectedTask.Gate);
        return g.length === 0 || g[g.length - 1].Id === selectedTask.Id;
      })()}
      onMoveFirst={() => { handleMoveTask(selectedTask!.Id, selectedTask!.Gate, 'first').catch(() => undefined); }}
      onMoveUp={() => { handleMoveTask(selectedTask!.Id, selectedTask!.Gate, 'up').catch(() => undefined); }}
      onMoveDown={() => { handleMoveTask(selectedTask!.Id, selectedTask!.Gate, 'down').catch(() => undefined); }}
      onMoveLast={() => { handleMoveTask(selectedTask!.Id, selectedTask!.Gate, 'last').catch(() => undefined); }}
    />
  ) : undefined;

  return (
    <div className={`${styles.card} ${activeGate !== null ? styles.cardActive : ""} ${showProjectActions ? styles.cardActionsOpen : ""}`}>

      {/* ── Row header: project info (left) + gate bar (right) ───────── */}
      <div className={`${styles.header} ${activeGate !== null ? styles.headerActive : ""}`}>
        <div className={styles.projectInfo} onClick={handleOverallClick} style={{ cursor: "pointer" }}>
          {/* Row 1 — Work Order Number + units */}
          <div className={styles.projectTitle}>
            {localProject.ProjectNumber && <span className={styles.woTag}>WO# {localProject.ProjectNumber}</span>}
            {!!localProject.Units && (() => {
              // Planned units of the lots (builtUnits, or contract units when not built) against the WO Units.
              const mismatch = lotIssues(projectLotsInput).find(i => i.key === 'lots-total');
              return (
                <span className={styles.unitsTag}>
                  {mismatch ? (
                    <span
                      className={styles.unitsMismatch}
                      title="Planned units of the lots differ from the WO Units (PO). Review the plan in PO-Inbounds."
                    >
                      {` (${mismatch.message})`}
                    </span>
                  ) : ` (${localProject.Units} units)`}
                </span>
              );
            })()}
          </div>
          {/* Row 2 — Customer PO number; fallback when not set */}
          <div className={styles.projectSubtitle}>
            {localProject.poNumberCustomer ? (
              <span className={styles.poTag}>{localProject.poNumberCustomer}</span>
            ) : (
              <span className={styles.poNotSettled}>PO not settled — sync PO Details</span>
            )}
          </div>
          {/* Row 3 — Part Number + legacy storage alert */}
          <div className={styles.projectSubtitle}>
            {localProject.PartNumber}
            {storageVersion === 'v1' && (
              <span className={styles.storageAlert} title="Legacy storage v1"> ⚠</span>
            )}
          </div>
        </div>

        <div className={styles.headerRight}>
          {viewer === 'executive' && tasks.length > 0 && execTasks.length === 0 && (
            <div className={styles.execNoTasksAlert}>
              No tasks are enabled for Executive View — open a task and toggle the Executive Track flag to include it.
              {onViewerChange && (
                <button
                  type="button"
                  className={styles.execNoTasksSwitchBtn}
                  onClick={() => onViewerChange('operations')}
                >
                  Switch to Operations view
                </button>
              )}
            </div>
          )}

          {gates.length > 0 ? (
            <GateProgressBar
              gates={gates}
              tasks={tasks}
              execTasks={viewer === 'executive' ? execTasks : undefined}
              activeGate={activeGate ?? undefined}
              onGateClick={handleGateClick}
              onOverallClick={handleOverallClick}
            />
          ) : (
            <div className={styles.noGatesRow}>
              <span className={styles.noGates}>
                {tasks.length === 0 ? "No task list found — please verify the SharePoint list exists." : "No gates defined"}
              </span>
              <button
                type="button"
                className={`${styles.settingsFallbackBtn} ${showProjectActions ? styles.settingsFallbackBtnActive : ""}`}
                onClick={() => setShowProjectActions(prev => !prev)}
                title={showProjectActions ? "Hide project options" : "Show project options"}
              >
                <SettingsIcon />
                <span>Options</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Project actions + settings editor — visible when gear is active ── */}
      {showProjectActions && (
        <div className={styles.actionsSection}>
          <ProjectActionsBar
            project={projectListItem}
            projectService={projectService}
            evidenceFolderServerRelative={evidenceLibraryRootServerRelative}
            repoUrl={repoBrowseUrl}
            repositoryName={repoName}
            projectMetadata={localProject}
            onReset={onReset}
            onCatalogRefresh={onCatalogItemSaved}
          />
          {(onMoveFirst || onMoveUp || onMoveDown || onMoveLast) && (
            <div className={styles.reorderBar}>
              <button
                className={styles.reorderBtn}
                title="Move First"
                disabled={!!isMoveFirst || !!isReordering}
                onClick={onMoveFirst}
              >⏫</button>
              <button
                className={styles.reorderBtn}
                title="Move Up"
                disabled={!!isMoveFirst || !!isReordering}
                onClick={onMoveUp}
              >▲</button>
              <button
                className={styles.reorderBtn}
                title="Move Down"
                disabled={!!isMoveLast || !!isReordering}
                onClick={onMoveDown}
              >▼</button>
              <button
                className={styles.reorderBtn}
                title="Move Last"
                disabled={!!isMoveLast || !!isReordering}
                onClick={onMoveLast}
              >⏬</button>
              {isReordering && <span className={styles.reorderSpinner}>saving…</span>}
            </div>
          )}
          <ProjectCatalogEditor
            project={localProject}
            projectService={projectService}
            onSaved={updated => {
              setLocalProject(updated);
              onCatalogItemSaved?.();
            }}
            onCancel={() => setShowProjectActions(false)}
          />
        </div>
      )}

      {/* ── Task section — visible when a gate is active ──────────────── */}
      {activeGate !== null && tasks.length > 0 && (
        <div className={styles.taskSection}>
          <ListTasks
            tasks={visibleTasks}
            isPlanner={false}
            heading={tasksHeading}
            showDetails={!showReport}
            showGateSeparators={showAllTasks && !showReport}
            onReload={() => {
              void onReset();
            }}
            onReport={() => {
              if (showReport) { setShowReport(false); return; }
              setIsReportLoading(true);
              setTimeout(() => { setShowReport(true); setIsReportLoading(false); }, 300);
            }}
            isReportLoading={isReportLoading}
            isReportActive={showReport}
            onPrint={showReport && reportPrintFn ? reportPrintFn : undefined}
            onSettingsClick={() => setShowProjectActions(prev => !prev)}
            settingsActive={showProjectActions}
            selectedTaskId={selectedTask?.Id}
            expandedContent={expandedTaskCard}
            creatingTaskId={creatingId ?? undefined}
            deletingTaskId={deletingId ?? undefined}
            onSortedTasksChange={setNavTasks}
            onSave={(taskId, payloadJson) => {
              if (!confirmQuickSave(taskId, payloadJson)) return;
              return onUpdateTask?.(taskId, "quick-complete", payloadJson);
            }}
            onValidate={showReport ? undefined : () => setShowValidate(prev => !prev)}
            validateActive={showValidate}
            validatePanel={showValidate && !showReport ? (
              <ValidatePanel
                issues={validationIssues}
                onApply={handleApplyFixes}
                onClose={() => setShowValidate(false)}
              />
            ) : undefined}
            onSelectItem={(item, _group, mode) => {
              if (!item?.Task) return;
              switch (mode) {
                case "list-edit":
                  {
                    const freshItem = resolveFreshTaskById(item.Id) ?? item;
                  if (showCard && selectedTask?.Id === item.Id) {
                    setShowCard(false);
                  } else {
                    setSelectedTask(freshItem);
                    setShowCard(true);
                    onSelectItem(item.Task, "task");
                  }
                  }
                  break;
                case "list-create":
                  if (creatingId) break;
                  setSelectedTask(resolveFreshTaskById(item.Id) ?? item);
                  setShowCard(false);
                  setCreatingId(item.Id);
                  void (async () => {
                    try {
                      const newTask = await (onNewTask?.(item.Gate, item.Title || undefined) ?? Promise.resolve(null));
                      if (newTask) { setSelectedTask(newTask); setShowCard(true); }
                    } finally {
                      setCreatingId(null);
                    }
                  })();
                  break;
                case "list-delete":
                  if (deletingId) break;
                  setSelectedTask(resolveFreshTaskById(item.Id) ?? item);
                  setShowCard(false);
                  setDeletingId(item.Id);
                  void (async () => {
                    try {
                      const nextTask = await onDeleteTask?.(item.Id, item.Gate, item.Title || undefined);
                      if (nextTask) { setSelectedTask(nextTask); setShowCard(false); }
                      else { setShowCard(false); }
                    } finally {
                      setDeletingId(null);
                    }
                  })();
                  break;
                case "list-pivot":
                  setSelectedTask(resolveFreshTaskById(item.Id) ?? item);
                  setShowCard(false);
                  onSelectItem(item.Task, "task");
                  break;
                default:
                  {
                    const freshItem = resolveFreshTaskById(item.Id) ?? item;
                    setSelectedTask(freshItem); setShowCard(true);
                  }
                  onSelectItem(item.Task, "task");
                  break;
              }
            }}
            currentUserDisplayName={context.pageContext.user.displayName}
            onUploadFile={onUploadFile ? (file, taskTitle) => onUploadFile(file, taskTitle) : undefined}
            onSaveEvidence={onSaveLogField
              ? async (taskId, entries) => { await onSaveLogField(taskId, 'Evidence', entries); }
              : undefined}
            onMoveTask={handleMoveTask}
            viewer={viewer}
            onSetViewer={onViewerChange}
          />
          {showReport && (
            <WOReportView
              tasks={tasks}
              gates={gates}
              project={localProject}
              projectTitle={localProject.Title}
              currentUser={context.pageContext.user.displayName || context.pageContext.user.email}
              activeGate={activeGate === 'all' || activeGate === null ? undefined : activeGate}
              onGateClick={(gate) => {
                if (!gate || gate === 'all') handleGateClick('all');
                else handleGateClick(gate);
              }}
              onPrintReady={fn => setReportPrintFn(() => fn)}
              onSaveNote={async (note) => {
                type N = import('../../../models/IReportNote').IReportNote;
                const finalDetails = await projectService.patchProjectDetailsTransform(
                  localProject.ProjectNumber ?? localProject.Title,
                  current => {
                    const existing = (current.reportNotes as N[] | undefined) ?? [];
                    return { ...current, reportNotes: [...existing, note] };
                  }
                );
                setLocalProject(prev => ({ ...prev, ProjectDetails: JSON.stringify(finalDetails) }));
              }}
              onUpdateNote={async (noteId, text) => {
                type N = import('../../../models/IReportNote').IReportNote;
                const finalDetails = await projectService.patchProjectDetailsTransform(
                  localProject.ProjectNumber ?? localProject.Title,
                  current => {
                    const existing = (current.reportNotes as N[] | undefined) ?? [];
                    return { ...current, reportNotes: existing.map(n => n.id === noteId ? { ...n, note: text } : n) };
                  }
                );
                setLocalProject(prev => ({ ...prev, ProjectDetails: JSON.stringify(finalDetails) }));
              }}
              onDeleteNote={async (noteId) => {
                type N = import('../../../models/IReportNote').IReportNote;
                const finalDetails = await projectService.patchProjectDetailsTransform(
                  localProject.ProjectNumber ?? localProject.Title,
                  current => {
                    const existing = (current.reportNotes as N[] | undefined) ?? [];
                    return { ...current, reportNotes: existing.filter(n => n.id !== noteId) };
                  }
                );
                setLocalProject(prev => ({ ...prev, ProjectDetails: JSON.stringify(finalDetails) }));
              }}
            />
          )}
        </div>
      )}
    </div>
  );
};

export default ProjectRowDashboard;
