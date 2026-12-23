<script setup>
// 浮动面板窗口（V2 停靠系统）：标题栏拖动移动、右下角缩放、拖到左/右/底部停靠区松手即停靠、
// 双击标题栏或点「⇥」停靠回右侧。位置/尺寸直接写回 dockStore.dockState.floating（自动持久化）。
import { moveFloat, resizeFloat, bringFloatToFront, hitTestDock } from '../editor/dockStore.js';

const props = defineProps({
  win: { type: Object, required: true },
  title: { type: String, default: '' },
  active: { type: Boolean, default: false },
});
const emit = defineEmits(['focus', 'redock', 'dockto']);

let drag = null;

function onMove(e) {
  if (!drag) return;
  const dx = e.clientX - drag.x0;
  const dy = e.clientY - drag.y0;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  if (drag.mode === 'move') {
    moveFloat(props.win.panel, drag.ox + dx, drag.oy + dy);
    const hit = hitTestDock(e.clientX, e.clientY);
    const dock = hit.type === 'dock' ? hit.dock : '';
    if (dock) document.body.dataset.dockDrop = dock;
    else delete document.body.dataset.dockDrop;
  } else {
    resizeFloat(props.win.panel, drag.w + dx, drag.h + dy, drag.ox, drag.oy);
  }
}

function onUp(e) {
  window.removeEventListener('pointermove', onMove);
  document.body.classList.remove('dock-dragging');
  const d = drag;
  drag = null;
  if (!d) return;
  const dock = document.body.dataset.dockDrop || '';
  delete document.body.dataset.dockDrop;
  if (d.mode === 'move' && d.moved && dock) {
    const hit = hitTestDock(e.clientX, e.clientY);
    emit('dockto', hit.type === 'dock' ? hit.dock : dock);
  }
}

function beginDrag(mode, e) {
  if (e.button !== 0) return;
  if (mode === 'move' && e.target.closest('button')) return;
  emit('focus');
  e.preventDefault();
  drag = {
    mode,
    x0: e.clientX,
    y0: e.clientY,
    ox: props.win.x,
    oy: props.win.y,
    w: props.win.w,
    h: props.win.h,
    moved: false,
  };
  document.body.classList.add('dock-dragging');
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, { once: true });
}

function onFocus() {
  bringFloatToFront(props.win.panel);
  emit('focus');
}
</script>

<template>
  <div
    class="dock-float"
    :class="{ 'is-active': active }"
    :data-float-panel="win.panel"
    :style="{
      left: `${win.x}px`,
      top: `${win.y}px`,
      width: `${win.w}px`,
      height: `${win.h}px`,
      zIndex: win.z,
    }"
    @pointerdown="onFocus"
  >
    <header
      class="dock-float-head"
      data-testid="float-head"
      title="拖动移动 · 拖到左 / 右 / 底部区域松手停靠 · 双击停靠回右侧"
      @pointerdown="beginDrag('move', $event)"
      @dblclick="emit('redock')"
    >
      <span class="dock-float-title">{{ title }}</span>
      <span class="grow"></span>
      <button
        class="dock-float-btn"
        data-testid="float-redock"
        title="停靠回右侧"
        @click.stop="emit('redock')"
      >⇥</button>
    </header>
    <div class="dock-float-body">
      <slot />
    </div>
    <div
      class="dock-float-resize"
      data-testid="float-resize"
      title="拖动调整窗口大小"
      @pointerdown="beginDrag('resize', $event)"
    ></div>
  </div>
</template>
