import { useEffect, useState } from 'react'

/** 视口宽高；转屏、窗口缩放时更新。active = false 时不订阅 */
export function useViewport(active = true) {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }))
  useEffect(() => {
    if (!active) return
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight })
    on()
    window.addEventListener('resize', on)
    window.addEventListener('orientationchange', on)
    return () => {
      window.removeEventListener('resize', on)
      window.removeEventListener('orientationchange', on)
    }
  }, [active])
  return size
}
