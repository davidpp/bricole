import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-10 w-full min-w-0 rounded-lg border border-input bg-paper px-3 text-base text-ink shadow-[0_1px_2px_rgb(21_23_26/0.05)] transition-[border-color,box-shadow] duration-[120ms] ease-out outline-none placeholder:text-ink-2 hover:border-ink-2 focus-visible:border-bench focus-visible:shadow-[0_0_0_2px_var(--paper),0_0_0_4px_var(--bench)] disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  )
}

export { Input }
