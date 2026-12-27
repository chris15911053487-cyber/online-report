import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { openHistoryOverlay, type OverlayHandle } from '../router'
import { enterLandscape, exitLandscape, landscapeDepth, landscapeFrame } from '../utils/landscape'
import { PC_QUERY } from './useMediaQuery'
import { useViewport } from './useViewport'

interface Options {
  /** PC 上是否同时进入浏览器全屏（隐藏地址栏等）；false = 只铺满页面 */
  pcNative?: boolean
  /** 返回 true 时，Esc 和系统退出浏览器全屏都不退出（如上面还盖着明细抽屉） */
  hold?: () => boolean
}

/**
 * 页面内「全屏」，所有全屏按钮共用：由调用方把目标区域铺满视口（fixed inset-0），并套上 frame。
 *
 * - PC：尽量让浏览器进入全屏（整页全屏，浮层 / 提示仍可见）；按 Esc 或浏览器退出全屏时同步退出
 * - 手机：自动横屏。能转的（钉钉、安卓浏览器）直接转；转不了的（iPhone、微信、App 壳）frame 把内容转 90°，
 *   手机横过来看。占一条历史，返回键先退出全屏
 */
export function usePageFullscreen({ pcNative = true, hold }: Options = {}) {
  /** 全屏方式；进入时定下来，转屏后宽度变了也不变 */
  const [mode, setMode] = useState<'pc' | 'phone' | null>(null)
  const modeRef = useRef(mode)
  const nativeRef = useRef(false) // PC：本次是否成功进入了浏览器全屏
  const handleRef = useRef<OverlayHandle | null>(null)
  const holdRef = useRef(hold)
  useEffect(() => {
    holdRef.current = hold
  })

  const leave = useCallback((fromHistory: boolean) => {
    const was = modeRef.current
    if (!was) return
    modeRef.current = null
    setMode(null)
    if (was === 'phone') {
      if (!fromHistory) handleRef.current?.close()
      handleRef.current = null
      exitLandscape()
    } else if (nativeRef.current) {
      nativeRef.current = false
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    }
  }, [])
  const exit = useCallback(() => leave(false), [leave])

  /** 须在点击回调里同步调用（浏览器全屏要求用户手势） */
  const enter = useCallback(() => {
    if (modeRef.current) return
    const phone = !window.matchMedia(PC_QUERY).matches
    modeRef.current = phone ? 'phone' : 'pc'
    setMode(modeRef.current)
    if (phone) {
      enterLandscape()
      handleRef.current = openHistoryOverlay(window.location.search, () => leave(true))
      return
    }
    const el = document.documentElement
    if (pcNative && !document.fullscreenElement && el.requestFullscreen) {
      el.requestFullscreen()
        .then(() => {
          nativeRef.current = true
        })
        .catch(() => {})
    }
  }, [pcNative, leave])

  const toggle = useCallback(() => (modeRef.current ? exit() : enter()), [enter, exit])

  useEffect(() => {
    if (!mode) return
    // 浏览器全屏被 Esc / 系统手势退出时，一并退出页面全屏
    let wasFull = !!document.fullscreenElement
    const onChange = () => {
      const left = wasFull && !document.fullscreenElement
      wasFull = !!document.fullscreenElement
      if (!left) return
      // 手机上面还叠着横屏查看器：只关那一层
      if (mode === 'phone' ? landscapeDepth() > 1 || holdRef.current?.() : !nativeRef.current) return
      nativeRef.current = false
      exit()
    }
    // 未进入浏览器全屏时，Esc 由页面自己处理
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.fullscreenElement && !holdRef.current?.()) exit()
    }
    document.addEventListener('fullscreenchange', onChange)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      window.removeEventListener('keydown', onKey)
    }
  }, [mode, exit])

  // 离开页面时恢复
  useEffect(() => () => leave(false), [leave])

  const { w, h } = useViewport(mode === 'phone')
  /** 手机横屏时全屏容器（fixed inset-0）要套的样式；其余为 undefined */
  const frame: CSSProperties | undefined = mode === 'phone' ? landscapeFrame(w, h) : undefined
  return { fullscreen: mode !== null, frame, enter, exit, toggle }
}
