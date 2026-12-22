import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from './i18n';
import { MediaIcon } from './media-icon';

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

// Keep the controls outside the native video layer on Mi Browser. The same
// media element and continuous timeline handle playback and seeks.
export function InlineVideoControls({ player }: { player: RefObject<HTMLMediaElement | null> }) {
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [paused, setPaused] = useState(true);
  const [target, setTarget] = useState<number>();
  const dragging = useRef(false);
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    function sync() {
      if (!video) return;
      setTime(Math.floor(video.currentTime));
      setDuration(Number.isFinite(video.duration) ? video.duration : 0);
      setPaused(video.paused);
    }
    sync();
    const events = ['timeupdate', 'durationchange', 'pause', 'play', 'ended'];
    events.forEach(name => video.addEventListener(name, sync));
    return () => events.forEach(name => video.removeEventListener(name, sync));
  }, [player]);
  const timeText = clock(target ?? time);
  return <div className="inline-video-controls">
    <button type="button" aria-label={paused ? t('播放','Play') : t('暂停','Pause')}
      onClick={() => toggleVideo(player.current)}>
      <MediaIcon kind={paused ? 'play' : 'pause'} />
    </button>
    <span>{timeText}</span>
    <input type="range" aria-label={t('播放进度','Playback position')} aria-valuetext={timeText}
      disabled={!duration} min={0} max={duration || 1} step={0.1} value={target ?? time}
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
      }}
      onChange={e => {
        const input = e.currentTarget;
        if (dragging.current) setTarget(input.valueAsNumber);
        else if (player.current) player.current.currentTime = input.valueAsNumber;
      }}
      onPointerUp={e => {
        if (player.current) player.current.currentTime = e.currentTarget.valueAsNumber;
        setTarget(undefined);
      }}
      onLostPointerCapture={() => {
        dragging.current = false;
        setTarget(undefined);
      }} />
    <span>{duration ? clock(duration) : '–:––'}</span>
  </div>;
}

export function toggleVideo(video: HTMLMediaElement | null) {
  if (!video) return;
  if (video.paused) void video.play().catch(() => {});
  else video.pause();
}
