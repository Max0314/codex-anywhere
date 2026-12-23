import { Component, Suspense, type ReactNode } from 'react';
import { t } from './i18n';

// Keep the shell, composer and other panes mounted if a deferred module
// disappears during a rolling upgrade. React.lazy caches rejections.
export class ChunkBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {
    window.dispatchEvent(new window.Event('ca:chunk-failed'));
  }
  render() {
    if (!this.state.failed) return <Suspense fallback={this.props.fallback}>{this.props.children}</Suspense>;
    return <div role="alert" className="chunk-recovery">
      <span>{t('这部分内容未能加载。请先保存草稿。', 'Could not load this section. Save any drafts before refreshing.')}</span>
      <button type="button" onClick={() => location.reload()}>{t('刷新页面', 'Refresh page')}</button>
    </div>;
  }
}
