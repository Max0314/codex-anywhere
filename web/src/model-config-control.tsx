import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as SliderPointer } from 'react';
import { friendlyError } from './app-utils';
import { tierSpeed } from '../../src/shared/service-tier';
import { t } from './i18n';
import { CustomSelect } from './ui-components';
import type { ModelConfigDraft, ModelOption, SessionModelConfig } from './app-types';
import { reasoningEffortLabel, reasoningSliderOptions, reasoningSliderValue } from './model-reasoning';

function fastTierAvailable(model: ModelOption | undefined) {
  return Boolean(model?.serviceTiers.some(tier => tierSpeed(tier.id, tier.name) === 'fast'));
}

export function ModelConfigControl({
  config,
  loading,
  disabled,
  onSave,
  onSpeed,
  hasSession = false,
  onRefresh,
  onReset,
  onOpenDesktop,
}: {
  config: SessionModelConfig | null;
  loading: boolean;
  disabled: boolean;
  onSpeed?: (speed: string) => Promise<void>;
  onSave: (draft: ModelConfigDraft) => Promise<void>;
  hasSession?: boolean;
  onRefresh?: () => void;
  onOpenDesktop?: () => Promise<unknown>;
  onReset?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<ModelConfigDraft | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selectedModel = config?.models.find((model) => model.model === config.model);
  const draftModel = config?.models.find((model) => model.model === draft?.model);
  const previous = useRef(new Map<string, string>());
  const allEfforts = reasoningSliderOptions(draftModel);
  const effortOptions = allEfforts.filter((o) => o.reasoningEffort !== 'persistent');
  const persistentAvailable = allEfforts.length !== effortOptions.length;
  const persistent = draft?.reasoningEffort === 'persistent';
  const plan = draft?.collaborationMode === 'plan';
  const managedPlan = config?.collaborationMode === 'plan' && !config.planSupported;
  const [panel, setPanel] = useState<'speed' | 'mode' | null>(null);
  const [notice, setNotice] = useState('');
  const [lastSpeed, setLastSpeed] = useState('');
  const drag = useRef<number | null>(null);
  const speedNames: Record<string, string> = {
    standard: t('标准', 'Standard'),
    fast: t('快速', 'Fast'),
    ultrafast: t('超快速', 'Ultra fast'),
  };
  const tiers = draftModel?.serviceTiers || [];
  const speeds =
    onSpeed &&
    config?.desktopSpeeds?.filter(
      (speed) =>
        speed === 'standard' ||
        tiers.some(tier => tierSpeed(tier.id, tier.name) === speed),
    );
  const hasSpeed = Boolean(speeds?.length);
  const missing = !draftModel || !allEfforts.some((o) => o.reasoningEffort === draft?.reasoningEffort);
  const blocked = disabled || saving || Boolean(config?.readOnly);
  const effortIndex = Math.max(
    0,
    effortOptions.findIndex((o) => o.reasoningEffort === draft?.reasoningEffort),
  );
  const progress = effortOptions.length > 1 ? (effortIndex / (effortOptions.length - 1)) * 100 : 0;
  const configKey = JSON.stringify([config?.model, config?.reasoningEffort, config?.fastMode,
    config?.collaborationMode, config?.planSupported, config?.hasOverride, selectedModel?.defaultReasoningEffort]);
  const restoreDraft = () => {
    if (!config) return setDraft(null);
    const value = config.reasoningEffort || reasoningSliderValue(selectedModel, '');
    if (value !== 'persistent') previous.current.set(config.model, value);
    setDraft({
      model: config.model,
      reasoningEffort: value,
      fastMode: config.fastMode,
      ...(config.planSupported ? { collaborationMode: config.collaborationMode || 'default' } : {}),
    });
  };
  useEffect(() => {
    drag.current = null;
    restoreDraft();
    if (!config) setOpen(false);
  }, [configKey]);
  useEffect(() => {
    if (!open) {
      setPanel(null);
      setNotice('');
      setError('');
      drag.current = null;
      restoreDraft();
      return;
    }
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const run = async (action: () => Promise<unknown>, message: string) => {
    if (saving) return;
    setError('');
    setNotice('');
    setSaving(true);
    try {
      await action();
      setNotice(message);
      setPanel(null);
    } catch (e) {
      restoreDraft();
      setError(friendlyError(e));
    } finally {
      setSaving(false);
    }
  };
  const save = (next: ModelConfigDraft) => {
    if (
      blocked ||
      !config?.models.some(
        (m) =>
          m.model === next.model &&
          m.supportedReasoningEfforts.some((e) => e.reasoningEffort === next.reasoningEffort),
      )
    )
      return;
    setDraft(next);
    void run(
      () => onSave(next),
      config.appliesOnSend
        ? t('已保存，从下一条消息生效', 'Saved for your next message')
        : t('已保存', 'Saved'),
    );
  };
  const reset = () => {
    if (onReset && !disabled)
      void run(onReset, t('模型和强度已跟随电脑端', 'Model and effort now follow Desktop'));
  };
  const openDesktop = () => {
    if (onOpenDesktop)
      void run(async () => {
        await onOpenDesktop();
        setOpen(false);
      }, '');
  };
  const modeLabel = persistent
    ? t('持续', 'Persistent')
    : plan || managedPlan
      ? t('计划', 'Plan')
      : config?.collaborationMode === 'default' || config?.planSupported
        ? t('普通', 'Normal')
        : t('模式', 'Mode');
  const chooseMode = (mode: 'default' | 'plan' | 'persistent') => {
    if (!draft || !draftModel || blocked) return;
    if (
      (mode === 'persistent' && !persistentAvailable) ||
      managedPlan ||
      (mode === 'plan' && !config?.planSupported)
    ) {
      setPanel('mode');
      return;
    }
    const normal = reasoningSliderValue(draftModel, previous.current.get(draft.model) || '');
    const effort =
      mode === 'persistent'
        ? 'persistent'
        : normal === 'persistent'
          ? effortOptions[0]?.reasoningEffort
          : normal;
    if (effort)
      save({
        ...draft,
        reasoningEffort: effort,
        ...(config?.planSupported ? { collaborationMode: mode === 'plan' ? 'plan' : 'default' } : {}),
      });
  };
  const effortAt = (index: number) => effortOptions[index]?.reasoningEffort;
  const position = (event: SliderPointer<HTMLInputElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    // The two end stops are inset by half the 42px thumb.
    const x = (event.clientX - bounds.left - 21) / Math.max(1, bounds.width - 42);
    return Math.round(Math.max(0, Math.min(1,x)) * (effortOptions.length - 1));
  };
  const commitEffort = (index: number) => {
    const value = effortAt(index);
    if (!draft || !value) return;
    if (value === config?.reasoningEffort && draft.model === config?.model) return restoreDraft();
    save({ ...draft, reasoningEffort: value });
  };
  const pending = loading && !config;
  const effortPending =
    pending ||
    Boolean(config?.source === 'desktop' && config.serviceTier === null && !config.reasoningEffort);
  const unavailable = hasSession && !config && !loading;
  const unknownModel = Boolean(config?.appliesOnSend && !config.model);
  const displayModel =
    selectedModel?.displayName ||
    config?.model ||
    (unknownModel
      ? t('选择模型', 'Select model')
      : unavailable
        ? t('模型读取失败', 'Model unavailable')
        : t('自动选择', 'Automatic'));
  return (
    <div className={`model-config${open ? ' open' : ''}`} ref={rootRef}>
      <button
        className="model-config-summary"
        type="button"
        disabled={
          loading ||
          (Boolean(config?.readOnly) && !config?.appliesOnSend && !onRefresh && !config?.unavailableReason) ||
          (!config && !(unavailable && onRefresh))
        }
        onClick={() =>
          config?.unavailableReason
            ? setOpen((current) => !current)
            : unavailable || (config?.readOnly && !config?.appliesOnSend)
              ? onRefresh?.()
              : setOpen((current) => !current)
        }
        aria-expanded={open}
        aria-busy={pending}
        aria-label={pending ? t('正在读取模型和思考强度', 'Loading model and reasoning effort') : undefined}
        title={
          config?.unavailableReason
            ? friendlyError(new Error(config.unavailableReason))
            : config?.appliesOnSend
              ? t(
                  '模型与思考强度将在发送下一条消息时生效',
                  'Model and reasoning effort apply when you send the next message',
                )
              : config?.source === 'persisted'
                ? t(
                    '上次保存的模型设置；点击重新读取实时设置',
                    'Last saved model settings; click to retry reading live settings',
                  )
                : config?.readOnly
                  ? t('完整设置暂不可用；点击重新读取', 'Full settings are unavailable; click to retry')
                  : unavailable
                    ? t('重新读取当前模型', 'Retry reading the current model')
                    : disabled
                      ? t('会话执行中，结束后可修改', 'Wait for the turn to finish')
                      : t('配置后续轮次', 'Configure subsequent turns')
        }
      >
        {pending ? (
          <i className="model-config-placeholder" aria-hidden="true" />
        ) : (
          <>
            <span className="model-config-model">{displayModel}</span>
            {!effortPending && (
              <span className="model-config-effort">
                {config?.collaborationMode === 'plan' && t('计划 · ', 'Plan · ')}
                {unavailable
                  ? t('点击重试', 'Retry')
                  : config?.reasoningEffort
                    ? reasoningEffortLabel(config.reasoningEffort)
                    : config?.appliesOnSend
                      ? t('思考未知', 'Unknown reasoning')
                      : t('默认思考', 'Default reasoning')}
              </span>
            )}
            {(config?.fastMode || (!hasSpeed && config?.lastSavedFastMode)) && (
              <span
                className={`fast${config.lastSavedFastMode ? '' : ' active'}`}
                aria-label={
                  config.lastSavedFastMode
                    ? t('上次记录为快速模式', 'Last saved speed was Fast')
                    : t('快速模式', 'Fast mode')
                }
                title={
                  config.lastSavedFastMode
                    ? t('上次记录为快速模式', 'Last saved speed was Fast')
                    : t('快速模式', 'Fast mode')
                }
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M11.2 1.8 4.7 10h4.8l-.8 8.2 6.6-9.6h-4.8l.7-6.8Z" />
                </svg>
              </span>
            )}
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m4 6 4 4 4-4" />
            </svg>
          </>
        )}
      </button>
      {open && config?.unavailableReason && (
        <div className="model-config-popover">
          {onOpenDesktop && (
            <button type="button" onClick={openDesktop}>
              {t('在电脑端打开', 'Open on desktop')}
            </button>
          )}
          <p className="model-config-hint" role="status">
            {friendlyError(new Error(config.unavailableReason))}
          </p>
          {onRefresh && <button type="button" disabled={saving || loading}
            onClick={() => { setOpen(false); onRefresh(); }}>{t('重新检测可用设置', 'Refresh available controls')}</button>}
          {config.hasOverride && onReset && (
            <button type="button" disabled={disabled || saving} onClick={reset}>
              {t('跟随电脑端', 'Follow computer')}
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {open && draft && config && !config.unavailableReason && (
        <div className="model-config-popover">
          <div className="model-compact-head">
            <button
              className={`model-fast-button${draft.fastMode ? ' active' : ''}`}
              type="button"
              aria-label={t('回答速度', 'Response speed')}
              aria-pressed={draft.fastMode}
              aria-expanded={panel === 'speed'}
              disabled={saving}
              onClick={() => setPanel(panel === 'speed' ? null : 'speed')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m13.3 2.5-8 10h5.9l-1 9 8.5-12h-6.1l.7-7Z" />
              </svg>
            </button>
            <div className="model-cap">
              <button
                type="button"
                className="mode-title"
                aria-expanded={panel === 'mode'}
                onClick={() => setPanel(panel === 'mode' ? null : 'mode')}
                aria-label={t('切换对话模式', 'Change conversation mode') + ' · ' + modeLabel}
              >
                {plan || managedPlan ? t('计划 · ', 'Plan · ') : ''}
                {missing ? t('选择模型', 'Select model') : reasoningEffortLabel(draft.reasoningEffort)}
              </button>
              <CustomSelect
                className="model-config-model-select"
                value={draft.model}
                disabled={blocked || !config.models.length}
                ariaLabel={t('选择模型', 'Select model')}
                triggerContent={
                  draftModel?.displayName?.replace(/-Astra$/i, ' Astra') ||
                  draft.model ||
                  t('选择模型', 'Select model')
                }
                options={config.models.map((model) => ({
                  value: model.model,
                  label: model.displayName,
                  description: model.description,
                }))}
                onChange={(value) => {
                  const nextModel = config.models.find((m) => m.model === value);
                  if (!nextModel) return;
                  const effort = reasoningSliderValue(nextModel, draft.reasoningEffort);
                  if (persistent && effort !== 'persistent') {
                    setError(
                      t('请先退出持续模式，再选择该模型。', 'Exit Persistent before choosing this model.'),
                    );
                    return;
                  }
                  save({
                    ...draft,
                    model: value,
                    reasoningEffort: effort,
                    fastMode: draft.fastMode && fastTierAvailable(nextModel),
                  });
                }}
              />
            </div>
            <button
              className="model-reset"
              type="button"
              disabled={saving || disabled}
              aria-label={config.hasOverride ? t('跟随电脑端', 'Follow computer') : t('重新读取', 'Refresh')}
              title={config.hasOverride ? t('跟随电脑端', 'Follow computer') : t('重新读取', 'Refresh')}
              onClick={() => {
                if (config.hasOverride && onReset) reset();
                else {
                  setNotice(t('正在刷新…', 'Refreshing…'));
                  onRefresh?.();
                  setOpen(false);
                }
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 4v6h6M3.4 10a9 9 0 1 1 .7 6" />
              </svg>
            </button>
          </div>
          {draftModel && (
            <div className="model-track">
              {persistent && persistentAvailable ? (
                <button
                  type="button"
                  className="persistent-track"
                  disabled={blocked || managedPlan}
                  onClick={() => chooseMode('default')}
                >
                  {t('持续模式 · 点击退出', 'Persistent · Tap to exit')}
                </button>
              ) : !missing && effortOptions.length > 0 ? (
                <label className="model-reasoning-slider">
                  <input
                    type="range"
                    min="0"
                    max={effortOptions.length - 1}
                    step="1"
                    value={effortIndex}
                    aria-label={t('思考强度', 'Reasoning effort')}
                    aria-valuetext={reasoningEffortLabel(draft.reasoningEffort)}
                    style={{ '--reasoning-progress': progress + '%' } as CSSProperties}
                    disabled={blocked || effortOptions.length < 2}
                    onPointerDown={(e) => {
                      if (!e.isPrimary || e.button !== 0 || blocked) return;
                      e.preventDefault();
                      drag.current = e.pointerId;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDraft({...draft,reasoningEffort:effortAt(position(e))});
                    }}
                    onPointerMove={(e) => {
                      if (drag.current !== e.pointerId) return;
                      const reasoningEffort=effortAt(position(e));
                      if (reasoningEffort!==draft.reasoningEffort) setDraft({...draft,reasoningEffort});
                    }}
                    onLostPointerCapture={(e) => {
                      if (drag.current !== e.pointerId) return;
                      drag.current = null;
                      restoreDraft();
                    }}
                    onPointerUp={(e) => {
                      if (drag.current === e.pointerId) {
                        drag.current = null;
                        commitEffort(position(e));
                      }
                    }}
                    onChange={(e) => {
                      if (drag.current === null) commitEffort(Number(e.target.value));
                    }}
                  />
                  <span className="model-reasoning-dots" aria-hidden="true">
                    {effortOptions.map((o, i) => (
                      <i
                        key={o.reasoningEffort}
                        className={i === effortIndex ? 'current' : i < effortIndex ? 'active' : ''}
                      />
                    ))}
                  </span>
                </label>
              ) : (
                <div className="effort-recover">
                  {effortOptions.map((o) => (
                    <button
                      key={o.reasoningEffort}
                      type="button"
                      disabled={blocked}
                      onClick={() => save({ ...draft, reasoningEffort: o.reasoningEffort })}
                    >
                      {reasoningEffortLabel(o.reasoningEffort)}
                    </button>
                  ))}
                </div>
              )}
              <button
                className="model-infinity"
                type="button"
                aria-label={t('持续模式', 'Persistent mode')}
                aria-pressed={persistent}
                disabled={saving}
                onClick={() => {
                  if (!persistentAvailable || managedPlan || blocked)
                    setPanel(panel === 'mode' ? null : 'mode');
                  else chooseMode(persistent ? 'default' : 'persistent');
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 12C9 8.8 7.7 7.5 5.7 7.5a4.5 4.5 0 0 0 0 9c4.3 0 8.3-9 12.6-9a4.5 4.5 0 0 1 0 9c-2 0-3.3-1.3-6.3-4.5Z" />
                </svg>
              </button>
            </div>
          )}
          {panel === 'speed' && (
            <div className="model-panel">
              <strong>{t('回答速度', 'Response speed')}</strong>
              {hasSpeed && onSpeed && !missing ? (
                <>
                  <div className="mode-buttons">
                    {speeds!.map((speed) => (
                      <button
                        type="button"
                        key={speed}
                        disabled={saving || disabled}
                        onClick={() =>
                          void run(
                            async () => {
                              await onSpeed(speed);
                              setLastSpeed(speed);
                            },
                            t('下一轮速度已设为', 'Next turn speed · ') + speedNames[speed],
                          )
                        }
                      >
                        {speedNames[speed]}
                      </button>
                    ))}
                  </div>
                  <span>
                    {lastSpeed
                      ? t('上次设置为', 'Last set to ') + speedNames[lastSpeed]
                      : t('直接设置电脑端下一轮速度', 'Sets the next turn on Desktop')}
                  </span>
                </>
              ) : config.fastModeSupported !== false && fastTierAvailable(draftModel) ? (
                <div className="mode-buttons">
                  {[false, true].map((fastMode) => (
                    <button
                      type="button"
                      key={String(fastMode)}
                      disabled={blocked || missing}
                      aria-pressed={fastMode === draft.fastMode}
                      onClick={() => save({ ...draft, fastMode })}
                    >
                      {fastMode ? speedNames.fast : speedNames.standard}
                    </button>
                  ))}
                </div>
              ) : (
                t('此连接未开放速度设置。', 'This connection does not expose speed controls.')
              )}
            </div>
          )}
          {panel === 'mode' && (
            <div className="model-panel">
              <strong>
                {t('对话模式', 'Conversation mode')} · {modeLabel}
              </strong>
              {(config.planSupported || persistentAvailable) && !managedPlan && draftModel && (
                <div className="mode-buttons">
                  {(['default', 'plan', 'persistent'] as const).map((mode) =>
                    (mode === 'plan' && !config.planSupported) ||
                    (mode === 'persistent' && !persistentAvailable) ? null : (
                      <button
                        key={mode}
                        type="button"
                        disabled={blocked}
                        aria-pressed={
                          mode === 'persistent' ? persistent : mode === 'plan' ? plan : !plan && !persistent
                        }
                        onClick={() => chooseMode(mode)}
                      >
                        {mode === 'persistent'
                          ? t('持续', 'Persistent')
                          : mode === 'plan'
                            ? t('计划', 'Plan')
                            : t('普通', 'Normal')}
                      </button>
                    ),
                  )}
                </div>
              )}
              {(!config.planSupported || !persistentAvailable || managedPlan) && (
                <>
                  <span>
                    {config.appliesOnSend && !config.planSupported && !persistentAvailable
                      ? t('当前桌面接口未开放已有会话的计划和持续模式。请在电脑端切换，或新建会话时选择。',
                          'Desktop does not expose Plan or Persistent for this chat. Switch on Desktop or choose a mode in a new chat.')
                      : config.appliesOnSend
                      ? t(
                          '此连接未开放全部模式。可在电脑端切换，或在手机新建会话时选择首轮模式。',
                          'Some modes require Desktop. You can also select a first-turn mode in a new chat.',
                        )
                      : t('仅显示当前模型可用的模式。', 'Only supported modes are shown.')}
                  </span>
                  {onOpenDesktop && (
                    <button type="button" className="model-link" onClick={openDesktop}>
                      {t('在电脑端打开此会话', 'Open this conversation on Desktop')}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {!missing && onRefresh && (panel === 'mode' || panel === 'speed') && (
            <button type="button" className="model-link" disabled={saving || loading}
              onClick={() => { setOpen(false); onRefresh(); }}>{t('重新检测可用设置', 'Refresh available controls')}</button>
          )}
          {missing && (
            <div className="model-panel">
              <span>
                {!config.models.length
                  ? t('模型列表暂不可用。', 'The model list is unavailable.')
                  : !draftModel
                    ? t(
                        '当前模型不在可选列表中，请重试或选择其他模型。',
                        'Current model is missing from the list. Retry or select a model.',
                      )
                    : t('当前强度不可用，请重新选择。', 'Choose a supported effort.')}
              </span>
              {onRefresh && (
                <button
                  type="button"
                  className="model-link"
                  onClick={() => {
                    setOpen(false);
                    onRefresh();
                  }}
                >
                  {t('重试读取', 'Retry loading')}
                </button>
              )}
            </div>
          )}
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            (disabled || saving || notice) && (
              <p className="model-config-hint" role="status">
                {disabled
                  ? t('任务结束后可调整', 'Wait for this turn to finish')
                  : saving
                    ? t('正在保存…', 'Saving…')
                    : notice}
              </p>
            )
          )}
        </div>
      )}
    </div>
  );
}
