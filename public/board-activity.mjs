// A constant pixel speed gives short and wrapped headlines the same motion.
const speeds = {slow:40, normal:25, fast:14};

export function mountActivityScroll(root, previous, speed) {
  const millisecondsPerPixel=speeds[speed]??speeds.normal;
  const viewport = root.querySelector('#activity-feed');
  if (!viewport) return;
  const reel = viewport.firstElementChild;
  const list = reel.firstElementChild;
  const control = root.querySelector('.activity-motion');
  const motion = window.matchMedia('(prefers-reduced-motion: no-preference)');
  let paused = previous?.paused ?? false;
  let animation, repeat, lap = 0;

  function position() {
    return animation && lap ? (Number(animation.currentTime) / millisecondsPerPixel) % lap : 0;
  }

  function syncPlayback() {
    const label = paused ? '继续轮播' : '暂停轮播';
    control.setAttribute('aria-label', label);
    control.title = label;
    control.toggleAttribute('data-paused', paused);
    if (paused || document.hidden) animation?.pause();
    else animation?.play();
  }

  function layout() {
    const height = viewport.getBoundingClientRect().height;
    const enabled = motion.matches && height > 0 && list.getBoundingClientRect().height > height + 1;
    if (!enabled && document.activeElement === control) root.querySelector('.activity-link').focus({ preventScroll: true });
    control.hidden = !enabled;
    viewport.classList.toggle('is-looping', enabled);
    if (!enabled) {
      animation?.cancel();
      animation = undefined;
      repeat?.remove();
      repeat = undefined;
      lap = 0;
      return;
    }
    if (!repeat) {
      // Only the original list represents published records. The second copy fills the seam.
      repeat = list.cloneNode(true);
      repeat.setAttribute('aria-hidden', 'true');
      repeat.inert = true;
      reel.append(repeat);
    }

    const nextLap = reel.getBoundingClientRect().height;
    if (nextLap === lap) return;
    const duration = nextLap * millisecondsPerPixel;
    if (animation) {
      const fraction = position() / lap;
      animation.effect.updateTiming({ duration });
      animation.currentTime = fraction * duration;
    } else {
      animation = reel.animate(
        [{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }],
        { duration, iterations: Infinity, easing: 'linear' },
      );
      if (previous) {
        const row = Array.from(list.children).find(item => item.dataset.id === previous.anchor);
        const offset = row ? row.offsetTop + previous.inset : previous.position;
        animation.currentTime = (offset % nextLap) * millisecondsPerPixel;
        if (previous.controlFocused) control.focus({ preventScroll: true });
        previous = undefined;
      }
    }
    lap = nextLap;
    syncPlayback();
  }

  control.onclick = () => { paused = !paused; syncPlayback(); };
  const resize = new ResizeObserver(layout);
  resize.observe(viewport);
  resize.observe(list);
  motion.addEventListener('change', layout);
  document.addEventListener('visibilitychange', syncPlayback);
  layout();

  return () => {
    const offset = position();
    const row = Array.from(list.children).findLast(item => item.offsetTop <= offset);
    const saved = {
      paused, position: offset, anchor: row?.dataset.id, inset: offset - (row?.offsetTop ?? 0),
      controlFocused: document.activeElement === control,
    };
    resize.disconnect();
    motion.removeEventListener('change', layout);
    document.removeEventListener('visibilitychange', syncPlayback);
    animation?.cancel();
    return saved;
  };
}
