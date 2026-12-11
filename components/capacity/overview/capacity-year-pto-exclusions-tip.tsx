'use client'

import { format, parseISO } from 'date-fns'
import type { ReactNode } from 'react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { CapacityYearPtoExclusion } from '@/lib/capacity/overview/capacity-year-types'
import { PTO_EXCLUSION_REASON_LABEL } from '@/lib/domain/pto-exclusions'

/**
 * Up to two decimals: a documented exception to whole-number display, so a 15 min worklog
 * does not show as 0h.
 */
function fmtDayHours(hours: number): string {
  return `${Number(hours.toFixed(2)).toLocaleString('en-US', { maximumFractionDigits: 2 })}h`
}

/** A PTO cell whose period has logged PTO left out: hover or focus lists user, hours, date and reason. */
export function CapacityYearPtoExclusionsTip({
  items,
  periodLabel,
  children,
}: {
  items: CapacityYearPtoExclusion[]
  periodLabel: string
  children: ReactNode
}) {
  const total = items.reduce((sum, item) => sum + item.hours, 0)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={`${periodLabel}: ${fmtDayHours(total)} of logged PTO not counted`}
            className="cursor-help rounded-sm underline decoration-muted-foreground/60 decoration-dotted underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className="max-w-[34rem]" data-slot="capacity-year-pto-exclusions">
        <p className="flex items-baseline justify-between gap-6 pb-2">
          <span className="font-medium text-foreground">Logged PTO not counted</span>
          <span className="tabular-nums text-muted-foreground">
            {periodLabel} · {fmtDayHours(total)}
          </span>
        </p>
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full border-collapse text-left text-[0.7rem]">
            <thead className="text-muted-foreground">
              <tr className="border-b border-border">
                <th scope="col" className="py-1 pr-3 font-normal">User</th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">Hours</th>
                <th scope="col" className="py-1 pr-3 font-normal">Date</th>
                <th scope="col" className="py-1 font-normal">Reason</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={`${item.date}|${item.personName}|${item.reason}`}>
                  <td className="py-1 pr-3 whitespace-nowrap text-foreground">{item.personName}</td>
                  <td className="py-1 pr-3 text-right tabular-nums whitespace-nowrap">
                    {fmtDayHours(item.hours)}
                  </td>
                  <td className="py-1 pr-3 tabular-nums whitespace-nowrap text-muted-foreground">
                    {format(parseISO(item.date), 'EEE d MMM')}
                  </td>
                  <td className="py-1 whitespace-nowrap text-muted-foreground">
                    {PTO_EXCLUSION_REASON_LABEL[item.reason]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
