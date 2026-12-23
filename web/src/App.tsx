import { sessionReadError } from './session-read-error';
import { ThreadFamily, useThreadFamily } from './thread-family';
import { ThreadReferenceContext } from './thread-references';
import { followUpDraft } from './follow-up-draft';
import { MessageEditDialog, type MessageEditPlan } from './message-edit-dialog';
import {
  KeyboardEvent,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SessionStatusOverlay, type SessionStatusSnapshot } from '../../src/shared/session-status';
import {
  attachLatestAssistantFileChanges,
  appendStreamedMessageText,
  appendUniqueTimelineError,
  attachmentRegistryKey,
  parseAssistantMessage,
  historyFingerprint,
  historyItems,
  isDuplicateFinalProgress,
  latestTurnProgressItemId,
  loadKnownAttachments,
  mergeHistorySnapshot,
  acknowledgeOptimisticUser,
  prependHistoryPage,
  resolveTimelineAttachment,
  storeKnownAttachments,
  type ImageAttachment,
  type KnownAttachment,
  type TimelineItem,
  type TimelineKind,
} from './history-utils';
import { clipboardFiles } from './image-utils';
import { buildAttachmentMessage, uploadAttachments, type SentAttachment, type AttachmentProgress, type UploadCheckpoint } from './file-upload';
import { MAX_ATTACHMENTS, useAttachmentDraft, type DraftAttachment } from './attachment-draft';
import { AttachmentTray } from './attachment-tray';
import { AttachmentPicker } from './attachment-picker';
import { AsyncQuestionCard } from './async-question-card';
import { asReference } from './conversation-files';
import { useComposerLayout } from './composer-layout';
import { useFileTransfer } from './file-transfer';
import { useWebUpdate } from './web-update';
import { ImageViewer, type ImageViewerEntry, type OpenMessageImages } from './image-save-dialog';
import { useFilePreviews } from './file-preview-client';
import { AttachmentAccess } from './file-preview-window';
import { restoreOwnedTurn } from './owned-turn';
import { t } from './i18n';
import { adoptDeliveryThread, confirmedDelivery, useDeliveryNotice, visibleDelivery, type MessageDelivery } from './message-delivery';
import {
  buildQuestionReply, normalizeAsyncQuestions, normalizeQuestionReplies, questionReplyText, type QuestionReply,
} from '../../src/shared/async-questions';
import {
  friendlyError,
  canSendToActiveDesktopTurn,
  canSteerOwnedTurn,
  canStopOwnedTurn,
  ownsPendingSubmission,
  initialBootstrapReady,
  isConnectionInterruption,
  isCurrentSessionRequest,
  isSessionRunning,
  isEventForSelectedThread,
  isTemporaryProjectPath,
  makeId,
  markSessionAttentionRead,
  projectLabel,
  reconcileSessionAttention,
  shouldAdoptStartedThread,
  shouldLoadOlderHistory,
  type SessionAttentionState,
} from './app-utils';
import {
  CustomSelect,
  DownloadIndicator,
  SidebarIcon,
} from './ui-components';
import { ConversationTimeline, preloadMessageBubble } from './conversation-timeline';
import { useConversationScroll } from './use-conversation-scroll';
import { ConnectionProbe, computerState, watchBrowserLogin } from './connection-probe';
import { useTimelineImages } from './timeline-images';
import { HistoryReads, loadHistoryPage, loadOlderHistory } from './history-page-loader';
import { useConversationExecution } from './conversation-execution';
import { attachDrawerSwipe } from './drawer-swipe';
import { SessionSidebar } from './session-sidebar';
import { EnginePicker, useEngineChoices } from './engine-choices';
import { SessionRenameDialog } from './session-rename-dialog';
import { SessionArchiveDialog } from './session-archive-dialog';
import { ApprovalNotice, ArchivedSessionNotice } from './session-notices';
import { createApprovalPoller, desktopNotice, resolvedDesktopExecution } from './approval-poller';
import { SessionDeleteDialog } from './session-delete-dialog';
import {
  epochMillis,
  liveEventActivity,
  LiveActivityStatus,
  RunDetailsSheet,
  safeActivityKind,
} from './live-activity';
import { ModelConfigControl } from './model-config-control';
import { StartupScreen } from './startup-screen';
import {
  SESSION_PERMISSION_MODE_KEY,
  useSessionConfiguration,
} from './session-configuration';
import {
  BridgeRequestManager,
  type BridgeRequestOptions as RequestOptions,
} from './bridge-request-manager';
import { BrowserSecureChannel } from './secure-channel-client';
import { unpack } from '../../src/shared/bulk-link';
import { TaskBell,useNoticeTarget } from './task-notices';
import { confirmBrowserSession } from './browser-session';
import { sendWebSocketFrame } from './websocket-send';
import {
  DEFAULT_ENVIRONMENT_ID,
  environmentDisplayName,
  readEnvironmentInventory,
  type EnvironmentLabels,
  environmentOfflineLabel,
  environmentOnlineLabel,
  environmentShortName,
  loadEnvironmentValue as loadEnvironmentValueFromStorage,
  loadKnownEnvironmentIds as loadKnownEnvironmentIdsFromStorage,
  loadSelectedEnvironmentId as loadSelectedEnvironmentIdFromStorage,
  mergeKnownEnvironmentIds,
  normalizeEnvironmentId,
  normalizeEnvironmentIds,
  storeEnvironmentValue as storeEnvironmentValueFromStorage,
  storeKnownEnvironmentIds as storeKnownEnvironmentIdsFromStorage,
  storeSelectedEnvironmentId as storeSelectedEnvironmentIdFromStorage,
} from './execution-environments';
import { normalizeToolPurpose } from '../../src/shared/message-content';
import {
  normalizeContextUsage,
  type ContextUsage,
} from '../../src/shared/context-compaction';
import type { TimelineNotice } from '../../src/shared/timeline-notice';
import { mergeRunSteps, normalizeRunSteps, type RunStep } from '../../src/shared/activity-detail';
import { appendTimelineNotice } from './timeline-notice-events';
import { clearPendingCompactions, finishTimelineCompaction, startTimelineCompaction, syncTimelineCompaction } from './compaction-timeline';
import { AccountQuota, quotaCacheKey } from './account-quota';
import { BrandIcon } from './brand-icon';
import { PermissionModeControl } from './permission-mode-control';
import { BrowserSessionStatus } from './browser-session-status';
import { useSidePanelSession } from './sidepanel-session';
import {
  normalizePermissionMode,
  type PermissionMode,
} from '../../src/shared/permission-mode';
import {
  normalizeTurnProgress,
  type TurnFileProgress,
  type TurnProgress,
} from '../../src/shared/turn-progress';
import { requireCurrentProtocol } from '../../src/shared/protocol-contract';
import {
  clearBrowserDeviceApproval,
  createBrowserDeviceProof,
  hasApprovedBrowserDevice,
  loadOrCreateBrowserDeviceIdentity,
  markBrowserDeviceApproved,
  type BrowserAccount,
} from './device-identity';
import {
  DEVICE_KEY_AUTH_CONTEXT,
  browserPairingVerifier,
  createBrowserPairingProof,
  encodeBrowserPairingCredential,
  type BrowserPairingCredential,
} from '../../src/shared/pairing-auth';
import { PAIRING_TIMEOUT_MS, PENDING_PAIRING_KEY, pairingFailureMessage, takePairingInput } from './pairing-input';
import type {
  Approval,
  NativeDesktopState,
  AwaitingDesktopTurn,
  BridgeMessage,
  FollowState,
  HistoryPage,
  PendingApprovals,
  Session,
  TurnStartResult,
} from './app-types';

const HISTORY_PAGE_SIZE = 6;
const RECONNECT_MAX_DELAY_MS = 30_000;
const CLIENT_HEARTBEAT_MS = 20_000;
const CLIENT_STALE_AFTER_MS = 55_000;
const SESSION_STATUS_REFRESH_MS = 6_000;
const INITIAL_BOOTSTRAP_TIMEOUT_MS = 10_000;
const SESSION_ATTENTION_KEY = 'bridge.sessionAttention.v1';
const LAST_THREAD_KEY = 'bridge.lastThreadId';
const NEW_SESSION_CWD_KEY = 'bridge.newSessionCwd';
const NEW_TURN_KEY = '__new_turn__';
const draftKey = (environment: string, thread: string | null) => JSON.stringify([environment, thread]);
const EngineWorkspace = lazy(() => import('./engine-workspace').then(module => ({default:module.EngineWorkspace})));
const PairingDialog = lazy(() => import('./pairing-dialog').then((module) => ({
  default: module.PairingDialog,
})));

function loadSessionAttention(environmentId = DEFAULT_ENVIRONMENT_ID, storage?: Pick<Storage, "getItem">): SessionAttentionState {
  try {
    const stored = JSON.parse(
      loadEnvironmentValueFromStorage(SESSION_ATTENTION_KEY, environmentId, storage) || '{}',
    ) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(stored)
      .filter(([id, state]) => id && (state === 'running' || state === 'unread'))
      .slice(-200)) as SessionAttentionState;
  } catch {
    return {};
  }
}

function storeSessionAttention(environmentId: string, value: SessionAttentionState, storage?: Pick<Storage, "getItem" | "setItem">) {
  storeEnvironmentValueFromStorage(SESSION_ATTENTION_KEY, environmentId, JSON.stringify(value), storage);
}


