export function resetCardTransform(cardEl, leftBadge, rightBadge, instant = false) {
  if (!cardEl) return;
  if (instant) {
    cardEl.classList.remove('spring-back', 'btn-fly-out', 'swiping-left', 'swiping-right');
    cardEl.style.transition = 'none';
    cardEl.style.transform = '';
    cardEl.style.opacity = '1';
    void cardEl.offsetWidth;
    cardEl.style.transition = '';
  } else {
    cardEl.classList.remove('btn-fly-out', 'swiping-left', 'swiping-right');
    cardEl.classList.add('spring-back');
    cardEl.style.transform = '';
    cardEl.style.opacity = '1';
  }
  if (leftBadge) {
    leftBadge.style.opacity = '0';
    leftBadge.classList.remove('is-ready');
  }
  if (rightBadge) {
    rightBadge.style.opacity = '0';
    rightBadge.classList.remove('is-ready');
  }
}

export function bindCardGestures({
  cardEl,
  leftBadge,
  rightBadge,
  canSwipeJudge,
  onSwipeJudge,
  onSwipeDownUndo,
  onTapFlip,
  onTapCloze,
  onTapImage,
  haptic
}) {
  if (!cardEl) return;

  let tracking = false;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let dx = 0;
  let dy = 0;
  let gestureMode = null; // 'horizontal' | 'vertical' | null
  let suppressClickUntil = 0;

  const isInteractiveTarget = (target) => {
    if (!target || !target.closest) return false;
    return Boolean(target.closest('button, input, textarea, select, a, label'));
  };

  const handleTapAction = (target) => {
    const imgEl = target?.closest?.('.card-img');
    if (imgEl && imgEl.src) {
      onTapImage?.(imgEl.src);
      return;
    }
    const clozeEl = target?.closest?.('.cloze-blank');
    if (clozeEl && onTapCloze?.(clozeEl)) {
      return;
    }
    onTapFlip?.();
  };

  const onStart = (x, y, target) => {
    if (isInteractiveTarget(target)) return;
    tracking = true;
    startX = x;
    startY = y;
    startTime = Date.now();
    dx = 0;
    dy = 0;
    gestureMode = null;
    cardEl.classList.remove('spring-back', 'btn-fly-out');
  };

  const onMove = (x, y, preventDefaultFn) => {
    if (!tracking) return;
    dx = x - startX;
    dy = y - startY;

    if (!gestureMode) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        if (canSwipeJudge?.()) {
          gestureMode = 'horizontal';
        } else {
          tracking = false;
          return;
        }
      } else if (dy > 16 && Math.abs(dy) > Math.abs(dx) * 1.3) {
        gestureMode = 'vertical';
      } else {
        return;
      }
    }

    if (gestureMode === 'horizontal') {
      preventDefaultFn?.();
      const rot = Math.max(-16, Math.min(16, dx * 0.045));
      cardEl.style.transform = `translate3d(${dx}px, ${dy * 0.12}px, 0) rotate(${rot}deg)`;
      const ratio = Math.min(1, Math.abs(dx) / 96);
      const isRight = dx > 0;
      cardEl.classList.toggle('swiping-right', isRight && ratio > 0.15);
      cardEl.classList.toggle('swiping-left', !isRight && ratio > 0.15);
      if (rightBadge) {
        rightBadge.style.opacity = isRight ? String(ratio) : '0';
        rightBadge.classList.toggle('is-ready', isRight && Math.abs(dx) >= 84);
      }
      if (leftBadge) {
        leftBadge.style.opacity = !isRight ? String(ratio) : '0';
        leftBadge.classList.toggle('is-ready', !isRight && Math.abs(dx) >= 84);
      }
    }
  };

  const onEnd = (target, fromTouch = false) => {
    if (!tracking) return;
    tracking = false;
    const elapsed = Date.now() - startTime;

    if (gestureMode === 'horizontal') {
      suppressClickUntil = Date.now() + 300;
      const threshold = 84;
      if (Math.abs(dx) >= threshold && canSwipeJudge?.()) {
        const isRight = dx > 0;
        const dir = isRight ? 1 : -1;
        haptic?.(isRight ? 12 : 18);
        cardEl.classList.add('btn-fly-out');
        cardEl.style.transform = `translate3d(${dir * 460}px, 24px, 0) rotate(${dir * 16}deg)`;
        cardEl.style.opacity = '0.08';
        onSwipeJudge?.(isRight);
      } else {
        resetCardTransform(cardEl, leftBadge, rightBadge, false);
      }
      gestureMode = null;
      return;
    }

    if (gestureMode === 'vertical') {
      gestureMode = null;
      if (dy > 95 && Math.abs(dx) < 60 && elapsed < 600) {
        const scrollBody = target?.closest?.('.card-scroll-body');
        if (!scrollBody || scrollBody.scrollTop <= 0) {
          suppressClickUntil = Date.now() + 300;
          onSwipeDownUndo?.();
        }
      }
      return;
    }

    if (fromTouch && Math.hypot(dx, dy) < 12 && elapsed < 450) {
      suppressClickUntil = Date.now() + 350;
      handleTapAction(target);
    }
  };

  cardEl.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    onStart(t.clientX, t.clientY, e.target);
  }, { passive: true });

  cardEl.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    onMove(t.clientX, t.clientY, () => e.preventDefault());
  }, { passive: false });

  cardEl.addEventListener('touchend', (e) => onEnd(e.target, true));
  cardEl.addEventListener('touchcancel', () => {
    tracking = false;
    gestureMode = null;
    resetCardTransform(cardEl, leftBadge, rightBadge, false);
  });

  // Desktop click to flip / zoom / reveal cloze
  cardEl.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) return;
    if (isInteractiveTarget(e.target)) return;
    handleTapAction(e.target);
  });
}
