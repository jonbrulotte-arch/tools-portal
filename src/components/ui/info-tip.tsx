"use client";

import { Info } from "lucide-react";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** A small ⓘ button that opens a short explanation on click (Esc or a click outside closes it). */
export function InfoTip({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label={`What is ${label}?`}
        className={cn("ml-1 inline-flex shrink-0 items-center rounded-full align-middle text-gray-400 hover:text-blue-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 print:hidden", className)}
      >
        <Info className="h-3.5 w-3.5" />
      </PopoverTrigger>
      <PopoverContent className="font-normal normal-case tracking-normal whitespace-normal">
        <p className="mb-1 font-medium text-gray-900">{label}</p>
        <div className="text-gray-700">{children}</div>
      </PopoverContent>
    </Popover>
  );
}
