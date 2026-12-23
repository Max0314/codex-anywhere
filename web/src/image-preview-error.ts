import { t } from './i18n';

export function persistentPreviewFailure(error: unknown) {
  return error instanceof Error && /^(?:(?:local_image|generated_image|attachment)_(?:path_invalid|path_not_allowed|(?:preview_)?(?:not_found|too_large)|content_mismatch)$|(?:EPERM|EACCES)\b)/.test(error.message);
}

// Never render the connector's raw error, which can include a local path.
export function previewFailure(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (/^(?:local_image|generated_image|attachment)_path_invalid$/.test(code)) {
    return t('图片路径无效，请在原电脑确认。', 'Check the image path on the original computer.');
  }
  if (code === 'request_timeout') return t('图片加载超时，请重试。', 'Image load timed out. Try again.');
  if (/^(?:connector_offline|secure_channel_not_ready|连接未建立|连接已断开|Connection is not established|Connection closed)$/i.test(code)) {
    return t('电脑暂未连接，恢复后可重试。', 'The computer is offline. Retry when it reconnects.');
  }
  if (/^(?:(?:local_image|generated_image|attachment)_path_not_allowed|(?:EPERM|EACCES)\b)/.test(code)) {
    return t('这台电脑无法访问此图片。', 'This computer cannot access the image.');
  }
  if (/^(?:local_image|generated_image|attachment)_(?:preview_)?not_found$/.test(code)) {
    return t('图片不存在或无法读取，请在原电脑确认。', 'Check that the image is still available on the original computer.');
  }
  if (/^(?:local_image|generated_image|attachment)_(?:preview_)?too_large$/.test(code)) {
    return t('图片过大，无法预览。', 'This image is too large to preview.');
  }
  if (/^(?:local_image|generated_image|attachment)_content_mismatch$/.test(code)) {
    return t('无法识别图片格式。', 'Unrecognized image format.');
  }
  if (/^(?:local_image|generated_image|attachment)_file_changed$/.test(code)) {
    return t('图片已更改，请重新加载。', 'The image changed. Reload it.');
  }
  return t('图片暂时无法读取', 'Image temporarily unavailable');
}
