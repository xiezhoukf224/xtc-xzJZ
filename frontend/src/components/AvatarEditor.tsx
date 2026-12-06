import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button, Modal } from './ui';

const OUTPUT_SIZE = 512;
const MAX_INPUT = 12 * 1024 * 1024;

type Point = { x: number; y: number };
type DragState = { pointerId: number; startX: number; startY: number; baseX: number; baseY: number };

function clampOffset(x: number, y: number, width: number, height: number, cropSize: number): Point {
  return {
    x: Math.min(0, Math.max(cropSize - width, x)),
    y: Math.min(0, Math.max(cropSize - height, y)),
  };
}

export default function AvatarEditor({ open, file, busy = false, onClose, onSave }: {
  open: boolean;
  file: File | null;
  busy?: boolean;
  onClose: () => void;
  onSave: (blob: Blob) => Promise<void> | void;
}) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [src, setSrc] = useState('');
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const [cropSize, setCropSize] = useState(300);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const cropRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);

  useEffect(() => {
    if (!open || !file) {
      setImage(null);
      setSrc('');
      setError('');
      return;
    }
    if (file.size > MAX_INPUT) {
      setError('原图不能超过 12MB');
      return;
    }
    if (!/^image\/(png|jpeg)$/.test(file.type)) {
      setError('只支持 JPG / PNG 图片');
      return;
    }

    const url = URL.createObjectURL(file);
    setSrc(url);
    setError('');
    setImage(null);
    setZoom(1);
    const next = new Image();
    next.onload = () => setImage(next);
    next.onerror = () => {
      setError('图片读取失败，请换一张 JPG / PNG');
      URL.revokeObjectURL(url);
    };
    next.src = url;
    return () => {
      next.onload = null;
      next.onerror = null;
      URL.revokeObjectURL(url);
    };
  }, [open, file]);

  useEffect(() => {
    if (!open) return;
    const element = cropRef.current;
    if (!element) return;
    const measure = () => setCropSize(Math.max(120, Math.round(element.clientWidth || 300)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, image]);

  const scale = useMemo(() => {
    if (!image) return 1;
    return Math.max(cropSize / image.naturalWidth, cropSize / image.naturalHeight) * zoom;
  }, [image, cropSize, zoom]);
  const displayWidth = image ? image.naturalWidth * scale : 0;
  const displayHeight = image ? image.naturalHeight * scale : 0;

  useEffect(() => {
    if (!image) return;
    const nextScale = Math.max(cropSize / image.naturalWidth, cropSize / image.naturalHeight);
    const width = image.naturalWidth * nextScale;
    const height = image.naturalHeight * nextScale;
    setOffset({ x: (cropSize - width) / 2, y: (cropSize - height) / 2 });
  }, [image, cropSize]);

  function changeZoom(nextZoom: number) {
    if (!image) return;
    const oldScale = Math.max(cropSize / image.naturalWidth, cropSize / image.naturalHeight) * zoom;
    const center = cropSize / 2;
    const imageX = (center - offset.x) / oldScale;
    const imageY = (center - offset.y) / oldScale;
    const nextScale = Math.max(cropSize / image.naturalWidth, cropSize / image.naturalHeight) * nextZoom;
    const nextWidth = image.naturalWidth * nextScale;
    const nextHeight = image.naturalHeight * nextScale;
    setOffset(clampOffset(center - imageX * nextScale, center - imageY * nextScale, nextWidth, nextHeight, cropSize));
    setZoom(nextZoom);
  }

  function reset() {
    if (!image) return;
    setZoom(1);
    const nextScale = Math.max(cropSize / image.naturalWidth, cropSize / image.naturalHeight);
    const width = image.naturalWidth * nextScale;
    const height = image.naturalHeight * nextScale;
    setOffset({ x: (cropSize - width) / 2, y: (cropSize - height) / 2 });
  }

  function pointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!image || busy) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    };
    setDragging(true);
  }

  function pointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !image) return;
    setOffset(clampOffset(
      drag.baseX + event.clientX - drag.startX,
      drag.baseY + event.clientY - drag.startY,
      displayWidth,
      displayHeight,
      cropSize,
    ));
  }

  function pointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  }

  async function save() {
    if (!image || !cropSize) return;
    setError('');
    const canvas = document.createElement('canvas');
    canvas.width = OUTPUT_SIZE;
    canvas.height = OUTPUT_SIZE;
    const context = canvas.getContext('2d');
    if (!context) {
      setError('浏览器不支持生成头像');
      return;
    }
    const ratio = OUTPUT_SIZE / cropSize;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
    context.drawImage(
      image,
      offset.x * ratio,
      offset.y * ratio,
      displayWidth * ratio,
      displayHeight * ratio,
    );
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) {
      setError('生成头像失败，请重试');
      return;
    }
    try {
      await onSave(blob);
    } catch (saveError: any) {
      setError(saveError?.message || '头像保存失败，请重试');
    }
  }

  return <Modal
    open={open}
    onClose={() => { if (!busy) onClose(); }}
    closeable={!busy}
    size="sm"
    title="调整头像"
    description="拖动图片调整位置，滑动缩放；保存后会裁剪成 512×512 的头像。"
    footer={<>
      <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
      <Button onClick={save} loading={busy} disabled={!image || !!error || busy}>保存头像</Button>
    </>}
  >
    <div className="avatar-editor">
      <div
        ref={cropRef}
        className={'avatar-crop' + (dragging ? ' dragging' : '')}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
        role="img"
        aria-label="头像裁剪区域，拖动调整位置"
      >
        {src && <img src={src} alt="" draggable={false} style={{ width: displayWidth, height: displayHeight, transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }} />}
        <span className="avatar-crop-mask" aria-hidden="true" />
        {!src && <span className="avatar-crop-loading">正在读取图片…</span>}
      </div>
      <label className="avatar-zoom">
        <span>缩放</span>
        <input
          type="range"
          min="1"
          max="3"
          step="0.01"
          value={zoom}
          onChange={(event) => changeZoom(Number(event.target.value))}
          disabled={!image || busy}
          aria-label="头像缩放"
        />
        <strong>{Math.round(zoom * 100)}%</strong>
      </label>
      <div className="action-row">
        <Button variant="ghost" size="sm" onClick={reset} disabled={!image || busy}><RotateCcw size={16} />重置</Button>
      </div>
      <p className="muted avatar-editor-hint">支持 JPG / PNG，原图不超过 12MB；保存时会生成 512×512 的 JPEG。</p>
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
  </Modal>;
}
