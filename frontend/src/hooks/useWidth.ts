import { useLayoutEffect, useRef, useState } from 'react'

/** 元素当前宽度（随窗口 / 分栏变化） */
export function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const ob = new ResizeObserver(() => setWidth(el.clientWidth))
    ob.observe(el)
    return () => ob.disconnect()
  }, [])
  return { ref, width }
}
