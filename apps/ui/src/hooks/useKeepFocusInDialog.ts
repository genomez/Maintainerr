import { type RefObject, useEffect } from 'react'

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)'

/**
 * Keeps the keyboard inside the dialog around `contentRef` while that content
 * is mounted, and gives focus back to whatever opened it. The dialog itself
 * takes focus first, so a repeated Enter confirms nothing.
 */
const useKeepFocusInDialog = (
  contentRef: RefObject<HTMLElement | null>,
): void => {
  useEffect(() => {
    const dialog = contentRef.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return

    const opener = document.activeElement as HTMLElement | null
    dialog.tabIndex = -1
    dialog.focus()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return

      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)]
      const active = document.activeElement as HTMLElement
      const edge = event.shiftKey ? items[0] : items.at(-1)
      if (active !== edge && items.includes(active)) return

      event.preventDefault()
      const next = event.shiftKey ? items.at(-1) : items[0]
      ;(next ?? dialog).focus()
    }
    const handleFocusIn = (event: FocusEvent) => {
      if (!dialog.contains(event.target as Node)) dialog.focus()
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('focusin', handleFocusIn)

    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('focusin', handleFocusIn)
      opener?.focus()
    }
  }, [contentRef])
}

export default useKeepFocusInDialog
