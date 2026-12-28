<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * Signature field of the membership application, built on signature_pad
 * (MIT): smoothing, pen pressure and high-DPI canvases, so the signature
 * stays sharp in the generated PDF. The value is a PNG data URL.
 */
import SignaturePad from 'signature_pad'
import { ref, onMounted, onBeforeUnmount } from 'vue'

const props = withDefaults(
  // modelValue is only written (v-model), but needs a default to stay optional
  defineProps<{ modelValue?: string; height?: number }>(),
  { modelValue: '', height: 180 }
)
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()

/** The signature ends up on a white page, so it is drawn and stored in black */
const SIGNATURE_INK = '#000000'

const { t } = useI18n()
const canvas = ref<HTMLCanvasElement | null>(null)
const isEmpty = ref(true)
let pad: SignaturePad | null = null

let observer: ResizeObserver | null = null
let sizedFor = ''

/**
 * The canvas needs its pixel size set for the device's pixel ratio.
 * Resizing clears the drawing, so the current signature is restored after.
 * A hidden container (closed dialog, inactive step) has no width: skip it,
 * the observer calls this again once the canvas gets a size.
 */
function resize(): void {
  const el = canvas.value
  if (!el || !pad) return

  const ratio = canvasRatio(el.clientWidth, props.height, window.devicePixelRatio)
  const size = canvasPixelSize(el.clientWidth, props.height, ratio)
  if (!size || `${size.width}x${size.height}` === sizedFor) return
  sizedFor = `${size.width}x${size.height}`

  const data = pad.toData()
  el.width = size.width
  el.height = size.height
  el.getContext('2d')?.scale(ratio, ratio)
  pad.clear()
  if (data.length > 0) {
    pad.fromData(data)
  }
}

function clear(): void {
  pad?.clear()
  isEmpty.value = true
  emit('update:modelValue', '')
}

onMounted(() => {
  if (!canvas.value) return

  pad = new SignaturePad(canvas.value, {
    // Always black on a white pad, in both themes: a theme colour would store
    // white ink in dark mode - invisible on the white page of the PDF.
    penColor: SIGNATURE_INK,
    backgroundColor: 'rgba(0,0,0,0)',
    // Thicker than the library's default (0.5 to 2.5): the canvas is about
    // four times as wide as the box it gets drawn into on the PDF, so a
    // thin stroke ends up a hairline there
    minWidth: 1.2,
    maxWidth: 3.4,
  })
  pad.addEventListener('endStroke', () => {
    isEmpty.value = pad?.isEmpty() ?? true
    emit('update:modelValue', isEmpty.value ? '' : (pad?.toDataURL('image/png') ?? ''))
  })
  resize()
  // Also fires when a hidden container becomes visible; window resize alone
  // misses that. Window resize still covers a changed devicePixelRatio.
  observer = new ResizeObserver(resize)
  observer.observe(canvas.value)
  window.addEventListener('resize', resize)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', resize)
  pad?.off()
})
</script>

<template>
  <div class="space-y-2">
    <canvas
      ref="canvas"
      class="w-full rounded border border-solid border-surface-border bg-white touch-none cursor-crosshair"
      :style="{ height: `${height}px` }"
      :aria-label="t('application.signature.label')"
    />
    <div class="flex items-center justify-between">
      <small class="text-text-secondary">{{ t('application.signature.hint') }}</small>
      <el-button text :disabled="isEmpty" @click.prevent="clear">
        {{ t('application.signature.clear') }}
      </el-button>
    </div>
  </div>
</template>
