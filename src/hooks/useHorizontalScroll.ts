import { useCallback, useEffect, useRef, useState } from 'react';

export function useHorizontalScroll(itemCount: number) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const dragState = useRef({
    active: false,
    didDrag: false,
    startX: 0,
    startScrollLeft: 0,
  });

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(maxScroll > 4 && el.scrollLeft < maxScroll - 4);
  }, []);

  useEffect(() => {
    updateScrollState();
    const el = scrollRef.current;
    if (!el) return;

    const handleScroll = () => updateScrollState();
    el.addEventListener('scroll', handleScroll, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updateScrollState());
      ro.observe(el);
    }
    window.addEventListener('resize', updateScrollState);

    return () => {
      el.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', updateScrollState);
      ro?.disconnect();
    };
  }, [itemCount, updateScrollState]);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const state = dragState.current;
      const el = scrollRef.current;
      if (!state.active || !el) return;
      const dx = e.pageX - state.startX;
      if (Math.abs(dx) > 6) {
        state.didDrag = true;
      }
      if (state.didDrag) {
        e.preventDefault();
        el.scrollLeft = state.startScrollLeft - dx * 1.25;
      }
    };

    const onMouseUp = () => {
      if (!dragState.current.active) return;
      dragState.current.active = false;
      setIsDragging(false);
      if (dragState.current.didDrag) {
        window.setTimeout(() => {
          dragState.current.didDrag = false;
        }, 50);
      }
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea')) return;
    const el = scrollRef.current;
    if (!el) return;

    dragState.current = {
      active: true,
      didDrag: false,
      startX: e.pageX,
      startScrollLeft: el.scrollLeft,
    };
    setIsDragging(true);
  }, []);

  const handleClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (dragState.current.didDrag) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const scrollLeft = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const step = Math.max(300, Math.round(el.clientWidth * 0.75));
    el.scrollBy({ left: -step, behavior: 'smooth' });
  }, []);

  const scrollRight = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const step = Math.max(300, Math.round(el.clientWidth * 0.75));
    el.scrollBy({ left: step, behavior: 'smooth' });
  }, []);

  return {
    scrollRef,
    canScrollLeft,
    canScrollRight,
    isDragging,
    scrollLeft,
    scrollRight,
    containerHandlers: {
      onMouseDown: handleMouseDown,
      onClickCapture: handleClickCapture,
      onDragStart: (e: React.DragEvent) => e.preventDefault(),
    },
  };
}
