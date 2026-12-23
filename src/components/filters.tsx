"use client"
import type { ReactNode } from "react"
import { RadioGroup } from "radix-ui"

export function Filters({
  value,
  onChange,
  children,
  label,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  children: ReactNode
}) {
  return (
    <div className="filter-tabs">
      <RadioGroup.Root
        value={value}
        onValueChange={(v) => {
          if (v) onChange(v)
        }}
        aria-label={label}
        data-slot="tabs-list"
        onKeyDownCapture={(event) => {
          const direction = ["ArrowRight", "ArrowDown"].includes(event.key)
            ? 1
            : ["ArrowLeft", "ArrowUp"].includes(event.key)
              ? -1
              : 0
          if (!direction || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
          )
          const index = items.findIndex((i) => i === event.target)
          if (index < 0) return
          event.preventDefault()
          event.stopPropagation()
          const next = items[(index + direction + items.length) % items.length]
          next.focus()
          if (next.getAttribute("aria-checked") !== "true") next.click()
        }}
      >
        {children}
      </RadioGroup.Root>
    </div>
  )
}
export function Filter({ value, children }: { value: string; children: ReactNode }) {
  return (
    <RadioGroup.Item className="filter-button" data-slot="tabs-trigger" value={value}>
      {children}
    </RadioGroup.Item>
  )
}