export default function App({ initialPairingInput = null, account }: { initialPairingInput?: string | null; account?: BrowserAccount } = {}) {
  const accountStorage = useMemo(() => account && ({
    getItem: (key: string) => localStorage.getItem('bridge.account.' + account.key + '.' + key)
      ?? (account.migrateLegacy ? localStorage.getItem(key) : null),
    setItem: (key: string, value: string) => localStorage.setItem('bridge.account.' + account.key + '.' + key, value),
  }), [account]);
  const loadSelectedEnvironmentId = () => loadSelectedEnvironmentIdFromStorage(accountStorage);
  const loadKnownEnvironmentIds = () => loadKnownEnvironmentIdsFromStorage(accountStorage);
  const storeKnownEnvironmentIds = (ids: unknown) => storeKnownEnvironmentIdsFromStorage(ids, accountStorage);
  const storeSelectedEnvironmentId = (id: string) => storeSelectedEnvironmentIdFromStorage(id, accountStorage);
  const loadEnvironmentValue = (key: string, id: string) => loadEnvironmentValueFromStorage(key, id, accountStorage);
  const storeEnvironmentValue = (key: string, id: string, value: string) => storeEnvironmentValueFromStorage(key, id, value, accountStorage);
  const [deviceChooser, setDeviceChooser] = useState(false);
  const [copiedDownloadLink, setCopiedDownloadLink] = useState(false);
  const [pairingCredential, setPairingCredential] = useState<BrowserPairingCredential | null>(null);
  const [pairingInput, setPairingInput] = useState(initialPairingInput || '');
  const [pairingError, setPairingError] = useState('');
  const [pairingDialogOpen, setPairingDialogOpen] = useState(initialPairingInput !== null);
  const initialEnvironmentIdRef = useRef(loadSelectedEnvironmentId());
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentIdRef.current);
  const [environmentIds, setEnvironmentIds] = useState(() => mergeKnownEnvironmentIds(
    loadKnownEnvironmentIds(), [], initialEnvironmentIdRef.current,
  ));
  const [onlineEnvironmentIds, setOnlineEnvironmentIds] = useState<string[]>([]);
  const [environmentLabels, setEnvironmentLabels] = useState<EnvironmentLabels>({});
  const [hasEnvironmentInventory, setHasEnvironmentInventory] = useState(false);
  const [presenceKnown, setPresenceKnown] = useState(false);
  const environmentLabelsRef = useRef(environmentLabels);
  environmentLabelsRef.current = environmentLabels;
  const [newSessionCwd, setNewSessionCwd] = useState(() => {
    const stored = loadEnvironmentValue(NEW_SESSION_CWD_KEY, initialEnvironmentIdRef.current) || '';
    return isTemporaryProjectPath(stored) ? '' : stored;
  });
  const [authenticated, setAuthenticated] = useState(false);
  const [initialBootstrapPending, setInitialBootstrapPending] = useState(() => (
    (account || hasApprovedBrowserDevice()) && initialPairingInput === null
  ));
  const [sessionIssue, setSessionIssue] = useState('');
  const failedSelection = useRef<string | null>(null);
  const [slowConnection, setSlowConnection] = useState(false);
  const [sessionsInitialized, setSessionsInitialized] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [online, setOnline] = useState(false);
  const [statusText, setStatusText] = useState(t('未连接', 'Disconnected'));
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionAttention, setSessionAttention] = useState<SessionAttentionState>(() => (
    loadSessionAttention(initialEnvironmentIdRef.current, accountStorage)
  ));
  const [sessionSearch, setSessionSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [, setContextUsage] = useState<ContextUsage | null>(null);
  const [editTarget, setEditTarget] = useState<{ item: TimelineItem; threadId: string; environment: string; selection: number } | null>(null);
  const [editingMessage, setEditingMessage] = useState(false);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const [resolvedQuestionAnswers, setResolvedQuestionAnswers] = useState<Record<string, string>>({});
  const [historyEnded,setHistoryEnded]=useState(false);
  const visibleQuestionIdsRef = useRef<string[]>([]);
  visibleQuestionIdsRef.current = useMemo(() =>
    [...new Set(timeline.flatMap(item => item.questions?.map(question => question.id) || []))]
      .filter(id => !Object.hasOwn(resolvedQuestionAnswers, id)).slice(-512), [timeline, resolvedQuestionAnswers]);
  const rememberQuestionReplies = useCallback((replies: QuestionReply[] = [],skipped:string[] = []) => {
    if(Array.isArray(skipped)&&skipped.length) setResolvedQuestionAnswers(current=>({
      ...Object.fromEntries(skipped.slice(0,512).filter(id=>typeof id==='string'&&id.length>0&&id.length<=1024).map(id=>[id,''])),
      ...current
    }));
    // Each reply is validated independently; a history page may cover many
    // separate question batches (the per-call maximum is not a page maximum).
    const valid = replies.flatMap((reply) => normalizeQuestionReplies([reply]) || []);
    if (!valid.length) return;
    setResolvedQuestionAnswers((current) => valid.every((reply) => current[reply.questionItemId] === reply.answer)
      ? current : { ...current, ...Object.fromEntries(valid.map((reply) => [reply.questionItemId, reply.answer])) });
  }, []);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [olderHistoryError, setOlderHistoryError] = useState(false);
  const [olderHistoryAutoLoadEnabled, setOlderHistoryAutoLoadEnabled] = useState(false);
  const [initialHistoryLoaded, setInitialHistoryLoaded] = useState(false);
  const [headPending, setHeadPending] = useState(false);
  const [headError, setHeadError] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const swipeRoot = useCallback((shell: HTMLElement | null) => shell ? attachDrawerSwipe(shell, setDrawerOpen) : undefined, []);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const [prompt, setPrompt] = useState('');
  const [picker,setPicker] = useState<'current'|'new'>();
  const { items: attachments, add: addAttachments, cite, remove: removeAttachment, setItems: setAttachments, setItemsFor: setAttachmentsFor,
    error: attachmentError, setError: setAttachmentError, hasDraft: hasAttachments } = useAttachmentDraft(draftKey(environmentId, threadId));
  const [uploadedAttachments] = useState(() => new WeakMap<DraftAttachment, SentAttachment>());
  const [uploadCheckpoints] = useState(() => new WeakMap<DraftAttachment, UploadCheckpoint>());
  const uploadAbortRef = useRef<AbortController | null>(null);
  const pauseUpload = useCallback(() => uploadAbortRef.current?.abort(), []);
  const [knownAttachments, setKnownAttachments] = useState<Record<string, KnownAttachment>>(() => loadKnownAttachments(account));
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<AttachmentProgress | null>(null);
  const [messageDelivery, setMessageDelivery] = useState<MessageDelivery | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [nativeState, setNativeState] = useState<{ environmentId: string; value: NativeDesktopState } | null>(null);
  const desktopState = online && nativeState?.environmentId === environmentId && nativeState.value.threadId === threadId ? nativeState.value : null;
  const approvalRef = useRef(approval);
  approvalRef.current = approval;
  const approvalPollRef = useRef<ReturnType<typeof createApprovalPoller> | null>(null);
  const [approvalStatusError, setApprovalStatusError] = useState('');
  const [refreshingApproval, setRefreshingApproval] = useState(false);
  const [answeringApproval, setAnsweringApproval] = useState('');
  const approvalSubmission = useRef('');
  const [followState, setFollowState] = useState<FollowState>('idle');
  const {
    execution: {
      running,
      ownedTurnThreadId,
      state: executionState,
      purpose: toolPurpose,
      detail: activityDetail,
      activity: liveActivity,
      startedAt: activityStartedAt,
      compactionStartedAt,
      progress: turnProgress,
    },
    resetExecution,
    resetExecutionPresentation,
    updateExecution,
    setState: setExecutionState,
    setPurpose: setToolPurpose,
    setDetail: setActivityDetail,
    setActivity: setLiveActivity,
    setProgress: setTurnProgress,
  } = useConversationExecution();
  const [creatingNewSession, setCreatingNewSession] = useState(false);
  const [newSessionDialogOpen, setNewSessionDialogOpen] = useState(false);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; title: string; environment: string; cancelPendingApproval?: boolean } | null>(null);
  const [lastArchived, setLastArchived] = useState<{ id: string; title: string; environment: string } | null>(null);
  const [restoringSession, setRestoringSession] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ session: Session; environmentId: string } | null>(null);
  const deletedSessionsRef = useRef(new Map<string, Set<string>>());
  const [newSessionPrompt, setNewSessionPrompt] = useState('');
  const [firstOptions,setFirstOptions] = useState<{model:string;plan:boolean;persistent:boolean}>();
  const [firstMode,setFirstMode] = useState('');
  const [newEditor,setNewEditor] = useState(false);
  const newInput = useRef<HTMLTextAreaElement>(null);
  const [newSessionPermissionMode, setNewSessionPermissionMode] = useState<PermissionMode>('ask');
  const { items: newAttachments, add: addNewAttachments, cite: citeNew, remove: removeNewAttachment,
    setItems: setNewAttachments, error: newAttachmentError, hasDraft: hasNewAttachments } = useAttachmentDraft(environmentId);
  const closeNewSessionDialog = useCallback(() => {
    setPicker(undefined);
    setNewEditor(false);
    setNewSessionDialogOpen(false);
    setNewAttachments([]);
  }, [setNewAttachments]);
  const [newSessionError, setNewSessionError] = useState('');
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const [resumeEpoch, setResumeEpoch] = useState(0);
  const [runDetailsOpen, setRunDetailsOpen] = useState(false);
  const [runSteps, setRunSteps] = useState<RunStep[]>([]);
  const runStepsId = useRef('');
  const receiveRunSteps = useCallback((turnId: string, value: unknown) => {
    const steps = normalizeRunSteps(value);
    const changed = Boolean(turnId && turnId !== runStepsId.current);
    if (turnId) runStepsId.current = turnId;
    if (changed || steps.length) setRunSteps(current => mergeRunSteps(changed ? [] : current, steps));
  }, []);
  const [stopping, setStopping] = useState(false);

  const socketRef = useRef<WebSocket | null>(null);
  const pairingCredentialRef = useRef(pairingCredential);
  const approvedDeviceRef = useRef((account || hasApprovedBrowserDevice()) && initialPairingInput === null);
  const authAttemptModeRef = useRef<'device' | 'pairing'>('device');
  const pairingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectWantedRef = useRef(false);
  const loginRetryAt = useRef(0);
  const socketAuthenticatedRef = useRef(false);
  const environmentIdRef = useRef(environmentId);
  const onlineEnvironmentIdsRef = useRef<string[]>([]);
  const connectorOnlineRef = useRef(false);
  const secureChannelRef = useRef<BrowserSecureChannel | null>(null);
  const sessionStatusesRef = useRef(new SessionStatusOverlay());
  const messageHandlerRef = useRef<(message: BridgeMessage) => void>(() => {});
  const lastServerActivityRef = useRef(0);
  const probe = useMemo(() => new ConnectionProbe(), []);
  const scheduleReconnectRef = useRef<(immediate?: boolean) => void>(() => {});
  const threadIdRef = useRef<string | null>(null);
  const selectedRequestRef = useRef(0);
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const messageContentRef = useRef<HTMLDivElement | null>(null);
  const viewport = useConversationScroll(messageListRef, messageContentRef, `${environmentId}:${threadId}`, initialBootstrapPending, timeline);
  const streamItemRef = useRef<{ id: string; kind: TimelineKind; sourceItemId: string } | null>(null);
  const activeTurnIdRef = useRef('');
  const executionVersionRef = useRef(0);
  const turnProgressRef = useRef<TurnProgress>({});
  const followFingerprintRef = useRef('');
  const latestActivityIdRef = useRef('');
  const awaitingDesktopTurnRef = useRef<AwaitingDesktopTurn | null>(null);
  const newSessionAutoSendRef = useRef(false);
  const pendingNewRequestRef = useRef<string | null>(null);
  const sendingRef = useRef(new Set<string>());
  const sessionRefreshInFlightRef = useRef<{ environment: string; channel: BrowserSecureChannel | null } | null>(null);
  const olderHistoryLoadingRef = useRef<number | null>(null);
  const historyReadRef = useRef(0);
  const historyReads = useMemo(() => new HistoryReads(), []);
  const initialHistoryAttemptRef = useRef('');
  const lastHistorySync = useRef(0);
  const pagedBack = useRef(false);
  const firstPollDelay = useRef(100);
  const liveHistoryHydratedThreadRef = useRef<string | null>(null);
  const runningRef = useRef(running);
  const ownedTurnThreadIdRef = useRef(ownedTurnThreadId);
  const sessionAttentionRef = useRef(sessionAttention);
  const requestManagerRef = useRef<BridgeRequestManager | null>(null);
  const relayRequestsRef = useRef<BridgeRequestManager | null>(null);
  if (!relayRequestsRef.current) relayRequestsRef.current = new BridgeRequestManager({
    isConnected: () => Boolean(socketAuthenticatedRef.current && socketRef.current?.readyState === WebSocket.OPEN),
    send: frame => {
      if (socketRef.current?.readyState !== WebSocket.OPEN) return false;
      socketRef.current.send(JSON.stringify({ ...frame, type: 'relay.request' }));
      return true;
    },
  });
  if (!requestManagerRef.current) {
    requestManagerRef.current = new BridgeRequestManager({
      isConnected: () => socketRef.current?.readyState === WebSocket.OPEN,
      send: (frame, options) => secureChannelRef.current?.sendFrame(frame, options) === true,
    });
  }

  useEffect(() => { threadIdRef.current = threadId; }, [threadId]);
  useEffect(() => { environmentIdRef.current = environmentId; }, [environmentId]);
  useEffect(() => { runningRef.current = running; }, [running]);
  useEffect(() => { ownedTurnThreadIdRef.current = ownedTurnThreadId; }, [ownedTurnThreadId]);
  useEffect(() => {
    if (executionState !== 'running' && executionState !== 'waiting') {
      setRunDetailsOpen(false);
      setStopping(false);
    }
  }, [executionState]);
  useEffect(() => { setRunDetailsOpen(false); }, [environmentId, threadId]);

  const finishInitialBootstrap = useCallback(() => {
    setInitialBootstrapPending(false);
  }, []);

  const updateSessionAttention = useCallback((
    update: (current: SessionAttentionState) => SessionAttentionState,
  ) => {
    setSessionAttention((current) => {
      const next = update(current);
      sessionAttentionRef.current = next;
      if (next !== current) storeSessionAttention(environmentIdRef.current, next, accountStorage);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!threadId) return;
    if (executionState === 'running' || executionState === 'waiting') {
      updateSessionAttention((current) => current[threadId] === 'running'
        ? current : { ...current, [threadId]: 'running' });
    } else if (executionState === 'completed' || executionState === 'failed') {
      updateSessionAttention((current) => {
        if (!current[threadId]) return current;
        const next = { ...current };
        delete next[threadId];
        return next;
      });
    }
  }, [executionState, threadId, updateSessionAttention]);
  useEffect(() => {
    if (!newSessionDialogOpen || picker) return undefined;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') newEditor ? setNewEditor(false) : closeNewSessionDialog();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [newSessionDialogOpen, closeNewSessionDialog, picker, newEditor]);


  useEffect(() => {
    if (executionState !== 'completed') return;
    const timer = setTimeout(() => setExecutionState('idle'), 3_000);
    return () => clearTimeout(timer);
  }, [executionState]);

  const addTimeline = useCallback((
    kind: TimelineKind,
    text: string,
    scroll = true,
    transient = false,
    attachment?: ImageAttachment,
  ) => {
    const item = { id: makeId(), kind, text, transient, attachment };
    if (scroll) {
      viewport.following = true;
      viewport.forceBottom = true;
    }
    setTimeline((current) => kind === 'error'
      ? appendUniqueTimelineError(current, item)
      : [...current, item]);
    return item.id;
  }, []);

  const addTimelineNotice = useCallback((notice: TimelineNotice, turnId?: string) => {
    const item: TimelineItem = {
      id: makeId(),
      kind: 'system',
      text: '',
      notice,
      transient: true,
      historyTurnId: turnId || activeTurnIdRef.current || undefined,
      completedAt: Date.now(),
    };
    if (viewport.following) viewport.forceBottom = true;
    setTimeline((current) => appendTimelineNotice(current, item));
    return item.id;
  }, []);

  const reportTimelineError = useCallback((error: unknown) => {
    if (isConnectionInterruption(error)) return;
    addTimeline('error', friendlyError(error));
  }, [addTimeline]);

  const rememberAttachment = useCallback((targetThreadId: string, text: string, attachment: ImageAttachment) => {
    if (!targetThreadId || !text.trim()) return;
    setKnownAttachments((current) => {
      const next = {
        ...current,
        [attachmentRegistryKey(targetThreadId, text, environmentIdRef.current)]: {
          ...attachment, savedAt: Date.now(),
        },
      };
      const limited = Object.fromEntries(Object.entries(next)
        .sort((left, right) => left[1].savedAt - right[1].savedAt)
        .slice(-40));
      try { storeKnownAttachments(limited, account); } catch { /* keep in memory */ }
      return limited;
    });
  }, []);

  const appendStream = useCallback((kind: TimelineKind, text: string, sourceItemId = '') => {
    if (!text) return;
    if (viewport.following) viewport.forceBottom = true;
    const current = streamItemRef.current;
    if (current?.kind === kind) {
      const normalizedSourceItemId = sourceItemId.trim();
      const newProgressItem = kind === 'progress'
        && Boolean(normalizedSourceItemId && current.sourceItemId
          && normalizedSourceItemId !== current.sourceItemId);
      if (normalizedSourceItemId) current.sourceItemId = normalizedSourceItemId;
      setTimeline((items) => items.map((item) => item.id === current.id
        ? { ...item, text: appendStreamedMessageText(item.text, text, newProgressItem) }
        : item));
      return;
    }
    const id = makeId();
    streamItemRef.current = { id, kind, sourceItemId: sourceItemId.trim() };
    setTimeline((items) => [...items, {
      id, kind, text, transient: true,
      ...(activeTurnIdRef.current ? { historyTurnId: activeTurnIdRef.current } : {}),
    }]);
  }, []);

  const finishAssistant = useCallback((text: string, fileChanges?: TurnFileProgress) => {
    const content = parseAssistantMessage(text);
    const visibleText = content.text;
    if (!visibleText) return;
    if (viewport.following) viewport.forceBottom = true;
    const current = streamItemRef.current;
    const completedAt = Date.now();
    streamItemRef.current = null;
    setTimeline((items) => {
      const nextItems = current?.kind === 'progress'
        && items.some((item) => item.id === current.id && isDuplicateFinalProgress(item.text, visibleText))
        ? items.filter((item) => item.id !== current.id)
        : items;
      if (current?.kind === 'assistant' && nextItems.some((item) => item.id === current.id)) {
        return nextItems.map((item) => item.id === current.id
          ? {
            ...item,
            text: visibleText,
            contexts: content.contexts,
            completedAt,
            ...(fileChanges ? { fileChanges } : {}),
          }
          : item);
      }
      return [...nextItems, {
        id: makeId(), kind: 'assistant', text: visibleText, contexts: content.contexts, transient: true,
        ...(activeTurnIdRef.current ? { historyTurnId: activeTurnIdRef.current } : {}),
        ...(fileChanges ? { fileChanges } : {}),
        completedAt,
      }];
    });
  }, []);

  const request = useCallback(<T,>(
    action: string,
    payload: Record<string, unknown>,
    options: RequestOptions = {},
  ): Promise<T> => requestManagerRef.current!.request<T>(action, window.__CODEX_ANYWHERE_CONFIG__?.owner && /^(turn.start|turn.steer)$/.test(action) ? { ...payload, intent: action === 'turn.start' ? 'start' : 'steer' } : payload, options), []);

  const discardAttachment = (id: string) => {
    const item = attachments.find(attachment => attachment.id === id);
    const upload = item && uploadCheckpoints.get(item);
    removeAttachment(id);
    if (upload?.uploadId && online) {
      void request('file.upload.cancel', { uploadId: upload.uploadId }, { timeoutMs: 5_000 }).catch(() => {});
    }
  };

  const { fileDownload, downloadLocalFile, cancelFileDownload, readImageOriginal, readViewerFile, readFileDetails, saveMedia } = useFileTransfer({
    online, request, environmentIdRef, selectedRequestRef, connectorOnlineRef, secureChannelRef,
  });
  const imageScope = JSON.stringify([environmentId, threadId, selectedRequestRef.current]);
  const fileAccess = { scope: imageScope, progress: fileDownload, readFile: readViewerFile,
    readDetails: readFileDetails, cancel: cancelFileDownload };
  const { readVisualization, readTextFile, readTurnDiff, readPreviewImage } = useFilePreviews(request, threadId, imageScope);
  const { expanded, setExpanded, multiline } = useComposerLayout(composerInput,prompt,imageScope);
  useEffect(()=>setPicker(undefined),[imageScope,online]);
  useEffect(()=>{
    if (!newEditor || !newSessionDialogOpen) return;
    const panel=newInput.current?.closest<HTMLElement>('.new-session-dialog');
    const viewport=window.visualViewport;
    if (!panel || !viewport) return;
    const resize=()=>{
      panel.style.setProperty('--editor-height',viewport.height+'px');
      panel.style.setProperty('--editor-top',viewport.offsetTop+'px');
    };
    resize();
    viewport.addEventListener('resize',resize);
    viewport.addEventListener('scroll',resize);
    return ()=>{viewport.removeEventListener('resize',resize);viewport.removeEventListener('scroll',resize);};
  },[newEditor,newSessionDialogOpen]);
  const citePreview = threadId && online && !running && !uploading && attachments.length < MAX_ATTACHMENTS
    ? (path:string) => { const ref=asReference(path); if(ref) cite([ref]); } : undefined;
  const [imageGallery, setImageGallery] = useState<{ scope: string; path: string; images: ImageViewerEntry[] } | null>(null);
  useEffect(() => {
    setImageGallery(current => current?.scope === imageScope ? current : null);
  }, [imageScope]);
  const readWorkbook = useCallback(async (path: string, signal: AbortSignal) => {
    const original = await readViewerFile(path, signal, 5 * 1024 * 1024).catch(error => {
      if (error instanceof Error && error.message === 'file_preview_too_large') throw Error('spreadsheet_too_large');
      throw error;
    });
    if (!original || signal.aborted) throw Error('download_cancelled');
    const { parseSpreadsheet } = await import('./spreadsheet-preview');
    return parseSpreadsheet(new Uint8Array(await original.arrayBuffer()));
  }, [readViewerFile]);

  const {
    connectorStatus,
    modelConfig,
    modelConfigLoading,
    refreshModelConfig,
    permissionConfig,
    permissionConfigLoading,
    saveModelConfig,
    saveDesktopSpeed,
    resetModelConfig,
    savePermissionMode,
    refreshPermissionConfig,
    openPermissionSettingsOnDesktop,
  } = useSessionConfiguration({ environmentId, online, threadId, request, desktopState,
    recoveryKey: `${connectionEpoch}:${resumeEpoch}` });
  const engineScope=JSON.stringify([account?.key || '',environmentId]);
  const quotaKey = quotaCacheKey(account?.key || '', environmentId);
  const engineBus=useMemo(()=>new EventTarget(),[]);
  useEffect(()=>{
    if (!newSessionDialogOpen) return;
    setFirstOptions(undefined);
    setFirstMode('');
    if (!online || !connectorStatus?.capabilities.mobileControls || !newSessionCwd.trim()) return;
    const abort=new AbortController();
    const timer=setTimeout(()=>{
      void request<{model:string;plan:boolean;persistent:boolean}>('session.first-options',
        {cwd:newSessionCwd.trim()},{signal:abort.signal}).then(options=>{
        if (!abort.signal.aborted) setFirstOptions(options);
      }).catch(()=>{ /* Keep the existing project defaults when capability discovery fails. */ });
    },350);
    return ()=>{clearTimeout(timer);abort.abort();};
  },[request,online,newSessionDialogOpen,newSessionCwd,connectorStatus?.capabilities.mobileControls,environmentId]);
  const offersDesktop = connectorStatus?.platform==='win32' && connectorStatus.legacyCodex!==false;
  const engines=useEngineChoices(connectorStatus?.enginesV1===1,request,engineScope,offersDesktop,online,resumeEpoch);
  const nativeEngineDevice = !!account && (['darwin','linux'].includes(connectorStatus?.platform || '') || connectorStatus?.legacyCodex===false);
  const canOpenSessionOnDesktop = Boolean(online && threadId && connectorStatus?.mode === 'desktop'
    && connectorStatus.desktopTools?.includes('navigate_to_codex_page'));

  const replayPendingRequests = useCallback(() => {
    if (!secureChannelRef.current?.isReady()) return 0;
    return requestManagerRef.current!.replay();
  }, []);

  const timelineAttachments = useMemo(() => {
    const attachments = new Map<string, ImageAttachment>();
    for (const item of timeline) {
      const attachment = resolveTimelineAttachment(item, threadId, knownAttachments, environmentId);
      if (attachment) attachments.set(attachment.path, attachment);
    }
    return [...attachments.values()];
  }, [environmentId, knownAttachments, threadId, timeline]);

  const suggestedDraft = useMemo(() => followUpDraft(timeline), [timeline]);
  const textDrafts = useRef(new Map<string, string>());
  const [openedSession, setOpenedSession] = useState<Session | null>(null);
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === threadId) || (openedSession?.id === threadId ? openedSession : null),
    [sessions, threadId, openedSession],
  );

  const { attachmentUrls, imageFailures, rememberImage, retryImage, observeImage } = useTimelineImages(
    `${environmentId}:${threadId}:${selectedRequestRef.current}`, timelineAttachments, online, connectionEpoch + resumeEpoch, request,
  );
  const openMessageImages = useCallback<OpenMessageImages>((images, path) => {
    const turn = timeline.find(item => item.attachment?.source === 'generated' && item.attachment.path === path)?.historyTurnId;
    const generated = turn ? timeline.flatMap(item => item.historyTurnId === turn && item.attachment?.source === 'generated'
      ? [{ ...item.attachment, preview: attachmentUrls[item.attachment.path] }] : []) : [];
    const group = [...new Map([...generated, ...images].map(image => [image.path, image])).values()];
    setImageGallery({
      scope: imageScope, path,
      images: group.map(image => ({
        key: image.path, name: image.name, preview: image.preview,
        readPreview: signal => readPreviewImage(image.path, signal),
        readOriginal: signal => readImageOriginal(image.path, signal),
      })),
    });
  }, [attachmentUrls, imageScope, readImageOriginal, readPreviewImage, timeline]);

  const refreshSessions = useCallback(async () => {
    const refresh = { environment: environmentIdRef.current, channel: secureChannelRef.current };
    if (sessionRefreshInFlightRef.current?.environment === refresh.environment
      && sessionRefreshInFlightRef.current?.channel === refresh.channel) return [];
    sessionRefreshInFlightRef.current = refresh;
    try {
      const data = await request<{ sessions: Session[]; desktopStatuses?: SessionStatusSnapshot | null }>('sessions.list', {});
      if (sessionRefreshInFlightRef.current !== refresh || environmentIdRef.current !== refresh.environment
        || secureChannelRef.current !== refresh.channel) return [];
      sessionStatusesRef.current.accept(data.desktopStatuses);
      const nextSessions = sessionStatusesRef.current.apply((data.sessions || []).filter(session => !deletedSessionsRef.current.get(refresh.environment)?.has(session.id)),
        runningRef.current ? ownedTurnThreadIdRef.current || '' : '');
      setSessions(nextSessions);
      setSessionIssue('');
      // The previous conversation can open before the list. Recover its failed
      // history and configuration once when Codex starts responding again.
      if (threadIdRef.current && failedSelection.current === threadIdRef.current) {
        setResumeEpoch(current => current + 1);
      }
      failedSelection.current = null;
      setSessionsInitialized(true);
      return nextSessions;
    } catch (error) {
      if (sessionRefreshInFlightRef.current === refresh && environmentIdRef.current === refresh.environment
          && secureChannelRef.current === refresh.channel && refresh.channel?.isReady()) {
        setSessionIssue(sessionReadError(error));
        // A fast failure can precede the effect that restores the saved thread.
        failedSelection.current = threadIdRef.current
          || loadEnvironmentValueFromStorage(LAST_THREAD_KEY, refresh.environment, accountStorage);
        if (window.__CODEX_ANYWHERE_CONFIG__?.owner) finishInitialBootstrap();
      }
      return [];
    } finally {
      if (sessionRefreshInFlightRef.current === refresh) sessionRefreshInFlightRef.current = null;
    }
  }, [request, accountStorage, updateSessionAttention, finishInitialBootstrap]);

  useEffect(() => {
    if (!sessionsInitialized) return;
    updateSessionAttention(current => reconcileSessionAttention(current, sessions, threadIdRef.current,
      runningRef.current ? ownedTurnThreadIdRef.current : null));
  }, [sessions, sessionsInitialized, updateSessionAttention]);

  const beginSecureChannel = useCallback((routeDeviceId = environmentIdRef.current) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    historyReads.cancel();
    secureChannelRef.current?.clear();
    sessionStatusesRef.current = new SessionStatusOverlay();
    const channel = new BrowserSecureChannel({
      identity: account?.identity || loadOrCreateBrowserDeviceIdentity(),
      routeDeviceId,
      send: (frame, options) => {
        if (socketRef.current !== socket || socket.readyState !== WebSocket.OPEN) return false;
        return sendWebSocketFrame(socket, frame, options);
      },
      onFrame: (frame) => messageHandlerRef.current(frame as BridgeMessage),
      onReady: () => {
        if (secureChannelRef.current !== channel || environmentIdRef.current !== routeDeviceId) return;
        connectorOnlineRef.current = true;
        setSessionIssue('');
        failedSelection.current = null;
        setConnectionEpoch((current) => current + 1);
        setOnline(true);
        setStatusText(environmentOnlineLabel(routeDeviceId, environmentLabelsRef.current));
        replayPendingRequests();
        if (threadIdRef.current && window.__CODEX_ANYWHERE_CONFIG__?.owner) {
          void request('session.subscribe', { threadId: threadIdRef.current, selectionEpoch: selectedRequestRef.current }).catch(() => undefined);
        }
        void refreshSessions();
      },
      onError: () => {
        if (secureChannelRef.current !== channel || environmentIdRef.current !== routeDeviceId) return;
        connectorOnlineRef.current = false;
        setOnline(false);
        setStatusText(t('安全通道中断，正在重连…', 'Secure channel interrupted. Reconnecting…'));
        if (socketRef.current === socket) socket.close(4410, 'secure channel failed');
      },
    });
    secureChannelRef.current = channel;
    return channel.start();
  }, [refreshSessions, replayPendingRequests, request, historyReads]);

  const handleBridgeMessage = useCallback((message: BridgeMessage) => {
    if(message.type==='event' && (message.event==='engine.policy.changed' || message.event==='engine.inventory.changed')){setResumeEpoch(n=>n+1);return;}
    if(message.type==='event' && message.event==='engine.event'){
      engineBus.dispatchEvent(new CustomEvent('update',{detail:message.payload}));return;
    }
    if (message.selectionEpoch !== undefined && message.selectionEpoch !== selectedRequestRef.current) return;
    if (message.event === 'thread.text-snapshot') {
      const payload = message.payload || {};
      const targetThread = String(payload.threadId || '');
      if (targetThread !== threadIdRef.current) return;
      executionVersionRef.current++;
      const fullText = String(payload.fullText || '');
      const sourceItemId = String(payload.sourceItemId || '');
      const kind = payload.phase === 'final_answer' ? 'assistant' : 'progress';
      setTimeline(items => {
        const index = items.findIndex(item => item.sourceItemId === sourceItemId);
        if (index >= 0) return items.map((item, i) => i === index ? { ...item, text: fullText } : item);
        let previous = -1;
        for (let i = items.length - 1; i >= 0; i--) {
          const item = items[i];
          if (item.historyTurnId === payload.turnId && item.kind === kind && Boolean(item.text) && fullText.startsWith(item.text)) { previous = i; break; }
        }
        if (previous >= 0) return items.map((item, i) => i === previous ? { ...item, sourceItemId, text: fullText } : item);
        return [...items, { id: makeId(), kind, text: fullText, sourceItemId, transient: true, historyTurnId: String(payload.turnId || '') }];
      });
      if (viewport.following) viewport.forceBottom = true;
      return;
    }
    if (message.type === 'auth.pairing') {
      setStatusText(t('当前设备等待批准', 'This device is waiting for approval'));
      return;
    }
    if (message.type === 'auth.ok') {
      approvedDeviceRef.current = true;
      if (!account) markBrowserDeviceApproved();
      pairingCredentialRef.current = null;
      setPairingCredential(null);
      if (pairingTimeoutRef.current) clearTimeout(pairingTimeoutRef.current);
      pairingTimeoutRef.current = null;
      authAttemptModeRef.current = 'device';
      setPairingInput('');
      setPairingError('');
      setPairingDialogOpen(false);
      try {
        sessionStorage.removeItem(PENDING_PAIRING_KEY);
      } catch { /* blocked store */ }
      socketAuthenticatedRef.current = true;
      setPresenceKnown(true);
      reconnectAttemptRef.current = 0;
      setAuthenticated(true);
      setConnecting(false);
      const devices = normalizeEnvironmentIds(message.devices);
      onlineEnvironmentIdsRef.current = devices;
      setOnlineEnvironmentIds(devices);
      const inventory = readEnvironmentInventory(message.environments);
      setHasEnvironmentInventory(Boolean(inventory));
      environmentLabelsRef.current = inventory?.labels || {};
      setEnvironmentLabels(environmentLabelsRef.current);
      setEnvironmentIds((current) => {
        const next = inventory?.ids ?? mergeKnownEnvironmentIds(current, devices, environmentIdRef.current);
        storeKnownEnvironmentIds(next);
        return next;
      });
      const routeDeviceId = environmentIdRef.current;
      const connected = devices.includes(routeDeviceId);
      if (connected) {
        connectorOnlineRef.current = false;
        setOnline(false);
        setStatusText(t('正在建立安全通道…', 'Establishing secure channel…'));
        beginSecureChannel(routeDeviceId);
      } else {
        secureChannelRef.current?.clear();
        secureChannelRef.current = null;
        connectorOnlineRef.current = false;
        setOnline(false);
        setStatusText(environmentOfflineLabel(routeDeviceId, environmentLabelsRef.current));
        finishInitialBootstrap();
      }
      return;
    }
    if (message.type === 'relay.response') {
      relayRequestsRef.current!.handle({ ...message, type: 'response' });
      return;
    }
    if (message.type === 'pong') return;
    if (requestManagerRef.current!.handle(message)) return;
    if (message.type === 'presence') {
      setPresenceKnown(true);
      const devices = normalizeEnvironmentIds(message.devices);
      onlineEnvironmentIdsRef.current = devices;
      setOnlineEnvironmentIds(devices);
      const inventory = readEnvironmentInventory(message.environments);
      setHasEnvironmentInventory(Boolean(inventory));
      environmentLabelsRef.current = inventory?.labels || {};
      setEnvironmentLabels(environmentLabelsRef.current);
      setEnvironmentIds((current) => {
        const next = inventory?.ids ?? mergeKnownEnvironmentIds(current, devices, environmentIdRef.current);
        storeKnownEnvironmentIds(next);
        return next;
      });
      const routeDeviceId = environmentIdRef.current;
      const connected = devices.includes(routeDeviceId);
      if (!connected) {
        historyReads.cancel();
        secureChannelRef.current?.clear();
        secureChannelRef.current = null;
        connectorOnlineRef.current = false;
        setOnline(false);
        setStatusText(environmentOfflineLabel(routeDeviceId, environmentLabelsRef.current));
        finishInitialBootstrap();
      } else {
        if (!secureChannelRef.current?.isReady()) {
          connectorOnlineRef.current = false;
          setOnline(false);
          setStatusText(t('正在建立安全通道…', 'Establishing secure channel…'));
          if (!secureChannelRef.current) beginSecureChannel(routeDeviceId);
        }
      }
      return;
    }
    if (message.type !== 'event') return;
    const payload = message.payload || {};
    if (message.event === 'sessions.status') {
      if (sessionStatusesRef.current.accept(payload as SessionStatusSnapshot)) {
        setSessions(current => sessionStatusesRef.current.apply(current,
          runningRef.current ? ownedTurnThreadIdRef.current || '' : ''));
      }
      return;
    }
    const eventThreadId = String(payload.threadId || '');
    if (message.event === 'desktop.state') {
      if (eventThreadId === threadIdRef.current) {
        executionVersionRef.current++;
        const state = payload as NativeDesktopState;
        setNativeState({ environmentId: environmentIdRef.current, value: state });
        if (!ownedTurnThreadIdRef.current) approvalPollRef.current?.push({ approvals: state.approvals || [],
          desktopState: { ...state, waitingOnApproval: Boolean(state.waitingOnApproval) }, externalApproval: desktopNotice(state) });
      }
      return;
    }
    if (
      message.event !== 'turn.started'
      && !isEventForSelectedThread(eventThreadId, threadIdRef.current, ownedTurnThreadIdRef.current)
    ) {
      const ended = message.event === 'turn.error' || message.event === 'turn.ended';
      if (eventThreadId) updateSessionAttention((current) => ({
        ...current, [eventThreadId]: ended ? 'unread' : 'running',
      }));
      if (ended) {
        void refreshSessions();
      }
      return;
    }
    if (message.event !== 'turn.started' && /^(turn\.|tool\.|approval\.)/.test(message.event || '')) {
      executionVersionRef.current++;
    }
    if (message.event === 'turn.started') {
      setHistoryEnded(false);
      const selectedThreadId = threadIdRef.current;
      const previousOwnedThreadId = ownedTurnThreadIdRef.current;
      const nextThreadId = String(payload.threadId || '');
      const adoptStartedThread = shouldAdoptStartedThread(
        nextThreadId, selectedThreadId, previousOwnedThreadId === NEW_TURN_KEY
          && Boolean(message.requestId) && message.requestId === pendingNewRequestRef.current,
      );
      if (nextThreadId && !adoptStartedThread) {
        updateSessionAttention((current) => ({ ...current, [nextThreadId]: 'running' }));
        return;
      }
      executionVersionRef.current++;
      activeTurnIdRef.current = String(payload.turnId || '');
      receiveRunSteps(activeTurnIdRef.current, []);
      runningRef.current = true;
      ownedTurnThreadIdRef.current = nextThreadId || selectedThreadId || NEW_TURN_KEY;
      turnProgressRef.current = {};
      updateExecution({
        running: true,
        ownedTurnThreadId: ownedTurnThreadIdRef.current,
        purpose: '',
        detail: '',
        progress: {},
        activity: 'starting',
        compactionStartedAt: null,
        startedAt: Date.now(),
        ...(nextThreadId ? { state: 'running' as const } : {}),
      });
      if (nextThreadId) {
        const deliveryEnvironment = environmentIdRef.current;
        const deliverySelection = selectedRequestRef.current;
        setMessageDelivery((current) => adoptDeliveryThread(current, deliveryEnvironment, deliverySelection, nextThreadId));
        setThreadId(nextThreadId);
        threadIdRef.current = nextThreadId;
        storeEnvironmentValue(LAST_THREAD_KEY, environmentIdRef.current, nextThreadId);
        setCreatingNewSession(false);
      }
    } else if (message.event === 'turn.compaction') {
      if (String(payload.turnId || '') !== activeTurnIdRef.current) return;
      const startedAt = epochMillis(payload.startedAt);
      updateExecution({ compactionStartedAt: startedAt });
      setTimeline(current => startedAt
        ? startTimelineCompaction(current, String(payload.turnId), startedAt)
        : finishTimelineCompaction(current, String(payload.turnId), Date.now()));
      if (viewport.following) viewport.forceBottom = true;
    } else if (message.event === 'turn.delta') {
      setLiveActivity('responding');
      appendStream(
        payload.phase === 'final_answer' ? 'assistant' : 'progress',
        String(payload.delta || ''),
        String(payload.itemId || ''),
      );
    } else if (message.event === 'turn.reasoning') {
      setLiveActivity('planning');
      const purpose = normalizeToolPurpose(payload.text);
      if (purpose) setToolPurpose(purpose);
    } else if (message.event === 'turn.progress') {
      const progress = normalizeTurnProgress(payload);
      turnProgressRef.current = { ...turnProgressRef.current, ...progress };
      setTurnProgress(turnProgressRef.current);
    } else if (message.event === 'tool.started') {
      setLiveActivity(liveEventActivity(payload));
      receiveRunSteps(String(payload.turnId || activeTurnIdRef.current), [payload.step]);
      const detail = normalizeToolPurpose(payload.detail);
      if (detail) setActivityDetail(detail);
    } else if (message.event === 'tool.completed') {
      setLiveActivity('checking');
      const detail = normalizeToolPurpose(payload.detail);
      const [step] = normalizeRunSteps([payload.step]);
      receiveRunSteps(String(payload.turnId || activeTurnIdRef.current), [step]);
      const failed = step?.status === 'failed' || /fail|error|declin|reject/i.test(String(payload.status || ''))
        || /\bexit\s+(?!0\b)-?\d+/i.test(detail);
      if (detail) setActivityDetail(failed ? `✕ ${detail}` : step?.status === 'stopped' ? detail : `✓ ${detail}`);
    } else if (message.event === 'turn.questions') {
      const questions = normalizeAsyncQuestions(payload.questions);
      if (!questions) return;
      streamItemRef.current = null;
      if (viewport.following) viewport.forceBottom = true;
      setTimeline((current) => current.some((item) => item.questions?.[0]?.id === questions[0].id)
        ? current : [...current, {
          id: `questions:${questions[0].id}`, kind: 'assistant', questions,
          text: questions.map((question) => question.title).join('\n\n'),
          historyTurnId: String(payload.turnId || activeTurnIdRef.current || ''),
          completedAt: Date.now(), transient: true,
        }]);
    } else if (message.event === 'turn.final') {
      setLiveActivity('responding');
      const text = String(payload.text || '');
      finishAssistant(text, turnProgressRef.current.files);
    } else if (message.event === 'approval.requested') {
      const nextApproval = {
        questions: payload.kind==='user-input' ? normalizeAsyncQuestions(payload.questions) : undefined,
        approvalId: String(payload.approvalId || ''),
        threadId: String(payload.threadId || threadIdRef.current || ''),
        kind: String(payload.kind || 'action'),
        summary: String(payload.summary || ''),
        actionable: true,
      };
      if (!nextApproval.threadId || nextApproval.threadId === threadIdRef.current) {
        setApproval(current => current && current.source !== 'desktop' && current.threadId === nextApproval.threadId
          ? current : nextApproval);
        runningRef.current = true;
        ownedTurnThreadIdRef.current = nextApproval.threadId || threadIdRef.current || NEW_TURN_KEY;
        updateExecution((current) => ({
          running: true,
          ownedTurnThreadId: ownedTurnThreadIdRef.current,
          state: 'waiting',
          activity: 'waiting',
          startedAt: current.startedAt || Date.now(),
        }));
        if (viewport.following) viewport.forceBottom = true;
      }
    } else if (message.event === 'approval.resolved' || message.event === 'approval.cleared') {
      setApproval(current => current?.approvalId === payload.approvalId ? null : current);
      if (approvalRef.current?.approvalId === payload.approvalId) updateExecution({state:'running',activity:'working'});
      approvalPollRef.current?.afterDecision();
      if (message.event === 'approval.cleared' || payload.kind === 'user-input' || typeof payload.approved !== 'boolean') return;
      addTimelineNotice({
        kind: 'approval',
        decision: payload.approved === true ? 'approved' : 'rejected',
        approvalKind: String(payload.kind || 'action'),
        summary: String(payload.summary || ''),
      });
    } else if (message.event === 'turn.error') {
      setTimeline(clearPendingCompactions);
      const error = String(payload.error || t('Codex 运行错误', 'Codex execution error'));
      addTimelineNotice({ kind: 'turnStatus', status: 'error', detail: error }, String(payload.turnId || ''));
      streamItemRef.current = null;
      activeTurnIdRef.current = '';
      setApproval(null);
      turnProgressRef.current = {};
      runningRef.current = false;
      ownedTurnThreadIdRef.current = null;
      resetExecution('failed');
    } else if (message.event === 'turn.ended') {
      setTimeline(clearPendingCompactions);
      if (payload.reason === 'cancelled') {
        addTimelineNotice({ kind: 'turnStatus', status: 'aborted', detail: 'cancelled' }, String(payload.turnId || ''));
      } else if (payload.reason === 'failed') {
        addTimelineNotice({ kind: 'turnStatus', status: 'failed', detail: String(payload.error || '') }, String(payload.turnId || ''));
      }
      streamItemRef.current = null;
      activeTurnIdRef.current = '';
      setApproval(null);
      turnProgressRef.current = {};
      runningRef.current = false;
      ownedTurnThreadIdRef.current = null;
      updateExecution((current) => ({
        running: false,
        ownedTurnThreadId: null,
        purpose: '',
        detail: '',
        activity: 'working',
        startedAt: null,
        compactionStartedAt: null,
        progress: {},
        state: payload.reason === 'failed' || current.state === 'failed' ? 'failed' : 'completed',
      }));
      void refreshSessions();
    }
  }, [
    addTimelineNotice, appendStream, beginSecureChannel, finishAssistant, finishInitialBootstrap,
    refreshSessions, resetExecution, updateExecution, updateSessionAttention,
  ]);

  useEffect(() => { messageHandlerRef.current = handleBridgeMessage; }, [handleBridgeMessage]);

  const rejectPendingRequests = useCallback((message: string) => {
    requestManagerRef.current!.rejectAll(message);
    relayRequestsRef.current!.rejectAll(message);
  }, []);

  const clearReconnectTimer = useCallback(() => {
    if (!reconnectTimerRef.current) return;
    clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
  }, []);

  const clearPendingPairing = useCallback(() => {
    pairingCredentialRef.current = null;
    setPairingCredential(null);
    if (pairingTimeoutRef.current) clearTimeout(pairingTimeoutRef.current);
    pairingTimeoutRef.current = null;
    try { sessionStorage.removeItem(PENDING_PAIRING_KEY); } catch { /* blocked store */ }
  }, []);

  const stopPairing = useCallback((error = '', keepDialogOpen = true) => {
    reconnectWantedRef.current = false;
    clearReconnectTimer();
    clearPendingPairing();
    const socket = socketRef.current;
    // Detach before closing: a late challenge/auth.ok/close from this attempt
    // must not affect cancellation or a newly entered pairing code.
    socketRef.current = null;
    socketAuthenticatedRef.current = false;
    socket?.close(1000, 'pairing stopped');
    secureChannelRef.current?.clear();
    secureChannelRef.current = null;
    connectorOnlineRef.current = false;
    setConnecting(false);
    setOnline(false);
    setAuthenticated(false);
    finishInitialBootstrap();
    rejectPendingRequests(t('配对已结束', 'Pairing ended'));
    setPairingError(error);
    setPairingDialogOpen(keepDialogOpen);
    setStatusText(error || t('已取消配对，可以重新输入', 'Pairing cancelled. You can enter another code.'));
    // Closing an unsubmitted link must not discard an existing device approval.
    if (!keepDialogOpen && hasApprovedBrowserDevice()) {
      approvedDeviceRef.current = true;
      reconnectWantedRef.current = true;
      scheduleReconnectRef.current(true);
    }
  }, [clearPendingPairing, clearReconnectTimer, finishInitialBootstrap, rejectPendingRequests]);

  const hasAuthenticationMaterial = useCallback(() => (
    approvedDeviceRef.current
    || Boolean(window.__CODEX_ANYWHERE_CONFIG__?.owner)
    || Boolean(pairingCredentialRef.current)
  ), []);

  const openSocket = useCallback((replaceExisting = false) => {
    if (!reconnectWantedRef.current || !hasAuthenticationMaterial()) return;
    setPresenceKnown(false);
    if (navigator.onLine === false) {
      setConnecting(false);
      setOnline(false);
      setStatusText(t('等待网络恢复', 'Waiting for network'));
      return;
    }
    const existing = socketRef.current;
    if (existing && !replaceExisting && (
      existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING
    )) return;
    probe.cancel();
    historyReads.cancel();
    if (existing) {
      socketRef.current = null;
      existing.close(1000, 'connection replaced');
    }
    // The detached socket's close callback cannot clean up a replacement.
    // Invalidate its channel and reads before exposing the new connection.
    secureChannelRef.current?.clear();
    secureChannelRef.current = null;
    connectorOnlineRef.current = false;
    setOnline(false);
    runningRef.current = false;
    ownedTurnThreadIdRef.current = null;
    updateExecution({ running: false, ownedTurnThreadId: null });
    clearReconnectTimer();
    setConnecting(true);
    setStatusText(reconnectAttemptRef.current ? t('正在重新连接…', 'Reconnecting…') : t('正在连接…', 'Connecting…'));
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${scheme}//${location.host}${window.__CODEX_ANYWHERE_CONFIG__?.owner ? '/ws/browser' : '/ws'}`);
    socket.binaryType = 'arraybuffer';
    socketRef.current = socket;
    lastServerActivityRef.current = Date.now();
    socketAuthenticatedRef.current = false;
    const stopLoginWatch = account && watchBrowserLogin(
      () => socketRef.current === socket && !socketAuthenticatedRef.current && reconnectWantedRef.current,
      () => scheduleReconnectRef.current(),
    );
    socket.addEventListener('message', async (incoming) => {
      if (socketRef.current !== socket) return;
      lastServerActivityRef.current = Date.now();
      try {
        if (incoming.data instanceof ArrayBuffer) {
          const {route,body} = unpack(new Uint8Array(incoming.data));
          secureChannelRef.current?.binary(route,body);
          return;
        }
        const message = JSON.parse(String(incoming.data)) as BridgeMessage;
        if (message.type === 'auth.ok') stopLoginWatch?.();
        if (message.type==='relay.network.read'){
          const channel=secureChannelRef.current;
          if(account && socketAuthenticatedRef.current && channel?.isReady() && /^[a-f0-9]{32}$/.test(message.challenge||''))
            sendWebSocketFrame(socket,{type:'relay.network.sample',challenge:message.challenge,...channel.sample()});
          return;
        }
        const recovery = probe.received(socket);
        if (recovery && socketAuthenticatedRef.current) setPresenceKnown(true);
        if (recovery && socketAuthenticatedRef.current && connectorOnlineRef.current && secureChannelRef.current?.isReady()) {
          setOnline(true);
          setStatusText(environmentOnlineLabel(environmentIdRef.current, environmentLabelsRef.current));
          if (recovery === 'resume') {
            setResumeEpoch(current => current + 1);
            void refreshSessions();
            void approvalPollRef.current?.refresh();
          }
        }
        if (message.type === 'auth.challenge') {
          const protocol = requireCurrentProtocol(message.protocol, Boolean(window.__CODEX_ANYWHERE_CONFIG__?.owner));
          const challenge = String(message.challenge || '');
          const pairing = pairingCredentialRef.current;
          if (pairing) {
            authAttemptModeRef.current = 'pairing';
            const identity = loadOrCreateBrowserDeviceIdentity();
            const proof = createBrowserPairingProof({
              verifier: browserPairingVerifier(pairing.secret),
              challenge,
              pairingId: pairing.id,
              deviceId: identity.id,
              publicKey: identity.publicKey,
            });
            const device = createBrowserDeviceProof({ challenge, role: 'client', authProof: proof });
            sendWebSocketFrame(socket, {
              type: 'auth.enroll', role: 'client', pairingId: pairing.id, proof, device, protocol,
            });
          } else if (approvedDeviceRef.current || window.__CODEX_ANYWHERE_CONFIG__?.owner) {
            authAttemptModeRef.current = 'device';
            const device = createBrowserDeviceProof({
              challenge, role: 'client', authProof: DEVICE_KEY_AUTH_CONTEXT,
            }, account?.identity);
            if(account && message.browserSession===1){
              const failure=await confirmBrowserSession(account.key, challenge, device);
              if(socketRef.current!==socket||socket.readyState!==WebSocket.OPEN)return;
              if(failure){socket.close(failure,'browser authorization unavailable');return;}
            }
            sendWebSocketFrame(socket, { type: 'auth.device', role: 'client', device, protocol,
              ...(account && { clientAccountVersion: 1, accountKey: account.key }) });
          } else {
            socket.close(4406, 'pairing required');
          }
          return;
        }
        if (secureChannelRef.current?.handle(message as Record<string, any>)) return;
        messageHandlerRef.current(message);
      } catch {
        if (!socketAuthenticatedRef.current) socket.close(4003, 'invalid authentication challenge');
      }
    });
    socket.addEventListener('close', (event) => {
      stopLoginWatch?.();
      if (socketRef.current !== socket) return;
      setPresenceKnown(false);
      if (!socketAuthenticatedRef.current && authAttemptModeRef.current === 'pairing') {
        stopPairing(pairingFailureMessage(event.code));
        return;
      }
      const replayPending = reconnectWantedRef.current
        && ![4003, 4401, 4403, 4406, 4407, 4429].includes(event.code);
      probe.cancel();
      historyReads.cancel();
      socketRef.current = null;
      socketAuthenticatedRef.current = false;
      onlineEnvironmentIdsRef.current = [];
      setOnlineEnvironmentIds([]);
      connectorOnlineRef.current = false;
      secureChannelRef.current?.clear();
      secureChannelRef.current = null;
      setConnecting(false);
      setOnline(false);
      executionVersionRef.current += 1;
      runningRef.current = false;
      ownedTurnThreadIdRef.current = null;
      updateExecution({ running: false, ownedTurnThreadId: null });
      if (!replayPending) rejectPendingRequests(t('连接已断开', 'Connection closed'));
      if (event.code === 4003) {
        reconnectWantedRef.current = false;
        finishInitialBootstrap();
        setAuthenticated(false);
        setStatusText(t('配对凭据无效或已过期', 'Pairing credential is invalid or expired'));
        return;
      }
      if (event.code === 4403) {
        setAuthenticated(false);
        finishInitialBootstrap();
        approvedDeviceRef.current = false;
        if (!window.__CODEX_ANYWHERE_CONFIG__?.owner) clearBrowserDeviceApproval();
        reconnectWantedRef.current = false;
        setStatusText(window.__CODEX_ANYWHERE_CONFIG__?.owner
          ? t('此浏览器的访问权限已被撤销，请检查 Fribench 设备授权。', 'Browser access was revoked. Check your Fribench device permissions.')
          : t('这台设备的授权已失效，请重新配对', 'This device is no longer approved. Pair it again.'));
        window.dispatchEvent(new Event('fribench:account-change'));
        return;
      }
      if (event.code === 4401) {
        setAuthenticated(false);
        finishInitialBootstrap();
        window.dispatchEvent(new Event('fribench:account-change'));
        if(account && Date.now()-loginRetryAt.current>60000){
          loginRetryAt.current=Date.now();
          setStatusText(t('正在重新确认登录状态…','Checking your session…'));
          scheduleReconnectRef.current();
          return;
        }
        reconnectWantedRef.current = false;
        setStatusText(t('未能确认登录状态。请用普通浏览窗口重新登录，并允许本站使用 Cookie。', 'Could not confirm your session. Allow cookies and sign in again outside private browsing.'));
        return;
      }
      if (event.code === 4407) {
        reconnectWantedRef.current = false;
        setAuthenticated(false);
        finishInitialBootstrap();
        setStatusText(window.__CODEX_ANYWHERE_CONFIG__?.owner
          ? t('浏览器身份已变化，请在普通窗口重新登录 Fribench。','Browser identity changed. Sign in to Fribench again in a regular window.')
          : t('设备身份验证失败', 'Device identity verification failed'));
        return;
      }
      if (event.code === 4406) {
        reconnectWantedRef.current = false;
        setAuthenticated(false);
        finishInitialBootstrap();
        setStatusText(t('连接协议已更新，请刷新页面', 'Connection protocol updated. Refresh the page.'));
        return;
      }
      if (event.code === 4429) {
        reconnectWantedRef.current = false;
        setAuthenticated(false);
        finishInitialBootstrap();
        setStatusText(t('登录尝试过多，请 15 分钟后重试', 'Too many login attempts. Try again in 15 minutes.'));
        return;
      }
      setStatusText(navigator.onLine === false
        ? t('等待网络恢复', 'Waiting for network')
        : t('连接中断，准备重连…', 'Connection lost. Reconnecting…'));
      scheduleReconnectRef.current();
    });
    socket.addEventListener('error', () => {
      if (socketRef.current === socket) setStatusText(t('连接失败', 'Connection failed'));
    });
  }, [
    clearReconnectTimer, finishInitialBootstrap, hasAuthenticationMaterial,
    rejectPendingRequests, stopPairing, updateExecution, probe, refreshSessions, historyReads,
  ]);

  const scheduleReconnect = useCallback((immediate = false) => {
    if (!reconnectWantedRef.current || !hasAuthenticationMaterial()) return;
    clearReconnectTimer();
    if (navigator.onLine === false) {
      setConnecting(false);
      setStatusText(t('等待网络恢复', 'Waiting for network'));
      return;
    }
    const attempt = reconnectAttemptRef.current;
    const delay = immediate
      ? 0
      : Math.min(RECONNECT_MAX_DELAY_MS, 1_000 * (2 ** attempt)) + Math.floor(Math.random() * 500);
    reconnectAttemptRef.current = immediate ? attempt : attempt + 1;
    setConnecting(true);
    const seconds = Math.max(1, Math.ceil(delay / 1_000));
    setStatusText(delay
      ? t(`将在 ${seconds} 秒后重连…`, `Reconnecting in ${seconds}s…`)
      : t('正在重新连接…', 'Reconnecting…'));
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      openSocket(true);
    }, delay);
  }, [clearReconnectTimer, hasAuthenticationMaterial, openSocket]);

  useEffect(() => { scheduleReconnectRef.current = scheduleReconnect; }, [scheduleReconnect]);

  const pairBrowser = useCallback((credential: BrowserPairingCredential) => {
    const serialized = encodeBrowserPairingCredential(credential);
    clearPendingPairing();
    pairingCredentialRef.current = credential;
    setPairingCredential(credential);
    setPairingInput(serialized);
    setPairingError('');
    approvedDeviceRef.current = false;
    clearBrowserDeviceApproval();
    authAttemptModeRef.current = 'pairing';
    reconnectWantedRef.current = true;
    reconnectAttemptRef.current = 0;
    setInitialBootstrapPending(false);
    setSessionsInitialized(false);
    setPairingDialogOpen(true);
    setStatusText(t('正在安全配对…', 'Pairing securely…'));
    pairingTimeoutRef.current = setTimeout(() => stopPairing(pairingFailureMessage(4001)), PAIRING_TIMEOUT_MS);
    try { openSocket(true); } catch { stopPairing(pairingFailureMessage(1006)); }
  }, [clearPendingPairing, openSocket, stopPairing]);

  useEffect(() => {
    const receivePairingLink = () => {
      let storage: Storage | undefined;
      try { storage = sessionStorage; } catch { /* blocked store */ }
      const input = takePairingInput(location, history, storage);
      if (input === null) return;
      stopPairing();
      approvedDeviceRef.current = false;
      setPairingInput(input);
      setStatusText(t('已读取配对链接，请确认配对', 'Pairing link loaded. Confirm to pair.'));
    };
    window.addEventListener('hashchange', receivePairingLink);
    return () => window.removeEventListener('hashchange', receivePairingLink);
  }, [stopPairing]);

  const pingSocket = useCallback((socket: WebSocket, check: boolean, wake = false) => {
    if (navigator.onLine === false) return;
    if (check && !probe.start(socket, wake, () => {
      if (socketRef.current === socket && document.visibilityState === 'visible') scheduleReconnectRef.current(true);
    })) return;
    try {
      if (!sendWebSocketFrame(socket, {type:'ping', at:Date.now()})) throw Error('closed');
    } catch { probe.cancel(); scheduleReconnectRef.current(true); }
  }, [probe]);

  useEffect(() => {
    reconnectWantedRef.current = hasAuthenticationMaterial();
    if (reconnectWantedRef.current) scheduleReconnect(true);

    const reconnectNow = () => {
      if (!reconnectWantedRef.current) return;
      const socket = socketRef.current;
      if (socket?.readyState === WebSocket.OPEN && socketAuthenticatedRef.current) {
        pingSocket(socket, true, true);
        return;
      }
      if (socket && [0,1].includes(socket.readyState) && Date.now()-lastServerActivityRef.current<10_000) return;
      reconnectAttemptRef.current = 0;
      scheduleReconnect(true);
    };
    const handleOnline = () => reconnectNow();
    const handleOffline = () => {
      probe.cancel();
      setPresenceKnown(false);
      clearReconnectTimer();
      setOnline(false);
      setConnecting(false);
      setStatusText(t('等待网络恢复', 'Waiting for network'));
    };
    let lastWake = 0;
    const handleVisibility = (event: Event) => {
      if (event.type === 'pageshow' && !(event as PageTransitionEvent).persisted) return;
      if (document.visibilityState === 'hidden') {
        probe.cancel();
        lastWake = 0;
      }
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastWake < 500) return;
        lastWake = Date.now();
        reconnectNow();
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pageshow', handleVisibility);
    return () => {
      reconnectWantedRef.current = false;
      probe.cancel();
      clearReconnectTimer();
      if (pairingTimeoutRef.current) clearTimeout(pairingTimeoutRef.current);
      pairingTimeoutRef.current = null;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pageshow', handleVisibility);
      const socket = socketRef.current;
      socketRef.current = null;
      secureChannelRef.current?.clear();
      secureChannelRef.current = null;
      socket?.close(1000, 'page closed');
      rejectPendingRequests(t('页面已关闭', 'Page closed'));
    };
  }, [clearReconnectTimer, hasAuthenticationMaterial, rejectPendingRequests, scheduleReconnect, pingSocket, probe]);

  useEffect(() => {
    const heartbeat = setInterval(() => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN || !socketAuthenticatedRef.current) return;
      if (document.visibilityState === 'hidden') return;
      pingSocket(socket, Date.now() - lastServerActivityRef.current > CLIENT_STALE_AFTER_MS);
    }, CLIENT_HEARTBEAT_MS);
    return () => clearInterval(heartbeat);
  }, [pingSocket]);

  useEffect(() => {
    if (!authenticated || !online) return;
    const refreshVisibleSessions = () => {
      if (document.visibilityState === 'visible') void refreshSessions();
    };
    const timer = setInterval(refreshVisibleSessions, SESSION_STATUS_REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [authenticated, online, refreshSessions]);

  const loadHistory = useCallback(async (targetThreadId: string, cursor: string | null, requestVersion: number, firstPage?: HistoryPage, recover = false) => {
    if (requestVersion !== selectedRequestRef.current || threadIdRef.current !== targetThreadId) return;
    const signal = historyReads.start(cursor);
    if (!cursor) {
      setHeadPending(true);
      setHeadError(false);
      signal.addEventListener('abort', () => setHeadPending(false), { once: true });
      if (!recover) pagedBack.current = false;
    }
    const readId = ++historyReadRef.current;
    const executionAtRead = executionVersionRef.current;
    if (!cursor && !recover && window.__CODEX_ANYWHERE_CONFIG__?.owner) void request('session.subscribe', { threadId: targetThreadId, selectionEpoch: requestVersion }, { signal }).catch(() => undefined);
    const requestChannel = secureChannelRef.current;
    if (!cursor) initialHistoryAttemptRef.current = `${requestVersion}:${connectionEpoch}:${resumeEpoch}`;
    if (!recover) setHistoryLoading(true);
    if (cursor) setOlderHistoryError(false);
    let publishedConversation = false;
    const openedAt=performance.now();
    let measured=false;
    const measureFirstDisplay=()=>{
      if(measured||recover||cursor)return;
      measured=true;
      requestAnimationFrame(()=>{
        if(!signal.aborted && requestVersion===selectedRequestRef.current && requestChannel===secureChannelRef.current)
          requestChannel?.meter.render(performance.now()-openedAt);
      });
    };
    try {
      const older = cursor
        ? await loadOlderHistory(request, targetThreadId, cursor, HISTORY_PAGE_SIZE, timelineRef.current, signal)
        : null;
      const { page, snapshot, items, historyFailed } = older ?? await loadHistoryPage(request, targetThreadId, null, HISTORY_PAGE_SIZE, ({ page: earlyPage, items }) => {
        if (signal.aborted || requestVersion !== selectedRequestRef.current || threadIdRef.current !== targetThreadId || requestChannel !== secureChannelRef.current) return;
        const turnIds = new Set(items.map(item => item.historyTurnId).filter((id): id is string => Boolean(id)));
        setTimeline(current => !current.length ? items : executionAtRead !== executionVersionRef.current
          ? prependHistoryPage(items, current) : mergeHistorySnapshot(current, items, turnIds, { partial: true }));
        rememberQuestionReplies(earlyPage.questionReplies,earlyPage.skippedQuestionIds);
        setInitialHistoryLoaded(true);
        if (!recover) setHistoryLoading(false);
        if (!pagedBack.current) setNextCursor(earlyPage.nextCursor || null);
        publishedConversation = true;
        measureFirstDisplay();
        finishInitialBootstrap();
      }, firstPage, signal, recover?undefined:liveItems=>{
        if(!liveItems.length || signal.aborted || requestVersion!==selectedRequestRef.current ||
          threadIdRef.current!==targetThreadId || requestChannel!==secureChannelRef.current)return;
        // Show the available tail while an expensive summary is still pending.
        // It must not advance pagination or mark the full history as loaded.
        setTimeline(current=>current.length?current:liveItems);
        measureFirstDisplay();
        setHistoryLoading(false);
      });
      if (signal.aborted || selectedRequestRef.current !== requestVersion || threadIdRef.current !== targetThreadId
        || secureChannelRef.current !== requestChannel) {
        return;
      }
      if (historyFailed) setHeadError(true);
      if (!cursor) lastHistorySync.current = Date.now();
      if (!cursor && executionAtRead !== executionVersionRef.current) {
        // The live read may have finished before a delayed/failed history read.
        // Fill missing history without replacing newer streamed content or state.
        if (!publishedConversation) setTimeline(current => prependHistoryPage(items, current));
        rememberQuestionReplies(page.questionReplies,page.skippedQuestionIds);
        rememberQuestionReplies(snapshot?.questionReplies,snapshot?.skippedQuestionIds);
        if (!publishedConversation && !recover) setNextCursor(page.nextCursor || null);
        setInitialHistoryLoaded(true);
        finishInitialBootstrap();
        return;
      }
      if (older) {
        pagedBack.current = true;
        if (messageListRef.current && !viewport.following) viewport.capture(messageListRef.current);
        setTimeline(older.mergeOlder);
      }
      else {
        const state = snapshot || page;
        setContextUsage(normalizeContextUsage(state.contextUsage) || normalizeContextUsage(page.contextUsage) || null);
        // The user can already have paged back while the initial live tail was in flight.
        // Keep those pages and their DOM anchors when the slower read completes.
        const combined = startTimelineCompaction(items, state.activityId || '', epochMillis(state.compactionStartedAt));
        if (publishedConversation || historyFailed) {
          const ids = new Set(combined.map(item=>item.historyTurnId).filter((id): id is string=>Boolean(id)));
          setTimeline(current => !current.length ? combined : mergeHistorySnapshot(current, combined, ids, {partial:true}));
        } else setTimeline(combined);
        followFingerprintRef.current = historyFingerprint(state.turns, state.turnProgress);
        latestActivityIdRef.current = state.activityId || '';
        receiveRunSteps(state.activityId || '', state.activitySteps || page.activitySteps);
        const latestStatus = state.turns[0]?.status;
        setHistoryEnded(latestStatus==='completed'||latestStatus==='failed');
        measureFirstDisplay();
        if (snapshot) liveHistoryHydratedThreadRef.current = targetThreadId;
        firstPollDelay.current = !snapshot ? 800 : latestStatus === 'inProgress' ? 1500 : 6000;
        const active = latestStatus === 'inProgress';
        const failed = latestStatus === 'failed';
        updateExecution({
          state: active ? 'running' : failed ? 'failed' : 'idle',
          compactionStartedAt: active ? epochMillis(state.compactionStartedAt) : null,
          purpose: active ? normalizeToolPurpose(state.toolPurpose) : '',
          detail: active ? normalizeToolPurpose(state.activityDetail) : '',
          activity: active
            ? safeActivityKind(state.activityKind || (state.toolPurpose ? 'planning' : 'working'))
            : 'working',
          startedAt: active
            ? epochMillis(state.activityStartedAt || state.turns[0]?.startedAt) || Date.now()
            : null,
          progress: active ? normalizeTurnProgress(state.turnProgress) : {},
        });
      }
      rememberQuestionReplies(page.questionReplies,page.skippedQuestionIds);
      rememberQuestionReplies(snapshot?.questionReplies,snapshot?.skippedQuestionIds);
      if (!publishedConversation && !recover) setNextCursor(page.nextCursor || null);
      if (cursor) setOlderHistoryError(false);
      setInitialHistoryLoaded(true);
    } catch {
      if (!signal.aborted && selectedRequestRef.current === requestVersion && requestChannel === secureChannelRef.current) {
        if (cursor) setOlderHistoryError(true);
        else setHeadError(true);
      }
    } finally {
      if (!cursor && selectedRequestRef.current === requestVersion && !signal.aborted) setHeadPending(false);
      if (selectedRequestRef.current === requestVersion && readId === historyReadRef.current) setHistoryLoading(false);
    }
  }, [connectionEpoch, resumeEpoch, receiveRunSteps, rememberQuestionReplies, request, updateExecution, historyReads]);

  useEffect(() => {
    // An initial read can time out while mobile timers are suspended. Re-enter
    // the selected conversation after recovery instead of leaving it stuck.
    const key = `${selectedRequestRef.current}:${connectionEpoch}:${resumeEpoch}`;
    if (!online || !threadId || historyLoading || headPending || initialHistoryAttemptRef.current === key) return;
    if (!initialHistoryLoaded || headError || (lastHistorySync.current && Date.now() - lastHistorySync.current > 15_000)) {
      void loadHistory(threadId, null, selectedRequestRef.current, undefined, initialHistoryLoaded);
    } else initialHistoryAttemptRef.current = key;
    // Retry on an actual recovery, not continuously after a permanent failure.
  }, [connectionEpoch, resumeEpoch, online, threadId, initialHistoryLoaded, headPending, headError, historyLoading, loadHistory]);

  useEffect(() => {
    if (!threadId) {
      followFingerprintRef.current = '';
      setFollowState('idle');
      return;
    }
    if (!initialHistoryLoaded || headPending || running || !online) return;
    let disposed = false;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = (delay: number) => {
      if (!disposed) timer = setTimeout(pollLatest, delay);
    };
    const pollLatest = async () => {
      if (disposed) return;
      if (document.visibilityState === 'hidden') {
        schedule(8_000);
        return;
      }
      try {
        const requestChannel = secureChannelRef.current;
        const executionAtRead = executionVersionRef.current;
        const page = await request<HistoryPage>('session.turns.list', {
          threadId,
          limit: 2,
          mode: 'live',
          questionIds: visibleQuestionIdsRef.current,
        }, { signal: controller.signal, timeoutMs: 12_000 });
        if (disposed || threadIdRef.current !== threadId || secureChannelRef.current !== requestChannel) return;
        if (executionVersionRef.current !== executionAtRead) { schedule(1500); return; }
        lastHistorySync.current = Date.now();
        rememberQuestionReplies(page.questionReplies,page.skippedQuestionIds);
        const nextContextUsage = normalizeContextUsage(page.contextUsage);
        if (nextContextUsage) setContextUsage(nextContextUsage);
        const fingerprint = historyFingerprint(page.turns, page.turnProgress);
        const previousFingerprint = followFingerprintRef.current;
        const changed = Boolean(previousFingerprint && previousFingerprint !== fingerprint);
        const latestStatus = page.turns[0]?.status;
        setHistoryEnded(latestStatus==='completed'||latestStatus==='failed');
        const inProgress = latestStatus === 'inProgress';
        const failed = latestStatus === 'failed';
        receiveRunSteps(page.activityId || '', page.activitySteps);
        updateExecution((current) => ({
          compactionStartedAt: inProgress ? epochMillis(page.compactionStartedAt) : null,
          purpose: inProgress ? normalizeToolPurpose(page.toolPurpose) || current.purpose : '',
          detail: inProgress ? normalizeToolPurpose(page.activityDetail) : '',
          activity: inProgress
            ? safeActivityKind(page.activityKind || (page.toolPurpose ? 'planning' : 'working'))
            : 'working',
          startedAt: inProgress
            ? epochMillis(page.activityStartedAt || page.turns[0]?.startedAt) || current.startedAt || Date.now()
            : null,
          progress: inProgress ? normalizeTurnProgress(page.turnProgress) : {},
        }));
        const historyChanged = previousFingerprint !== fingerprint;
        const latestItems = historyChanged || awaitingDesktopTurnRef.current
          ? attachLatestAssistantFileChanges(historyItems(page.turns, page.source), page.turnProgress) : [];
        const awaitingDesktopTurn = awaitingDesktopTurnRef.current;
        const awaitedMessageSeen = Boolean(awaitingDesktopTurn
          && latestItems.some((item) => item.kind === 'user' && item.text.trim() === awaitingDesktopTurn.text));
        const newActivitySeen = Boolean(awaitingDesktopTurn
          && awaitingDesktopTurn.previousActivityId
          && page.activityId
          && page.activityId !== awaitingDesktopTurn.previousActivityId);
        if (awaitingDesktopTurn && (awaitedMessageSeen || newActivitySeen)) {
          awaitingDesktopTurn.seen = true;
          if (page.activityId) awaitingDesktopTurn.activityId = page.activityId;
        }
        followFingerprintRef.current = fingerprint;
        latestActivityIdRef.current = page.activityId || latestActivityIdRef.current;
        // When the initial live request timed out, the first successful poll
        // still represents existing progress. Animate only subsequent updates.
        const hydrating = liveHistoryHydratedThreadRef.current !== threadId;
        liveHistoryHydratedThreadRef.current = threadId;
        setFollowState(hydrating ? 'checking' : inProgress || changed ? 'following' : 'synced');

        if (inProgress) setExecutionState('running');
        else if (failed) {
          awaitingDesktopTurnRef.current = null;
          setExecutionState('failed');
        } else if (
          awaitingDesktopTurn?.seen
          && latestStatus === 'completed'
          && (!awaitingDesktopTurn.activityId || !page.activityId || awaitingDesktopTurn.activityId === page.activityId)
        ) {
          awaitingDesktopTurnRef.current = null;
          setExecutionState('completed');
        } else if (!awaitingDesktopTurn && latestStatus === 'completed') {
          setExecutionState((current) => current === 'running' || current === 'waiting' ? 'completed' : current);
        }

        if (viewport.following && (historyChanged || page.compactionStartedAt)) viewport.forceBottom = true;
        const latestTurnIds = new Set(latestItems
          .map((item) => item.historyTurnId)
          .filter((turnId): turnId is string => Boolean(turnId)));
        setTimeline((current) => {
          const merged = historyChanged ? mergeHistorySnapshot(current, latestItems, latestTurnIds, { partial: true }) : current;
          return inProgress
            ? syncTimelineCompaction(merged, page.activityId || '', epochMillis(page.compactionStartedAt))
            : clearPendingCompactions(merged);
        });
        schedule(inProgress || changed ? 1_500 : 6_000);
      } catch {
        if (disposed) return;
        setFollowState('error');
        schedule(8_000);
      }
    };

    setFollowState('checking');
    // Reuse the live read already completed by the first page. A reconnect,
    // pending question or a later wake still needs an immediate follow-up.
    schedule(visibleQuestionIdsRef.current.length ? 100 : firstPollDelay.current);
    firstPollDelay.current = 100;
    return () => {
      disposed = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [connectionEpoch, resumeEpoch, initialHistoryLoaded, headPending, online, rememberQuestionReplies, request, running, threadId, updateExecution]);

  useEffect(() => {
    if (authenticated && online) preloadMessageBubble();
  }, [authenticated, online]);

  const selectSession = useCallback((session: Session | null, { closeDrawer = true, switchingPc = false, firstPage }: { closeDrawer?: boolean; switchingPc?: boolean; firstPage?: HistoryPage } = {}) => {
    const nextThreadId = session?.id || null;
    if (nextThreadId) {
      updateSessionAttention((current) => markSessionAttentionRead(current, nextThreadId));
    }
    if (!switchingPc && nextThreadId && nextThreadId === threadIdRef.current) {
      if (closeDrawer) setDrawerOpen(false);
      return;
    }
    const previousKey = draftKey(environmentIdRef.current, threadIdRef.current);
    if (!switchingPc) {
      if (prompt) textDrafts.current.set(previousKey, prompt); else textDrafts.current.delete(previousKey);
    }
    setPrompt(textDrafts.current.get(draftKey(environmentIdRef.current, nextThreadId)) || '');
    pauseUpload();
    cancelFileDownload();
    selectedRequestRef.current += 1;
    const requestVersion = selectedRequestRef.current;
    historyReads.cancel();
    lastHistorySync.current = 0;
    liveHistoryHydratedThreadRef.current = null;
    pagedBack.current = false;
    setHeadPending(false);
    setHeadError(false);
    setOpenedSession(session);
    setThreadId(nextThreadId);
    threadIdRef.current = nextThreadId;
    setCreatingNewSession(false);
    if (nextThreadId) storeEnvironmentValue(LAST_THREAD_KEY, environmentIdRef.current, nextThreadId);
    setTimeline([]);
    setResolvedQuestionAnswers({});
    setHistoryEnded(false);
    setContextUsage(null);
    viewport.reset();
    olderHistoryLoadingRef.current = null;
    setNextCursor(null);
    setOlderHistoryError(false);
    setOlderHistoryAutoLoadEnabled(false);
    setInitialHistoryLoaded(!nextThreadId);
    setHistoryLoading(false);
    firstPollDelay.current = 100;
    followFingerprintRef.current = '';
    latestActivityIdRef.current = '';
    runStepsId.current = '';
    setRunSteps([]);
    awaitingDesktopTurnRef.current = null;
    setFollowState(nextThreadId ? 'checking' : 'idle');
    pendingNewRequestRef.current = null;
    executionVersionRef.current += 1;
    runningRef.current = false;
    ownedTurnThreadIdRef.current = null;
    resetExecutionPresentation();
    setApproval(null);
    viewport.following = true;
    streamItemRef.current = null;
    activeTurnIdRef.current = '';
    if (closeDrawer) setDrawerOpen(false);
    if (nextThreadId) {
      preloadMessageBubble();
      void loadHistory(nextThreadId, null, requestVersion, firstPage);
    }
  }, [cancelFileDownload, loadHistory, prompt, resetExecutionPresentation, pauseUpload, updateSessionAttention, historyReads]);

  const selectEnvironment = useCallback((value: string) => {
    const nextEnvironmentId = normalizeEnvironmentId(value);
    if (!nextEnvironmentId || nextEnvironmentId === environmentIdRef.current) {
      return;
    }

    selectedRequestRef.current += 1;
    cancelFileDownload();
    rejectPendingRequests(t('已切换执行环境', 'Execution environment changed'));
    secureChannelRef.current?.clear();
    secureChannelRef.current = null;
    connectorOnlineRef.current = false;
    runningRef.current = false;
    ownedTurnThreadIdRef.current = null;
    setOnline(false);
    const previousKey = draftKey(environmentIdRef.current, threadIdRef.current);
    if (prompt) textDrafts.current.set(previousKey, prompt); else textDrafts.current.delete(previousKey);
    setEnvironmentId(nextEnvironmentId);
    environmentIdRef.current = nextEnvironmentId;
    storeSelectedEnvironmentId(nextEnvironmentId);
    setEnvironmentIds((current) => {
      const next = mergeKnownEnvironmentIds(current, onlineEnvironmentIdsRef.current, nextEnvironmentId);
      storeKnownEnvironmentIds(next);
      return next;
    });
    const nextAttention = loadSessionAttention(nextEnvironmentId, accountStorage);
    setSessionAttention(nextAttention);
    sessionAttentionRef.current = nextAttention;
    setSessions([]);
    setSessionIssue('');
    failedSelection.current = null;
    setSessionsInitialized(false);
    setSessionSearch('');
    setSearchOpen(false);
    closeNewSessionDialog();
    setRenameDialogOpen(false);
    setNewSessionCwd(() => {
      const stored = loadEnvironmentValue(NEW_SESSION_CWD_KEY, nextEnvironmentId) || '';
      return isTemporaryProjectPath(stored) ? '' : stored;
    });
    selectSession(null, { closeDrawer: false, switchingPc: true });
    resetExecution();

    const connectorAvailable = onlineEnvironmentIdsRef.current.includes(nextEnvironmentId);
    if (socketAuthenticatedRef.current && connectorAvailable) {
      setStatusText(t('正在建立安全通道…', 'Establishing secure channel…'));
      beginSecureChannel(nextEnvironmentId);
    } else {
      setStatusText(environmentOfflineLabel(nextEnvironmentId, environmentLabelsRef.current));
    }
  }, [beginSecureChannel, cancelFileDownload, closeNewSessionDialog, rejectPendingRequests, resetExecution, selectSession, prompt]);

  useEffect(() => {
    if (authenticated && hasEnvironmentInventory && environmentIds.length && !environmentIds.includes(environmentId)) {
      if (account && environmentIds.length > 1) return;
      selectEnvironment(environmentIds.find(id => onlineEnvironmentIds.includes(id)) || environmentIds[0]);
    }
  }, [authenticated, hasEnvironmentInventory, environmentIds, environmentId, onlineEnvironmentIds, selectEnvironment]);
  const renameEnvironment = useCallback(async (deviceId: string, label: string) => {
    await relayRequestsRef.current!.request('device.rename', { deviceId, label }, { timeoutMs: 15000 });
  }, []);

  const beginNewSession = useCallback(() => {
    setNewEditor(false);
    const savedMode = normalizePermissionMode(loadEnvironmentValue(SESSION_PERMISSION_MODE_KEY, environmentIdRef.current));
    setNewSessionPermissionMode(savedMode === 'full' && !connectorStatus?.capabilities.fullAccess ? 'ask' : savedMode);
    setNewSessionPrompt('');
    setNewAttachments([]);
    setNewSessionError('');
    setSearchOpen(false);
    setSessionSearch('');
    setDrawerOpen(false);
    setNewSessionDialogOpen(true);
  }, [connectorStatus?.capabilities.fullAccess, setNewAttachments]);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const archiveSession = useCallback(async () => {
    const target = archiveTarget;
    if (!target || environmentIdRef.current !== target.environment) throw new Error('session_archive_environment_changed');
    const result = await request<{ threadId: string; archived: boolean }>('session.archive', {
      threadId: target.id, confirm: true, cancelPendingApproval: target.cancelPendingApproval === true,
    });
    if (result.threadId !== target.id || result.archived !== true) throw new Error('session_delivery_mismatch');
    if (loadEnvironmentValue(LAST_THREAD_KEY, target.environment) === target.id) {
      storeEnvironmentValue(LAST_THREAD_KEY, target.environment, '');
    }
    if (environmentIdRef.current !== target.environment) return;
    setLastArchived(target); setRestoreError('');
    // Ignore a list read started before the archive completed; the next poll is authoritative.
    sessionRefreshInFlightRef.current = null;
    setSessions((current) => current.filter((session) => session.id !== target.id));
    updateSessionAttention((current) => { const next = { ...current }; delete next[target.id]; return next; });
    if (threadIdRef.current === target.id) {
      setPrompt(''); setAttachments([]); setRenameDialogOpen(false);
      selectSession(null);
    }
  }, [archiveTarget, request, selectSession, updateSessionAttention]);

  const restoreArchivedSession = useCallback(async () => {
    const target = lastArchived;
    if (!target || restoringSession || environmentIdRef.current !== target.environment) return;
    setRestoringSession(true); setRestoreError('');
    try {
      const result = await request<{ threadId: string; archived: boolean }>('session.restore', { threadId: target.id });
      if (result.threadId !== target.id || result.archived !== false) throw new Error('session_delivery_mismatch');
      if (environmentIdRef.current !== target.environment) return;
      setLastArchived(null);
      selectSession({ id: target.id, title: target.title });
      void refreshSessions();
    } catch (error) {
      if (environmentIdRef.current === target.environment) setRestoreError(friendlyError(error));
    } finally { setRestoringSession(false); }
  }, [lastArchived, restoringSession, request, selectSession, refreshSessions]);

  const renameSession = useCallback(async (name: string) => {
    const targetThreadId = threadIdRef.current;
    const requestVersion = selectedRequestRef.current;
    if (!targetThreadId) throw new Error('thread_id_required');
    const renamed = await request<{ threadId: string; title: string }>('session.rename', {
      threadId: targetThreadId,
      name,
    });
    if (!isCurrentSessionRequest(
      targetThreadId, threadIdRef.current, requestVersion, selectedRequestRef.current,
    )) return;
    setSessions((current) => current.map((session) => session.id === targetThreadId
      ? { ...session, title: renamed.title }
      : session));
  }, [request]);

  const beginDeleteSession = useCallback((session: Session) => {
    setDeleteTarget({ session, environmentId: environmentIdRef.current });
  }, []);

  const deleteSession = useCallback(async () => {
    const target = deleteTarget;
    if (!target || target.environmentId !== environmentIdRef.current) return;
    const id = target.session.id;
    const result = await request<{ threadId: string; deleted: boolean }>('session.delete', { threadId: id, confirm: true });
    if (result.threadId !== id || !result.deleted) throw new Error('session_delivery_mismatch');
    const deleted = deletedSessionsRef.current.get(target.environmentId) || new Set<string>();
    deleted.add(id);
    deletedSessionsRef.current.set(target.environmentId, deleted);
    if (loadEnvironmentValue(LAST_THREAD_KEY, target.environmentId) === id) {
      storeEnvironmentValue(LAST_THREAD_KEY, target.environmentId, '');
    }
    if (environmentIdRef.current !== target.environmentId) return;
    setSessions(current => current.filter(session => session.id !== id));
    updateSessionAttention(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    if (threadIdRef.current === id) {
      setPrompt('');
      setAttachments([]);
      setRenameDialogOpen(false);
      selectSession(null);
    }
    setDeleteTarget(current => current === target ? null : current);
  }, [deleteTarget, request, selectSession, updateSessionAttention]);

  useEffect(() => {
    if (!authenticated || !online || !connectionEpoch || creatingNewSession || threadId) return;
    const previousThreadId = loadEnvironmentValue(LAST_THREAD_KEY, environmentIdRef.current);
    if (!previousThreadId) return;
    selectSession({ id: previousThreadId, title: '' }, { closeDrawer: false });
  }, [authenticated, connectionEpoch, creatingNewSession, online, selectSession, threadId]);

  useEffect(() => {
    // The restore effect above can select synchronously before React commits
    // threadId. Do not overwrite that selection with the first list entry.
    if (!authenticated || creatingNewSession || threadId || threadIdRef.current || !sessions.length) return;
    const previousThreadId = loadEnvironmentValue(LAST_THREAD_KEY, environmentIdRef.current);
    const initialSession = sessions.find((session) => session.id === previousThreadId) || sessions[0];
    selectSession(initialSession, { closeDrawer: false });
  }, [authenticated, creatingNewSession, selectSession, sessions, threadId]);

  useEffect(() => {
    if (initialBootstrapPending && initialBootstrapReady(
      authenticated,
      sessionsInitialized,
      sessions.length,
      threadId,
      initialHistoryLoaded,
    )) finishInitialBootstrap();
  }, [
    authenticated, finishInitialBootstrap, initialBootstrapPending, initialHistoryLoaded,
    sessions.length, sessionsInitialized, threadId,
  ]);

  useEffect(() => {
    if (!initialBootstrapPending) return undefined;
    const timer = setTimeout(finishInitialBootstrap, INITIAL_BOOTSTRAP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [finishInitialBootstrap, initialBootstrapPending]);

  const loadOlder = useCallback(() => {
    if (!online || !threadId || !nextCursor || olderHistoryLoadingRef.current !== null) return;
    const version = selectedRequestRef.current;
    olderHistoryLoadingRef.current = version;
    if (messageListRef.current) viewport.pause(messageListRef.current);
    void loadHistory(threadId, nextCursor, version)
      .finally(() => { if (olderHistoryLoadingRef.current === version) olderHistoryLoadingRef.current = null; });
  }, [loadHistory, nextCursor, threadId, online, viewport]);

  const handleMessageScroll = useCallback(() => {
    const element = messageListRef.current;
    if (!element) return;
    if (!viewport.onScroll(element)) return;
    const browsingOlder = element.scrollHeight - element.scrollTop - element.clientHeight > 2;
    setOlderHistoryAutoLoadEnabled(browsingOlder);
    if (browsingOlder && !olderHistoryError && shouldLoadOlderHistory(
      element, nextCursor, initialHistoryLoaded, historyLoading,
    )) loadOlder();
  }, [historyLoading, initialHistoryLoaded, loadOlder, nextCursor, olderHistoryError, viewport]);
  const jumpToLatest = useCallback(() => {
    if (messageListRef.current) viewport.latest(messageListRef.current);
    setOlderHistoryAutoLoadEnabled(false);
  }, [viewport]);

  const submitNewSession = useCallback(() => {
    if (!online || uploading) return;
    if (newSessionPermissionMode === 'full' && !connectorStatus?.capabilities.fullAccess) {
      setNewSessionError(t('此执行节点未开放完全访问权限，请选择其他权限。', 'Full access is disabled on this connector. Choose another permission mode.'));
      return;
    }
    const projectCwd = newSessionCwd.trim();
    const text = newSessionPrompt.trim();
    if (!projectCwd) {
      setNewSessionError(t('请选择或填写项目目录。', 'Choose or enter a project directory.'));
      return;
    }
    if (!text && !newAttachments.length) {
      setNewSessionError(t('请输入第一条消息或添加附件。', 'Enter the first message or add an attachment.'));
      return;
    }
    storeEnvironmentValue(SESSION_PERMISSION_MODE_KEY, environmentIdRef.current, newSessionPermissionMode);
    selectSession(null);
    setCreatingNewSession(true);
    setPrompt(text);
    setAttachmentsFor(draftKey(environmentIdRef.current, null), newAttachments);
    setNewSessionPrompt('');
    setNewSessionError('');
    closeNewSessionDialog();
    newSessionAutoSendRef.current = true;
  }, [closeNewSessionDialog, newSessionCwd, newAttachments, newSessionPrompt, newSessionPermissionMode, online, uploading, connectorStatus?.capabilities.fullAccess, selectSession, setAttachmentsFor]);

  const sendTurn = useCallback(async (questionReplies?: QuestionReply[]) => {
    if (!connectorOnlineRef.current || !secureChannelRef.current?.isReady() || navigator.onLine === false) return;
    // A question response is independent of the message/attachment draft.
    if (questionReplies && (!threadId || threadId !== threadIdRef.current)) return;
    const text = questionReplies ? buildQuestionReply(questionReplies) : prompt.trim();
    const batch = questionReplies ? [] : attachments;
    const targetThreadId = threadIdRef.current;
    const sendKey = JSON.stringify([environmentIdRef.current, targetThreadId || NEW_TURN_KEY]);
    const steering = canSteerOwnedTurn(
      running, executionState, ownedTurnThreadId, targetThreadId,
    );
    const directDesktopDelivery = canSendToActiveDesktopTurn(
      running, executionState, ownedTurnThreadId, targetThreadId,
    );
    if (
      (!text && !batch.length)
      || uploading
      || sendingRef.current.has(sendKey)
      || (running && !steering)
      || (steering && batch.length > 0)
    ) return;
    const isExistingSession = Boolean(targetThreadId);
    const selectedPermissionMode = isExistingSession
      ? permissionConfig?.mode
      : normalizePermissionMode(loadEnvironmentValue(SESSION_PERMISSION_MODE_KEY, environmentIdRef.current));
    const selectionVersion = selectedRequestRef.current;
    const projectCwd = newSessionCwd.trim();
    if (!isExistingSession && !projectCwd) {
      addTimeline('error', t('请先填写新会话的项目目录。', 'Enter a project directory for the new session.'));
      return;
    }
    if (!isExistingSession) {
      storeEnvironmentValue(NEW_SESSION_CWD_KEY, environmentIdRef.current, projectCwd);
    }
    sendingRef.current.add(sendKey);
    executionVersionRef.current += 1;
    const delivery: MessageDelivery = {
      id: makeId(), environmentId: environmentIdRef.current, selectionVersion, threadId: targetThreadId, status: 'sending',
    };
    setMessageDelivery(delivery);
    let turnText = text;
    let visibleText = questionReplies ? questionReplyText(questionReplies) : text;
    let timelineAttachment: ImageAttachment | undefined;
    let nativeImage: { path: string } | undefined;
    let optimisticItemId = '';
    let composerCleared = false;
    let uploadIndex = 0;
    const current = () => isCurrentSessionRequest(
      targetThreadId, threadIdRef.current, selectionVersion, selectedRequestRef.current,
    );
    const upload = batch.length ? new AbortController() : null;
    const endUpload = () => {
      if (!upload || uploadAbortRef.current !== upload) return;
      uploadAbortRef.current = null;
      setUploading(false);
      setUploadProgress(null);
    };
    if (upload) {
      uploadAbortRef.current = upload;
      setUploading(true);
      setAttachmentError('');
    }
    try {
      if (upload) {
        const sent = await uploadAttachments(batch, uploadedAttachments, request, state => {
          uploadIndex = state.index;
          setUploadProgress(state);
        }, current, uploadCheckpoints, {
          signal: upload.signal,
          ready: () => connectorOnlineRef.current && Boolean(secureChannelRef.current?.isReady()),
        });
        if (!current() || upload.signal.aborted) return;
        const message = buildAttachmentMessage(text, sent, Boolean(isExistingSession && !steering
          && connectorStatus?.capabilities.desktopNativeImages));
        turnText = message.turnText;
        visibleText = message.visibleText;
        nativeImage = message.image;
        if (message.thumbnail) {
          const { item, preview } = message.thumbnail;
          timelineAttachment = { path: item.path, name: item.name };
          if (targetThreadId) rememberAttachment(targetThreadId, visibleText, timelineAttachment);
          if (preview) rememberImage(item.path, preview);
        }
      }
      endUpload();
      if (!questionReplies) {
        setExpanded(false);
        setPrompt('');
        setAttachments([]);
        composerCleared = true;
      }
      optimisticItemId = addTimeline('user', visibleText, true, true, timelineAttachment);
      if (questionReplies) setTimeline((current) => current.map((item) => item.id === optimisticItemId
        ? { ...item, questionReplies } : item));
      streamItemRef.current = null;
      if (!steering) activeTurnIdRef.current = '';
      if (!steering) {
        // Desktop delivery must never temporarily claim app-server ownership:
        // stop is enabled only after native state identifies the actual turn.
        const owned = ownsPendingSubmission(isExistingSession, connectorStatus?.mode);
        runningRef.current = owned;
        ownedTurnThreadIdRef.current = owned ? targetThreadId || NEW_TURN_KEY : null;
        updateExecution({
          running: owned,
          ownedTurnThreadId: ownedTurnThreadIdRef.current,
          state: 'running',
          activity: 'starting',
          startedAt: Date.now(),
          progress: {},
        });
      }
      const action = steering ? 'turn.steer' : 'turn.start';
      const data = await request<TurnStartResult>(action, {
        text: turnText,
        ...(nativeImage ? { image: nativeImage } : {}),
        threadId: targetThreadId,
        ...(steering && activeTurnIdRef.current ? { expectedTurnId: activeTurnIdRef.current } : {}),
        ...(steering ? {} : {
          cwd: isExistingSession ? '' : projectCwd,
          webQuestions: true,
          ...(!isExistingSession && firstMode && firstOptions ? {firstMode,firstModel:firstOptions.model} : {}),
          ...(selectedPermissionMode && selectedPermissionMode !== 'custom' ? { permissionMode: selectedPermissionMode } : {}),
          ...(directDesktopDelivery ? { preferDesktop: true } : {}),
        }),
      }, { onRequestId: requestId => {
        if (!isExistingSession) pendingNewRequestRef.current = requestId;
      } });
      const sentAt = Date.now();
      if (environmentIdRef.current !== delivery.environmentId) return;
      if (optimisticItemId) {
        setTimeline((current) => acknowledgeOptimisticUser(current, optimisticItemId, sentAt));
      }
      const receipt = confirmedDelivery(delivery, data.threadId);
      const selectionStillCurrent = isCurrentSessionRequest(
        targetThreadId, threadIdRef.current, selectionVersion, selectedRequestRef.current,
      ) || Boolean(visibleDelivery(receipt, environmentIdRef.current, threadIdRef.current, selectedRequestRef.current));
      if (selectionStillCurrent) setMessageDelivery(receipt);
      if (selectionStillCurrent && questionReplies) rememberQuestionReplies(questionReplies);
      if (data.threadId) {
        if (!isExistingSession) {
          const createdSession = {
            id: data.threadId,
            title: visibleText.split(/\r?\n/, 1)[0]?.slice(0, 80) || t('新会话', 'New session'),
            cwd: projectCwd,
            ...(connectorStatus?.mode === 'desktop' ? { project: { status: 'unavailable' as const } } : {}),
            updatedAt: Date.now(),
            status: 'inProgress',
          } satisfies Session;
          setSessions((current) => [
            createdSession,
            ...current.filter((session) => session.id !== data.threadId),
          ]);
          if (selectionStillCurrent) {
            ownedTurnThreadIdRef.current = data.delivery === 'desktop' ? null : data.threadId;
            updateExecution({ ownedTurnThreadId: ownedTurnThreadIdRef.current });
            setThreadId(data.threadId);
            threadIdRef.current = data.threadId;
            storeEnvironmentValue(LAST_THREAD_KEY, environmentIdRef.current, data.threadId);
            setCreatingNewSession(false);
          } else {
            updateSessionAttention((current) => ({ ...current, [data.threadId]: 'running' }));
          }
        } else if (selectionStillCurrent) {
          ownedTurnThreadIdRef.current = data.delivery === 'desktop' ? null : data.threadId;
          updateExecution({ ownedTurnThreadId: ownedTurnThreadIdRef.current });
        }
        if (timelineAttachment) rememberAttachment(data.threadId, visibleText, timelineAttachment);
      }
      if (data.delivery === 'desktop') {
        if (!selectionStillCurrent) {
          if (targetThreadId) {
            updateSessionAttention((current) => ({ ...current, [targetThreadId]: 'running' }));
          }
          void refreshSessions();
          return;
        }
        runningRef.current = false;
        ownedTurnThreadIdRef.current = null;
        updateExecution({ running: false, ownedTurnThreadId: null });
        awaitingDesktopTurnRef.current = {
          text: visibleText,
          previousActivityId: latestActivityIdRef.current,
          activityId: '',
          seen: false,
        };
        setExecutionState('running');
        setFollowState('following');
      }
      return true;
    } catch (error) {
      if (upload && !composerCleared) {
        setMessageDelivery(value => value?.id === delivery.id ? null : value);
        if (current()) setAttachmentError(batch[uploadIndex].file.name + ' · ' + (upload.signal.aborted
          ? t('已暂停，点发送继续上传。', 'Paused. Send again to resume uploading.')
          : friendlyError(error)));
        return;
      }
      setMessageDelivery((current) => current?.id === delivery.id ? { ...current, status: 'unconfirmed' } : current);
      const selectionStillCurrent = isCurrentSessionRequest(
        targetThreadId, threadIdRef.current, selectionVersion, selectedRequestRef.current,
      );
      if (!selectionStillCurrent) {
        void refreshSessions();
        return;
      }
      if (!steering) {
        runningRef.current = false;
        ownedTurnThreadIdRef.current = null;
        resetExecution();
      }
      if (optimisticItemId) {
        setTimeline((current) => current.filter((item) => item.id !== optimisticItemId));
      }
      if (composerCleared) {
        setPrompt((current) => current.trim() ? current : text);
        if (batch.length) setAttachments(items => items.length ? items : batch);
      }
      if (error instanceof Error && error.message === 'turn_cancelled') {
        return;
      }
      if (error instanceof Error && ['desktop_delivery_unknown', 'desktop_delivery_timeout'].includes(error.message) && targetThreadId) {
        // Reconcile from persisted history; never automatically resend an uncertain delivery.
        await loadHistory(targetThreadId, null, selectionVersion);
        void refreshSessions();
        if (!isCurrentSessionRequest(targetThreadId, threadIdRef.current, selectionVersion, selectedRequestRef.current)) return;
      }
      reportTimelineError(error);
    } finally {
      sendingRef.current.delete(sendKey);
      endUpload();
    }
  }, [
    addTimeline, connectorStatus, executionState, modelConfig, newSessionCwd, ownedTurnThreadId, attachments, uploadedAttachments, setAttachments, setAttachmentError,
    permissionConfig, prompt, threadId, firstMode, firstOptions,
    loadHistory, refreshSessions, rememberAttachment, rememberImage, rememberQuestionReplies, reportTimelineError, request, resetExecution, running,
    updateExecution, updateSessionAttention, uploading, uploadCheckpoints,
  ]);

  const openMessageEditor = useCallback((item: TimelineItem) => {
    const id = threadIdRef.current;
    if (id && item.historyTurnId) setEditTarget({ item, threadId: id, environment: environmentIdRef.current,
      selection: selectedRequestRef.current });
  }, []);
  const closeMessageEditor = useCallback(() => setEditTarget(null), []);
  const prepareMessageEdit = useCallback(async () => {
    if (!editTarget) throw new Error('message_edit_unavailable');
    return request<MessageEditPlan>('turn.edit.prepare', { threadId: editTarget.threadId, turnId: editTarget.item.historyTurnId });
  }, [editTarget, request]);
  const submitMessageEdit = useCallback(async (plan: MessageEditPlan, text: string) => {
    const target = editTarget;
    const current = () => Boolean(target && environmentIdRef.current === target.environment
      && threadIdRef.current === target.threadId && selectedRequestRef.current === target.selection);
    if (!target || !current()) throw new Error('message_edit_changed');
    const key = JSON.stringify([target.environment, target.threadId]);
    if (sendingRef.current.has(key)) throw new Error('message_edit_busy');
    sendingRef.current.add(key);
    setEditingMessage(true);
    executionVersionRef.current += 1;
    try {
      await request('turn.edit', { threadId: target.threadId, turnId: plan.turnId, token: plan.token, text, confirm: true });
      if (current()) setEditTarget(null);
    } finally {
      sendingRef.current.delete(key);
      if (current()) {
        streamItemRef.current = null;
        setTimeline([]);
        await loadHistory(target.threadId, null, target.selection);
        void refreshSessions();
      }
      setEditingMessage(false);
    }
  }, [editTarget, request, loadHistory, refreshSessions]);

  const answerQuestions = useCallback(async (replies: QuestionReply[]) => (
    Boolean(await sendTurn(replies))
  ), [sendTurn]);

  useEffect(() => {
    if (!creatingNewSession || !newSessionAutoSendRef.current || running || uploading) return;
    newSessionAutoSendRef.current = false;
    void sendTurn();
  }, [creatingNewSession, attachments, prompt, running, sendTurn, uploading]);

  const stopTurn = useCallback(async () => {
    executionVersionRef.current += 1;
    const selectionVersion = selectedRequestRef.current;
    const targetThreadId = ownedTurnThreadIdRef.current || threadIdRef.current;
    setStopping(true);
    try {
      const native = !ownedTurnThreadIdRef.current && desktopState?.threadId === targetThreadId ? desktopState : null;
      if (!ownedTurnThreadIdRef.current && !native?.canStop) throw new Error('desktop_turn_changed');
      const result = await request<{ stopped: boolean }>('turn.stop', targetThreadId ? { threadId: targetThreadId,
        ...(native ? { source: 'desktop', expectedTurnId: native.turnId }
          : activeTurnIdRef.current ? { expectedTurnId: activeTurnIdRef.current } : {}) } : {});
      if (!result.stopped) throw new Error('desktop_turn_changed');
    } catch (error) {
      if (selectionVersion === selectedRequestRef.current) reportTimelineError(error);
      setStopping(false);
      return;
    }
    setStopping(false);
    executionVersionRef.current += 1;
    if (selectionVersion !== selectedRequestRef.current) return;
    runningRef.current = false;
    ownedTurnThreadIdRef.current = null;
    awaitingDesktopTurnRef.current = null;
    setApproval(null);
    setRunDetailsOpen(false);
    resetExecution();
  }, [desktopState, reportTimelineError, request, resetExecution]);

  useEffect(() => {
    setNativeState(null);
  }, [online, environmentId, threadId]);

  useEffect(() => {
    if (!desktopState || ownedTurnThreadIdRef.current) return;
    if (desktopState.status === 'unknown') {
      setApproval(current => current?.source === 'desktop' ? { ...current, actionable: false } : current);
      return;
    }
    const pending = desktopState.approvals?.[0] || desktopNotice(desktopState);
    if (pending) setApproval(pending);
    else if (approvalRef.current?.source === 'desktop') setApproval(null);
    const state = desktopState.waitingOnApproval ? 'waiting' : desktopState.status === 'active' ? 'running'
      : desktopState.status === 'idle' ? 'completed' : null;
    if (state) updateExecution({ running: false, ownedTurnThreadId: null, state });
  }, [desktopState, updateExecution]);

  const answerApproval = useCallback(async (approved: boolean) => {
    if (!approval?.approvalId || approval.actionable === false || approval.threadId !== threadIdRef.current
        || approvalRef.current?.approvalId !== approval.approvalId || approvalSubmission.current === approval.approvalId) return;
    const current = approval;
    const selectionVersion = selectedRequestRef.current;
    approvalSubmission.current = current.approvalId;
    setAnsweringApproval(current.approvalId);
    setApprovalStatusError('');
    try {
      const receipt = await request<{ approvalId: string; approved: boolean; resolved?: boolean }>('approval.respond', {
        approvalId: current.approvalId,
        threadId: current.threadId,
        approved,
      });
      if (receipt?.approvalId !== current.approvalId || receipt.approved !== approved
        || (current.source === 'desktop' && receipt.resolved !== true)) throw new Error('desktop_approval_unconfirmed');
      if (selectionVersion === selectedRequestRef.current) {
        setApproval(item => item?.approvalId === current.approvalId ? null : item);
      }
    } catch (error) {
      if (selectionVersion === selectedRequestRef.current) {
        setApprovalStatusError(friendlyError(error));
      }
    } finally {
      if (approvalSubmission.current === current.approvalId) {
        approvalSubmission.current = '';
        setAnsweringApproval('');
      }
      if (selectionVersion === selectedRequestRef.current) approvalPollRef.current?.afterDecision();
    }
  }, [approval, request]);

  useEffect(() => {
    setApprovalStatusError('');
    if (!authenticated || !online || !threadId) {
      setApproval(null);
      return;
    }
    const targetEnvironment = environmentIdRef.current;
    const isCurrent = () => threadIdRef.current === threadId && environmentIdRef.current === targetEnvironment;
    const abort = new AbortController();
    let snapshotVersion = executionVersionRef.current;
    const poller = createApprovalPoller({
      visible: () => document.visibilityState === 'visible',
      read: () => {
        snapshotVersion = executionVersionRef.current;
        return request<PendingApprovals>('approval.pending', { threadId }, { signal: abort.signal, timeoutMs: 12_000 });
      },
      onError: () => { if (isCurrent()) setApprovalStatusError(t('状态查询失败，正在自动重试。', 'Status check failed; retrying automatically.')); },
      apply: (result, source) => {
        if (!isCurrent() || (source === 'poll' && snapshotVersion !== executionVersionRef.current)
          || sendingRef.current.has(JSON.stringify([environmentIdRef.current, threadId]))) return;
        if (result.desktopStatusUnavailable || result.desktopState?.status === 'unknown') {
          setNativeState(null);
          setApproval(current => current?.source === 'desktop' ? { ...current, actionable: false } : current);
          setApprovalStatusError(t('暂时无法确认电脑端状态，正在重试。', 'Desktop status is temporarily unavailable; retrying.'));
          return;
        }
        setApprovalStatusError('');
        if (result.desktopState?.threadId) setNativeState({ environmentId: targetEnvironment, value: result.desktopState as NativeDesktopState });
        const previous = approvalRef.current;
        const pending = result.approvals?.find(item => item.approvalId === previous?.approvalId)
          || result.approvals?.[0] || result.externalApproval || null;
        if (pending) {
          setApproval(pending);
          const webOwned = pending.actionable !== false && pending.source !== 'desktop';
          runningRef.current = webOwned;
          ownedTurnThreadIdRef.current = webOwned ? (pending.threadId || threadId) : null;
          if (webOwned && result.activeTurn?.threadId === threadId) activeTurnIdRef.current = result.activeTurn.turnId || '';
          updateExecution((current) => ({
            running: webOwned,
            ownedTurnThreadId: ownedTurnThreadIdRef.current,
            state: 'waiting', activity: 'waiting', startedAt: current.startedAt || Date.now(),
          }));
          if (!previous && viewport.following) viewport.forceBottom = true;
        } else if (result.activeTurn !== undefined && (result.activeTurn !== null || ownedTurnThreadIdRef.current === threadId)) {
          setApproval(null);
          const restored = restoreOwnedTurn(result.activeTurn, threadId,
            ownedTurnThreadIdRef.current, snapshotVersion, executionVersionRef.current);
          if (restored) {
            runningRef.current = restored.running!;
            ownedTurnThreadIdRef.current = restored.ownedTurnThreadId!;
            activeTurnIdRef.current = result.activeTurn?.turnId || '';
            updateExecution(restored);
          }
        } else if (previous?.actionable === false || previous?.source === 'desktop') {
          const state = resolvedDesktopExecution(result);
          if (!state) return;
          setApproval(null);
          runningRef.current = false;
          ownedTurnThreadIdRef.current = null;
          updateExecution({ running: false, ownedTurnThreadId: null,
            state, activity: 'working' });
        }
      },
    });
    approvalPollRef.current = poller;
    void poller.refresh();
    return () => {
      poller.stop();
      abort.abort();
      if (approvalPollRef.current === poller) approvalPollRef.current = null;
    };
  }, [authenticated, connectionEpoch, environmentId, online, request, threadId, updateExecution]);

  const refreshApprovalStatus = useCallback(async () => {
    setRefreshingApproval(true);
    try { await approvalPollRef.current?.refresh(); }
    finally { setRefreshingApproval(false); }
  }, []);

  const existingProjects = useMemo(() => {
    const seen = new Set<string>();
    const projects: string[] = [];
    for (const session of sessions) {
      const cwd = String(session.cwd || '').trim();
      const key = cwd.toLocaleLowerCase();
      if (!cwd || session.canStartNewSession === false || isTemporaryProjectPath(cwd) || seen.has(key)) continue;
      seen.add(key);
      projects.push(cwd);
    }
    return projects;
  }, [sessions]);
  const selectedExistingProject = existingProjects.find((project) => (
    project.toLocaleLowerCase() === newSessionCwd.trim().toLocaleLowerCase()
  )) || '';
  const steeringAvailable = canSteerOwnedTurn(
    running, executionState, ownedTurnThreadId, threadId,
  );
  const directDesktopDeliveryAvailable = canSendToActiveDesktopTurn(
    running, executionState, ownedTurnThreadId, threadId,
  );
  const stopAvailable = canStopOwnedTurn(
    running, ownedTurnThreadId, threadId || (creatingNewSession ? NEW_TURN_KEY : null),
  ) || Boolean(desktopState?.canStop);
  const executionActive = executionState === 'running' || executionState === 'waiting';
  useWebUpdate(!!account, connectionEpoch, () => {
    if (prompt || newSessionPrompt || hasAttachments() || hasNewAttachments() || fileDownload || uploading ||
        sendingRef.current.size || messageDelivery?.status === 'sending' || creatingNewSession || editTarget ||
        editingMessage || picker || imageGallery || approval || answeringApproval || newSessionDialogOpen ||
        renameDialogOpen || archiveTarget || executionActive || drawerOpen || (threadId && !viewport.following))
      return true;
    const activeDraft = draftKey(environmentId, threadId);
    return [...textDrafts.current.keys()].some(key => key !== activeDraft);
  });
  useNoticeTarget(account?.key,authenticated,environmentId,online,selectEnvironment,selectSession);
  const deliveryReceipt = useDeliveryNotice(
    visibleDelivery(messageDelivery, environmentId, threadId, selectedRequestRef.current),
    JSON.stringify([executionState, liveActivity, toolPurpose, activityDetail, turnProgress]),
  );
  const liveProgressItemId = useMemo(
    () => executionActive ? latestTurnProgressItemId(timeline) : null,
    [executionActive, timeline],
  );

  useSidePanelSession({ environmentId, threadId: authenticated ? threadId : null,
    title: String(sessions.find((session) => session.id === threadId)?.title || '').slice(0, 160),
    online: authenticated && online }, authenticated);

  const family = useThreadFamily(online && connectorStatus?.capabilities.threadFamily ? threadId : null, environmentId, request, executionActive);
  const childIds = useMemo(() => new Set(family?.children.map(session => session.id.toLowerCase())), [family]);
  const referenceSessions = useMemo(() => [...sessions, ...(family?.children || []), ...(family?.parent ? [family.parent] : [])], [sessions, family]);
  const openReferencedThread = useCallback(async (id: string) => {
    if (!connectorOnlineRef.current) throw Error('connector_offline');
    const known = referenceSessions.find(session => session.id.toLowerCase() === id);
    if (known) { selectSession(known); return; }
    const selection = selectedRequestRef.current;
    const page = await request<HistoryPage>('session.turns.list', { threadId: id, cursor: null, limit: HISTORY_PAGE_SIZE, mode: 'conversation' });
    if (selection !== selectedRequestRef.current) return;
    selectSession({ id, title: '' }, { firstPage: page });
  }, [referenceSessions, request, selectSession]);

  useEffect(() => {
    setSlowConnection(false);
    if (!account || !authenticated || online) return;
    const timer = setTimeout(() => setSlowConnection(true), 5000);
    return () => clearTimeout(timer);
  }, [account, authenticated, online, environmentId]);
  const selectedPcOnline = onlineEnvironmentIds.includes(environmentId);
  const pcState = computerState(presenceKnown, selectedPcOnline, online);
  const otherPcOnline = onlineEnvironmentIds.some(id => id !== environmentId);
  const retryConnection = () => {
    setDeviceChooser(false);
    scheduleReconnect(true);
  };
  const pickDevice = (id: string) => {
    setDeviceChooser(false);
    if (id !== environmentId) selectEnvironment(id);
  };
  const deviceSheet = deviceChooser && <div className="owner-dialog-backdrop" onClick={() => setDeviceChooser(false)}>
    <section className="owner-device-dialog owner-pc-sheet" role="dialog" aria-modal="true" aria-label="切换电脑" onClick={event => event.stopPropagation()}>
      <header><div><h2>切换电脑</h2></div><button type="button" aria-label="关闭" onClick={() => setDeviceChooser(false)}>×</button></header>
      {environmentIds.slice().sort((a,b) => Number(onlineEnvironmentIds.includes(b)) - Number(onlineEnvironmentIds.includes(a))).map(id => <button type="button" className="owner-pc-choice" key={id} onClick={() => pickDevice(id)} aria-current={id === environmentId ? 'true' : undefined}>
        <span><strong>{environmentDisplayName(id, environmentLabels)}</strong><small>{computerState(presenceKnown, onlineEnvironmentIds.includes(id), id !== environmentId || online)}</small></span>
        {id === environmentId && <span aria-label="当前电脑">✓</span>}
      </button>)}
      {environmentIds.includes(environmentId) && !executionActive && !uploading && !fileDownload &&
        <button type="button" className="owner-pc-retry" onClick={retryConnection}>重新连接当前电脑</button>}
    </section>
  </div>;
  if (account && authenticated && hasEnvironmentInventory && !environmentIds.includes(environmentId)) {
    const empty = environmentIds.length === 0;
    return <main className="login-shell"><section className="login-card owner-login-card owner-onboarding">
      <div className="owner-login-mark" aria-hidden="true"><BrandIcon /></div>
      <h1>{empty ? '还没有连接电脑' : '选择一台电脑'}</h1>
      {empty ? <>
        <ol className="owner-onboarding-steps">
          <li>在要连接的 Windows 电脑上下载并安装 Connector。</li>
          <li>打开 Connector，点「登录 Fribench」，在浏览器里确认这台电脑。</li>
          <li>在电脑上打开已登录的 Codex Desktop。绑定后，电脑会自动出现在这里。</li>
        </ol>
        <button type="button" className="owner-login-button" onClick={() => {
        void navigator.clipboard.writeText(location.origin + '/download').then(() => setCopiedDownloadLink(true)).catch(() => location.assign('/download'));
      }}>{copiedDownloadLink ? '已复制下载页链接' : '复制下载页链接'}</button>
      <p><a className="owner-download-link" href="/download">打开下载与安装说明</a></p></>
      : <button type="button" className="owner-login-button" onClick={() => setDeviceChooser(true)}>选择电脑</button>}
      <p><a href="/_fribench/auth/switch?return_to=%2F">切换 Fribench 账号</a></p>
    </section>{deviceSheet}</main>;
  }

  if (initialBootstrapPending && !pairingDialogOpen) return <StartupScreen status={statusText} />;

  if (!authenticated) {
    if (window.__CODEX_ANYWHERE_CONFIG__?.owner) return <main className="login-shell"><section className="login-card owner-login-card"><div className="owner-login-mark"><BrandIcon /></div><h1>连接需要恢复</h1><p role="status">{statusText || '正在连接电脑…'}</p><button className="owner-login-button owner-retry" onClick={() => location.reload()}>重新连接</button><p><a href="/_fribench/auth/login?return_to=%2F">重新登录 Fribench</a></p><a className="owner-download-link" href="/download">下载 Windows 客户端</a></section></main>;
    return (
      <main className="login-shell">
        <section className="login-card">
          <div className="brand-mark"><BrandIcon /></div>
          <p className="eyebrow">PRIVATE BRIDGE</p>
          <h1>{t('连接 Codex Anywhere', 'Connect to Codex Anywhere')}</h1>
          <p className="login-copy">{t('使用管理员生成的十分钟单次配对链接连接这台设备。', 'Connect this device with a ten-minute, single-use pairing link from the administrator.')}</p>
          <button type="button" className="pair-device-button" onClick={() => setPairingDialogOpen(true)}>
            {connecting ? t('连接中…', 'Connecting…') : t('输入配对链接', 'Enter pairing link')}
          </button>
          <div className="login-status">{statusText}</div>
        </section>
        {pairingDialogOpen && (
          <Suspense fallback={null}>
            <PairingDialog
              open
              value={pairingInput}
              onValueChange={(value) => { setPairingInput(value); setPairingError(''); }}
              pairing={Boolean(pairingCredential)}
              status={statusText}
              error={pairingError}
              onCancel={() => stopPairing()}
              onClose={() => stopPairing('', false)}
              onPair={pairBrowser}
            />
          </Suspense>
        )}
      </main>
    );
  }

  const sessionHelp = account && online && !sessions.length && sessionIssue ? (
    <section className="owner-connection-help" role="status">
      <span>{sessionIssue}</span>
      <button type="button" onClick={() => void refreshSessions()}>重试</button>
    </section>
  ) : null;

  return (
    <main className="app-shell" ref={swipeRoot}>
      <button data-drawer-toggle className={drawerOpen ? 'drawer-backdrop open' : 'drawer-backdrop'} aria-hidden={!drawerOpen} tabIndex={drawerOpen ? 0 : -1} aria-label={t('关闭会话列表', 'Close session list')} onClick={closeDrawer} />
      <SessionSidebar
        emptyState={sessionHelp || (account && online && !sessionsInitialized
          ? <p className="empty-list" role="status">正在读取会话…</p> : null)}
        engineSelector={engines.selector}
        engineSelected={!!engines.selected || nativeEngineDevice}
        open={drawerOpen}
        environmentId={environmentId}
        environmentIds={environmentIds}
        environmentLabels={environmentLabels}
        onEnvironmentRename={hasEnvironmentInventory ? renameEnvironment : undefined}
        onlineEnvironmentIds={onlineEnvironmentIds}
        sessions={sessions}
        selectedThreadId={threadId}
        executionState={executionState}
        attention={sessionAttention}
        searchOpen={searchOpen}
        search={sessionSearch}
        onSearchOpenChange={setSearchOpen}
        onSearchChange={setSessionSearch}
        onEnvironmentChange={selectEnvironment}
        onNewSession={beginNewSession}
        onClose={closeDrawer}
        onSelect={selectSession}
      />

      {deviceSheet}
      {engines.selected ? <Suspense fallback={<p role="status">正在打开会话…</p>}><EngineWorkspace key={engineScope+engines.selected.instanceId} info={engines.selected}
        scope={engineScope} online={online} request={request} eventBus={engineBus}
        deviceName={environmentDisplayName(environmentId, environmentLabels)} chooseDevice={() => setDeviceChooser(true)}
        back={() => setDrawerOpen(true)} /></Suspense> : nativeEngineDevice ? (
          <section className="engine-work">
            <header><button onClick={() => setDrawerOpen(true)}>侧栏</button>
              <button type="button" className="owner-pc-trigger" aria-label="切换电脑" aria-haspopup="dialog" onClick={() => setDeviceChooser(true)}>
                <span className="owner-pc-badge"><span className="owner-pc-name">{environmentDisplayName(environmentId, environmentLabels)}</span></span>
              </button>
            </header>
            <p role="status">{!online ? '电脑' + pcState : engines.failed ? '读取工具列表失败。' : connectorStatus?.enginesV1 ? '正在读取电脑上的编程工具…' : '这台电脑尚未开通编程工具试用。'}</p>
            {online && engines.failed && <button onClick={() => setResumeEpoch(n => n + 1)}>重新读取</button>}
          </section>
        ) : <>
      {newSessionDialogOpen && (
        <div
          className="new-session-overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeNewSessionDialog();
          }}
        >
          <section className={`new-session-dialog${newEditor?' new-editor':''}`} role="dialog" aria-modal="true" aria-labelledby="new-session-title">
            <header className="new-session-dialog-head">
              <p className="eyebrow">CODEX ANYWHERE</p>
              <h2 id="new-session-title">{t('新建会话', 'New session')}</h2>
              <span>{t('选择项目并发送第一条消息；创建前，当前会话保持不变。', 'Choose a project and send the first message. The current session stays unchanged until creation.')}</span>
            </header>
            <div className="new-session-dialog-body">
              {engines.options.length > 1 && <EnginePicker options={engines.options} selected={engines.selectionId}
                onChange={id => { engines.select(id); if (id !== 'desktop') setNewSessionDialogOpen(false); }} />}
              {existingProjects.length > 0 && (
                <div className="new-session-field">
                  <span>{t('已有项目', 'Existing project')}</span>
                  <CustomSelect
                    value={selectedExistingProject}
                    ariaLabel={t('选择已有项目', 'Select an existing project')}
                    options={[
                      { value: '', label: t('手动输入其他目录', 'Enter another directory') },
                      ...existingProjects.map((project) => ({
                        value: project,
                        label: projectLabel(project),
                        description: project,
                      })),
                    ]}
                    onChange={setNewSessionCwd}
                  />
                </div>
              )}
              <label className="new-session-field" htmlFor="new-session-cwd">
                <span>{t('项目目录', 'Project directory')}</span>
                <input
                  id="new-session-cwd"
                  value={newSessionCwd}
                  onChange={(event) => {
                    setNewSessionCwd(event.target.value);
                    setNewSessionError('');
                  }}
                  placeholder={t('例如 C:\\workspace\\my-app', 'For example, C:\\workspace\\my-app')}
                  autoComplete="off"
                />
              </label>
              <div className="new-session-field first-message">
                <div className="editor-heading"><label htmlFor="new-session-prompt">{t('第一条消息', 'First message')}</label>
                  <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>{
                    setNewEditor(!newEditor);newInput.current?.focus({preventScroll:true});
                  }}>{newEditor?t('完成','Done'):t('全屏编辑','Expand')}</button></div>
                <textarea
                  id="new-session-prompt"
                  ref={newInput}
                  autoFocus
                  rows={4}
                  value={newSessionPrompt}
                  onPaste={(event) => {
                    const files = clipboardFiles(event.clipboardData);
                    if (!files.length) return;
                    event.preventDefault();
                    setNewSessionError('');
                    addNewAttachments(files);
                  }}
                  onChange={(event) => {
                    setNewSessionPrompt(event.target.value);
                    setNewSessionError('');
                  }}
                  onKeyDown={(event) => {
                    if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') submitNewSession();
                  }}
                  placeholder={t('告诉 Codex 要做什么…', 'Tell Codex what to do…')}
                />
              </div>
              {firstOptions && <label className="new-session-field first-mode">
                <span>{t('首轮模式','First turn')} · {firstOptions.model}</span>
                <select value={firstMode} onChange={e=>setFirstMode(e.target.value)}>
                  <option value="">{t('按项目设置','Project default')}</option>
                  <option value="default" disabled={!firstOptions.plan}>{t('普通','Normal')}</option>
                  <option value="plan" disabled={!firstOptions.plan}>{t('计划','Plan')}</option>
                  <option value="persistent" disabled={!firstOptions.persistent}>{t('持续','Persistent')}</option>
                </select>
              </label>}
              <div className="new-session-field new-session-permissions">
                <span>{t('访问权限', 'Access permissions')}</span>
                <PermissionModeControl
                  newSession
                  config={{
                    mode: newSessionPermissionMode, editable: true,
                    networkAccess: connectorStatus?.capabilities.networkAccess === true,
                    allowFullAccess: connectorStatus?.capabilities.fullAccess === true,
                  }}
                  loading={false}
                  disabled={!online}
                  onChange={async (mode) => { setNewSessionPermissionMode(mode); setNewSessionError(''); }}
                />
              </div>
              <AttachmentTray key={imageScope} preview={fileAccess} items={newAttachments} urls={attachmentUrls}
                editor={newInput} access={{ readPreviewImage, readViewerFile, readImageOriginal }}
                remove={removeNewAttachment} error={newAttachmentError} />
              <button className="new-session-attach" type="button" disabled={newAttachments.length >= MAX_ATTACHMENTS} onClick={() => setPicker('new')}>
                <span aria-hidden="true">＋</span>{t('添加附件', 'Add attachment')}
              </button>
              {newSessionError && <p className="new-session-error" role="alert">{newSessionError}</p>}
            </div>
            <footer className="new-session-dialog-actions">
              <button type="button" onClick={() => closeNewSessionDialog()}>{t('取消', 'Cancel')}</button>
              <button
                className="primary-action"
                type="button"
                disabled={!online || uploading || !newSessionCwd.trim() || (!newSessionPrompt.trim() && !newAttachments.length)}
                onClick={submitNewSession}
              >
                {t('创建并发送', 'Create and send')}
              </button>
            </footer>
          </section>
        </div>
      )}

      <SessionRenameDialog
        open={renameDialogOpen}
        initialName={activeSession?.title || ''}
        onClose={() => setRenameDialogOpen(false)}
        onRename={renameSession}
      />

      {archiveTarget && <SessionArchiveDialog
        key={`${archiveTarget.environment}:${archiveTarget.id}`}
        title={archiveTarget.title}
        cancelPendingApproval={archiveTarget.cancelPendingApproval}
        onClose={() => setArchiveTarget(null)}
        onArchive={archiveSession}
      />}
      {deleteTarget && (
        <SessionDeleteDialog key={`${deleteTarget.environmentId}:${deleteTarget.session.id}`}
          title={deleteTarget.session.title || deleteTarget.session.id}
          onClose={() => setDeleteTarget(null)} onDelete={deleteSession} />
      )}

      <RunDetailsSheet
        steps={runSteps}
        onOpenImages={openMessageImages}
        key={`${environmentId}:${threadId || ''}:${activeTurnIdRef.current || desktopState?.turnId || ''}`}
        open={runDetailsOpen && executionActive}
        state={executionState}
        kind={compactionStartedAt ? 'compacting' : liveActivity}
        purpose={compactionStartedAt ? '' : toolPurpose}
        detail={compactionStartedAt ? '' : activityDetail}
        progress={turnProgress}
        startedAt={activityStartedAt}
        environment={environmentDisplayName(environmentId, environmentLabels)}
        canStop={stopAvailable}
        stopping={stopping}
        onClose={() => setRunDetailsOpen(false)}
        onStop={() => void stopTurn()}
        onOpenDesktop={canOpenSessionOnDesktop ? openPermissionSettingsOnDesktop : undefined}
      />

      <section className="conversation">
        <div className="conversation-top">
        <header className="topbar">
          <button data-drawer-toggle className="icon-button mobile-only" onClick={() => setDrawerOpen(true)} aria-label={t('展开会话列表', 'Expand session list')} title={t('展开会话列表', 'Expand session list')}>
            <SidebarIcon name="panel-open" />
          </button>
          <div className="conversation-heading">
            <div className="conversation-title">
              <strong>{activeSession?.title || (threadId ? t('Codex 会话', 'Codex session') : creatingNewSession ? t('新会话', 'New session') : t('最近会话', 'Recent session'))}</strong>
              {threadId && (
                <button
                  className="session-rename-button"
                  type="button"
                  disabled={!online}
                  onClick={() => setRenameDialogOpen(true)}
                  aria-label={t('修改会话名称', 'Rename session')}
                  title={t('修改会话名称', 'Rename session')}
                >
                  <SidebarIcon name="edit" />
                </button>
              )}
              {account ? <button type="button" className="owner-pc-trigger" onClick={() => setDeviceChooser(true)}
                aria-label="切换电脑" aria-haspopup="dialog" aria-expanded={deviceChooser}
                title={environmentDisplayName(environmentId, environmentLabels)}>
                <span className="owner-pc-badge">
                  <span className="owner-pc-name">{environmentShortName(environmentId, environmentLabels)}</span>
                  {!online && <span className="owner-pc-offline">{pcState}</span>}
                </span>
              </button> : <span>{environmentShortName(environmentId, environmentLabels)}</span>}
              {account&&connectorStatus?.taskNotices&&<TaskBell key={account.key+environmentId+threadId} account={account.key}
                route={environmentId} thread={threadId} request={request}
                active={executionActive||running||!!activeSession&&isSessionRunning(activeSession.status)}/>}
              {threadId && connectorStatus?.capabilities.sessionArchive && (
                <button type="button" className="session-rename-button" disabled={!online || (executionActive && !(approval?.actionable === false && connectorStatus.capabilities.sessionArchivePendingApproval))}
                  aria-label={t('归档会话', 'Archive session')} title={t('归档会话', 'Archive session')}
                  onClick={() => setArchiveTarget({ id: threadId, title: activeSession?.title || threadId, environment: environmentId,
                    cancelPendingApproval: approval?.actionable === false })}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                    <path d="M4 8v12h16V8M3 4h18v4H3zM9 12h6" />
                  </svg>
                </button>
              )}
              {threadId && activeSession && connectorStatus?.mode === 'headless'
                && connectorStatus.capabilities.sessionDelete && !connectorStatus.capabilities.sessionArchive && (
                <button type="button" className="session-rename-button"
                  disabled={!online || executionActive || isSessionRunning(activeSession.status) || sessionAttention[threadId] === 'running'}
                  aria-label={t('删除会话', 'Delete session')} title={t('删除会话', 'Delete session')}
                  onClick={() => beginDeleteSession(activeSession)}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7" />
                  </svg>
                </button>
              )}
            </div>
            <div className="conversation-controls">
              <ModelConfigControl
                key={`model:${environmentId}:${threadId}`}
                onOpenDesktop={canOpenSessionOnDesktop?openPermissionSettingsOnDesktop:undefined}
                config={modelConfig}
                hasSession={Boolean(threadId)}
                onRefresh={refreshModelConfig}
                loading={modelConfigLoading}
                disabled={!online || (executionActive && (!modelConfig?.appliesOnSend || ownedTurnThreadId === threadId))}
                onSave={saveModelConfig}
                onSpeed={saveDesktopSpeed}
                onReset={resetModelConfig}
              />
              <PermissionModeControl
                key={`permission:${environmentId}:${threadId}`}
                readOnly={connectorStatus?.mode === 'desktop' && !(connectorStatus.capabilities.mobileControls &&
                  permissionConfig?.source === 'desktop' && permissionConfig.editable && permissionConfig.settingsToken)}
                config={permissionConfig}
                loading={permissionConfigLoading}
                disabled={!online || executionActive}
                onChange={savePermissionMode}
                onRefresh={refreshPermissionConfig}
                onOpenDesktop={openPermissionSettingsOnDesktop}
              />
              <BrowserSessionStatus key={`${environmentId}:${threadId}`} environmentId={environmentId} threadId={threadId} online={online} request={request} />
            </div>
          </div>
          <AccountQuota
            key={quotaKey}
            cacheKey={quotaKey}
            request={request}
            online={online}
            executionState={executionState}
            statusText={statusText}
          />
        </header>

        {account && !online && slowConnection && (
          <section className="owner-connection-help" role="status">
            <span>{pcState === '离线' ? '当前电脑离线，请检查电脑是否开机并已登录 Windows。' : statusText}</span>
            {otherPcOnline && <button type="button" onClick={() => setDeviceChooser(true)}>切换电脑</button>}
            <button type="button" onClick={retryConnection}>重连</button>
          </section>
        )}
        {!creatingNewSession && sessionHelp}
        {account && online && !threadId && !creatingNewSession && !sessionIssue && sessionsInitialized && !sessions.length && (
          <section className="owner-onboarding owner-onboarding-steps" role="status">
            {connectorStatus?.mode === 'desktop' && connectorStatus.desktopOnline === false
                ? '电脑已连接。请在电脑上打开并登录 Codex Desktop，等连接就绪后即可继续。'
                : '这台电脑已连接。打开左侧列表即可新建会话。'}
          </section>
        )}
        <ThreadFamily family={family} onSelect={session => selectSession(session)} />
        </div>
        {editTarget && editTarget.environment === environmentId && editTarget.threadId === threadId
          && editTarget.selection === selectedRequestRef.current && <MessageEditDialog
          originalText={editTarget.item.text} onPrepare={prepareMessageEdit} onSubmit={submitMessageEdit} onClose={closeMessageEditor} />}
        <AttachmentAccess.Provider value={{ ...fileAccess, cite: citePreview, request,
          channel:secureChannelRef.current,
          localAssets: connectorStatus?.capabilities.mobileControls,
          saveMedia }}>
        <ThreadReferenceContext.Provider value={{ childIds, sessions: referenceSessions, open: openReferencedThread }}><ConversationTimeline
          onEditMessage={connectorStatus?.mode === 'desktop' && connectorStatus.capabilities.desktopNativeState === false ? undefined : openMessageEditor}
          editDisabled={!online || executionActive || uploading || editingMessage}
          messageListRef={messageListRef}
          messageContentRef={messageContentRef}
          threadId={threadId}
          environmentId={environmentId}
          creatingNewSession={creatingNewSession}
          initialHistoryLoaded={initialHistoryLoaded}
          onRetryHistory={!sessionHelp && headError && online && threadId && !historyLoading && !headPending
            ? () => {
              if (!pagedBack.current) jumpToLatest();
              void loadHistory(threadId, null, selectedRequestRef.current, undefined, initialHistoryLoaded);
            } : undefined}
          nextCursor={nextCursor}
          historyLoading={historyLoading}
          olderHistoryError={olderHistoryError}
          olderHistoryAutoLoadEnabled={olderHistoryAutoLoadEnabled}
          onLatest={jumpToLatest}
          timeline={timeline}
          questionReplyDisabled={!online || uploading || (running && !steeringAvailable)}
          forwardedQuestions={connectorStatus?.desktopInputTransport === 'appTools' && ownedTurnThreadId !== threadId}
          onQuestionReply={answerQuestions}
          resolvedQuestionAnswers={resolvedQuestionAnswers}
          knownAttachments={knownAttachments}
          attachmentUrls={attachmentUrls}
          imageOnline={online}
          imageFailures={imageFailures}
          onRetryImage={retryImage}
          executionActive={executionActive}
          executionEnded={initialHistoryLoaded && !executionActive && (historyEnded||executionState==='completed'||executionState==='failed')}
          progressAnimationReady={!headPending && followState !== 'checking'}
          liveProgressItemId={liveProgressItemId}
          onScroll={handleMessageScroll}
          onLoadOlder={loadOlder}
          onDownloadFile={downloadLocalFile}
          onOpenImages={openMessageImages}
          onObserveImage={observeImage}
          onReadTextFile={readTextFile}
          onReadTurnDiff={readTurnDiff}
          onReadVisualization={readVisualization}
          onReadPreviewImage={readPreviewImage}
          onReadWorkbook={readWorkbook}
        /></ThreadReferenceContext.Provider>
        </AttachmentAccess.Provider>
        <div className="execution-strip">
          {(deliveryReceipt || (!compactionStartedAt && executionActive)) && (
            <LiveActivityStatus
              active={!compactionStartedAt && executionActive}
              kind={liveActivity}
              purpose={toolPurpose}
              detail={activityDetail}
              progress={turnProgress}
              startedAt={activityStartedAt}
              onOpenDetails={!compactionStartedAt && executionActive ? () => setRunDetailsOpen(true) : undefined}
              notice={deliveryReceipt && <div className={`message-delivery ${deliveryReceipt.status}`} role="status" aria-live="polite" aria-atomic="true">
                {deliveryReceipt.status === 'confirmed'
                  ? t(`✓ 上一条消息已送达${environmentDisplayName(deliveryReceipt.environmentId, environmentLabels)}`,
                    `✓ Last message delivered to ${environmentDisplayName(deliveryReceipt.environmentId, environmentLabels)}`)
                  : deliveryReceipt.status === 'sending'
                    ? t('正在投递消息…', 'Delivering your message…')
                    : t('未确认送达，请检查会话后再重试。', 'Delivery not confirmed. Check the conversation before retrying.')}
              </div>}
            />
          )}
          <DownloadIndicator download={fileDownload?.destination === 'download' ? fileDownload : null} onCancel={cancelFileDownload} />
          {imageGallery?.scope === imageScope && <ImageViewer key={imageGallery.path}
            onCite={citePreview}
            images={imageGallery.images}
            initialIndex={imageGallery.images.findIndex(image => image.key === imageGallery.path)}
            progress={fileDownload?.destination === 'image' ? fileDownload : null}
            onClose={() => setImageGallery(null)} />}
        </div>

        {lastArchived?.environment === environmentId && (
          <ArchivedSessionNotice title={lastArchived.title} online={online} restoring={restoringSession} error={restoreError}
            onDismiss={() => setLastArchived(null)}
            onRestore={connectorStatus?.capabilities.sessionRestore ? () => void restoreArchivedSession() : undefined} />
        )}

        {approval?.kind==='user-input' && approval.questions && <div className="native-questions">
          <AsyncQuestionCard key={approval.approvalId} questions={approval.questions} disabled={!online}
            answers={new Map()} onReply={async replies=>{
              if (approval.threadId!==threadIdRef.current || approvalRef.current?.approvalId!==approval.approvalId) return false;
              await request('question.respond',{approvalId:approval.approvalId,threadId:approval.threadId,replies});
              setApproval(current=>current?.approvalId===approval.approvalId?null:current);
              return true;
            }}/>
        </div>}
        {approval && approval.kind!=='user-input' && (
          <ApprovalNotice approval={approval} online={online} refreshing={refreshingApproval} error={approvalStatusError}
            submitting={Boolean(answeringApproval && answeringApproval === approval.approvalId)}
            onAnswer={(approved) => void answerApproval(approved)}
            onRefresh={() => void refreshApprovalStatus()}
            onOpen={canOpenSessionOnDesktop ? () => {
              const selected = selectedRequestRef.current;
              void openPermissionSettingsOnDesktop().catch((error) => {
                if (selected === selectedRequestRef.current) setApprovalStatusError(friendlyError(error));
              });
            } : undefined}
            onArchive={threadId && connectorStatus?.capabilities.sessionArchivePendingApproval
              ? () => setArchiveTarget({ id: threadId, title: activeSession?.title || threadId,
                environment: environmentId, cancelPendingApproval: true }) : undefined} />
        )}

        {picker && online && (picker==='new' ? newSessionDialogOpen : !uploading && !running) &&
          <AttachmentAccess.Provider value={{ ...fileAccess, request,
            channel:secureChannelRef.current,
            saveMedia }}>
          <AttachmentPicker key={imageScope} session={threadId} sessions={sessions} timeline={timeline} images={timelineAttachments}
            urls={attachmentUrls} request={request} items={picker==='new'?newAttachments:attachments}
            add={picker==='new'?addNewAttachments:addAttachments} cite={picker==='new'?citeNew:cite}
            canBrowse={connectorStatus?.capabilities.fileBrowse} cwd={activeSession?.cwd} older={nextCursor}
            close={()=>setPicker(undefined)} /></AttachmentAccess.Provider>}
        {(threadId || creatingNewSession) && <footer className={`composer-wrap${expanded?' composer-expanded':''}`}>
          {expanded && <div className="editor-heading"><button type="button" onClick={()=>setExpanded(false)}>{t('收起','Collapse')}</button>
            <span>{prompt.length.toLocaleString()} {t('字','characters')}</span>
            <button type="button" onClick={()=>setExpanded(false)}>{t('完成','Done')}</button></div>}
          <AttachmentTray key={imageScope} preview={fileAccess} items={attachments} urls={attachmentUrls} remove={discardAttachment} error={attachmentError}
            editor={composerInput} access={{ readPreviewImage, readViewerFile, readImageOriginal }}
            disabled={uploading || running} progress={uploading && uploadProgress
              ? { ...uploadProgress, phase: online ? uploadProgress.phase : 'paused' } : null}
            onPause={uploading ? pauseUpload : undefined} />
          {online && !executionActive && !approval && !prompt && !attachments.length && suggestedDraft &&
            <div className="follow-up-draft">
              {suggestedDraft.implement && <button type="button" onClick={() => {
                setPrompt(suggestedDraft.implement!);
                composerInput.current?.focus();
              }}>{t('按建议实施', 'Implement suggestion')}</button>}
              <button type="button" onClick={() => {
                setPrompt(suggestedDraft.analyze);
                composerInput.current?.focus();
              }}>{suggestedDraft.options ? t('比较方案', 'Compare options') : t('进一步分析', 'Analyze further')}</button>
            </div>}
          <div className="composer">
            <button
              className="attach-button"
              type="button"
              onClick={() => setPicker('current')}
              disabled={!online || running || uploading || attachments.length >= MAX_ATTACHMENTS}
              aria-label={t('添加附件', 'Add attachment')}
              title={t(`最多 ${MAX_ATTACHMENTS} 个附件，单个文件最大 100 MiB`, `Up to ${MAX_ATTACHMENTS} attachments, 100 MiB per file`)}
            >＋</button>
            <textarea
              rows={1}
              ref={composerInput}
              aria-label={t('消息','Message')}
              value={prompt}
              onPaste={(event) => {
                if (!online || running || uploading) return;
                const files = clipboardFiles(event.clipboardData);
                if (!files.length) return;
                event.preventDefault();
                addAttachments(files);
              }}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape' && expanded) { event.preventDefault(); setExpanded(false); return; }
                if (event.key !== 'Enter') return;
                if (event.ctrlKey || event.metaKey) { event.preventDefault(); void sendTurn(); }
              }}
              placeholder={uploading
                ? t('正在上传附件…', 'Uploading attachment…')
                : steeringAvailable
                  ? t('向当前任务追加指令…', 'Steer the current run…')
                  : directDesktopDeliveryAvailable
                    ? t('直接发送到当前任务…', 'Send to the current run…')
                  : online ? t('发送给当前 Codex…', 'Send to the current Codex…') : t('离线，可继续编辑草稿…', 'Offline. Continue drafting…')}
              disabled={uploading || (!online && !threadId)}
            />
            <div className="composer-actions">
              {!expanded && multiline && <button type="button" className="expand-composer" aria-label={t('全屏编辑','Expand editor')}
                onMouseDown={e=>e.preventDefault()} onClick={()=>{setExpanded(true); composerInput.current?.focus({preventScroll:true});}}>⤢</button>}
              <button
                  className={`send-button${uploading ? ' uploading' : ''}`}
                  disabled={
                    !online
                    || uploading
                    || (running && (!steeringAvailable || attachments.length > 0))
                    || (!prompt.trim() && !attachments.length)
                    || (!threadId && !newSessionCwd.trim())
                  }
                  onClick={() => void sendTurn()}
                  aria-label={uploading
                    ? t('正在发送附件', 'Sending attachment')
                    : steeringAvailable
                      ? t('追加指令', 'Steer')
                      : t('发送', 'Send')}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 5 16 7-16 7 3-7-3-7Zm3 7h13" /></svg>
              </button>
            </div>
          </div>
          <small>{steeringAvailable
            ? t('运行中可继续追加文字指令', 'You can steer this run with another text instruction')
            : t('Ctrl/⌘+V 粘贴图片 · Ctrl/⌘+Enter 发送', 'Ctrl/⌘+V to paste an image · Ctrl/⌘+Enter to send')}</small>
        </footer>}
      </section></>}
    </main>
  );
}
