/**
 * viewport.ts: pan and zoom for the tech tree graph. Drag pans, wheel and
 * pinch zoom around the pointer. Content lives in `world`, which receives a
 * CSS transform; `frame` is the clipping viewport.
 */

export interface ViewportOptions {
  minScale?: number;
  maxScale?: number;
  onChange?: (scale: number) => void;
}

export class Viewport {
  scale = 1;
  x = 0;
  y = 0;
  private readonly minScale: number;
  private readonly maxScale: number;
  private pointers = new Map<number, { x: number; y: number }>();
  private dragMoved = false;
  private lastPinch = 0;
  private contentW = 1;
  private contentH = 1;
  private readonly cleanups: Array<() => void> = [];

  constructor(
    readonly frame: HTMLElement,
    readonly world: HTMLElement,
    private readonly options: ViewportOptions = {},
  ) {
    this.minScale = options.minScale ?? 0.12;
    this.maxScale = options.maxScale ?? 1.6;
    this.bind();
  }

  setContentSize(w: number, h: number): void {
    this.contentW = w;
    this.contentH = h;
  }

  /** True when the last pointer gesture moved far enough to count as a drag, not a click. */
  wasDrag(): boolean {
    return this.dragMoved;
  }

  private apply(): void {
    this.world.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
    this.options.onChange?.(this.scale);
  }

  setView(scale: number, x: number, y: number): void {
    this.scale = Math.min(this.maxScale, Math.max(this.minScale, scale));
    this.x = x;
    this.y = y;
    this.clampPan();
    this.apply();
  }

  /** Keep some of the content on screen so the graph cannot be lost. */
  private clampPan(): void {
    const fw = this.frame.clientWidth;
    const fh = this.frame.clientHeight;
    const cw = this.contentW * this.scale;
    const ch = this.contentH * this.scale;
    const margin = 80;
    this.x = Math.min(fw - margin, Math.max(margin - cw, this.x));
    this.y = Math.min(fh - margin, Math.max(margin - ch, this.y));
  }

  zoomAt(factor: number, cx: number, cy: number): void {
    const next = Math.min(this.maxScale, Math.max(this.minScale, this.scale * factor));
    const k = next / this.scale;
    this.x = cx - (cx - this.x) * k;
    this.y = cy - (cy - this.y) * k;
    this.scale = next;
    this.clampPan();
    this.apply();
  }

  zoomBy(factor: number): void {
    this.zoomAt(factor, this.frame.clientWidth / 2, this.frame.clientHeight / 2);
  }

  fitScale(padding = 24): number {
    const fw = Math.max(1, this.frame.clientWidth - padding * 2);
    const fh = Math.max(1, this.frame.clientHeight - padding * 2);
    return Math.min(fw / this.contentW, fh / this.contentH);
  }

  fit(padding = 24): void {
    const s = Math.min(this.maxScale, Math.max(this.minScale, this.fitScale(padding)));
    const x = (this.frame.clientWidth - this.contentW * s) / 2;
    const y = (this.frame.clientHeight - this.contentH * s) / 2;
    this.setView(s, x, Math.max(padding / 2, y));
  }

  /** Center a world-space rectangle in the frame, optionally changing zoom. */
  centerOn(wx: number, wy: number, scale = this.scale): void {
    const s = Math.min(this.maxScale, Math.max(this.minScale, scale));
    this.setView(s, this.frame.clientWidth / 2 - wx * s, this.frame.clientHeight / 2 - wy * s);
  }

  /** Pan the minimum amount needed to bring a world rectangle fully into view. */
  reveal(wx: number, wy: number, w: number, h: number, pad = 40): void {
    const fw = this.frame.clientWidth;
    const fh = this.frame.clientHeight;
    const left = wx * this.scale + this.x;
    const top = wy * this.scale + this.y;
    const right = left + w * this.scale;
    const bottom = top + h * this.scale;
    let dx = 0;
    let dy = 0;
    if (left < pad) dx = pad - left;
    else if (right > fw - pad) dx = fw - pad - right;
    if (top < pad) dy = pad - top;
    else if (bottom > fh - pad) dy = fh - pad - bottom;
    if (dx || dy) this.setView(this.scale, this.x + dx, this.y + dy);
  }

  private bind(): void {
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      handler: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ): void => {
      this.frame.addEventListener(type, handler as EventListener, opts);
      this.cleanups.push(() => this.frame.removeEventListener(type, handler as EventListener));
    };

    // Belt and braces for browsers without overflow: clip.
    on('scroll', () => {
      this.frame.scrollTop = 0;
      this.frame.scrollLeft = 0;
    });

    on('wheel', (e) => {
      e.preventDefault();
      const rect = this.frame.getBoundingClientRect();
      const delta = e.ctrlKey ? e.deltaY * 0.01 : e.deltaY * 0.0016;
      this.zoomAt(Math.exp(-delta), e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });

    let startX = 0;
    let startY = 0;
    on('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('.tt-controls')) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) {
        this.dragMoved = false;
        startX = e.clientX;
        startY = e.clientY;
      }
      if (this.pointers.size === 2) {
        this.lastPinch = this.pinchDistance();
        this.dragMoved = true;
      }
    });
    on('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const rect = this.frame.getBoundingClientRect();
      if (this.pointers.size === 1) {
        if (!this.dragMoved && Math.hypot(e.clientX - startX, e.clientY - startY) > 5) {
          this.dragMoved = true;
          try { this.frame.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
          this.frame.classList.add('is-panning');
        }
        if (this.dragMoved) {
          this.x += e.clientX - prev.x;
          this.y += e.clientY - prev.y;
          this.clampPan();
          this.apply();
        }
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      } else if (this.pointers.size === 2) {
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const dist = this.pinchDistance();
        if (this.lastPinch > 0 && dist > 0) {
          const [a, b] = [...this.pointers.values()];
          this.zoomAt(dist / this.lastPinch, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top);
        }
        this.lastPinch = dist;
      }
    });
    const end = (e: PointerEvent): void => {
      this.pointers.delete(e.pointerId);
      this.frame.classList.remove('is-panning');
      if (this.pointers.size < 2) this.lastPinch = 0;
    };
    on('pointerup', end);
    on('pointercancel', end);
  }

  private pinchDistance(): number {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  destroy(): void {
    this.cleanups.forEach((fn) => fn());
    this.cleanups.length = 0;
  }
}
