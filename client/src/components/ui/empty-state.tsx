import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"

import { cn } from "@/lib/utils"

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: LucideIcon
  title: string
  description?: string
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-dashed border-border/70 bg-secondary/20 px-4 py-7 text-center",
        className
      )}
    >
      <div className="mb-2.5 flex size-9 items-center justify-center rounded-lg border border-border/70 bg-secondary/80 text-muted-foreground">
        <Icon className="size-4" aria-hidden="true" />
      </div>
      <p className="text-xs font-medium text-foreground">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-[11px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

export function ListRowSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-1.5" aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex items-center gap-3 rounded-lg border border-border/40 bg-secondary/30 px-3 py-2.5 animate-pulse"
        >
          <div className="h-5 w-14 rounded bg-muted" />
          <div className="h-3.5 flex-1 max-w-[220px] rounded bg-muted" />
          <div className="ml-auto h-5 w-20 rounded bg-muted" />
        </div>
      ))}
    </div>
  )
}

export function GridTileSkeleton({ count = 3 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          aria-busy="true"
          className="overflow-hidden rounded-xl border border-border/60 bg-card animate-pulse"
        >
          <div className="aspect-video w-full bg-muted/60" />
          <div className="flex items-center gap-2.5 p-3">
            <div className="size-6 rounded-full bg-muted shrink-0" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3.5 w-28 rounded bg-muted" />
              <div className="h-3 w-40 max-w-full rounded bg-muted" />
            </div>
          </div>
        </div>
      ))}
    </>
  )
}
