import {
  useCallback, useEffect, useRef, useState,
} from 'react';
import { t } from './i18n';
import { tierSpeed } from '../../src/shared/service-tier';
import { loadEnvironmentValue, storeEnvironmentValue } from './execution-environments';
import { normalizePermissionMode, type PermissionMode } from '../../src/shared/permission-mode';
import type { BridgeRequest } from './bridge-request-manager';
import type {
  ConnectorStatus,
  NativeDesktopState,
  ModelConfigDraft,
  SessionModelConfig,
  SessionPermissionConfig,
} from './app-types';

export const SESSION_PERMISSION_MODE_KEY = 'bridge.permissionMode';

type KeyedValue<T> = { key: string; value: T };

export function useSessionConfiguration({
  environmentId,
  online,
  threadId,
  request,
  desktopState,
  recoveryKey = '',
}: {
  environmentId: string;
  online: boolean;
  threadId: string | null;
  request: BridgeRequest;
  desktopState?: NativeDesktopState | null;
  recoveryKey?: string;
}) {
  const [modelState, setModelState] = useState<KeyedValue<SessionModelConfig | null> | null>(null);
  const [modelLoadingKey, setModelLoadingKey] = useState<string | null>(null);
  const [modelReadAttempt, setModelReadAttempt] = useState(0);
  const lastReadAttempt = useRef(0);
  const modelRequestRef = useRef(0);
  const refreshModelConfig = useCallback(() => setModelReadAttempt(value => value + 1), []);
  const [connectorState, setConnectorState] = useState<KeyedValue<ConnectorStatus | null> | null>(null);
  const [permissionState, setPermissionState] = useState<KeyedValue<SessionPermissionConfig | null> | null>(null);
  const [permissionLoadingKey, setPermissionLoadingKey] = useState<string | null>(null);
  const permissionRequestRef = useRef(0);
  const desktopStateRef = useRef(desktopState);
  desktopStateRef.current = desktopState;
  const permissionRecoveryRef = useRef('');
  const selectionKey = `${environmentId}\0${threadId || ''}`;
  const selectionKeyRef = useRef(selectionKey);
  selectionKeyRef.current = selectionKey;
  const connectorStatus = connectorState?.key === environmentId ? connectorState.value : null;
  const connectorStatusPending = online && connectorState?.key !== environmentId;
  const modelConfig = online && modelState?.key === selectionKey ? modelState.value : null;
  const modelConfigLoading = Boolean(
    online && threadId && !modelConfig && (modelState?.key !== selectionKey || modelLoadingKey === selectionKey),
  );
  const permissionConfig = online && connectorStatus && permissionState?.key === selectionKey
    ? permissionState.value : null;
  const permissionConfigLoading = Boolean(
    connectorStatusPending || (connectorStatus
      && (permissionState?.key !== selectionKey || permissionLoadingKey === selectionKey)),
  );

  useEffect(() => {
    if (!online) {
      setConnectorState(null);
      return undefined;
    }
    let disposed = false;
    void request<ConnectorStatus>('connector.status', {})
      .then((status) => {
        if (!disposed) setConnectorState({ key: environmentId, value: status });
      })
      .catch(() => {
        if (!disposed) setConnectorState({ key: environmentId, value: null });
      });
    return () => { disposed = true; };
  }, [environmentId, online, request, recoveryKey]);

  const refreshPermissionConfig = useCallback(async () => {
    const requestNumber = ++permissionRequestRef.current;
    if (!online || !connectorStatus) {
      return;
    }
    if (!threadId) {
      setPermissionState({
        key: selectionKey,
        value: {
          mode: normalizePermissionMode(loadEnvironmentValue(SESSION_PERMISSION_MODE_KEY, environmentId)),
          editable: true,
          networkAccess: connectorStatus.capabilities.networkAccess,
          allowFullAccess: connectorStatus.capabilities.fullAccess,
        },
      });
      setPermissionLoadingKey(null);
      return;
    }
    const targetKey = selectionKey;
    const isCurrent = () => permissionRequestRef.current === requestNumber && selectionKeyRef.current === targetKey;
    setPermissionLoadingKey(targetKey);
    try {
      const config = await request<SessionPermissionConfig>('session.permissions.read', { threadId });
      if (isCurrent()) setPermissionState({ key: targetKey, value: config });
    } catch (error) {
      if (isCurrent()) setPermissionState((previous) => previous?.key === targetKey ? previous : { key: targetKey, value: null });
      throw error;
    } finally {
      if (isCurrent()) setPermissionLoadingKey(null);
    }
  }, [connectorStatus, environmentId, online, request, selectionKey, threadId]);

  useEffect(() => {
    void refreshPermissionConfig().catch(() => {});
    return () => { permissionRequestRef.current += 1; };
  }, [refreshPermissionConfig]);

  useEffect(() => {
    if (!online || desktopState?.threadId !== threadId || desktopState?.status === 'unknown') {
      permissionRecoveryRef.current = '';
      return;
    }
    // The first permission read can fail before a follower snapshot recovers.
    // Retry once per recovery/selection, not on every streamed state update.
    if (permissionConfigLoading || permissionConfig?.source === 'desktop'
      || permissionRecoveryRef.current === selectionKey) return;
    permissionRecoveryRef.current = selectionKey;
    void refreshPermissionConfig().catch(() => {});
  }, [desktopState, online, threadId, selectionKey, permissionConfigLoading, permissionConfig, refreshPermissionConfig]);

  const openPermissionSettingsOnDesktop = useCallback(async () => {
    if (!threadId) throw new Error('thread_id_required');
    await request('session.desktop.open', { threadId });
  }, [request, threadId]);

  const savePermissionMode = useCallback(async (mode: PermissionMode) => {
    const requestNumber = ++permissionRequestRef.current;
    setPermissionLoadingKey(null);
    const targetKey = selectionKeyRef.current;
    const targetThreadId = threadId;
    let nextConfig: SessionPermissionConfig;
    if (targetThreadId) {
      nextConfig = await request<SessionPermissionConfig>('session.permissions.update', {
        threadId: targetThreadId, mode, settingsToken: permissionConfig?.settingsToken,
      });
    } else {
      if (!connectorStatus) throw new Error(t('执行环境尚未就绪', 'Execution environment is not ready'));
      if (mode === 'full' && !connectorStatus.capabilities.fullAccess) {
        throw new Error(t('此执行节点未开放完全访问', 'Full access is not enabled on this connector'));
      }
      nextConfig = {
        mode,
        editable: true,
        networkAccess: connectorStatus.capabilities.networkAccess,
        allowFullAccess: connectorStatus.capabilities.fullAccess,
      };
    }
    if (!nextConfig.source) storeEnvironmentValue(SESSION_PERMISSION_MODE_KEY, environmentId, mode);
    if (selectionKeyRef.current === targetKey && permissionRequestRef.current === requestNumber) {
      setPermissionState({ key: targetKey, value: nextConfig });
    }
  }, [connectorStatus, environmentId, permissionConfig, request, threadId]);

  useEffect(() => {
    if (!threadId || !online) {
      setModelLoadingKey(null);
      return undefined;
    }
    let disposed = false;
    const abort = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const targetKey = selectionKey;
    setModelLoadingKey(targetKey);
    const manual = lastReadAttempt.current !== modelReadAttempt;
    lastReadAttempt.current = modelReadAttempt;
    const isCurrent = () => !disposed && selectionKeyRef.current === targetKey;
    const read = async (attempt: number, refreshCatalog = false) => {
      const requestNumber = ++modelRequestRef.current;
      const isLatest = () => isCurrent() && modelRequestRef.current === requestNumber;
      let retry = false;
      try {
        const config = await request<SessionModelConfig>('session.model-config.read', { threadId, ...(refreshCatalog && { refreshCatalog }) },
          { timeoutMs: 12_000, signal: abort.signal });
        if (!isLatest()) return;
        const native = desktopStateRef.current;
        // A native snapshot can arrive before the catalog response. Do not
        // downgrade an already recovered header until the next 15-second poll.
        const recovered = !config.appliesOnSend && !config.unavailableReason && config.readOnly && config.models.length && native?.threadId === threadId
          && native.status !== 'unknown' && native.model === config.model && native.reasoningEffort === config.reasoningEffort;
        const tier = native?.serviceTier || 'default';
        const option = config.models.find(model => model.model === config.model)?.serviceTiers.find(value => value.id === tier);
        setModelState({ key: targetKey, value: recovered ? { ...config, source: 'desktop', readOnly: false,
            ...(native?.collaborationMode ? {collaborationMode:native.collaborationMode,planSupported:true} : {}),
            serviceTier: tier, fastMode: tierSpeed(tier, option?.name) === 'fast' } : config });
        // Retry a cold catalog once. A non-empty catalog can also predate a Desktop model update.
        retry = attempt === 0 && (!config.models.length || Boolean(!refreshCatalog && config.appliesOnSend
          && config.model && !config.models.some(model => model.model === config.model)));
      } catch (error) {
        if (!isLatest()) return;
        const message = error instanceof Error ? error.message : '';
        retry = attempt === 0 && /^(?:desktop_input_not_ready|desktop_input_unavailable|desktop_model_unavailable|desktop_state_\w+|request_timeout)$|timeout/i.test(message);
        setModelState(previous => previous?.key === targetKey && previous.value
          ? { key: targetKey, value: { ...previous.value, readOnly: true, desktopSpeeds: [], unavailableReason: 'model_catalog_unavailable' } }
          : { key: targetKey, value: null });
      } finally {
        if (isLatest()) {
          if (retry) retryTimer = setTimeout(() => { void read(1, true); }, 800);
          else setModelLoadingKey(null);
        }
      }
    };
    void read(0, manual);
    return () => { disposed = true; clearTimeout(retryTimer); abort.abort(); };
  }, [online, request, selectionKey, threadId, modelReadAttempt, recoveryKey]);

  const saveModelConfig = useCallback(async (draft: ModelConfigDraft) => {
    const targetKey = selectionKeyRef.current;
    if (!threadId) throw new Error('thread_id_required');
    const requestNumber = ++modelRequestRef.current;
    const config = await request<SessionModelConfig>('session.model-config.update', {
      threadId,
      ...draft,
    });
    if (selectionKeyRef.current === targetKey && modelRequestRef.current === requestNumber) {
      setModelState({ key: targetKey, value: config });
      setModelLoadingKey(null);
    }
  }, [request, threadId]);

  const saveDesktopSpeed = useCallback(async (speed: string) => {
    if (!threadId) throw Error('thread_id_required');
    const result = await request<{threadId: string; speed: string}>('session.speed.update', {threadId, speed});
    if (result.threadId !== threadId || result.speed !== speed) throw Error('desktop_settings_unconfirmed');
  }, [request, threadId]);

  const resetModelConfig = useCallback(async () => {
    const targetKey = selectionKeyRef.current;
    if (!threadId) throw new Error('thread_id_required');
    const requestNumber = ++modelRequestRef.current;
    const config = await request<SessionModelConfig>('session.model-config.reset', { threadId });
    if (selectionKeyRef.current === targetKey && modelRequestRef.current === requestNumber) {
      setModelState({ key: targetKey, value: config });
      setModelLoadingKey(null);
    }
  }, [request, threadId]);

  useEffect(() => {
    if (!desktopState?.model || desktopState.threadId !== threadId || desktopState.status === 'unknown') return;
    setModelState(previous => {
      if (previous?.key === selectionKey && (previous.value?.appliesOnSend || previous.value?.unavailableReason)) return previous;
      if (previous?.key !== selectionKey || !previous.value) return { key: selectionKey, value: {
        model: desktopState.model!, reasoningEffort: desktopState.reasoningEffort || '',
        serviceTier: desktopState.serviceTier || null, fastMode: tierSpeed(desktopState.serviceTier || '') === 'fast',
        source: 'desktop', readOnly: true, models: [],
      } };
      const tier = desktopState.serviceTier || 'default';
      const option = previous.value.models.find(model => model.model === desktopState.model)?.serviceTiers.find(value => value.id === tier);
      if (!previous.value.readOnly && previous.value.model === desktopState.model && previous.value.reasoningEffort === desktopState.reasoningEffort
          && previous.value.serviceTier === tier && previous.value.collaborationMode===desktopState.collaborationMode) return previous;
      return { key: selectionKey, value: { ...previous.value, source: 'desktop', readOnly: !previous.value.models.length, model: desktopState.model!,
        collaborationMode:desktopState.collaborationMode,planSupported:Boolean(desktopState.collaborationMode),
        reasoningEffort: desktopState.reasoningEffort || '', serviceTier: tier,
        fastMode: tierSpeed(tier, option?.name) === 'fast' } };
    });
  }, [desktopState, selectionKey, threadId]);

  return {
    connectorStatus,
    modelConfig,
    modelConfigLoading,
    refreshModelConfig,
    permissionConfig,
    permissionConfigLoading,
    refreshPermissionConfig,
    openPermissionSettingsOnDesktop,
    saveModelConfig,
    saveDesktopSpeed,
    resetModelConfig,
    savePermissionMode,
  };
}
